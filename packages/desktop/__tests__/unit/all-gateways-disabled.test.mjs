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
import {
  createAppBootstrapGatewayHandlers,
  createDesktopMultiGatewayWiring,
} from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';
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

test('pool + bootstrapHandlers: 全部网关停用时 connect 与 onWakeOrRetry 不发起连接并保持 disabled 相位', async () => {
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
  let wiring;
  try {
    const state = createInitialState({ platform: 'windows' });
    let renders = 0;
    let authCalls = 0;
    wiring = createDesktopMultiGatewayWiring({
      getState: () => state,
      getDesktopApi: () => ({
        authenticateGateway: async () => {
          authCalls += 1;
          return { ok: true, message: 'ok', latency: 1, ticket: 'tk' };
        },
      }),
      render: () => { renders += 1; },
    });
    const handlers = createAppBootstrapGatewayHandlers({
      multiGateway: wiring,
      syncOnResumeAlive: async () => {},
      onAllGatewaysDisabled: () => {
        state.connectionPhase = 'disabled';
        state.manualDisconnected = true;
        state.gatewayConnected = false;
        renders += 1;
      },
    });

    handlers.connect();
    assert.equal(state.connectionPhase, 'disabled');
    assert.equal(state.gatewayConnected, false);
    assert.equal(state.manualDisconnected, true);
    assert.equal(authCalls, 0);

    const wakeRes = await handlers.onWakeOrRetry('manual-retry');
    assert.equal(wakeRes, 'disconnected');
    assert.equal(state.connectionPhase, 'disabled');
    assert.equal(state.gatewayConnected, false);
    assert.equal(authCalls, 0);
    assert.ok(renders >= 1);
  } finally {
    wiring?.runtime.dispose();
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
