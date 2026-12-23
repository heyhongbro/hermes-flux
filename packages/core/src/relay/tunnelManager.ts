import {
  RPC_SOCKET_READY_STATE,
  type IRpcSocket,
  type RpcSocketCloseEvent,
  type RpcSocketEventInput,
} from '../rpc/socket.js';
import {
  encodeCanonicalPrologue,
  MAX_NOISE_PLAINTEXT_LEN,
  NoiseInitiatorHandshake,
  type NoiseTransportPair,
} from './noise.js';
import { parseRelaySyntheticOrigin } from './origin.js';
import {
  clampAgentVersion,
  decodeTunnelFrame,
  encodeTunnelFrame,
  negotiateTransportProfile,
  TRANSPORT_PROFILE_V2,
  type HttpHeaderWire,
  type QuotaStateWire,
  type SubstreamFrameWire,
} from './proto.js';
import { PrioritizedYamuxMux, YamuxParser } from './yamux.js';

export const WS_CLOSE_AUTH_FAILED = 4001;
export const WS_CLOSE_DEVICE_REVOKED = 4003;
export const WS_CLOSE_SESSION_DISPLACED = 4009;
export const WS_CLOSE_CREDIT_VIOLATION = 4010;
export const WS_CLOSE_GATEWAY_OFFLINE = 4011;
export const WS_CLOSE_GATEWAY_MIGRATED = 4012;

const relayRawSetCookies = new WeakMap<Response, readonly string[]>();

/**
 * 读取经由 RelayTunnelClient 隧道接收到的原始 `Set-Cookie` 头列表。
 * 浏览器 / WebView 的 Fetch Response 规范会在 `res.headers` 上剥离 `Set-Cookie`，
 * 因此移动端等浏览器宿主必须通过本辅助函数获取未受 Response guard 过滤的 Cookie。
 */
export function getRelayRawSetCookieHeaders(res: Response): readonly string[] {
  return relayRawSetCookies.get(res) ?? [];
}

export interface IBinaryWsTransport {
  sendBinary(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onOpen(handler: () => void): () => void;
  onBinaryMessage(handler: (data: Uint8Array) => void): () => void;
  onClose(handler: (code: number, reason: string) => void): () => void;
  onError(handler: (err: Error) => void): () => void;
}

export type BinaryWsTransportFactory = (url: string) => IBinaryWsTransport;

export function validatePopWsUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid POP WebSocket URL: "${trimmed}"`);
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error(`POP WebSocket URL must use ws:// or wss://: "${trimmed}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('POP WebSocket URL must not embed credentials');
  }
  return trimmed;
}

export function createGlobalBinaryWsTransport(url: string): IBinaryWsTransport {
  if (typeof WebSocket === 'undefined') {
    throw new Error('WebSocket runtime is unavailable for Relay transport');
  }
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';

  return {
    sendBinary(data: Uint8Array): void {
      ws.send(data);
    },
    close(code?: number, reason?: string): void {
      ws.close(code, reason);
    },
    onOpen(handler: () => void): () => void {
      const fn = (): void => handler();
      ws.addEventListener('open', fn);
      return () => ws.removeEventListener('open', fn);
    },
    onBinaryMessage(handler: (data: Uint8Array) => void): () => void {
      const fn = (ev: MessageEvent): void => {
        if (ev.data instanceof ArrayBuffer) {
          handler(new Uint8Array(ev.data));
        } else if (ArrayBuffer.isView(ev.data)) {
          handler(new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength));
        }
      };
      ws.addEventListener('message', fn);
      return () => ws.removeEventListener('message', fn);
    },
    onClose(handler: (code: number, reason: string) => void): () => void {
      const fn = (ev: CloseEvent): void => handler(ev.code, ev.reason || '');
      ws.addEventListener('close', fn);
      return () => ws.removeEventListener('close', fn);
    },
    onError(handler: (err: Error) => void): () => void {
      const fn = (): void => handler(new Error('Relay WebSocket transport error'));
      ws.addEventListener('error', fn);
      return () => ws.removeEventListener('error', fn);
    },
  };
}

export interface RelayClientSessionConfig {
  readonly instanceId: string;
  readonly popWsUrl: string;
  readonly popTicket: Uint8Array;
  readonly clientPrivKey: Uint8Array;
  readonly clientPubKey: Uint8Array;
  readonly gwPubKey: Uint8Array;
  readonly tunnelKind?: 'client_admin';
  readonly maxTransportProfile?: number;
  readonly agentVersion?: string;
  readonly transportFactory?: BinaryWsTransportFactory;
  readonly onQuotaState?: (state: QuotaStateWire) => void;
  readonly onDisplaced?: () => void;
  readonly onRevoked?: () => void;
  readonly onTunnelInvalidated?: (code: number, reason: string) => void;
}

export interface ClampedQuotaState {
  readonly throttled: boolean;
  readonly sustainedBps: number;
  readonly throttledBps: number;
  readonly recommendedChunkBytes: number;
  readonly recommendedWindowBytes: number;
  readonly monthlyRemainingBytes: number;
  readonly attachmentWarnBytes: number;
}

function clampQuotaState(raw: QuotaStateWire): ClampedQuotaState {
  return {
    throttled: raw.throttled,
    sustainedBps: Math.max(0, raw.sustainedBps),
    throttledBps: Math.max(0, raw.throttledBps),
    recommendedChunkBytes: Math.min(Math.max(raw.recommendedChunkBytes || 16_384, 1024), MAX_NOISE_PLAINTEXT_LEN),
    recommendedWindowBytes: Math.min(Math.max(raw.recommendedWindowBytes || 65_536, 8_192), 262_144),
    monthlyRemainingBytes: Math.max(0, raw.monthlyRemainingBytes),
    attachmentWarnBytes: Math.max(0, raw.attachmentWarnBytes),
  };
}

function uint8ToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class RelayTunnelClient {
  private ws: IBinaryWsTransport | null = null;
  private txPair: NoiseTransportPair | null = null;
  private mux: PrioritizedYamuxMux | null = null;
  private parser = new YamuxParser();
  private quotaState: ClampedQuotaState | null = null;
  private displaced = false;
  private revoked = false;
  private ticketConsumed = false;
  private lastCloseCode: number | undefined;
  private lastCloseReason = '';
  private connectPromise: Promise<void> | null = null;
  private abortInFlightConnect: ((err: Error) => void) | null = null;
  private consumedSinceCredit = 0;
  private creditFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly creditWindowBytes = 65_536;
  private readonly creditTailFlushMs = 35;
  private sendCreditTrackingActive = false;
  private sendCreditBytes = 0;
  private uplinkHandshakeBytes = 0;
  private sendCreditWaiters: Array<() => void> = [];
  private lastInboundActivityAt = 0;
  private lastPingRttMs: number | null = null;
  private lastPingAt = 0;
  private negotiatedTransportProfile: number | null = null;
  private popAgentVersion = '';
  private readonly pinnedGwPubKeyHex: string;

  constructor(private readonly config: RelayClientSessionConfig) {
    if (config.gwPubKey.length !== 32 || config.clientPubKey.length !== 32 || config.clientPrivKey.length !== 32) {
      throw new Error('RelayClientSessionConfig keys must be 32 bytes');
    }
    this.pinnedGwPubKeyHex = uint8ToHex(config.gwPubKey);
  }

  public getPinnedGwPubKeyHex(): string {
    return this.pinnedGwPubKeyHex;
  }

  public isDisplaced(): boolean {
    return this.displaced;
  }

  public isRevoked(): boolean {
    return this.revoked;
  }

  public getQuotaState(): ClampedQuotaState | null {
    return this.quotaState;
  }

  public isConnected(): boolean {
    return this.ws !== null && this.txPair !== null && this.mux !== null && !this.displaced && !this.revoked;
  }

  public getLastInboundActivityAt(): number {
    return this.lastInboundActivityAt;
  }

  public getLastPingStats(): { rttMs: number | null; at: number } {
    return { rttMs: this.lastPingRttMs, at: this.lastPingAt };
  }

  public getNegotiatedTransportProfile(): number | null {
    return this.negotiatedTransportProfile;
  }

  public getPopAgentVersion(): string {
    return this.popAgentVersion;
  }

  public async ping(timeoutMs = 5_000): Promise<number> {
    if (!this.isConnected() || !this.mux) {
      throw new Error('Relay tunnel is not connected');
    }
    const rttMs = await this.mux.sendPing(timeoutMs);
    this.lastPingRttMs = rttMs;
    this.lastPingAt = Date.now();
    this.lastInboundActivityAt = this.lastPingAt;
    return rttMs;
  }

  private clearCreditFlushTimer(): void {
    if (this.creditFlushTimer !== null) {
      clearTimeout(this.creditFlushTimer);
      this.creditFlushTimer = null;
    }
  }

  private flushSessionCredit(ws: IBinaryWsTransport): void {
    this.clearCreditFlushTimer();
    if (this.ws !== ws || this.consumedSinceCredit <= 0) return;
    const delta = this.consumedSinceCredit;
    this.consumedSinceCredit = 0;
    ws.sendBinary(
      encodeTunnelFrame({
        version: 1,
        clientId: '',
        transportEpoch: 0,
        body: { kind: 'sessionCredit', value: { creditBytes: delta } },
      }),
    );
  }

  public async connect(): Promise<void> {
    if (this.isConnected()) return;
    if (this.displaced) {
      throw new Error('4009 SESSION_DISPLACED: Relay session displaced by newer device');
    }
    if (this.revoked) {
      throw new Error('4003 DEVICE_REVOKED: Relay device revoked');
    }
    if (this.ticketConsumed) {
      throw new Error('Relay tunnel ticket spent: reconnect requires a fresh POP ticket');
    }
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.performConnect().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private wakeSendCreditWaiters(): void {
    const waiters = this.sendCreditWaiters;
    this.sendCreditWaiters = [];
    for (const wake of waiters) {
      wake();
    }
  }

  private async performConnect(): Promise<void> {
    this.clearCreditFlushTimer();
    this.parser = new YamuxParser();
    this.lastCloseCode = undefined;
    this.lastCloseReason = '';
    this.consumedSinceCredit = 0;
    this.sendCreditTrackingActive = false;
    this.sendCreditBytes = 0;
    this.uplinkHandshakeBytes = 0;
    this.wakeSendCreditWaiters();
    const validatedPopUrl = validatePopWsUrl(this.config.popWsUrl);
    const factory = this.config.transportFactory ?? createGlobalBinaryWsTransport;
    const ws = factory(validatedPopUrl);
    this.ws = ws;

    const tunnelKind = this.config.tunnelKind ?? 'client_admin';
    const prologue = encodeCanonicalPrologue({
      version: '1',
      instanceId: this.config.instanceId,
      clientPubKey: this.config.clientPubKey,
      gwPubKey: this.config.gwPubKey,
      tunnelKind,
    });
    const hs = new NoiseInitiatorHandshake(
      this.config.clientPrivKey,
      this.config.clientPubKey,
      this.config.gwPubKey,
      prologue,
    );

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let aborted = false;
      let authenticated = false;
      let handshakeDone = false;
      let inboundQueue: Promise<void> = Promise.resolve();
      const disposers: Array<() => void> = [];
      const cleanupListeners = (): void => {
        while (disposers.length > 0) {
          disposers.pop()?.();
        }
      };

      const abortTunnel = (err: Error): void => {
        if (aborted) return;
        aborted = true;
        cleanupListeners();
        this.clearCreditFlushTimer();
        if (this.abortInFlightConnect === abortTunnel) {
          this.abortInFlightConnect = null;
        }
        const msg = err.message || 'TUNNEL_PROTOCOL_ERROR';
        if (this.ws === ws) {
          this.mux?.closeAllStreams(msg);
          this.ws = null;
          this.txPair = null;
          this.mux = null;
          this.negotiatedTransportProfile = null;
          this.popAgentVersion = '';
          this.wakeSendCreditWaiters();
        }
        try {
          ws.close(1002, 'TUNNEL_PROTOCOL_ERROR');
          // gate-degrade: ws.close may throw if transport is already closed
        } catch {
          // ignore
        }
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const fail = (err: Error, closeReason?: string): void => {
        if (settled) return;
        settled = true;
        aborted = true;
        cleanupListeners();
        this.clearCreditFlushTimer();
        if (this.abortInFlightConnect === abortTunnel) {
          this.abortInFlightConnect = null;
        }
        if (this.ws === ws) {
          this.ws = null;
          this.txPair = null;
          this.mux = null;
          this.negotiatedTransportProfile = null;
          this.popAgentVersion = '';
          this.wakeSendCreditWaiters();
        }
        if (closeReason) {
          try {
            ws.close(1000, closeReason);
            // gate-degrade: ws.close may throw if transport is already closed
          } catch {
            // ignore
          }
        }
        reject(err);
      };

      this.abortInFlightConnect = abortTunnel;

      disposers.push(ws.onError((err) => abortTunnel(err)));
      disposers.push(ws.onClose((code, reason) => {
        if (aborted) return;
        this.lastCloseCode = code;
        this.lastCloseReason = reason || '';
        cleanupListeners();
        this.clearCreditFlushTimer();
        if (this.abortInFlightConnect === abortTunnel) {
          this.abortInFlightConnect = null;
        }
        if (code === WS_CLOSE_SESSION_DISPLACED) {
          this.displaced = true;
        } else if (code === WS_CLOSE_DEVICE_REVOKED) {
          this.revoked = true;
        } else if (code === 4001 && /TICKET_REPLAYED|ticket expired/i.test(reason || '')) {
          this.ticketConsumed = true;
        }
        const closeErrMsg = `Relay closed (${code}): ${reason || 'disconnected'}`;
        if (this.ws === ws) {
          this.mux?.closeAllStreams(closeErrMsg);
          this.ws = null;
          this.txPair = null;
          this.mux = null;
          this.negotiatedTransportProfile = null;
          this.popAgentVersion = '';
          this.wakeSendCreditWaiters();
        }
        if (code === WS_CLOSE_SESSION_DISPLACED) {
          this.config.onDisplaced?.();
        } else if (code === WS_CLOSE_DEVICE_REVOKED) {
          this.config.onRevoked?.();
        } else if (code === WS_CLOSE_GATEWAY_OFFLINE || code === WS_CLOSE_GATEWAY_MIGRATED) {
          this.config.onTunnelInvalidated?.(code, reason || '');
        }
        if (!settled) {
          fail(new Error(closeErrMsg));
        }
      }));

      disposers.push(ws.onOpen(() => {
        const localMax = this.config.maxTransportProfile ?? TRANSPORT_PROFILE_V2;
        const advertisedAgentVersion = clampAgentVersion(
          this.config.agentVersion ?? 'hermes-flux-client/0.1',
        );
        const hello = encodeTunnelFrame({
          version: 1,
          clientId: '',
          transportEpoch: 0,
          body: {
            kind: 'authHello',
            value: {
              popTicket: this.config.popTicket,
              transportProfile: localMax,
              agentVersion: advertisedAgentVersion,
            },
          },
        });
        ws.sendBinary(hello);
      }));

      disposers.push(ws.onBinaryMessage((raw) => {
        inboundQueue = inboundQueue
          .then(async () => {
            if (aborted) return;
            const frame = decodeTunnelFrame(raw);
            if (!frame.body) return;

            if (frame.body.kind === 'quotaState') {
              const clamped = clampQuotaState(frame.body.value);
              this.quotaState = clamped;
              this.mux?.setThrottledProfile(
                clamped.throttled,
                clamped.recommendedChunkBytes,
                clamped.recommendedWindowBytes,
              );
              this.config.onQuotaState?.(clamped);
              return;
            }

            if (frame.body.kind === 'sessionCredit') {
              if (!this.sendCreditTrackingActive) {
                this.sendCreditTrackingActive = true;
                this.sendCreditBytes += frame.body.value.creditBytes - this.uplinkHandshakeBytes;
              } else {
                this.sendCreditBytes += frame.body.value.creditBytes;
              }
              this.wakeSendCreditWaiters();
              return;
            }

            if (!authenticated && frame.body.kind === 'authAck') {
              if (!frame.body.value.ok) {
                if (/TICKET_REPLAYED|ticket expired/i.test(frame.body.value.errorCode)) {
                  this.ticketConsumed = true;
                }
                fail(new Error(`AUTH_FAILED: ${frame.body.value.errorCode}`), 'AUTH_FAILED');
                return;
              }
              this.ticketConsumed = true;
              const localMax = this.config.maxTransportProfile ?? TRANSPORT_PROFILE_V2;
              this.negotiatedTransportProfile = negotiateTransportProfile(
                localMax,
                frame.body.value.transportProfile ?? 0,
              );
              this.popAgentVersion = clampAgentVersion(frame.body.value.agentVersion ?? '');
              authenticated = true;
              ws.sendBinary(
                encodeTunnelFrame({
                  version: 1,
                  clientId: '',
                  transportEpoch: 0,
                  body: {
                    kind: 'connectReq',
                    value: {
                      instanceId: this.config.instanceId,
                      clientPubKey: this.config.clientPubKey,
                      tunnelKind,
                    },
                  },
                }),
              );
              const msg1 = await hs.writeMsg1();
              if (this.sendCreditTrackingActive) {
                this.sendCreditBytes -= msg1.length;
              } else {
                this.uplinkHandshakeBytes = msg1.length;
              }
              ws.sendBinary(
                encodeTunnelFrame({
                  version: 1,
                  clientId: '',
                  transportEpoch: 0,
                  body: { kind: 'noiseData', value: { ciphertext: msg1 } },
                }),
              );
              return;
            }

            if (!handshakeDone && frame.body.kind === 'connectAck') {
              if (!frame.body.value.ok) {
                fail(new Error(`CONNECT_FAILED: ${frame.body.value.errorCode}`), 'CONNECT_FAILED');
              }
              return;
            }

            if (!handshakeDone && frame.body.kind === 'noiseData') {
              const pair = await hs.readMsg2(frame.body.value.ciphertext);
              this.txPair = pair;
              const mux = new PrioritizedYamuxMux(
                async (plainBytes) => {
                  if (this.ws !== ws) {
                    throw new Error('Relay tunnel disconnected');
                  }
                  const ct = await pair.send.encrypt(plainBytes);
                  if (this.sendCreditTrackingActive) {
                    this.sendCreditBytes -= ct.length;
                  }
                  ws.sendBinary(
                    encodeTunnelFrame({
                      version: 1,
                      clientId: '',
                      transportEpoch: 0,
                      body: { kind: 'noiseData', value: { ciphertext: ct } },
                    }),
                  );
                },
                async (minWireBytes, desiredWireBytes) => {
                  if (!this.sendCreditTrackingActive) {
                    return desiredWireBytes;
                  }
                  while (this.sendCreditTrackingActive && this.sendCreditBytes < minWireBytes && this.ws === ws) {
                    await new Promise<void>((wake) => {
                      this.sendCreditWaiters.push(wake);
                    });
                  }
                  if (this.ws !== ws) {
                    throw new Error('Relay tunnel disconnected');
                  }
                  return Math.min(desiredWireBytes, Math.floor(this.sendCreditBytes));
                },
              );
              if (this.quotaState) {
                mux.setThrottledProfile(
                  this.quotaState.throttled,
                  this.quotaState.recommendedChunkBytes,
                  this.quotaState.recommendedWindowBytes,
                );
              }
              this.mux = mux;
              handshakeDone = true;
              this.lastInboundActivityAt = Date.now();
              if (this.abortInFlightConnect === abortTunnel) {
                this.abortInFlightConnect = null;
              }
              if (!settled) {
                settled = true;
                resolve();
              }
              return;
            }

            if (handshakeDone && frame.body.kind === 'noiseData' && this.txPair && this.mux) {
              const ct = frame.body.value.ciphertext;
              const pt = await this.txPair.recv.decrypt(ct);
              this.lastInboundActivityAt = Date.now();
              const yframes = this.parser.push(pt);
              for (const yf of yframes) {
                this.mux.handleInboundYamuxFrame(yf);
              }
              if (this.ws !== ws) return;
              this.consumedSinceCredit += ct.length;
              const activeWindow = this.quotaState?.recommendedWindowBytes ?? this.creditWindowBytes;
              const activeCreditThreshold = Math.max(4_096, Math.min(32_768, Math.floor(activeWindow / 4)));
              if (this.consumedSinceCredit >= activeCreditThreshold) {
                this.flushSessionCredit(ws);
              } else if (this.consumedSinceCredit > 0 && this.creditFlushTimer === null) {
                this.creditFlushTimer = setTimeout(() => {
                  this.creditFlushTimer = null;
                  this.flushSessionCredit(ws);
                }, this.creditTailFlushMs);
                this.creditFlushTimer.unref?.();
              }
            }
          })
          .catch((err) => {
            const error = err instanceof Error ? err : new Error(String(err));
            abortTunnel(error);
          });
      }));
    });
  }

  public async fetch(path: string, query: string, init?: RequestInit): Promise<Response> {
    const signal = init?.signal;
    if (signal?.aborted) {
      throw new Error('Relay fetch aborted');
    }
    if (signal) {
      let onConnectAbort: (() => void) | null = null;
      try {
        await Promise.race([
          this.connect(),
          new Promise<never>((_resolve, reject) => {
            onConnectAbort = () => reject(new Error('Relay fetch aborted'));
            signal.addEventListener('abort', onConnectAbort, { once: true });
          }),
        ]);
      } finally {
        if (onConnectAbort) {
          signal.removeEventListener('abort', onConnectAbort);
        }
      }
      if (signal.aborted) {
        throw new Error('Relay fetch aborted');
      }
    } else {
      await this.connect();
    }
    const mux = this.mux;
    if (!mux) throw new Error('Relay tunnel is not connected');

    const method = (init?.method || 'GET').toUpperCase();
    const headers: HttpHeaderWire[] = [];
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((value, name) => {
          headers.push({ name, value });
        });
      } else if (Array.isArray(init.headers)) {
        for (const [name, value] of init.headers) {
          headers.push({ name: String(name), value: String(value) });
        }
      } else {
        for (const [name, value] of Object.entries(init.headers)) {
          if (value !== undefined) {
            headers.push({ name, value: String(value) });
          }
        }
      }
    }

    let bodyBytes: Uint8Array | null = null;
    if (typeof init?.body === 'string') {
      bodyBytes = new TextEncoder().encode(init.body);
    } else if (init?.body instanceof Uint8Array) {
      bodyBytes = init.body;
    } else if (init?.body instanceof ArrayBuffer) {
      bodyBytes = new Uint8Array(init.body);
    }

    return new Promise<Response>((resolveHead, rejectHead) => {
      let headResolved = false;
      let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
      let closed = false;
      let onAbortListener: (() => void) | null = null;
      const cleanupAbort = (): void => {
        if (signal && onAbortListener) {
          signal.removeEventListener('abort', onAbortListener);
          onAbortListener = null;
        }
      };

      const readable = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
        },
        cancel() {
          if (closed) return;
          closed = true;
          cleanupAbort();
          if (typeof mux.abortStream === 'function') {
            mux.abortStream(streamId);
          } else {
            mux.closeStream(streamId);
          }
        },
      });

      const streamId = mux.allocateStream({
        onFrame: (sf: SubstreamFrameWire) => {
          if (!sf.payload) return;
          if (sf.payload.kind === 'httpResHead') {
            if (!headResolved) {
              const resHeaders = new Headers();
              const rawSetCookies: string[] = [];
              for (const h of sf.payload.value.headers) {
                if (h.name.toLowerCase() === 'set-cookie') {
                  rawSetCookies.push(h.value);
                }
                try {
                  resHeaders.append(h.name, h.value);
                // gate-degrade: 忽略非法响应头名，防止阻断合法流式响应
                } catch {
                  // skip invalid header
                }
              }
              const status = sf.payload.value.status;
              const isNullBodyStatus = status === 101 || status === 204 || status === 205 || status === 304;
              const response = new Response(isNullBodyStatus ? null : readable, {
                status,
                headers: resHeaders,
              });
              if (isNullBodyStatus) {
                closed = true;
                cleanupAbort();
              }
              if (rawSetCookies.length > 0) {
                relayRawSetCookies.set(response, rawSetCookies);
              }
              headResolved = true;
              resolveHead(response);
            }
          } else if (sf.payload.kind === 'httpBodyChunk') {
            const chunk = sf.payload.value;
            if (chunk.data.length > 0 && !closed && streamController) {
              streamController.enqueue(Uint8Array.from(chunk.data));
            }
            if (chunk.eof && !closed && streamController) {
              closed = true;
              cleanupAbort();
              streamController.close();
            }
          } else if (sf.payload.kind === 'streamError') {
            const err = new Error(`${sf.payload.value.code}: ${sf.payload.value.message}`);
            cleanupAbort();
            if (!headResolved) {
              headResolved = true;
              rejectHead(err);
            } else if (!closed && streamController) {
              closed = true;
              streamController.error(err);
            }
          }
        },
        onClose: (reason?: string) => {
          cleanupAbort();
          if (!headResolved) {
            headResolved = true;
            rejectHead(new Error(reason || 'Relay HTTP stream closed before headers'));
          } else if (!closed && streamController) {
            closed = true;
            if (reason) streamController.error(new Error(reason));
            else streamController.close();
          }
        },
      });

      if (signal) {
        onAbortListener = () => {
          cleanupAbort();
          if (!closed) {
            closed = true;
            if (typeof mux.abortStream === 'function') {
              mux.abortStream(streamId);
            } else {
              mux.closeStream(streamId);
            }
          }
          const err = new Error('Relay fetch aborted');
          if (!headResolved) {
            headResolved = true;
            rejectHead(err);
          } else if (streamController) {
            try {
              streamController.error(err);
            // gate-degrade: 若流已进入终态，忽略重复 error 投递
            } catch {
              // stream already finalized
            }
          }
        };
        if (signal.aborted) {
          onAbortListener();
          return;
        }
        signal.addEventListener('abort', onAbortListener, { once: true });
      }

      const hasBody = Boolean(bodyBytes && bodyBytes.length > 0);
      mux.enqueueSubstreamFrame(
        streamId,
        false,
        {
          payload: {
            kind: 'httpReqHead',
            value: { method, path, query, headers, hasBody },
          },
        },
        { syn: true, fin: !hasBody },
      );

      if (bodyBytes && bodyBytes.length > 0) {
        const chunkLen = mux.getLimits().maxChunkBytes;
        let off = 0;
        while (off < bodyBytes.length) {
          const end = Math.min(off + chunkLen, bodyBytes.length);
          const eof = end === bodyBytes.length;
          mux.enqueueSubstreamFrame(
            streamId,
            false,
            {
              payload: {
                kind: 'httpBodyChunk',
                value: { data: bodyBytes.subarray(off, end), eof },
              },
            },
            { fin: eof },
          );
          off = end;
        }
      }
    });
  }

  public openRpcSocket(path: string, query: string): IRpcSocket {
    let readyState: number = RPC_SOCKET_READY_STATE.CONNECTING;
    let streamId = -1;
    let closedByPeer = false;
    let connectSucceeded = false;
    const emitClose = (code?: number, reason?: string): void => {
      const effectiveCode =
        code !== undefined
          ? code
          : this.displaced
            ? WS_CLOSE_SESSION_DISPLACED
            : this.revoked
              ? WS_CLOSE_DEVICE_REVOKED
              : this.lastCloseCode;
      const effectiveReason =
        reason !== undefined
          ? reason
          : this.displaced
            ? 'SESSION_DISPLACED'
            : this.revoked
              ? 'DEVICE_REVOKED'
              : this.lastCloseReason;
      const payload =
        effectiveCode !== undefined || effectiveReason
          ? {
              ...(effectiveCode !== undefined ? { code: effectiveCode } : {}),
              ...(effectiveReason ? { reason: effectiveReason } : {}),
            }
          : {};
      socket.onclose?.(payload as RpcSocketCloseEvent & RpcSocketEventInput);
    };

    const socket: IRpcSocket = {
      get readyState() {
        return readyState;
      },
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send: (data: string) => {
        if (readyState !== RPC_SOCKET_READY_STATE.OPEN || !this.mux || streamId < 0) {
          throw new Error('Relay RPC socket is not open');
        }
        this.mux.enqueueSubstreamFrame(
          streamId,
          true,
          {
            payload: {
              kind: 'wsFrame',
              value: { isBinary: false, data: new TextEncoder().encode(data) },
            },
          },
          {},
        );
      },
      close: (code = 1000, reason = '') => {
        if (readyState === RPC_SOCKET_READY_STATE.CLOSED) return;
        readyState = RPC_SOCKET_READY_STATE.CLOSED;
        if (this.mux && streamId >= 0 && !closedByPeer) {
          this.mux.enqueueSubstreamFrame(
            streamId,
            true,
            { payload: { kind: 'wsClose', value: { code, reason } } },
            { fin: true },
          );
          this.mux.closeStream(streamId);
        }
        emitClose(code, reason);
      },
    };

    void this.connect()
      .then(() => {
        connectSucceeded = true;
        const mux = this.mux;
        if (!mux) throw new Error('Relay tunnel disconnected');
        streamId = mux.allocateStream({
          onFrame: (sf) => {
            if (!sf.payload) return;
            if (sf.payload.kind === 'wsOpenAck') {
              if (sf.payload.value.ok) {
                readyState = RPC_SOCKET_READY_STATE.OPEN;
                socket.onopen?.({} as RpcSocketEventInput);
              } else {
                readyState = RPC_SOCKET_READY_STATE.CLOSED;
                socket.onerror?.({} as RpcSocketEventInput);
                emitClose();
              }
            } else if (sf.payload.kind === 'wsFrame') {
              const payload = sf.payload.value.isBinary
                ? sf.payload.value.data
                : new TextDecoder().decode(sf.payload.value.data);
              socket.onmessage?.({ data: payload } as { data: unknown } & RpcSocketEventInput);
            } else if (sf.payload.kind === 'wsClose') {
              closedByPeer = true;
              readyState = RPC_SOCKET_READY_STATE.CLOSED;
              emitClose(sf.payload.value.code, sf.payload.value.reason);
            }
          },
          onClose: () => {
            if (readyState !== RPC_SOCKET_READY_STATE.CLOSED) {
              closedByPeer = true;
              readyState = RPC_SOCKET_READY_STATE.CLOSED;
              emitClose();
            }
          },
        });

        mux.enqueueSubstreamFrame(
          streamId,
          true,
          { payload: { kind: 'wsOpen', value: { path, query } } },
          { syn: true },
        );
      })
      .catch((err: unknown) => {
        readyState = RPC_SOCKET_READY_STATE.CLOSED;
        const reason = err instanceof Error ? err.message : String(err ?? '');
        socket.onerror?.((reason ? { message: reason } : {}) as RpcSocketEventInput);
        if (connectSucceeded || this.displaced || this.revoked || this.lastCloseCode !== undefined) {
          emitClose();
        } else {
          emitClose(reason ? 1006 : undefined, reason || undefined);
        }
      });

    return socket;
  }

  public dispose(): void {
    this.clearCreditFlushTimer();
    this.mux?.closeAllStreams?.('Relay tunnel disconnected (dispose)');
    const abortConnect = this.abortInFlightConnect;
    this.abortInFlightConnect = null;
    const ws = this.ws;
    this.ws = null;
    this.txPair = null;
    this.mux = null;
    this.wakeSendCreditWaiters();
    if (abortConnect) {
      abortConnect(new Error('Relay closed (1000): dispose'));
    }
    try {
      ws?.close(1000, 'dispose');
    // gate-degrade: dispose 阶段关闭底层 WebSocket 抛错时安全忽略
    } catch {
      // ignore
    }
  }
}

export interface RelayTransportRecovery {
  readonly recoverable: boolean;
  readonly forceRefreshPop: boolean;
}

/** Classify whether a relay transport error can be recovered by minting a fresh POP ticket and reconnecting. */
export function classifyRecoverableRelayTransportError(err: unknown): RelayTransportRecovery {
  const msg = err instanceof Error ? err.message : String(err || '');
  const forceRefreshPop = /\b4012\b|GATEWAY_MIGRATED|POP_DRAINING/i.test(msg);
  const recoverable =
    forceRefreshPop ||
    /No active RelayTunnelClient|Relay tunnel (?:is not connected|disconnected|ticket spent)|Relay closed \(401[12]\)|TICKET_REPLAYED|ticket expired/i.test(
      msg,
    );
  return { recoverable, forceRefreshPop };
}

export class RelayTunnelManager {
  private readonly clients = new Map<string, RelayTunnelClient>();
  private readonly pinnedGwPubKeys = new Map<string, string>();

  public registerSession(config: RelayClientSessionConfig): RelayTunnelClient {
    const normId = config.instanceId.trim().toLowerCase();
    const nextGwHex = uint8ToHex(config.gwPubKey);
    const existingPin = this.pinnedGwPubKeys.get(normId);
    if (existingPin && existingPin !== nextGwHex) {
      throw new Error(
        `CRITICAL: gwPubKey mismatch for pinned instance "${normId}" (possible MITM key swap)`,
      );
    }
    this.pinnedGwPubKeys.set(normId, nextGwHex);

    const prev = this.clients.get(normId);
    if (prev) prev.dispose();

    const client = new RelayTunnelClient({ ...config, instanceId: normId });
    this.clients.set(normId, client);
    return client;
  }

  public getClient(instanceId: string): RelayTunnelClient | undefined {
    return this.clients.get(instanceId.trim().toLowerCase());
  }

  public disposeSession(instanceId: string): boolean {
    const norm = instanceId.trim().toLowerCase();
    const existing = this.clients.get(norm);
    if (!existing) return false;
    existing.dispose();
    this.clients.delete(norm);
    return true;
  }

  public clearPinnedGwKey(instanceId: string): boolean {
    return this.pinnedGwPubKeys.delete(instanceId.trim().toLowerCase());
  }

  public createFetchAdapter(fallbackFetch: typeof fetch): typeof fetch {
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const parsedRelay = parseRelaySyntheticOrigin(rawUrl);
      if (!parsedRelay) {
        return fallbackFetch(input, init);
      }
      const client = this.clients.get(parsedRelay.instanceId);
      if (!client) {
        throw new Error(`No active RelayTunnelClient registered for instance "${parsedRelay.instanceId}"`);
      }
      const u = new URL(rawUrl);
      const query = u.search.startsWith('?') ? u.search.slice(1) : u.search;
      return client.fetch(u.pathname, query, init);
    };
  }

  public openRpcSocketForUrl(wsUrl: string): IRpcSocket {
    const parsedRelay = parseRelaySyntheticOrigin(wsUrl);
    if (!parsedRelay) {
      throw new Error(`Not a synthetic relay URL: ${wsUrl}`);
    }
    const client = this.clients.get(parsedRelay.instanceId);
    if (!client) {
      throw new Error(`No active RelayTunnelClient registered for instance "${parsedRelay.instanceId}"`);
    }
    const u = new URL(wsUrl.replace(/^ws(s?):\/\//i, 'http$1://'));
    const query = u.search.startsWith('?') ? u.search.slice(1) : u.search;
    return client.openRpcSocket(u.pathname, query);
  }

  public disposeAll(): void {
    for (const c of this.clients.values()) c.dispose();
    this.clients.clear();
  }
}
