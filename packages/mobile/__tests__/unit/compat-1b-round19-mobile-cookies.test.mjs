/**
 * Subtask 1B Round 19 Mobile Cookie Containment & Android CapacitorHttp Adapter regressions
 * (`R18-P2-1`, `R18-P2-2`) —
 * Tests the compiled `createCapacitorPlatformBridge` against:
 * 1. Real loopback HTTP server with persistent same-origin HttpOnly cookie jar (Direct transport),
 * 2. Real Noise_IK + Yamux encrypted Mobile Relay tunnel with persistent Relay cookie jar,
 * 3. Exact replay of installed Capacitor Android `HttpRequestHandler.parseJSON` + `native-bridge.js`
 *    fetch normalization over real loopback HTTP server with persistent cookie jar.
 * (packages/mobile/__tests__/unit/compat-1b-round19-mobile-cookies.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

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
import { createCapacitorPlatformBridge } from '../../dist/capacitor-bridge.mjs';

function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function createMemoryFilesystem() {
  const files = new Map();
  return {
    files,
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

/**
 * Simulates a spec-accurate persistent same-origin browser cookie jar (including HttpOnly cookies):
 * - Stores `Set-Cookie` per origin when `init?.credentials !== 'omit'`
 * - Automatically attaches stored cookies on same-origin requests unless `init?.credentials === 'omit'`
 */
function createPersistentHttpOnlyCookieFetch(origFetch) {
  const jar = new Map();

  const storeSetCookies = (origin, headers) => {
    const list = typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : (headers.get('set-cookie') ? [headers.get('set-cookie')] : []);
    if (list.length === 0) return;
    let bucket = jar.get(origin);
    if (!bucket) {
      bucket = new Map();
      jar.set(origin, bucket);
    }
    for (const raw of list) {
      const pair = String(raw).split(';')[0]?.trim();
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      bucket.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  };

  const buildCookieHeader = (origin) => {
    const bucket = jar.get(origin);
    if (!bucket || bucket.size === 0) return '';
    return Array.from(bucket.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  };

  const wrappedFetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const origin = new URL(urlStr).origin.toLowerCase();
    const omitCredentials = init?.credentials === 'omit';
    const headers = new Headers(init?.headers ?? {});
    if (!omitCredentials && !headers.has('cookie')) {
      const cookie = buildCookieHeader(origin);
      if (cookie) headers.set('cookie', cookie);
    }
    const res = await origFetch(urlStr, { ...init, headers });
    if (!omitCredentials) {
      storeSetCookies(origin, res.headers);
    }
    return res;
  };

  return { wrappedFetch, jar };
}

/**
 * Exact behavioral replay of installed `@capacitor/android`:
 * - `HttpRequestHandler.java:308-335` (`parseJSON`): returns `""` for empty/whitespace,
 *   parsed JSON object/array when valid, or the raw string when JSON parsing throws.
 * - `native-bridge.js:522-534`: when `content-type` starts with `application/json`,
 *   re-encodes `nativeResponse.data` via `JSON.stringify(...)`; sets `data = null` for 204.
 */
function simulateCapacitorAndroidParseJson(rawText) {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return '';
  try {
    const parsed = JSON.parse(rawText);
    if (parsed !== null && typeof parsed === 'object') {
      return parsed;
    }
    return rawText;
  } catch {
    return rawText;
  }
}

function createAndroidCapacitorHttpFetch(origFetch) {
  const jar = new Map();
  const storeSetCookies = (origin, headers) => {
    const list = typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : (headers.get('set-cookie') ? [headers.get('set-cookie')] : []);
    if (list.length === 0) return;
    let bucket = jar.get(origin);
    if (!bucket) {
      bucket = new Map();
      jar.set(origin, bucket);
    }
    for (const raw of list) {
      const pair = String(raw).split(';')[0]?.trim();
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      bucket.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  };
  const buildCookieHeader = (origin) => {
    const bucket = jar.get(origin);
    if (!bucket || bucket.size === 0) return '';
    return Array.from(bucket.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  };
  const androidFetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const origin = new URL(urlStr).origin.toLowerCase();
    const method = (init?.method || 'GET').toUpperCase();
    // Match installed native-bridge.js:515-521: native POSTs drop credentials:'omit' and CapacitorCookieManager supplies cookies independently
    const isNativeBridgePost = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && method !== 'TRACE';
    const omitCredentials = !isNativeBridgePost && init?.credentials === 'omit';
    const headers = new Headers(init?.headers ?? {});
    if (!omitCredentials && !headers.has('cookie')) {
      const cookie = buildCookieHeader(origin);
      if (cookie) headers.set('cookie', cookie);
    }
    const rawRes = await origFetch(urlStr, { ...init, headers });
    if (!omitCredentials) storeSetCookies(origin, rawRes.headers);
    if (!isNativeBridgePost) return rawRes;

    const contentType = rawRes.headers.get('content-type') || '';
    const isJson = contentType.toLowerCase().startsWith('application/json');
    const rawText = rawRes.status === 204 ? '' : await rawRes.text();
    let normalizedData;
    if (rawRes.status === 204) {
      normalizedData = null;
    } else if (isJson) {
      const nativeData = simulateCapacitorAndroidParseJson(rawText);
      normalizedData = JSON.stringify(nativeData);
    } else {
      normalizedData = rawText;
    }
    const respHeaders = new Headers(rawRes.headers);
    respHeaders.delete('content-length');
    return new Response(normalizedData, { status: rawRes.status, headers: respHeaders });
  };
  return { androidFetch, jar };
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
          clientId: 'c_r19',
          transportEpoch: 0,
          body: { kind: 'noiseData', value: { ciphertext: ct } },
        }),
      );
    };

    const sendHttpResponse = async (streamId, res) => {
      const bodyStr = typeof res.rawBody === 'string' ? res.rawBody : JSON.stringify(res.body ?? {});
      const bodyBytes = new TextEncoder().encode(bodyStr);
      const headers = [
        ...(res.headers ?? []).some((h) => h.name.toLowerCase() === 'content-type')
          ? []
          : [{ name: 'content-type', value: 'application/json' }],
        ...(res.headers ?? []),
      ];
      await sendPlainYamux(streamId, {
        payload: {
          kind: 'httpResHead',
          value: { status: res.status, headers, hasBody: bodyBytes.length > 0 },
        },
      });
      await sendPlainYamux(
        streamId,
        { payload: { kind: 'httpBodyChunk', value: { data: bodyBytes, eof: true } } },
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
                clientId: 'c_r19',
                transportEpoch: 0,
                body: { kind: 'authAck', value: { ok: true, popId: 'pop-r19', errorCode: '' } },
              }),
            );
          } else if (tf.body?.kind === 'connectReq') {
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c_r19',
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
                clientId: 'c_r19',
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
                  await sendHttpResponse(yf.streamId, res);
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

test('R18-P2-1 (Mobile Direct): failed or truncated login with persistent HttpOnly cookie jar never leaks session cookie to subsequent httpProxy calls and recovers cleanly on valid login', async () => {
  let loginMode = 'truncated';
  let ticketCalls = 0;
  const sessionCookiesSeen = [];

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      if (loginMode === 'truncated') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=truncated_direct; HttpOnly; Path=/',
        });
        res.end('{"ok":');
        return;
      }
      if (loginMode === 'valid-initial') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=prior_valid_direct; HttpOnly; Path=/',
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (loginMode === 'http-401') {
        res.writeHead(401, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=poison_401; HttpOnly; Path=/',
        });
        res.end(JSON.stringify({ detail: 'bad credentials' }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'hermes_session=recovered_direct; HttpOnly; Path=/',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
      ticketCalls += 1;
      const cookie = String(req.headers.cookie || '');
      if (cookie.includes('hermes_session=prior_valid_direct')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticket: 'tk_initial' }));
        return;
      }
      if (cookie.includes('hermes_session=recovered_direct')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticket: 'tk_recovered' }));
        return;
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (url === '/api/sessions') {
      const cookie = String(req.headers.cookie || '');
      sessionCookiesSeen.push(cookie);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, cookie }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch;
  const { wrappedFetch, jar } = createPersistentHttpOnlyCookieFetch(origFetch);
  globalThis.fetch = wrappedFetch;

  try {
    // 1. Browser (no native CapacitorCookies): truncated JSON 200 with HttpOnly cookie must reject AND not leak cookie to httpProxy
    const browserBridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });
    loginMode = 'truncated';
    const fail1 = await browserBridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(fail1.ok, false, 'truncated JSON login must fail');
    assert.equal(ticketCalls, 0, 'failed login must not call ws-ticket');

    const proxyAfterTruncated = await browserBridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    assert.equal(
      proxyAfterTruncated.cookie,
      '',
      `httpProxy must NOT forward rejected HttpOnly login cookie, got: ${proxyAfterTruncated.cookie}`,
    );

    // 2. Native CapacitorCookies cleaner clears rejected cookies, enabling valid login & recovery
    const nativeBridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        async clearCookies(opts) {
          if (opts?.url) jar.delete(new URL(opts.url).origin.toLowerCase());
        },
      },
    });
    await nativeBridge.clearGatewayCookie(baseUrl);
    loginMode = 'valid-initial';
    const okInitial = await nativeBridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(okInitial.ok, true);
    assert.equal(okInitial.ticket, 'tk_initial');

    const proxySeeded = await nativeBridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    assert.match(proxySeeded.cookie, /hermes_session=prior_valid_direct/);

    // 3. Subsequent failed re-login (HTTP 401 with poisoned Set-Cookie) clears both prior and poisoned cookies
    loginMode = 'http-401';
    const fail401 = await nativeBridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'wrong' });
    assert.equal(fail401.ok, false);
    const proxyAfter401 = await nativeBridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    assert.equal(
      proxyAfter401.cookie,
      '',
      `httpProxy must NOT forward stale or poisoned cookie after failed re-login, got: ${proxyAfter401.cookie}`,
    );

    // 4. Subsequent valid re-login recovers cookie forwarding cleanly
    loginMode = 'recovered';
    const okRecovered = await nativeBridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(okRecovered.ok, true);
    assert.equal(okRecovered.ticket, 'tk_recovered');

    const proxyRecovered = await nativeBridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    assert.match(proxyRecovered.cookie, /hermes_session=recovered_direct/);
  } finally {
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R18-P2-1 (Mobile Relay): failed or truncated login over Noise+Yamux Relay never captures or retains session cookies for subsequent httpProxy calls and recovers cleanly on valid login', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const gwPubKeyHex = bytesToHex(gwKp.publicKeyRaw);
  const instanceId = 'inst_r19_mob';
  let authorizedClientPubKey = null;
  let relayLoginMode = 'truncated';
  let relayTicketCalls = 0;

  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u_r19',
              email: 'r19@hermesflux.com',
              displayName: 'R19',
              policyId: 'default',
              disabled: false,
              hasPassword: true,
              createdAtMs: 1,
            },
            sessionToken: 'sess_r19',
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
              userId: 'u_r19',
              email: 'r19@hermesflux.com',
              displayName: 'R19',
              policyId: 'default',
              disabled: false,
              hasPassword: true,
              createdAtMs: 1,
            },
            quotaPolicy: {},
            instances: [
              {
                instanceId,
                hostname: 'r19-gw',
                gwPubKeyHex,
                activePopId: 'pop-r19',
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
            primaryPop: { popId: 'pop-r19', wsUrl: 'wss://r19.relay.hermesflux.com', regionId: 'cn-east' },
            standbyPop: null,
            popTicketB64: Buffer.from('r19_ticket').toString('base64'),
            popManifestB64: Buffer.from('r19_manifest').toString('base64'),
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  const relayTransportFactory = createNoiseResponderTransportFactory({
    instanceId,
    gwKp,
    getClientPubKey: () => authorizedClientPubKey,
    onHttpRequest: async (req) => {
      const cookieHdr = req.headers.find((h) => h.name.toLowerCase() === 'cookie')?.value || '';
      if (req.path === '/api/status') {
        return { status: 200, body: { auth_required: true, version: '1.1.2' } };
      }
      if (req.path === '/auth/password-login') {
        if (relayLoginMode === 'truncated') {
          return {
            status: 200,
            headers: [
              { name: 'content-type', value: 'application/json' },
              { name: 'set-cookie', value: 'hermes_session=relay_truncated; HttpOnly; Path=/' },
            ],
            rawBody: '{"ok":',
          };
        }
        if (relayLoginMode === 'valid-initial') {
          return {
            status: 200,
            headers: [{ name: 'set-cookie', value: 'hermes_session=relay_prior; HttpOnly; Path=/' }],
            body: { ok: true },
          };
        }
        return {
          status: 200,
          headers: [{ name: 'set-cookie', value: 'hermes_session=relay_recovered; HttpOnly; Path=/' }],
          body: { ok: true },
        };
      }
      if (req.path === '/api/auth/ws-ticket') {
        relayTicketCalls += 1;
        if (cookieHdr.includes('hermes_session=relay_prior')) {
          return { status: 200, body: { ticket: 'tk_relay_prior' } };
        }
        if (cookieHdr.includes('hermes_session=relay_recovered')) {
          return { status: 200, body: { ticket: 'tk_relay_recovered' } };
        }
        return { status: 401, body: { error: 'missing cookie' } };
      }
      if (req.path === '/api/sessions') {
        return { status: 200, body: { ok: true, cookie: cookieHdr } };
      }
      return { status: 404, body: { error: 'not found' } };
    },
  });

  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    isPluginAvailable: () => false,
    filesystem: createMemoryFilesystem(),
    relayAccountClient: accountClient,
    relayTransportFactory,
  });

  try {
    const loginAcc = await bridge.relayLogin({ email: 'r19@hermesflux.com', password: 'pw' });
    assert.equal(loginAcc.ok, true);
    const conn = await bridge.relayConnectInstance({ instanceId });
    assert.equal(conn.ok, true);
    const relayUrl = buildRelaySyntheticOrigin(instanceId);

    // 1. Truncated JSON login over Relay must fail, issue 0 ticket calls, and NOT capture cookie
    relayLoginMode = 'truncated';
    const failTrunc = await bridge.authenticateGateway({ url: relayUrl, username: 'u', password: 'p' });
    assert.equal(failTrunc.ok, false);
    assert.equal(relayTicketCalls, 0);

    const sessionsAfterTrunc = await bridge.httpProxy({ baseUrl: relayUrl, path: '/api/sessions', method: 'GET' });
    assert.equal(
      sessionsAfterTrunc.cookie,
      '',
      `Mobile Relay httpProxy must NOT forward cookie from truncated login, got: ${sessionsAfterTrunc.cookie}`,
    );

    // 2. Valid Relay login seeds cookie, then truncated re-login wipes it so prior cookie does not survive
    relayLoginMode = 'valid-initial';
    const okInitial = await bridge.authenticateGateway({ url: relayUrl, username: 'u', password: 'p' });
    assert.equal(okInitial.ok, true);
    assert.equal(okInitial.ticket, 'tk_relay_prior');

    const sessionsSeeded = await bridge.httpProxy({ baseUrl: relayUrl, path: '/api/sessions', method: 'GET' });
    assert.match(sessionsSeeded.cookie, /hermes_session=relay_prior/);

    relayLoginMode = 'truncated';
    const failReLogin = await bridge.authenticateGateway({ url: relayUrl, username: 'u', password: 'p' });
    assert.equal(failReLogin.ok, false);

    const sessionsAfterFail = await bridge.httpProxy({ baseUrl: relayUrl, path: '/api/sessions', method: 'GET' });
    assert.equal(
      sessionsAfterFail.cookie,
      '',
      `Mobile Relay httpProxy must NOT keep stale or truncated cookie after failed re-login, got: ${sessionsAfterFail.cookie}`,
    );

    // 3. Subsequent valid Relay login recovers cleanly
    relayLoginMode = 'recovered';
    const okRecovered = await bridge.authenticateGateway({ url: relayUrl, username: 'u', password: 'p' });
    assert.equal(okRecovered.ok, true);
    assert.equal(okRecovered.ticket, 'tk_relay_recovered');
    const sessionsRecovered = await bridge.httpProxy({ baseUrl: relayUrl, path: '/api/sessions', method: 'GET' });
    assert.match(sessionsRecovered.cookie, /hermes_session=relay_recovered/);
  } finally {
    await bridge.relayDisconnectInstance(instanceId);
  }
});

test('R18-P2-2 (Mobile Android Adapter): CapacitorHttp parseJSON + native-bridge replay rejects truncated JSON login without leaking cookies while preserving empty 200, 204, and text/plain logins', async () => {
  let mode = 'truncated';
  let ticketCalls = 0;

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      if (mode === 'truncated') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=android_truncated; HttpOnly; Path=/',
        });
        res.end('{"ok":');
        return;
      }
      if (mode === 'empty-json-200') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=android_empty200; HttpOnly; Path=/',
        });
        res.end('');
        return;
      }
      if (mode === 'no-content-204') {
        res.writeHead(204, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=android_204; HttpOnly; Path=/',
        });
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Set-Cookie': 'hermes_session=android_text; HttpOnly; Path=/',
      });
      res.end('OK');
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
      ticketCalls += 1;
      const cookie = String(req.headers.cookie || '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk:${cookie}` }));
      return;
    }
    if (url === '/api/sessions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, cookie: String(req.headers.cookie || '') }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch;
  const { androidFetch, jar } = createAndroidCapacitorHttpFetch(origFetch);
  globalThis.fetch = androidFetch;

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        async clearCookies(opts) {
          if (opts?.url) jar.delete(new URL(opts.url).origin.toLowerCase());
        },
      },
    });

    // 1. Truncated JSON 200 wrapped by Android parseJSON + native-bridge JSON.stringify MUST fail!
    mode = 'truncated';
    const truncRes = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(truncRes.ok, false, 'Android CapacitorHttp double-serialized truncated JSON must fail');
    assert.equal(ticketCalls, 0, 'Android rejected login must not call ws-ticket');

    const proxyAfterTrunc = await bridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    assert.equal(proxyAfterTrunc.cookie, '', 'Android rejected login must not leak cookie to httpProxy');

    // 2. Empty 200 application/json (Android serializes "" -> '""') MUST succeed
    mode = 'empty-json-200';
    const empty200 = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(empty200.ok, true, `Android empty JSON 200 must succeed: ${empty200.message}`);
    assert.match(empty200.ticket || '', /hermes_session=android_empty200/);

    // 3. 204 No Content MUST succeed
    mode = 'no-content-204';
    const noContent = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(noContent.ok, true, `Android 204 No Content must succeed: ${noContent.message}`);
    assert.match(noContent.ticket || '', /hermes_session=android_204/);

    // 4. text/plain 200 MUST succeed
    mode = 'text-plain';
    const textOk = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(textOk.ok, true, `Android text/plain 200 must succeed: ${textOk.message}`);
    assert.match(textOk.ticket || '', /hermes_session=android_text/);
  } finally {
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
