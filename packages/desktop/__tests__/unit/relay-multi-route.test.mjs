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
      } else if (msg.method === 'ping') {
        queueMicrotask(() => {
          sock.onmessage?.({
            data: JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { pong: true },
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
    assert.ok(relayCalls.length >= 1);
    assert.equal(relayCalls.every((c) => c.forceRefreshPop === undefined), true, '未发生中继意外断线前不强刷 POP');

    // 2. 在 relay 活跃链路意外断线 -> 下一次 relayConnectInstance 携带一次 forceRefreshPop: true，随后清除
    const callsBeforeRelayDrop = relayCalls.length;
    sockets[sockets.length - 1].sock.triggerDrop(1011, 'pop_gone');
    assert.equal(await runtime.reconnectGateway('gw_drop'), true);
    assert.equal(relayCalls[callsBeforeRelayDrop]?.forceRefreshPop, true, '中继意外断线后的重连必须带单次 forceRefreshPop');

    const callsBeforeNormalReconnect = relayCalls.length;
    assert.equal(await runtime.connectGateway('gw_drop'), true);
    assert.equal(relayCalls[callsBeforeNormalReconnect]?.forceRefreshPop, undefined, 'forceRefreshPop 消费一次后必须清空');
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

test('L2: 路由缓存命中跳过全量探测，切网事件作废缓存并按实测延迟重选最优路（含 Relay 同池竞速）', async () => {
  const probeCounts = new Map();
  let lanLatency = 5;
  let relayLatency = 80;
  const cacheMap = new Map();
  const routeCacheStorage = {
    getItem: (k) => cacheMap.get(k) ?? null,
    setItem: (k, v) => cacheMap.set(k, v),
    removeItem: (k) => cacheMap.delete(k),
  };

  const desktopApi = {
    relayConnectInstance: async () => ({
      ok: true,
      gatewayUrl: 'https://inst-cache.relay.hermes.internal',
    }),
    authenticateGateway: async (input) => {
      probeCounts.set(input.url, (probeCounts.get(input.url) ?? 0) + 1);
      if (input.url === 'http://192.168.1.50:9119') {
        return {
          ok: true,
          ticket: input.probeOnly ? undefined : 'tkt_lan',
          latency: lanLatency,
          installId: 'inst_cache_1',
          version: '1.2.3',
        };
      }
      return {
        ok: true,
        ticket: input.probeOnly ? undefined : 'tkt_relay',
        latency: relayLatency,
        installId: 'inst_cache_1',
        version: '1.2.3',
      };
    },
  };

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => desktopApi,
    resolvePassword: async () => 'pass-123',
    enableHeartbeat: false,
    enableLifecycleWake: false,
    routeCacheStorage,
    socketFactory: () => createMockRpcSocket(),
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw_cache',
        name: 'Home',
        url: 'http://192.168.1.50:9119',
        username: 'admin',
        profileName: 'default',
        installId: 'inst_cache_1',
        routePolicy: 'auto',
        endpoints: [
          { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.50:9119', enabled: true },
        ],
        relay: {
          instanceId: 'inst-cache',
          gwPubKey: '44'.repeat(32),
        },
      },
    ]);

    // 1. 首次建连无缓存：同时探测 LAN (1+3 + 1 完整认证 = 5次) 和 Relay (1+3 = 4次)，LAN 胜出
    assert.equal(await runtime.connectGateway('gw_cache'), true);
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    assert.equal(runtime.getHealthSummary().slots[0].connected, true);
    assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'lan');
    assert.equal(probeCounts.get('http://192.168.1.50:9119'), 5);
    assert.equal(probeCounts.get('https://inst-cache.relay.hermes.internal'), 4);
    assert.ok(cacheMap.has('hermes.routeCache.v1.gw_cache'));

    // 2. 再次重连直接命中缓存快路径：只探测 LAN 1 次 + 完整认证 1 次，零冗余探测 Relay
    probeCounts.clear();
    assert.equal(await runtime.connectGateway('gw_cache'), true);
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    assert.equal(runtime.getHealthSummary().slots[0].connected, true);
    assert.equal(probeCounts.get('http://192.168.1.50:9119'), 2);
    assert.equal(probeCounts.get('https://inst-cache.relay.hermes.internal') ?? 0, 0);

    // 3. 切网后 LAN 变慢 (200ms) 而 Relay 更快 (12ms)：mobile-network-change 作废缓存并重测切到 Relay
    lanLatency = 200;
    relayLatency = 12;
    probeCounts.clear();
    await runtime.wakeSlot('gw_cache', 'mobile-network-change');
    // 等待异步 reprobe + 重连微任务结束
    for (let i = 0; i < 120; i += 1) {
      await Promise.resolve();
    }
    assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'relay');
  } finally {
    runtime.dispose();
  }
});

test('L2: 连续 3 次 >600ms 触发被动重测与防抖切线，全员高延迟进入退避不反复乱切', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  try {
    let pingRttMs = 700;
    let lanLatency = 700;
    let relayLatency = 20;
    let nowMs = 1_000_000;
    t.mock.timers.setTime(nowMs);

    const probeCounts = new Map();
    const cacheMap = new Map();
    const routeCacheStorage = {
      getItem: (k) => cacheMap.get(k) ?? null,
      setItem: (k, v) => cacheMap.set(k, v),
      removeItem: (k) => cacheMap.delete(k),
    };

    const socketFactory = () => {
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
              sock.onmessage?.({
                data: JSON.stringify({
                  type: 'res',
                  id: msg.id,
                  ok: true,
                  payload: { protocol: 'canonical', gateway_version: '1.2.3', install_id: 'inst_passive_1' },
                }),
              });
            });
          } else if (msg.method === 'ping') {
            nowMs += pingRttMs;
            t.mock.timers.setTime(nowMs);
            queueMicrotask(() => {
              sock.onmessage?.({
                data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }),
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
      };
      queueMicrotask(() => {
        if (disposed) return;
        sock.readyState = 1;
        sock.onopen?.({});
      });
      return sock;
    };

    const runtime = createMultiGatewayRuntime({
      now: () => nowMs,
      routeCacheStorage,
      enableHeartbeat: false,
      enableLifecycleWake: false,
      resolvePassword: async () => 'pass-123',
      socketFactory,
      getDesktopApi: () => ({
        relayConnectInstance: async () => ({
          ok: true,
          gatewayUrl: 'https://inst-passive.relay.hermes.internal',
        }),
        authenticateGateway: async (input) => {
          probeCounts.set(input.url, (probeCounts.get(input.url) ?? 0) + 1);
          const isLan = input.url === 'http://192.168.1.60:9119';
          return {
            ok: true,
            ticket: input.probeOnly ? undefined : isLan ? 'tkt_lan' : 'tkt_relay',
            latency: isLan ? lanLatency : relayLatency,
            installId: 'inst_passive_1',
            version: '1.2.3',
          };
        },
      }),
    });

    try {
      // 预先写入缓存指向 LAN，避免首连直接选中 Relay，方便模拟“连着 LAN 后网络恶化”
      cacheMap.set(
        'hermes.routeCache.v1.gw_passive',
        JSON.stringify({ target: 'http://192.168.1.60:9119', kind: 'lan', updatedAtMs: nowMs }),
      );
      runtime.syncGateways([
        {
          id: 'gw_passive',
          name: 'Studio',
          url: 'http://192.168.1.60:9119',
          username: 'admin',
          profileName: 'default',
          installId: 'inst_passive_1',
          routePolicy: 'auto',
          endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.60:9119', enabled: true }],
          relay: { instanceId: 'inst-passive', gwPubKey: '55'.repeat(32) },
        },
      ]);

      assert.equal(await runtime.connectGateway('gw_passive'), true);
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      assert.equal(runtime.getHealthSummary().slots[0].connected, true);
      assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'lan');

      // 连续 3 次 >600ms 在线心跳后，被动触发重测并切到更快的 Relay (20ms)
      probeCounts.clear();
      await runtime.wakeSlot('gw_passive', 'focus');
      await runtime.wakeSlot('gw_passive', 'focus');
      await runtime.wakeSlot('gw_passive', 'focus');
      for (let i = 0; i < 120; i += 1) await Promise.resolve();
      assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'relay');

      // 现在全员烂网（Relay 700ms，LAN 750ms），跨过 2m 切线冷却期触发重测后发现无更好线路，不切且进入退避
      nowMs += 130_000;
      t.mock.timers.setTime(nowMs);
      lanLatency = 750;
      relayLatency = 700;
      probeCounts.clear();
      await runtime.wakeSlot('gw_passive', 'focus');
      await runtime.wakeSlot('gw_passive', 'focus');
      await runtime.wakeSlot('gw_passive', 'focus');
      for (let i = 0; i < 120; i += 1) await Promise.resolve();
      const reprobeCountAfterAllBad = probeCounts.get('https://inst-passive.relay.hermes.internal') ?? 0;
      assert.ok(reprobeCountAfterAllBad >= 4, '连续 3 次 >600ms 应触发全员重测');
      assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'relay', '无明显更优路时不切换');

      // 退避期（2 分钟内）即使再来 3 次 >600ms，也不能重复触发主动重测
      probeCounts.clear();
      nowMs += 30_000;
      t.mock.timers.setTime(nowMs);
      await runtime.wakeSlot('gw_passive', 'focus');
      await runtime.wakeSlot('gw_passive', 'focus');
      await runtime.wakeSlot('gw_passive', 'focus');
      for (let i = 0; i < 60; i += 1) await Promise.resolve();
      assert.equal(probeCounts.get('https://inst-passive.relay.hermes.internal') ?? 0, 0, '全员烂网退避期不应反复空耗重测');
    } finally {
      runtime.dispose();
    }
  } finally {
    t.mock.timers.reset();
  }
});

test('L2: 损坏/抛错存储降级、3候选质量回退、heartbeat_error >=2/5丢包穿透退避与断连防复活', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.mock.timers.setTime(2_000_000);
  try {
    let streaming = false;
    let throwOnPingSend = false;
    let pingDelayMs = 0;
    let relayLatency = 20;
    let lanLatency = 250;
    let customLatency = 10;
    let customFullAuthFails = true;
    const probeCounts = new Map();
    const authFailOrder = [];

    // 1. 损坏 JSON 降级保护（含 throwingStorage fallback 验证）
    const corruptStorage = {
      getItem: () => '{not-valid-json',
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => { throw new Error('SecurityError'); },
    };

    let heldPromise = null;
    let resolveHeld = null;
    const socketFactory = () => {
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
              sock.onmessage?.({
                data: JSON.stringify({
                  type: 'res',
                  id: msg.id,
                  ok: true,
                  payload: { protocol: 'canonical', gateway_version: '1.2.3', install_id: 'inst_edge_1' },
                }),
              });
            });
          } else if (msg.method === 'ping') {
            if (throwOnPingSend) {
              throw new Error('EPIPE heartbeat send failed');
            }
            const deliver = () => {
              if (disposed) return;
              sock.onmessage?.({
                data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }),
              });
            };
            if (pingDelayMs > 0) {
              setTimeout(deliver, pingDelayMs);
            } else {
              queueMicrotask(deliver);
            }
          }
        },
        close(code = 1000, reason = '') {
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
    };

    const runtime = createMultiGatewayRuntime({
      now: () => Date.now(),
      routeCacheStorage: corruptStorage,
      enableHeartbeat: true,
      enableLifecycleWake: false,
      isStreaming: () => streaming,
      resolvePassword: async () => 'pw',
      socketFactory,
      getDesktopApi: () => ({
        relayConnectInstance: async () => ({
          ok: true,
          gatewayUrl: 'https://inst-edge.relay.hermes.internal',
        }),
        authenticateGateway: async (input) => {
          probeCounts.set(input.url, (probeCounts.get(input.url) ?? 0) + 1);
          if (heldPromise && input.url === 'http://192.168.1.70:9119') {
            return await heldPromise;
          }
          if (!input.probeOnly) {
            authFailOrder.push(input.url);
          }
          if (input.url === 'https://custom.example.com') {
            if (!input.probeOnly && customFullAuthFails) {
              return { ok: false, latency: 10, message: 'HTTP 502 Bad Gateway', authError: false };
            }
            return {
              ok: true,
              ticket: input.probeOnly ? undefined : 'tkt_custom',
              latency: customLatency,
              installId: 'inst_edge_1',
              version: '1.2.3',
            };
          }
          const isLan = input.url === 'http://192.168.1.70:9119';
          return {
            ok: true,
            ticket: input.probeOnly ? undefined : isLan ? 'tkt_lan' : 'tkt_relay',
            latency: isLan ? lanLatency : relayLatency,
            installId: 'inst_edge_1',
            version: '1.2.3',
          };
        },
      }),
    });

    try {
      assert.equal(await runtime.reprobeGateway('missing'), false);
      runtime.syncGateways([
        {
          id: 'gw_edge',
          name: 'Edge',
          url: 'https://custom.example.com',
          username: 'admin',
          profileName: 'default',
          installId: 'inst_edge_1',
          routePolicy: 'auto',
          endpoints: [
            { id: 'ep_custom', kind: 'custom-direct', url: 'https://custom.example.com', enabled: true },
            { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.70:9119', enabled: true },
          ],
          relay: { instanceId: 'inst-edge', gwPubKey: '66'.repeat(32) },
        },
      ]);

      // 3-candidate fallback ordering: custom (10ms) fails full auth -> falls back to Relay (20ms) before LAN (250ms)
      assert.equal(await runtime.connectGateway('gw_edge'), true);
      for (let i = 0; i < 16; i += 1) await Promise.resolve();
      assert.deepEqual(authFailOrder, ['https://custom.example.com', 'https://inst-edge.relay.hermes.internal']);
      assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'relay');

      // 2. 先进入 all-bad 2 分钟高延迟退避：custom 已在 120s 冷却中，将 Relay=700, LAN=750，连续 3x >600ms
      pingDelayMs = 700;
      relayLatency = 700;
      lanLatency = 750;
      for (let w = 0; w < 3; w += 1) {
        const wakeP = runtime.wakeSlot('gw_edge', 'focus');
        for (let i = 0; i < 8; i += 1) await Promise.resolve();
        t.mock.timers.tick(705);
        await wakeP;
      }
      for (let i = 0; i < 40; i += 1) await Promise.resolve();
      assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'relay');

      // 3. 在 2m 高延迟退避期内注入 >=2/5 heartbeat_error（穿透退避）触发 reprobeGateway 切至更快的 LAN (10ms)
      //    第一次 heartbeat_error (20s -> ws.send 抛错) 后看门狗 (10s) 触发重连，保留 monitor 窗口的 1 次失败；
      //    第二次 heartbeat_error (reconnect 后恢复 ping 并于 20s 触发) 达到 2/5 (>=40%) -> 触发 reprobe 并切至 LAN
      pingDelayMs = 0;
      throwOnPingSend = true;
      t.mock.timers.tick(20_000); // 心跳 #1 -> heartbeat_error (loss=1/5)
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
      throwOnPingSend = false;
      t.mock.timers.tick(12_000); // 看门狗超时重连回 relay
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      lanLatency = 10;
      throwOnPingSend = true;
      t.mock.timers.tick(20_000); // 心跳 #2 -> heartbeat_error (loss=2/5) -> bypasses high-RTT backoff -> reprobeGateway -> LAN
      throwOnPingSend = false;
      for (let i = 0; i < 60; i += 1) await Promise.resolve();
      assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'lan', '>=2/5 heartbeat_error 丢包必须穿透退避切至更优路线');

      // 4. 流式输出期间唤醒切网只清缓存不切线，退出流式后可重测；且手动 disconnect 后竞态完成不得复活重连
      streaming = true;
      relayLatency = 5;
      lanLatency = 200;
      probeCounts.clear();
      await runtime.wakeSlot('gw_edge', 'mobile-network-change');
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
      assert.equal(probeCounts.size, 0, 'isStreaming 时切网不得抢行切线');
      streaming = false;

      // 5. 并发 reprobe + manualDisconnected 竞态防护：探测未返回前用户手动断开，返回后绝不可复活连回
      t.mock.timers.tick(130_000);
      heldPromise = new Promise((resolve) => { resolveHeld = resolve; });
      const inFlightReprobe = runtime.reprobeGateway('gw_edge');
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
      runtime.disconnectGateway('gw_edge', true);
      resolveHeld?.({ ok: true, latency: 200, installId: 'inst_edge_1', version: '1.2.3' });
      heldPromise = null;
      assert.equal(await inFlightReprobe, false);
      assert.equal(runtime.getHealthSummary().slots[0].connected, false, '手动断连后 reprobe 完成不得复活连接');

      runtime.invalidateRouteCache();
    } finally {
      runtime.dispose();
    }
  } finally {
    t.mock.timers.reset();
  }
});
