import {
  DEFAULT_CHUNK_LEN,
  THROTTLED_CHUNK_LEN,
} from './noise.js';
import {
  ByteQueue,
  encodeLengthPrefixedSubstream,
  SubstreamFrameAccumulator,
  type SubstreamFrameWire,
} from './proto.js';

export const YAMUX_VERSION = 0;
export const YAMUX_TYPE_DATA = 0;
export const YAMUX_TYPE_WINDOW_UPDATE = 1;
export const YAMUX_TYPE_PING = 2;
export const YAMUX_TYPE_GOAWAY = 3;

export const YAMUX_FLAG_SYN = 0x0001;
export const YAMUX_FLAG_ACK = 0x0002;
export const YAMUX_FLAG_FIN = 0x0004;
export const YAMUX_FLAG_RST = 0x0008;

export interface YamuxFrame {
  readonly frameType: number;
  readonly flags: number;
  readonly streamId: number;
  readonly length: number;
  readonly data: Uint8Array;
}

export function encodeYamuxFrame(frame: YamuxFrame): Uint8Array {
  const payloadLen = frame.frameType === YAMUX_TYPE_DATA ? frame.data.length : 0;
  const out = new Uint8Array(12 + payloadLen);
  const view = new DataView(out.buffer);
  out[0] = YAMUX_VERSION;
  out[1] = frame.frameType;
  view.setUint16(2, frame.flags, false);
  view.setUint32(4, frame.streamId, false);
  view.setUint32(8, frame.frameType === YAMUX_TYPE_DATA ? payloadLen : frame.length, false);
  if (payloadLen > 0) {
    out.set(frame.data, 12);
  }
  return out;
}

export class YamuxParser {
  private readonly queue = new ByteQueue();

  push(chunk: Uint8Array): YamuxFrame[] {
    this.queue.push(chunk);
    const frames: YamuxFrame[] = [];
    while (this.queue.length >= 12) {
      const hdr = this.queue.peek(12);
      const view = new DataView(hdr.buffer, hdr.byteOffset, 12);
      if (hdr[0] !== YAMUX_VERSION) {
        throw new Error(`Unsupported Yamux version: ${hdr[0]}`);
      }
      const frameType = hdr[1];
      const flags = view.getUint16(2, false);
      const streamId = view.getUint32(4, false);
      const length = view.getUint32(8, false);

      if (frameType === YAMUX_TYPE_DATA) {
        if (length > 1024 * 1024) {
          throw new Error(`Yamux frame too large: ${length}`);
        }
        if (this.queue.length < 12 + length) break;
        this.queue.skip(12);
        const data = this.queue.read(length);
        frames.push({ frameType, flags, streamId, length, data });
      } else {
        this.queue.skip(12);
        frames.push({ frameType, flags, streamId, length, data: new Uint8Array(0) });
      }
    }
    return frames;
  }
}

export interface YamuxStreamCallbacks {
  onFrame: (frame: SubstreamFrameWire, fin: boolean) => void;
  onClose: (reason?: string) => void;
}

/**
 * 优先级 Yamux 多路复用器：严格保证 `WS_TUNNEL` 帧先于 `HTTP_REQ` 批量流发送，
 * 并支持依据 `QuotaState` 动态收缩分片上限（低速 `<= 4,096 B`）。
 */
export class PrioritizedYamuxMux {
  private nextStreamId = 1;
  private maxChunkBytes = DEFAULT_CHUNK_LEN;
  private bulkWindowBytes = 65_536;
  private readonly highQueue: YamuxFrame[] = [];
  private readonly lowQueue: YamuxFrame[] = [];
  private draining = false;
  private readonly streams = new Map<
    number,
    { acc: SubstreamFrameAccumulator; callbacks: YamuxStreamCallbacks }
  >();
  private nextPingOpaque = 1;
  private readonly pendingPings = new Map<
    number,
    {
      resolve: (rttMs: number) => void;
      reject: (err: Error) => void;
      startedAt: number;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(
    private readonly sendCipherChunk: (plainBytes: Uint8Array) => Promise<void>,
    private readonly awaitWireBudget?: (minWireBytes: number, desiredWireBytes: number) => Promise<number>,
  ) {}

  public setThrottledProfile(throttled: boolean, recChunk?: number, recWindow?: number): void {
    if (throttled) {
      this.maxChunkBytes = Math.min(Math.max(recChunk ?? THROTTLED_CHUNK_LEN, 1024), THROTTLED_CHUNK_LEN);
      this.bulkWindowBytes = Math.min(Math.max(recWindow ?? 16_384, 8_192), 16_384);
    } else {
      this.maxChunkBytes = Math.min(Math.max(recChunk ?? DEFAULT_CHUNK_LEN, 4096), DEFAULT_CHUNK_LEN);
      this.bulkWindowBytes = Math.min(Math.max(recWindow ?? 65_536, 16_384), 262_144);
    }
  }

  public getLimits(): { maxChunkBytes: number; bulkWindowBytes: number } {
    return { maxChunkBytes: this.maxChunkBytes, bulkWindowBytes: this.bulkWindowBytes };
  }

  public allocateStream(callbacks: YamuxStreamCallbacks): number {
    const streamId = this.nextStreamId;
    this.nextStreamId += 2; // Client initiates odd stream IDs
    this.streams.set(streamId, {
      acc: new SubstreamFrameAccumulator(),
      callbacks,
    });
    return streamId;
  }

  public closeStream(streamId: number): void {
    this.streams.delete(streamId);
  }

  public abortStream(streamId: number): void {
    const existed = this.streams.delete(streamId);
    if (!existed) return;
    // Purge unsent low-priority bulk chunks for the aborted stream before emitting high-priority RST
    for (let i = this.lowQueue.length - 1; i >= 0; i -= 1) {
      if (this.lowQueue[i]?.streamId === streamId) {
        this.lowQueue.splice(i, 1);
      }
    }
    this.highQueue.push({
      frameType: YAMUX_TYPE_DATA,
      flags: YAMUX_FLAG_RST,
      streamId,
      length: 0,
      data: new Uint8Array(0),
    });
    this.scheduleDrain();
  }

  public sendPing(timeoutMs = 5_000): Promise<number> {
    const opaque = this.nextPingOpaque;
    this.nextPingOpaque = (this.nextPingOpaque % 0x7fffffff) + 1;
    const startedAt = Date.now();
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingPings.delete(opaque)) {
          reject(new Error(`Yamux ping timed out after ${timeoutMs}ms`));
        }
      }, Math.max(1, timeoutMs));
      timer.unref?.();
      this.pendingPings.set(opaque, { resolve, reject, startedAt, timer });
      this.highQueue.push({
        frameType: YAMUX_TYPE_PING,
        flags: YAMUX_FLAG_SYN,
        streamId: 0,
        length: opaque,
        data: new Uint8Array(0),
      });
      this.scheduleDrain();
    });
  }

  private rejectPendingPings(reason: string): void {
    for (const [opaque, entry] of this.pendingPings.entries()) {
      clearTimeout(entry.timer);
      this.pendingPings.delete(opaque);
      entry.reject(new Error(reason));
    }
  }

  public closeAllStreams(reason = 'mux closed'): void {
    this.rejectPendingPings(reason);
    for (const [id, entry] of this.streams.entries()) {
      entry.callbacks.onClose(reason);
      this.streams.delete(id);
    }
  }

  public enqueueSubstreamFrame(
    streamId: number,
    highPriority: boolean,
    frame: SubstreamFrameWire,
    opts: { syn?: boolean; fin?: boolean } = {},
  ): void {
    const encoded = encodeLengthPrefixedSubstream(frame);
    const maxData = Math.max(512, this.maxChunkBytes - 12);
    const target = highPriority ? this.highQueue : this.lowQueue;

    let offset = 0;
    while (offset < encoded.length) {
      const end = Math.min(offset + maxData, encoded.length);
      const isFirst = offset === 0;
      const isLast = end === encoded.length;
      let flags = 0;
      if (isFirst && opts.syn) flags |= YAMUX_FLAG_SYN;
      if (isLast && opts.fin) flags |= YAMUX_FLAG_FIN;
      target.push({
        frameType: YAMUX_TYPE_DATA,
        flags,
        streamId,
        length: end - offset,
        data: encoded.subarray(offset, end),
      });
      offset = end;
    }
    this.scheduleDrain();
  }

  public dequeueNextFrame(): YamuxFrame | undefined {
    if (this.highQueue.length > 0) return this.highQueue.shift();
    if (this.lowQueue.length > 0) return this.lowQueue.shift();
    return undefined;
  }

  private dequeueNextWithQueue(): { frame: YamuxFrame; isHigh: boolean } | undefined {
    if (this.highQueue.length > 0) {
      const frame = this.highQueue.shift();
      return frame ? { frame, isHigh: true } : undefined;
    }
    if (this.lowQueue.length > 0) {
      const frame = this.lowQueue.shift();
      return frame ? { frame, isHigh: false } : undefined;
    }
    return undefined;
  }

  private scheduleDrain(): void {
    if (this.draining) return;
    this.draining = true;
    void (async () => {
      try {
        while (true) {
          const item = this.dequeueNextWithQueue();
          if (!item) break;
          let { frame } = item;
          const isSplittableData = frame.frameType === YAMUX_TYPE_DATA && frame.data.length > 0;
          const desiredWire = 12 + (isSplittableData ? frame.data.length : 0) + 16;
          if (this.awaitWireBudget) {
            const minWire = isSplittableData ? 12 + 1 + 16 : 12 + 16;
            const allowedWire = await this.awaitWireBudget(minWire, desiredWire);
            if (isSplittableData && desiredWire > allowedWire) {
              const takeLen = Math.max(1, allowedWire - 12 - 16);
              if (takeLen < frame.data.length) {
                const remainder: YamuxFrame = {
                  frameType: YAMUX_TYPE_DATA,
                  flags: frame.flags & ~YAMUX_FLAG_SYN,
                  streamId: frame.streamId,
                  length: frame.data.length - takeLen,
                  data: frame.data.subarray(takeLen),
                };
                frame = {
                  frameType: YAMUX_TYPE_DATA,
                  flags: frame.flags & ~YAMUX_FLAG_FIN,
                  streamId: frame.streamId,
                  length: takeLen,
                  data: frame.data.subarray(0, takeLen),
                };
                if (this.streams.has(frame.streamId)) {
                  if (item.isHigh) {
                    this.highQueue.unshift(remainder);
                  } else {
                    this.lowQueue.unshift(remainder);
                  }
                }
              }
            }
          }
          await this.sendCipherChunk(encodeYamuxFrame(frame));
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        this.rejectPendingPings(reason);
        for (const [id, entry] of this.streams.entries()) {
          entry.callbacks.onClose(reason);
          this.streams.delete(id);
        }
      } finally {
        this.draining = false;
        if (this.highQueue.length > 0 || this.lowQueue.length > 0) {
          this.scheduleDrain();
        }
      }
    })();
  }

  public handleInboundYamuxFrame(yf: YamuxFrame): void {
    if (yf.frameType === YAMUX_TYPE_PING) {
      if ((yf.flags & YAMUX_FLAG_SYN) !== 0) {
        this.highQueue.push({
          frameType: YAMUX_TYPE_PING,
          flags: YAMUX_FLAG_ACK,
          streamId: 0,
          length: yf.length,
          data: new Uint8Array(0),
        });
        this.scheduleDrain();
        return;
      }
      if ((yf.flags & YAMUX_FLAG_ACK) !== 0) {
        const pending = this.pendingPings.get(yf.length);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingPings.delete(yf.length);
          pending.resolve(Math.max(0, Date.now() - pending.startedAt));
        }
        return;
      }
      return;
    }
    if (yf.frameType !== YAMUX_TYPE_DATA) return;

    // Silently discard trailing DATA for unknown/already-aborted stream IDs (N-1 Old Sidecar safety)
    const entry = this.streams.get(yf.streamId);
    if (!entry) return;

    const isFin = (yf.flags & YAMUX_FLAG_FIN) !== 0;
    const isRst = (yf.flags & YAMUX_FLAG_RST) !== 0;
    if (isRst) {
      this.streams.delete(yf.streamId);
      entry.callbacks.onClose('stream reset by peer');
      return;
    }
    if (yf.data.length > 0) {
      const subFrames = entry.acc.push(yf.data);
      for (const sf of subFrames) {
        entry.callbacks.onFrame(sf, isFin);
      }
    }
    if (isFin) {
      this.streams.delete(yf.streamId);
      entry.callbacks.onClose();
    }
  }
}
