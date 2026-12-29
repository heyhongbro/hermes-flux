import crypto from 'node:crypto';
import os from 'node:os';
import {
  classifyRecoverableRelayTransportError,
  isRelaySyntheticUrl,
  parseRelaySyntheticOrigin,
} from '@hermes-flux/core';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    hdr = Buffer.from([0x81, 126, (len >> 8) & 0xff, len & 0xff]);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x81;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, payload]);
}

function encodeWsPongFrame(payload) {
  const len = Math.min(payload.length, 125);
  return Buffer.concat([Buffer.from([0x8a, len]), payload.subarray(0, len)]);
}

function truncateUtf8(str, maxBytes) {
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end);
}

function normalizeWsCloseCode(rawCode, reason) {
  const code = Number(rawCode);
  if (
    Number.isInteger(code) &&
    ((code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1011) || (code >= 3000 && code <= 4999))
  ) {
    return code;
  }
  return reason ? 1011 : 1000;
}

function encodeWsCloseFrame(rawCode, rawReason) {
  const reason = typeof rawReason === 'string' ? rawReason : rawReason ? String(rawReason) : '';
  const code = normalizeWsCloseCode(rawCode, reason);
  const reasonBuf = truncateUtf8(reason, 123);
  const body = Buffer.alloc(2 + reasonBuf.length);
  body.writeUInt16BE(code, 0);
  reasonBuf.copy(body, 2);
  return Buffer.concat([Buffer.from([0x88, body.length]), body]);
}

function parseClientWsFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let cursor = offset + 2;

    if (len === 126) {
      if (cursor + 2 > buffer.length) break;
      len = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (len === 127) {
      if (cursor + 8 > buffer.length) break;
      len = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }

    const maskBytes = masked ? 4 : 0;
    if (cursor + maskBytes + len > buffer.length) break;

    let payload = Buffer.from(buffer.subarray(cursor + maskBytes, cursor + maskBytes + len));
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      for (let i = 0; i < len; i += 1) {
        payload[i] ^= mask[i & 3];
      }
    }
    frames.push({ opcode, payload });
    offset = cursor + maskBytes + len;
  }
  return { frames, remaining: buffer.subarray(offset) };
}

function adaptMapSecretStore(map) {
  return {
    async setSecret(key, value) {
      map.set(key, value);
      return true;
    },
    async getSecret(key) {
      return map.get(key) ?? null;
    },
    async getSecretWithStatus(key) {
      return map.has(key) ? { status: 'ok', value: map.get(key) } : { status: 'missing' };
    },
    getFailedDecryptKeys() {
      return [];
    },
    async deleteSecret(key) {
      return map.delete(key);
    },
    async hasSecret(key) {
      return map.has(key);
    },
    async listSecretKeys() {
      return Array.from(map.keys());
    },
  };
}

/**
 * 浏览器直跑模式（9120）的 Hermes Cloud E2EE 中继桥：
 * 复用桌面主进程的 `DesktopRelayHostBridge` 与 `DesktopRelayAccountService`，
 * 将 `/__relay/*`、`/__gw/auth`、`/__gw/proxy` 与 `/__gw/ws?target=wss://*.relay.hermes.internal/*`
 * 无缝路由到纯 TS Noise_IK E2EE 隧道。
 */
export function createRelayBrowserBridge({ secretStore, serviceOverride } = {}) {
  const storeAdapter = adaptMapSecretStore(secretStore || new Map());
  let runtimePromise = null;

  async function ensureRuntime() {
    if (serviceOverride) return serviceOverride;
    if (!runtimePromise) {
      runtimePromise = (async () => {
        const [{ createDesktopRelayHostBridge }, { createDesktopRelayAccountService }] =
          await Promise.all([
            import('../../packages/desktop/dist/main/relayHostBridge.mjs'),
            import('../../packages/desktop/dist/main/relayAccountService.mjs'),
          ]);
        const relayBridge = createDesktopRelayHostBridge((input, init) => globalThis.fetch(input, init));
        const svc = createDesktopRelayAccountService({
          relayBridge,
          getSecretStore: () => storeAdapter,
          hostname: os.hostname() || 'hermes-browser-live',
          platform: 'web',
          labelSuffix: 'Web',
        });
        return { relayBridge, svc };
      })();
    }
    return runtimePromise;
  }

  async function ensureRelayTunnelForUrl(rawUrl, opts = {}) {
    const parsed = parseRelaySyntheticOrigin(rawUrl);
    if (!parsed) return;
    const { relayBridge, svc } = await ensureRuntime();
    const existing = relayBridge.manager?.getClient?.(parsed.instanceId);
    if (existing?.isRevoked?.()) {
      throw new Error('4003 DEVICE_REVOKED: Relay device revoked');
    }
    if (existing?.isDisplaced?.()) {
      throw new Error('4009 SESSION_DISPLACED: Relay session displaced by newer device');
    }
    if (typeof svc.ensureConnected === 'function') {
      const res = await svc.ensureConnected(rawUrl, opts);
      if (!res.ok) {
        throw new Error(res.error || 'Relay tunnel connect failed');
      }
      return;
    }
    if (!opts.forceRefreshPop && existing?.isConnected()) return;
    const res = await svc.connectInstance({
      instanceId: parsed.instanceId,
      ...(opts.forceRefreshPop ? { forceRefreshPop: true } : {}),
    });
    if (!res.ok) {
      throw new Error(res.error || 'Relay tunnel connect failed');
    }
  }

  return {
    async fetchImpl(input, init) {
      const rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (!parseRelaySyntheticOrigin(rawUrl)) {
        return globalThis.fetch(input, init);
      }
      await ensureRelayTunnelForUrl(rawUrl);
      const { relayBridge } = await ensureRuntime();
      const method = (init?.method || 'GET').trim().toUpperCase();
      const isIdempotentMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
      try {
        return await relayBridge.fetchImpl(input, init);
      } catch (err) {
        const recovery = classifyRecoverableRelayTransportError(err);
        if (!isIdempotentMethod || !recovery.recoverable) {
          throw err;
        }
        await ensureRelayTunnelForUrl(rawUrl, { forceRefreshPop: recovery.forceRefreshPop });
        return relayBridge.fetchImpl(input, init);
      }
    },

    ensureRelayTunnelForUrl,

    async handleHttpRoute(pathname, body, sendJson) {
      if (!pathname.startsWith('/__relay/')) return false;
      const { svc } = await ensureRuntime();
      const cpOverride = (process.env.FLUX_RELAY_CONTROL_PLANE_URL || '').trim();
      const withCp = (payload) => (cpOverride ? { ...(payload || {}), controlPlaneUrl: cpOverride } : (payload || {}));
      switch (pathname) {
        case '/__relay/status':
          sendJson(await svc.getStatus());
          return true;
        case '/__relay/login':
          sendJson(await svc.login(withCp(body)));
          return true;
        case '/__relay/otp-request':
          sendJson(await svc.requestOtp(withCp(body)));
          return true;
        case '/__relay/otp-verify':
          sendJson(await svc.verifyOtp(withCp(body)));
          return true;
        case '/__relay/pre-auth-key':
          sendJson(await svc.createPreAuthKey(body || {}));
          return true;
        case '/__relay/rename-instance':
          sendJson(await svc.renameInstance(body || {}));
          return true;
        case '/__relay/update-instance-routes':
          sendJson(await svc.updateInstanceRoutes(body || {}));
          return true;
        case '/__relay/upsert-direct-instance':
          sendJson(await svc.upsertDirectInstance(body || {}));
          return true;
        case '/__relay/unbind-instance':
          sendJson(await svc.unbindInstance(body || {}));
          return true;
        case '/__relay/revoke-device':
          sendJson(await svc.revokeDevice(body || {}));
          return true;
        case '/__relay/disconnect-session':
          sendJson(await svc.disconnectSession(body || {}));
          return true;
        case '/__relay/update-gateway-access':
          sendJson(await svc.updateGatewayAccess(body || {}));
          return true;
        case '/__relay/reauthorize-device':
          sendJson(await svc.reauthorizeThisDevice());
          return true;
        case '/__relay/logout':
          sendJson(await svc.logout());
          return true;
        case '/__relay/refresh':
          sendJson(await svc.refreshInstances());
          return true;
        case '/__relay/connect':
          sendJson(await svc.connectInstance(body || {}));
          return true;
        case '/__relay/disconnect':
          sendJson({ ok: svc.disconnectInstance(String(body?.instanceId || '')) });
          return true;
        default:
          return false;
      }
    },

    handleWsUpgrade(req, clientSocket, rawTarget) {
      if (!isRelaySyntheticUrl(rawTarget)) return false;

      const key = req.headers['sec-websocket-key'];
      if (!key || typeof key !== 'string') {
        clientSocket.destroy();
        return true;
      }

      const accept = crypto.createHash('sha1').update(`${key}${WS_MAGIC_GUID}`).digest('base64');
      clientSocket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n'),
      );

      let socketId = null;
      let isOpen = false;
      let closed = false;
      let lastErrorMessage = '';
      const pendingSends = [];
      let recvBuf = Buffer.alloc(0);

      const closeClientWs = (rawCode, rawReason) => {
        if (closed || clientSocket.destroyed) return;
        closed = true;
        try {
          clientSocket.write(encodeWsCloseFrame(rawCode, rawReason));
          clientSocket.end();
        // gate-degrade: 客户端连接关闭时忽略对端已销毁的写异常
        } catch {
          clientSocket.destroy();
        }
      };

      void ensureRuntime()
        .then(({ svc }) => {
          if (closed || clientSocket.destroyed) return;
          socketId = svc.openRpcSocket(rawTarget, (ev) => {
            if (closed || clientSocket.destroyed) return;
            if (ev.kind === 'open') {
              isOpen = true;
              while (pendingSends.length > 0 && socketId !== null) {
                svc.sendRpcSocket(socketId, pendingSends.shift());
              }
              return;
            }
            if (ev.kind === 'message') {
              clientSocket.write(encodeWsTextFrame(ev.data ?? ''));
              return;
            }
            if (ev.kind === 'error') {
              if (ev.message) lastErrorMessage = String(ev.message);
              return;
            }
            if (ev.kind === 'close') {
              const reason = ev.reason || lastErrorMessage || '';
              closeClientWs(ev.code, reason);
            }
          });

          clientSocket.on('data', (chunk) => {
            if (closed) return;
            recvBuf = Buffer.concat([recvBuf, chunk]);
            const { frames, remaining } = parseClientWsFrames(recvBuf);
            recvBuf = remaining;
            for (const frame of frames) {
              if (frame.opcode === 0x08) {
                closed = true;
                if (socketId !== null) svc.closeRpcSocket(socketId, 1000, 'client_close');
                clientSocket.end();
                return;
              }
              if (frame.opcode === 0x09) {
                clientSocket.write(encodeWsPongFrame(frame.payload));
                continue;
              }
              if (frame.opcode !== 0x01) continue;
              const text = frame.payload.toString('utf8');
              if (isOpen && socketId !== null) {
                svc.sendRpcSocket(socketId, text);
              } else {
                pendingSends.push(text);
              }
            }
          });

          clientSocket.on('close', () => {
            if (!closed) {
              closed = true;
              if (socketId !== null) svc.closeRpcSocket(socketId, 1000, 'socket_closed');
            }
          });
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err ?? 'Relay bridge runtime failed');
          closeClientWs(1011, msg);
        });

      return true;
    },

    async disposeAll() {
      if (!runtimePromise) return;
      const rt = await runtimePromise;
      rt.svc.disposeAll();
    },

    async reset() {
      if (!runtimePromise) return;
      const pending = runtimePromise;
      runtimePromise = null;
      const rt = await pending;
      rt.svc.disposeAll();
    },
  };
}
