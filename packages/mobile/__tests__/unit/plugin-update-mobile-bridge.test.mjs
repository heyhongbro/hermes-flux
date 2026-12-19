import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRelayAccountClient,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeLengthPrefixedSubstream,
  encodeNoiseNonce,
  encodeTunnelFrame,
  encodeYamuxFrame,
  generateX25519KeyPairRaw,
  NOISE_PROTOCOL_NAME,
  NoiseCipherState,
  SubstreamFrameAccumulator,
  x25519DhRaw,
  YAMUX_FLAG_FIN,
  YAMUX_TYPE_DATA,
  YamuxParser,
} from '@hermes-flux/core';
import { createCapacitorPlatformBridge } from '../../dist/capacitor-bridge.mjs';

function createMemoryFilesystem() {
  const files = new Map();
  return {
    async readFile({ path: filePath }) {
      if (!files.has(filePath)) throw new Error(`ENOENT: ${filePath}`);
      return { data: files.get(filePath) };
    },
    async writeFile({ path: filePath, data }) {
      files.set(filePath, String(data));
      return { uri: `file://${filePath}` };
    },
  };
}

function createNoiseRelayHarness({ instanceId, gwKp, getClientPubKey, onHttpRequest }) {
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const sha = async (d) => new Uint8Array(await subtle.digest('SHA-256', toAb(d)));
  const hk2 = async (ck, ikm) => {
    const prkKey = await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const prk = new Uint8Array(await subtle.sign('HMAC', prkKey, toAb(ikm)));
    const okmKey = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
    const t2In = new Uint8Array(t1.length + 1);
    t2In.set(t1);
    t2In[t1.length] = 2;
    const t2 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(t2In)));
    return [t1, t2];
  };
  const aesEnc = async (k, n, ad, pt) => {
    const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['encrypt']);
    return new Uint8Array(
      await subtle.encrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(pt)),
    );
  };
  const aesDec = async (k, n, ad, ct) => {
    const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['decrypt']);
    return new Uint8Array(
      await subtle.decrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(ct)),
    );
  };

  let attempt = 0;
  return () => {
    attempt += 1;
    const myAttempt = attempt;
    let onOpenCb = () => {};
    let onMsgCb = () => {};
    let onCloseCb = () => {};
    let respSend = null;
    let respRecv = null;
    let clientPubKey = null;
    let msgQueue = Promise.resolve();
    const respParser = new YamuxParser();

    const sendPlainYamux = async (streamId, frame, flags = 0) => {
      const payload = encodeLengthPrefixedSubstream(frame);
      const yf = encodeYamuxFrame({ frameType: YAMUX_TYPE_DATA, flags, streamId, data: payload });
      const ct = await respSend.encrypt(yf);
      onMsgCb(
        encodeTunnelFrame({
          version: 1,
          clientId: 'c_mob',
          transportEpoch: 0,
          body: { kind: 'noiseData', value: { ciphertext: ct } },
        }),
      );
    };

    return {
      sendBinary(data) {
        msgQueue = msgQueue.then(async () => {
          const tf = decodeTunnelFrame(data);
          if (tf.body?.kind === 'authHello') {
            clientPubKey = getClientPubKey();
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c_mob',
                transportEpoch: 0,
                body: { kind: 'authAck', value: { ok: true, popId: 'pop-cn-1', errorCode: '' } },
              }),
            );
          } else if (tf.body?.kind === 'connectReq') {
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c_mob',
                transportEpoch: 0,
                body: { kind: 'connectAck', value: { ok: true, errorCode: '' } },
              }),
            );
          } else if (tf.body?.kind === 'noiseData' && !respRecv) {
            const msg1 = tf.body.value.ciphertext;
            const re = msg1.subarray(0, 32);
            const encS = msg1.subarray(32, 80);
            const encP1 = msg1.subarray(80, 96);
            const prologue = encodeCanonicalPrologue({
              version: '1',
              instanceId,
              clientPubKey,
              gwPubKey: gwKp.publicKeyRaw,
              tunnelKind: 'client_admin',
            });
            const h0 = new Uint8Array(32);
            h0.set(NOISE_PROTOCOL_NAME);
            let ck = Uint8Array.from(h0);
            let h = await sha(Uint8Array.from([...h0, ...prologue]));
            h = await sha(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
            h = await sha(Uint8Array.from([...h, ...re]));
            let k;
            [ck, k] = await hk2(ck, await x25519DhRaw(gwKp.privateKeyRaw, re));
            const sI = await aesDec(k, encodeNoiseNonce(0n), h, encS);
            h = await sha(Uint8Array.from([...h, ...encS]));
            [ck, k] = await hk2(ck, await x25519DhRaw(gwKp.privateKeyRaw, sI));
            await aesDec(k, encodeNoiseNonce(0n), h, encP1);
            h = await sha(Uint8Array.from([...h, ...encP1]));

            const eR = await generateX25519KeyPairRaw();
            h = await sha(Uint8Array.from([...h, ...eR.publicKeyRaw]));
            [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, re));
            [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, sI));
            const encP2 = await aesEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
            const [cI2R, cR2I] = await hk2(ck, new Uint8Array(0));
            respRecv = new NoiseCipherState(cI2R);
            respSend = new NoiseCipherState(cR2I);
            const msg2 = new Uint8Array(48);
            msg2.set(eR.publicKeyRaw, 0);
            msg2.set(encP2, 32);
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c_mob',
                transportEpoch: 0,
                body: { kind: 'noiseData', value: { ciphertext: msg2 } },
              }),
            );
          } else if (tf.body?.kind === 'noiseData' && respRecv) {
            const pt = await respRecv.decrypt(tf.body.value.ciphertext);
            for (const yf of respParser.push(pt)) {
              if (yf.frameType !== YAMUX_TYPE_DATA) continue;
              for (const sf of new SubstreamFrameAccumulator().push(yf.data)) {
                if (sf.payload?.kind === 'httpReqHead') {
                  const res = await onHttpRequest(myAttempt, sf.payload.value, () => {
                    onCloseCb(4012, 'GATEWAY_MIGRATED');
                  });
                  if (!res) return;
                  await sendPlainYamux(yf.streamId, {
                    payload: {
                      kind: 'httpResHead',
                      value: {
                        status: res.status,
                        headers: [{ name: 'content-type', value: 'application/json' }],
                        hasBody: true,
                      },
                    },
                  });
                  await sendPlainYamux(
                    yf.streamId,
                    {
                      payload: {
                        kind: 'httpBodyChunk',
                        value: { data: new TextEncoder().encode(JSON.stringify(res.body)), eof: true },
                      },
                    },
                    YAMUX_FLAG_FIN,
                  );
                }
              }
            }
          }
        });
      },
      close(code = 1000, reason = '') {
        queueMicrotask(() => onCloseCb(code, reason));
      },
      onOpen(handler) {
        onOpenCb = handler;
        queueMicrotask(() => onOpenCb());
        return () => {};
      },
      onBinaryMessage(handler) {
        onMsgCb = handler;
        return () => {};
      },
      onClose(handler) {
        onCloseCb = handler;
        return () => {};
      },
      onError() {
        return () => {};
      },
    };
  };
}

test('mobile capacitor-bridge httpProxy never auto-retries non-idempotent POST or noRetry requests on Relay 4012, while retrying GET and extracting JSON detail', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const instanceId = 'inst_mob_noretry';
  const gwPubKeyHex = Buffer.from(gwKp.publicKeyRaw).toString('hex');
  let authorizedClientPubKey = null;
  const httpLog = [];

  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u_mob2',
              email: 'mobile2@hermesflux.com',
              displayName: 'Mobile User',
              policyId: 'default',
              disabled: false,
              hasPassword: true,
              createdAtMs: 1,
            },
            sessionToken: 'sess_mob_2',
            expiresAtMs: Date.now() + 60_000,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u_mob2',
              email: 'mobile2@hermesflux.com',
              displayName: 'Mobile User',
              policyId: 'default',
              disabled: false,
              hasPassword: true,
              createdAtMs: 1,
            },
            quotaPolicy: {},
            instances: [
              {
                instanceId,
                hostname: 'home-gw',
                gwPubKeyHex,
                activePopId: 'pop-cn-1',
                standbyPopId: null,
                activePopRegion: 'cn-east',
                activePopHealthy: true,
                devices: [],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.includes('/devices')) {
        const body = JSON.parse(String(init?.body || '{}'));
        if (typeof body.client_pub_key_hex === 'string') {
          authorizedClientPubKey = Uint8Array.from(Buffer.from(body.client_pub_key_hex, 'hex'));
        }
        return new Response(JSON.stringify({ ok: true, device: { deviceId: body.device_id } }), { status: 200 });
      }
      if (u.endsWith('/v1/scheduler/assign')) {
        return new Response(
          JSON.stringify({
            primaryPop: { popId: 'pop-cn-1', wsUrl: 'wss://cn1.relay.hermesflux.com', regionId: 'cn-east' },
            standbyPop: null,
            popTicketB64: Buffer.from('mob_ticket').toString('base64'),
            popManifestB64: Buffer.from('mob_manifest').toString('base64'),
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 });
    },
  });

  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    isPluginAvailable: () => false,
    filesystem: createMemoryFilesystem(),
    relayAccountClient: accountClient,
    relayTransportFactory: createNoiseRelayHarness({
      instanceId,
      gwKp,
      getClientPubKey: () => authorizedClientPubKey,
      onHttpRequest: async (_attempt, req, trigger4012) => {
        httpLog.push(`${req.method} ${req.path}`);
        if (req.path === '/api/gateway/restart') {
          trigger4012();
          return null;
        }
        if (req.path === '/api/no-retry-get' && httpLog.filter((e) => e === 'GET /api/no-retry-get').length === 1) {
          trigger4012();
          return null;
        }
        if (req.path === '/api/retry-get' && httpLog.filter((e) => e === 'GET /api/retry-get').length === 1) {
          trigger4012();
          return null;
        }
        if (req.path === '/api/error-detail') {
          return { status: 401, body: { detail: 'Restart requires session token' } };
        }
        return { status: 200, body: { ok: true } };
      },
    }),
  });

  assert.equal((await bridge.relayLogin({ email: 'mobile2@hermesflux.com', password: 'pw' })).ok, true);
  const connRes = await bridge.relayConnectInstance({ instanceId });
  assert.equal(connRes.ok, true);

  try {
    // 1. POST /api/gateway/restart must NEVER auto-retry on 4012
    await assert.rejects(
      () => bridge.httpProxy({ baseUrl: connRes.gatewayUrl, path: '/api/gateway/restart', method: 'POST', noRetry: true }),
      /4012/,
    );
    assert.equal(httpLog.filter((e) => e === 'POST /api/gateway/restart').length, 1);

    // 2. Explicit noRetry: true blocks retry even on GET
    assert.equal((await bridge.relayConnectInstance({ instanceId })).ok, true);
    await assert.rejects(
      () => bridge.httpProxy({ baseUrl: connRes.gatewayUrl, path: '/api/no-retry-get', method: 'GET', noRetry: true }),
      /4012/,
    );
    assert.equal(httpLog.filter((e) => e === 'GET /api/no-retry-get').length, 1);

    // 3. Regular GET retries once cleanly
    assert.equal((await bridge.relayConnectInstance({ instanceId })).ok, true);
    const okGet = await bridge.httpProxy({ baseUrl: connRes.gatewayUrl, path: '/api/retry-get', method: 'GET' });
    assert.deepEqual(okGet, { ok: true });
    assert.equal(httpLog.filter((e) => e === 'GET /api/retry-get').length, 2);

    // 4. Non-2xx JSON response extracts `detail` matching desktop ipc.ts parity
    await assert.rejects(
      () => bridge.httpProxy({ baseUrl: connRes.gatewayUrl, path: '/api/error-detail', method: 'GET' }),
      /HTTP 401: Restart requires session token/,
    );
  } finally {
    await bridge.relayDisconnectInstance?.(instanceId);
  }
});

test('mobile capacitorBridge httpProxy serializes JSON body for POST and skips body on GET', async () => {
  const origFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init?.method, headers: init?.headers || {}, body: init?.body });
    return new Response(JSON.stringify({ ok: true, method: init?.method }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      filesystem: createMemoryFilesystem(),
    });
    const postRes = await bridge.httpProxy({
      baseUrl: 'http://127.0.0.1:18080',
      path: '/api/gateway/restart',
      method: 'POST',
      noRetry: true,
      body: { ok: 1 },
    });
    assert.deepEqual(postRes, { ok: true, method: 'POST' });

    const getRes = await bridge.httpProxy({
      baseUrl: 'http://127.0.0.1:18080',
      path: '/api/status',
      method: 'GET',
      body: { ignored: true },
    });
    assert.deepEqual(getRes, { ok: true, method: 'GET' });

    assert.equal(requests.length, 2);
    assert.equal(requests[0].headers['Content-Type'], 'application/json');
    assert.equal(requests[0].body, JSON.stringify({ ok: 1 }));
    assert.equal(requests[1].body, undefined);
    assert.equal(requests[1].headers['Content-Type'], undefined);
  } finally {
    globalThis.fetch = origFetch;
  }
});
