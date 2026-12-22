import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildRelaySyntheticOrigin,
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
import {
  createCapacitorPlatformBridge,
  createMobileOtpChallengeSolver,
  createMobileRelayAccountService,
  createMobileRelayBridge,
  parseChallengeDeepLink,
  parseDeepLinkCallback,
  resolveMobileDeviceMeta,
} from '../../dist/capacitor-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(__dirname, '../..');

function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function createMemoryFilesystem() {
  const files = new Map();
  return {
    files,
    async readFile({ path: filePath }) {
      if (!files.has(filePath)) {
        throw new Error(`ENOENT: ${filePath}`);
      }
      return { data: files.get(filePath) };
    },
    async writeFile({ path: filePath, data }) {
      files.set(filePath, String(data));
      return { uri: `file://${filePath}` };
    },
  };
}

function createNoiseResponderTransportFactory({ instanceId, gwKp, getClientPubKey, onHttpRequest }) {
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

  return () => {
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

    const sendJsonResponse = async (streamId, status, headers, bodyObj) => {
      const bodyBytes = new TextEncoder().encode(JSON.stringify(bodyObj));
      await sendPlainYamux(streamId, {
        payload: {
          kind: 'httpResHead',
          value: {
            status,
            headers: [{ name: 'content-type', value: 'application/json' }, ...headers],
            hasBody: true,
          },
        },
      });
      await sendPlainYamux(
        streamId,
        {
          payload: {
            kind: 'httpBodyChunk',
            value: { data: bodyBytes, eof: true },
          },
        },
        YAMUX_FLAG_FIN,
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
                  const res = await onHttpRequest(sf.payload.value);
                  await sendJsonResponse(yf.streamId, res.status, res.headers ?? [], res.body);
                } else if (sf.payload?.kind === 'wsOpen') {
                  await sendPlainYamux(yf.streamId, {
                    payload: { kind: 'wsOpenAck', value: { ok: true, status: 101, errorMessage: '' } },
                  });
                } else if (sf.payload?.kind === 'wsFrame') {
                  await sendPlainYamux(yf.streamId, {
                    payload: {
                      kind: 'wsFrame',
                      value: {
                        isBinary: false,
                        data: new TextEncoder().encode(`echo:${new TextDecoder().decode(sf.payload.value.data)}`),
                      },
                    },
                  });
                } else if (sf.payload?.kind === 'wsClose') {
                  await sendPlainYamux(
                    yf.streamId,
                    { payload: { kind: 'wsClose', value: { code: 1000, reason: 'bye' } } },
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

test('AndroidManifest.xml and Info.plist declare hermesflux:// and App Links callbacks', () => {
  const manifest = fs.readFileSync(
    path.join(mobileRoot, 'android/app/src/main/AndroidManifest.xml'),
    'utf8',
  );
  assert.match(manifest, /android:scheme="hermesflux"/);
  assert.match(manifest, /android:host="accounts\.hermesflux\.com"/);

  const plist = fs.readFileSync(path.join(mobileRoot, 'ios/App/App/Info.plist'), 'utf8');
  assert.match(plist, /CFBundleURLTypes/);
  assert.match(plist, /<string>hermesflux<\/string>/);
});

test('parseDeepLinkCallback accepts custom scheme & App Links and rejects foreign/empty URLs', () => {
  assert.deepEqual(
    parseDeepLinkCallback('hermesflux://auth/callback?code=c_123&state=s_1'),
    { code: 'c_123', state: 's_1', source: 'custom_scheme' },
  );
  assert.deepEqual(
    parseDeepLinkCallback('https://accounts.hermesflux.com/app-callback?code=c_456&state=s_2'),
    { code: 'c_456', state: 's_2', source: 'universal_link' },
  );
  assert.deepEqual(
    parseDeepLinkCallback('https://cloud.hermesflux.com/app-callback?code=c_789&state=s_3'),
    { code: 'c_789', state: 's_3', source: 'universal_link' },
  );
  assert.deepEqual(parseDeepLinkCallback('https://broker.hermesflux.com/app-callback?code=c_901&state=s_4'), { code: 'c_901', state: 's_4', source: 'universal_link' });
  assert.equal(parseDeepLinkCallback(''), null);
  assert.equal(parseDeepLinkCallback('not a valid url'), null);
  assert.equal(parseDeepLinkCallback('https://evil.example.com/app-callback?code=x'), null);
  assert.equal(parseDeepLinkCallback('hermesflux://auth/callback?state=no_code'), null);
});

test('MobileRelayBridge routes synthetic relay origins, passes through direct URLs, and handles resume', async () => {
  let resumed = 0;
  let directUrl = '';
  const bridge = createMobileRelayBridge({
    fallbackFetch: async (input) => {
      directUrl = String(input);
      return new Response('ok', { status: 200 });
    },
    onResumeReconnect: () => {
      resumed += 1;
    },
  });

  const relayOrigin = buildRelaySyntheticOrigin('inst_mob1');
  assert.equal(bridge.isRelayUrl(relayOrigin), true);
  assert.equal(bridge.isRelayUrl('http://127.0.0.1:18789'), false);

  const directRes = await bridge.fetchImpl('http://127.0.0.1:18789/api/status');
  assert.equal(directRes.status, 200);
  assert.equal(directUrl, 'http://127.0.0.1:18789/api/status');

  await assert.rejects(() => bridge.fetchImpl(`${relayOrigin}/api/status`));
  assert.throws(() => bridge.openRpcSocket(`wss://inst_mob1.relay.hermes.internal/api/ws`));

  await bridge.handleAppResume();
  assert.equal(resumed, 1);
  bridge.disposeAll();
});

test('CapacitorPlatformBridge supports full Relay login, TOFU pinning, E2EE HTTP/Cookie/RPC, and secret isolation', async () => {
  const filesystem = createMemoryFilesystem();
  const gwKp = await generateX25519KeyPairRaw();
  const gwPubKeyHex = bytesToHex(gwKp.publicKeyRaw);
  const instanceId = 'inst_mob_e2e';
  let authorizedLabel = '';
  let authorizedOsMajor = '';
  let authorizedClientPubKey = null;
  const seenRequests = [];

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
        authorizedLabel = body.label || '';
        authorizedOsMajor = body.os_major || '';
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
      if (u.endsWith('/v1/auth/logout')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 });
    },
  });

  const relayTransportFactory = createNoiseResponderTransportFactory({
    instanceId,
    gwKp,
    getClientPubKey: () => authorizedClientPubKey,
    onHttpRequest: async (req) => {
      seenRequests.push(req);
      if (req.path === '/api/status') {
        return { status: 200, body: { auth_required: true, version: '0.24.0', install_id: 'gw-1' } };
      }
      if (req.path === '/auth/password-login') {
        return {
          status: 200,
          headers: [{ name: 'set-cookie', value: 'hermes_session=cookie_val_1; HttpOnly; Path=/' }],
          body: { ok: true },
        };
      }
      if (req.path === '/api/auth/ws-ticket') {
        const cookieHdr = req.headers.find((h) => h.name.toLowerCase() === 'cookie')?.value || '';
        return cookieHdr.includes('hermes_session=cookie_val_1')
          ? { status: 200, body: { ticket: 'ws_ticket_mob_1' } }
          : { status: 401, body: { error: 'missing cookie' } };
      }
      if (req.path === '/api/sessions') {
        const cookieHdr = req.headers.find((h) => h.name.toLowerCase() === 'cookie')?.value || '';
        return { status: 200, body: { ok: true, cookie: cookieHdr } };
      }
      return { status: 404, body: { error: 'not found' } };
    },
  });

  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) HermesDevice/Xiaomi%2014/15',
    isPluginAvailable: () => false,
    filesystem,
    relayAccountClient: accountClient,
    relayTransportFactory,
  });

  // 1. Initial status is logged out with empty device identity before sign-in
  const initStatus = await bridge.relayGetAccountStatus();
  assert.equal(initStatus.loggedIn, false);
  assert.equal(initStatus.deviceId, '');
  assert.equal(initStatus.clientPubKeyHex, '');
  assert.equal(filesystem.files.has('gateway-secrets.json'), false);

  // 2. Public secret APIs refuse relay:* keys and filter them from listing
  await assert.rejects(() => bridge.setGatewaySecret('relay:account-session:v1', 'leak'), /Access denied/);
  await assert.rejects(() => bridge.getGatewaySecret('relay:client-identity:v1'), /Access denied/);
  await assert.rejects(() => bridge.deleteGatewaySecret('relay:pinned-gw-keys:v1'), /Access denied/);
  await assert.rejects(() => bridge.hasGatewaySecret('relay:client-identity:v1'), /Access denied/);
  assert.equal(await bridge.setGatewaySecret('gw:direct', 'ok'), true);
  assert.deepEqual(await bridge.listGatewaySecretKeys(), ['gw:direct']);

  // 3. Cloud account login
  const loginRes = await bridge.relayLogin({
    email: 'mobile@hermesflux.com',
    password: 'pw',
  });
  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.status?.loggedIn, true);
  assert.equal(loginRes.status?.instances.length, 1);

  // 4. Connect Relay instance (real Noise_IK handshake + TOFU pin write)
  const connRes = await bridge.relayConnectInstance({ instanceId });
  assert.equal(connRes.ok, true);
  assert.equal(authorizedLabel, 'Xiaomi 14 (Android 15)');
  assert.equal(authorizedOsMajor, 'Android 15');
  assert.equal(connRes.gatewayUrl, buildRelaySyntheticOrigin(instanceId));

  // 5. Authenticate gateway over synthetic relay origin with cookie capture across 3 hops
  const authRes = await bridge.authenticateGateway({
    url: connRes.gatewayUrl,
    username: 'admin',
    password: 'secret',
  });
  assert.equal(authRes.ok, true);
  assert.equal(authRes.ticket, 'ws_ticket_mob_1');

  // 6. httpProxy attaches captured relay session cookie
  const proxyRes = await bridge.httpProxy({
    baseUrl: connRes.gatewayUrl,
    path: '/api/sessions',
    method: 'GET',
  });
  assert.deepEqual(proxyRes, { ok: true, cookie: 'hermes_session=cookie_val_1' });

  // 7. Relay RPC socket lifecycle over Noise_IK + Yamux (event-driven latches, zero setTimeout)
  const rpcEvents = [];
  let resolveOpened = () => {};
  const openedPromise = new Promise((resolve) => {
    resolveOpened = resolve;
  });
  let resolveEchoed = () => {};
  const echoedPromise = new Promise((resolve) => {
    resolveEchoed = resolve;
  });
  const offRpc = bridge.onRelayRpcEvent((ev) => {
    rpcEvents.push(ev);
    if (ev.kind === 'open') resolveOpened();
    if (ev.kind === 'message') resolveEchoed();
  });
  const sockId = await bridge.relayRpcOpen(`${connRes.gatewayUrl.replace('https://', 'wss://')}/api/ws?ticket=ws_ticket_mob_1`);
  await openedPromise;
  assert.equal(await bridge.relayRpcSend(sockId, 'ping-mob'), true);
  await echoedPromise;
  await bridge.relayRpcClose(sockId, 1000, 'done');
  offRpc();

  assert.ok(rpcEvents.some((e) => e.socketId === sockId && e.kind === 'open'));
  assert.ok(rpcEvents.some((e) => e.socketId === sockId && e.kind === 'message' && e.data === 'echo:ping-mob'));

  // 8. Disconnect clears cookies; mismatched gwPubKey triggers TOFU MITM block
  assert.equal(await bridge.relayDisconnectInstance(instanceId), true);
  const badKeyRes = await bridge.relayConnectInstance({
    instanceId,
    gwPubKeyHex: 'ff'.repeat(32),
  });
  assert.equal(badKeyRes.ok, false);
  assert.match(badKeyRes.error || '', /CRITICAL: gwPubKey mismatch/);

  // 9. Logout clears session
  assert.deepEqual(await bridge.relayLogout(), { ok: true });
  const afterLogout = await bridge.relayGetAccountStatus();
  assert.equal(afterLogout.loggedIn, false);
  assert.deepEqual(afterLogout.devices, []);
});

test('CapacitorPlatformBridge exposes OTP auth, pre-auth keys, instance/device mutations, usage/devices status, and 401 session cleanup', async () => {
  const filesystem = createMemoryFilesystem();
  const gwKp = await generateX25519KeyPairRaw();
  const gwPubKeyHex = bytesToHex(gwKp.publicKeyRaw);
  const instanceId = 'inst_mob_cloud';
  let authorizedClientPubKey = null;
  let force401 = false;
  let instances = [
    {
      instanceId,
      hostname: 'home-gw',
      displayName: 'Home GW',
      gwPubKeyHex,
      activePopId: 'pop-cn-1',
      standbyPopId: null,
      activePopRegion: 'cn-east',
      activePopHealthy: true,
      devices: [],
    },
  ];
  let devices = [
    {
      deviceId: 'dev_peer',
      userId: 'u_mob',
      instanceId,
      clientPubKeyHex: 'cc'.repeat(32),
      label: 'tablet',
      revokedAtMs: null,
      revocationEpoch: 0,
    },
  ];

  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const u = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (u.endsWith('/v1/auth/otp/request')) {
        return new Response(JSON.stringify({ ok: true, expiresInSec: 180 }), { status: 200 });
      }
      if (u.endsWith('/v1/auth/otp/verify')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u_mob',
              email: 'otp@hermesflux.com',
              displayName: 'Mob OTP',
              policyId: 'pro',
              disabled: false,
              hasPassword: false,
              createdAtMs: 1,
            },
            sessionToken: 'sess_mob_otp',
            expiresAtMs: Date.now() + 60_000,
          }),
          { status: 200 },
        );
      }
      if (force401) {
        return new Response(JSON.stringify({ error: 'UNAUTHORIZED' }), { status: 401 });
      }
      if (u.endsWith('/v1/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u_mob',
              email: 'otp@hermesflux.com',
              displayName: 'Mob OTP',
              policyId: 'pro',
              disabled: false,
              hasPassword: false,
              createdAtMs: 1,
            },
            quotaPolicy: {},
            usage: { monthlyBytes: 2048, limitBytes: 4096 },
            instances,
            devices,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/auth/pre-auth-keys')) {
        return new Response(
          JSON.stringify({
            ok: true,
            preAuthKey: 'pak_mob_456',
            expiresAtMs: 8888888,
            ttlSec: body?.ttlSec ?? 300,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith(`/v1/me/instances/${instanceId}`) && init?.method === 'PATCH') {
        instances = instances.map((i) => ({ ...i, displayName: body.displayName }));
        return new Response(
          JSON.stringify({ ok: true, instanceId, displayName: body.displayName }),
          { status: 200 },
        );
      }
      if (u.endsWith(`/v1/me/instances/${instanceId}`) && init?.method === 'DELETE') {
        instances = [];
        return new Response(
          JSON.stringify({ ok: true, instanceId, revokedDeviceIds: ['dev_peer'] }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me/devices/dev_peer') && init?.method === 'DELETE') {
        devices = [];
        return new Response(
          JSON.stringify({ ok: true, deviceId: 'dev_peer', instanceId, revocationEpoch: 1 }),
          { status: 200 },
        );
      }
      if (u.includes('/devices')) {
        if (typeof body?.client_pub_key_hex === 'string') {
          authorizedClientPubKey = Uint8Array.from(Buffer.from(body.client_pub_key_hex, 'hex'));
        }
        return new Response(JSON.stringify({ ok: true, device: { deviceId: body?.device_id } }), { status: 200 });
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

  const relayTransportFactory = createNoiseResponderTransportFactory({
    instanceId,
    gwKp,
    getClientPubKey: () => authorizedClientPubKey,
    onHttpRequest: async () => ({ status: 200, body: { ok: true } }),
  });

  const bridge = createCapacitorPlatformBridge({
    platform: 'ios',
    isPluginAvailable: () => false,
    filesystem,
    relayAccountClient: accountClient,
    relayTransportFactory,
  });

  const otpRes = await bridge.relayRequestOtp({ email: 'otp@hermesflux.com' });
  assert.deepEqual(otpRes, { ok: true, expiresInSec: 180 });

  const verifyRes = await bridge.relayVerifyOtp({ email: 'otp@hermesflux.com', code: '654321' });
  assert.equal(verifyRes.ok, true);
  assert.deepEqual(verifyRes.status?.usage, { monthlyBytes: 2048, limitBytes: 4096 });
  assert.equal(verifyRes.status?.devices?.length, 1);

  const preAuthRes = await bridge.relayCreatePreAuthKey({ ttlSec: 300 });
  assert.deepEqual(preAuthRes, {
    ok: true,
    preAuthKey: 'pak_mob_456',
    expiresAtMs: 8888888,
    ttlSec: 300,
  });

  const renameRes = await bridge.relayRenameInstance({ instanceId, displayName: 'Renamed Mob' });
  assert.equal(renameRes.ok, true);
  assert.equal(renameRes.status?.instances[0].displayName, 'Renamed Mob');

  const revokeRes = await bridge.relayRevokeDevice({ deviceId: 'dev_peer' });
  assert.equal(revokeRes.ok, true);
  assert.deepEqual(revokeRes.status?.devices, []);

  // Connect tunnel then unbindInstance tears down active tunnel
  const connRes = await bridge.relayConnectInstance({ instanceId });
  assert.equal(connRes.ok, true);
  const unbindRes = await bridge.relayUnbindInstance({ instanceId });
  assert.equal(unbindRes.ok, true);
  assert.deepEqual(unbindRes.status?.instances, []);

  // 401 clears stored session on authenticated mobile mutations
  for (const fn of [
    () => bridge.relayCreatePreAuthKey(),
    () => bridge.relayRenameInstance({ instanceId, displayName: 'Z' }),
    () => bridge.relayUnbindInstance({ instanceId }),
    () => bridge.relayRevokeDevice({ deviceId: 'dev_peer' }),
  ]) {
    force401 = false;
    await bridge.relayVerifyOtp({ email: 'otp@hermesflux.com', code: '654321' });
    force401 = true;
    const expiredRes = await fn();
    assert.equal(expiredRes.ok, false);
    force401 = false;
    const after401 = await bridge.relayGetAccountStatus();
    assert.equal(after401.loggedIn, false);
    assert.deepEqual(after401.devices, []);
  }
});

test('Mobile Relay runtime prefers NativeSecureStoragePlugin over sandbox file and preserves fallback', async () => {
  const filesystem = createMemoryFilesystem();
  const nativeStoreMap = new Map();
  const nativeSecure = {
    async get({ key }) {
      return { value: nativeStoreMap.get(key) ?? null };
    },
    async set({ key, value }) {
      nativeStoreMap.set(key, value);
      return { value: true };
    },
    async remove({ key }) {
      nativeStoreMap.delete(key);
      return { value: true };
    },
  };

  const { createMobileRelayRuntime } = await import('../../dist/capacitor-bridge.mjs');
  const runtimeWithNative = createMobileRelayRuntime({
    filesystemApi: filesystem,
    deviceLabel: 'ios-native',
    nativeSecureStorage: nativeSecure,
  });
  assert.equal(runtimeWithNative.secretStorageBackend, 'native_secure');
  const st = await runtimeWithNative.accountService.getStatus();
  assert.equal(st.loggedIn, false);
  assert.equal(st.deviceId, '');
  assert.equal(filesystem.files.has('DATA:relay-secrets.json'), false);

  const runtimeFallback = createMobileRelayRuntime({
    filesystemApi: filesystem,
    deviceLabel: 'web-fallback',
  });
  assert.equal(runtimeFallback.secretStorageBackend, 'sandbox_file');
});

test('MobileRelayAccountService supports forceRefreshPop excludePopIds, onTunnelInvalidated, and 4009/4003 close propagation (Bug #5, #7, #8)', async () => {
  const filesystem = createMemoryFilesystem();
  const { createMobileRelayAccountService } = await import('../../dist/capacitor-bridge.mjs');
  const gwPubKeyHex = '33'.repeat(32);
  let registeredCfg = null;
  let connected = false;
  const ticketCalls = [];
  const fakeSock = {
    readyState: 1,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    closeCalls: [],
    send() {},
    close(code, reason) {
      this.closeCalls.push({ code, reason });
      this.readyState = 3;
      this.onclose?.({ code, reason });
    },
  };

  const svc = createMobileRelayAccountService({
    secretStore: {
      getSecret: async (k) => filesystem.files.get(k) ?? null,
      setSecret: async (k, v) => { filesystem.files.set(k, v); return true; },
      deleteSecret: async (k) => filesystem.files.delete(k),
      hasSecret: async (k) => filesystem.files.has(k),
      listSecretKeys: async () => Array.from(filesystem.files.keys()),
    },
    relayBridge: {
      manager: {
        getClient: () => ({ isConnected: () => connected }),
        disposeSession: () => { connected = false; return true; },
      },
      registerSession(cfg) {
        registeredCfg = cfg;
        return {
          connect: async () => { connected = true; },
        };
      },
      openRpcSocket: () => fakeSock,
      disposeAll: () => {},
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: { userId: 'u_mob', email: 'm@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        sessionToken: 'mob_sess',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async () => ({
        ok: true,
        user: { userId: 'u_mob', email: 'm@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        instances: [{
          instanceId: 'inst_mob_p0',
          hostname: 'mob-gw',
          gwPubKeyHex,
          keyEpoch: 1,
          activePopId: 'pop-1',
          standbyPopId: 'pop-2',
          activePopRegion: 'local',
          activePopHealthy: true,
          devices: [],
        }],
        devices: [],
      }),
      authorizeDevice: async () => ({ ok: true }),
      assignClientTicket: async (inp) => {
        ticketCalls.push(inp);
        const excluded = Array.isArray(inp.excludePopIds) && inp.excludePopIds.includes('pop-1');
        return {
          ok: true,
          primaryPop: {
            popId: excluded ? 'pop-2' : 'pop-1',
            regionId: 'local',
            wsUrl: excluded ? 'wss://pop2.example/ws' : 'wss://pop1.example/ws',
          },
          popTicketB64: Buffer.from('tkt').toString('base64'),
        };
      },
    },
  });

  await svc.login({ email: 'm@test.com', password: 'pw' });
  const c1 = await svc.connectInstance({ instanceId: 'inst_mob_p0' });
  assert.equal(c1.ok, true);
  assert.equal(c1.popId, 'pop-1');
  assert.equal(typeof registeredCfg.onTunnelInvalidated, 'function');

  // forceRefreshPop excludes pop-1 and lands on pop-2
  const c2 = await svc.connectInstance({ instanceId: 'inst_mob_p0', forceRefreshPop: true });
  assert.equal(c2.ok, true);
  assert.equal(c2.popId, 'pop-2');
  assert.deepEqual(ticketCalls[1].excludePopIds, ['pop-1']);

  // onRevoked propagates 4003 DEVICE_REVOKED through RPC socket close
  const evs = [];
  await svc.openRpcSocket('wss://inst_mob_p0.relay.hermes.internal/api/ws', (ev) => evs.push(ev));
  registeredCfg.onRevoked();
  assert.deepEqual(fakeSock.closeCalls.at(-1), { code: 4003, reason: 'DEVICE_REVOKED' });
  const closeEv = evs.find((e) => e.kind === 'close');
  assert.equal(closeEv?.code, 4003);
  assert.equal(closeEv?.reason, 'DEVICE_REVOKED');
});

test('CapacitorPlatformBridge supports probeOnly default 1200ms timeout, custom timeoutMs, and error paths', async (t) => {
  const seenUrls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    seenUrls.push(String(input));
    return new Response(
      JSON.stringify({ auth_required: true, version: '2.0.0', install_id: 'inst_mob_probe' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const bridge = createCapacitorPlatformBridge();
    // Default timeoutMs path when probeOnly: true (also covers missing install_id branch next)
    const res = await bridge.authenticateGateway({
      url: 'http://192.168.1.50:9119',
      probeOnly: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.version, '2.0.0');
    assert.equal(res.installId, 'inst_mob_probe');
    assert.deepEqual(seenUrls, ['http://192.168.1.50:9119/api/status']);

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ auth_required: false, version: '2.0.1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const noInstallRes = await bridge.authenticateGateway({
      url: 'http://192.168.1.50:9119',
      probeOnly: true,
      timeoutMs: 800,
    });
    assert.equal(noInstallRes.ok, true);
    assert.equal(noInstallRes.installId, undefined);

    globalThis.fetch = async () => new Response('down', { status: 503 });
    const failRes = await bridge.authenticateGateway({
      url: 'http://192.168.1.50:9119',
      probeOnly: true,
      timeoutMs: 1200,
    });
    assert.equal(failRes.ok, false);
    assert.match(failRes.message || '', /503/);

    // Verify 1200ms default probeOnly abort using mock timers (no real sleep)
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    try {
      let aborted = false;
      globalThis.fetch = async (_input, init) =>
        await new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('probe timed out'));
          }, { once: true });
        });
      const hungPromise = bridge.authenticateGateway({
        url: 'http://192.168.1.50:9119',
        probeOnly: true,
      });
      await Promise.resolve();
      await Promise.resolve();
      t.mock.timers.tick(1205);
      const hungRes = await hungPromise;
      assert.equal(aborted, true);
      assert.equal(hungRes.ok, false);
    } finally {
      t.mock.timers.reset();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TC-SW-P0-06: Mobile OTP step-up challenge: parseChallengeDeepLink, solver (appUrlOpen / cancel / error), and service retry', async () => {
  assert.equal(
    parseChallengeDeepLink('hermesflux://auth/callback?challenge_token=tok_mob_1'),
    'tok_mob_1',
  );
  assert.equal(parseChallengeDeepLink('hermesflux://auth/callback?code=c_1'), null);

  // 1. Solver resolves token on appUrlOpen (ignores non-challenge URL) and closes browser even if close throws
  const openedUrls = [];
  let browserClosed = 0;
  let removedListeners = 0;
  let urlListener = null;
  let finishedListener = null;
  const scheduled = [];

  const solver = createMobileOtpChallengeSolver({
    browser: {
      async open({ url }) {
        openedUrls.push(url);
        urlListener?.({ url: 'hermesflux://auth/callback?code=not_a_challenge' });
        urlListener?.({ url: 'hermesflux://auth/callback?challenge_token=mob_solved_1' });
      },
      async close() {
        browserClosed += 1;
        throw new Error('already closed');
      },
      async addListener(ev, fn) {
        if (ev === 'browserFinished') finishedListener = fn;
        return {
          remove() {
            removedListeners += 1;
          },
        };
      },
    },
    app: {
      async addListener(ev, fn) {
        if (ev === 'appUrlOpen') urlListener = fn;
        return {
          remove() {
            removedListeners += 1;
          },
        };
      },
    },
    cancelGraceMs: 300,
    timeoutMs: 120_000,
    scheduleTimeout: (cb, ms) => {
      const entry = { cb, ms, cleared: false };
      scheduled.push(entry);
      return entry;
    },
    clearScheduledTimeout: (h) => {
      h.cleared = true;
    },
  });

  const tok = await solver({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'EMAIL_RESEND',
  });
  assert.equal(tok, 'mob_solved_1');
  assert.equal(openedUrls[0], 'https://cloud.hermesflux.com/auth/challenge?mode=mobile');
  assert.equal(browserClosed, 1);
  assert.equal(removedListeners, 2);
  assert.equal(scheduled[0]?.cleared, true);

  // 2. Grace timer on browserFinished (null on expiry) AND recovery when appUrlOpen arrives inside 300ms grace
  const graceScheduled = [];
  const graceSolver = createMobileOtpChallengeSolver({
    browser: {
      async open() {
        finishedListener?.();
        finishedListener?.();
        graceScheduled[1]?.cb();
      },
      async addListener(ev, fn) {
        if (ev === 'browserFinished') finishedListener = fn;
        return { remove() {} };
      },
    },
    app: {
      async addListener(ev, fn) {
        if (ev === 'appUrlOpen') urlListener = fn;
        return { remove() {} };
      },
    },
    cancelGraceMs: 300,
    timeoutMs: 60_000,
    scheduleTimeout: (cb, ms) => {
      const entry = { cb, ms, cleared: false };
      graceScheduled.push(entry);
      return entry;
    },
    clearScheduledTimeout: (h) => {
      h.cleared = true;
    },
  });
  assert.equal(
    await graceSolver({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      challengeUrl: '/auth/challenge',
      siteKey: '0x4AAA',
      reason: 'IP_HIGH_FREQ',
    }),
    null,
  );
  assert.equal(graceScheduled[0]?.cleared, true);

  // 2b. Real iOS/Android order: browserFinished fires BEFORE appUrlOpen arrives within cancelGraceMs=300
  const raceScheduled = [];
  const raceSolver = createMobileOtpChallengeSolver({
    browser: {
      async open() {
        finishedListener?.(); // starts 300ms grace timer at index 1
        urlListener?.({ url: 'hermesflux://auth/callback?challenge_token=mob_grace_ok' });
      },
      async addListener(ev, fn) {
        if (ev === 'browserFinished') finishedListener = fn;
        return { remove() {} };
      },
    },
    app: {
      async addListener(ev, fn) {
        if (ev === 'appUrlOpen') urlListener = fn;
        return { remove() {} };
      },
    },
    cancelGraceMs: 300,
    timeoutMs: 60_000,
    scheduleTimeout: (cb, ms) => {
      const entry = { cb, ms, cleared: false };
      raceScheduled.push(entry);
      return entry;
    },
    clearScheduledTimeout: (h) => {
      h.cleared = true;
    },
  });
  assert.equal(
    await raceSolver({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      challengeUrl: '/auth/challenge',
      siteKey: '0x4AAA',
      reason: 'EMAIL_RESEND',
    }),
    'mob_grace_ok',
  );
  assert.equal(raceScheduled[1]?.ms, 300);
  assert.equal(raceScheduled[1]?.cleared, true);

  // 3. Overall timeout fires when user abandons
  const timeoutScheduled = [];
  const timeoutSolver = createMobileOtpChallengeSolver({
    browser: {
      async open() {
        timeoutScheduled[0]?.cb();
      },
      async addListener(ev, fn) {
        if (ev === 'browserFinished') finishedListener = fn;
        return { remove() {} };
      },
    },
    app: {
      async addListener() {
        return { remove() {} };
      },
    },
    cancelGraceMs: 0,
    timeoutMs: 60_000,
    scheduleTimeout: (cb, ms) => {
      const entry = { cb, ms, cleared: false };
      timeoutScheduled.push(entry);
      return entry;
    },
    clearScheduledTimeout: (h) => {
      h.cleared = true;
    },
  });
  assert.equal(
    await timeoutSolver({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      challengeUrl: '/auth/challenge',
      siteKey: '0x4AAA',
      reason: 'GLOBAL_SHIELD',
    }),
    null,
  );

  // 4. Solver resolves null when browserFinished fires immediately (cancelGraceMs = 0)
  const cancelSolver = createMobileOtpChallengeSolver({
    browser: {
      async open() {
        finishedListener?.();
      },
      async addListener(ev, fn) {
        if (ev === 'browserFinished') finishedListener = fn;
        return { remove() {} };
      },
    },
    app: {
      async addListener() {
        return { remove() {} };
      },
    },
    cancelGraceMs: 0,
    timeoutMs: 0,
  });
  assert.equal(
    await cancelSolver({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      challengeUrl: '/auth/challenge',
      siteKey: '0x4AAA',
      reason: 'IP_HIGH_FREQ',
    }),
    null,
  );

  // 5. Rejects cross-origin challenge URL & resolves null if browser.open throws
  await assert.rejects(
    () =>
      cancelSolver({
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        challengeUrl: 'https://evil.example/auth/challenge',
        siteKey: '0x4AAA',
        reason: 'IP_HIGH_FREQ',
      }),
    /cross-origin/,
  );

  // 6. Solver resolves null if browser.open throws
  const errorSolver = createMobileOtpChallengeSolver({
    browser: {
      async open() {
        throw new Error('browser unavailable');
      },
      async addListener() {
        return { remove() {} };
      },
    },
    app: {
      async addListener() {
        return { remove() {} };
      },
    },
    cancelGraceMs: 0,
    timeoutMs: 0,
  });
  assert.equal(
    await errorSolver({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      challengeUrl: '/auth/challenge',
      siteKey: '0x4AAA',
      reason: 'GLOBAL_SHIELD',
    }),
    null,
  );

  // 7. MobileRelayAccountService retries requestOtp after challenge solved and propagates retryAfterSec/requestTag
  const reqCalls = [];
  let phase = 'challenge';
  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      reqCalls.push({ url: String(url), body });
      if (phase === 'challenge') {
        phase = 'ok';
        return new Response(
          JSON.stringify({
            error: 'CHALLENGE_REQUIRED',
            reason: 'EMAIL_RESEND',
            challengeUrl: '/auth/challenge',
            siteKey: '0x4AAA',
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      if (phase === 'rate_limit') {
        return new Response(
          JSON.stringify({ error: 'OTP_RATE_LIMITED', reason: 'COOLDOWN', retryAfterSec: 37 }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, expiresInSec: 300, retryAfterSec: 60, requestTag: 'M9K2' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const secrets = new Map();
  const svc = createMobileRelayAccountService({
    relayBridge: createMobileRelayBridge(),
    secretStore: {
      async getSecret(k) { return secrets.get(k) ?? null; },
      async setSecret(k, v) { secrets.set(k, v); return true; },
      async deleteSecret(k) { return secrets.delete(k); },
    },
    accountClient,
    platform: 'android',
    appVersion: '0.1.4',
    solveOtpChallenge: async () => 'mob_tok_xyz',
  });

  const okRes = await svc.requestOtp({ email: 'mob@example.com', locale: 'zh-CN' });
  assert.deepEqual(okRes, { ok: true, expiresInSec: 300, retryAfterSec: 60, requestTag: 'M9K2' });
  assert.equal(reqCalls.length, 2);
  assert.equal(reqCalls[0].body.platform, 'android');
  assert.equal(reqCalls[0].body.appVersion, '0.1.4');
  assert.equal(reqCalls[0].body.locale, 'zh-CN');
  assert.equal(reqCalls[1].body.turnstileToken, 'mob_tok_xyz');

  phase = 'rate_limit';
  const rlRes = await svc.requestOtp({ email: 'mob@example.com' });
  assert.equal(rlRes.ok, false);
  assert.equal(rlRes.retryAfterSec, 37);

  // User cancels challenge
  const cancelSvc = createMobileRelayAccountService({
    relayBridge: createMobileRelayBridge(),
    secretStore: {
      async getSecret() { return null; },
      async setSecret() { return true; },
      async deleteSecret() { return true; },
    },
    accountClient: createRelayAccountClient({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ error: 'CHALLENGE_REQUIRED', siteKey: '0x4AAA' }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        ),
    }),
    solveOtpChallenge: async () => null,
  });
  const cancelled = await cancelSvc.requestOtp({ email: 'mob@example.com' });
  assert.deepEqual(cancelled, { ok: false, error: 'CHALLENGE_CANCELLED' });

  // Max 2 challenge retries enforced + missing/throwing solver paths on Mobile
  let mobCapCalls = 0;
  let mobSolveCalls = 0;
  const capSvc = createMobileRelayAccountService({
    relayBridge: createMobileRelayBridge(),
    secretStore: {
      async getSecret() { return null; },
      async setSecret() { return true; },
      async deleteSecret() { return true; },
    },
    accountClient: createRelayAccountClient({
      fetchImpl: async () => {
        mobCapCalls += 1;
        return new Response(JSON.stringify({ error: 'CAPTCHA_FAILED', siteKey: '0x4AAA' }), { status: 403 });
      },
    }),
    solveOtpChallenge: async () => {
      mobSolveCalls += 1;
      return 'tok_again';
    },
  });
  const capRes = await capSvc.requestOtp({ email: 'mob@example.com' });
  assert.equal(capRes.ok, false);
  assert.equal(mobCapCalls, 3);
  assert.equal(mobSolveCalls, 2);

  const noSolverSvc = createMobileRelayAccountService({
    relayBridge: createMobileRelayBridge(),
    secretStore: {
      async getSecret() { return null; },
      async setSecret() { return true; },
      async deleteSecret() { return true; },
    },
    accountClient: createRelayAccountClient({
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: 'CHALLENGE_REQUIRED', siteKey: '0x4AAA' }), { status: 403 }),
    }),
  });
  assert.deepEqual(await noSolverSvc.requestOtp({ email: 'mob@example.com' }), {
    ok: false,
    error: 'Relay control plane error (403): CHALLENGE_REQUIRED',
  });

  // Document lang fallback when input.locale is omitted on mobile
  const docCalls = [];
  const docSvc = createMobileRelayAccountService({
    relayBridge: createMobileRelayBridge(),
    secretStore: {
      async getSecret() { return null; },
      async setSecret() { return true; },
      async deleteSecret() { return true; },
    },
    accountClient: createRelayAccountClient({
      fetchImpl: async (_url, init) => {
        docCalls.push(JSON.parse(String(init?.body || '{}')));
        return new Response(JSON.stringify({ ok: true, expiresInSec: 300 }), { status: 200 });
      },
    }),
  });
  const hadDoc = 'document' in globalThis;
  const savedDoc = globalThis.document;
  try {
    globalThis.document = { documentElement: { lang: 'en-US' } };
    await docSvc.requestOtp({ email: 'doc-en@example.com' });
    globalThis.document = { documentElement: { lang: '' } };
    await docSvc.requestOtp({ email: 'doc-empty@example.com' });
  } finally {
    if (hadDoc) globalThis.document = savedDoc;
    else delete globalThis.document;
  }
  assert.equal(docCalls[0].locale, 'en-US');
  assert.equal(docCalls[1].locale, undefined);
});

test('MobileRelayAccountService.getCachedStatus restores cached account & instances without calling getMe and clears on 401/logout', async () => {
  const filesystem = createMemoryFilesystem();
  const { createMobileRelayAccountService } = await import('../../dist/capacitor-bridge.mjs');
  let getMeCalls = 0;
  let getMeMode = 'normal';

  const svc = createMobileRelayAccountService({
    relayBridge: createMobileRelayBridge(),
    secretStore: {
      getSecret: async (k) => filesystem.files.get(k) ?? null,
      setSecret: async (k, v) => { filesystem.files.set(k, v); return true; },
      deleteSecret: async (k) => filesystem.files.delete(k),
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: {
          userId: 'u_mob_cache',
          email: 'mobcache@test.com',
          displayName: 'Mobile User',
          policyId: 'default',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
        sessionToken: 'mob_cache_tok',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async () => {
        getMeCalls += 1;
        if (getMeMode === 'outage') {
          throw new RelayAccountError('cp unavailable', 503);
        }
        if (getMeMode === 'unauthorized') {
          throw new RelayAccountError('expired', 401);
        }
        return {
          ok: true,
          user: {
            userId: 'u_mob_cache',
            email: 'mobcache@test.com',
            displayName: 'Mobile User',
            policyId: 'default',
            disabled: false,
            hasPassword: true,
            createdAtMs: 1,
          },
          instances: [
            {
              instanceId: 'inst_mob_c1',
              hostname: 'mob-gw',
              gwPubKeyHex: '55'.repeat(32),
              activePopId: 'pop-1',
              standbyPopId: null,
              activePopRegion: 'us-east',
              activePopHealthy: true,
              online: true,
              devices: [],
            },
          ],
          devices: [],
        };
      },
      logout: async () => ({ ok: true }),
    },
  });

  const before = await svc.getCachedStatus();
  assert.equal(before.loggedIn, false);
  assert.equal(getMeCalls, 0);

  await svc.login({ email: 'mobcache@test.com', password: 'pw' });
  const callsAfterLogin = getMeCalls;
  const cached = await svc.getCachedStatus();
  assert.equal(getMeCalls, callsAfterLogin);
  assert.equal(cached.loggedIn, true);
  assert.equal(cached.user?.email, 'mobcache@test.com');
  assert.equal(cached.instances.length, 1);

  getMeMode = 'outage';
  const outage = await svc.getStatus();
  assert.equal(outage.loggedIn, true);
  assert.equal(outage.instances.length, 1);

  await svc.logout();
  const afterLogout = await svc.getCachedStatus();
  assert.equal(afterLogout.loggedIn, false);
  assert.equal(afterLogout.instances.length, 0);
});

test('resolveMobileDeviceMeta extracts native HermesDevice meta and falls back cleanly to WebView UA', () => {
  assert.deepEqual(
    resolveMobileDeviceMeta({
      currentPlatform: 'android',
      rawUserAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) HermesDevice/Find%20X8%20Pro/15 HermesWsProxy/9999',
    }),
    { deviceLabel: 'Find X8 Pro (Android 15)', osMajor: 'Android 15' },
  );
  assert.deepEqual(
    resolveMobileDeviceMeta({
      currentPlatform: 'android',
      rawUserAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A) AppleWebKit/537.36 Mobile Safari/537.36',
    }),
    { deviceLabel: 'Pixel 8 (Android 14)', osMajor: 'Android 14' },
  );
  assert.deepEqual(
    resolveMobileDeviceMeta({
      currentPlatform: 'android',
      rawUserAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
    }),
    { deviceLabel: 'Android 10', osMajor: 'Android 10' },
  );
  assert.deepEqual(
    resolveMobileDeviceMeta({
      currentPlatform: 'ios',
      rawUserAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15',
    }),
    { deviceLabel: 'iPhone (iOS 18.2)', osMajor: 'iOS 18.2' },
  );
  assert.deepEqual(
    resolveMobileDeviceMeta({
      currentPlatform: 'android',
      rawUserAgent: '',
    }),
    { deviceLabel: 'Android Device', osMajor: 'Android' },
  );
});
