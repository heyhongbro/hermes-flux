/**
 * Stage 1B Round 23 — Mobile Direct Auth Purge Epoch & Stalled Status Body Deadline Tests
 * (packages/mobile/__tests__/unit/compat-1b-round23-mobile-purge-status-deadline.test.mjs)
 *
 * Strictly self-contained RED->GREEN regressions for the 2 Codex Round 22 P2 findings:
 * 1. R22-P2-1: Same-turn `authenticateGateway(account2)` + `clearGatewayCookie` (before `ensureRelayConnected` resolves)
 *    AND `setImmediate` ordering must both reject pre-purge logins with 0 password/ticket POSTs, while post-purge login succeeds.
 * 2. R22-P2-2 (pre-login): Stalled HTTP 200 partial-JSON pre-login `GET /api/status` body must honor both deadline and purge
 *    cancellation through body consumption, releasing the origin mutex promptly so a fresh 320ms login succeeds BEFORE the old body ends.
 * 3. R22-P2-2 (post-login): Stalled post-login `GET /api/status` body (including unabortable native fetch ignoring `signal`)
 *    must honor both purge cancellation and remaining deadline so a fresh 320ms login succeeds BEFORE the old body ends.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCapacitorPlatformBridge } from '../../dist/capacitor-bridge.mjs';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

function createOriginCookieJarFetch(baseFetch, options = {}) {
  const jar = new Map();
  const ignoreSignal = options.ignoreSignal === true;
  const onResponse = options.onResponse;
  const wrapped = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : String(input);
    const origin = new URL(url).origin.toLowerCase();
    const headers = new Headers(init?.headers || {});
    const sendCookies = init?.credentials !== 'omit';
    if (sendCookies) {
      const existing = jar.get(origin);
      if (existing) headers.set('cookie', existing);
    }
    const forwardInit = { ...init, headers };
    if (ignoreSignal) {
      delete forwardInit.signal;
    }
    const res = await baseFetch(url, forwardInit);
    const setCookie = res.headers?.get?.('set-cookie');
    if (setCookie) {
      jar.set(origin, setCookie.split(';')[0].trim());
    }
    onResponse?.(url, res);
    return res;
  };
  return {
    fetch: wrapped,
    clearOrigin(urlOrOrigin) {
      const normalized = urlOrOrigin.replace(/^ws:\/\//i, 'http://').replace(/^wss:\/\//i, 'https://');
      jar.delete(new URL(normalized).origin.toLowerCase());
    },
    peek(urlOrOrigin) {
      const normalized = urlOrOrigin.replace(/^ws:\/\//i, 'http://').replace(/^wss:\/\//i, 'https://');
      return jar.get(new URL(normalized).origin.toLowerCase()) || '';
    },
  };
}

async function readReqBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk.toString('utf8');
  return raw;
}

async function startLoopbackServer(handler) {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      for (const socket of sockets) {
        try {
          socket.destroy();
        } catch {
          // ignore socket destroy error
        }
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('R22-P2-1 (Same-Turn & setImmediate Purge Before Queued Login): captures purge epoch before first await so pre-purge account2 posts 0 credentials and post-purge login succeeds', async () => {
  const prevFetch = globalThis.fetch;

  const runOrderingCase = async (mode) => {
    const statusRequests = [];
    const passwordUsers = [];
    const ticketCalls = [];
    const firstStatusEntered = createDeferred();
    const clientReceivedStatusHeaders = createDeferred();
    const releaseFirstStatus = createDeferred();
    let activeFirstStatusRes = null;
    let clientStatusResponses = 0;

    const srv = await startLoopbackServer(async (req, res) => {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      const cookie = req.headers.cookie || '';

      if (req.method === 'GET' && path === '/api/status') {
        const idx = statusRequests.length + 1;
        statusRequests.push({ idx, cookie });
        if (idx === 1) {
          activeFirstStatusRes = res;
          if (mode !== 'same-turn-before-headers') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.write('{"auth_required":');
            res.flushHeaders?.();
          }
          firstStatusEntered.resolve();
          await releaseFirstStatus.promise;
          if (!res.writableEnded) {
            if (!res.headersSent) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
            } else {
              res.end('true,"version":"1.1.2"}');
            }
          }
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
        return;
      }

      if (req.method === 'POST' && path === '/auth/password-login') {
        const body = JSON.parse((await readReqBody(req)) || '{}');
        passwordUsers.push(body.username);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `hermes_session=${body.username}; HttpOnly; Path=/`,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'POST' && path === '/api/auth/ws-ticket') {
        ticketCalls.push(cookie);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticket: `ticket:${cookie}` }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const jarFetch = createOriginCookieJarFetch(prevFetch, {
      onResponse(url) {
        if (url.endsWith('/api/status')) {
          clientStatusResponses += 1;
          if (clientStatusResponses === 1) clientReceivedStatusHeaders.resolve();
        }
      },
    });
    globalThis.fetch = jarFetch.fetch;
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => true,
      cookieGuardStorage: createMemoryStorage(),
      cookies: {
        async clearCookies(opts) {
          if (opts?.url) jarFetch.clearOrigin(opts.url);
        },
      },
    });

    try {
      const account1Promise = bridge.authenticateGateway({
        url: srv.baseUrl,
        username: 'account1',
        password: 'pw1',
        timeoutMs: 2_000,
      });
      await firstStatusEntered.promise;
      if (mode !== 'same-turn-before-headers') {
        await clientReceivedStatusHeaders.promise;
        // Let trackNativeWritePromise's `.finally()` settle after headers resolved
        await new Promise((resolve) => setImmediate(resolve));
      }

      const account2Promise = bridge.authenticateGateway({
        url: srv.baseUrl,
        username: 'account2',
        password: 'pw2',
        timeoutMs: 2_000,
      });

      if (mode === 'set-immediate') {
        await new Promise((resolve) => setImmediate(resolve));
      }

      // Same-turn (no setImmediate) or setImmediate purge while account1 holds mutex
      const purgeOk = await bridge.clearGatewayCookie(srv.baseUrl);
      if (mode !== 'same-turn-before-headers') {
        assert.equal(purgeOk, true, `[${mode}] purge after status headers must return true`);
      }

      // Release account1's server response if still pending
      releaseFirstStatus.resolve();
      if (activeFirstStatusRes && !activeFirstStatusRes.writableEnded) {
        activeFirstStatusRes.end();
      }

      const [res1, res2] = await Promise.all([account1Promise, account2Promise]);
      assert.equal(res1.ok, false, `[${mode}] account1 must fail after purge, got: ${JSON.stringify(res1)}`);
      assert.equal(res2.ok, false, `[${mode}] account2 started before purge must fail closed, got: ${JSON.stringify(res2)}`);
      assert.deepEqual(passwordUsers, [], `[${mode}] zero pre-purge password POSTs may be sent`);
      assert.deepEqual(ticketCalls, [], `[${mode}] zero pre-purge ws-ticket POSTs may be sent`);

      // Fresh post-purge login must capture the new purge epoch and succeed cleanly
      const res3 = await bridge.authenticateGateway({
        url: srv.baseUrl,
        username: 'account3',
        password: 'pw3',
        timeoutMs: 2_000,
      });
      assert.equal(res3.ok, true, `[${mode}] fresh post-purge login must succeed, got: ${JSON.stringify(res3)}`);
      assert.equal(res3.ticket, 'ticket:hermes_session=account3', `[${mode}] fresh post-purge login must mint own ticket`);
      assert.deepEqual(passwordUsers, ['account3'], `[${mode}] only post-purge account3 may post password`);
      assert.deepEqual(ticketCalls, ['hermes_session=account3'], `[${mode}] only post-purge account3 may mint ticket`);
    } finally {
      releaseFirstStatus.resolve();
      await srv.close();
    }
  };

  try {
    await runOrderingCase('same-turn-after-headers');
    await runOrderingCase('same-turn-before-headers');
    await runOrderingCase('set-immediate');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('R22-P2-2 (Pre-Login Stalled /api/status Body): releases origin mutex promptly on both purge and timeout so fresh 320ms login succeeds BEFORE old stalled body ends', async () => {
  const prevFetch = globalThis.fetch;

  const runStalledPreLoginCase = async ({ withPurge, label }) => {
    const clientHeadersReceived = createDeferred();
    const releaseStalledBody = createDeferred();
    let statusCount = 0;
    let clientStatusResponses = 0;
    const passwordUsers = [];
    const stalledSockets = [];

    const srv = await startLoopbackServer(async (req, res) => {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      const cookie = req.headers.cookie || '';

      if (req.method === 'GET' && path === '/api/status') {
        statusCount += 1;
        if (statusCount === 1) {
          stalledSockets.push(res);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.write('{"auth_required":');
          res.flushHeaders?.();
          await releaseStalledBody.promise;
          if (!res.writableEnded) res.end('true,"version":"1.1.2"}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
        return;
      }

      if (req.method === 'POST' && path === '/auth/password-login') {
        const body = JSON.parse((await readReqBody(req)) || '{}');
        passwordUsers.push(body.username);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `hermes_session=${body.username}; HttpOnly; Path=/`,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'POST' && path === '/api/auth/ws-ticket') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticket: `ticket:${cookie}` }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const jarFetch = createOriginCookieJarFetch(prevFetch, {
      onResponse(url) {
        if (url.endsWith('/api/status')) {
          clientStatusResponses += 1;
          if (clientStatusResponses === 1) clientHeadersReceived.resolve();
        }
      },
    });
    globalThis.fetch = jarFetch.fetch;
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => true,
      cookieGuardStorage: createMemoryStorage(),
      cookies: {
        async clearCookies(opts) {
          if (opts?.url) jarFetch.clearOrigin(opts.url);
        },
      },
    });

    try {
      const staleUser = `stale-${label}`;
      const freshUser = `fresh-${label}`;
      const initialPromise = bridge.authenticateGateway({
        url: srv.baseUrl,
        username: staleUser,
        password: 'pw-stale',
        timeoutMs: 150,
      });

      await clientHeadersReceived.promise;
      await new Promise((resolve) => setImmediate(resolve));

      if (withPurge) {
        const purgeOk = await bridge.clearGatewayCookie(srv.baseUrl);
        assert.equal(purgeOk, true, `[${label}] purge must return true`);
      }

      // Start fresh 320ms login BEFORE releasing the old stalled body!
      const freshPromise = bridge.authenticateGateway({
        url: srv.baseUrl,
        username: freshUser,
        password: 'pw-fresh',
        timeoutMs: 320,
      });

      const freshRes = await freshPromise;
      const initialRes = await Promise.race([
        initialPromise,
        new Promise((resolve) => setImmediate(() => resolve({ ok: 'PENDING' }))),
      ]);
      assert.equal(initialRes.ok, false, `[${label}] stalled pre-login attempt must have failed closed BEFORE body release, got: ${JSON.stringify(initialRes)}`);
      assert.equal(freshRes.ok, true, `[${label}] fresh 320ms login must succeed BEFORE old stalled body is released, got: ${JSON.stringify(freshRes)}`);
      assert.equal(freshRes.ticket, `ticket:hermes_session=${freshUser}`, `[${label}] fresh login must mint its own ticket`);
      assert.deepEqual(passwordUsers, [freshUser], `[${label}] only fresh login may post credentials`);
    } finally {
      releaseStalledBody.resolve();
      for (const r of stalledSockets) {
        if (!r.writableEnded) r.end();
      }
      await srv.close();
    }
  };

  try {
    await runStalledPreLoginCase({ withPurge: true, label: 'with-purge' });
    await runStalledPreLoginCase({ withPurge: false, label: 'without-purge' });
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('R22-P2-2 (Post-Login Stalled /api/status Body): releases origin mutex promptly on purge (even when native fetch ignores AbortSignal) and on remaining deadline BEFORE old body ends', async () => {
  const prevFetch = globalThis.fetch;

  const runStalledPostLoginCase = async ({ withPurge, ignoreSignal, initialTimeoutMs, label }) => {
    const clientPostHeadersReceived = createDeferred();
    const releasePostBody = createDeferred();
    let statusCount = 0;
    let clientStatusResponses = 0;
    const stalledResponses = [];

    const srv = await startLoopbackServer(async (req, res) => {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      const cookie = req.headers.cookie || '';

      if (req.method === 'GET' && path === '/api/status') {
        statusCount += 1;
        // statusCount === 1 is initial pre-login status; statusCount === 2 is initial post-login status
        if (statusCount === 2) {
          stalledResponses.push(res);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.write('{"version":');
          res.flushHeaders?.();
          await releasePostBody.promise;
          if (!res.writableEnded) res.end('"1.1.2","auth_required":true}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
        return;
      }

      if (req.method === 'POST' && path === '/auth/password-login') {
        const body = JSON.parse((await readReqBody(req)) || '{}');
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `hermes_session=${body.username}; HttpOnly; Path=/`,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'POST' && path === '/api/auth/ws-ticket') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ticket: `ticket:${cookie}` }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const jarFetch = createOriginCookieJarFetch(prevFetch, {
      ignoreSignal,
      onResponse(url) {
        if (url.endsWith('/api/status')) {
          clientStatusResponses += 1;
          if (clientStatusResponses === 2) clientPostHeadersReceived.resolve();
        }
      },
    });
    globalThis.fetch = jarFetch.fetch;
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => true,
      cookieGuardStorage: createMemoryStorage(),
      cookies: {
        async clearCookies(opts) {
          if (opts?.url) jarFetch.clearOrigin(opts.url);
        },
      },
    });

    try {
      const staleUser = `post-stale-${label}`;
      const freshUser = `post-fresh-${label}`;
      const initialPromise = bridge.authenticateGateway({
        url: srv.baseUrl,
        username: staleUser,
        password: 'pw-stale',
        timeoutMs: initialTimeoutMs,
      });

      await clientPostHeadersReceived.promise;
      await new Promise((resolve) => setImmediate(resolve));

      if (withPurge) {
        const purgeOk = await bridge.clearGatewayCookie(srv.baseUrl);
        assert.equal(purgeOk, true, `[${label}] purge must return true`);
      }

      const freshPromise = bridge.authenticateGateway({
        url: srv.baseUrl,
        username: freshUser,
        password: 'pw-fresh',
        timeoutMs: 320,
      });

      const freshRes = await freshPromise;
      const initialRes = await Promise.race([
        initialPromise,
        new Promise((resolve) => setImmediate(() => resolve({ ok: 'PENDING' }))),
      ]);
      if (withPurge) {
        assert.equal(initialRes.ok, false, `[${label}] purged post-login status must fail closed BEFORE body release, got: ${JSON.stringify(initialRes)}`);
      } else {
        assert.equal(initialRes.ok, true, `[${label}] timed-out post-login status falls back to pre-login status and preserves ticket, got: ${JSON.stringify(initialRes)}`);
        assert.equal(initialRes.ticket, `ticket:hermes_session=${staleUser}`);
      }
      assert.equal(freshRes.ok, true, `[${label}] fresh 320ms login must succeed BEFORE old stalled post-login body is released, got: ${JSON.stringify(freshRes)}`);
      assert.equal(freshRes.ticket, `ticket:hermes_session=${freshUser}`, `[${label}] fresh login must mint own ticket`);
    } finally {
      releasePostBody.resolve();
      for (const r of stalledResponses) {
        if (!r.writableEnded) r.end();
      }
      await srv.close();
    }
  };

  try {
    // 1. Unabortable native fetch ignoring AbortSignal + 4000ms budget + purge -> must abort immediately without waiting 4000ms
    await runStalledPostLoginCase({
      withPurge: true,
      ignoreSignal: true,
      initialTimeoutMs: 4_000,
      label: 'purge-ignore-signal',
    });
    // 2. Normal fetch + 150ms budget without purge -> settles within remaining deadline and releases mutex before old body ends
    await runStalledPostLoginCase({
      withPurge: false,
      ignoreSignal: false,
      initialTimeoutMs: 150,
      label: 'deadline-no-purge',
    });
  } finally {
    globalThis.fetch = prevFetch;
  }
});
