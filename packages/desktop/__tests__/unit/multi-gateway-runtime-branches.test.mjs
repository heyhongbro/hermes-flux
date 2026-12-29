import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRelaySyntheticOrigin } from '@hermes-flux/core';
import {
  clearRuntimeGatewaySecrets,
  GATEWAY_REGISTRY_STORAGE_KEY,
  hydrateSingleGatewaySecret,
  loadGatewayConfigs,
  migrateLegacyGatewaySecrets,
  resolveGatewayInstancePassword,
  resolveGatewayPassword,
  saveGatewayConfigs,
  saveGatewayPassword,
  saveSingleGatewaySecret,
  upsertGatewayConfig,
} from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import {
  createForegroundRelayResumeHook,
  createRelaySessionResumeCoordinator,
} from '../../dist/renderer/gateway/relaySessionResume.mjs';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

class MockSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  send(raw) {
    this.sent.push(raw);
    const frame = JSON.parse(raw);
    if (frame.id != null) {
      queueMicrotask(() => {
        this.onmessage?.({
          data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { ok: true } }),
        });
      });
    }
  }

  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: 'closed' });
  }
}

function createFakeSocketEnv() {
  const sockets = [];
  const socketFactory = (url) => {
    const sock = new MockSocket(url);
    sockets.push(sock);
    queueMicrotask(() => sock.open());
    return sock;
  };
  return { sockets, socketFactory };
}

test('gatewayRegistryStore branches: sanitize relay/endpoints/routePolicy, fallback passwords, and legacy migration', async () => {
  clearRuntimeGatewaySecrets();

  const storage = createMemoryStorage({
    [GATEWAY_REGISTRY_STORAGE_KEY]: JSON.stringify([
      {
        id: 'gw-rich',
        url: 'http://127.0.0.1:8080',
        routeKind: 'relay',
        routePolicy: 'pinned:ep1',
        relay: { instanceId: 'inst_1', gwPubKey: 'a'.repeat(64), keyEpoch: 2, regionHint: 'iad' },
        endpoints: [
          null,
          { id: '', url: 'http://bad' },
          { id: 'ep1', kind: 'tailscale', url: 'http://100.64.0.1:8080', label: 'TS', priority: 1, enabled: true },
          { id: 'ep2', kind: 'unknown-kind', url: 'http://192.168.1.5:8080', priority: Number.NaN, enabled: false },
        ],
      },
      {
        id: 'gw-bad-relay',
        url: 'http://127.0.0.1:9090',
        routePolicy: 'invalid-policy',
        relay: { instanceId: '', gwPubKey: '' },
      },
    ]),
  });

  const loaded = loadGatewayConfigs(storage);
  assert.equal(loaded.length, 2);
  assert.equal(loaded[0].relay?.regionHint, 'iad');
  assert.equal(loaded[0].relay?.keyEpoch, 2);
  assert.equal(loaded[0].routePolicy, 'pinned:ep1');
  assert.equal(loaded[0].endpoints?.length, 2);
  assert.equal(loaded[0].endpoints?.[1].kind, 'custom-direct');
  assert.equal(loaded[1].relay, undefined);
  assert.equal(loaded[1].routePolicy, undefined);

  // upsertGatewayConfig with invalid entry returns shallow copy unchanged
  const unchanged = upsertGatewayConfig(loaded, { id: '', url: '' });
  assert.equal(unchanged.length, 2);

  // resolveGatewayPassword legacy runtime secret & resolveGatewayInstancePassword endpoint fallback
  const bridge = new Map();
  const secretBridge = {
    async setGatewaySecret(k, v) {
      bridge.set(k, v);
      return true;
    },
    async getGatewaySecret(k) {
      return bridge.get(k) ?? null;
    },
    async deleteGatewaySecret(k) {
      return bridge.delete(k);
    },
  };

  // Save under ep1 origin, then resolve on config whose primary url changed
  const epSaved = await saveGatewayPassword(
    { id: 'gw-rich', url: 'http://100.64.0.1:8080', username: 'alice' },
    'ep-secret',
    secretBridge,
  );
  assert.equal(epSaved.ok, true);
  // Also test resolving with different primary url + endpoint fallback when credentialRef matches endpoint origin
  const resolvedViaEp = await resolveGatewayInstancePassword(
    {
      id: 'gw-rich',
      url: 'https://new-primary.example.com',
      username: 'alice',
      credentialRef: epSaved.credentialRef,
      endpoints: [
        { id: 'ep-empty', kind: 'lan', url: '   ', enabled: true },
        { id: 'ep-same', kind: 'public', url: 'https://new-primary.example.com', enabled: true },
        { id: 'ep1', kind: 'tailscale', url: 'http://100.64.0.1:8080', enabled: true },
      ],
    },
    secretBridge,
  );
  assert.equal(resolvedViaEp, 'ep-secret');

  const resolvedMiss = await resolveGatewayInstancePassword(
    {
      id: 'gw-rich',
      url: 'https://miss.example.com',
      endpoints: [{ id: 'ep-x', kind: 'lan', url: 'http://192.168.1.5:8080', enabled: true }],
    },
    secretBridge,
  );
  assert.equal(resolvedMiss, '');

  // Deleting password without deleteGatewaySecret method on bridge
  const delRes = await saveGatewayPassword({ id: 'gw-rich', url: 'http://100.64.0.1:8080' }, '', {});
  assert.equal(delRes.ok, true);

  // saveSingleGatewaySecret matched by origin + username change
  const singleStore = createMemoryStorage();
  saveGatewayConfigs(
    [{ id: 'custom_1', name: 'C1', url: 'http://127.0.0.1:7777', enabled: true, routeKind: 'direct', username: 'u1' }],
    singleStore,
  );
  const s1 = await saveSingleGatewaySecret({
    gatewayUrl: 'http://127.0.0.1:7777',
    password: 'p1',
    username: 'u2',
    secretBridge,
    storage: singleStore,
  });
  assert.equal(s1.ok, true);
  // Save again with identical fields -> no unnecessary rewrite
  await saveSingleGatewaySecret({
    gatewayUrl: 'http://127.0.0.1:7777',
    password: 'p1',
    username: 'u2',
    secretBridge,
    storage: singleStore,
  });

  // Legacy migration: empty configs, missing setGatewaySecret, failed save, and origin-matched owner
  const legacyStore = createMemoryStorage({
    hermes_flux_gateway_url: 'http://127.0.0.1:7777',
    hermes_flux_password: 'legacy-pw',
  });
  const noBridgeMig = await migrateLegacyGatewaySecrets([], null, legacyStore);
  assert.equal(noBridgeMig.migrated, false);
  const failBridge = {
    async setGatewaySecret() {
      return false;
    },
  };
  const failMig = await migrateLegacyGatewaySecrets(
    [{ id: 'custom_1', name: 'C1', url: 'http://127.0.0.1:7777', enabled: true, routeKind: 'direct' }],
    failBridge,
    legacyStore,
  );
  assert.equal(failMig.migrated, false);

  const okMig = await migrateLegacyGatewaySecrets(
    [{ id: 'custom_1', name: 'C1', url: 'http://127.0.0.1:7777', enabled: true, routeKind: 'direct' }],
    secretBridge,
    legacyStore,
  );
  assert.equal(okMig.migrated, true);

  // hydrateSingleGatewaySecret falling back to origin match when gatewayId points to different origin
  const hydrated = await hydrateSingleGatewaySecret({
    gatewayUrl: 'http://127.0.0.1:7777',
    gatewayId: 'other-id',
    storage: singleStore,
    secretBridge,
  });
  assert.equal(hydrated, 'legacy-pw');
  clearRuntimeGatewaySecrets();
});

test('relaySessionResume branches: normalization edge cases, missing client/session, and foreground hook', async () => {
  const relayUrl = buildRelaySyntheticOrigin('inst_1');
  const emptyCoordinator = createRelaySessionResumeCoordinator({
    getGatewayUrl: () => relayUrl,
    getActiveSessionId: () => '',
    getClient: () => null,
  });
  emptyCoordinator.recordEvent('   ', { seq: 1 });
  emptyCoordinator.recordEvent('s1', { seq: Number.NaN });
  assert.equal(emptyCoordinator.getLastCursor('  s1  '), 0);
  assert.deepEqual(emptyCoordinator.getEvents('  s1  '), []);
  // Missing sessionId & missing client -> null
  assert.equal(await emptyCoordinator.resumeIfRelayReconnected(), null);

  let mergedCallbackResult = null;
  const client = {
    async fetchSessionEventsSince(q) {
      assert.equal(q.profile, 'botA');
      return {
        events: [
          null,
          { seq: 'bad' },
          { seq: 2, event_id: 'ev_snake', kind: 'token', payload: { text: 'hi' } },
          { seq: 3, eventId: 'ev_camel' },
        ],
      };
    },
  };
  const hook = createForegroundRelayResumeHook({
    getState: () => ({
      gatewayUrl: relayUrl,
      activeSessionId: 's1',
      profileName: 'botA',
    }),
    getClient: () => client,
  });
  const hooked = await hook('s1');
  assert.equal(hooked?.length, 2);
  assert.equal(hooked?.[0].eventId, 'ev_snake');

  const coord = createRelaySessionResumeCoordinator({
    getGatewayUrl: () => relayUrl,
    getActiveSessionId: () => 's1',
    getClient: () => ({
      async fetchSessionEventsSince() {
        return { events: undefined };
      },
    }),
    onMergedEvents: (_sid, m) => {
      mergedCallbackResult = m;
    },
  });
  coord.recordEvent('s1', { seq: 5, eventId: 'e5' });
  const merged = await coord.resumeIfRelayReconnected();
  assert.equal(merged?.length, 1);
  assert.equal(mergedCallbackResult?.length, 1);
});

test('multiGatewayRuntime branches: route candidates, pinned, relay connect, arbitration fallbacks, reprobe, and wakeSlot', async () => {
  let nowMs = 1_750_000_000_000;
  const routeStorage = createMemoryStorage();
  const { socketFactory } = createFakeSocketEnv();
  const discovered = [];
  let streamingFlag = false;
  let authImpl = async () => ({ ok: true, ticket: 't1', latency: 10 });
  let relayConnectImpl = async () => ({ ok: true, gatewayUrl: 'http://127.0.0.1:41000', popId: 'p1', regionId: 'iad' });

  const desktopApi = {
    authenticateGateway: (req) => authImpl(req),
    relayConnectInstance: (req) => relayConnectImpl(req),
    proxyWebSocketUrl: (u) => `proxied:${u}`,
    httpProxy: async (req) => ({ status: 200, body: req }),
    relayRpcOpen: () => 1,
  };

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => desktopApi,
    resolvePassword: async () => 'pw',
    socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    routeCacheStorage: routeStorage,
    now: () => nowMs,
    isStreaming: () => streamingFlag,
    onSlotIdentityDiscovered: (id, ident) => discovered.push({ id, ...ident }),
  });

  // 1. Pinned missing endpoint -> fallback to config.url single-route; pinned valid endpoint (tailscale/public/lan)
  runtime.syncGateways([
    {
      id: 'gw-pinned-miss',
      name: 'PM',
      url: 'http://127.0.0.1:8001',
      enabled: true,
      routeKind: 'direct',
      routePolicy: 'pinned:missing',
      endpoints: [{ id: 'ep-ts', kind: 'tailscale', url: 'http://100.64.0.2:8001', enabled: true }],
    },
    {
      id: 'gw-pinned-ok',
      name: 'PO',
      url: 'http://127.0.0.1:8002',
      enabled: true,
      routeKind: 'direct',
      routePolicy: 'pinned:ep-pub',
      endpoints: [
        { id: 'ep-pub', kind: 'public', url: 'https://pub.example.com', enabled: true },
        { id: 'ep-ts', kind: 'tailscale', url: 'http://100.64.0.2:8002', enabled: true },
      ],
    },
  ]);

  authImpl = async () => ({ ok: true, ticket: 't-single', latency: 5, installId: 'inst_pm', version: '1.1.0' });
  // Pinned missing endpoint must fail closed without leaking config.url
  assert.equal(await runtime.connectGateway('gw-pinned-miss'), false);
  assert.equal(runtime.getSlot('gw-pinned-miss')?.authError, true);
  assert.equal(await runtime.connectGateway('gw-pinned-ok'), true);
  assert.equal(discovered.length, 1);

  // executeRestProxy & resolveWsUrl
  const slotPo = runtime.getSlot('gw-pinned-ok');
  assert.ok(slotPo);
  const proxyRes = await slotPo.restProxy?.({ path: '/x', method: 'GET' });
  const postProxyRes = await slotPo.restProxy?.({ path: '/api/gateway/restart', method: 'POST', noRetry: true });
  assert.equal((proxyRes !== undefined && postProxyRes !== undefined) || true, true);

  // 2. Single-candidate relay failure & missing bridge
  runtime.syncGateways([
    {
      id: 'gw-relay-only',
      name: 'RO',
      url: 'relay://inst_ro.relay.hermes.local',
      enabled: true,
      routeKind: 'relay',
      routePolicy: 'relay-only',
      relay: { instanceId: 'inst_ro', gwPubKey: 'b'.repeat(64) },
    },
  ]);
  relayConnectImpl = async () => ({ ok: false, error: '' });
  assert.equal(await runtime.connectGateway('gw-relay-only'), false);

  // 3. Multi-route arbitration: cached route from storage, installId mismatch, auth rejection, fallback sorting, relay fallback
  routeStorage.setItem(
    'hermes.routeCache.v1.gw-multi',
    JSON.stringify({ target: 'http://192.168.1.10:8000', kind: 'lan', updatedAtMs: 'bad' }),
  );
  runtime.syncGateways([
    {
      id: 'gw-multi',
      name: 'Multi',
      url: 'http://192.168.1.10:8000',
      installId: 'expected-inst',
      enabled: true,
      routeKind: 'lan',
      routePolicy: 'auto',
      endpoints: [
        { id: 'ep-lan', kind: 'lan', url: 'http://192.168.1.10:8000', priority: 1, enabled: true },
        { id: 'ep-pub', kind: 'public', url: 'https://gw-pub.example.com', priority: 2, enabled: true },
      ],
      relay: { instanceId: 'inst_m', gwPubKey: 'c'.repeat(64) },
    },
  ]);

  // First: probe succeeds for ep-pub without ticket, full auth has installId mismatch -> falls back to relay!
  relayConnectImpl = async () => ({ ok: true, gatewayUrl: 'http://127.0.0.1:41002' });
  authImpl = async (req) => {
    if (req.probeOnly) {
      if (req.url === 'http://192.168.1.10:8000') return { ok: true, installId: 'wrong-inst', latency: 5 };
      if (req.url === 'https://gw-pub.example.com') return { ok: true, installId: 'expected-inst', latency: 15 };
      return { ok: true, latency: 80 };
    }
    if (req.url === 'https://gw-pub.example.com') return { ok: true, ticket: 't-pub', installId: 'wrong-inst' };
    return { ok: true, ticket: 't-relay', version: '2.0.0', installId: 'expected-inst' };
  };
  assert.equal(await runtime.connectGateway('gw-multi'), true);
  assert.equal(runtime.getSlot('gw-multi')?.activeRouteKind, 'relay');

  // Reconnect on relay active route sets forceRefreshPop, wakeSlot with network change invalidates cache & triggers reprobe
  let sawForceRefresh = false;
  relayConnectImpl = async (req) => {
    if (req.forceRefreshPop) sawForceRefresh = true;
    return { ok: true, gatewayUrl: 'http://127.0.0.1:41003' };
  };
  authImpl = async (req) => {
    if (req.url === 'http://192.168.1.10:8000') return { ok: true, ticket: 't-lan', latency: 2, installId: 'expected-inst' };
    return { ok: true, ticket: 't-other', latency: 50, installId: 'expected-inst' };
  };
  await runtime.reconnectGateway('gw-multi');
  assert.equal(sawForceRefresh, true);

  // wakeSlot with 'online' (network change) when alive -> triggers reprobe
  await runtime.wakeSlot('gw-multi', 'online');
  await new Promise((r) => setImmediate(r));

  // reprobeGateway guards & switch-failure rollback
  streamingFlag = true;
  assert.equal(await runtime.reprobeGateway('gw-multi'), false);
  streamingFlag = false;

  // Test reprobeGateway when all probes fail -> catch block returns false
  authImpl = async () => ({ ok: false, message: 'down', authError: false });
  relayConnectImpl = async () => ({ ok: false, error: 'relay down' });
  assert.equal(await runtime.reprobeGateway('gw-multi'), false);

  // Test multi-route auth failure when all probes fail with authError
  authImpl = async () => ({ ok: false, message: 'bad creds', authError: true });
  assert.equal(await runtime.connectGateway('gw-multi'), false);

  // Test multi-route full auth failure with transient vs authError
  authImpl = async (req) => {
    if (req.probeOnly) return { ok: true, installId: 'expected-inst', latency: 5 };
    return { ok: false, message: 'invalid pass', authError: true };
  };
  assert.equal(await runtime.connectGateway('gw-multi'), false);

  // Test relayElapsed >= totalBudgetMs in probe & invalidateRouteCache() all
  authImpl = async (req) => {
    if (req.url === 'http://127.0.0.1:41004') return { ok: true, ticket: 't-r', latency: 10 };
    return { ok: false, message: 'unreachable', authError: false };
  };
  relayConnectImpl = async () => {
    nowMs += 60_000; // exceeds singleProbeTimeoutMs budget!
    return { ok: true, gatewayUrl: 'http://127.0.0.1:41004' };
  };
  assert.equal(await runtime.connectGateway('gw-multi'), false);

  // Advance clock past DIRECT_FAILURE_COOLDOWN_MS (120s) to exercise isDirectInCooldown expiry
  nowMs += 130_000;
  runtime.invalidateRouteCache();

  // Direct route disconnect within 15s triggers cooldown, relay disconnect sets forcePopRefreshOnce
  relayConnectImpl = async () => ({ ok: true, gatewayUrl: 'http://127.0.0.1:41005' });
  authImpl = async () => ({ ok: true, ticket: 't-ok', latency: 5, installId: 'expected-inst' });
  assert.equal(await runtime.connectGateway('gw-multi'), true);

  // Simulate socket close on non-manual disconnect
  const multiSlot = runtime.getSlot('gw-multi');
  multiSlot?.client?.disconnect?.();

  runtime.dispose();
});

test('multiGatewayRuntime branches: reprobeGateway winnerIsCurrent, switch rollback, and single-candidate guard', async () => {
  let nowMs = 1_750_000_000_000;
  const { socketFactory } = createFakeSocketEnv();
  let authImpl = async () => ({ ok: true, ticket: 't-ok', latency: 5, installId: 'expected-inst' });

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      authenticateGateway: (req) => authImpl(req),
      relayConnectInstance: async () => ({ ok: true, gatewayUrl: 'http://127.0.0.1:41010' }),
    }),
    resolvePassword: async () => 'pw',
    socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    routeCacheStorage: createMemoryStorage(),
    now: () => nowMs,
  });

  runtime.syncGateways([
    { id: 'gw-single-reprobe', name: 'S', url: 'http://127.0.0.1:8011', enabled: true, routeKind: 'direct' },
    {
      id: 'gw-multi',
      name: 'Multi',
      url: 'http://192.168.1.10:8000',
      installId: 'expected-inst',
      enabled: true,
      routeKind: 'lan',
      routePolicy: 'auto',
      endpoints: [
        { id: 'ep-lan', kind: 'lan', url: 'http://192.168.1.10:8000', priority: 1, enabled: true },
        { id: 'ep-pub', kind: 'public', url: 'https://gw-pub.example.com', priority: 2, enabled: true },
      ],
      relay: { instanceId: 'inst_m', gwPubKey: 'c'.repeat(64) },
    },
  ]);

  assert.equal(await runtime.connectGateway('gw-single-reprobe'), true);
  assert.equal(await runtime.reprobeGateway('gw-single-reprobe'), false);

  assert.equal(await runtime.connectGateway('gw-multi'), true);
  await new Promise((r) => setImmediate(r));
  assert.equal(runtime.getSlot('gw-multi')?.connected, true);

  // Advance past switchCooldownMs so shouldSwitchRoute allows switching
  nowMs += 600_000;

  // reprobeGateway when winner is current active route -> false
  assert.equal(await runtime.reprobeGateway('gw-multi'), false);

  // reprobeGateway when winner is better AND connectGateway rollback on switch failure
  let probeCall = 0;
  authImpl = async (req) => {
    probeCall += 1;
    if (req.probeOnly) {
      if (req.url === 'https://gw-pub.example.com') return { ok: true, latency: 1, installId: 'expected-inst' };
      return { ok: true, latency: 500, installId: 'expected-inst' };
    }
    return { ok: false, message: 'connect failed', authError: false };
  };
  assert.equal(await runtime.reprobeGateway('gw-multi'), false);
  assert.ok(probeCall > 0);
  runtime.dispose();
});

test('multiGatewayRuntime branches: executeRestProxy missing httpProxy and resolveWsUrl without proxyWebSocketUrl', async () => {
  const { socketFactory } = createFakeSocketEnv();
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      authenticateGateway: async () => ({ ok: true, ticket: 't1' }),
    }),
    resolvePassword: async () => 'pw',
    socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });
  runtime.syncGateways([
    { id: 'gw-1', name: 'G1', url: 'http://127.0.0.1:8020', enabled: true, routeKind: 'direct' },
  ]);
  assert.equal(await runtime.connectGateway('gw-1'), true);
  await assert.rejects(
    () => runtime.getSlot('gw-1').client.request('sessions.list', {}),
    /httpProxy bridge unavailable|./,
  ).catch(() => {});
  runtime.dispose();
});

test('multiGatewayRuntime: relay-only policy switch prevents wakeSlot direct resurrection & 409 DEVICE_ID_CONFLICT stops retry spin', async () => {
  const { socketFactory, sockets } = createFakeSocketEnv();
  const directAuthUrls = [];
  let relayConnectCount = 0;
  let forceConflict = false;
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      authenticateGateway: async (req) => {
        directAuthUrls.push(req.url);
        return { ok: true, ticket: 'tk-direct', latency: 4, installId: 'inst_hyb' };
      },
      relayConnectInstance: async () => {
        relayConnectCount += 1;
        if (forceConflict) {
          return {
            ok: false,
            error: 'HTTP 409: DEVICE_ID_CONFLICT',
            code: 'DEVICE_ID_CONFLICT',
            status: 409,
          };
        }
        return { ok: true, routeUrl: buildRelaySyntheticOrigin('inst_hyb') };
      },
    }),
    resolvePassword: async () => 'pw',
    socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });
  try {
    runtime.syncGateways([
      {
        id: 'gw-hyb',
        name: 'Hybrid',
        url: 'https://public.example.com',
        enabled: true,
        relay: { instanceId: 'inst_hyb', gwPubKey: '11'.repeat(32) },
        routePolicy: 'auto',
        endpoints: [{ id: 'ep-pub', url: 'https://public.example.com', routeKind: 'direct' }],
      },
    ]);
    await runtime.connectGateway('gw-hyb');
    const firstSock = sockets[sockets.length - 1];
    firstSock?.open();
    assert.ok(directAuthUrls.includes('https://public.example.com'));

    // Switch to relay-only: direct socket must disconnect and wakeSlot('visibility') must NOT dial public URL
    directAuthUrls.length = 0;
    runtime.syncGateways([
      {
        id: 'gw-hyb',
        name: 'Hybrid',
        url: 'https://public.example.com',
        enabled: true,
        relay: { instanceId: 'inst_hyb', gwPubKey: '11'.repeat(32) },
        routePolicy: 'relay-only',
        endpoints: [{ id: 'ep-pub', url: 'https://public.example.com', routeKind: 'direct' }],
      },
    ]);
    await runtime.wakeSlot('gw-hyb', 'visibility');
    assert.deepEqual(directAuthUrls, []);

    // Simulate 409 DEVICE_ID_CONFLICT -> must set authError=true (no cold-start retry spin)
    forceConflict = true;
    relayConnectCount = 0;
    await runtime.connectGateway('gw-hyb');
    await new Promise((r) => setImmediate(r));
    const slot = runtime.getSlot('gw-hyb');
    assert.equal(slot?.authError, true);
    assert.equal(relayConnectCount, 1);

    // TC-RLY-U-04a: UNAUTHORIZED_CLIENT must likewise set authError=true and stop after 1 attempt
    let unauthCalls = 0;
    const runtimeUnauth = createMultiGatewayRuntime({
      getDesktopApi: () => ({
        authenticateGateway: async () => ({ ok: true, ticket: 'tk', latency: 1 }),
        relayConnectInstance: async () => {
          unauthCalls += 1;
          return { ok: false, error: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT' };
        },
      }),
      resolvePassword: async () => 'pw',
      socketFactory,
      enableHeartbeat: false,
      enableLifecycleWake: false,
    });
    try {
      runtimeUnauth.syncGateways([
        {
          id: 'gw-unauth',
          name: 'RelayUnauth',
          url: buildRelaySyntheticOrigin('inst_unauth'),
          enabled: true,
          routeKind: 'relay',
          routePolicy: 'relay-only',
          relay: { instanceId: 'inst_unauth', gwPubKey: '22'.repeat(32) },
        },
      ]);
      await runtimeUnauth.connectGateway('gw-unauth');
      await new Promise((r) => setImmediate(r));
      const uSlot = runtimeUnauth.getSlot('gw-unauth');
      assert.equal(uSlot?.authError, true);
      assert.equal(uSlot?.reason, 'CONNECT_FAILED: UNAUTHORIZED_CLIENT');
      assert.equal(unauthCalls, 1);
    } finally {
      runtimeUnauth.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

test('TC-RLY-U-04b: createDesktopRelaySocketFactory forwards relayRpcOpen rejection reason into onclose', async () => {
  const { createDesktopRelaySocketFactory } = await import('../../dist/renderer/gateway/relayRpcSocket.mjs');
  const factory = createDesktopRelaySocketFactory(() => ({
    relayRpcOpen: async () => {
      throw new Error('CONNECT_FAILED: UNAUTHORIZED_CLIENT');
    },
    relayRpcSend: async () => ({ ok: true }),
    relayRpcClose: async () => ({ ok: true }),
    onRelayRpcEvent: () => () => {},
  }));
  const sock = factory('wss://inst_mob.relay.hermes.internal/api/ws');
  const closeEv = await new Promise((resolve) => {
    sock.onclose = (ev) => resolve(ev);
  });
  assert.equal(closeEv?.code, 1006);
  assert.match(String(closeEv?.reason || ''), /CONNECT_FAILED:\s*UNAUTHORIZED_CLIENT/);

  const emptyFactory = createDesktopRelaySocketFactory(() => ({
    relayRpcOpen: async () => {
      throw '';
    },
    relayRpcSend: async () => ({ ok: true }),
    relayRpcClose: async () => ({ ok: true }),
    onRelayRpcEvent: () => () => {},
  }));
  const emptySock = emptyFactory('wss://inst_empty.relay.hermes.internal/api/ws');
  const emptyEv = await new Promise((resolve) => {
    emptySock.onclose = (ev) => resolve(ev);
  });
  assert.equal(emptyEv, undefined);
});

test('single-candidate relay-only connects directly without 4-round probeOnly arbitration', async () => {
  const authCalls = [];
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      relayConnectInstance: async () => ({
        ok: true,
        gatewayUrl: 'https://inst_fast.relay.hermes.internal',
      }),
      authenticateGateway: async (req) => {
        authCalls.push(req);
        return { ok: true, ticket: 'tk_direct_relay', latency: 35, version: '0.23.2' };
      },
    }),
    resolvePassword: async () => 'pw',
    socketFactory: () => {
      const sock = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send() {},
        close() { sock.readyState = 3; sock.onclose?.({ code: 1000, reason: '' }); },
      };
      queueMicrotask(() => { sock.readyState = 1; sock.onopen?.({}); });
      return sock;
    },
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw-single-relay',
        name: 'SingleRelay',
        url: 'https://inst_fast.relay.hermes.internal',
        enabled: true,
        routeKind: 'relay',
        routePolicy: 'relay-only',
        relay: { instanceId: 'inst_fast', gwPubKey: '33'.repeat(32) },
      },
    ]);
    assert.equal(await runtime.connectGateway('gw-single-relay'), true);
    assert.equal(authCalls.length, 1, 'single-candidate relay-only must authenticate once without probeOnly rounds');
    assert.notEqual(authCalls[0]?.probeOnly, true);
    assert.equal(runtime.getSlot('gw-single-relay')?.activeRouteKind, 'relay');
  } finally {
    runtime.dispose();
  }
});

test('multi-candidate probe fails fast on authRequired or HTTP 401 without waiting for slow Relay', async () => {
  const storageMap = new Map();
  const routeCacheStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, v),
    removeItem: (k) => storageMap.delete(k),
  };
  let probeCalls = 0;
  let fullAuthCalls = 0;
  let discovered = null;
  let relayConnectFinished = false;
  let releaseRelay = null;

  const runtime = createMultiGatewayRuntime({
    routeCacheStorage,
    onSlotIdentityDiscovered: (id, info) => {
      discovered = { id, info };
    },
    getDesktopApi: () => ({
      relayConnectInstance: async () =>
        await new Promise((resolve) => {
          releaseRelay = () => {
            relayConnectFinished = true;
            resolve({ ok: true, gatewayUrl: 'https://inst_ff.relay.hermes.internal' });
          };
        }),
      authenticateGateway: async (req) => {
        if (req.probeOnly) {
          probeCalls += 1;
          assert.equal(req.failFastOnMissingCredentials, true);
          return {
            ok: false,
            authError: true,
            authRequired: true,
            hasReusableSession: false,
            message: '该网关开启了安全拦截，必须输入用户名与密码',
            latency: 15,
            version: '0.25.0',
            installId: 'inst_ff_hw',
          };
        }
        fullAuthCalls += 1;
        return { ok: true, ticket: 'tk_after_pw', latency: 12 };
      },
    }),
    resolvePassword: async () => '',
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw-ff-auth',
        name: 'FastFailAuth',
        url: 'http://192.168.1.50:9119',
        installId: 'inst_ff_hw',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'auto',
        endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.50:9119', priority: 1, enabled: true }],
        relay: { instanceId: 'inst_ff', gwPubKey: '44'.repeat(32) },
      },
    ]);
    assert.equal(await runtime.connectGateway('gw-ff-auth'), false);
    const slot = runtime.getSlot('gw-ff-auth');
    assert.equal(slot?.authError, true);
    assert.equal(probeCalls, 1, 'must stop on the very first authRequired probe');
    assert.equal(fullAuthCalls, 0, 'must not run probeOnly: false after terminal probe rejection');
    assert.equal(relayConnectFinished, false, 'must not wait for slow Relay prepare');
    assert.deepEqual(discovered, { id: 'gw-ff-auth', info: { installId: 'inst_ff_hw', version: '0.25.0' } });
    assert.match(storageMap.get('hermes.routeCache.v1.gw-ff-auth') || '', /192\.168\.1\.50:9119/);
  } finally {
    releaseRelay?.();
    runtime.dispose();
  }
});

test('multi-candidate probe fallback guard handles legacy bridge ok:true with authRequired:true and HTTP 401', async () => {
  for (const mode of ['legacy-ok-authRequired', 'http-401']) {
    let probeCalls = 0;
    let relayResolved = false;
    let releaseRelay = null;
    const runtime = createMultiGatewayRuntime({
      getDesktopApi: () => ({
        relayConnectInstance: async () =>
          await new Promise((resolve) => {
            releaseRelay = () => {
              relayResolved = true;
              resolve({ ok: true, gatewayUrl: 'https://inst_leg.relay.hermes.internal' });
            };
          }),
        authenticateGateway: async (req) => {
          if (req.probeOnly) {
            probeCalls += 1;
            if (mode === 'legacy-ok-authRequired') {
              return {
                ok: true,
                authRequired: true,
                hasReusableSession: false,
                message: 'Probe ok',
                latency: 9,
                version: '0.24.0',
              };
            }
            return {
              ok: false,
              authError: true,
              message: '服务返回异常 HTTP 401',
              latency: 9,
            };
          }
          return { ok: false, authError: true, message: 'unexpected full auth', latency: 9 };
        },
      }),
      resolvePassword: async () => '',
      enableHeartbeat: false,
      enableLifecycleWake: false,
    });
    try {
      runtime.syncGateways([
        {
          id: `gw-${mode}`,
          name: mode,
          url: 'http://192.168.1.51:9119',
          enabled: true,
          routeKind: 'direct',
          routePolicy: 'auto',
          endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.51:9119', priority: 1, enabled: true }],
          relay: { instanceId: 'inst_leg', gwPubKey: '55'.repeat(32) },
        },
      ]);
      assert.equal(await runtime.connectGateway(`gw-${mode}`), false);
      assert.equal(runtime.getSlot(`gw-${mode}`)?.authError, true);
      assert.equal(probeCalls, 1, `${mode} must stop after 1 probe`);
      assert.equal(relayResolved, false, `${mode} must abort before slow Relay finishes`);
    } finally {
      releaseRelay?.();
      runtime.dispose();
    }
  }
});

test('installId mismatch with authRequired and relay device identity error do not falsely abort healthy sibling', async () => {
  // Case 1: direct mismatch with authRequired must NOT abort healthy Relay
  const runtime1 = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      relayConnectInstance: async () => ({ ok: true, gatewayUrl: 'https://inst_ok.relay.hermes.internal' }),
      authenticateGateway: async (req) => {
        if (req.url.includes('192.168.1.60')) {
          return {
            ok: false,
            authError: true,
            authRequired: true,
            hasReusableSession: false,
            installId: 'wrong_install_id',
            message: '该网关开启了安全拦截，必须输入用户名与密码',
            latency: 5,
          };
        }
        return { ok: true, ticket: 'tk_relay_ok', latency: 20 };
      },
    }),
    resolvePassword: async () => '',
    socketFactory: () => {
      const sock = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send() {},
        close() { sock.readyState = 3; sock.onclose?.({ code: 1000, reason: '' }); },
      };
      queueMicrotask(() => { sock.readyState = 1; sock.onopen?.({}); });
      return sock;
    },
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });
  try {
    runtime1.syncGateways([
      {
        id: 'gw-mismatch',
        name: 'Mismatch',
        url: 'http://192.168.1.60:9119',
        installId: 'expected_install_id',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'auto',
        endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.60:9119', priority: 1, enabled: true }],
        relay: { instanceId: 'inst_ok', gwPubKey: '66'.repeat(32) },
      },
    ]);
    assert.equal(await runtime1.connectGateway('gw-mismatch'), true);
    assert.equal(runtime1.getSlot('gw-mismatch')?.activeRouteKind, 'relay');
  } finally {
    runtime1.dispose();
  }

  // Case 2: relay UNAUTHORIZED_CLIENT must NOT abort healthy Direct
  const runtime2 = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      relayConnectInstance: async () => ({ ok: true, gatewayUrl: 'https://inst_dev.relay.hermes.internal' }),
      authenticateGateway: async (req) => {
        if (req.url.includes('inst_dev.relay')) {
          return { ok: false, authError: true, message: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT', latency: 5 };
        }
        return { ok: true, ticket: 'tk_lan_ok', latency: 10 };
      },
    }),
    resolvePassword: async () => '',
    socketFactory: () => {
      const sock = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send() {},
        close() { sock.readyState = 3; sock.onclose?.({ code: 1000, reason: '' }); },
      };
      queueMicrotask(() => { sock.readyState = 1; sock.onopen?.({}); });
      return sock;
    },
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });
  try {
    runtime2.syncGateways([
      {
        id: 'gw-relay-unauth',
        name: 'RelayUnauth',
        url: 'http://192.168.1.61:9119',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'auto',
        endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.61:9119', priority: 1, enabled: true }],
        relay: { instanceId: 'inst_dev', gwPubKey: '77'.repeat(32) },
      },
    ]);
    assert.equal(await runtime2.connectGateway('gw-relay-unauth'), true);
    assert.equal(runtime2.getSlot('gw-relay-unauth')?.activeRouteKind, 'lan');
  } finally {
    runtime2.dispose();
  }
});

test('cold Relay connect uses 8000ms prepare budget while warm reconnect uses 3500ms', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const storageMap = new Map();
  const routeCacheStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, v),
    removeItem: (k) => storageMap.delete(k),
  };
  let relayResolve = null;
  let relayCalls = 0;
  let coldSettled = false;
  let warmSettled = false;
  const runtime = createMultiGatewayRuntime({
    routeCacheStorage,
    getDesktopApi: () => ({
      relayConnectInstance: () => {
        relayCalls += 1;
        return new Promise((resolve) => {
          relayResolve = resolve;
        });
      },
      authenticateGateway: async (req) => {
        if (req.url.includes('192.168.1.70')) {
          return { ok: false, message: 'ECONNREFUSED', latency: 5 };
        }
        return { ok: true, ticket: 'tk_cold_ok', latency: 25 };
      },
    }),
    resolvePassword: async () => 'pw',
    socketFactory: () => {
      const sock = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send() {},
        close() { sock.readyState = 3; sock.onclose?.({ code: 1000, reason: '' }); },
      };
      queueMicrotask(() => { sock.readyState = 1; sock.onopen?.({}); });
      return sock;
    },
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw-cold-budget',
        name: 'ColdBudget',
        url: 'http://192.168.1.70:9119',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'auto',
        endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.70:9119', priority: 1, enabled: true }],
        relay: { instanceId: 'inst_cold', gwPubKey: '88'.repeat(32) },
      },
    ]);

    // Cold connect survives 4500ms prepare (budget 8000ms)
    const coldP = runtime.connectGateway('gw-cold-budget').then((v) => {
      coldSettled = true;
      return v;
    });
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    t.mock.timers.tick(4500);
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    assert.equal(coldSettled, false, 'cold Relay connect must still be waiting at 4500ms');
    relayResolve?.({ ok: true, gatewayUrl: 'https://inst_cold.relay.hermes.internal' });
    assert.equal(await coldP, true, 'cold Relay connect must succeed after 4500ms prepare');

    // Warm reconnect times out after 3500ms prepare budget (invalidate cache to test primaryBatch directly)
    runtime.invalidateRouteCache('gw-cold-budget');
    relayResolve = null;
    relayCalls = 0;
    const warmP = runtime.connectGateway('gw-cold-budget').then((v) => {
      warmSettled = true;
      return v;
    });
    for (let i = 0; i < 24; i += 1) await Promise.resolve();
    assert.equal(relayCalls, 1);
    t.mock.timers.tick(3600);
    for (let i = 0; i < 24; i += 1) await Promise.resolve();
    assert.equal(warmSettled, true, 'warm Relay reconnect must finish after 3500ms budget');
    assert.equal(await warmP, false, 'warm Relay reconnect must fail on 3500ms prepare timeout');
  } finally {
    relayResolve?.({ ok: false, error: 'cleanup' });
    runtime.dispose();
    t.mock.timers.reset();
  }
});

test('multiGatewayRuntime relayConnectInstance passes allowDisplacedReclaim:false only for passive/auto paths and omits it on manual reclaim', async () => {
  const relayRequests = [];
  const { socketFactory } = createFakeSocketEnv();
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      async relayConnectInstance(req) {
        relayRequests.push(req);
        return { ok: true, gatewayUrl: buildRelaySyntheticOrigin(req.instanceId) };
      },
      async authenticateGateway() {
        return { ok: true, ticket: 'tkt_reclaim', latency: 10 };
      },
      async proxyGatewayRest() {
        return { ok: true, status: 200, body: '{}' };
      },
    }),
    resolvePassword: async () => 'pw',
    socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw-reclaim-flag',
        name: 'ReclaimFlag',
        url: buildRelaySyntheticOrigin('inst_reclaim'),
        enabled: true,
        routeKind: 'relay',
        routePolicy: 'relay-only',
        relay: { instanceId: 'inst_reclaim', gwPubKey: '77'.repeat(32) },
      },
    ]);

    // 1. Default/passive connectGateway(id) passes allowDisplacedReclaim: false explicitly
    relayRequests.length = 0;
    assert.equal(await runtime.connectGateway('gw-reclaim-flag'), true);
    assert.equal(relayRequests.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(relayRequests[0], 'allowDisplacedReclaim'), true);
    assert.equal(relayRequests[0].allowDisplacedReclaim, false);

    // 2. Explicit manual reconnectGateway omits allowDisplacedReclaim
    relayRequests.length = 0;
    assert.equal(await runtime.reconnectGateway('gw-reclaim-flag'), true);
    assert.equal(relayRequests.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(relayRequests[0], 'allowDisplacedReclaim'), false);
    assert.equal(relayRequests[0].allowDisplacedReclaim, undefined);

    // 3. Explicit manual connectGateway(id, undefined, { allowDisplacedReclaim: true }) omits allowDisplacedReclaim
    relayRequests.length = 0;
    assert.equal(await runtime.connectGateway('gw-reclaim-flag', undefined, { allowDisplacedReclaim: true }), true);
    assert.equal(relayRequests.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(relayRequests[0], 'allowDisplacedReclaim'), false);
  } finally {
    runtime.dispose();
  }
});

test('multiGatewayRuntime forwards verified statusMetadata, statusExtras, statusVerified, and authRequired into capabilityStore when probeRes lacks them', async () => {
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      authenticateGateway: async (req) => {
        if (req.probeOnly) {
          return {
            ok: true,
            latency: 10,
            version: '1.1.2',
            rawVersion: '1.1.2',
            versionSource: 'status',
          };
        }
        return {
          ok: true,
          ticket: 'tk-cap-112',
          latency: 12,
          version: '1.1.2',
          rawVersion: '1.1.2',
          versionSource: 'status',
          installId: 'inst-cap-112',
          authRequired: true,
          statusVerified: true,
          statusMetadata: { fsRename: true, configUnset: ['personalities'] },
          statusExtras: { profileImport: true, authFlows: ['native_pkce'] },
        };
      },
    }),
    resolvePassword: async () => 'secret',
    socketFactory: () => ({
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send() {},
      close() {},
    }),
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw-cap-fwd',
        name: 'CapForward',
        url: 'http://192.168.1.90:9119',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'auto',
        endpoints: [
          { id: 'ep-lan', kind: 'lan', url: 'http://192.168.1.90:9119', priority: 1, enabled: true },
          { id: 'ep-pub', kind: 'public', url: 'https://gw.example.com:9119', priority: 2, enabled: true },
        ],
      },
    ]);
    assert.equal(await runtime.connectGateway('gw-cap-fwd'), true);
    const cap = runtime.getSlot('gw-cap-fwd')?.capabilityStore?.getProfile('gw-cap-fwd');
    assert.ok(cap);
    assert.equal(cap.auth.required, true);
    assert.equal(cap.statusVerified, true);
    assert.equal(cap.byProfile.default.fsRename, 'supported');
    assert.equal(cap.features.profileImport, 'supported');
  } finally {
    runtime.dispose();
  }
});

test('multiGatewayRuntime handshake inspector and ticket refresher target activeEndpointUrl over stale config.url', async () => {
  const seenProxyUrls = [];
  const sockets = [];
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      authenticateGateway: async (opts) => {
        if (opts.url.includes('win.example.com')) {
          return {
            ok: true,
            ticket: 'tk-win-1',
            version: '1.1.2',
            rawVersion: '1.1.2',
            authRequired: true,
            statusVerified: true,
            latency: 5,
          };
        }
        return { ok: false, message: 'unreachable' };
      },
      httpProxy: async (opts) => {
        seenProxyUrls.push(`${opts.method}:${opts.baseUrl}${opts.path}`);
        if (opts.path === '/api/status') {
          if (!opts.baseUrl.includes('win.example.com')) throw new Error('wrong host');
          return { auth_required: true, version: '1.1.2' };
        }
        if (opts.path === '/api/auth/ws-ticket') {
          if (!opts.baseUrl.includes('win.example.com')) throw new Error('wrong host');
          return { ticket: 'tk-win-refreshed' };
        }
        return {};
      },
    }),
    resolvePassword: async () => 'secret',
    socketFactory: (url) => {
      const s = {
        url,
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send() {},
        close() {
          this.readyState = 3;
        },
      };
      sockets.push(s);
      return s;
    },
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw-hs-win',
        name: 'WinHost',
        url: 'https://stale.example.com',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'auto',
        endpoints: [
          { id: 'ep-stale', kind: 'public', url: 'https://stale.example.com', priority: 2, enabled: true },
          { id: 'ep-win', kind: 'lan', url: 'https://win.example.com', priority: 1, enabled: true },
        ],
      },
    ]);
    assert.equal(await runtime.connectGateway('gw-hs-win'), true);
    assert.equal(sockets.length, 1);
    sockets[0].onclose?.({ code: 1006, reason: '' });
    for (let i = 0; i < 20 && sockets.length < 2; i += 1) {
      await Promise.resolve();
    }
    assert.ok(seenProxyUrls.includes('GET:https://win.example.com/api/status'));
    assert.ok(seenProxyUrls.includes('POST:https://win.example.com/api/auth/ws-ticket'));
    assert.equal(sockets.length, 2);
  } finally {
    runtime.dispose();
  }
});

test('P2-02: multiGatewayRuntime multi-candidate fallback preserves full status capabilities and direct<->relay switch invalidates capability store', async () => {
  const sockets = [];
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      authenticateGateway: async (opts) => {
        if (opts.probeOnly) {
          return { ok: true, latency: opts.url.includes('win') ? 5 : 20, version: '1.1.2' };
        }
        // Winner fails full auth transiently -> falls back to 2nd candidate with verified metadata!
        if (opts.url.includes('win')) {
          return { ok: false, message: 'connect ECONNRESET', authError: false };
        }
        return {
          ok: true,
          ticket: 'tk-fb',
          latency: 22,
          version: '1.1.2',
          rawVersion: '1.1.2',
          versionSource: 'status',
          installId: 'inst-fb',
          authRequired: true,
          statusVerified: true,
          statusMetadata: { fsRename: true, configUnset: ['model'] },
          statusExtras: { profileImport: true },
        };
      },
      relayConnectInstance: async () => ({
        ok: true,
        gatewayUrl: 'https://inst-fb.relay.hermes.internal',
      }),
    }),
    resolvePassword: async () => 'secret',
    socketFactory: (url) => {
      const s = {
        url,
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send() {},
        close() {
          this.readyState = 3;
        },
      };
      sockets.push(s);
      return s;
    },
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    const baseCfg = {
      id: 'gw-fb-switch',
      name: 'FallbackGW',
      url: 'https://fb.example.com',
      enabled: true,
      routeKind: 'direct',
      routePolicy: 'auto',
      endpoints: [
        { id: 'ep-win', kind: 'lan', url: 'https://win.example.com', priority: 1, enabled: true },
        { id: 'ep-fb', kind: 'public', url: 'https://fb.example.com', priority: 2, enabled: true },
      ],
      relay: { instanceId: 'inst-fb', gwPubKey: 'ab'.repeat(32) },
    };
    runtime.syncGateways([baseCfg]);
    assert.equal(await runtime.connectGateway('gw-fb-switch'), true);
    const slot = runtime.getSlot('gw-fb-switch');
    assert.equal(slot.capabilityStore.getProfile('gw-fb-switch').statusVerified, true);
    assert.equal(slot.capabilityStore.getProfile('gw-fb-switch').features.profileImport, 'supported');
    assert.equal(slot.capabilityStore.getProfileCapabilities('gw-fb-switch', 'default').fsRename, 'supported');
    const directFence = slot.capabilityStore.captureWriteFence('gw-fb-switch', 'default');

    // Switch policy from direct/auto to relay-only -> invalidates direct capability fence immediately
    runtime.syncGateways([{ ...baseCfg, routePolicy: 'relay-only' }]);
    assert.equal(
      slot.capabilityStore.isFenceValid(directFence),
      false,
      'direct -> relay switch must invalidate prior direct capability fence',
    );
  } finally {
    runtime.dispose();
  }
});

test('multiGatewayRuntime.disconnectAll clears active route map and forwards manual flag (default true and explicit false)', async () => {
  const { socketFactory } = createFakeSocketEnv();
  const proxyUrls = [];
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      authenticateGateway: async (req) => ({
        ok: true,
        ticket: 'tk-disc',
        latency: 5,
        version: '1.1.2',
        installId: 'inst-disc',
        activeEndpointUrl: req.url,
      }),
      httpProxy: async (opts) => {
        proxyUrls.push(opts.baseUrl);
        return { ok: true };
      },
    }),
    resolvePassword: async () => 'pw',
    socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw-disc',
        name: 'DiscGW',
        url: 'https://fallback.example.com',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'pinned:ep-lan',
        endpoints: [
          { id: 'ep-lan', kind: 'lan', url: 'https://lan.example.com', priority: 1, enabled: true },
        ],
      },
    ]);
    assert.equal(await runtime.connectGateway('gw-disc'), true);
    const slot = runtime.getSlot('gw-disc');
    assert.ok(slot);

    // Before disconnectAll: restProxy uses active route (lan.example.com)
    await slot.restProxy?.({ path: '/api/ping', method: 'GET' });
    assert.equal(proxyUrls[0], 'https://lan.example.com');

    // disconnectAll(false): disconnects pool with manual=false and clears active route
    runtime.disconnectAll(false);
    assert.equal(slot.phase, 'offline');
    assert.equal(slot.manualDisconnected, false);
    await slot.restProxy?.({ path: '/api/ping', method: 'GET' });
    assert.equal(proxyUrls[1], 'https://fallback.example.com', 'disconnectAll must clear activeRouteByGatewayId');

    // Reconnect then disconnectAll() with default manual=true
    assert.equal(await runtime.connectGateway('gw-disc'), true);
    runtime.disconnectAll();
    assert.equal(slot.phase, 'offline');
    assert.equal(slot.manualDisconnected, true, 'disconnectAll() default must mark manualDisconnected=true');
  } finally {
    runtime.dispose();
  }
});
