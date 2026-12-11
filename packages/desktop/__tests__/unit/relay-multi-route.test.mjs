/**
 * 多链路路由冷却、单次 POP 刷新与设置合并视图 L2 单元测试
 * (packages/desktop/__tests__/unit/relay-multi-route.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { buildSettingsGatewayItems } from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';

function createMockRpcSocket(onConnect) {
  let disposed = false;
  const sock = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(raw) {
      if (disposed) return;
      const msg = JSON.parse(raw);
      if (msg.method === 'connect') {
        queueMicrotask(() => {
          onConnect?.();
          sock.onmessage?.({
            data: JSON.stringify({
              type: 'res',
              id: msg.id,
              ok: true,
              payload: {
                protocol: 'canonical',
                gateway_version: '1.2.3',
                install_id: 'inst_multi_1',
              },
            }),
          });
        });
      }
    },
    close(code = 1000, reason = '') {
      if (disposed) return;
      disposed = true;
      sock.readyState = 3;
      sock.onclose?.({ code, reason });
    },
    triggerDrop(code = 1006, reason = 'drop') {
      if (disposed) return;
      disposed = true;
      sock.readyState = 3;
      sock.onclose?.({ code, reason });
    },
  };
  queueMicrotask(() => {
    if (disposed) return;
    sock.readyState = 1;
    sock.onopen?.({});
  });
  return sock;
}

test('L2: 直连失败进入 120s 冷却并自动切回中继，不反复震荡重探坏直连', async () => {
  const authCalls = [];
  const relayCalls = [];
  const sockets = [];
  let directShouldSucceed = true;
  let directLoginOk = false;

  const desktopApi = {
    relayConnectInstance: async (input) => {
      relayCalls.push(input);
      return { ok: true, gatewayUrl: 'https://inst-1.relay.hermes.internal' };
    },
    authenticateGateway: async (input) => {
      authCalls.push(input);
      if (input.url === 'https://fn.example.com:1519') {
        if (input.probeOnly) {
          return {
            ok: directShouldSucceed,
            latency: 18,
            installId: 'inst_multi_1',
            version: '1.2.3',
          };
        }
        return directLoginOk
          ? { ok: true, ticket: 'tkt_direct', latency: 20, installId: 'inst_multi_1', version: '1.2.3' }
          : { ok: false, message: 'HTTP 502 Bad Gateway', authError: false };
      }
      return { ok: true, ticket: 'tkt_relay', latency: 72, installId: 'inst_multi_1', version: '1.2.3' };
    },
  };

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => desktopApi,
    resolvePassword: async () => 'pass-123',
    enableHeartbeat: false,
    enableLifecycleWake: false,
    directRecoveryIntervalMs: 0,
    socketFactory: (url) => {
      const s = createMockRpcSocket();
      sockets.push({ url, sock: s });
      return s;
    },
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw_multi',
        name: 'fn',
        url: 'https://fn.example.com:1519',
        username: 'admin',
        profileName: 'default',
        installId: 'inst_multi_1',
        routePolicy: 'auto',
        endpoints: [
          { id: 'ep_pub', kind: 'public', url: 'https://fn.example.com:1519', enabled: true },
        ],
        relay: {
          instanceId: 'inst-1',
          gwPubKey: '11'.repeat(32),
        },
      },
    ]);

    const connected = await runtime.connectGateway('gw_multi');
    assert.equal(connected, true, '直连完整认证失败后必须平滑降级并连上中继');
    const summary1 = runtime.getHealthSummary();
    assert.equal(summary1.slots[0].activeRouteKind, 'relay');
    assert.equal(summary1.slots[0].activeEndpointUrl, 'https://inst-1.relay.hermes.internal');
    assert.equal(relayCalls.length, 1);

    // 紧接着手动再次重连：处于 120s 冷却期的坏直连 URL 不应再次参与抢占探测
    const authCountBeforeReconnect = authCalls.filter((c) => c.url === 'https://fn.example.com:1519').length;
    await runtime.connectGateway('gw_multi');
    const authCountAfterReconnect = authCalls.filter((c) => c.url === 'https://fn.example.com:1519').length;
    assert.equal(
      authCountAfterReconnect,
      authCountBeforeReconnect,
      '120s 冷却窗口内重连必须跳过近期失败的直连候选',
    );
  } finally {
    runtime.dispose();
  }
});

test('L2: 中继异常断线后仅下次重连携带 forceRefreshPop=true，且直连 15s 内闪断触发冷却', async () => {
  const relayCalls = [];
  const authCalls = [];
  const sockets = [];
  let allowDirect = true;

  const desktopApi = {
    relayConnectInstance: async (input) => {
      relayCalls.push(input);
      return { ok: true, gatewayUrl: 'https://inst-drop.relay.hermes.internal' };
    },
    authenticateGateway: async (input) => {
      authCalls.push(input);
      if (input.url === 'http://192.168.1.50:9119') {
        return allowDirect
          ? { ok: true, ticket: 'tkt_lan', latency: 4, installId: 'inst_drop_1', version: '1.2.3' }
          : { ok: false, message: 'connect ETIMEDOUT', authError: false };
      }
      return { ok: true, ticket: 'tkt_relay', latency: 65, installId: 'inst_drop_1', version: '1.2.3' };
    },
  };

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => desktopApi,
    resolvePassword: async () => 'pass-123',
    enableHeartbeat: false,
    enableLifecycleWake: false,
    directRecoveryIntervalMs: 0,
    socketFactory: (url) => {
      const s = createMockRpcSocket();
      sockets.push({ url, sock: s });
      return s;
    },
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw_drop',
        name: 'Studio',
        url: 'http://192.168.1.50:9119',
        username: 'admin',
        profileName: 'default',
        installId: 'inst_drop_1',
        routePolicy: 'auto',
        endpoints: [
          { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.50:9119', enabled: true },
        ],
        relay: {
          instanceId: 'inst-drop',
          gwPubKey: '22'.repeat(32),
        },
      },
    ]);

    // 1. 先经由 LAN 连上，然后在 15s 内意外断线 -> LAN 必须立即进入冷却
    assert.equal(await runtime.connectGateway('gw_drop'), true);
    assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'lan');
    sockets[0].sock.triggerDrop(1006, 'unstable_lan');

    // 下次重连跳过已冷却的 LAN 直接走 relay
    assert.equal(await runtime.connectGateway('gw_drop'), true);
    assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'relay');
    assert.equal(relayCalls[0].forceRefreshPop, undefined, '首次中继连接不强刷 POP');

    // 2. 在 relay 活跃链路意外断线 -> 下一次 relayConnectInstance 携带一次 forceRefreshPop: true，随后清除
    sockets[sockets.length - 1].sock.triggerDrop(1011, 'pop_gone');
    assert.equal(await runtime.reconnectGateway('gw_drop'), true);
    assert.equal(relayCalls[1].forceRefreshPop, true, '中继意外断线后的重连必须带单次 forceRefreshPop');

    assert.equal(await runtime.connectGateway('gw_drop'), true);
    assert.equal(relayCalls[2].forceRefreshPop, undefined, 'forceRefreshPop 消费一次后必须清空');
  } finally {
    runtime.dispose();
  }
});

test('L2: buildSettingsGatewayItems 精确透传 activeRouteKind、activeEndpointUrl 与 activePopRegion', () => {
  const items = buildSettingsGatewayItems({
    configs: [
      {
        id: 'gw_merged',
        name: 'fn',
        url: 'https://fn.hermesflux.com:1519',
        username: 'admin',
        profileName: 'default',
        installId: 'inst_m1',
        routeKind: 'relay',
        endpoints: [{ id: 'ep1', kind: 'public', url: 'https://fn.hermesflux.com:1519', enabled: true }],
        relay: { instanceId: 'relay_m1', gwPubKey: '33'.repeat(32) },
      },
    ],
    state: {
      gatewayConnected: true,
      gatewayConnecting: false,
      connectionAuthError: false,
      gatewayLatencyMs: 22,
      password: 'secret',
      profileName: 'default',
    },
    health: {
      totalCount: 1,
      connectedCount: 1,
      connectingCount: 0,
      authErrorCount: 0,
      offlineCount: 0,
      disabledCount: 0,
      slots: [
        {
          gatewayId: 'gw_merged',
          connected: true,
          connecting: false,
          authError: false,
          enabled: true,
          status: 'connected',
          routeKind: 'relay',
          activeRouteKind: 'direct',
          activeEndpointUrl: 'https://fn.hermesflux.com:1519',
          latencyMs: 22,
        },
      ],
    },
    relayInstances: [
      {
        instanceId: 'relay_m1',
        installId: 'inst_m1',
        hasRelay: true,
        activePopRegion: 'us-west',
        online: true,
        endpoints: [{ kind: 'public', url: 'https://fn.hermesflux.com:1519' }],
      },
    ],
  });

  assert.equal(items.length, 1);
  assert.equal(items[0].activeRouteKind, 'direct');
  assert.equal(items[0].activeEndpointUrl, 'https://fn.hermesflux.com:1519');
  assert.equal(items[0].hasRelay, true);
  assert.equal(items[0].activePopRegion, 'us-west');
  assert.equal(items[0].hasStoredPassword, true);
});

test('L2: createSettingsRelayController 安全处理缺失 devices 字段的云端直连实例', async () => {
  const state = createInitialState({ platform: 'windows' });
  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayGetAccountStatus: async () => ({
        loggedIn: true,
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        user: { userId: 'u1', email: 'u@example.com', displayName: 'U', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 0 },
        deviceId: 'dev_1',
        clientPubKeyHex: '11'.repeat(32),
        instances: [
          {
            instanceId: 'inst_no_dev',
            installId: 'install_no_dev',
            hostname: 'gw-nod',
            gwPubKeyHex: '',
            activePopId: null,
            activePopRegion: null,
            activePopHealthy: false,
            online: false,
            endpoints: [{ id: 'ep1', kind: 'public', url: 'https://gw.example.com', enabled: true }],
          },
        ],
        devices: [],
      }),
    }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    applyLegacyGatewayDraft: () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  await ctrl.ensureLoaded(true);
  const snap = ctrl.getSnapshot();
  assert.equal(snap.status, 'signed_in');
  assert.equal(snap.instances.length, 1);
  assert.equal(snap.instances[0].deviceCount, 0);
});

test('L2: 同时配置公网与局域网直连且均可达时，优先选中局域网并透传 activeEndpointUrl', async () => {
  const desktopApi = {
    authenticateGateway: async (input) => {
      if (input.url === 'http://192.168.1.50:9119') {
        return { ok: true, ticket: 'tkt_lan', latency: 3, installId: 'inst_dual_1', version: '1.2.3' };
      }
      return { ok: true, ticket: 'tkt_pub', latency: 12, installId: 'inst_dual_1', version: '1.2.3' };
    },
  };

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => desktopApi,
    resolvePassword: async () => 'pass-123',
    enableHeartbeat: false,
    enableLifecycleWake: false,
    directRecoveryIntervalMs: 0,
    socketFactory: () => createMockRpcSocket(),
  });

  try {
    const cfg = {
      id: 'gw_dual',
      name: 'fn',
      url: 'https://fn.hermesflux.com:1519',
      username: 'admin',
      profileName: 'default',
      installId: 'inst_dual_1',
      routePolicy: 'auto',
      endpoints: [
        { id: 'ep_pub', kind: 'public', url: 'https://fn.hermesflux.com:1519', enabled: true, priority: 0 },
        { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.50:9119', enabled: true, priority: 1 },
      ],
    };
    runtime.syncGateways([cfg]);
    assert.equal(await runtime.connectGateway('gw_dual'), true);
    const health = runtime.getHealthSummary();
    assert.equal(health.slots[0].activeRouteKind, 'lan');
    assert.equal(health.slots[0].activeEndpointUrl, 'http://192.168.1.50:9119');

    const items = buildSettingsGatewayItems({
      configs: [cfg],
      state: {
        gatewayConnected: true,
        gatewayConnecting: false,
        connectionAuthError: false,
        gatewayLatencyMs: 3,
        password: 'secret',
        profileName: 'default',
      },
      health,
    });
    assert.equal(items[0].activeRouteKind, 'lan');
    assert.equal(items[0].activeEndpointUrl, 'http://192.168.1.50:9119');
  } finally {
    runtime.dispose();
  }
});

test('L2: onRelayUpdateInstanceRoutes 修改路由后触发 syncConfiguredGateways 重连以切换到新局域网地址', async () => {
  const state = createInitialState({ platform: 'windows' });
  const syncCalls = [];
  let savedConfigs = [
    {
      id: 'relay_inst_1',
      name: 'fn',
      url: 'https://inst_1.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_1', gwPubKey: '11'.repeat(32) },
    },
  ];
  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayUpdateInstanceRoutes: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u1', email: 'u@example.com', displayName: 'U', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 0 },
          deviceId: 'dev_1',
          clientPubKeyHex: '11'.repeat(32),
          instances: [
            {
              instanceId: 'inst_1',
              installId: 'inst_1',
              hostname: 'fn',
              gwPubKeyHex: '11'.repeat(32),
              activePopId: 'pop-1',
              activePopRegion: 'cn-east',
              activePopHealthy: true,
              online: true,
              endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.50:9119', enabled: true }],
              routePolicy: 'auto',
            },
          ],
          devices: [],
        },
      }),
    }),
    getGatewayConfigs: () => savedConfigs,
    saveGatewayConfigs: (next) => { savedConfigs = [...next]; return { ok: true }; },
    syncConfiguredGateways: async (opts) => { syncCalls.push(opts); },
    applyLegacyGatewayDraft: () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  const res = await ctrl.actions.onRelayUpdateInstanceRoutes('inst_1', [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.50:9119', enabled: true }], 'auto');
  assert.equal(res.ok, true);
  assert.equal(syncCalls.length, 1);
  assert.deepEqual(syncCalls[0].connectIds, ['relay_inst_1']);
});
