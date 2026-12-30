/**
 * Subtask 1B Round 22 Mobile Direct Auth Hardening regressions
 * (`R21-Gap-1`, `R21-Gap-2`, `R21-Gap-3`, `R21-Gap-4`) —
 * Self-contained regression suite against compiled `capacitor-bridge.mjs` and shipped `capacitor-bridge.js`
 * over real loopback `http.createServer` covering:
 * 1. R21-Gap-1: Browser HTTP 401 with hidden HttpOnly Set-Cookie stays fail-closed across retry & reload (while native cleaner still clears & retries)
 * 2. R21-Gap-2: Late unabortable native `ws-ticket` & post-login `/api/status` Set-Cookie writes drain & clear after purge or Alice timeout before Bob logs in
 * 3. R21-Gap-3: Two callers waking from one failing native clear never spawn overlapping clearCookies deletions
 * 4. R21-Gap-4: Purge during pre-login `GET /api/status` or while queued aborts both active and queued logins with 0 password POSTs, while a fresh post-purge login succeeds
 * (packages/mobile/__tests__/unit/compat-1b-round22-mobile-auth-hardening.test.mjs)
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

/**
 * Spec-accurate browser Fetch cookie wrapper: stores HttpOnly `Set-Cookie` internally in the jar
 * AND strips `set-cookie` from JS-visible response headers (Fetch forbidden response-header name).
 */
function createChromiumSpecCookieFetch(origFetch) {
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
    const rawRes = await origFetch(urlStr, { ...init, headers });
    if (!omitCredentials) {
      storeSetCookies(origin, rawRes.headers);
    }
    // Browser Fetch spec hides Set-Cookie from JavaScript completely
    const visibleHeaders = new Headers(rawRes.headers);
    visibleHeaders.delete('set-cookie');
    const bodyText = rawRes.status === 204 ? null : await rawRes.text();
    const res = new Response(bodyText, { status: rawRes.status, headers: visibleHeaders });
    res.headers.getSetCookie = () => [];
    return res;
  };
  return { wrappedFetch, jar };
}

/**
 * Faithful Android CapacitorHttp replay:
 * - Native POSTs drop `credentials` and optionally ignore `AbortSignal` (`ignoreAbortSignal` / `ignoreAllAbortSignals`).
 * - Native CookieManager persists `Set-Cookie` from all responses regardless of HTTP status.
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
    if (hooks.ignoreAllAbortSignals || (isNativeBridgePost && hooks.ignorePostAbortSignal)) {
      delete forwardInit.signal;
    }
    const rawRes = await origFetch(urlStr, forwardInit);
    if (!omitCredentials) {
      storeSetCookies(origin, rawRes.headers);
    }
    if (!isNativeBridgePost) {
      hooks.onSettled?.(urlStr, method, rawRes);
      return rawRes;
    }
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
    hooks.onSettled?.(urlStr, method, out);
    return out;
  };
  return { androidFetch, jar };
}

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
  return win.hermesMobile;
}

function readReqBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

test('R21-Gap-1 (Browser 401 with Hidden HttpOnly Set-Cookie): shipped web bridge stays fail-closed across retry and reload while native cleaner clears and retries', async () => {
  let mode = 'poison-401';
  let webPasswordPosts = 0;
  let webAuthTicketPosts = 0;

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
      webPasswordPosts += 1;
      if (mode === 'poison-401') {
        res.writeHead(401, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=poison_401; HttpOnly; Path=/',
        });
        res.end(JSON.stringify({ detail: 'bad credentials' }));
        return;
      }
      if (mode === 'no-replacement-200') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': `hermes_session=${body.username || 'good'}; HttpOnly; Path=/`,
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.startsWith('/api/auth/ws-ticket') && req.method === 'POST') {
      if (!url.includes('probe=1')) webAuthTicketPosts += 1;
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

  try {
    // 1. Shipped web bridge (Fetch hides Set-Cookie from JS!)
    const sharedStorage = createMemoryStorage();
    const { wrappedFetch } = createChromiumSpecCookieFetch(origFetch);
    const webBridge1 = loadShippedWebBridgeInVm({ fetchImpl: wrappedFetch, localStorage: sharedStorage });

    mode = 'poison-401';
    const fail401 = await webBridge1.authenticateGateway({ url: baseUrl, username: 'u', password: 'wrong' });
    assert.equal(fail401.ok, false);
    assert.equal(webPasswordPosts, 1);
    assert.equal(webAuthTicketPosts, 0);

    // Reload shipped web bridge -> proxies omit cookie AND retry without native cleaner MUST fail closed!
    const webBridge2 = loadShippedWebBridgeInVm({ fetchImpl: wrappedFetch, localStorage: sharedStorage });
    mode = 'no-replacement-200';
    const retryRes = await webBridge2.authenticateGateway({ url: baseUrl, username: 'u', password: 'good' });
    assert.equal(retryRes.ok, false, 'browser retry after 401 without native cleaner must fail closed (Set-Cookie is hidden in Fetch)');
    assert.equal(webPasswordPosts, 1, 'browser retry after 401 must NOT dispatch password POST carrying hidden HttpOnly cookie');
    assert.equal(webAuthTicketPosts, 0, 'browser retry after 401 must NOT mint ws-ticket');

    for (const req of [
      { path: '/api/sessions', method: 'GET' },
      { path: '/api/status', method: 'GET' },
      { path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } },
    ]) {
      const r = await webBridge2.httpProxy({ baseUrl, ...req });
      assert.equal(r.cookie, '', `browser ${req.method} ${req.path} leaked poison_401 cookie: ${r.cookie}`);
    }

    // 2. Native Capacitor bridge with CapacitorCookies cleaner clears poison_401 and succeeds on retry
    const { androidFetch, jar } = createFaithfulAndroidNativeFetch(origFetch);
    globalThis.fetch = androidFetch;
    const nativeBridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        async clearCookies(opts) {
          if (opts?.url) jar.delete(new URL(opts.url).origin.toLowerCase());
        },
      },
    });
    mode = 'poison-401';
    const native401 = await nativeBridge.authenticateGateway({ url: baseUrl, username: 'alice', password: 'wrong' });
    assert.equal(native401.ok, false);
    mode = 'valid';
    const nativeRetry = await nativeBridge.authenticateGateway({ url: baseUrl, username: 'alice', password: 'good' });
    assert.equal(nativeRetry.ok, true, `native retry after cleared 401 failed: ${nativeRetry.message}`);
    assert.equal(nativeRetry.ticket, 'ticket:hermes_session=alice');
  } finally {
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R21-Gap-2 (Late Unabortable Native ws-ticket & Post-Login /api/status Writes): drains and clears late Set-Cookie after purge or Alice timeout before Bob logs in', async () => {
  const origFetch = globalThis.fetch;

  // Subtest A: Purge while native POST /api/auth/ws-ticket is held -> late Set-Cookie: hermes_session=late-ticket never leaks
  {
    let releaseTicket = () => {};
    let notifyTicketHeld = () => {};
    const ticketHeld = new Promise((r) => { notifyTicketHeld = r; });
    let notifyTicketSettled = () => {};
    const ticketSettled = new Promise((r) => { notifyTicketSettled = r; });
    const leaked = [];

    const serverA = http.createServer((req, res) => {
      const url = req.url || '/';
      const cookie = String(req.headers.cookie || '');
      if (cookie.includes('hermes_session=late-ticket')) {
        leaked.push({ method: req.method, url, cookie });
      }
      if (url === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
        return;
      }
      if (url === '/auth/password-login' && req.method === 'POST') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=initial_login; HttpOnly; Path=/',
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
        notifyTicketHeld();
        releaseTicket = () => {
          if (!res.writableEnded) {
            res.writeHead(200, {
              'Content-Type': 'application/json',
              'Set-Cookie': 'hermes_session=late-ticket; HttpOnly; Path=/',
            });
            res.end(JSON.stringify({ ticket: 'tk-late' }));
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

    await new Promise((resolve) => serverA.listen(0, '127.0.0.1', resolve));
    const portA = serverA.address().port;
    const wsUrlA = `ws://127.0.0.1:${portA}`;
    const httpUrlA = `http://127.0.0.1:${portA}`;

    let clearCount = 0;
    let notifyPostDrainClear = () => {};
    const postDrainClear = new Promise((r) => { notifyPostDrainClear = r; });

    try {
      const { androidFetch, jar } = createFaithfulAndroidNativeFetch(origFetch, {
        ignorePostAbortSignal: true,
        onSettled: (urlStr, method) => {
          if (method === 'POST' && urlStr.endsWith('/api/auth/ws-ticket')) notifyTicketSettled();
        },
      });
      globalThis.fetch = androidFetch;

      const bridgeA = createCapacitorPlatformBridge({
        platform: 'android',
        isPluginAvailable: () => false,
        cookies: {
          async clearCookies(opts) {
            clearCount += 1;
            if (opts?.url) jar.delete(new URL(opts.url).origin.toLowerCase());
            if (clearCount >= 2) notifyPostDrainClear();
          },
        },
      });

      const loginP = bridgeA.authenticateGateway({ url: wsUrlA, username: 'u', password: 'p', timeoutMs: 2_000 });
      await ticketHeld;

      await bridgeA.clearGatewayCookie(wsUrlA);
      releaseTicket();
      const loginRes = await loginP;
      assert.equal(loginRes.ok, false);

      await ticketSettled;
      await Promise.race([postDrainClear, new Promise((r) => setImmediate(r))]);
      await new Promise((r) => setImmediate(r));

      for (const req of [
        { path: '/api/sessions', method: 'GET' },
        { path: '/api/status', method: 'GET' },
        { path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } },
      ]) {
        try {
          const r = await bridgeA.httpProxy({ baseUrl: httpUrlA, ...req });
          assert.equal(r.cookie, '', `Subtest A ${req.method} ${req.path} leaked late-ticket cookie: ${r.cookie}`);
        } catch (err) {
          assert.match(String(err), /cookie cleanup is pending or unconfirmed/i);
        }
      }
      assert.deepEqual(leaked, [], `late native ws-ticket Set-Cookie leaked: ${JSON.stringify(leaked)}`);
    } finally {
      releaseTicket();
      globalThis.fetch = origFetch;
      serverA.closeAllConnections?.();
      await new Promise((resolve) => serverA.close(resolve));
    }
  }

  // Subtest B: Alice times out on held post-login GET /api/status (ignoring AbortSignal) -> Bob logs in -> Bob gets bob's ticket (never alice-rotated)
  {
    let statusHits = 0;
    let releaseAlicePostStatus = () => {};
    let notifyAlicePostStatusHeld = () => {};
    const alicePostStatusHeld = new Promise((r) => { notifyAlicePostStatusHeld = r; });

    const serverB = http.createServer(async (req, res) => {
      const url = req.url || '/';
      const cookie = String(req.headers.cookie || '');
      if (url === '/api/status') {
        statusHits += 1;
        // Hit 1: Alice pre-login; Hit 2: Alice post-login refresh (HOLD past Alice's timeout, then deliver alice-rotated!)
        if (statusHits === 2) {
          notifyAlicePostStatusHeld();
          releaseAlicePostStatus = () => {
            if (!res.writableEnded) {
              res.writeHead(200, {
                'Content-Type': 'application/json',
                'Set-Cookie': 'hermes_session=alice-rotated; HttpOnly; Path=/',
              });
              res.end(JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'gw-alice' }));
            }
          };
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'gw-1' }));
        return;
      }
      if (url === '/auth/password-login' && req.method === 'POST') {
        const raw = await readReqBody(req);
        const body = JSON.parse(raw || '{}');
        const user = String(body.username || 'u');
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `hermes_session=${user}; HttpOnly; Path=/`,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticket: `ticket:${cookie}` }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => serverB.listen(0, '127.0.0.1', resolve));
    const baseUrlB = `http://127.0.0.1:${serverB.address().port}`;

    try {
      const { androidFetch, jar } = createFaithfulAndroidNativeFetch(origFetch, {
        ignoreAllAbortSignals: true,
      });
      globalThis.fetch = androidFetch;

      const bridgeB = createCapacitorPlatformBridge({
        platform: 'android',
        isPluginAvailable: () => false,
        cookies: {
          async clearCookies(opts) {
            if (opts?.url) jar.delete(new URL(opts.url).origin.toLowerCase());
          },
        },
      });

      const aliceP = bridgeB.authenticateGateway({ url: baseUrlB, username: 'alice', password: 'pw', timeoutMs: 80 });
      await alicePostStatusHeld;
      await aliceP; // Alice's refresh timed out at 80ms while native GET /api/status is still unresolved!

      // Start Bob while Alice's late post-login /api/status is still in flight; release Alice's late write after Bob starts waiting!
      const bobP = bridgeB.authenticateGateway({ url: baseUrlB, username: 'bob', password: 'pw', timeoutMs: 1_000 });
      await new Promise((r) => setImmediate(r));
      releaseAlicePostStatus();

      const bobRes = await bobP;
      assert.equal(bobRes.ok, true, `Bob login must succeed after draining Alice's late status write: ${bobRes.message}`);
      assert.equal(bobRes.ticket, 'ticket:hermes_session=bob', `Bob must receive bob's ticket, not Alice's rotated cookie: ${bobRes.ticket}`);
    } finally {
      releaseAlicePostStatus();
      globalThis.fetch = origFetch;
      serverB.closeAllConnections?.();
      await new Promise((resolve) => serverB.close(resolve));
    }
  }
});

test('R21-Gap-3 (Single-Flight Clear While Loop): two callers waking from a failing native clear never spawn overlapping clearCookies calls', async () => {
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
          'Set-Cookie': 'hermes_session=old_trunc; HttpOnly; Path=/',
        });
        res.end('{"ok":');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'hermes_session=new; HttpOnly; Path=/',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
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
  let activeClears = 0;
  let maxConcurrentClears = 0;
  let rejectClear1 = () => {};
  let resolveClear2 = () => {};

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      authTimeoutMs: 120,
      cookies: {
        clearCookies(opts) {
          clearCallCount += 1;
          activeClears += 1;
          maxConcurrentClears = Math.max(maxConcurrentClears, activeClears);
          const origin = opts?.url ? new URL(opts.url).origin.toLowerCase() : '';
          const callNum = clearCallCount;
          if (callNum === 1) {
            return new Promise((_resolve, reject) => {
              rejectClear1 = () => {
                activeClears -= 1;
                reject(new Error('clear #1 transient failure'));
              };
            });
          }
          if (callNum === 2) {
            return new Promise((resolve) => {
              resolveClear2 = () => {
                if (origin) jar.delete(origin);
                activeClears -= 1;
                resolve();
              };
            });
          }
          activeClears -= 1;
          if (origin) jar.delete(origin);
          return Promise.resolve();
        },
      },
    });

    // 1. Login #1 fails -> spawns deferred clear #1 -> times out at 80ms while clear #1 is still unsettled
    const fail1 = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p', timeoutMs: 80 });
    assert.equal(fail1.ok, false);
    assert.equal(clearCallCount, 1);
    assert.equal(passwordPosts, 1);

    // 2. Both Caller A (clearGatewayCookie) and Caller B (authenticateGateway) wait on clear #1
    mode = 'valid';
    const callerA = bridge.clearGatewayCookie(baseUrl);
    const callerB = bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p', timeoutMs: 120 });
    await new Promise((r) => setImmediate(r));

    // Reject clear #1 so BOTH Caller A and Caller B wake up together -> MUST spawn ONLY clear #2 (never clear #3!)
    rejectClear1();

    const [resA, resB] = await Promise.all([callerA, callerB]);
    assert.equal(resA, false, 'Caller A must return false while clear #2 is still unsettled');
    assert.equal(resB.ok, false, 'Caller B must fail closed while clear #2 is still unsettled');
    assert.equal(maxConcurrentClears, 1, `overlapping native clearCookies detected: maxConcurrentClears=${maxConcurrentClears}`);
    assert.equal(clearCallCount, 2, `two waking callers spawned extra clearCookies: clearCallCount=${clearCallCount}`);
    assert.equal(passwordPosts, 1, 'Caller B must NOT dispatch password POST while clear #2 is unsettled');

    // 3. Complete clear #2 -> fresh login creates hermes_session=new intact on all 3 proxies
    resolveClear2();
    await new Promise((r) => setImmediate(r));

    const okNew = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p', timeoutMs: 500 });
    assert.equal(okNew.ok, true, `fresh login after clear #2 failed: ${okNew.message}`);
    assert.equal(okNew.ticket, 'ticket:hermes_session=new');
    const sess = await bridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    assert.equal(sess.cookie, 'hermes_session=new');
  } finally {
    rejectClear1();
    resolveClear2();
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R21-Gap-4 (Purge During Pre-Login /api/status & Queued Login): clearGatewayCookie aborts active and queued logins with 0 password POSTs while fresh post-purge login succeeds', async () => {
  let holdFirstStatus = true;
  let releaseFirstStatus = () => {};
  let notifyFirstStatusHeld = () => {};
  const firstStatusHeld = new Promise((r) => { notifyFirstStatusHeld = r; });
  let passwordPosts = 0;
  let ticketPosts = 0;

  const server = http.createServer(async (req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (url === '/api/status') {
      if (holdFirstStatus) {
        holdFirstStatus = false;
        notifyFirstStatusHeld();
        releaseFirstStatus = () => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
          }
        };
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      const raw = await readReqBody(req);
      const body = JSON.parse(raw || '{}');
      passwordPosts += 1;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': `hermes_session=${body.username || 'u'}; HttpOnly; Path=/`,
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
      ticketPosts += 1;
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
  const { androidFetch, jar } = createFaithfulAndroidNativeFetch(origFetch);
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

    // 1. Start Login #1 (held at pre-login GET /api/status) and queue Login #2 behind it
    const login1P = bridge.authenticateGateway({ url: baseUrl, username: 'alice', password: 'pw', timeoutMs: 2_000 });
    await firstStatusHeld;
    const login2P = bridge.authenticateGateway({ url: baseUrl, username: 'bob', password: 'pw', timeoutMs: 2_000 });
    await new Promise((r) => setImmediate(r));

    // 2. Purge while Login #1 is at /api/status and Login #2 is queued!
    await bridge.clearGatewayCookie(baseUrl);
    releaseFirstStatus();

    const [res1, res2] = await Promise.all([login1P, login2P]);
    assert.equal(res1.ok, false, `active login at pre-login /api/status must fail after purge, got: ${JSON.stringify(res1)}`);
    assert.equal(res2.ok, false, `queued login started before purge must fail after purge, got: ${JSON.stringify(res2)}`);
    assert.equal(passwordPosts, 0, `purge must prevent both active and queued logins from posting credentials, got passwordPosts=${passwordPosts}`);
    assert.equal(ticketPosts, 0, `purge must prevent minting any ws-ticket, got ticketPosts=${ticketPosts}`);

    // 3. A fresh login started AFTER purge MUST succeed cleanly!
    const res3 = await bridge.authenticateGateway({ url: baseUrl, username: 'carol', password: 'pw', timeoutMs: 2_000 });
    assert.equal(res3.ok, true, `fresh login started after purge must succeed: ${res3.message}`);
    assert.equal(res3.ticket, 'ticket:hermes_session=carol');
  } finally {
    releaseFirstStatus();
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
