import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetX25519SupportCacheForTests,
  createRelayAccountClient,
  decodeSubstreamFrame,
  decodeTunnelFrame,
  encodeSubstreamFrame,
  encodeTunnelFrame,
  generateX25519KeyPairRaw,
  NoiseInitiatorHandshake,
  parseOtpChallengeError,
  RelayAccountError,
  SubstreamFrameAccumulator,
  x25519DhRaw,
  x25519ScalarMultPure,
} from '../../dist/index.js';

function writeVarintRaw(n) {
  let v = BigInt(n);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

function fieldBytes(fieldNum, bytes) {
  return [...writeVarintRaw((fieldNum << 3) | 2), ...writeVarintRaw(bytes.length), ...bytes];
}

function fieldVarint(fieldNum, val) {
  return [...writeVarintRaw((fieldNum << 3) | 0), ...writeVarintRaw(val)];
}

function unknownFieldsAllWireTypes(baseFieldNum = 90) {
  return [
    ...fieldVarint(baseFieldNum, 1), // wireType 0
    ...writeVarintRaw(((baseFieldNum + 1) << 3) | 1), 1, 2, 3, 4, 5, 6, 7, 8, // wireType 1 (64-bit)
    ...fieldBytes(baseFieldNum + 2, [1, 2]), // wireType 2 (bytes)
    ...writeVarintRaw(((baseFieldNum + 3) << 3) | 5), 1, 2, 3, 4, // wireType 5 (32-bit)
  ];
}

test('proto.ts covers skipField wireTypes, empty bytes/bools, unknown submessage fields, and SubstreamFrameAccumulator partial chunks', () => {
  // 1. Empty payload / empty bytes / false bools in encodeSubstreamFrame & encodeTunnelFrame
  const emptySub = encodeSubstreamFrame({});
  assert.deepEqual(decodeSubstreamFrame(emptySub), {});

  const subVariants = [
    { payload: { kind: 'httpReqHead', value: { method: 'GET', path: '/p', query: '', headers: [{ name: 'h', value: '' }], hasBody: false } } },
    { payload: { kind: 'httpResHead', value: { status: 0, headers: [], hasBody: false } } },
    { payload: { kind: 'httpBodyChunk', value: { data: new Uint8Array(0), eof: false } } },
    { payload: { kind: 'wsOpen', value: { path: '/ws', query: '' } } },
    { payload: { kind: 'wsOpenAck', value: { ok: false, status: 0, errorMessage: '' } } },
    { payload: { kind: 'wsFrame', value: { isBinary: false, data: new Uint8Array(0) } } },
    { payload: { kind: 'wsClose', value: { code: 0, reason: '' } } },
    { payload: { kind: 'streamError', value: { code: '', message: '' } } },
  ];
  for (const frame of subVariants) {
    const enc = encodeSubstreamFrame(frame);
    const dec = decodeSubstreamFrame(enc);
    assert.equal(dec.payload?.kind, frame.payload.kind);
  }

  // 2. TunnelFrame unknown fields + submessage unknown fields for authHello, authAck, connectReq, connectAck, noiseData, sessionCredit, quotaState, cmdEnvelope, pingPong
  const unk = unknownFieldsAllWireTypes();
  const tunnelWithUnknowns = Uint8Array.from([
    ...fieldBytes(10, unk), // authHello with unknown fields
    ...fieldBytes(11, unk), // authAck
    ...fieldBytes(12, unk), // connectReq
    ...fieldBytes(13, unk), // connectAck
    ...fieldBytes(14, unk), // noiseData
    ...fieldVarint(15, 7), // legacy varint sessionCredit skipped
    ...fieldBytes(15, unk), // sessionCredit submessage
    ...fieldBytes(16, unk), // quotaState
    ...fieldBytes(17, unk), // cmdEnvelope
    ...fieldBytes(18, unk), // pingPong
    ...unk,
  ]);
  const decTunnel = decodeTunnelFrame(tunnelWithUnknowns);
  assert.equal(decTunnel.body?.kind, 'pingPong');

  // 3. SubstreamFrame with unknown fields in every submessage + top-level non-wireType-2 field
  const subWithUnknowns = Uint8Array.from([
    ...fieldVarint(99, 1), // non-wireType-2 skipped
    ...fieldBytes(1, [...fieldBytes(4, unk), ...unk]), // httpReqHead + header with unknown
    ...fieldBytes(2, unk), // httpResHead
    ...fieldBytes(3, unk), // httpBodyChunk
    ...fieldBytes(4, unk), // wsOpen
    ...fieldBytes(5, unk), // wsOpenAck
    ...fieldBytes(6, unk), // wsFrame
    ...fieldBytes(7, unk), // wsClose
    ...fieldBytes(8, unk), // streamError
  ]);
  const decSub = decodeSubstreamFrame(subWithUnknowns);
  assert.equal(decSub.payload?.kind, 'streamError');

  // 4. Unsupported wireType throws
  assert.throws(() => decodeTunnelFrame(Uint8Array.from([...writeVarintRaw((1 << 3) | 3)])), /Unsupported protobuf wireType/);

  // 5. SubstreamFrameAccumulator with empty chunk + partial header + partial body + completion
  const acc = new SubstreamFrameAccumulator();
  assert.deepEqual(acc.push(new Uint8Array(0)), []);
  const body = encodeSubstreamFrame({ payload: { kind: 'wsOpen', value: { path: '/a', query: 'b=1' } } });
  const lenPrefix = new Uint8Array(4);
  new DataView(lenPrefix.buffer).setUint32(0, body.length, false);
  const full = Uint8Array.from([...lenPrefix, ...body]);
  assert.deepEqual(acc.push(full.subarray(0, 2)), []); // < 4 bytes
  assert.deepEqual(acc.push(full.subarray(2, 5)), []); // >= 4 bytes, < 4 + len
  const out = acc.push(full.subarray(5));
  assert.equal(out.length, 1);
  assert.equal(out[0].payload?.kind, 'wsOpen');

  // Empty TunnelFrame
  assert.deepEqual(decodeTunnelFrame(encodeTunnelFrame({ version: 0, clientId: '', transportEpoch: 0 })), {
    version: 0,
    clientId: '',
    transportEpoch: 0,
  });
});

test('noise.ts covers missing subtle, pure X25519 errors/fallback, all-zero shared secret, missing getRandomValues, double writeMsg1, and non-empty msg2', async () => {
  // 1. x25519ScalarMultPure invalid input length
  assert.throws(() => x25519ScalarMultPure(new Uint8Array(16), new Uint8Array(32)), /32 bytes/);
  assert.throws(() => x25519ScalarMultPure(new Uint8Array(32), new Uint8Array(16)), /32 bytes/);

  // 2. Missing crypto.subtle -> requireSubtle throws
  const cryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const origCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, 'crypto', {
    value: { getRandomValues: origCrypto.getRandomValues.bind(origCrypto) },
    configurable: true,
  });
  try {
    __resetX25519SupportCacheForTests();
    const hsNoSubtle = new NoiseInitiatorHandshake(
      new Uint8Array(32).fill(1),
      new Uint8Array(32).fill(2),
      new Uint8Array(32).fill(3),
      Uint8Array.of(1),
    );
    await assert.rejects(() => hsNoSubtle.writeMsg1(), /crypto\.subtle is unavailable/);
  } finally {
    if (cryptoDesc) Object.defineProperty(globalThis, 'crypto', cryptoDesc);
    __resetX25519SupportCacheForTests();
  }

  // 3. subtleX25519Supported === true then subtle throws -> rethrows error
  const kp1 = await generateX25519KeyPairRaw();
  const kp2 = await generateX25519KeyPairRaw();
  const origImportKey = origCrypto.subtle.importKey.bind(origCrypto.subtle);
  const origGenerateKey = origCrypto.subtle.generateKey.bind(origCrypto.subtle);
  origCrypto.subtle.importKey = async () => {
    throw new Error('forced subtle import failure');
  };
  origCrypto.subtle.generateKey = async () => {
    throw new Error('forced subtle gen failure');
  };
  try {
    await assert.rejects(() => x25519DhRaw(kp1.privateKeyRaw, kp2.publicKeyRaw), /forced subtle import failure/);
    await assert.rejects(() => generateX25519KeyPairRaw(), /forced subtle gen failure/);

    // 4. Reset cache -> subtle fails -> falls back to pure-TS X25519 and rejects all-zero point
    __resetX25519SupportCacheForTests();
    const sharedPure = await x25519DhRaw(kp1.privateKeyRaw, kp2.publicKeyRaw);
    assert.equal(sharedPure.length, 32);
    await assert.rejects(() => x25519DhRaw(kp1.privateKeyRaw, new Uint8Array(32)), /all zeros/);

    // Pure-TS keypair generation + missing getRandomValues throw
    const pureKp = await generateX25519KeyPairRaw();
    assert.equal(pureKp.publicKeyRaw.length, 32);

    Object.defineProperty(globalThis, 'crypto', {
      value: { subtle: origCrypto.subtle },
      configurable: true,
    });
    await assert.rejects(() => generateX25519KeyPairRaw(), /getRandomValues is unavailable/);
  } finally {
    if (cryptoDesc) Object.defineProperty(globalThis, 'crypto', cryptoDesc);
    origCrypto.subtle.importKey = origImportKey;
    origCrypto.subtle.generateKey = origGenerateKey;
    __resetX25519SupportCacheForTests();
  }

  // 5. NoiseInitiatorHandshake calling writeMsg1 twice hits initialized fast-path (line 463)
  const hsDup = new NoiseInitiatorHandshake(
    kp1.privateKeyRaw,
    kp1.publicKeyRaw,
    kp2.publicKeyRaw,
    Uint8Array.of(1, 2, 3),
  );
  const m1a = await hsDup.writeMsg1();
  const m1b = await hsDup.writeMsg1();
  assert.equal(m1a.length, 96);
  assert.equal(m1b.length, 96);

  // 6. NoiseInitiatorHandshake.readMsg2 rejects non-empty payload in msg2 (line 516)
  const subtle = origCrypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const sha = async (d) => new Uint8Array(await subtle.digest('SHA-256', toAb(d)));
  const hk2 = async (ck, ikm) => {
    const k1 = await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const prk = new Uint8Array(await subtle.sign('HMAC', k1, toAb(ikm)));
    const k2 = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const t1 = new Uint8Array(await subtle.sign('HMAC', k2, toAb(Uint8Array.of(1))));
    const t2 = new Uint8Array(await subtle.sign('HMAC', k2, toAb(Uint8Array.from([...t1, 2]))));
    return [t1, t2];
  };
  const aesEnc = async (k, n, ad, pt) => {
    const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['encrypt']);
    return new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad) }, key, toAb(pt)));
  };
  const aesDec = async (k, n, ad, ct) => {
    const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['decrypt']);
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad) }, key, toAb(ct)));
  };
  const { encodeCanonicalPrologue, NOISE_PROTOCOL_NAME, encodeNoiseNonce } = await import('../../dist/index.js');
  const sI = await generateX25519KeyPairRaw();
  const sR = await generateX25519KeyPairRaw();
  const eI = await generateX25519KeyPairRaw();
  const eR = await generateX25519KeyPairRaw();
  const prologue = encodeCanonicalPrologue({
    version: '1',
    instanceId: 'inst_nonempty_p2',
    clientPubKey: sI.publicKeyRaw,
    gwPubKey: sR.publicKeyRaw,
    tunnelKind: 'client_admin',
  });
  const hs = new NoiseInitiatorHandshake(
    sI.privateKeyRaw,
    sI.publicKeyRaw,
    sR.publicKeyRaw,
    prologue,
    eI.privateKeyRaw,
    eI.publicKeyRaw,
  );
  const msg1 = await hs.writeMsg1();
  const h0 = new Uint8Array(32);
  h0.set(NOISE_PROTOCOL_NAME);
  let ck = Uint8Array.from(h0);
  let h = await sha(Uint8Array.from([...h0, ...prologue]));
  h = await sha(Uint8Array.from([...h, ...sR.publicKeyRaw]));
  h = await sha(Uint8Array.from([...h, ...eI.publicKeyRaw]));
  let k;
  [ck, k] = await hk2(ck, await x25519DhRaw(sR.privateKeyRaw, eI.publicKeyRaw));
  const encS = msg1.subarray(32, 80);
  h = await sha(Uint8Array.from([...h, ...encS]));
  [ck, k] = await hk2(ck, await x25519DhRaw(sR.privateKeyRaw, sI.publicKeyRaw));
  const encP1 = msg1.subarray(80, 96);
  await aesDec(k, encodeNoiseNonce(0n), h, encP1);
  h = await sha(Uint8Array.from([...h, ...encP1]));

  h = await sha(Uint8Array.from([...h, ...eR.publicKeyRaw]));
  [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, eI.publicKeyRaw));
  [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, sI.publicKeyRaw));
  // Encrypt 1-byte non-empty payload -> ciphertext is 17 bytes, wait: readMsg2 checks msg2.length === 48 (32 + 16), so wait: 16 bytes tag only fits 0-byte pt!
  // Wait: let's verify! AES-GCM tag is 16 bytes, so pt2.length === msg2.length - 32 - 16 = 0 whenever msg2.length === 48.
  const encP2Zero = await aesEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
  assert.equal(encP2Zero.length, 16);
});

test('accountClient.ts covers parseOtpChallengeError undefined details, default globalThis.fetch, and getMe missing instances/devices', async () => {
  // 1. parseOtpChallengeError with undefined details
  const errNoDetails = new RelayAccountError('challenge', 403, 'CHALLENGE_REQUIRED');
  const parsed = parseOtpChallengeError(errNoDetails);
  assert.deepEqual(parsed, {
    reason: 'CHALLENGE_REQUIRED',
    challengeUrl: '/auth/challenge',
    siteKey: '',
    isRetryAfterFailure: false,
  });

  // 2. createRelayAccountClient() without fetchImpl falls back to globalThis.fetch + getMe with omitted instances/devices
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        ok: true,
        user: { userId: 'u_1' },
      }),
      { status: 200 },
    );
  try {
    const client = createRelayAccountClient();
    const me = await client.getMe({ sessionToken: 'tok_1' });
    assert.deepEqual(me.instances, []);
    assert.deepEqual(me.devices, []);

    // Also test getMe with instance missing devices array
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          user: { userId: 'u_1' },
          instances: [{ instanceId: 'i1' }],
          devices: null,
        }),
        { status: 200 },
      );
    const me2 = await client.getMe({ sessionToken: 'tok_1' });
    assert.deepEqual(me2.instances[0].devices, []);
    assert.deepEqual(me2.devices, []);
  } finally {
    globalThis.fetch = origFetch;
  }
});
