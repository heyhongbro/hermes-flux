/**
 * Subtask 1B Round 21 Mobile Direct Auth Mutex, Web Production Bootstrap, Native Flight & Single-Flight Clear regressions
 * (`R20-P1-1`, `R20-P2-2`, `R20-P2-3`, `R20-P2-4`, `R20-P2-5`) —
 * Self-contained regression suite against compiled `capacitor-bridge.mjs` and shipped `capacitor-bridge.js`
 * over real loopback `http.createServer` covering:
 * 1. R20-P1-1: Concurrent Alice & Bob logins receive their own account's ticket on both shipped browser bridge and Android replay
 * 2. R20-P2-2: Shipped web `capacitor-bridge.js` (`window.hermesMobile`, with `@capacitor/core` web `CapacitorCookies` registered)
 *    never trusts `document.cookie` cleaner, isolates rejected HttpOnly cookies across reload/retry/WS purge, and allows clean 401 retry
 * 3. R20-P2-3: Staggered valid login started after login #1 headers queues cleanly before `/api/status` while unrelated proxies stay isolated
 * 4. R20-P2-4: Late unabortable native login write after WS purge drains and triggers post-drain clear before reuse (0 leaked late cookies)
 * 5. R20-P2-5: Timed-out native clear with delayed jar mutation coordinates single-flight so it can never delete a newer session
 * (packages/mobile/__tests__/unit/compat-1b-round21-mobile-auth-mutex.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { createCapacitorPlatformBridge } from '../../dist/capacitor-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shippedBridgeBundlePath = path.resolve(__dirname, '../../dist/capacitor-bridge.js');

function createMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

function createCookieJarHelpers() {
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
  return { jar, storeSetCookies, buildCookieHeader };
}

function createBrowserHttpOnlyCookieFetch(origFetch, hooks = {}) {
  const { jar, storeSetCookies, buildCookieHeader } = createCookieJarHelpers();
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
      hooks.onResponse?.(urlStr, res);
    }
    return res;
  };
  return { wrappedFetch, jar };
}

/**
 * Faithful Android CapacitorHttp replay matching installed `native-bridge.js:515-521`:
 * - Native non-GET/HEAD/OPTIONS/TRACE (e.g. POST) drops `init.credentials` AND drops `init.signal`
 *   (cannot be aborted mid-flight once dispatched to CapacitorHttp native layer).
 * - Native `HttpRequestHandler.parseJSON` stringifies malformed JSON on `application/json`.
 */
function createFaithfulAndroidNativeFetch(origFetch, hooks = {}) {
  const { jar, storeSetCookies, buildCookieHeader } = createCookieJarHelpers();
  const androidFetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const origin = new URL(urlStr).origin.toLowerCase();
    const method = (init?.method || 'GET').toUpperCase();
    const isNativeBridgePost = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && method !== 'TRACE';
    const omitCredentials = !isNativeBridgePost && init?.credentials === 'omit';
    const headers = new Headers(init?.headers ?? {});
    if (!omitCredentials && !headers.has('cookie')) {
      const cookie = buildCookieHeader(origin);
      if (cookie) headers.set('cookie', cookie);
    }
    const forwardInit = { ...init, headers };
    if (isNativeBridgePost && hooks.ignorePostAbortSignal) {
      delete forwardInit.signal;
    }
    const rawRes = await origFetch(urlStr, forwardInit);
    if (!omitCredentials) {
      storeSetCookies(origin, rawRes.headers);
      hooks.onCookieStored?.(urlStr, rawRes);
    }
    if (!isNativeBridgePost) return rawRes;

    const contentType = rawRes.headers.get('content-type') || '';
    const isJson = contentType.toLowerCase().startsWith('application/json');
    const rawText = rawRes.status === 204 ? '' : await rawRes.text();
    let normalizedData;
    if (rawRes.status === 204) {
      normalizedData = null;
    } else if (isJson) {
      const trimmed = rawText.trim();
      if (trimmed.length === 0) {
        normalizedData = JSON.stringify('');
      } else {
        try {
          const parsed = JSON.parse(rawText);
          normalizedData = JSON.stringify(parsed !== null && typeof parsed === 'object' ? parsed : rawText);
        } catch {
          normalizedData = JSON.stringify(rawText);
        }
      }
    } else {
      normalizedData = rawText;
    }
    const respHeaders = new Headers(rawRes.headers);
    respHeaders.delete('content-length');
    const out = new Response(normalizedData, { status: rawRes.status, headers: respHeaders });
    hooks.onPostSettled?.(urlStr, out);
    return out;
  };
  return { androidFetch, jar };
}

/**
 * Bootstraps the ACTUAL shipped `packages/mobile/dist/capacitor-bridge.js` browser IIFE
 * inside a clean browser-like VM realm with real `window`, `document.cookie`, `localStorage`,
 * and persistent HttpOnly `fetch`, WITHOUT disabling Capacitor's built-in web plugins.
 */
function loadShippedWebBridgeInVm({ fetchImpl, localStorage }) {
  const bundleCode = fs.readFileSync(shippedBridgeBundlePath, 'utf8');
  const attrs = new Map();
  const doc = {
    cookie: '',
    addEventListener() {},
    removeEventListener() {},
    documentElement: {
      setAttribute(k, v) { attrs.set(k, v); },
      getAttribute(k) { return attrs.get(k) ?? null; },
    },
    createElement() {
      return { style: {}, click() {} };
    },
  };
  const win = {
    localStorage,
    document: doc,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36', onLine: true },
    location: { href: 'http://127.0.0.1/', origin: 'http://127.0.0.1', protocol: 'http:' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    fetch: fetchImpl,
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;

  const sandbox = {
    window: win,
    self: win,
    globalThis: win,
    document: doc,
    localStorage,
    navigator: win.navigator,
    location: win.location,
    fetch: fetchImpl,
    Headers,
    Request,
    Response,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    Blob,
    FormData,
    FileReader: globalThis.FileReader,
    WebSocket: globalThis.WebSocket,
    crypto: globalThis.crypto,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    performance,
    structuredClone,
  };
  vm.createContext(sandbox);
  vm.runInContext(bundleCode, sandbox, { filename: 'capacitor-bridge.js' });
  assert.ok(win.hermesMobile, 'shipped capacitor-bridge.js must inject window.hermesMobile');
  return win.hermesMobile;
}

function readReqBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

test('R20-P1-1 (Concurrent Alice & Bob Logins): both shipped browser bridge and Android replay return each account its own ticket', async () => {
  const pendingLogins = new Map();
  const ticketCookiesSeen = [];

  const server = http.createServer(async (req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      const raw = await readReqBody(req);
      const body = JSON.parse(raw || '{}');
      const user = String(body.username || 'unknown');
      const respond = () => {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `hermes_session=${user}; HttpOnly; Path=/`,
        });
        res.end(JSON.stringify({ ok: true, user }));
      };
      if (pendingLogins.has(user)) {
        pendingLogins.get(user)(respond);
      } else {
        respond();
      }
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
      ticketCookiesSeen.push(cookie);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `ticket:${cookie}` }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const origFetch = globalThis.fetch;

  try {
    // 1. Shipped capacitor-bridge.js in browser VM realm (Alice & Bob dispatched concurrently)
    const storageWeb = createMemoryStorage();
    const { wrappedFetch } = createBrowserHttpOnlyCookieFetch(origFetch);
    const webBridge = loadShippedWebBridgeInVm({ fetchImpl: wrappedFetch, localStorage: storageWeb });

    const [aliceWeb, bobWeb] = await Promise.all([
      webBridge.authenticateGateway({ url: baseUrl, username: 'alice', password: 'pw' }),
      webBridge.authenticateGateway({ url: baseUrl, username: 'bob', password: 'pw' }),
    ]);
    assert.equal(aliceWeb.ok, true, `web Alice login failed: ${aliceWeb.message}`);
    assert.equal(bobWeb.ok, true, `web Bob login failed: ${bobWeb.message}`);
    assert.equal(aliceWeb.ticket, 'ticket:hermes_session=alice', `web Alice got wrong ticket: ${aliceWeb.ticket}`);
    assert.equal(bobWeb.ticket, 'ticket:hermes_session=bob', `web Bob got wrong ticket: ${bobWeb.ticket}`);

    // 2. Android faithful native replay (Alice & Bob dispatched concurrently)
    const { androidFetch, jar } = createFaithfulAndroidNativeFetch(origFetch);
    globalThis.fetch = androidFetch;
    const androidBridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        async clearCookies(opts) {
          if (opts?.url) jar.delete(new URL(opts.url).origin.toLowerCase());
        },
      },
    });
    const [aliceAndroid, bobAndroid] = await Promise.all([
      androidBridge.authenticateGateway({ url: baseUrl, username: 'alice', password: 'pw' }),
      androidBridge.authenticateGateway({ url: baseUrl, username: 'bob', password: 'pw' }),
    ]);
    assert.equal(aliceAndroid.ok, true, `Android Alice login failed: ${aliceAndroid.message}`);
    assert.equal(bobAndroid.ok, true, `Android Bob login failed: ${bobAndroid.message}`);
    assert.equal(aliceAndroid.ticket, 'ticket:hermes_session=alice', `Android Alice got wrong ticket: ${aliceAndroid.ticket}`);
    assert.equal(bobAndroid.ticket, 'ticket:hermes_session=bob', `Android Bob got wrong ticket: ${bobAndroid.ticket}`);
  } finally {
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R20-P2-2 (Shipped Web Production Bootstrap & Clean 401 Retry): window.hermesMobile never trusts web CapacitorCookies, persists taint across reload/WS purge, and allows retry after cookie-free 401', async () => {
  const modesByHost = new Map();
  let passwordPostsByHost = new Map();
  let authTicketPostsByHost = new Map();

  const createTestServer = async () => {
    const srv = http.createServer(async (req, res) => {
      const url = req.url || '/';
      const cookie = String(req.headers.cookie || '');
      const hostKey = String(req.headers.host || '');
      const mode = modesByHost.get(hostKey) || 'truncated';
      if (url === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
        return;
      }
      if (url === '/auth/password-login' && req.method === 'POST') {
        const raw = await readReqBody(req);
        const body = JSON.parse(raw || '{}');
        passwordPostsByHost.set(hostKey, (passwordPostsByHost.get(hostKey) || 0) + 1);
        if (mode === 'truncated') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': 'hermes_session=truncated; HttpOnly; Path=/',
          });
          res.end('{"ok":');
          return;
        }
        if (mode === 'no-set-cookie-200') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (mode === 'clean-401') {
          if (body.password === 'correct-pw') {
            res.writeHead(200, {
              'Content-Type': 'application/json',
              'Set-Cookie': 'hermes_session=recovered_401; HttpOnly; Path=/',
            });
            res.end(JSON.stringify({ ok: true }));
          } else {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ detail: 'invalid password' }));
          }
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=ws_ok; HttpOnly; Path=/',
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (url.startsWith('/api/auth/ws-ticket') && req.method === 'POST') {
        if (!url.includes('probe=1')) {
          authTicketPostsByHost.set(hostKey, (authTicketPostsByHost.get(hostKey) || 0) + 1);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticket: `ticket:${cookie}`, cookie }));
        return;
      }
      if (url === '/api/sessions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, cookie }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    return srv;
  };

  const srvTrunc = await createTestServer();
  const srvWs = await createTestServer();
  const srv401 = await createTestServer();
  const origFetch = globalThis.fetch;

  try {
    const portTrunc = srvTrunc.address().port;
    const portWs = srvWs.address().port;
    const port401 = srv401.address().port;
    const urlTrunc = `http://127.0.0.1:${portTrunc}`;
    const wsUrl = `ws://127.0.0.1:${portWs}`;
    const httpWsUrl = `http://127.0.0.1:${portWs}`;
    const url401 = `http://127.0.0.1:${port401}`;

    modesByHost.set(`127.0.0.1:${portTrunc}`, 'truncated');
    modesByHost.set(`127.0.0.1:${portWs}`, 'ws-valid');
    modesByHost.set(`127.0.0.1:${port401}`, 'clean-401');

    const sharedStorage = createMemoryStorage();
    const { wrappedFetch } = createBrowserHttpOnlyCookieFetch(origFetch);

    // 1. Shipped web bridge (NO test override disabling CapacitorCookies!)
    const bridge1 = loadShippedWebBridgeInVm({ fetchImpl: wrappedFetch, localStorage: sharedStorage });

    const failTrunc = await bridge1.authenticateGateway({ url: urlTrunc, username: 'u', password: 'p' });
    assert.equal(failTrunc.ok, false);
    assert.equal(authTicketPostsByHost.get(`127.0.0.1:${portTrunc}`) || 0, 0);

    for (const req of [
      { path: '/api/sessions', method: 'GET' },
      { path: '/api/status', method: 'GET' },
      { path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } },
    ]) {
      const r = await bridge1.httpProxy({ baseUrl: urlTrunc, ...req });
      assert.equal(r.cookie, '', `shipped web bridge ${req.method} ${req.path} leaked rejected HttpOnly cookie: ${r.cookie}`);
    }

    // 2. Reload shipped web bridge: taint persists and blocks retry without replacement Set-Cookie
    const bridge2 = loadShippedWebBridgeInVm({ fetchImpl: wrappedFetch, localStorage: sharedStorage });
    for (const req of [
      { path: '/api/sessions', method: 'GET' },
      { path: '/api/status', method: 'GET' },
      { path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } },
    ]) {
      const r = await bridge2.httpProxy({ baseUrl: urlTrunc, ...req });
      assert.equal(r.cookie, '', `reloaded shipped web bridge ${req.method} ${req.path} leaked cookie: ${r.cookie}`);
    }

    modesByHost.set(`127.0.0.1:${portTrunc}`, 'no-set-cookie-200');
    const postsBeforeRetry = passwordPostsByHost.get(`127.0.0.1:${portTrunc}`) || 0;
    const retryRes = await bridge2.authenticateGateway({ url: urlTrunc, username: 'u', password: 'p' });
    assert.equal(retryRes.ok, false, 'shipped web bridge retry on tainted origin must fail closed');
    assert.equal(passwordPostsByHost.get(`127.0.0.1:${portTrunc}`), postsBeforeRetry, 'must not send retry password POST on dirty origin');
    assert.equal(authTicketPostsByHost.get(`127.0.0.1:${portTrunc}`) || 0, 0);

    // 3. WS purge on shipped web bridge returns true and suppresses all 3 proxies
    const wsOk = await bridge2.authenticateGateway({ url: wsUrl, username: 'u', password: 'p' });
    assert.equal(wsOk.ok, true);
    assert.equal(await bridge2.clearGatewayCookie(wsUrl), true);
    for (const req of [
      { path: '/api/sessions', method: 'GET' },
      { path: '/api/status', method: 'GET' },
      { path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } },
    ]) {
      const r = await bridge2.httpProxy({ baseUrl: httpWsUrl, ...req });
      assert.equal(r.cookie, '', `shipped web bridge after ws:// purge leaked cookie on ${req.path}: ${r.cookie}`);
    }

    // 4. R21-Gap-1: browser web without native cleaner fails closed on 401 across reload (Fetch hides Set-Cookie),
    // while native CapacitorCookies cleaner clears on 401 and allows corrected-password retry!
    const bad401 = await bridge2.authenticateGateway({ url: url401, username: 'u', password: 'wrong-pw' });
    assert.equal(bad401.ok, false);
    const bridge3 = loadShippedWebBridgeInVm({ fetchImpl: wrappedFetch, localStorage: sharedStorage });
    const sessWhile401 = await bridge3.httpProxy({ baseUrl: url401, path: '/api/sessions', method: 'GET' });
    assert.equal(sessWhile401.cookie, '');
    const blockedRetry401 = await bridge3.authenticateGateway({ url: url401, username: 'u', password: 'correct-pw' });
    assert.equal(blockedRetry401.ok, false, 'browser without native cleaner must stay fail-closed on 401');

    const { androidFetch: nativeFetch401, jar: jar401 } = createFaithfulAndroidNativeFetch(origFetch);
    globalThis.fetch = nativeFetch401;
    const nativeBridge401 = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        async clearCookies(opts) {
          if (opts?.url) jar401.delete(new URL(opts.url).origin.toLowerCase());
        },
      },
    });
    const nativeBad401 = await nativeBridge401.authenticateGateway({ url: url401, username: 'u', password: 'wrong-pw' });
    assert.equal(nativeBad401.ok, false);
    const fixed401 = await nativeBridge401.authenticateGateway({ url: url401, username: 'u', password: 'correct-pw' });
    assert.equal(fixed401.ok, true, `native corrected-password retry after 401 must succeed: ${fixed401.message}`);
    assert.equal(fixed401.ticket, 'ticket:hermes_session=recovered_401');
    const sessAfter401 = await nativeBridge401.httpProxy({ baseUrl: url401, path: '/api/sessions', method: 'GET' });
    assert.equal(sessAfter401.cookie, 'hermes_session=recovered_401');
  } finally {
    globalThis.fetch = origFetch;
    for (const s of [srvTrunc, srvWs, srv401]) {
      s.closeAllConnections?.();
      await new Promise((resolve) => s.close(resolve));
    }
  }
});

test('R20-P2-3 (Staggered Valid Login Queues Before /api/status): second valid login started after first login headers succeeds while unrelated proxies stay isolated', async () => {
  let releaseFirstBody = () => {};
  let notifyFirstHeadersSent = () => {};
  const firstHeadersSent = new Promise((r) => { notifyFirstHeadersSent = r; });
  const leakedDuringPending = [];

  const server = http.createServer(async (req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      const raw = await readReqBody(req);
      const body = JSON.parse(raw || '{}');
      const user = String(body.username || 'u');
      if (user === 'alice') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=alice; HttpOnly; Path=/',
        });
        res.write('{"ok":');
        releaseFirstBody = () => {
          if (!res.writableEnded) res.end('true}');
        };
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': `hermes_session=${user}; HttpOnly; Path=/`,
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.startsWith('/api/auth/ws-ticket') && req.method === 'POST') {
      if (url.includes('probe=1')) leakedDuringPending.push({ url, cookie });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `ticket:${cookie}` }));
      return;
    }
    if (url === '/api/sessions') {
      leakedDuringPending.push({ url, cookie });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, cookie }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const origFetch = globalThis.fetch;
  const { androidFetch, jar } = createFaithfulAndroidNativeFetch(origFetch, {
    onCookieStored: (urlStr) => {
      if (urlStr.endsWith('/auth/password-login')) notifyFirstHeadersSent();
    },
  });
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

    const firstLoginPromise = bridge.authenticateGateway({ url: baseUrl, username: 'alice', password: 'pw', timeoutMs: 2_000 });
    await firstHeadersSent;

    // Unrelated proxy calls while first login is pending MUST fail closed on native Android
    await assert.rejects(() => bridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' }));
    await assert.rejects(() => bridge.httpProxy({ baseUrl, path: '/api/status', method: 'GET' }));
    await assert.rejects(() => bridge.httpProxy({ baseUrl, path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } }));
    assert.deepEqual(leakedDuringPending, [], 'unrelated proxy calls must not hit server during pending native login');

    // Start staggered second valid login while first login body is still paused!
    const secondLoginPromise = bridge.authenticateGateway({ url: baseUrl, username: 'bob', password: 'pw', timeoutMs: 2_000 });
    await Promise.resolve();
    releaseFirstBody();

    const [firstRes, secondRes] = await Promise.all([firstLoginPromise, secondLoginPromise]);
    assert.equal(firstRes.ok, true, `first login failed: ${firstRes.message}`);
    assert.equal(firstRes.ticket, 'ticket:hermes_session=alice');
    assert.equal(secondRes.ok, true, `staggered second login must queue and succeed, got: ${secondRes.message}`);
    assert.equal(secondRes.ticket, 'ticket:hermes_session=bob');
  } finally {
    releaseFirstBody();
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R20-P2-4 (Late Native Login Write After Purge): unabortable native POST delivering Set-Cookie after WS purge triggers post-drain clear and leaks zero late cookies', async () => {
  let releaseHeldPost = () => {};
  let notifyPostHeld = () => {};
  const postHeld = new Promise((r) => { notifyPostHeld = r; });
  let notifyPostSettled = () => {};
  const postSettled = new Promise((r) => { notifyPostSettled = r; });
  const leakedLateCookies = [];

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (cookie.includes('hermes_session=late')) {
      leakedLateCookies.push({ method: req.method, url, cookie });
    }
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      notifyPostHeld();
      releaseHeldPost = () => {
        if (!res.writableEnded) {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': 'hermes_session=late; HttpOnly; Path=/',
          });
          res.end('{"ok":');
        }
      };
      return;
    }
    if (url.startsWith('/api/auth/ws-ticket') && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `ticket:${cookie}`, cookie }));
      return;
    }
    if (url === '/api/sessions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, cookie }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const wsUrl = `ws://127.0.0.1:${port}`;
  const httpUrl = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch;

  const { androidFetch, jar } = createFaithfulAndroidNativeFetch(origFetch, {
    ignorePostAbortSignal: true,
    onPostSettled: (urlStr) => {
      if (urlStr.endsWith('/auth/password-login')) notifyPostSettled();
    },
  });
  globalThis.fetch = androidFetch;

  let clearCount = 0;
  let notifyPostDrainCleared = () => {};
  const postDrainCleared = new Promise((r) => { notifyPostDrainCleared = r; });

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        async clearCookies(opts) {
          clearCount += 1;
          if (opts?.url) jar.delete(new URL(opts.url).origin.toLowerCase());
          if (clearCount >= 2) notifyPostDrainCleared();
        },
      },
    });

    const loginPromise = bridge.authenticateGateway({ url: wsUrl, username: 'u', password: 'p', timeoutMs: 2_000 });
    await postHeld;

    // Purge while unabortable native POST is held before headers, then deliver late Set-Cookie + truncated JSON
    await bridge.clearGatewayCookie(wsUrl);
    releaseHeldPost();
    const loginRes = await loginPromise;
    assert.equal(loginRes.ok, false, 'purged login must fail');
    await postSettled;
    // Wait for automatic post-drain clear (or brief microtask flush if buggy)
    await Promise.race([postDrainCleared, new Promise((r) => setImmediate(r))]);
    await new Promise((r) => setImmediate(r));

    for (const req of [
      { path: '/api/sessions', method: 'GET' },
      { path: '/api/status', method: 'GET' },
      { path: '/api/auth/ws-ticket', method: 'POST' },
    ]) {
      try {
        const res = await bridge.httpProxy({ baseUrl: httpUrl, ...req });
        assert.equal(res.cookie, '', `${req.method} ${req.path} must NEVER send late cookie: ${res.cookie}`);
      } catch (err) {
        assert.match(String(err), /cookie cleanup is pending or unconfirmed/i);
      }
    }
    assert.deepEqual(leakedLateCookies, [], `late native login restored cookies after purge: ${JSON.stringify(leakedLateCookies)}`);
  } finally {
    releaseHeldPost();
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R20-P2-5 (Single-Flight Native Clear Coordination): timed-out native clear with delayed jar mutation cannot delete a newer valid session', async () => {
  let mode = 'truncated';
  let passwordPosts = 0;

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      passwordPosts += 1;
      if (mode === 'truncated') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=old_truncated; HttpOnly; Path=/',
        });
        res.end('{"ok":');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'hermes_session=new-good; HttpOnly; Path=/',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.startsWith('/api/auth/ws-ticket') && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `ticket:${cookie}`, cookie }));
      return;
    }
    if (url === '/api/sessions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, cookie }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const origFetch = globalThis.fetch;
  const { androidFetch, jar } = createFaithfulAndroidNativeFetch(origFetch);
  globalThis.fetch = androidFetch;

  let clearCallCount = 0;
  let completeDelayedClear1 = () => {};

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        clearCookies(opts) {
          clearCallCount += 1;
          const targetOrigin = opts?.url ? new URL(opts.url).origin.toLowerCase() : '';
          if (clearCallCount === 1) {
            // Delayed jar mutation: does NOT delete from jar until released!
            return new Promise((resolve) => {
              completeDelayedClear1 = () => {
                if (targetOrigin) jar.delete(targetOrigin);
                resolve();
              };
            });
          }
          if (targetOrigin) jar.delete(targetOrigin);
          return Promise.resolve();
        },
      },
    });

    // 1. Login #1 fails with truncated JSON -> starts deferred clear #1 -> times out promptly
    const fail1 = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p', timeoutMs: 100 });
    assert.equal(fail1.ok, false);
    assert.equal(clearCallCount, 1);
    assert.equal(passwordPosts, 1);

    // 2. While clear #1's delayed jar mutation is still pending, retry clear & login MUST NOT overlap or create a new session yet
    mode = 'valid';
    const retryWhileClearPending = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p', timeoutMs: 100 });
    assert.equal(retryWhileClearPending.ok, false, 'must fail closed while prior native clear is still unsettled');
    assert.equal(clearCallCount, 1, 'must NOT spawn a second overlapping clearCookies while clear #1 is in flight');
    assert.equal(passwordPosts, 1, 'must NOT dispatch login #2 while delayed native clear #1 is still pending');

    // 3. Complete delayed clear #1 (jar mutation executes NOW, before login #2)
    completeDelayedClear1();
    await new Promise((r) => setImmediate(r));

    // 4. Now login #2 succeeds and creates hermes_session=new-good which stays intact on all 3 proxies!
    const ok2 = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p', timeoutMs: 500 });
    assert.equal(ok2.ok, true, `login #2 after clear #1 settled must succeed: ${ok2.message}`);
    assert.equal(ok2.ticket, 'ticket:hermes_session=new-good');

    for (const req of [
      { path: '/api/sessions', method: 'GET' },
      { path: '/api/status', method: 'GET' },
      { path: '/api/auth/ws-ticket', method: 'POST' },
    ]) {
      const r = await bridge.httpProxy({ baseUrl, ...req });
      assert.equal(r.cookie, 'hermes_session=new-good', `${req.method} ${req.path} must retain hermes_session=new-good`);
    }
  } finally {
    completeDelayedClear1();
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
