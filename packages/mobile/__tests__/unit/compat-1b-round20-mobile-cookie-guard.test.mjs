/**
 * Subtask 1B Round 20 Mobile Direct Cookie Containment regressions
 * (`R19-P2-1`, `R19-P2-2`, `R19-P2-3`, `R19-P2-4`, `R19-P2-5`) —
 * Self-contained regression suite against compiled `createCapacitorPlatformBridge`
 * and real loopback `http.createServer` covering:
 * 1. R19-P2-1: Persistent taint across reload / bridge recreation and fail-closed retry without native cleaner
 * 2. R19-P2-2: Concurrent in-flight proxy credential isolation and slow-valid vs overlapping login fencing
 * 3. R19-P2-3: Android native clear failure returns false and fails closed (faithful native-bridge POST semantics)
 * 4. R19-P2-4: Stalled native clear plugin bounded within login deadline and late resolution fenced
 * 5. R19-P2-5: WebSocket (`ws://` / `wss://`) gateway URL normalization in `clearGatewayCookie`
 * (packages/mobile/__tests__/unit/compat-1b-round20-mobile-cookie-guard.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createCapacitorPlatformBridge } from '../../dist/capacitor-bridge.mjs';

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

/**
 * Same-origin browser HttpOnly cookie jar: honors `credentials: 'omit'`.
 */
function createBrowserHttpOnlyCookieFetch(origFetch, hooks = {}) {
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
    hooks.onCookieStored?.(origin, buildCookieHeader(origin));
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
    if (!omitCredentials) storeSetCookies(origin, res.headers);
    return res;
  };
  return { wrappedFetch, jar };
}

/**
 * Faithful Android CapacitorHttp fetch replay matching installed `native-bridge.js:515-521`
 * and `CapacitorCookieManager.java:191-230`:
 * - Native non-GET/HEAD/OPTIONS/TRACE (e.g. POST) requests DROP `init.credentials` and ALWAYS attach
 *   cookies from the native `CookieManager` jar independently!
 * - Native `HttpRequestHandler.parseJSON` stringifies malformed JSON on `application/json`.
 */
function createFaithfulAndroidNativeFetch(origFetch) {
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
    return new Response(normalizedData, { status: rawRes.status, headers: respHeaders });
  };
  return { androidFetch, jar };
}

test('R19-P2-1 (Reload Persistence & Retry Isolation): rejected HttpOnly cookie stays isolated across bridge reload and retries without verified clear or replacement', async () => {
  let loginMode = 'truncated';
  let retryPasswordPosts = 0;
  let ticketPostsFromAuth = 0;
  const proxySeen = [];

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (url === '/api/status') {
      proxySeen.push({ path: url, cookie });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      if (loginMode === 'truncated') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=truncated_reload; HttpOnly; Path=/',
        });
        res.end('{"ok":');
        return;
      }
      retryPasswordPosts += 1;
      // 200 OK WITHOUT replacement Set-Cookie (would silently reuse rejected HttpOnly cookie if untainted)
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.startsWith('/api/auth/ws-ticket') && req.method === 'POST') {
      if (url.includes('probe=1')) {
        proxySeen.push({ path: url, cookie });
      } else {
        ticketPostsFromAuth += 1;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk:${cookie}`, cookie }));
      return;
    }
    if (url === '/api/sessions') {
      proxySeen.push({ path: url, cookie });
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
  const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const sharedStorage = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: sharedStorage, configurable: true, writable: true });
  const { wrappedFetch } = createBrowserHttpOnlyCookieFetch(origFetch);
  globalThis.fetch = wrappedFetch;

  try {
    const bridge1 = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });

    // 1. Truncated login rejects and suppresses cookie on all three proxy calls
    const fail1 = await bridge1.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(fail1.ok, false);
    assert.equal(ticketPostsFromAuth, 0);

    const s1 = await bridge1.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    const st1 = await bridge1.httpProxy({ baseUrl, path: '/api/status', method: 'GET' });
    const tk1 = await bridge1.httpProxy({ baseUrl, path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } });
    assert.equal(s1.cookie, '');
    assert.equal(st1.cookie, '');
    assert.equal(tk1.cookie, '');

    // 2. Simulate page reload / bridge recreation (same localStorage + same browser HttpOnly cookie jar)
    const bridge2 = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });
    const s2 = await bridge2.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    const st2 = await bridge2.httpProxy({ baseUrl, path: '/api/status', method: 'GET' });
    const tk2 = await bridge2.httpProxy({ baseUrl, path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } });
    assert.equal(s2.cookie, '', `reloaded bridge GET /api/sessions leaked cookie: ${s2.cookie}`);
    assert.equal(st2.cookie, '', `reloaded bridge GET /api/status leaked cookie: ${st2.cookie}`);
    assert.equal(tk2.cookie, '', `reloaded bridge POST /api/auth/ws-ticket leaked cookie: ${tk2.cookie}`);

    // 3. Retry login without native CapacitorCookies (server returns 200 without replacement cookie): MUST fail closed
    loginMode = 'no-replacement-200';
    const retryRes = await bridge2.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(retryRes.ok, false, 'browser retry on tainted origin without native clear must fail closed');
    assert.equal(retryPasswordPosts, 0, 'tainted browser retry must NOT send password POST with rejected HttpOnly cookie');
    assert.equal(ticketPostsFromAuth, 0, 'tainted browser retry must NOT mint ws-ticket');

    const s3 = await bridge2.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    const st3 = await bridge2.httpProxy({ baseUrl, path: '/api/status', method: 'GET' });
    const tk3 = await bridge2.httpProxy({ baseUrl, path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } });
    assert.equal(s3.cookie, '');
    assert.equal(st3.cookie, '');
    assert.equal(tk3.cookie, '');
  } finally {
    globalThis.fetch = origFetch;
    if (origLocalStorageDesc) {
      Object.defineProperty(globalThis, 'localStorage', origLocalStorageDesc);
    } else {
      delete globalThis.localStorage;
    }
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R19-P2-2 (Concurrent In-Flight Isolation & Stale Login Fence): concurrent proxies never send in-flight cookie and slow older valid login cannot clear a newer rejection', async () => {
  // Part A: in-flight login partial body + concurrent proxies
  let releaseStallBody = () => {};
  let notifyStallCookieStored = () => {};
  const stallCookieStored = new Promise((resolve) => {
    notifyStallCookieStored = resolve;
  });

  const serverA = http.createServer((req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'hermes_session=stall_inflight; HttpOnly; Path=/',
      });
      res.write('{"ok":');
      releaseStallBody = () => {
        if (!res.writableEnded) res.end();
      };
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk:${cookie}`, cookie }));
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
  const baseUrlA = `http://127.0.0.1:${serverA.address().port}`;
  const origFetch = globalThis.fetch;

  try {
    const { wrappedFetch: wrappedFetchA } = createBrowserHttpOnlyCookieFetch(origFetch, {
      onCookieStored: () => notifyStallCookieStored(),
    });
    globalThis.fetch = wrappedFetchA;
    const bridgeA = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });

    const loginPromiseA = bridgeA.authenticateGateway({ url: baseUrlA, username: 'u', password: 'p', timeoutMs: 2_000 });
    await stallCookieStored;

    const [ps, pst, ptk] = await Promise.all([
      bridgeA.httpProxy({ baseUrl: baseUrlA, path: '/api/sessions', method: 'GET' }),
      bridgeA.httpProxy({ baseUrl: baseUrlA, path: '/api/status', method: 'GET' }),
      bridgeA.httpProxy({ baseUrl: baseUrlA, path: '/api/auth/ws-ticket', method: 'POST' }),
    ]);
    assert.equal(ps.cookie, '', `in-flight GET /api/sessions leaked cookie: ${ps.cookie}`);
    assert.equal(pst.cookie, '', `in-flight GET /api/status leaked cookie: ${pst.cookie}`);
    assert.equal(ptk.cookie, '', `in-flight POST /api/auth/ws-ticket leaked cookie: ${ptk.cookie}`);

    releaseStallBody();
    const resA = await loginPromiseA;
    assert.equal(resA.ok, false);
  } finally {
    releaseStallBody();
    globalThis.fetch = origFetch;
    serverA.closeAllConnections?.();
    await new Promise((resolve) => serverA.close(resolve));
  }

  // Part B: slow valid login #1 paused mid-body while newer login #2 overlaps -> #1 cannot clear rejection or mint ticket
  let loginHitCount = 0;
  let ticketHitCount = 0;
  let releaseSlowValid = () => {};
  let notifySlowValidPaused = () => {};
  const slowValidPaused = new Promise((resolve) => {
    notifySlowValidPaused = resolve;
  });

  const serverB = http.createServer((req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      loginHitCount += 1;
      if (loginHitCount === 1) {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=slow_valid_1; HttpOnly; Path=/',
        });
        res.write('{"ok":');
        notifySlowValidPaused();
        releaseSlowValid = () => {
          if (!res.writableEnded) res.end('true}');
        };
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'hermes_session=newer_truncated_2; HttpOnly; Path=/',
      });
      res.end('{"ok":');
      return;
    }
    if (url.startsWith('/api/auth/ws-ticket') && req.method === 'POST') {
      if (!url.includes('probe=1')) {
        ticketHitCount += 1;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk:${cookie}`, cookie }));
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

  await new Promise((resolve) => serverB.listen(0, '127.0.0.1', resolve));
  const baseUrlB = `http://127.0.0.1:${serverB.address().port}`;

  try {
    const { wrappedFetch: wrappedFetchB } = createBrowserHttpOnlyCookieFetch(origFetch);
    globalThis.fetch = wrappedFetchB;
    const bridgeB = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });

    const slowLoginPromise = bridgeB.authenticateGateway({ url: baseUrlB, username: 'u', password: 'p', timeoutMs: 2_000 });
    await slowValidPaused;

    const newerFail = await bridgeB.authenticateGateway({ url: baseUrlB, username: 'u', password: 'p', timeoutMs: 2_000 });
    assert.equal(newerFail.ok, false, 'overlapping/truncated login #2 must fail');

    // Now let older slow valid body finish -> MUST NOT clear block or call ws-ticket
    releaseSlowValid();
    const slowRes = await slowLoginPromise;
    assert.equal(slowRes.ok, false, 'stale older login #1 must fail closed when superseded');
    assert.equal(ticketHitCount, 0, 'superseded older login must NOT mint automatic ws-ticket');

    const sB = await bridgeB.httpProxy({ baseUrl: baseUrlB, path: '/api/sessions', method: 'GET' });
    const stB = await bridgeB.httpProxy({ baseUrl: baseUrlB, path: '/api/status', method: 'GET' });
    const tkB = await bridgeB.httpProxy({ baseUrl: baseUrlB, path: '/api/auth/ws-ticket', method: 'POST', params: { probe: '1' } });
    assert.equal(sB.cookie, '', `post-race GET /api/sessions leaked cookie: ${sB.cookie}`);
    assert.equal(stB.cookie, '', `post-race GET /api/status leaked cookie: ${stB.cookie}`);
    assert.equal(tkB.cookie, '', `post-race POST /api/auth/ws-ticket leaked cookie: ${tkB.cookie}`);
  } finally {
    releaseSlowValid();
    globalThis.fetch = origFetch;
    serverB.closeAllConnections?.();
    await new Promise((resolve) => serverB.close(resolve));
  }
});

test('R19-P2-3 (Android Native Clear Failure): rejecting CapacitorCookies returns false, blocks subsequent requests without calling native fetch, and recovers once clear succeeds', async () => {
  let loginMode = 'truncated';
  let passwordPosts = 0;
  let leakedNativeCookies = [];

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (cookie.includes('hermes_session=android_stuck')) {
      leakedNativeCookies.push({ method: req.method, url, cookie });
    }
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      passwordPosts += 1;
      if (loginMode === 'truncated') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'hermes_session=android_stuck; HttpOnly; Path=/',
        });
        res.end('{"ok":');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'hermes_session=android_fresh; HttpOnly; Path=/',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk:${cookie}` }));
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

  let shouldFailClear = true;

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        async clearCookies(opts) {
          if (shouldFailClear) {
            throw new Error('Android CookieManager unavailable');
          }
          if (opts?.url) {
            jar.delete(new URL(opts.url).origin.toLowerCase());
          }
        },
      },
    });

    // 1. Truncated login + rejecting native clearCookies
    const fail1 = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(fail1.ok, false);
    assert.equal(passwordPosts, 1);

    // 2. Explicit clearGatewayCookie MUST accurately return false when native clear rejects
    const clearResult = await bridge.clearGatewayCookie(baseUrl);
    assert.equal(clearResult, false, 'clearGatewayCookie must return false when native clearCookies fails');

    // 3. All three proxy calls MUST fail closed WITHOUT invoking native fetch (zero leaked native cookies!)
    await assert.rejects(() => bridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' }));
    await assert.rejects(() => bridge.httpProxy({ baseUrl, path: '/api/status', method: 'GET' }));
    await assert.rejects(() => bridge.httpProxy({ baseUrl, path: '/api/auth/ws-ticket', method: 'POST' }));
    assert.deepEqual(leakedNativeCookies, [], `native cookie leaked to server: ${JSON.stringify(leakedNativeCookies)}`);

    // 4. Retry login while native clear still rejects MUST fail closed with 0 new password POSTs
    loginMode = 'valid';
    const retryBlocked = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(retryBlocked.ok, false);
    assert.equal(passwordPosts, 1, 'retry while native clear fails must NOT dispatch password POST');
    assert.deepEqual(leakedNativeCookies, []);

    // 5. Once native clear succeeds, retry clears old cookie and authenticates cleanly
    shouldFailClear = false;
    const recovered = await bridge.authenticateGateway({ url: baseUrl, username: 'u', password: 'p' });
    assert.equal(recovered.ok, true, `Android recovery after native clear succeeds failed: ${recovered.message}`);
    assert.equal(recovered.ticket, 'tk:hermes_session=android_fresh');
    assert.deepEqual(leakedNativeCookies, []);
    const sess = await bridge.httpProxy({ baseUrl, path: '/api/sessions', method: 'GET' });
    assert.equal(sess.cookie, 'hermes_session=android_fresh');
  } finally {
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R19-P2-4 (Bounded Stalled Native Cleanup & Late-Resolution Fence): malformed login settles within 120ms deadline when clearCookies stalls and ignores late cleanup resolution', async () => {
  const leakedCookies = [];
  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (cookie.includes('hermes_session=stalled_clear')) {
      leakedCookies.push({ method: req.method, url, cookie });
    }
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'hermes_session=stalled_clear; HttpOnly; Path=/',
      });
      res.end('{"ok":');
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk:${cookie}` }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const origFetch = globalThis.fetch;
  const { androidFetch } = createFaithfulAndroidNativeFetch(origFetch);
  globalThis.fetch = androidFetch;

  let resolveDeferredClear = () => {};
  let clearInvocations = 0;

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        clearCookies() {
          clearInvocations += 1;
          return new Promise((resolve) => {
            resolveDeferredClear = resolve;
          });
        },
      },
    });

    const startMs = performance.now();
    const authPromise = bridge.authenticateGateway({
      url: baseUrl,
      username: 'u',
      password: 'p',
      timeoutMs: 120,
    });

    // Bounded watchdog using AbortSignal.timeout (never hangs on RED)
    const watchdogSignal = AbortSignal.timeout(400);
    const outcome = await Promise.race([
      authPromise.then((res) => ({ kind: 'settled', res })),
      new Promise((resolve) => {
        watchdogSignal.addEventListener('abort', () => resolve({ kind: 'hung' }), { once: true });
      }),
    ]);
    const elapsedMs = performance.now() - startMs;

    assert.equal(outcome.kind, 'settled', `failed login hung beyond 400ms waiting for stalled clearCookies (${elapsedMs.toFixed(0)}ms)`);
    assert.equal(outcome.res.ok, false);
    assert.equal(clearInvocations, 1);

    // While stalled clear is still pending, origin MUST remain blocked (fail closed, zero native cookie leaks)
    await assert.rejects(() => bridge.httpProxy({ baseUrl, path: '/api/auth/ws-ticket', method: 'POST' }));
    assert.deepEqual(leakedCookies, []);

    // Release the abandoned timed-out clearCookies promise AFTER timeout -> MUST be fenced and NOT unblock origin!
    resolveDeferredClear();
    await Promise.resolve();
    await Promise.resolve();

    await assert.rejects(
      () => bridge.httpProxy({ baseUrl, path: '/api/auth/ws-ticket', method: 'POST' }),
      'late resolution of timed-out clearCookies must NOT unblock tainted origin',
    );
    assert.deepEqual(leakedCookies, []);
  } finally {
    resolveDeferredClear();
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R19-P2-5 (WebSocket URL Normalization): clearGatewayCookie normalizes ws:// and wss:// identically to http:// and https://', async () => {
  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    const cookie = String(req.headers.cookie || '');
    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2', cookie }));
      return;
    }
    if (url === '/auth/password-login' && req.method === 'POST') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'hermes_session=ws_valid_cookie; HttpOnly; Path=/',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url === '/api/auth/ws-ticket' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk:${cookie}`, cookie }));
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
  const { port } = server.address();
  const wsUrl = `ws://127.0.0.1:${port}`;
  const httpUrl = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch;
  const { wrappedFetch } = createBrowserHttpOnlyCookieFetch(origFetch);
  globalThis.fetch = wrappedFetch;

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });

    // 1. Login via ws:// URL succeeds and attaches session cookie on httpProxy
    const authRes = await bridge.authenticateGateway({ url: wsUrl, username: 'u', password: 'p' });
    assert.equal(authRes.ok, true);
    assert.equal(authRes.ticket, 'tk:hermes_session=ws_valid_cookie');

    const beforePurge = await bridge.httpProxy({ baseUrl: httpUrl, path: '/api/sessions', method: 'GET' });
    assert.equal(beforePurge.cookie, 'hermes_session=ws_valid_cookie');

    // 2. Purge using exact ws:// URL MUST return true and suppress cookies on all three proxies
    const purged = await bridge.clearGatewayCookie(wsUrl);
    assert.equal(purged, true, 'clearGatewayCookie must accept ws:// gateway URL and return true');

    const sAfter = await bridge.httpProxy({ baseUrl: httpUrl, path: '/api/sessions', method: 'GET' });
    const stAfter = await bridge.httpProxy({ baseUrl: httpUrl, path: '/api/status', method: 'GET' });
    const tkAfter = await bridge.httpProxy({ baseUrl: httpUrl, path: '/api/auth/ws-ticket', method: 'POST' });
    assert.equal(sAfter.cookie, '', `GET /api/sessions after ws:// purge leaked cookie: ${sAfter.cookie}`);
    assert.equal(stAfter.cookie, '', `GET /api/status after ws:// purge leaked cookie: ${stAfter.cookie}`);
    assert.equal(tkAfter.cookie, '', `POST /api/auth/ws-ticket after ws:// purge leaked cookie: ${tkAfter.cookie}`);

    // 3. wss:// normalizes cleanly too, while unsupported/invalid URLs still return false
    assert.equal(await bridge.clearGatewayCookie('wss://secure-gw.example:8443/api/ws'), true);
    assert.equal(await bridge.clearGatewayCookie('ftp://secure-gw.example/path'), false);
    assert.equal(await bridge.clearGatewayCookie('not-a-valid-url'), false);
  } finally {
    globalThis.fetch = origFetch;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
