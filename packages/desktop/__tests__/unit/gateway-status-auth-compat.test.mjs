/**
 * Desktop gateway:authenticate 状态版本诚实回退与登录后 /api/status 补拉兼容性测试
 * (packages/desktop/__tests__/unit/gateway-status-auth-compat.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

import { aggregateMultiGatewaySnapshots } from '@hermes-flux/core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '../..');

function loadDesktopIpcHandlers() {
  const handlers = new Map();
  const cjsPath = path.join(desktopDir, 'dist/main/ipc.cjs');
  const prevLoad = Module._load;
  Module._load = function mockLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        ipcMain: {
          handle: (ch, fn) => handlers.set(ch, fn),
          removeHandler: (ch) => handlers.delete(ch),
          on: () => {},
        },
        BrowserWindow: class {},
        shell: {},
        dialog: {},
        app: { getPath: () => '', isPackaged: false },
        clipboard: {},
        protocol: { handle: () => {} },
        safeStorage: { isEncryptionAvailable: () => false },
        net: {},
      };
    }
    return prevLoad.call(this, request, parent, isMain);
  };
  let ipcMod;
  try {
    delete require.cache[cjsPath];
    ipcMod = require(cjsPath);
  } finally {
    Module._load = prevLoad;
  }
  ipcMod.registerIpcHandlers({
    isDestroyed: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    on: () => {},
    webContents: { send: () => {}, isDestroyed: () => false },
  });
  return handlers;
}

function loadDesktopAuthHandler() {
  return loadDesktopIpcHandlers().get('gateway:authenticate');
}

const V100_UNAUTH_9_KEYS = {
  version: '1.0.0',
  release_date: '2026-11-20',
  gateway_running: true,
  gateway_state: 'running',
  overall: 'healthy',
  components: {},
  auth_required: true,
  auth_providers: ['basic'],
  bound_host: '0.0.0.0',
};

const V107_UNAUTH_11_KEYS = {
  ...V100_UNAUTH_9_KEYS,
  version: '1.0.7',
  auth_flows: ['password'],
  peer_access: false,
};

const V112_UNAUTH_12_KEYS = {
  ...V107_UNAUTH_11_KEYS,
  version: '1.1.2',
  auth_provider_issuers: {},
};

test('Desktop gateway:authenticate never fabricates 0.22.5 when /api/status omits version', async () => {
  const authHandler = loadDesktopAuthHandler();
  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        return new Response(JSON.stringify({ auth_required: true }), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=noversion; Path=/; HttpOnly' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'tk-nover' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const res = await authHandler({}, { url: 'https://gw-nover.example', username: 'u', password: 'p' });
    assert.equal(res.ok, true);
    assert.equal(res.ticket, 'tk-nover');
    assert.equal(res.version, undefined);
    assert.equal(res.rawVersion, null);
    assert.equal(res.versionSource, 'fallback');
    assert.doesNotMatch(res.message, /0\.22\.5/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Desktop gateway:authenticate refreshes authenticated /api/status after gated login across v0.22.5, v1.0.7 (11 keys), and v1.1.2 (12 keys)', async () => {
  const authHandler = loadDesktopAuthHandler();
  const prevFetch = globalThis.fetch;
  try {
    // 1. v1.1.2 gated 12-key unauthenticated pre-login -> authenticated refresh returns install_id, fs_rename, config_unset
    let statusCalls = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
        statusCalls.push({ cookie });
        if (cookie.includes('sid=v112')) {
          return new Response(
            JSON.stringify({
              ...V112_UNAUTH_12_KEYS,
              install_id: 'inst-v112-verified',
              fs_rename: true,
              config_unset: ['model', 'terminal'],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(V112_UNAUTH_12_KEYS), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=v112; Path=/; HttpOnly' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'tk-v112' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    // Unauthenticated probeOnly succeeds without install_id and does NOT login
    const probe112 = await authHandler({}, { url: 'https://gw-112.example', probeOnly: true });
    assert.equal(probe112.ok, true);
    assert.equal(probe112.authRequired, true);
    assert.equal(probe112.version, '1.1.2');
    assert.equal(probe112.rawVersion, '1.1.2');
    assert.equal(probe112.versionSource, 'status');
    assert.equal(probe112.installId, undefined);
    assert.equal(statusCalls.length, 1);

    // Full gated login triggers authenticated refresh and populates install_id + verified fields
    statusCalls = [];
    const login112 = await authHandler({}, { url: 'https://gw-112.example', username: 'u', password: 'p' });
    assert.equal(login112.ok, true);
    assert.equal(login112.ticket, 'tk-v112');
    assert.equal(login112.version, '1.1.2');
    assert.equal(login112.rawVersion, '1.1.2');
    assert.equal(login112.versionSource, 'status');
    assert.equal(login112.installId, 'inst-v112-verified');
    assert.deepEqual(login112.statusMetadata, {
      fsRename: true,
      configUnset: ['model', 'terminal'],
    });
    assert.equal(statusCalls.length, 2);
    assert.equal(statusCalls[0].cookie, '');
    assert.match(statusCalls[1].cookie, /sid=v112/);

    // 2. v1.0.7 gated 11-key unauthenticated -> post-login refresh populates install_id
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        const cookie = init?.headers?.Cookie || '';
        if (cookie.includes('sid=v107')) {
          return new Response(
            JSON.stringify({ ...V107_UNAUTH_11_KEYS, install_id: 'inst-v107-verified', fs_rename: false, fs_rename_pending: true, config_unset: [] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(V107_UNAUTH_11_KEYS), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=v107; Path=/' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'tk-v107' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const login107 = await authHandler({}, { url: 'https://gw-107.example', username: 'u', password: 'p' });
    assert.equal(login107.ok, true);
    assert.equal(login107.version, '1.0.7');
    assert.equal(login107.versionSource, 'status');
    assert.equal(login107.installId, 'inst-v107-verified');
    assert.deepEqual(login107.statusMetadata, {
      fsRename: false,
      fsRenamePending: true,
      configUnset: [],
    });

    // 3. v0.22.5 legacy payload exposes versionSource: 'status' and preserves install_id even if refresh fails
    let hit0225 = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        hit0225 += 1;
        if (hit0225 === 2) {
          throw new Error('transient refresh failure');
        }
        return new Response(
          JSON.stringify({ auth_required: true, version: '0.22.5', install_id: 'inst-v0225' }),
          { status: 200 },
        );
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=v0225; Path=/' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'tk-v0225' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const login0225 = await authHandler({}, { url: 'https://gw-0225.example', username: 'u', password: 'p' });
    assert.equal(login0225.ok, true, 'post-login status refresh failure must never invalidate login');
    assert.equal(login0225.ticket, 'tk-v0225');
    assert.equal(login0225.version, '0.22.5');
    assert.equal(login0225.rawVersion, '0.22.5');
    assert.equal(login0225.versionSource, 'status');
    assert.equal(login0225.installId, 'inst-v0225');

    // 4. v1.0.0 9-key payload where post-login refresh returns HTTP 500 still keeps login valid
    let hit100 = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        hit100 += 1;
        if (hit100 === 2) {
          return new Response('internal error', { status: 500 });
        }
        return new Response(JSON.stringify(V100_UNAUTH_9_KEYS), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=v100; Path=/' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'tk-v100' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const login100 = await authHandler({}, { url: 'https://gw-100.example', username: 'u', password: 'p' });
    assert.equal(login100.ok, true);
    assert.equal(login100.ticket, 'tk-v100');
    assert.equal(login100.version, '1.0.0');
    assert.equal(login100.versionSource, 'status');
    assert.equal(login100.installId, undefined);

    // 5. Post-login refreshed install_id preserves MultiGatewayAggregator (installId, fingerprint) clone-collision isolation
    const agg = aggregateMultiGatewaySnapshots([
      {
        gatewayId: 'gw-a',
        name: 'VM A',
        url: 'https://gw-a.example',
        installId: login112.installId,
        fingerprint: 'fp-vm-a',
        connected: true,
        profiles: [{ name: 'default', displayName: 'Bot A', timestamp: 100 }],
        sessions: [],
        groups: [],
      },
      {
        gatewayId: 'gw-b',
        name: 'VM B (Clone)',
        url: 'https://gw-b.example',
        installId: login112.installId,
        fingerprint: 'fp-vm-b',
        connected: true,
        profiles: [{ name: 'default', displayName: 'Bot B', timestamp: 90 }],
        sessions: [],
        groups: [],
      },
    ]);
    assert.equal(agg.effectiveGatewayCount, 2);
    assert.equal(agg.collisions.length, 1);
    assert.equal(agg.collisions[0].kind, 'clone-collision');
    assert.equal(agg.collisions[0].installId, 'inst-v112-verified');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Desktop IPC gateway:http-proxy single-encodes DELETE /api/learning/node raw object body (with and without profile)', async () => {
  const proxyHandler = loadDesktopIpcHandlers().get('gateway:http-proxy');
  assert.equal(typeof proxyHandler, 'function');

  const fetchCalls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    await proxyHandler({}, {
      baseUrl: 'http://127.0.0.1:8642',
      path: '/api/learning/node',
      method: 'DELETE',
      ticket: 'tk-desk',
      params: { profile: 'arch', id: 'memory:node-1' },
      body: { id: 'memory:node-1', profile: 'arch' },
    });
    assert.equal(fetchCalls[0].init.method, 'DELETE');
    assert.equal(fetchCalls[0].init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { id: 'memory:node-1', profile: 'arch' });

    await proxyHandler({}, {
      baseUrl: 'http://127.0.0.1:8642',
      path: '/api/learning/node',
      method: 'DELETE',
      ticket: 'tk-desk',
      params: { id: 'skill:node-2' },
      body: { id: 'skill:node-2' },
    });
    assert.equal(fetchCalls[1].init.method, 'DELETE');
    assert.equal(fetchCalls[1].init.headers['Content-Type'], 'application/json');
    const parsedNoProfile = JSON.parse(fetchCalls[1].init.body);
    assert.deepEqual(parsedNoProfile, { id: 'skill:node-2' });
    assert.equal('profile' in parsedNoProfile, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

function createStalledPartialJsonResponse(signal, callbacks) {
  const encoder = new TextEncoder();
  let sentPrefix = false;
  const stream = new ReadableStream({
    pull(controller) {
      if (!sentPrefix) {
        sentPrefix = true;
        controller.enqueue(encoder.encode('{"install_id":'));
        return;
      }
      callbacks.onBodyStalled();
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            callbacks.onAbort();
            controller.error(new Error('refresh aborted'));
          },
          { once: true },
        );
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

test('Desktop gateway:authenticate settles on refresh deadline when post-login /api/status body stalls (partial JSON)', async (t) => {
  const authHandler = loadDesktopAuthHandler();
  const prevFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // 1. Abort-aware stalled partial JSON ReadableStream
    let statusCalls = 0;
    let ticketCalls = 0;
    let secondStatusAborted = false;
    let secondStatusBodyStalled = null;
    const secondStatusReady = new Promise((resolve) => {
      secondStatusBodyStalled = resolve;
    });

    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return new Response(JSON.stringify(V112_UNAUTH_12_KEYS), { status: 200 });
        }
        return createStalledPartialJsonResponse(init?.signal, {
          onBodyStalled: () => secondStatusBodyStalled(),
          onAbort: () => {
            secondStatusAborted = true;
          },
        });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=stall-desk; Path=/; HttpOnly' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        ticketCalls += 1;
        return new Response(JSON.stringify({ ticket: 'tk-stalled-desk' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const pendingAuth = authHandler({}, { url: 'https://gw-stall.example', username: 'u', password: 'p' });
    await secondStatusReady;
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(5_000);

    const outcome = await Promise.race([
      pendingAuth.then((value) => ({ settled: true, value })),
      new Promise((resolve) => setImmediate(() => resolve({ settled: false, value: null }))),
    ]);
    assert.equal(outcome.settled, true, 'login must settle on refresh deadline even when post-login /api/status body stalls');
    assert.equal(secondStatusAborted, true, 'post-login /api/status signal must be aborted on deadline');
    assert.equal(ticketCalls, 1, 'must not mint an extra ws-ticket');
    assert.equal(outcome.value.ok, true);
    assert.equal(outcome.value.ticket, 'tk-stalled-desk');
    assert.equal(outcome.value.installId, undefined);
    assert.equal(outcome.value.version, '1.1.2');
    assert.equal(outcome.value.versionSource, 'status');

    // 2. Non-settling transport body (ignores AbortSignal) still returns issued ticket on deadline
    statusCalls = 0;
    ticketCalls = 0;
    let hangingEntered = null;
    const hangingReady = new Promise((resolve) => {
      hangingEntered = resolve;
    });
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return new Response(JSON.stringify(V112_UNAUTH_12_KEYS), { status: 200 });
        }
        hangingEntered();
        return {
          ok: true,
          status: 200,
          json: () => new Promise(() => {}),
          body: { cancel: () => new Promise(() => {}) },
        };
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=hang-desk; Path=/' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        ticketCalls += 1;
        return new Response(JSON.stringify({ ticket: 'tk-hang-desk' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const pendingHang = authHandler({}, { url: 'https://gw-hang.example', username: 'u', password: 'p' });
    await hangingReady;
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(5_000);

    const hangOutcome = await Promise.race([
      pendingHang.then((value) => ({ settled: true, value })),
      new Promise((resolve) => setImmediate(() => resolve({ settled: false, value: null }))),
    ]);
    assert.equal(hangOutcome.settled, true, 'login must settle on deadline even if transport ignores abort');
    assert.equal(ticketCalls, 1);
    assert.equal(hangOutcome.value.ok, true);
    assert.equal(hangOutcome.value.ticket, 'tk-hang-desk');
    assert.equal(hangOutcome.value.installId, undefined);
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = prevFetch;
  }
});
