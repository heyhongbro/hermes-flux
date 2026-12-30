/**
 * Stage 1B Round 25 — Mobile Missing-Credentials Status Metadata Preservation Tests
 * (packages/mobile/__tests__/unit/compat-1b-round25-missing-credentials-status.test.mjs)
 *
 * Strictly self-contained RED->GREEN regression for Codex Round 24 finding `R24-P2-1`:
 * Direct `authenticateGateway({ url })` without credentials must return `ok: false`,
 * `authError: true`, `authRequired: true`, `version`, `rawVersion`, `versionSource`,
 * and `installId` (with 0 password/ticket POSTs) across 500B, 16,385B, unpadded 18,242B
 * (480 `config_unset` keys), and exact 1 MiB (`1,048,576B`) status payloads.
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
          // ignore socket close error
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

function buildUnpadded480KeyStatusJson(installId) {
  const configUnset = [];
  for (let i = 0; i < 480; i += 1) {
    configUnset.push(`HERMES_GATEWAY_CONFIG_UNSET_KEY_${String(i).padStart(4, '0')}`);
  }
  const body = JSON.stringify({
    auth_required: true,
    version: '1.1.2',
    install_id: installId,
    auth_providers: ['basic'],
    config_unset: configUnset,
  });
  assert.ok(Buffer.byteLength(body, 'utf8') >= 18_242, `expected >= 18,242 bytes, got ${Buffer.byteLength(body, 'utf8')}`);
  return body;
}

async function assertMissingCredentialsStatusCase({ statusBody, expectedInstallId, label }) {
  let passwordPosts = 0;
  let ticketPosts = 0;

  const srv = await startLoopbackServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && path === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(statusBody);
      return;
    }
    if (req.method === 'POST' && path === '/auth/password-login') {
      passwordPosts += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && path === '/api/auth/ws-ticket') {
      ticketPosts += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ticket: 'unexpected' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    isPluginAvailable: () => true,
    cookieGuardStorage: createMemoryStorage(),
    cookies: { async clearCookies() {} },
  });

  try {
    const res = await bridge.authenticateGateway({
      url: srv.baseUrl,
      timeoutMs: 3_000,
    });
    assert.equal(res.ok, false, `[${label}] missing credentials must return ok=false, got: ${JSON.stringify(res)}`);
    assert.equal(res.authError, true, `[${label}] missing credentials must return authError=true`);
    assert.equal(res.authRequired, true, `[${label}] missing credentials must preserve authRequired=true, got: ${JSON.stringify(res)}`);
    assert.equal(res.version, '1.1.2', `[${label}] missing credentials must preserve version, got: ${JSON.stringify(res)}`);
    assert.equal(res.rawVersion, '1.1.2', `[${label}] missing credentials must preserve rawVersion`);
    assert.equal(res.versionSource, 'status', `[${label}] missing credentials must preserve versionSource`);
    assert.equal(res.installId, expectedInstallId, `[${label}] missing credentials must preserve installId, got: ${JSON.stringify(res)}`);
    assert.equal(passwordPosts, 0, `[${label}] missing credentials must send 0 password POSTs`);
    assert.equal(ticketPosts, 0, `[${label}] missing credentials must send 0 ws-ticket POSTs`);
  } finally {
    await srv.close();
  }
}

test('R24-P2-1 (Missing Credentials Status Metadata — 500B & 16,385B): preserves authRequired, version, and installId with 0 POSTs', async () => {
  const body500 = buildExactSizedJson(
    { auth_required: true, version: '1.1.2', install_id: 'inst-r25-500', auth_providers: ['basic'] },
    500,
  );
  await assertMissingCredentialsStatusCase({
    statusBody: body500,
    expectedInstallId: 'inst-r25-500',
    label: '500B',
  });

  const body16385 = buildExactSizedJson(
    { auth_required: true, version: '1.1.2', install_id: 'inst-r25-16385', auth_providers: ['basic'] },
    16_385,
  );
  await assertMissingCredentialsStatusCase({
    statusBody: body16385,
    expectedInstallId: 'inst-r25-16385',
    label: '16385B',
  });
});

test('R24-P2-1 (Missing Credentials Status Metadata — Unpadded 480-Key >18.2 KiB & Exact 1 MiB): preserves authRequired, version, and installId with 0 POSTs', async () => {
  const body480 = buildUnpadded480KeyStatusJson('inst-r25-480-keys');
  await assertMissingCredentialsStatusCase({
    statusBody: body480,
    expectedInstallId: 'inst-r25-480-keys',
    label: 'unpadded-480-keys',
  });

  const body1MiB = buildExactSizedJson(
    { auth_required: true, version: '1.1.2', install_id: 'inst-r25-1mib', auth_providers: ['basic'] },
    ONE_MIB,
  );
  await assertMissingCredentialsStatusCase({
    statusBody: body1MiB,
    expectedInstallId: 'inst-r25-1mib',
    label: '1MiB',
  });
});
