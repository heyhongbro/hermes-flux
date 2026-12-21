/**
 * 零外部依赖 Proto3 线缆编解码器（严格对齐 `protocol/proto/tunnel_frame.proto` 与 `control_commands.proto` 字段编号）。
 */

export const TRANSPORT_PROFILE_V1 = 1;
export const TRANSPORT_PROFILE_V2 = 2;
export const MAX_AGENT_VERSION_LEN = 64;

const utf8EncoderProto = new TextEncoder();
const utf8DecoderProto = new TextDecoder();

/**
 * Clamp and sanitize an advertised agent version string to <= 64 UTF-8 bytes without ASCII control chars.
 */
export function clampAgentVersion(raw: string): string {
  const clean = (raw || '').replace(/[\u0000-\u001f\u007f]/g, '');
  let bytes = utf8EncoderProto.encode(clean);
  if (bytes.length <= MAX_AGENT_VERSION_LEN) {
    return clean;
  }
  let end = MAX_AGENT_VERSION_LEN;
  // Walk back from any UTF-8 continuation byte (10xxxxxx) so we never split a multi-byte scalar.
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  bytes = bytes.subarray(0, end);
  return utf8DecoderProto.decode(bytes);
}

/**
 * Hop-by-hop monotonic profile negotiation: omitted/0 peer profile defaults to V1 (1).
 */
export function negotiateTransportProfile(localMax: number, peerAdvertised: number): number {
  const local = Math.max(TRANSPORT_PROFILE_V1, Math.trunc(localMax || TRANSPORT_PROFILE_V1));
  const peer =
    typeof peerAdvertised === 'number' && Number.isFinite(peerAdvertised) && peerAdvertised > 0
      ? Math.trunc(peerAdvertised)
      : TRANSPORT_PROFILE_V1;
  return Math.max(TRANSPORT_PROFILE_V1, Math.min(local, peer));
}

export interface SignedEnvelopeWire {
  keyId: string;
  payloadBytes: Uint8Array;
  signature: Uint8Array;
}

export interface AuthHelloWire {
  popTicket: Uint8Array;
  transportProfile?: number;
  agentVersion?: string;
}

export interface AuthAckWire {
  ok: boolean;
  popId: string;
  errorCode: string;
  transportProfile?: number;
  agentVersion?: string;
}

export interface ConnectReqWire {
  instanceId: string;
  clientPubKey: Uint8Array;
  tunnelKind: string;
}

export interface ConnectAckWire {
  ok: boolean;
  errorCode: string;
}

export interface NoiseDataWire {
  ciphertext: Uint8Array;
}

export interface SessionCreditWire {
  creditBytes: number;
}

export interface QuotaStateWire {
  throttled: boolean;
  sustainedBps: number;
  throttledBps: number;
  recommendedChunkBytes: number;
  recommendedWindowBytes: number;
  monthlyRemainingBytes: number;
  attachmentWarnBytes: number;
}

export interface PingPongWire {
  isPong: boolean;
  nonce: number;
  timestampMs: number;
}

export interface ClientDisconnectWire {
  closeCode: number;
  reason: string;
}

export type TunnelFrameBody =
  | { kind: 'authHello'; value: AuthHelloWire }
  | { kind: 'authAck'; value: AuthAckWire }
  | { kind: 'connectReq'; value: ConnectReqWire }
  | { kind: 'connectAck'; value: ConnectAckWire }
  | { kind: 'noiseData'; value: NoiseDataWire }
  | { kind: 'sessionCredit'; value: SessionCreditWire }
  | { kind: 'quotaState'; value: QuotaStateWire }
  | { kind: 'cmdEnvelope'; value: SignedEnvelopeWire }
  | { kind: 'pingPong'; value: PingPongWire }
  | { kind: 'clientDisconnect'; value: ClientDisconnectWire };

export interface TunnelFrameWire {
  version: number;
  clientId: string;
  transportEpoch: number;
  body?: TunnelFrameBody;
}

export interface HttpHeaderWire {
  name: string;
  value: string;
}

export interface HttpReqHeadWire {
  method: string;
  path: string;
  query: string;
  headers: HttpHeaderWire[];
  hasBody: boolean;
}

export interface HttpResHeadWire {
  status: number;
  headers: HttpHeaderWire[];
  hasBody: boolean;
}

export interface HttpBodyChunkWire {
  data: Uint8Array;
  eof: boolean;
}

export interface WsOpenWire {
  path: string;
  query: string;
}

export interface WsOpenAckWire {
  ok: boolean;
  status: number;
  errorMessage: string;
}

export interface WsFrameWire {
  isBinary: boolean;
  data: Uint8Array;
}

export interface WsCloseWire {
  code: number;
  reason: string;
}

export interface StreamErrorWire {
  code: string;
  message: string;
}

export type SubstreamPayload =
  | { kind: 'httpReqHead'; value: HttpReqHeadWire }
  | { kind: 'httpResHead'; value: HttpResHeadWire }
  | { kind: 'httpBodyChunk'; value: HttpBodyChunkWire }
  | { kind: 'wsOpen'; value: WsOpenWire }
  | { kind: 'wsOpenAck'; value: WsOpenAckWire }
  | { kind: 'wsFrame'; value: WsFrameWire }
  | { kind: 'wsClose'; value: WsCloseWire }
  | { kind: 'streamError'; value: StreamErrorWire };

export interface SubstreamFrameWire {
  payload?: SubstreamPayload;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export const MAX_SUBSTREAM_FRAME_LEN = 1024 * 1024;

class ProtoWriter {
  private readonly chunks: Uint8Array[] = [];
  private totalLen = 0;

  writeVarint(value: number | bigint): void {
    let v = typeof value === 'bigint' ? value : BigInt(Math.max(0, Math.trunc(value)));
    const out: number[] = [];
    while (v >= 0x80n) {
      out.push(Number(v & 0x7fn) | 0x80);
      v >>= 7n;
    }
    out.push(Number(v));
    this.pushRaw(Uint8Array.from(out));
  }

  writeTag(fieldNumber: number, wireType: number): void {
    this.writeVarint((fieldNumber << 3) | wireType);
  }

  writeUint(fieldNumber: number, value: number): void {
    if (value === 0) return;
    this.writeTag(fieldNumber, 0);
    this.writeVarint(value);
  }

  writeBool(fieldNumber: number, value: boolean): void {
    if (!value) return;
    this.writeTag(fieldNumber, 0);
    this.writeVarint(1);
  }

  writeBytes(fieldNumber: number, data: Uint8Array): void {
    if (data.length === 0) return;
    this.writeTag(fieldNumber, 2);
    this.writeVarint(data.length);
    this.pushRaw(data);
  }

  writeString(fieldNumber: number, str: string): void {
    if (!str) return;
    this.writeBytes(fieldNumber, utf8Encoder.encode(str));
  }

  writeSubmessage(fieldNumber: number, fn: (w: ProtoWriter) => void): void {
    const sub = new ProtoWriter();
    fn(sub);
    const bytes = sub.finish();
    this.writeTag(fieldNumber, 2);
    this.writeVarint(bytes.length);
    this.pushRaw(bytes);
  }

  private pushRaw(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.totalLen += bytes.length;
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.totalLen);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}

class ProtoReader {
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  eof(): boolean {
    return this.pos >= this.buf.length;
  }

  readVarintBig(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.buf.length) {
      const byte = this.buf[this.pos++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 63n) {
        throw new Error('Varint overflow in protobuf frame');
      }
    }
    throw new Error('Truncated varint in protobuf frame');
  }

  readVarintNum(): number {
    return Number(this.readVarintBig());
  }

  readBytes(): Uint8Array {
    const len = this.readVarintNum();
    if (len < 0 || this.pos + len > this.buf.length) {
      throw new Error('Truncated bytes field in protobuf frame');
    }
    const slice = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readString(): string {
    return utf8Decoder.decode(this.readBytes());
  }

  skipField(wireType: number): void {
    if (wireType === 0) {
      this.readVarintBig();
    } else if (wireType === 1) {
      if (this.pos + 8 > this.buf.length) {
        throw new Error('Truncated 64-bit field in protobuf frame');
      }
      this.pos += 8;
    } else if (wireType === 2) {
      const len = this.readVarintNum();
      if (!Number.isSafeInteger(len) || len < 0 || this.pos + len > this.buf.length) {
        throw new Error('Truncated length-delimited field in protobuf frame');
      }
      this.pos += len;
    } else if (wireType === 5) {
      if (this.pos + 4 > this.buf.length) {
        throw new Error('Truncated 32-bit field in protobuf frame');
      }
      this.pos += 4;
    } else {
      throw new Error(`Unsupported protobuf wireType: ${wireType}`);
    }
  }
}

function writeSignedEnvelope(w: ProtoWriter, env: SignedEnvelopeWire): void {
  w.writeString(1, env.keyId);
  w.writeBytes(2, env.payloadBytes);
  w.writeBytes(3, env.signature);
}

function readSignedEnvelope(bytes: Uint8Array): SignedEnvelopeWire {
  const r = new ProtoReader(bytes);
  let keyId = '';
  let payloadBytes: Uint8Array = new Uint8Array(0);
  let signature: Uint8Array = new Uint8Array(0);
  while (!r.eof()) {
    const tag = r.readVarintNum();
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (fn === 1 && wt === 2) keyId = r.readString();
    else if (fn === 2 && wt === 2) payloadBytes = r.readBytes();
    else if (fn === 3 && wt === 2) signature = r.readBytes();
    else r.skipField(wt);
  }
  return { keyId, payloadBytes, signature };
}

export function encodeTunnelFrame(frame: TunnelFrameWire): Uint8Array {
  const w = new ProtoWriter();
  w.writeUint(1, frame.version);
  w.writeString(2, frame.clientId);
  w.writeUint(3, frame.transportEpoch);

  if (frame.body) {
    switch (frame.body.kind) {
      case 'authHello': {
        const v = frame.body.value;
        w.writeSubmessage(10, (s) => {
          s.writeBytes(1, v.popTicket);
          if (v.transportProfile !== undefined && v.transportProfile > 0) {
            s.writeUint(2, v.transportProfile);
          }
          if (v.agentVersion !== undefined && v.agentVersion.length > 0) {
            s.writeString(3, clampAgentVersion(v.agentVersion));
          }
        });
        break;
      }
      case 'authAck': {
        const v = frame.body.value;
        w.writeSubmessage(11, (s) => {
          s.writeBool(1, v.ok);
          s.writeString(2, v.popId);
          s.writeString(3, v.errorCode);
          if (v.transportProfile !== undefined && v.transportProfile > 0) {
            s.writeUint(4, v.transportProfile);
          }
          if (v.agentVersion !== undefined && v.agentVersion.length > 0) {
            s.writeString(5, clampAgentVersion(v.agentVersion));
          }
        });
        break;
      }
      case 'connectReq': {
        const v = frame.body.value;
        w.writeSubmessage(12, (s) => {
          s.writeString(1, v.instanceId);
          s.writeBytes(2, v.clientPubKey);
          s.writeString(3, v.tunnelKind);
        });
        break;
      }
      case 'connectAck': {
        const v = frame.body.value;
        w.writeSubmessage(13, (s) => {
          s.writeBool(1, v.ok);
          s.writeString(2, v.errorCode);
        });
        break;
      }
      case 'noiseData': {
        const v = frame.body.value;
        w.writeSubmessage(14, (s) => s.writeBytes(1, v.ciphertext));
        break;
      }
      case 'sessionCredit': {
        const v = frame.body.value;
        w.writeSubmessage(15, (s) => s.writeUint(1, v.creditBytes));
        break;
      }
      case 'quotaState': {
        const v = frame.body.value;
        w.writeSubmessage(16, (s) => {
          s.writeBool(1, v.throttled);
          s.writeUint(2, v.sustainedBps);
          s.writeUint(3, v.throttledBps);
          s.writeUint(4, v.recommendedChunkBytes);
          s.writeUint(5, v.recommendedWindowBytes);
          s.writeUint(6, v.monthlyRemainingBytes);
          s.writeUint(7, v.attachmentWarnBytes);
        });
        break;
      }
      case 'cmdEnvelope': {
        const v = frame.body.value;
        w.writeSubmessage(17, (s) => writeSignedEnvelope(s, v));
        break;
      }
      case 'pingPong': {
        const v = frame.body.value;
        w.writeSubmessage(18, (s) => {
          s.writeBool(1, v.isPong);
          s.writeUint(2, v.nonce);
          s.writeUint(3, v.timestampMs);
        });
        break;
      }
      case 'clientDisconnect': {
        const v = frame.body.value;
        w.writeSubmessage(19, (s) => {
          s.writeUint(1, v.closeCode);
          s.writeString(2, v.reason);
        });
        break;
      }
    }
  }
  return w.finish();
}

export function decodeTunnelFrame(bytes: Uint8Array): TunnelFrameWire {
  const r = new ProtoReader(bytes);
  let version = 0;
  let clientId = '';
  let transportEpoch = 0;
  let body: TunnelFrameBody | undefined;

  while (!r.eof()) {
    const tag = r.readVarintNum();
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (fn === 1 && wt === 0) version = r.readVarintNum();
    else if (fn === 2 && wt === 2) clientId = r.readString();
    else if (fn === 3 && wt === 0) transportEpoch = r.readVarintNum();
    else if (fn === 10 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      let popTicket: Uint8Array = new Uint8Array(0);
      let transportProfile: number | undefined;
      let agentVersion: string | undefined;
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 2) popTicket = sr.readBytes();
        else if (sfn === 2 && swt === 0) transportProfile = sr.readVarintNum();
        else if (sfn === 3 && swt === 2) agentVersion = clampAgentVersion(sr.readString());
        else sr.skipField(swt);
      }
      body = {
        kind: 'authHello',
        value: {
          popTicket,
          ...(transportProfile !== undefined ? { transportProfile } : {}),
          ...(agentVersion !== undefined ? { agentVersion } : {}),
        },
      };
    } else if (fn === 11 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      let ok = false;
      let popId = '';
      let errorCode = '';
      let transportProfile: number | undefined;
      let agentVersion: string | undefined;
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) ok = sr.readVarintNum() !== 0;
        else if (sfn === 2 && swt === 2) popId = sr.readString();
        else if (sfn === 3 && swt === 2) errorCode = sr.readString();
        else if (sfn === 4 && swt === 0) transportProfile = sr.readVarintNum();
        else if (sfn === 5 && swt === 2) agentVersion = clampAgentVersion(sr.readString());
        else sr.skipField(swt);
      }
      body = {
        kind: 'authAck',
        value: {
          ok,
          popId,
          errorCode,
          ...(transportProfile !== undefined ? { transportProfile } : {}),
          ...(agentVersion !== undefined ? { agentVersion } : {}),
        },
      };
    } else if (fn === 12 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      let instanceId = '';
      let clientPubKey: Uint8Array = new Uint8Array(0);
      let tunnelKind = '';
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 2) instanceId = sr.readString();
        else if (sfn === 2 && swt === 2) clientPubKey = sr.readBytes();
        else if (sfn === 3 && swt === 2) tunnelKind = sr.readString();
        else sr.skipField(swt);
      }
      body = { kind: 'connectReq', value: { instanceId, clientPubKey, tunnelKind } };
    } else if (fn === 13 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      let ok = false;
      let errorCode = '';
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) ok = sr.readVarintNum() !== 0;
        else if (sfn === 2 && swt === 2) errorCode = sr.readString();
        else sr.skipField(swt);
      }
      body = { kind: 'connectAck', value: { ok, errorCode } };
    } else if (fn === 14 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      let ciphertext: Uint8Array = new Uint8Array(0);
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        if ((st >>> 3) === 1 && (st & 7) === 2) ciphertext = sr.readBytes();
        else sr.skipField(st & 7);
      }
      body = { kind: 'noiseData', value: { ciphertext } };
    } else if (fn === 15 && wt === 0) {
      r.skipField(wt);
    } else if (fn === 15 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      let creditBytes = 0;
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        if ((st >>> 3) === 1 && (st & 7) === 0) creditBytes = sr.readVarintNum();
        else sr.skipField(st & 7);
      }
      body = { kind: 'sessionCredit', value: { creditBytes } };
    } else if (fn === 16 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      const qs: QuotaStateWire = {
        throttled: false,
        sustainedBps: 0,
        throttledBps: 0,
        recommendedChunkBytes: 0,
        recommendedWindowBytes: 0,
        monthlyRemainingBytes: 0,
        attachmentWarnBytes: 0,
      };
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) qs.throttled = sr.readVarintNum() !== 0;
        else if (sfn === 2 && swt === 0) qs.sustainedBps = sr.readVarintNum();
        else if (sfn === 3 && swt === 0) qs.throttledBps = sr.readVarintNum();
        else if (sfn === 4 && swt === 0) qs.recommendedChunkBytes = sr.readVarintNum();
        else if (sfn === 5 && swt === 0) qs.recommendedWindowBytes = sr.readVarintNum();
        else if (sfn === 6 && swt === 0) qs.monthlyRemainingBytes = sr.readVarintNum();
        else if (sfn === 7 && swt === 0) qs.attachmentWarnBytes = sr.readVarintNum();
        else sr.skipField(swt);
      }
      body = { kind: 'quotaState', value: qs };
    } else if (fn === 17 && wt === 2) {
      body = { kind: 'cmdEnvelope', value: readSignedEnvelope(r.readBytes()) };
    } else if (fn === 18 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      let isPong = false;
      let nonce = 0;
      let timestampMs = 0;
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) isPong = sr.readVarintNum() !== 0;
        else if (sfn === 2 && swt === 0) nonce = sr.readVarintNum();
        else if (sfn === 3 && swt === 0) timestampMs = sr.readVarintNum();
        else sr.skipField(swt);
      }
      body = { kind: 'pingPong', value: { isPong, nonce, timestampMs } };
    } else if (fn === 19 && wt === 2) {
      const sr = new ProtoReader(r.readBytes());
      let closeCode = 0;
      let reason = '';
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) closeCode = sr.readVarintNum();
        else if (sfn === 2 && swt === 2) reason = sr.readString();
        else sr.skipField(swt);
      }
      body = { kind: 'clientDisconnect', value: { closeCode, reason } };
    } else {
      r.skipField(wt);
    }
  }

  return { version, clientId, transportEpoch, ...(body ? { body } : {}) };
}

function writeHeaders(w: ProtoWriter, fieldNum: number, headers: readonly HttpHeaderWire[]): void {
  for (const h of headers) {
    w.writeSubmessage(fieldNum, (s) => {
      s.writeString(1, h.name);
      s.writeString(2, h.value);
    });
  }
}

function readHeader(bytes: Uint8Array): HttpHeaderWire {
  const r = new ProtoReader(bytes);
  let name = '';
  let value = '';
  while (!r.eof()) {
    const tag = r.readVarintNum();
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (fn === 1 && wt === 2) name = r.readString();
    else if (fn === 2 && wt === 2) value = r.readString();
    else r.skipField(wt);
  }
  return { name, value };
}

export function encodeSubstreamFrame(frame: SubstreamFrameWire): Uint8Array {
  const w = new ProtoWriter();
  if (frame.payload) {
    switch (frame.payload.kind) {
      case 'httpReqHead': {
        const v = frame.payload.value;
        w.writeSubmessage(1, (s) => {
          s.writeString(1, v.method);
          s.writeString(2, v.path);
          s.writeString(3, v.query);
          writeHeaders(s, 4, v.headers);
          s.writeBool(5, v.hasBody);
        });
        break;
      }
      case 'httpResHead': {
        const v = frame.payload.value;
        w.writeSubmessage(2, (s) => {
          s.writeUint(1, v.status);
          writeHeaders(s, 2, v.headers);
          s.writeBool(3, v.hasBody);
        });
        break;
      }
      case 'httpBodyChunk': {
        const v = frame.payload.value;
        w.writeSubmessage(3, (s) => {
          s.writeBytes(1, v.data);
          s.writeBool(2, v.eof);
        });
        break;
      }
      case 'wsOpen': {
        const v = frame.payload.value;
        w.writeSubmessage(4, (s) => {
          s.writeString(1, v.path);
          s.writeString(2, v.query);
        });
        break;
      }
      case 'wsOpenAck': {
        const v = frame.payload.value;
        w.writeSubmessage(5, (s) => {
          s.writeBool(1, v.ok);
          s.writeUint(2, v.status);
          s.writeString(3, v.errorMessage);
        });
        break;
      }
      case 'wsFrame': {
        const v = frame.payload.value;
        w.writeSubmessage(6, (s) => {
          s.writeBool(1, v.isBinary);
          s.writeBytes(2, v.data);
        });
        break;
      }
      case 'wsClose': {
        const v = frame.payload.value;
        w.writeSubmessage(7, (s) => {
          s.writeUint(1, v.code);
          s.writeString(2, v.reason);
        });
        break;
      }
      case 'streamError': {
        const v = frame.payload.value;
        w.writeSubmessage(8, (s) => {
          s.writeString(1, v.code);
          s.writeString(2, v.message);
        });
        break;
      }
    }
  }
  return w.finish();
}

export function decodeSubstreamFrame(bytes: Uint8Array): SubstreamFrameWire {
  const r = new ProtoReader(bytes);
  let payload: SubstreamPayload | undefined;
  while (!r.eof()) {
    const tag = r.readVarintNum();
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (wt !== 2) {
      r.skipField(wt);
      continue;
    }
    const sr = new ProtoReader(r.readBytes());
    if (fn === 1) {
      let method = '';
      let path = '';
      let query = '';
      const headers: HttpHeaderWire[] = [];
      let hasBody = false;
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 2) method = sr.readString();
        else if (sfn === 2 && swt === 2) path = sr.readString();
        else if (sfn === 3 && swt === 2) query = sr.readString();
        else if (sfn === 4 && swt === 2) headers.push(readHeader(sr.readBytes()));
        else if (sfn === 5 && swt === 0) hasBody = sr.readVarintNum() !== 0;
        else sr.skipField(swt);
      }
      payload = { kind: 'httpReqHead', value: { method, path, query, headers, hasBody } };
    } else if (fn === 2) {
      let status = 0;
      const headers: HttpHeaderWire[] = [];
      let hasBody = false;
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) status = sr.readVarintNum();
        else if (sfn === 2 && swt === 2) headers.push(readHeader(sr.readBytes()));
        else if (sfn === 3 && swt === 0) hasBody = sr.readVarintNum() !== 0;
        else sr.skipField(swt);
      }
      payload = { kind: 'httpResHead', value: { status, headers, hasBody } };
    } else if (fn === 3) {
      let data: Uint8Array = new Uint8Array(0);
      let eof = false;
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 2) data = sr.readBytes();
        else if (sfn === 2 && swt === 0) eof = sr.readVarintNum() !== 0;
        else sr.skipField(swt);
      }
      payload = { kind: 'httpBodyChunk', value: { data, eof } };
    } else if (fn === 4) {
      let path = '';
      let query = '';
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 2) path = sr.readString();
        else if (sfn === 2 && swt === 2) query = sr.readString();
        else sr.skipField(swt);
      }
      payload = { kind: 'wsOpen', value: { path, query } };
    } else if (fn === 5) {
      let ok = false;
      let status = 0;
      let errorMessage = '';
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) ok = sr.readVarintNum() !== 0;
        else if (sfn === 2 && swt === 0) status = sr.readVarintNum();
        else if (sfn === 3 && swt === 2) errorMessage = sr.readString();
        else sr.skipField(swt);
      }
      payload = { kind: 'wsOpenAck', value: { ok, status, errorMessage } };
    } else if (fn === 6) {
      let isBinary = false;
      let data: Uint8Array = new Uint8Array(0);
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) isBinary = sr.readVarintNum() !== 0;
        else if (sfn === 2 && swt === 2) data = sr.readBytes();
        else sr.skipField(swt);
      }
      payload = { kind: 'wsFrame', value: { isBinary, data } };
    } else if (fn === 7) {
      let code = 0;
      let reason = '';
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 0) code = sr.readVarintNum();
        else if (sfn === 2 && swt === 2) reason = sr.readString();
        else sr.skipField(swt);
      }
      payload = { kind: 'wsClose', value: { code, reason } };
    } else if (fn === 8) {
      let code = '';
      let message = '';
      while (!sr.eof()) {
        const st = sr.readVarintNum();
        const sfn = st >>> 3;
        const swt = st & 7;
        if (sfn === 1 && swt === 2) code = sr.readString();
        else if (sfn === 2 && swt === 2) message = sr.readString();
        else sr.skipField(swt);
      }
      payload = { kind: 'streamError', value: { code, message } };
    }
  }
  return payload ? { payload } : {};
}

export function encodeLengthPrefixedSubstream(frame: SubstreamFrameWire): Uint8Array {
  const body = encodeSubstreamFrame(frame);
  if (body.length > MAX_SUBSTREAM_FRAME_LEN) {
    throw new Error(`Substream frame exceeds ${MAX_SUBSTREAM_FRAME_LEN}B limit`);
  }
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, body.length, false);
  out.set(body, 4);
  return out;
}

export class ByteQueue {
  private chunks: Uint8Array[] = [];
  private headIdx = 0;
  private headOffset = 0;
  private bufferedBytes = 0;

  get length(): number {
    return this.bufferedBytes;
  }

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
  }

  peek(n: number): Uint8Array {
    if (n <= 0) return new Uint8Array(0);
    const first = this.chunks[this.headIdx];
    if (first && first.length - this.headOffset >= n) {
      return first.subarray(this.headOffset, this.headOffset + n);
    }
    const out = new Uint8Array(n);
    let copied = 0;
    let idx = this.headIdx;
    let off = this.headOffset;
    while (copied < n && idx < this.chunks.length) {
      const c = this.chunks[idx]!;
      const avail = c.length - off;
      const take = Math.min(avail, n - copied);
      out.set(c.subarray(off, off + take), copied);
      copied += take;
      idx += 1;
      off = 0;
    }
    return out;
  }

  skip(n: number): void {
    let rem = Math.min(n, this.bufferedBytes);
    this.bufferedBytes -= rem;
    while (rem > 0 && this.headIdx < this.chunks.length) {
      const first = this.chunks[this.headIdx]!;
      const avail = first.length - this.headOffset;
      if (rem < avail) {
        this.headOffset += rem;
        return;
      }
      rem -= avail;
      this.headIdx += 1;
      this.headOffset = 0;
    }
    this.compact();
  }

  read(n: number): Uint8Array {
    if (n <= 0) return new Uint8Array(0);
    const first = this.chunks[this.headIdx];
    if (first && first.length - this.headOffset >= n) {
      const out = first.slice(this.headOffset, this.headOffset + n);
      this.headOffset += n;
      this.bufferedBytes -= n;
      if (this.headOffset >= first.length) {
        this.headIdx += 1;
        this.headOffset = 0;
        this.compact();
      }
      return out;
    }
    const out = new Uint8Array(n);
    let copied = 0;
    while (copied < n && this.headIdx < this.chunks.length) {
      const c = this.chunks[this.headIdx]!;
      const avail = c.length - this.headOffset;
      const take = Math.min(avail, n - copied);
      out.set(c.subarray(this.headOffset, this.headOffset + take), copied);
      copied += take;
      this.bufferedBytes -= take;
      if (take < avail) {
        this.headOffset += take;
      } else {
        this.headIdx += 1;
        this.headOffset = 0;
      }
    }
    this.compact();
    return out;
  }

  private compact(): void {
    if (this.bufferedBytes === 0) {
      this.chunks.length = 0;
      this.headIdx = 0;
      this.headOffset = 0;
      return;
    }
    if (this.headIdx > 64 && this.headIdx * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.headIdx);
      this.headIdx = 0;
    }
  }
}

export class SubstreamFrameAccumulator {
  private readonly queue = new ByteQueue();

  push(chunk: Uint8Array): SubstreamFrameWire[] {
    this.queue.push(chunk);
    const frames: SubstreamFrameWire[] = [];
    while (this.queue.length >= 4) {
      const hdr = this.queue.peek(4);
      const len = new DataView(hdr.buffer, hdr.byteOffset, 4).getUint32(0, false);
      if (len > MAX_SUBSTREAM_FRAME_LEN) {
        throw new Error(`Substream frame exceeds ${MAX_SUBSTREAM_FRAME_LEN}B limit`);
      }
      if (this.queue.length < 4 + len) break;
      this.queue.skip(4);
      const body = this.queue.read(len);
      frames.push(decodeSubstreamFrame(body));
    }
    return frames;
  }
}
