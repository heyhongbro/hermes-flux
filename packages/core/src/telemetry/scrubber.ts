import type { SanitizedStackFrame, TelemetryErrorCategory } from './types.js';

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure-JS synchronous SHA-256 hex digest (works identically in Node, Electron, and WebViews).
 */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t += 1) {
      const s0 = ((w[t - 15] >>> 7) | (w[t - 15] << 25)) ^ ((w[t - 15] >>> 18) | (w[t - 15] << 14)) ^ (w[t - 15] >>> 3);
      const s1 = ((w[t - 2] >>> 17) | (w[t - 2] << 15)) ^ ((w[t - 2] >>> 19) | (w[t - 2] << 13)) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let t = 0; t < 64; t += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export function generateUuidV4(): string {
  const gCrypto = globalThis.crypto;
  if (gCrypto && typeof gCrypto.randomUUID === 'function') {
    return gCrypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
    gCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function scrubTextTokens(raw: string): string {
  return raw
    .replace(/file:\/\/\/[A-Za-z]:[^\s)"']+/gi, '<LOCAL_FILE>')
    .replace(/file:\/\/[^\s)"']+/gi, '<LOCAL_FILE>')
    .replace(/[A-Za-z]:\\Users\\[^\\/\r\n]+\\[^\s)"']*/gi, '<USER_PATH>')
    .replace(/[A-Za-z]:\\Users\\[^\\/\s)"']+/gi, '<USER_PATH>')
    .replace(/\/Users\/[^/\r\n]+\/[^\s)"']*/gi, '<USER_PATH>')
    .replace(/\/Users\/[^/\s)"']+/gi, '<USER_PATH>')
    .replace(/\/home\/[^/\r\n]+\/[^\s)"']*/gi, '<USER_PATH>')
    .replace(/\/home\/[^/\s)"']+/gi, '<USER_PATH>')
    .replace(/https?:\/\/[^\s)"']+/gi, '<URL>')
    .replace(/wss?:\/\/[^\s)"']+/gi, '<WS_URL>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<EMAIL>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<IP>')
    .replace(/\b(?:Bearer\s+)?[A-Za-z0-9_-]{24,}\b/gi, (m) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(m) ? m : '<TOKEN>',
    );
}

export function scrubStackFile(raw: string): string {
  let s = raw.trim();
  s = s.replace(/^file:\/\/\/[A-Za-z]:/i, '').replace(/^file:\/\//i, '');
  s = s.replace(/[A-Za-z]:\\Users\\[^\\/]+/gi, '<USER>');
  s = s.replace(/\/Users\/[^/]+/gi, '<USER>');
  s = s.replace(/\/home\/[^/]+/gi, '<USER>');
  s = s.replace(/https?:\/\/[^\s/]+/gi, '<ORIGIN>');
  s = s.split('?')[0].split('#')[0];
  const parts = s.split(/[/\\]+/).filter(Boolean);
  const tail = parts.slice(-2).join('/');
  return (tail || 'unknown').replace(/[^A-Za-z0-9._:/<>-]/g, '_').slice(0, 80);
}

const STACK_LINE_RE = /^\s*at\s+(?:(?<fn>[^\s(]+)\s+\()?(?<file>[^()]+?):(?<line>\d+):(?<col>\d+)\)?/;
const JSC_STACK_LINE_RE =
  /^\s*(?:(?<fn>[^\s@]*)@)?(?<file>(?:https?:|file:|capacitor:|ionic:|\/)[^:\s]+|[^\s@]+\.[a-z]{2,4}):(?<line>\d+):(?<col>\d+)\s*$/i;

export function scrubStackTrace(rawStack?: string): SanitizedStackFrame[] {
  if (!rawStack || typeof rawStack !== 'string') return [];
  const frames: SanitizedStackFrame[] = [];
  for (const line of rawStack.split(/\r?\n/)) {
    if (frames.length >= 8) break;
    const m = STACK_LINE_RE.exec(line) ?? JSC_STACK_LINE_RE.exec(line);
    if (!m || !m.groups) continue;
    const file = scrubStackFile(m.groups.file || '');
    const lineNum = Math.max(0, Math.min(10_000_000, Number.parseInt(m.groups.line || '0', 10) || 0));
    const colNum = Math.max(0, Math.min(1_000_000, Number.parseInt(m.groups.col || '0', 10) || 0));
    const fn = (m.groups.fn || '').replace(/[^A-Za-z0-9_.$<>-]/g, '').slice(0, 64);
    frames.push({ file, line: lineNum, col: colNum, ...(fn ? { fn } : {}) });
  }
  return frames;
}

export function computeErrorFingerprint(
  category: TelemetryErrorCategory,
  code: string,
  frames: readonly SanitizedStackFrame[],
): string {
  const safeCode = code.trim().replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64) || 'UNKNOWN';
  return sha256Hex(`${category}|${safeCode}|${JSON.stringify(frames.slice(0, 3))}`);
}

export function classifyPrePopSocketError(
  err: unknown,
  isNativeSocket: boolean,
): TelemetryErrorCategory {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  const hay = `${code} ${msg}`.toUpperCase();

  if (hay.includes('TIMEDOUT') || hay.includes('TIMEOUT') || hay.includes('ABORT')) {
    return 'ws_connect_timeout';
  }
  if (!isNativeSocket) {
    return 'ws_connect_failed_opaque';
  }
  if (hay.includes('ENOTFOUND') || hay.includes('EAI_AGAIN') || hay.includes('EAI_NONAME')) {
    return 'dns_resolve_fail';
  }
  if (
    hay.includes('ERR_TLS') ||
    hay.includes('CERT_') ||
    hay.includes('SELF_SIGNED') ||
    hay.includes('UNABLE_TO_VERIFY')
  ) {
    return 'tls_handshake_fail';
  }
  return 'ws_connect_failed_opaque';
}
