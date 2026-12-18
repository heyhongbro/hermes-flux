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

function createNoiseRetryTransportFactory({ instanceId, gwKp, getClientPubKey, onHttpRequest }) {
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
    const respParser = new YamuxParser();
    let msgQueue = Promise.resolve();

    const sendPlainYamux = async (streamId, subFrame, flags = 0) => {
      const yf = encodeYamuxFrame({
        frameType: YAMUX_TYPE_DATA,
        flags,
        streamId,
        length: 0,
        data: encodeLengthPrefixedSubstream(subFrame),
      });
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
      sendBinary(raw) {
        msgQueue = msgQueue.then(async () => {
          const tf = decodeTunnelFrame(raw);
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
          } else if (tf.body?.kind === 'noiseData' && !respSend) {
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

test('RISK-P1-6b: Mobile capacitor-bridge httpProxy retries once on recoverable Relay 4012/4011 disconnect (Desktop parity)', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const instanceId = 'inst_mob_retry';
  const gwPubKeyHex = Buffer.from(gwKp.publicKeyRaw).toString('hex');
  let authorizedClientPubKey = null;
  let httpAttempts = 0;

  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u_mob',
              email: 'mobile@hermesflux.com',
              displayName: 'Mobile User',
              policyId: 'default',
              disabled: false,
              hasPassword: true,
              createdAtMs: 1,
            },
            sessionToken: 'sess_mob_1',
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
              userId: 'u_mob',
              email: 'mobile@hermesflux.com',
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
    relayTransportFactory: createNoiseRetryTransportFactory({
      instanceId,
      gwKp,
      getClientPubKey: () => authorizedClientPubKey,
      onHttpRequest: async (attempt, _req, trigger4012) => {
        httpAttempts += 1;
        if (attempt === 1) {
          trigger4012();
          return null;
        }
        return { status: 200, body: { ok: true, retried: true } };
      },
    }),
  });

  const loginRes = await bridge.relayLogin({ email: 'mobile@hermesflux.com', password: 'pw' });
  assert.equal(loginRes.ok, true);
  const connRes = await bridge.relayConnectInstance({ instanceId });
  assert.equal(connRes.ok, true);

  try {
    const res = await bridge.httpProxy({
      baseUrl: connRes.gatewayUrl,
      path: '/api/sessions',
      method: 'GET',
    });
    assert.deepEqual(res, { ok: true, retried: true });
    assert.equal(httpAttempts, 2, 'Mobile httpProxy should retry once after 4012 GATEWAY_MIGRATED');
  } finally {
    await bridge.relayDisconnectInstance?.(instanceId);
  }
});

test('RISK-P2-2: Mobile httpProxy 413 error message reflects custom maxInlineBytes instead of hardcoded 50MB', async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({
      'content-type': 'image/png',
      'content-length': String(5 * 1024 * 1024),
    }),
    body: { cancel: async () => {} },
    blob: async () => new Blob([new Uint8Array(8)], { type: 'image/png' }),
  });

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      filesystem: createMemoryFilesystem(),
    });

    await assert.rejects(
      () =>
        bridge.httpProxy({
          baseUrl: 'https://gw.example.com',
          path: '/api/fs/download?path=img.png',
          method: 'GET',
          maxInlineBytes: 2 * 1024 * 1024,
        }),
      (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /413/);
        assert.match(msg, /2\s*MB/i, `expected 413 error to report custom 2MB limit, got: ${msg}`);
        assert.doesNotMatch(msg, /50\s*MB/i, `413 error leaked hardcoded 50MB text: ${msg}`);
        return true;
      },
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});
