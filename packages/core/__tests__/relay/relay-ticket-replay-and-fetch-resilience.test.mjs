import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyRecoverableRelayTransportError,
  createRelayAccountClient,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeLengthPrefixedSubstream,
  encodeNoiseNonce,
  encodeTunnelFrame,
  encodeYamuxFrame,
  formatRelayFetchError,
  generateX25519KeyPairRaw,
  isConnectPhaseRelayFetchError,
  isTransientRelayFetchError,
  NOISE_PROTOCOL_NAME,
  NoiseCipherState,
  RelayAccountError,
  RelayTunnelManager,
  WS_CLOSE_GATEWAY_OFFLINE,
  x25519DhRaw,
  YAMUX_FLAG_FIN,
  YAMUX_TYPE_DATA,
  YamuxParser,
} from '../../dist/index.js';

const subtle = globalThis.crypto.subtle;
const toAb = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

async function sha256(bytes) {
  return new Uint8Array(await subtle.digest('SHA-256', toAb(bytes)));
}

async function hkdf2(ck, ikm) {
  const prkKey = await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prk = new Uint8Array(await subtle.sign('HMAC', prkKey, toAb(ikm)));
  const okmKey = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
  const t2In = new Uint8Array(t1.length + 1);
  t2In.set(t1);
  t2In[t1.length] = 2;
  const t2 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(t2In)));
  return [t1, t2];
}

async function aesEnc(k, n, ad, pt) {
  const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['encrypt']);
  return new Uint8Array(
    await subtle.encrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(pt)),
  );
}

async function aesDec(k, n, ad, ct) {
  const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['decrypt']);
  return new Uint8Array(
    await subtle.decrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(ct)),
  );
}

function createOneTimeTicketMockPop({ instanceId, clientPub, gwKp }) {
  const spentTickets = new Set();
  const transports = [];
  let authHelloCount = 0;

  const transportFactory = () => {
    let onMsgCb = () => {};
    let onCloseCb = () => {};
    let closed = false;
    let respSend = null;
    let respRecv = null;
    const respParser = new YamuxParser();
    let queue = Promise.resolve();

    const transport = {
      sendBinary(raw) {
        if (closed) return;
        queue = queue.then(async () => {
          if (closed) return;
          const tf = decodeTunnelFrame(raw);
          if (tf.body?.kind === 'authHello') {
            authHelloCount += 1;
            const ticketHex = Buffer.from(tf.body.value.popTicket).toString('hex');
            if (spentTickets.has(ticketHex)) {
              onMsgCb(
                encodeTunnelFrame({
                  version: 1,
                  clientId: 'c1',
                  transportEpoch: 0,
                  body: { kind: 'authAck', value: { ok: false, popId: 'pop-1', errorCode: 'AUTH_FAILED: TICKET_REPLAYED' } },
                }),
              );
              closed = true;
              onCloseCb(4001, 'TICKET_REPLAYED');
              return;
            }
            spentTickets.add(ticketHex);
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'authAck', value: { ok: true, popId: 'pop-1', errorCode: '' } },
              }),
            );
          } else if (tf.body?.kind === 'connectReq') {
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'connectAck', value: { ok: true, errorCode: '' } },
              }),
            );
          } else if (tf.body?.kind === 'noiseData' && !respSend) {
            const msg1 = tf.body.value.ciphertext;
            const re = msg1.subarray(0, 32);
            const encS = msg1.subarray(32, 80);
            const encP1 = msg1.subarray(80, 96);
            const prologue = encodeCanonicalPrologue({
              version: '1',
              instanceId,
              clientPubKey: clientPub,
              gwPubKey: gwKp.publicKeyRaw,
              tunnelKind: 'client_admin',
            });
            const h0 = new Uint8Array(32);
            h0.set(NOISE_PROTOCOL_NAME);
            let ck = Uint8Array.from(h0);
            let h = await sha256(Uint8Array.from([...h0, ...prologue]));
            h = await sha256(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
            h = await sha256(Uint8Array.from([...h, ...re]));
            let k;
            [ck, k] = await hkdf2(ck, await x25519DhRaw(gwKp.privateKeyRaw, re));
            const sI = await aesDec(k, encodeNoiseNonce(0n), h, encS);
            h = await sha256(Uint8Array.from([...h, ...encS]));
            [ck, k] = await hkdf2(ck, await x25519DhRaw(gwKp.privateKeyRaw, sI));
            await aesDec(k, encodeNoiseNonce(0n), h, encP1);
            h = await sha256(Uint8Array.from([...h, ...encP1]));
            const eR = await generateX25519KeyPairRaw();
            h = await sha256(Uint8Array.from([...h, ...eR.publicKeyRaw]));
            [ck, k] = await hkdf2(ck, await x25519DhRaw(eR.privateKeyRaw, re));
            [ck, k] = await hkdf2(ck, await x25519DhRaw(eR.privateKeyRaw, sI));
            const encP2 = await aesEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
            const [cI2R, cR2I] = await hkdf2(ck, new Uint8Array(0));
            respRecv = new NoiseCipherState(cI2R);
            respSend = new NoiseCipherState(cR2I);
            const msg2 = new Uint8Array(48);
            msg2.set(eR.publicKeyRaw, 0);
            msg2.set(encP2, 32);
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'noiseData', value: { ciphertext: msg2 } },
              }),
            );
          } else if (tf.body?.kind === 'noiseData' && respRecv) {
            const pt = await respRecv.decrypt(tf.body.value.ciphertext);
            for (const yf of respParser.push(pt)) {
              if (yf.frameType === YAMUX_TYPE_DATA && (yf.flags & YAMUX_FLAG_FIN) !== 0) {
                const head = encodeYamuxFrame({
                  frameType: YAMUX_TYPE_DATA,
                  flags: YAMUX_FLAG_FIN,
                  streamId: yf.streamId,
                  length: 0,
                  data: encodeLengthPrefixedSubstream({
                    payload: { kind: 'httpResHead', value: { status: 200, headers: [], hasBody: false } },
                  }),
                });
                const ct = await respSend.encrypt(head);
                onMsgCb(
                  encodeTunnelFrame({
                    version: 1,
                    clientId: 'c1',
                    transportEpoch: 0,
                    body: { kind: 'noiseData', value: { ciphertext: ct } },
                  }),
                );
              }
            }
          }
        });
      },
      close(code = 1000, reason = '') {
        if (closed) return;
        closed = true;
        onCloseCb(code, reason);
      },
      emitServerClose(code, reason) {
        if (closed) return;
        closed = true;
        onCloseCb(code, reason);
      },
      onOpen(h) {
        queueMicrotask(() => h());
        return () => {};
      },
      onBinaryMessage(h) {
        onMsgCb = h;
        return () => {};
      },
      onClose(h) {
        onCloseCb = h;
        return () => {};
      },
      onError() {
        return () => {};
      },
    };
    transports.push(transport);
    return transport;
  };

  return {
    transportFactory,
    getAuthHelloCount: () => authHelloCount,
    getLatestTransport: () => transports.at(-1),
  };
}

test('RED->GREEN: RelayTunnelClient never replays a spent popTicket after 4011 close', async () => {
  const clientKp = await generateX25519KeyPairRaw();
  const gwKp = await generateX25519KeyPairRaw();
  const mockPop = createOneTimeTicketMockPop({
    instanceId: 'inst_ticket_once',
    clientPub: clientKp.publicKeyRaw,
    gwKp,
  });

  const mgr = new RelayTunnelManager();
  const client = mgr.registerSession({
    instanceId: 'inst_ticket_once',
    popWsUrl: 'ws://mock.pop/ws',
    popTicket: Uint8Array.of(10, 20, 30),
    clientPrivKey: clientKp.privateKeyRaw,
    clientPubKey: clientKp.publicKeyRaw,
    gwPubKey: gwKp.publicKeyRaw,
    transportFactory: mockPop.transportFactory,
  });

  try {
    await client.connect();
    assert.equal(client.isConnected(), true);
    assert.equal(mockPop.getAuthHelloCount(), 1);

    mockPop.getLatestTransport().emitServerClose(WS_CLOSE_GATEWAY_OFFLINE, 'GATEWAY_OFFLINE_ON_POP');
    assert.equal(client.isConnected(), false);

    await assert.rejects(() => client.fetch('/api/providers/oauth', ''), /ticket spent/i);
    assert.equal(
      mockPop.getAuthHelloCount(),
      1,
      'spent popTicket must never be replayed to POP in a second AuthHello',
    );
  } finally {
    mgr.disposeAll();
  }
});

test('RED->GREEN: classifyRecoverableRelayTransportError handles ticket spent, replay, expiry, and 4011/4012', () => {
  assert.deepEqual(classifyRecoverableRelayTransportError(new Error('Relay tunnel ticket spent: reconnect requires a fresh POP ticket')), {
    recoverable: true,
    forceRefreshPop: false,
  });
  assert.deepEqual(classifyRecoverableRelayTransportError(new Error('AUTH_FAILED: TICKET_REPLAYED')), {
    recoverable: true,
    forceRefreshPop: false,
  });
  assert.deepEqual(classifyRecoverableRelayTransportError(new Error('AUTH_FAILED: ticket expired')), {
    recoverable: true,
    forceRefreshPop: false,
  });
  assert.deepEqual(classifyRecoverableRelayTransportError(new Error('Relay closed (4011): GATEWAY_OFFLINE_ON_POP')), {
    recoverable: true,
    forceRefreshPop: false,
  });
  assert.deepEqual(classifyRecoverableRelayTransportError(new Error('Relay closed (4012): GATEWAY_MIGRATED')), {
    recoverable: true,
    forceRefreshPop: true,
  });
  assert.deepEqual(classifyRecoverableRelayTransportError(new Error('4003 DEVICE_REVOKED')), {
    recoverable: false,
    forceRefreshPop: false,
  });
});

test('RED->GREEN: createRelayAccountClient retries transient GET fetch failed and preserves err.cause', async () => {
  const makeUndiciFetchFailed = () =>
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
    });

  // 1. Helpers
  const formatted = formatRelayFetchError(makeUndiciFetchFailed());
  assert.match(formatted, /UND_ERR_SOCKET/);
  assert.match(formatted, /other side closed/);
  assert.equal(isTransientRelayFetchError(makeUndiciFetchFailed()), true);
  assert.equal(isTransientRelayFetchError(new RelayAccountError('unauth', 401, 'UNAUTHORIZED')), false);

  // 2. GET /v1/me transient failure once -> recovers on attempt 2
  let getAttempts = 0;
  const okClient = createRelayAccountClient({
    getRetryDelaysMs: [0, 0],
    fetchImpl: async () => {
      getAttempts += 1;
      if (getAttempts === 1) {
        throw makeUndiciFetchFailed();
      }
      return new Response(
        JSON.stringify({ ok: true, user: { userId: 'u1' }, quotaPolicy: {}, instances: [], devices: [] }),
        { status: 200 },
      );
    },
  });
  const me = await okClient.getMe({ controlPlaneUrl: 'https://cloud.hermesflux.com', sessionToken: 'tok' });
  assert.equal(me.ok, true);
  assert.equal(getAttempts, 2);

  // 3. GET /v1/me failing 3 times -> exhausts retries and surfaces cause
  let failGetAttempts = 0;
  const failClient = createRelayAccountClient({
    getRetryDelaysMs: [0, 0],
    fetchImpl: async () => {
      failGetAttempts += 1;
      throw makeUndiciFetchFailed();
    },
  });
  await assert.rejects(
    () => failClient.getMe({ controlPlaneUrl: 'https://cloud.hermesflux.com', sessionToken: 'tok' }),
    /UND_ERR_SOCKET.*other side closed/,
  );
  assert.equal(failGetAttempts, 3);

  // 4. Replay-safe POST /v1/auth/login retries transient fetch failed with identical idempotency-key
  //    and splits attempt timeout (8s -> 12s), while NOT retrying HTTP 401 RelayAccountError
  const seenLoginKeys = [];
  let postAttempts = 0;
  const postClient = createRelayAccountClient({
    getRetryDelaysMs: [0, 0],
    fetchImpl: async (_url, init) => {
      postAttempts += 1;
      seenLoginKeys.push(new Headers(init?.headers).get('idempotency-key'));
      if (postAttempts === 1) {
        throw makeUndiciFetchFailed();
      }
      return new Response(
        JSON.stringify({ ok: true, user: { userId: 'u1' }, sessionToken: 'tok_retry', expiresAtMs: 999999 }),
        { status: 200 },
      );
    },
  });
  const loginRes = await postClient.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.c', password: 'pw' });
  assert.equal(loginRes.sessionToken, 'tok_retry');
  assert.equal(postAttempts, 2);
  assert.ok(seenLoginKeys[0] && seenLoginKeys[0].length >= 8);
  assert.equal(seenLoginKeys[0], seenLoginKeys[1]);

  // 4b. Pre-send connect-phase error classifier
  const makeConnectTimeout = () =>
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    });
  assert.equal(isConnectPhaseRelayFetchError(makeConnectTimeout()), true);
  assert.equal(isConnectPhaseRelayFetchError(new Error('net::ERR_CONNECTION_TIMED_OUT')), true);
  assert.equal(isConnectPhaseRelayFetchError(makeUndiciFetchFailed()), false);
  assert.equal(isConnectPhaseRelayFetchError(new RelayAccountError('bad', 500, 'HTTP_500')), false);
  const fakeRelayErr = Object.assign(new Error('unauth'), { name: 'RelayAccountError' });
  assert.equal(isConnectPhaseRelayFetchError(fakeRelayErr), false);
  assert.equal(isTransientRelayFetchError(makeConnectTimeout()), true);
  assert.equal(isTransientRelayFetchError(new Error('plain network blip')), true);

  // 4b2. Idempotency-Key fallback when crypto.randomUUID is absent
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { getRandomValues: (arr) => arr.fill(0xab) },
    });
    let key1 = '';
    const fallbackClient1 = createRelayAccountClient({
      mutationRetryDelaysMs: [],
      fetchImpl: async (_url, init) => {
        key1 = new Headers(init?.headers).get('idempotency-key') || '';
        return new Response(JSON.stringify({ ok: true, preAuthKey: 'k', expiresAtMs: 999999, ttlSec: 60 }), { status: 200 });
      },
    });
    await fallbackClient1.createPreAuthKey({ controlPlaneUrl: 'https://cloud.hermesflux.com', sessionToken: 't' });
    assert.match(key1, /^idem_[0-9a-f]{32}$/);

    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    let key2 = '';
    const fallbackClient2 = createRelayAccountClient({
      mutationRetryDelaysMs: [],
      fetchImpl: async (_url, init) => {
        key2 = new Headers(init?.headers).get('idempotency-key') || '';
        return new Response(JSON.stringify({ ok: true, preAuthKey: 'k', expiresAtMs: 999999, ttlSec: 60 }), { status: 200 });
      },
    });
    await fallbackClient2.createPreAuthKey({ controlPlaneUrl: 'https://cloud.hermesflux.com', sessionToken: 't' });
    assert.match(key2, /^idem_[0-9a-f]{32}$/);
  } finally {
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }

  // 4c. Connect-only POST /v1/auth/otp/request retries UND_ERR_CONNECT_TIMEOUT, NOT post-send UND_ERR_SOCKET
  let otpConnectAttempts = 0;
  const otpConnectClient = createRelayAccountClient({
    mutationRetryDelaysMs: [0, 0],
    fetchImpl: async () => {
      otpConnectAttempts += 1;
      if (otpConnectAttempts === 1) throw makeConnectTimeout();
      return new Response(JSON.stringify({ ok: true, expiresInSec: 300 }), { status: 200 });
    },
  });
  const otpOk = await otpConnectClient.requestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.c' });
  assert.equal(otpOk.ok, true);
  assert.equal(otpConnectAttempts, 2);

  let otpSocketAttempts = 0;
  const otpSocketClient = createRelayAccountClient({
    mutationRetryDelaysMs: [0, 0],
    fetchImpl: async () => {
      otpSocketAttempts += 1;
      throw makeUndiciFetchFailed();
    },
  });
  await assert.rejects(
    () => otpSocketClient.requestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.c' }),
    /UND_ERR_SOCKET.*other side closed/,
  );
  assert.equal(otpSocketAttempts, 1);

  // 4d. Replay-safe POST /v1/auth/pre-auth-keys retries UND_ERR_SOCKET & shares idempotency-key
  let preAuthAttempts = 0;
  const preAuthKeys = [];
  const preAuthClient = createRelayAccountClient({
    mutationRetryDelaysMs: [0, 0],
    fetchImpl: async (_url, init) => {
      preAuthAttempts += 1;
      preAuthKeys.push(new Headers(init?.headers).get('idempotency-key'));
      if (preAuthAttempts === 1) throw makeUndiciFetchFailed();
      return new Response(JSON.stringify({ ok: true, preAuthKey: 'hf_pre_ok', expiresAtMs: 999999, ttlSec: 900 }), { status: 200 });
    },
  });
  const preAuthRes = await preAuthClient.createPreAuthKey({ controlPlaneUrl: 'https://cloud.hermesflux.com', sessionToken: 'tok' });
  assert.equal(preAuthRes.preAuthKey, 'hf_pre_ok');
  assert.equal(preAuthAttempts, 2);
  assert.equal(preAuthKeys[0], preAuthKeys[1]);

  // 4e. getMe per-call maxRetries override caps retry count
  let cappedGetAttempts = 0;
  const cappedClient = createRelayAccountClient({
    getRetryDelaysMs: [0, 0, 0],
    fetchImpl: async () => {
      cappedGetAttempts += 1;
      throw makeUndiciFetchFailed();
    },
  });
  await assert.rejects(
    () => cappedClient.getMe({ controlPlaneUrl: 'https://cloud.hermesflux.com', sessionToken: 'tok', timeoutMs: 5_000, maxRetries: 1 }),
    /UND_ERR_SOCKET/,
  );
  assert.equal(cappedGetAttempts, 2);

  // 4f. Default requestOtp timeout & explicit requestTimeoutMs override
  let seenOtpSignal = false;
  const defaultTimeoutClient = createRelayAccountClient({
    mutationRetryDelaysMs: [0, 0],
    fetchImpl: async (_url, init) => {
      seenOtpSignal = Boolean(init?.signal);
      return new Response(JSON.stringify({ ok: true, expiresInSec: 300 }), { status: 200 });
    },
  });
  await defaultTimeoutClient.requestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.c' });
  assert.equal(seenOtpSignal, true);
  const customTimeoutClient = createRelayAccountClient({
    requestTimeoutMs: 4_000,
    mutationRetryDelaysMs: [],
    fetchImpl: async () => new Response(JSON.stringify({ ok: true, expiresInSec: 300 }), { status: 200 }),
  });
  assert.equal((await customTimeoutClient.requestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.c' })).ok, true);

  // 4g. POST /v1/auth/login returning HTTP 401 MUST NOT retry
  let loginUnauthAttempts = 0;
  const loginUnauthClient = createRelayAccountClient({
    mutationRetryDelaysMs: [0, 0],
    fetchImpl: async () => {
      loginUnauthAttempts += 1;
      return new Response(JSON.stringify({ error: 'INVALID_CREDENTIALS' }), { status: 401 });
    },
  });
  await assert.rejects(
    () => loginUnauthClient.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.c', password: 'wrong' }),
    (err) => err instanceof RelayAccountError && err.status === 401,
  );
  assert.equal(loginUnauthAttempts, 1);

  // 4h. verifyOtp retries connect error only and shares idempotency-key
  const verifyKeys = [];
  let verifyAttempts = 0;
  const verifyClient = createRelayAccountClient({
    mutationRetryDelaysMs: [0, 0],
    fetchImpl: async (_url, init) => {
      verifyAttempts += 1;
      verifyKeys.push(new Headers(init?.headers).get('idempotency-key'));
      if (verifyAttempts === 1) throw makeConnectTimeout();
      return new Response(JSON.stringify({ ok: true, user: { userId: 'u1' }, sessionToken: 'tok_v', expiresAtMs: 999999 }), { status: 200 });
    },
  });
  const verifyOk = await verifyClient.verifyOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.c', code: '123456' });
  assert.equal(verifyOk.sessionToken, 'tok_v');
  assert.equal(verifyAttempts, 2);
  assert.equal(verifyKeys[0], verifyKeys[1]);

  // 5. GET /v1/me returning HTTP 401 MUST NOT retry
  let authAttempts = 0;
  const unauthClient = createRelayAccountClient({
    getRetryDelaysMs: [0, 0],
    fetchImpl: async () => {
      authAttempts += 1;
      return new Response(JSON.stringify({ error: 'UNAUTHORIZED' }), { status: 401 });
    },
  });
  await assert.rejects(
    () => unauthClient.getMe({ controlPlaneUrl: 'https://cloud.hermesflux.com', sessionToken: 'expired' }),
    (err) => err instanceof RelayAccountError && err.status === 401,
  );
  assert.equal(authAttempts, 1);
});
