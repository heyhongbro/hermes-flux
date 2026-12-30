/**
 * Stage 1B Round 24 — Mobile `/api/status` Payload Size Boundary & Fail-Closed Truncation Tests
 * (packages/mobile/__tests__/unit/compat-1b-round24-status-size-boundary.test.mjs)
 *
 * Strictly self-contained RED->GREEN regressions for Codex Round 23 finding `R23-P2-1`:
 * 1. Valid `/api/status` payloads > 16 KiB (`16,385` bytes and realistic unpadded ~18.2 KiB with 480 `config_unset` keys)
 *    must parse completely across `probeOnly` (with/without `failFastOnMissingCredentials`), missing credentials, and
 *    credentialed login (preserving `authRequired: true`, `version`, `installId`, and minting a ticket).
 * 2. Exact `1 MiB` (`1,048,576` bytes) `/api/status` payload succeeds across all three entry modes.
 * 3. Oversized (`1 MiB + 1` = `1,048,577` bytes) and mid-stream read-error `/api/status` responses fail closed explicitly
 *    (`ok: false`, never `ok: true, authRequired: false`) across all three entry modes with clean stream cancellation.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCapacitorPlatformBridge } from '../../dist/capacitor-bridge.mjs';

const ONE_MIB = 1_048_576;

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

function createOriginCookieJarFetch(baseFetch) {
  const jar = new Map();
  const wrapped = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : String(input);
    const origin = new URL(url).origin.toLowerCase();
    const headers = new Headers(init?.headers || {});
    if (init?.credentials !== 'omit') {
      const existing = jar.get(origin);
      if (existing) headers.set('cookie', existing);
    }
    const res = await baseFetch(url, { ...init, headers });
    const setCookie = res.headers?.get?.('set-cookie');
    if (setCookie) {
      jar.set(origin, setCookie.split(';')[0].trim());
    }
    return res;
  };
  return {
    fetch: wrapped,
    clearOrigin(urlOrOrigin) {
      const normalized = urlOrOrigin.replace(/^ws:\/\//i, 'http://').replace(/^wss:\/\//i, 'https://');
      jar.delete(new URL(normalized).origin.toLowerCase());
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
          // ignore close error
        }
      }
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function buildExactSizedJson(baseObj, targetBytes) {
  const base = JSON.stringify(baseObj);
  const baseLen = Buffer.byteLength(base, 'utf8');
  assert.ok(targetBytes >= baseLen, `targetBytes ${targetBytes} must be >= baseLen ${baseLen}`);
  const padded = base + ' '.repeat(targetBytes - baseLen);
  assert.equal(Buffer.byteLength(padded, 'utf8'), targetBytes);
  return padded;
}

function buildRealisticLargeStatusJson(installId) {
  const configUnset = [];
  for (let i = 0; i < 480; i += 1) {
    configUnset.push(`HERMES_GATEWAY_OPTIONAL_SETTING_KEY_${String(i).padStart(4, '0')}`);
  }
  const body = JSON.stringify({
    auth_required: true,
    version: '1.1.2',
    install_id: installId,
    auth_providers: ['basic'],
    config_unset: configUnset,
  });
  assert.ok(Buffer.byteLength(body, 'utf8') > 18_000, 'realistic payload must exceed 18 KiB');
  return body;
}

async function runValidStatusBoundaryCase({ prevFetch, statusBody, expectedInstallId, user, label }) {
  const passwordUsers = [];
  const ticketCalls = [];
  let statusCalls = 0;

  const srv = await startLoopbackServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const cookie = req.headers.cookie || '';

    if (req.method === 'GET' && path === '/api/status') {
      statusCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(statusBody);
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

  const jarFetch = createOriginCookieJarFetch(prevFetch);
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
    // 1a. probeOnly + failFastOnMissingCredentials -> must report authRequired: true & ok: false
    const probeFailFast = await bridge.authenticateGateway({
      url: srv.baseUrl,
      probeOnly: true,
      failFastOnMissingCredentials: true,
      timeoutMs: 3_000,
    });
    assert.equal(probeFailFast.ok, false, `[${label}] fail-fast probe must fail when auth_required=true, got: ${JSON.stringify(probeFailFast)}`);
    assert.equal(probeFailFast.authError, true, `[${label}] fail-fast probe must set authError=true`);
    assert.equal(probeFailFast.authRequired, true, `[${label}] fail-fast probe must preserve authRequired=true`);
    assert.equal(probeFailFast.version, '1.1.2', `[${label}] fail-fast probe must preserve version`);
    assert.equal(probeFailFast.installId, expectedInstallId, `[${label}] fail-fast probe must preserve installId`);

    // 1b. probeOnly (without failFast) -> ok: true with authRequired: true, version & installId preserved
    const probePlain = await bridge.authenticateGateway({
      url: srv.baseUrl,
      probeOnly: true,
      timeoutMs: 3_000,
    });
    assert.equal(probePlain.ok, true, `[${label}] plain probe must succeed, got: ${JSON.stringify(probePlain)}`);
    assert.equal(probePlain.authRequired, true, `[${label}] plain probe must report authRequired=true`);
    assert.equal(probePlain.version, '1.1.2', `[${label}] plain probe must preserve version`);
    assert.equal(probePlain.installId, expectedInstallId, `[${label}] plain probe must preserve installId`);

    // 2. Missing credentials -> must fail with authError=true and zero password/ticket POSTs
    const missingCreds = await bridge.authenticateGateway({
      url: srv.baseUrl,
      timeoutMs: 3_000,
    });
    assert.equal(missingCreds.ok, false, `[${label}] missing-credentials call must fail when auth_required=true, got: ${JSON.stringify(missingCreds)}`);
    assert.equal(missingCreds.authError, true, `[${label}] missing-credentials call must set authError=true`);
    assert.equal(missingCreds.authRequired, true, `[${label}] missing-credentials call must preserve authRequired=true`);
    assert.equal(missingCreds.version, '1.1.2', `[${label}] missing-credentials call must preserve version`);
    assert.equal(missingCreds.installId, expectedInstallId, `[${label}] missing-credentials call must preserve installId`);
    assert.deepEqual(passwordUsers, [], `[${label}] missing-credentials call must not POST login`);
    assert.deepEqual(ticketCalls, [], `[${label}] missing-credentials call must not POST ws-ticket`);

    // 3. Credentialed login -> must perform password login, mint ticket, and refresh >16 KiB post-login status
    const loginRes = await bridge.authenticateGateway({
      url: srv.baseUrl,
      username: user,
      password: 'secret-password',
      timeoutMs: 3_000,
    });
    assert.equal(loginRes.ok, true, `[${label}] credentialed login must succeed, got: ${JSON.stringify(loginRes)}`);
    assert.equal(loginRes.ticket, `ticket:hermes_session=${user}`, `[${label}] credentialed login must mint ticket`);
    assert.equal(loginRes.version, '1.1.2', `[${label}] credentialed login must preserve version`);
    assert.equal(loginRes.installId, expectedInstallId, `[${label}] credentialed login must preserve installId`);
    assert.deepEqual(passwordUsers, [user], `[${label}] credentialed login must post password once`);
    assert.deepEqual(ticketCalls, [`hermes_session=${user}`], `[${label}] credentialed login must mint ticket once`);
    assert.ok(statusCalls >= 5, `[${label}] expected pre-login + post-login status calls, got ${statusCalls}`);
  } finally {
    await srv.close();
  }
}

test('R23-P2-1 (Valid Status > 16 KiB): 16,385-byte and realistic unpadded ~18.2 KiB payloads parse cleanly across probe, missing-creds, and credentialed login', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const body16385 = buildExactSizedJson(
      {
        auth_required: true,
        version: '1.1.2',
        install_id: 'inst-16385',
        auth_providers: ['basic'],
      },
      16_385,
    );
    await runValidStatusBoundaryCase({
      prevFetch,
      statusBody: body16385,
      expectedInstallId: 'inst-16385',
      user: 'alice-16385',
      label: '16385B',
    });

    const realisticBody = buildRealisticLargeStatusJson('inst-480-keys');
    await runValidStatusBoundaryCase({
      prevFetch,
      statusBody: realisticBody,
      expectedInstallId: 'inst-480-keys',
      user: 'alice-18k',
      label: 'realistic-480-keys',
    });
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('R23-P2-1 (Exact 1 MiB Status Boundary): 1,048,576-byte valid JSON status parses cleanly across probe, missing-creds, and credentialed login', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const body1MiB = buildExactSizedJson(
      {
        auth_required: true,
        version: '1.1.2',
        install_id: 'inst-1mib',
        auth_providers: ['basic'],
      },
      ONE_MIB,
    );
    await runValidStatusBoundaryCase({
      prevFetch,
      statusBody: body1MiB,
      expectedInstallId: 'inst-1mib',
      user: 'bob-1mib',
      label: 'exact-1MiB',
    });
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('R23-P2-1 (Oversized 1 MiB + 1 Status & Read-Error): fails closed explicitly across all 3 entry modes with clean body cancellation and 0 login/ticket POSTs', async () => {
  const prevFetch = globalThis.fetch;
  const oversizedBody = buildExactSizedJson(
    {
      auth_required: true,
      version: '1.1.2',
      install_id: 'inst-over',
      auth_providers: ['basic'],
    },
    ONE_MIB + 1,
  );

  // Part A: Real loopback server serving exact 1,048,577-byte status body
  const passwordUsers = [];
  const ticketCalls = [];
  const srv = await startLoopbackServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && path === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(oversizedBody);
      return;
    }
    if (req.method === 'POST' && path === '/auth/password-login') {
      passwordUsers.push(await readReqBody(req));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && path === '/api/auth/ws-ticket') {
      ticketCalls.push(path);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: 'unexpected' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const jarFetch = createOriginCookieJarFetch(prevFetch);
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

    const modes = [
      { name: 'probeOnly-failFast', opts: { url: srv.baseUrl, probeOnly: true, failFastOnMissingCredentials: true, timeoutMs: 3_000 } },
      { name: 'probeOnly-plain', opts: { url: srv.baseUrl, probeOnly: true, timeoutMs: 3_000 } },
      { name: 'missing-credentials', opts: { url: srv.baseUrl, timeoutMs: 3_000 } },
      { name: 'credentialed-login', opts: { url: srv.baseUrl, username: 'alice', password: 'pw', timeoutMs: 3_000 } },
    ];

    for (const { name, opts } of modes) {
      const res = await bridge.authenticateGateway(opts);
      assert.equal(res.ok, false, `[${name}] 1 MiB + 1 status must fail closed explicitly, got: ${JSON.stringify(res)}`);
      assert.notEqual(res.authRequired, false, `[${name}] oversized status must never fabricate authRequired=false`);
      assert.match(res.message, /size limit/i, `[${name}] error message must surface size limit, got: ${res.message}`);
    }
    assert.deepEqual(passwordUsers, [], 'oversized status must never trigger password POST');
    assert.deepEqual(ticketCalls, [], 'oversized status must never trigger ws-ticket POST');

    // Part B: Streaming oversized body verifies explicit reader.cancel() + mid-stream read-error fails closed across all 3 modes
    let cancelCalls = 0;
    const makeOversizedStreamResponse = () => {
      let emitted = 0;
      const chunkBytes = 256 * 1024;
      const stream = new ReadableStream({
        pull(controller) {
          if (emitted === 0) {
            emitted += chunkBytes;
            controller.enqueue(new TextEncoder().encode('{"auth_required":true,"pad":"' + 'a'.repeat(chunkBytes - 29)));
            return;
          }
          if (emitted <= ONE_MIB) {
            emitted += chunkBytes;
            controller.enqueue(new TextEncoder().encode('a'.repeat(chunkBytes)));
            return;
          }
          controller.enqueue(new TextEncoder().encode('"}'));
          controller.close();
        },
        cancel() {
          cancelCalls += 1;
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    globalThis.fetch = async () => makeOversizedStreamResponse();
    const streamOverRes = await bridge.authenticateGateway({
      url: 'http://127.0.0.1:18924',
      probeOnly: true,
      timeoutMs: 3_000,
    });
    assert.equal(streamOverRes.ok, false, 'streaming oversized status must fail closed');
    assert.equal(cancelCalls, 1, 'oversized status stream must cancel the underlying reader cleanly');

    const makeReadErrorResponse = () => {
      let pulled = false;
      const stream = new ReadableStream({
        pull(controller) {
          if (!pulled) {
            pulled = true;
            controller.enqueue(new TextEncoder().encode('{"auth_required":true'));
            return;
          }
          controller.error(new Error('socket hang up'));
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    globalThis.fetch = async () => makeReadErrorResponse();
    for (const opts of [
      { url: 'http://127.0.0.1:18925', probeOnly: true, timeoutMs: 3_000 },
      { url: 'http://127.0.0.1:18925', timeoutMs: 3_000 },
      { url: 'http://127.0.0.1:18925', username: 'alice', password: 'pw', timeoutMs: 3_000 },
    ]) {
      const errRes = await bridge.authenticateGateway(opts);
      assert.equal(errRes.ok, false, `mid-stream read-error must fail closed, got: ${JSON.stringify(errRes)}`);
      assert.notEqual(errRes.authRequired, false, 'mid-stream read-error must never fabricate authRequired=false');
    }
  } finally {
    globalThis.fetch = prevFetch;
    await srv.close();
  }
});
