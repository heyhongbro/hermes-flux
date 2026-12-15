/**
 * Unified Single-Gateway & Multi-Gateway Pool Transitions Regression Suite
 * (packages/desktop/__tests__/unit/unified-single-gateway-pool-transitions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearRuntimeGatewaySecrets,
  GATEWAY_REGISTRY_STORAGE_KEY,
  loadGatewayConfigs,
  saveGatewayConfigs,
} from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import { createDesktopMultiGatewayWiring } from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { resetStateForZeroGateways } from '../../dist/renderer/services/settingsStorageHelpers.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';

async function flushMicrotasks(rounds = 24) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    storage: {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => {
        map.set(k, String(v));
      },
      removeItem: (k) => {
        map.delete(k);
      },
    },
  };
}

function installMockWebSocket(options = {}) {
  const sockets = [];
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.sent = [];
      this.closed = false;
      sockets.push(this);
      if (options.autoOpen !== false) {
        queueMicrotask(() => {
          if (this.closed) return;
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.();
        });
      }
    }

    send(raw) {
      const frame = JSON.parse(raw);
      this.sent.push(frame);
      if (frame.id == null) return;
      const reply = options.onRpc?.(this, frame);
      if (reply === 'drop') return;
      queueMicrotask(() => {
        if (this.closed) return;
        const result = reply !== undefined ? reply : { ok: true, pong: true };
        this.onmessage?.({
          data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }),
        });
      });
    }

    close(code = 1000, reason = 'closed') {
      if (this.closed) return;
      this.closed = true;
      this.readyState = MockWebSocket.CLOSED;
      this.onclose?.({ code, reason });
    }
  }
  MockWebSocket.CONNECTING = 0;
  MockWebSocket.OPEN = 1;
  MockWebSocket.CLOSING = 2;
  MockWebSocket.CLOSED = 3;
  globalThis.WebSocket = MockWebSocket;
  return sockets;
}

test('Topology matrix transitions: N=0 -> N=1 direct -> N=1 multi-route -> N=2 -> N=1 -> N=0 with anti-resurrection', async (tCtx) => {
  tCtx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  tCtx.after(() => tCtx.mock.timers.reset());
  const savedWs = globalThis.WebSocket;
  const savedLsDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  clearRuntimeGatewaySecrets();

  const { map: lsMap, storage } = createMemoryStorage({
    [GATEWAY_REGISTRY_STORAGE_KEY]: '[]',
    hermes_flux_gateway_url: 'http://stale-legacy.local:9119',
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  installMockWebSocket();

  let wiring;
  try {
    const state = createInitialState({ platform: 'windows' });
    assert.equal(state.gatewayCount, 0);
    assert.equal(state.connectionPhase, 'unconfigured');

    let nextInstallId = 'inst-primary';
    const desktopApi = {
      authenticateGateway: async (cfg) => ({
        ok: true,
        latency: 2,
        ticket: `tk-${cfg.url}`,
        installId: cfg.url.includes('19201') ? 'inst-secondary' : 'inst-primary',
      }),
    };

    wiring = createDesktopMultiGatewayWiring({
      getState: () => state,
      getDesktopApi: () => desktopApi,
      enableHeartbeat: false,
      render() {},
    });

    assert.equal(state.profilesPhase, 'loading');
    assert.equal(state.sessionsPhase, 'loading');
    assert.equal(state.messagesPhase, 'loading');
    await wiring.bootstrap();
    assert.equal(state.connectionPhase, 'unconfigured');
    assert.equal(state.profilesPhase, 'ready');
    assert.equal(state.sessionsPhase, 'ready');
    assert.equal(state.messagesPhase, 'ready');

    const gwCtrl = createSettingsGatewayController({
      getState: () => state,
      getGatewayConfigs: () => loadGatewayConfigs(),
      saveGatewayConfigs: (cfgs) => saveGatewayConfigs(cfgs),
      getGatewaySlot: (gwId) => wiring.runtime.getSlot(gwId),
      getHealthSummary: () => wiring.runtime.getHealthSummary(),
      getDesktopApi: () => desktopApi,
      testConnection: async () => ({ ok: true, latency: 2, installId: nextInstallId }),
      connect: async () => {
        await wiring.bootstrap();
      },
      disconnect: () => {
        wiring.runtime.disconnectAll(true);
      },
      syncConfiguredGateways: (opts) => wiring.syncConfiguredGateways(opts),
      connectGatewayInstance: (gwId) => wiring.coordinator.reconnectGateway(gwId),
      disconnectGatewayInstance: (gwId) => wiring.coordinator.disconnectGateway(gwId),
      render() {},
      t: (k) => k,
      bootLog: { warn() {} },
      showToast() {},
      runBusy: async (task) => {
        await task();
      },
    });

    // N=0 -> N=1 single direct
    const add1 = await gwCtrl.actions.onAddGateway({
      name: 'Alpha',
      url: 'http://127.0.0.1:19101',
      username: 'admin',
      password: 'pw1',
      profileName: 'default',
    });
    await flushMicrotasks();
    assert.equal(add1.ok, true);
    assert.equal(loadGatewayConfigs().length, 1);
    assert.equal(state.gatewayCount, 1);
    assert.equal(state.connectionPhase, 'connected');
    assert.equal(wiring.runtime.getSlot(add1.gatewayId)?.connected, true);

    // N=1 single direct -> N=1 multi-route (same installId merges 2nd endpoint)
    const add1Route2 = await gwCtrl.actions.onAddGateway({
      name: 'Alpha LAN',
      url: 'http://127.0.0.1:19102',
      username: 'admin',
      password: 'pw1',
      profileName: 'default',
    });
    await flushMicrotasks();
    assert.equal(add1Route2.ok, true);
    assert.equal(loadGatewayConfigs().length, 1);
    assert.equal(loadGatewayConfigs()[0].endpoints?.length, 2);
    assert.equal(state.gatewayCount, 1);
    assert.equal(state.connectionPhase, 'connected');

    // N=1 -> N=2 distinct gateways
    nextInstallId = 'inst-secondary';
    const add2 = await gwCtrl.actions.onAddGateway({
      name: 'Beta',
      url: 'http://127.0.0.1:19201',
      username: 'admin',
      password: 'pw2',
      profileName: 'default',
    });
    await flushMicrotasks();
    assert.equal(add2.ok, true);
    assert.equal(loadGatewayConfigs().length, 2);
    assert.equal(state.gatewayCount, 2);
    assert.equal(wiring.runtime.getHealthSummary().onlineCount, 2);

    // N=2 -> N=1
    const rem2 = await gwCtrl.actions.onRemoveGateway(add2.gatewayId);
    await flushMicrotasks();
    assert.equal(rem2.ok, true);
    assert.equal(loadGatewayConfigs().length, 1);
    assert.equal(state.gatewayCount, 1);
    assert.equal(state.connectionPhase, 'connected');

    // N=1 -> N=0 + anti-resurrection check on reload
    const rem1 = await gwCtrl.actions.onRemoveGateway(add1.gatewayId);
    await flushMicrotasks();
    assert.equal(rem1.ok, true);
    assert.equal(loadGatewayConfigs().length, 0);
    assert.equal(state.gatewayCount, 0);
    assert.equal(state.connectionPhase, 'unconfigured');
    assert.equal(state.profilesPhase, 'ready');
    assert.equal(state.sessionsPhase, 'ready');
    assert.equal(state.messagesPhase, 'ready');
    assert.equal(lsMap.get(GATEWAY_REGISTRY_STORAGE_KEY), '[]');
    assert.equal(lsMap.has('hermes_flux_gateway_url'), false);

    state.profilesPhase = 'loading';
    state.sessionsPhase = 'loading';
    state.messagesPhase = 'loading';
    resetStateForZeroGateways(state);
    assert.equal(state.profilesPhase, 'ready');
    assert.equal(state.sessionsPhase, 'ready');
    assert.equal(state.messagesPhase, 'ready');

    state.profilesPhase = 'loading';
    state.sessionsPhase = 'loading';
    state.messagesPhase = 'loading';
    await wiring.syncConfiguredGateways({ configs: [] });
    assert.equal(state.connectionPhase, 'unconfigured');
    assert.equal(state.profilesPhase, 'ready');
    assert.equal(state.sessionsPhase, 'ready');
    assert.equal(state.messagesPhase, 'ready');

    const reloadedState = createInitialState({ platform: 'windows' });
    assert.equal(loadGatewayConfigs().length, 0);
    assert.equal(reloadedState.gatewayCount, 0);
    assert.equal(reloadedState.connectionPhase, 'unconfigured');
  } finally {
    wiring?.runtime.dispose();
    clearRuntimeGatewaySecrets();
    globalThis.WebSocket = savedWs;
    if (savedLsDesc) Object.defineProperty(globalThis, 'localStorage', savedLsDesc);
    else delete globalThis.localStorage;
  }
});

test('Legacy upgrade migration: imports hermes_flux_gateway_url into pool and prevents resurrection after removal', async (tCtx) => {
  tCtx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  tCtx.after(() => tCtx.mock.timers.reset());
  const savedWs = globalThis.WebSocket;
  const savedLsDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  clearRuntimeGatewaySecrets();

  const { map: lsMap, storage } = createMemoryStorage({
    hermes_flux_gateway_url: 'http://127.0.0.1:18642',
    hermes_flux_username: 'legacy-user',
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  installMockWebSocket();

  let wiring;
  try {
    const state = createInitialState({ platform: 'windows' });
    assert.equal(state.gatewayCount, 1);
    assert.equal(state.gatewayUrl, 'http://127.0.0.1:18642');

    const desktopApi = {
      authenticateGateway: async () => ({ ok: true, latency: 3, ticket: 'tk-legacy-up' }),
    };
    wiring = createDesktopMultiGatewayWiring({
      getState: () => state,
      getDesktopApi: () => desktopApi,
      enableHeartbeat: false,
      render() {},
    });

    await wiring.bootstrap();
    await flushMicrotasks();
    assert.equal(state.connectionPhase, 'connected');
    assert.equal(wiring.runtime.getHealthSummary().totalCount, 1);

    const gwCtrl = createSettingsGatewayController({
      getState: () => state,
      getGatewayConfigs: () => loadGatewayConfigs(),
      saveGatewayConfigs: (cfgs) => saveGatewayConfigs(cfgs),
      getDesktopApi: () => desktopApi,
      testConnection: async () => ({ ok: true }),
      connect: async () => {},
      disconnect: () => wiring.runtime.disconnectAll(true),
      syncConfiguredGateways: (opts) => wiring.syncConfiguredGateways(opts),
      disconnectGatewayInstance: (gwId) => wiring.coordinator.disconnectGateway(gwId),
      render() {},
      t: (k) => k,
      bootLog: { warn() {} },
      showToast() {},
      runBusy: async (task) => {
        await task();
      },
    });

    await gwCtrl.actions.onRemoveGateway(loadGatewayConfigs()[0].id);
    await flushMicrotasks();
    assert.equal(state.connectionPhase, 'unconfigured');
    assert.equal(lsMap.has('hermes_flux_gateway_url'), false);

    const afterReload = createInitialState({ platform: 'windows' });
    assert.equal(afterReload.gatewayCount, 0);
    assert.equal(afterReload.connectionPhase, 'unconfigured');
  } finally {
    wiring?.runtime.dispose();
    clearRuntimeGatewaySecrets();
    globalThis.WebSocket = savedWs;
    if (savedLsDesc) Object.defineProperty(globalThis, 'localStorage', savedLsDesc);
    else delete globalThis.localStorage;
  }
});

test('N=1 cold-start backoff retry recovers and heartbeat health updates preserve optimistic slice edits', async (tCtx) => {
  tCtx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  tCtx.after(() => tCtx.mock.timers.reset());
  const savedWs = globalThis.WebSocket;
  const savedLsDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  clearRuntimeGatewaySecrets();

  const { storage } = createMemoryStorage({
    [GATEWAY_REGISTRY_STORAGE_KEY]: JSON.stringify([
      { id: '__default__', name: 'Solo', url: 'http://127.0.0.1:18642', enabled: true, routeKind: 'direct' },
    ]),
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  installMockWebSocket();

  let wiring;
  try {
    const state = createInitialState({ platform: 'windows' });
    let authCalls = 0;
    wiring = createDesktopMultiGatewayWiring({
      getState: () => state,
      getDesktopApi: () => ({
        authenticateGateway: async () => {
          authCalls += 1;
          if (authCalls === 1) {
            return { ok: false, latency: 1, message: 'ECONNREFUSED', authError: false };
          }
          return { ok: true, latency: 4, ticket: 'tk-recovered' };
        },
      }),
      enableHeartbeat: false,
      render() {},
    });

    await wiring.bootstrap();
    await flushMicrotasks();
    assert.equal(authCalls, 1);
    assert.equal(state.connectionPhase, 'reconnecting');
    assert.equal(state.profilesPhase, 'ready');
    assert.equal(state.sessionsPhase, 'ready');
    assert.equal(state.messagesPhase, 'ready');

    tCtx.mock.timers.tick(1100);
    await flushMicrotasks();
    assert.equal(authCalls, 2);
    assert.equal(state.connectionPhase, 'connected');

    // Seed initial slice & perform optimistic rename via mutateSlotSlice
    wiring.runtime.setSlotSlice('__default__', {
      sessions: [{ id: 'sess-opt', title: 'Initial Title', botName: 'default', preview: '', timestamp: 100 }],
    });
    wiring.coordinator.syncSlicesToState();
    assert.equal(state.sessions[0]?.title, 'Initial Title');

    const prevSessionsRef = state.sessions;
    wiring.coordinator.mutateSlotSlice('__default__', (prev) => ({
      sessions: prev.sessions.map((s) => (s.id === 'sess-opt' ? { ...s, title: 'Optimistic Renamed' } : s)),
    }));
    const renamedSessionsRef = state.sessions;
    assert.notEqual(renamedSessionsRef, prevSessionsRef);
    assert.equal(state.sessions[0]?.title, 'Optimistic Renamed');

    // Heartbeat health-only sync must preserve both optimistic title and object reference
    const slot = wiring.runtime.getSlot('__default__');
    slot.latencyMs = 19;
    wiring.coordinator.syncHealthToState();
    assert.equal(state.gatewayLatencyMs, 19);
    assert.equal(state.sessions, renamedSessionsRef);
    assert.equal(state.sessions[0]?.title, 'Optimistic Renamed');
  } finally {
    wiring?.runtime.dispose();
    clearRuntimeGatewaySecrets();
    globalThis.WebSocket = savedWs;
    if (savedLsDesc) Object.defineProperty(globalThis, 'localStorage', savedLsDesc);
    else delete globalThis.localStorage;
  }
});
