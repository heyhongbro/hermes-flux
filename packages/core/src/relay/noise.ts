/**
 * 纯 TypeScript WebCrypto `Noise_IK_25519_AESGCM_SHA256` 实现。
 * 零外部依赖，兼容 Electron Main (Node >=22)、Capacitor WebView 与 HTTPS/localhost Web。
 */

export const NOISE_PROTOCOL_NAME = new TextEncoder().encode('Noise_IK_25519_AESGCM_SHA256');
export const PROLOGUE_DOMAIN = new TextEncoder().encode('hermes-flux-noise-ik-v1\x00');
export const V2_SUBKEY_INFO = new TextEncoder().encode('hermes-flux-v2-subkey');

export const MAX_NOISE_MESSAGE_LEN = 65_535;
export const MAX_NOISE_PLAINTEXT_LEN = 65_519;
export const DEFAULT_CHUNK_LEN = 16_384;
export const THROTTLED_CHUNK_LEN = 4_096;
export const REKEY_FRAME_LIMIT = 1_048_576; // 2^20 frames
export const REKEY_BYTE_LIMIT = 1_073_741_824; // 1 GiB

const PKCS8_X25519_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
]);
const SPKI_X25519_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
]);

function requireSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(
      'WebCrypto crypto.subtle is unavailable (Relay E2EE requires HTTPS or localhost secure context)',
    );
  }
  return subtle;
}

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function u16be(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, false);
  return b;
}

export function encodeCanonicalPrologue(fields: {
  version: string;
  instanceId: string;
  clientPubKey: Uint8Array;
  gwPubKey: Uint8Array;
  tunnelKind: string;
}): Uint8Array {
  if (fields.clientPubKey.length !== 32 || fields.gwPubKey.length !== 32) {
    throw new Error('Prologue keys must be 32 bytes');
  }
  if (fields.tunnelKind !== 'client_admin' && fields.tunnelKind !== 'peer_roomlink') {
    throw new Error(`Unsupported tunnelKind: ${fields.tunnelKind}`);
  }
  const enc = new TextEncoder();
  const v = enc.encode(fields.version);
  const inst = enc.encode(fields.instanceId);
  const tk = enc.encode(fields.tunnelKind);
  if (v.length === 0 || inst.length === 0) {
    throw new Error('Prologue version and instanceId must be non-empty');
  }
  return concatBytes(
    PROLOGUE_DOMAIN,
    u16be(v.length),
    v,
    u16be(inst.length),
    inst,
    u16be(32),
    fields.clientPubKey,
    u16be(32),
    fields.gwPubKey,
    u16be(tk.length),
    tk,
  );
}

export function encodeNoiseNonce(n: bigint): Uint8Array {
  if (n < 0n || n >= 0xffffffffffffffffn) {
    throw new Error('Noise nonce exhausted or negative');
  }
  const buf = new ArrayBuffer(12);
  const view = new DataView(buf);
  view.setUint32(0, 0, false);
  view.setBigUint64(4, n, false);
  return new Uint8Array(buf);
}

export function createFifoQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.then(
      () => undefined,
      // gate-degrade: 队列链尾吞掉单个任务异常，避免阻塞后续队列项
      () => undefined,
    );
    return run;
  };
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const subtle = requireSubtle();
  const digest = await subtle.digest('SHA-256', toArrayBuffer(data));
  return new Uint8Array(digest);
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const subtle = requireSubtle();
  const key = await subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await subtle.sign('HMAC', key, toArrayBuffer(data));
  return new Uint8Array(sig);
}

async function hkdf2(ck: Uint8Array, ikm: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
  const tempKey = await hmacSha256(ck, ikm);
  const out1 = await hmacSha256(tempKey, Uint8Array.of(1));
  const out2 = await hmacSha256(tempKey, concatBytes(out1, Uint8Array.of(2)));
  return [out1, out2];
}

async function aesGcmEncryptRaw(
  keyBytes: Uint8Array,
  nonceBytes: Uint8Array,
  ad: Uint8Array,
  pt: Uint8Array,
): Promise<Uint8Array> {
  const subtle = requireSubtle();
  const key = await subtle.importKey('raw', toArrayBuffer(keyBytes), { name: 'AES-GCM' }, false, ['encrypt']);
  const out = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonceBytes), additionalData: toArrayBuffer(ad) },
    key,
    toArrayBuffer(pt),
  );
  return new Uint8Array(out);
}

async function aesGcmDecryptRaw(
  keyBytes: Uint8Array,
  nonceBytes: Uint8Array,
  ad: Uint8Array,
  ct: Uint8Array,
): Promise<Uint8Array> {
  const subtle = requireSubtle();
  const key = await subtle.importKey('raw', toArrayBuffer(keyBytes), { name: 'AES-GCM' }, false, ['decrypt']);
  const out = await subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonceBytes), additionalData: toArrayBuffer(ad) },
    key,
    toArrayBuffer(ct),
  );
  return new Uint8Array(out);
}

export async function rekeyAesGcm256(keyBytes: Uint8Array): Promise<Uint8Array> {
  const maxNonce = Uint8Array.from([
    0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
  ]);
  const out = await aesGcmEncryptRaw(keyBytes, maxNonce, new Uint8Array(0), new Uint8Array(32));
  return out.slice(0, 32);
}

export async function deriveV2EpochSubkey(
  sessionKey: Uint8Array,
  transportEpoch: bigint,
): Promise<Uint8Array> {
  const salt = new ArrayBuffer(8);
  new DataView(salt).setBigUint64(0, transportEpoch, false);
  const prk = await hmacSha256(new Uint8Array(salt), sessionKey);
  return hmacSha256(prk, concatBytes(V2_SUBKEY_INFO, Uint8Array.of(1)));
}

export async function x25519DhRaw(privRaw: Uint8Array, pubRaw: Uint8Array): Promise<Uint8Array> {
  const subtle = requireSubtle();
  const privKey = await subtle.importKey(
    'pkcs8',
    toArrayBuffer(concatBytes(PKCS8_X25519_PREFIX, privRaw)),
    { name: 'X25519' },
    false,
    ['deriveBits'],
  );
  const pubKey = await subtle.importKey(
    'spki',
    toArrayBuffer(concatBytes(SPKI_X25519_PREFIX, pubRaw)),
    { name: 'X25519' },
    false,
    [],
  );
  const bits = await subtle.deriveBits({ name: 'X25519', public: pubKey }, privKey, 256);
  return new Uint8Array(bits);
}

export async function generateX25519KeyPairRaw(): Promise<{
  privateKeyRaw: Uint8Array;
  publicKeyRaw: Uint8Array;
}> {
  const subtle = requireSubtle();
  const kp = (await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await subtle.exportKey('pkcs8', kp.privateKey));
  const spki = new Uint8Array(await subtle.exportKey('spki', kp.publicKey));
  return {
    privateKeyRaw: pkcs8.slice(pkcs8.length - 32),
    publicKeyRaw: spki.slice(spki.length - 32),
  };
}

export class NoiseCipherState {
  private key: Uint8Array;
  private nonce = 0n;
  private framesSinceRekey = 0;
  private bytesSinceRekey = 0;
  private readonly queue = createFifoQueue();

  constructor(key: Uint8Array) {
    if (key.length !== 32) {
      throw new Error('CipherState key must be 32 bytes');
    }
    this.key = Uint8Array.from(key);
  }

  public getKeySnapshot(): Uint8Array {
    return Uint8Array.from(this.key);
  }

  public getNonce(): bigint {
    return this.nonce;
  }

  public setNonceForTest(n: bigint): void {
    this.nonce = n;
  }

  public async rekey(): Promise<void> {
    await this.queue(async () => {
      this.key = await rekeyAesGcm256(this.key);
      this.framesSinceRekey = 0;
      this.bytesSinceRekey = 0;
    });
  }

  public encrypt(pt: Uint8Array, ad: Uint8Array = new Uint8Array(0)): Promise<Uint8Array> {
    if (pt.length > MAX_NOISE_PLAINTEXT_LEN) {
      return Promise.reject(new Error(`Plaintext exceeds ${MAX_NOISE_PLAINTEXT_LEN}B Noise limit`));
    }
    return this.queue(async () => {
      if (this.framesSinceRekey >= REKEY_FRAME_LIMIT || this.bytesSinceRekey >= REKEY_BYTE_LIMIT) {
        this.key = await rekeyAesGcm256(this.key);
        this.framesSinceRekey = 0;
        this.bytesSinceRekey = 0;
      }
      const nonceBytes = encodeNoiseNonce(this.nonce);
      const ct = await aesGcmEncryptRaw(this.key, nonceBytes, ad, pt);
      this.nonce += 1n;
      this.framesSinceRekey += 1;
      this.bytesSinceRekey += pt.length;
      return ct;
    });
  }

  public decrypt(ct: Uint8Array, ad: Uint8Array = new Uint8Array(0)): Promise<Uint8Array> {
    if (ct.length > MAX_NOISE_MESSAGE_LEN) {
      return Promise.reject(new Error(`Ciphertext exceeds ${MAX_NOISE_MESSAGE_LEN}B Noise limit`));
    }
    return this.queue(async () => {
      if (this.framesSinceRekey >= REKEY_FRAME_LIMIT || this.bytesSinceRekey >= REKEY_BYTE_LIMIT) {
        this.key = await rekeyAesGcm256(this.key);
        this.framesSinceRekey = 0;
        this.bytesSinceRekey = 0;
      }
      const nonceBytes = encodeNoiseNonce(this.nonce);
      const pt = await aesGcmDecryptRaw(this.key, nonceBytes, ad, ct);
      this.nonce += 1n;
      this.framesSinceRekey += 1;
      this.bytesSinceRekey += pt.length;
      return pt;
    });
  }
}

export interface NoiseTransportPair {
  readonly send: NoiseCipherState;
  readonly recv: NoiseCipherState;
  readonly handshakeHash: Uint8Array;
  readonly remoteStatic: Uint8Array;
}

export class NoiseInitiatorHandshake {
  private ck: Uint8Array = new Uint8Array(32);
  private h: Uint8Array = new Uint8Array(32);
  private ePriv: Uint8Array | null = null;
  private initialized = false;

  constructor(
    private readonly sIPriv: Uint8Array,
    private readonly sIPub: Uint8Array,
    private readonly sRPub: Uint8Array,
    private readonly prologue: Uint8Array,
    private readonly deterministicEPriv?: Uint8Array,
    private readonly deterministicEPub?: Uint8Array,
  ) {}

  private async ensureInit(): Promise<void> {
    if (this.initialized) return;
    const h0 = new Uint8Array(32);
    h0.set(NOISE_PROTOCOL_NAME);
    this.ck = Uint8Array.from(h0);
    let h = await sha256(concatBytes(h0, this.prologue));
    h = await sha256(concatBytes(h, this.sRPub));
    this.h = h;
    this.initialized = true;
  }

  public async writeMsg1(): Promise<Uint8Array> {
    await this.ensureInit();
    let ePriv: Uint8Array;
    let ePub: Uint8Array;
    if (this.deterministicEPriv && this.deterministicEPub) {
      ePriv = this.deterministicEPriv;
      ePub = this.deterministicEPub;
    } else {
      const kp = await generateX25519KeyPairRaw();
      ePriv = kp.privateKeyRaw;
      ePub = kp.publicKeyRaw;
    }
    this.ePriv = ePriv;

    this.h = await sha256(concatBytes(this.h, ePub));
    let k: Uint8Array;
    [this.ck, k] = await hkdf2(this.ck, await x25519DhRaw(ePriv, this.sRPub));
    const encS = await aesGcmEncryptRaw(k, encodeNoiseNonce(0n), this.h, this.sIPub);
    this.h = await sha256(concatBytes(this.h, encS));

    [this.ck, k] = await hkdf2(this.ck, await x25519DhRaw(this.sIPriv, this.sRPub));
    const encP1 = await aesGcmEncryptRaw(k, encodeNoiseNonce(0n), this.h, new Uint8Array(0));
    this.h = await sha256(concatBytes(this.h, encP1));

    return concatBytes(ePub, encS, encP1);
  }

  public async readMsg2(msg2: Uint8Array): Promise<NoiseTransportPair> {
    if (!this.ePriv) {
      throw new Error('readMsg2 called before writeMsg1');
    }
    if (msg2.length !== 48) {
      throw new Error(`Invalid Noise Msg 2 length: ${msg2.length}`);
    }
    const re = msg2.subarray(0, 32);
    const encP2 = msg2.subarray(32, 48);

    this.h = await sha256(concatBytes(this.h, re));
    let k: Uint8Array;
    [this.ck, k] = await hkdf2(this.ck, await x25519DhRaw(this.ePriv, re));
    [this.ck, k] = await hkdf2(this.ck, await x25519DhRaw(this.sIPriv, re));

    const pt2 = await aesGcmDecryptRaw(k, encodeNoiseNonce(0n), this.h, encP2);
    if (pt2.length !== 0) {
      throw new Error('Non-empty Noise Msg 2 payload is forbidden in V1');
    }
    this.h = await sha256(concatBytes(this.h, encP2));

    const [cI2R, cR2I] = await hkdf2(this.ck, new Uint8Array(0));
    return {
      send: new NoiseCipherState(cI2R),
      recv: new NoiseCipherState(cR2I),
      handshakeHash: this.h,
      remoteStatic: Uint8Array.from(this.sRPub),
    };
  }
}
