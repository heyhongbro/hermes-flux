/**
 * 全停用网关态文案与防误重连回归测试
 * (packages/desktop/__tests__/unit/all-gateways-disabled.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GatewayConnectionPool,
  resolveAggregateConnectionMeta,
} from '@hermes-flux/core';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { GATEWAY_REGISTRY_STORAGE_KEY } from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import { createGatewayEventDispatcher } from '../../dist/renderer/gateway/gatewayEventDispatcher.mjs';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';

function makeLocalStorageStub(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
  };
}

test('resolveAggregateConnectionMeta: 全部网关停用返回 disabled，混用时忽略已停用槽位', () => {
  const allDisabled = resolveAggregateConnectionMeta({
    slots: [
      { gatewayId: 'gw-1', enabled: false, connected: false, status: 'offline', phase: 'offline' },
      { gatewayId: 'gw-2', enabled: false, connected: false, status: 'offline', phase: 'offline' },
    ],
    focusedGatewayId: 'gw-1',
  });
  assert.equal(allDisabled.phase, 'disabled');
  assert.equal(allDisabled.gatewayConnecting, false);
  assert.equal(allDisabled.authError, false);

  const mixed = resolveAggregateConnectionMeta({
    slots: [
      { gatewayId: 'gw-1', enabled: false, connected: false, status: 'offline', phase: 'offline' },
      { gatewayId: 'gw-2', enabled: true, connected: true, status: 'connected', phase: 'connected' },
    ],
    focusedGatewayId: 'gw-1',
  });
  assert.equal(mixed.phase, 'connected');
});

test('GatewayConnectionPool: connectGateway 与 reconnectGateway 拒绝连接 enabled=false 的槽位', async () => {
  let socketCreated = 0;
  const pool = new GatewayConnectionPool({
    socketFactory: () => {
      socketCreated += 1;
      throw new Error('should not open socket for disabled gateway');
    },
    resolveWsUrl: (cfg) => `ws://${cfg.url}`,
  });
  pool.addGateway({
    id: 'gw-disabled',
    name: 'Disabled GW',
    url: 'http://127.0.0.1:9119',
    profileName: 'default',
    routeKind: 'direct',
    enabled: false,
  });

  assert.equal(await pool.connectGateway('gw-disabled'), false);
  assert.equal(await pool.reconnectGateway('gw-disabled'), false);
  assert.equal(socketCreated, 0);
  pool.disconnectAll();
});

test('gatewayEventDispatcher: 全部网关停用时 connect 与 retryNow 不发起连接并保持 disabled 相位', async () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const stubStorage = makeLocalStorageStub({
    [GATEWAY_REGISTRY_STORAGE_KEY]: JSON.stringify([
      {
        id: 'gw-only',
        name: 'Only GW',
        url: 'http://127.0.0.1:19119',
        profileName: 'default',
        routeKind: 'direct',
        enabled: false,
      },
    ]),
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: stubStorage });
  try {
    const state = createInitialState({ platform: 'windows' });
    state.gatewayUrl = 'http://127.0.0.1:19119';
    state.connectionPhase = 'offline';

    let renders = 0;
    let client = null;
    const noop = () => {};
    const dispatcher = createGatewayEventDispatcher({
      getState: () => state,
      getGatewayClient: () => client,
      setGatewayClient: (c) => { client = c; },
      getCurrentTicket: () => undefined,
      setCurrentTicket: noop,
      getDesktopApi: () => undefined,
      getEffectiveUrl: (u) => (u || '').trim(),
      testConnection: async () => {
        throw new Error('should not probe/authenticate when all gateways are disabled');
      },
      completeEntityTurn: noop,
      getSessionHandleRegistry: () => ({ clear: noop, toStoredId: (x) => x }),
      getSessionMessagesCache: () => new Map(),
      getActiveRunningSessionIds: () => new Set(),
      getActiveRunningBotNames: () => new Set(),
      getActiveRunningGroupRoomIds: () => new Set(),
      getActiveUnreadSessionIds: () => new Set(),
      getActiveUnreadBotNames: () => new Set(),
      getActiveUnreadGroupRoomIds: () => new Set(),
      clearRunningTimersForGateway: noop,
      clearActiveStreamingState: noop,
      setTurnStartedSessionId: noop,
      toStoredSessionId: (id) => id,
      setMessageContent: noop,
      getTokenCoalescer: () => ({ append: noop, clear: noop, flush: noop, dropMessage: noop }),
      stopRunningToolTimers: noop,
      armTurnWatchdog: noop,
      disarmTurnWatchdog: noop,
      syncActiveGroupRuntime: noop,
      clearPresenceTerminal: noop,
      syncAgentPresence: noop,
      render: () => { renders += 1; },
      refreshActiveSession: async () => false,
      scheduleSessionCacheSave: noop,
      fetchProjects: async () => {},
      fetchProfiles: async () => {},
      fetchSessions: async () => {},
      fetchGroupRooms: async () => {},
      prefetchSlashCatalog: noop,
      fetchModelOptions: async () => {},
      stopProfileAutoRefresh: noop,
      applyColdStartFocus: async () => {},
      t: (k) => k,
    });

    await dispatcher.connect();
    assert.equal(state.connectionPhase, 'disabled');
    assert.equal(state.gatewayConnected, false);
    assert.equal(state.manualDisconnected, true);
    assert.equal(client, null);

    await dispatcher.retryNow();
    assert.equal(state.connectionPhase, 'disabled');
    assert.equal(state.gatewayConnected, false);
    assert.equal(state.manualDisconnected, true);
    assert.equal(client, null);
    assert.ok(renders >= 2);
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete globalThis.localStorage;
  }
});

test('onToggleGatewayEnabled: 停用最后一个网关切入 disabled，重新开启恢复连接', async () => {
  const state = createInitialState({ platform: 'windows' });
  state.gatewayUrl = 'http://127.0.0.1:18642';
  state.gatewayConnected = true;
  state.connectionPhase = 'connected';
  let configs = [
    {
      id: 'gw-1',
      name: 'Main',
      url: 'http://127.0.0.1:18642',
      profileName: 'default',
      routeKind: 'direct',
      enabled: true,
    },
  ];
  let connectedCalls = 0;

  const controller = createSettingsGatewayController({
    getState: () => state,
    getDesktopApi: () => undefined,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    getGatewayHealthSummary: () => state.gatewayHealthSummary,
    connect: async () => {
      connectedCalls += 1;
      state.gatewayConnected = true;
      state.connectionPhase = 'connected';
    },
    disconnect: () => {
      state.gatewayConnected = false;
      state.connectionPhase = 'offline';
    },
    testConnection: async () => ({ ok: true, message: 'ok', latency: 1 }),
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (fn) => { await fn(); },
    applyLegacyGatewayDraft: () => {},
  });

  await controller.actions.onToggleGatewayEnabled('gw-1', false);
  assert.equal(configs[0].enabled, false);
  assert.equal(state.connectionPhase, 'disabled');
  assert.equal(state.gatewayConnected, false);
  assert.equal(state.manualDisconnected, true);

  await controller.actions.onToggleGatewayEnabled('gw-1', true);
  assert.equal(configs[0].enabled, true);
  assert.equal(connectedCalls, 1);
  assert.equal(state.connectionPhase, 'connected');
  assert.equal(state.gatewayConnected, true);

  state.activeEntityGatewayOffline = true;
  state.profiles = [{ name: 'default', displayName: 'Default' }];
  const remRes = await controller.actions.onRemoveGateway('gw-1');
  assert.equal(remRes.ok, true);
  assert.equal(state.connectionPhase, 'unconfigured');
  assert.equal(state.activeEntityGatewayOffline, false);
  assert.deepEqual(state.profiles, []);
});
