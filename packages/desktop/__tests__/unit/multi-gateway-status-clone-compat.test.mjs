/**
 * MultiGatewayRuntime + 真实 Desktop IPC / Mobile Bridge 认证刷新后克隆隔离矩阵测试
 * (packages/desktop/__tests__/unit/multi-gateway-status-clone-compat.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '../..');

import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createCapacitorPlatformBridge } from '../../../mobile/dist/capacitor-bridge.mjs';

const V112_UNAUTH_12_KEYS = {
  version: '1.1.2',
  release_date: '2026-12-28',
  gateway_running: true,
  gateway_state: 'running',
  overall: 'healthy',
  components: {},
  auth_required: true,
  auth_providers: ['basic'],
  auth_flows: ['password'],
  peer_access: false,
  bound_host: '0.0.0.0',
  auth_provider_issuers: {},
};

function loadDesktopAuthHandler() {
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
  return handlers.get('gateway:authenticate');
}

function createHandshakeSocketFactory() {
  return (url) => {
    const sock = {
      url,
      readyState: 0,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send(raw) {
        const frame = JSON.parse(raw);
        if (frame.id != null) {
          queueMicrotask(() => {
            sock.onmessage?.({
              data: JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                result: frame.method === 'ping' ? { pong: true } : { ok: true },
              }),
            });
          });
        }
      },
      close() {
        sock.readyState = 3;
      },
    };
    queueMicrotask(() => {
      sock.readyState = 1;
      sock.onopen?.();
    });
    return sock;
  };
}

async function runMatrixScenario({
  bridgeName,
  authenticateGateway,
  configs,
  refreshedInstallId,
  slicesById,
}) {
  const prevFetch = globalThis.fetch;
  const loggedInOrigins = new Set();
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const origin = new URL(u).origin;
    if (u.endsWith('/api/status')) {
      const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
      const isAuthed = cookie.includes('sid=ok') || loggedInOrigins.has(origin);
      return new Response(
        JSON.stringify(
          isAuthed
            ? { ...V112_UNAUTH_12_KEYS, install_id: refreshedInstallId }
            : V112_UNAUTH_12_KEYS,
        ),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (u.endsWith('/auth/password-login')) {
      loggedInOrigins.add(origin);
      return new Response('', { status: 200, headers: { 'set-cookie': 'sid=ok; Path=/; HttpOnly' } });
    }
    if (u.endsWith('/api/auth/ws-ticket')) {
      return new Response(JSON.stringify({ ticket: `tk-${origin}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  const runtime = createMultiGatewayRuntime({
    socketFactory: createHandshakeSocketFactory(),
    enableHeartbeat: false,
    enableLifecycleWake: false,
    resolvePassword: async () => 'secret-pw',
    getDesktopApi: () => ({
      authenticateGateway,
    }),
  });

  try {
    runtime.syncGateways(configs);
    await runtime.connectAll();

    for (const cfg of configs) {
      const slot = runtime.getSlot(cfg.id);
      assert.ok(slot, `${bridgeName}: expected slot ${cfg.id}`);
      assert.equal(slot.connected, true, `${bridgeName}: slot ${cfg.id} must connect`);
      assert.equal(slot.installId, refreshedInstallId, `${bridgeName}: slot ${cfg.id} must receive refreshed install_id`);
    }

    if (slicesById) {
      for (const [slotId, slice] of Object.entries(slicesById)) {
        runtime.setSlotSlice(slotId, slice);
      }
    } else {
      runtime.setSlotSlice('gw-a', {
        profiles: [{ name: 'a', displayName: 'Bot A', timestamp: 200 }],
        sessions: [{ id: 'a', title: 'Session A', timestamp: 200 }],
        groups: [],
      });
      runtime.setSlotSlice('gw-b', {
        profiles: [{ name: 'b', displayName: 'Bot B', timestamp: 100 }],
        sessions: [{ id: 'b', title: 'Session B', timestamp: 100 }],
        groups: [],
      });
    }

    return runtime.buildAggregatedView();
  } finally {
    runtime.dispose();
    globalThis.fetch = prevFetch;
  }
}

test('createMultiGatewayRuntime + Desktop IPC & Mobile auth preserve distinct cloned gateways without fingerprints while keeping origin and fingerprint dedup', async () => {
  const desktopAuth = loadDesktopAuthHandler();
  const mobileBridge = createCapacitorPlatformBridge({
    platform: 'android',
    isPluginAvailable: () => false,
  });

  const bridges = [
    {
      bridgeName: 'desktop-ipc',
      authenticateGateway: (opts) => desktopAuth({}, opts),
    },
    {
      bridgeName: 'mobile-capacitor',
      authenticateGateway: (opts) => mobileBridge.authenticateGateway(opts),
    },
  ];

  for (const { bridgeName, authenticateGateway } of bridges) {
    // 1. Same refreshed install_id, no fingerprints, distinct origins -> 2 effective gateways, a & b visible
    const noFpDistinct = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', username: 'u', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://b.example', username: 'u', enabled: true },
      ],
    });
    assert.equal(noFpDistinct.effectiveGatewayCount, 2, `${bridgeName}: distinct origins without fingerprints must not merge`);
    assert.deepEqual(noFpDistinct.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(noFpDistinct.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(noFpDistinct.collisions, []);

    // 2. Same refreshed install_id, no fingerprints, same normalized origin -> 1 deduplicated gateway
    const noFpSameOrigin = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', username: 'u', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://a.example/', username: 'u', enabled: true },
      ],
    });
    assert.equal(noFpSameOrigin.effectiveGatewayCount, 1, `${bridgeName}: same normalized origin must deduplicate`);
    assert.equal(noFpSameOrigin.collisions.length, 1);
    assert.equal(noFpSameOrigin.collisions[0].kind, 'duplicate-gateway');
    assert.deepEqual(noFpSameOrigin.profiles.map((p) => p.name), ['a']);
    assert.deepEqual(noFpSameOrigin.sessions.map((s) => s.id), ['a']);

    // 3. Same refreshed install_id, distinct fingerprints -> 2 visible gateways + clone-collision
    const distinctFp = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', username: 'u', fingerprint: 'fp-a', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://b.example', username: 'u', fingerprint: 'fp-b', enabled: true },
      ],
    });
    assert.equal(distinctFp.effectiveGatewayCount, 2, `${bridgeName}: distinct fingerprints must stay isolated`);
    assert.equal(distinctFp.collisions.length, 1);
    assert.equal(distinctFp.collisions[0].kind, 'clone-collision');
    assert.deepEqual(distinctFp.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(distinctFp.sessions.map((s) => s.id), ['a', 'b']);

    // 4. Same refreshed install_id, equal non-empty fingerprints -> 1 deduplicated gateway (a only) + duplicate-gateway
    const equalFp = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', username: 'u', fingerprint: 'fp-same', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://b.example', username: 'u', fingerprint: 'fp-same', enabled: true },
      ],
    });
    assert.equal(equalFp.effectiveGatewayCount, 1, `${bridgeName}: equal non-empty fingerprints must deduplicate`);
    assert.equal(equalFp.collisions.length, 1);
    assert.equal(equalFp.collisions[0].kind, 'duplicate-gateway');
    assert.deepEqual(equalFp.profiles.map((p) => p.name), ['a']);
    assert.deepEqual(equalFp.sessions.map((s) => s.id), ['a']);

    // 5. Three-slot mixed-fingerprint case: a (direct, no fp), b (direct, fp=1), c (lan same normalized origin as a, fp=2)
    const mixedThree = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://b.example', routeKind: 'direct', username: 'u', fingerprint: '1', enabled: true },
        { id: 'gw-c', name: 'GW C', url: 'https://A.example:443/', routeKind: 'lan', username: 'u', fingerprint: '2', enabled: true },
      ],
      slicesById: {
        'gw-a': {
          profiles: [{ name: 'a', displayName: 'Bot A', timestamp: 300 }],
          sessions: [{ id: 'a', title: 'Session A', timestamp: 300 }],
          groups: [],
        },
        'gw-b': {
          profiles: [{ name: 'b', displayName: 'Bot B', timestamp: 200 }],
          sessions: [{ id: 'b', title: 'Session B', timestamp: 200 }],
          groups: [],
        },
        'gw-c': {
          profiles: [{ name: 'a', displayName: 'Bot A Alias', timestamp: 100 }],
          sessions: [{ id: 'a', title: 'Session A Alias', timestamp: 100 }],
          groups: [],
        },
      },
    });
    assert.equal(mixedThree.effectiveGatewayCount, 2, `${bridgeName}: same-origin alias c must dedup against unfingerprinted a`);
    assert.deepEqual(mixedThree.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(mixedThree.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(
      mixedThree.collisions.find((c) => c.kind === 'duplicate-gateway'),
      {
        kind: 'duplicate-gateway',
        installId: 'inst-cloned-v112',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-c',
      },
    );
    assert.deepEqual(
      mixedThree.collisions.find((c) => c.kind === 'clone-collision'),
      {
        kind: 'clone-collision',
        installId: 'inst-cloned-v112',
        primaryGatewayId: 'gw-b',
        collidingGatewayId: 'gw-c',
      },
    );

    // 6. Same normalized origin with two distinct non-empty fingerprints must still stay isolated with clone-collision
    const sameOriginDistinctFp = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u', fingerprint: 'fp-a', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://A.example:443/', routeKind: 'lan', username: 'u', fingerprint: 'fp-b', enabled: true },
      ],
    });
    assert.equal(sameOriginDistinctFp.effectiveGatewayCount, 2, `${bridgeName}: distinct fingerprints on same origin must stay isolated`);
    assert.deepEqual(sameOriginDistinctFp.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(sameOriginDistinctFp.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(sameOriginDistinctFp.collisions, [
      {
        kind: 'clone-collision',
        installId: 'inst-cloned-v112',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
    ]);

    // 7. Three-slot same-origin placements: [absent, 1, 2], [1, absent, 2], [1, 2, absent]
    const sameOriginAbsentFirst = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://A.example:443/', routeKind: 'lan', username: 'u', fingerprint: '1', enabled: true },
        { id: 'gw-c', name: 'GW C', url: 'https://a.example', routeKind: 'lan', username: 'u', fingerprint: '2', enabled: true },
      ],
      slicesById: {
        'gw-a': {
          profiles: [{ name: 'a', displayName: 'Bot A', timestamp: 300 }],
          sessions: [{ id: 'a', title: 'Session A', timestamp: 300 }],
          groups: [],
        },
        'gw-b': {
          profiles: [{ name: 'a', displayName: 'Bot A Alias', timestamp: 200 }],
          sessions: [{ id: 'a', title: 'Session A Alias', timestamp: 200 }],
          groups: [],
        },
        'gw-c': {
          profiles: [{ name: 'b', displayName: 'Bot B Clone', timestamp: 100 }],
          sessions: [{ id: 'b', title: 'Session B Clone', timestamp: 100 }],
          groups: [],
        },
      },
    });
    assert.equal(sameOriginAbsentFirst.effectiveGatewayCount, 2, `${bridgeName}: [absent, 1, 2] must not hide fp=2 clone behind unfingerprinted primary`);
    assert.deepEqual(sameOriginAbsentFirst.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(sameOriginAbsentFirst.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(
      sameOriginAbsentFirst.collisions.find((c) => c.kind === 'duplicate-gateway'),
      { kind: 'duplicate-gateway', installId: 'inst-cloned-v112', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-b' },
    );
    assert.deepEqual(
      sameOriginAbsentFirst.collisions.find((c) => c.kind === 'clone-collision'),
      { kind: 'clone-collision', installId: 'inst-cloned-v112', primaryGatewayId: 'gw-b', collidingGatewayId: 'gw-c' },
    );

    const sameOriginAbsentMiddle = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u', fingerprint: '1', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://A.example:443/', routeKind: 'lan', username: 'u', enabled: true },
        { id: 'gw-c', name: 'GW C', url: 'https://a.example', routeKind: 'lan', username: 'u', fingerprint: '2', enabled: true },
      ],
      slicesById: {
        'gw-a': {
          profiles: [{ name: 'a', displayName: 'Bot A', timestamp: 300 }],
          sessions: [{ id: 'a', title: 'Session A', timestamp: 300 }],
          groups: [],
        },
        'gw-b': {
          profiles: [{ name: 'a', displayName: 'Bot A Alias', timestamp: 200 }],
          sessions: [{ id: 'a', title: 'Session A Alias', timestamp: 200 }],
          groups: [],
        },
        'gw-c': {
          profiles: [{ name: 'b', displayName: 'Bot B Clone', timestamp: 100 }],
          sessions: [{ id: 'b', title: 'Session B Clone', timestamp: 100 }],
          groups: [],
        },
      },
    });
    assert.equal(sameOriginAbsentMiddle.effectiveGatewayCount, 2, `${bridgeName}: [1, absent, 2] must preserve both clones`);
    assert.deepEqual(sameOriginAbsentMiddle.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(sameOriginAbsentMiddle.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(
      sameOriginAbsentMiddle.collisions.find((c) => c.kind === 'duplicate-gateway'),
      { kind: 'duplicate-gateway', installId: 'inst-cloned-v112', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-b' },
    );
    assert.deepEqual(
      sameOriginAbsentMiddle.collisions.find((c) => c.kind === 'clone-collision'),
      { kind: 'clone-collision', installId: 'inst-cloned-v112', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-c' },
    );

    const sameOriginAbsentLast = await runMatrixScenario({
      bridgeName,
      authenticateGateway,
      refreshedInstallId: 'inst-cloned-v112',
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u', fingerprint: '1', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://A.example:443/', routeKind: 'direct', username: 'u', fingerprint: '2', enabled: true },
        { id: 'gw-c', name: 'GW C', url: 'https://a.example', routeKind: 'lan', username: 'u', enabled: true },
      ],
      slicesById: {
        'gw-a': {
          profiles: [{ name: 'a', displayName: 'Bot A', timestamp: 300 }],
          sessions: [{ id: 'a', title: 'Session A', timestamp: 300 }],
          groups: [],
        },
        'gw-b': {
          profiles: [{ name: 'b', displayName: 'Bot B Clone', timestamp: 200 }],
          sessions: [{ id: 'b', title: 'Session B Clone', timestamp: 200 }],
          groups: [],
        },
        'gw-c': {
          profiles: [{ name: 'a', displayName: 'Bot A Alias', timestamp: 100 }],
          sessions: [{ id: 'a', title: 'Session A Alias', timestamp: 100 }],
          groups: [],
        },
      },
    });
    assert.equal(sameOriginAbsentLast.effectiveGatewayCount, 2, `${bridgeName}: [1, 2, absent] must preserve both clones`);
    assert.deepEqual(sameOriginAbsentLast.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(sameOriginAbsentLast.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(
      sameOriginAbsentLast.collisions.find((c) => c.kind === 'clone-collision'),
      { kind: 'clone-collision', installId: 'inst-cloned-v112', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-b' },
    );
    assert.deepEqual(
      sameOriginAbsentLast.collisions.find((c) => c.kind === 'duplicate-gateway'),
      { kind: 'duplicate-gateway', installId: 'inst-cloned-v112', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-c' },
    );
  }
});

async function runMixedInstallScenario({
  bridgeName,
  authenticateGateway,
  configs,
  authStatusByUsername,
  expectedInstallIdById,
  slicesById,
}) {
  const prevFetch = globalThis.fetch;
  const activeUserByOrigin = new Map();
  let ticketCount = 0;
  let authRefreshCount = 0;

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const origin = new URL(u).origin;
    if (u.endsWith('/api/status')) {
      const activeUser = activeUserByOrigin.get(origin);
      if (!activeUser) {
        return new Response(JSON.stringify(V112_UNAUTH_12_KEYS), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      authRefreshCount += 1;
      const spec = authStatusByUsername[activeUser];
      if (spec.status !== 200) {
        return new Response('service unavailable', { status: spec.status });
      }
      const payload = spec.installId
        ? { ...V112_UNAUTH_12_KEYS, install_id: spec.installId }
        : { ...V112_UNAUTH_12_KEYS };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.endsWith('/auth/password-login')) {
      const parsed = init?.body ? JSON.parse(String(init.body)) : {};
      const user = parsed.username || 'u';
      activeUserByOrigin.set(origin, user);
      return new Response('', {
        status: 200,
        headers: { 'set-cookie': `sid=${user}; Path=/; HttpOnly` },
      });
    }
    if (u.endsWith('/api/auth/ws-ticket')) {
      ticketCount += 1;
      return new Response(JSON.stringify({ ticket: `tk-${ticketCount}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  const runtime = createMultiGatewayRuntime({
    socketFactory: createHandshakeSocketFactory(),
    enableHeartbeat: false,
    enableLifecycleWake: false,
    resolvePassword: async () => 'secret-pw',
    getDesktopApi: () => ({
      authenticateGateway,
    }),
  });

  try {
    runtime.syncGateways(configs);
    for (const cfg of configs) {
      activeUserByOrigin.clear();
      await runtime.connectGateway(cfg.id);
      for (let tick = 0; tick < 10 && !runtime.getSlot(cfg.id)?.connected; tick += 1) {
        await new Promise((resolve) => queueMicrotask(resolve));
      }
    }

    assert.equal(ticketCount, configs.length, `${bridgeName}: expected one ws-ticket per slot`);
    assert.equal(authRefreshCount, configs.length, `${bridgeName}: expected one post-login refresh per slot`);
    for (const cfg of configs) {
      const slot = runtime.getSlot(cfg.id);
      assert.ok(slot, `${bridgeName}: expected slot ${cfg.id}`);
      assert.equal(slot.connected, true, `${bridgeName}: slot ${cfg.id} must connect`);
      assert.equal(
        slot.installId ?? '',
        expectedInstallIdById[cfg.id],
        `${bridgeName}: unexpected installId for ${cfg.id}`,
      );
    }

    for (const [slotId, slice] of Object.entries(slicesById)) {
      runtime.setSlotSlice(slotId, slice);
    }

    return runtime.buildAggregatedView();
  } finally {
    runtime.dispose();
    globalThis.fetch = prevFetch;
  }
}

test('createMultiGatewayRuntime + Desktop IPC & Mobile auth do not transfer cached install_id fingerprint across distinct installations', async () => {
  const desktopAuth = loadDesktopAuthHandler();
  const mobileBridge = createCapacitorPlatformBridge({
    platform: 'android',
    isPluginAvailable: () => false,
  });

  const bridges = [
    {
      bridgeName: 'desktop-ipc',
      authenticateGateway: (opts) => desktopAuth({}, opts),
    },
    {
      bridgeName: 'mobile-capacitor',
      authenticateGateway: (opts) => mobileBridge.authenticateGateway(opts),
    },
  ];

  const sharedSlices = {
    'gw-a': {
      profiles: [{ name: 'a', displayName: 'Bot A', timestamp: 300 }],
      sessions: [{ id: 'a', title: 'Session A', timestamp: 300 }],
      groups: [],
    },
    'gw-b': {
      profiles: [{ name: 'a', displayName: 'Bot A Stale Alias', timestamp: 200 }],
      sessions: [{ id: 'a', title: 'Session A Stale Alias', timestamp: 200 }],
      groups: [],
    },
    'gw-c': {
      profiles: [{ name: 'b', displayName: 'Bot B', timestamp: 100 }],
      sessions: [{ id: 'b', title: 'Session B', timestamp: 100 }],
      groups: [],
    },
  };

  for (const { bridgeName, authenticateGateway } of bridges) {
    // 1. Primary gw-a refreshed to new-install, stale same-origin alias gw-b retained cached previous-install on 503, gw-c is healthy previous-install at b.example
    const mixedInstall = await runMixedInstallScenario({
      bridgeName,
      authenticateGateway,
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u-a', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://A.example:443/', routeKind: 'lan', username: 'u-b', fingerprint: '1', installId: 'previous-install', enabled: true },
        { id: 'gw-c', name: 'GW C', url: 'https://b.example', routeKind: 'lan', username: 'u-c', fingerprint: '1', enabled: true },
      ],
      authStatusByUsername: {
        'u-a': { status: 200, installId: 'new-install' },
        'u-b': { status: 503 },
        'u-c': { status: 200, installId: 'previous-install' },
      },
      expectedInstallIdById: {
        'gw-a': 'new-install',
        'gw-b': 'previous-install',
        'gw-c': 'previous-install',
      },
      slicesById: sharedSlices,
    });
    assert.equal(mixedInstall.effectiveGatewayCount, 2, `${bridgeName}: distinct installation gw-c must not be hidden behind gw-a`);
    assert.deepEqual(mixedInstall.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(mixedInstall.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(mixedInstall.collisions, [
      {
        kind: 'duplicate-gateway',
        installId: 'new-install',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
    ]);

    // 2. Variant where primary gw-a has empty installId (unauthenticated/unreported install_id)
    const emptyPrimaryInstall = await runMixedInstallScenario({
      bridgeName,
      authenticateGateway,
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u-a', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://A.example:443/', routeKind: 'lan', username: 'u-b', fingerprint: '1', installId: 'previous-install', enabled: true },
        { id: 'gw-c', name: 'GW C', url: 'https://b.example', routeKind: 'lan', username: 'u-c', fingerprint: '1', enabled: true },
      ],
      authStatusByUsername: {
        'u-a': { status: 200 },
        'u-b': { status: 503 },
        'u-c': { status: 200, installId: 'previous-install' },
      },
      expectedInstallIdById: {
        'gw-a': '',
        'gw-b': 'previous-install',
        'gw-c': 'previous-install',
      },
      slicesById: sharedSlices,
    });
    assert.equal(emptyPrimaryInstall.effectiveGatewayCount, 2, `${bridgeName}: empty primary installId must not absorb gw-c`);
    assert.deepEqual(emptyPrimaryInstall.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(emptyPrimaryInstall.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(emptyPrimaryInstall.collisions, [
      {
        kind: 'duplicate-gateway',
        installId: 'previous-install',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
    ]);
  }
});

test('createMultiGatewayRuntime + Desktop IPC & Mobile auth keep same-origin clones isolated when primary install_id is missing or differs', async () => {
  const desktopAuth = loadDesktopAuthHandler();
  const mobileBridge = createCapacitorPlatformBridge({
    platform: 'android',
    isPluginAvailable: () => false,
  });

  const bridges = [
    {
      bridgeName: 'desktop-ipc',
      authenticateGateway: (opts) => desktopAuth({}, opts),
    },
    {
      bridgeName: 'mobile-capacitor',
      authenticateGateway: (opts) => mobileBridge.authenticateGateway(opts),
    },
  ];

  const sameOriginCloneSlices = {
    'gw-a': {
      profiles: [{ name: 'a', displayName: 'Bot A', timestamp: 300 }],
      sessions: [{ id: 'a', title: 'Session A', timestamp: 300 }],
      groups: [],
    },
    'gw-b': {
      profiles: [{ name: 'a', displayName: 'Bot A Alias', timestamp: 200 }],
      sessions: [{ id: 'a', title: 'Session A Alias', timestamp: 200 }],
      groups: [],
    },
    'gw-c': {
      profiles: [{ name: 'b', displayName: 'Bot B Clone', timestamp: 100 }],
      sessions: [{ id: 'b', title: 'Session B Clone', timestamp: 100 }],
      groups: [],
    },
  };

  for (const { bridgeName, authenticateGateway } of bridges) {
    // 1. Primary gw-a returns 503 on post-login refresh (install_id absent), while same-origin clones gw-b (fp=1) and gw-c (fp=2) refresh previous-install
    const missingPrimaryId = await runMixedInstallScenario({
      bridgeName,
      authenticateGateway,
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u-a', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://A.example:443/', routeKind: 'lan', username: 'u-b', fingerprint: '1', enabled: true },
        { id: 'gw-c', name: 'GW C', url: 'https://a.example', routeKind: 'lan', username: 'u-c', fingerprint: '2', enabled: true },
      ],
      authStatusByUsername: {
        'u-a': { status: 503 },
        'u-b': { status: 200, installId: 'previous-install' },
        'u-c': { status: 200, installId: 'previous-install' },
      },
      expectedInstallIdById: {
        'gw-a': '',
        'gw-b': 'previous-install',
        'gw-c': 'previous-install',
      },
      slicesById: sameOriginCloneSlices,
    });
    assert.equal(missingPrimaryId.effectiveGatewayCount, 2, `${bridgeName}: missing primary installId must not hide fp=2 same-origin clone`);
    assert.deepEqual(missingPrimaryId.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(missingPrimaryId.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(missingPrimaryId.collisions, [
      {
        kind: 'duplicate-gateway',
        installId: 'previous-install',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
      {
        kind: 'clone-collision',
        installId: 'previous-install',
        primaryGatewayId: 'gw-b',
        collidingGatewayId: 'gw-c',
      },
    ]);

    // 2. Primary gw-a returns 200 with new-install, while same-origin clones gw-b (fp=1) and gw-c (fp=2) refresh previous-install
    const differentPrimaryId = await runMixedInstallScenario({
      bridgeName,
      authenticateGateway,
      configs: [
        { id: 'gw-a', name: 'GW A', url: 'https://a.example', routeKind: 'direct', username: 'u-a', enabled: true },
        { id: 'gw-b', name: 'GW B', url: 'https://A.example:443/', routeKind: 'lan', username: 'u-b', fingerprint: '1', enabled: true },
        { id: 'gw-c', name: 'GW C', url: 'https://a.example', routeKind: 'lan', username: 'u-c', fingerprint: '2', enabled: true },
      ],
      authStatusByUsername: {
        'u-a': { status: 200, installId: 'new-install' },
        'u-b': { status: 200, installId: 'previous-install' },
        'u-c': { status: 200, installId: 'previous-install' },
      },
      expectedInstallIdById: {
        'gw-a': 'new-install',
        'gw-b': 'previous-install',
        'gw-c': 'previous-install',
      },
      slicesById: sameOriginCloneSlices,
    });
    assert.equal(differentPrimaryId.effectiveGatewayCount, 2, `${bridgeName}: different primary installId must not hide fp=2 same-origin clone`);
    assert.deepEqual(differentPrimaryId.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(differentPrimaryId.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(differentPrimaryId.collisions, [
      {
        kind: 'duplicate-gateway',
        installId: 'new-install',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
      {
        kind: 'clone-collision',
        installId: 'previous-install',
        primaryGatewayId: 'gw-b',
        collidingGatewayId: 'gw-c',
      },
    ]);
  }
});
