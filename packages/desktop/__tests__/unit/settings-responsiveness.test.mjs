import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { loadProviderCatalog } from '../../dist/renderer/providerCatalog.mjs';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { createTelemetryService } from '../../dist/renderer/services/telemetryService.mjs';
import { createSettingsDataService } from '../../dist/renderer/services/settingsDataService.mjs';
import {
  canRenderSettingsIslandDirectly,
  createAvailableModelsMemo,
  fingerprintSettingsSnapshot,
} from '../../dist/renderer/services/settingsSnapshotHelper.mjs';
import { DEFAULT_MONO_FONT, DEFAULT_UI_FONT } from '@hermes-flux/ui';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('loadProviderCatalog dispatches model.options, listEndpoints, and listOauthProviders in one concurrent wave', async () => {
  const events = [];
  const optionsDeferred = createDeferred();
  const endpointsDeferred = createDeferred();
  const oauthDeferred = createDeferred();

  const agents = [
    { profile: 'default', displayName: 'Default' },
    { profile: 'ops', displayName: 'Ops' },
  ];
  const rpc = {
    async call(method) {
      events.push(`rpc:${method}`);
      await optionsDeferred.promise;
      return { providers: [] };
    },
  };
  const rest = {
    async listEndpoints(profile) {
      events.push(`endpoints:${profile}`);
      await endpointsDeferred.promise;
      return [];
    },
    async listOauthProviders(profile) {
      events.push(`oauth:${profile}`);
      await oauthDeferred.promise;
      return [];
    },
  };

  const pending = loadProviderCatalog({
    agents,
    rest,
    rpc,
    describeError: (e) => String(e),
  });

  // Assert BEFORE resolving optionsDeferred that endpoints and oauth already fired
  assert.ok(events.includes('endpoints:default'), 'listEndpoints 必须与 model.options 同波并发发出');
  assert.ok(events.includes('endpoints:ops'), '所有 Agent 的 listEndpoints 必须同波并发发出');
  assert.ok(events.includes('oauth:default'), 'listOauthProviders 必须与 model.options 同波并发发出');
  assert.ok(events.includes('oauth:ops'), '所有 Agent 的 listOauthProviders 必须同波并发发出');

  optionsDeferred.resolve();
  endpointsDeferred.resolve();
  oauthDeferred.resolve();
  const result = await pending;
  assert.equal(result.subscriptionsOk, true);
  assert.deepEqual(result.failed, []);
});

test('settingsSnapshotHelper memoizes availableModels and fingerprints large data URLs compactly without losing changes', () => {
  const memo = createAvailableModelsMemo();
  const views = {
    status: 'ready',
    data: [
      {
        key: 'custom:a',
        id: 'a',
        name: 'Provider A',
        kind: 'custom',
        availability: 'active',
        models: ['m1', 'm2'],
        agents: [],
      },
    ],
  };
  const first = memo(views);
  const second = memo(views);
  assert.equal(first, second, 'providerViews 引用未变时必须复用 availableModels 引用');
  assert.equal(first.length, 2);

  const viewsChanged = {
    status: 'ready',
    data: [
      { ...views.data[0], models: ['m1', 'm1', 'm2', 'm3'] },
      { ...views.data[0], key: 'custom:b', id: 'b', availability: 'ready', models: ['b1'] },
      { ...views.data[0], key: 'custom:c', id: 'c', availability: 'error', models: ['c1'] },
    ],
  };
  const third = memo(viewsChanged);
  assert.notEqual(third, first, 'providerViews 更新后必须重算 availableModels');
  assert.equal(third.length, 4);

  const emptyModels = memo({ status: 'idle' });
  assert.deepEqual(emptyModels, []);

  const bigAvatarA = `data:image/png;base64,${'A'.repeat(4000)}END1`;
  const bigAvatarB = `data:image/png;base64,${'A'.repeat(4000)}END2`;
  const fpA = fingerprintSettingsSnapshot({ section: 'agents', avatar: bigAvatarA, botManagement: { availableModels: third } });
  const fpB = fingerprintSettingsSnapshot({ section: 'agents', avatar: bigAvatarB, botManagement: { availableModels: third } });
  assert.ok(fpA.length < 250, '大 base64 头像必须被截短为轻量指纹');
  assert.notEqual(fpA, fpB, '头像变更必须导致指纹变化');

  const fpCleared = fingerprintSettingsSnapshot({ section: 'agents', avatar: undefined, botManagement: { availableModels: [] } });
  assert.notEqual(fpA, fpCleared, '头像清除必须导致指纹变化');
  assert.equal(fingerprintSettingsSnapshot(undefined), '');

  const prevDoc = globalThis.document;
  try {
    globalThis.document = undefined;
    assert.equal(canRenderSettingsIslandDirectly(true, false, false), false);
    globalThis.document = {
      getElementById: (id) => (id === 'react-settings-host' ? { isConnected: true } : null),
    };
    assert.equal(canRenderSettingsIslandDirectly(false, false, false), false);
    assert.equal(canRenderSettingsIslandDirectly(true, true, false), false);
    assert.equal(canRenderSettingsIslandDirectly(true, false, true), false);
    assert.equal(canRenderSettingsIslandDirectly(true, false, false), true);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('settingsDataService renders settings island directly when desktop settings is open and dispatches onSelectBotSettle immediately', async () => {
  const prevDocument = globalThis.document;
  const host = { id: 'react-settings-host', isConnected: true };
  globalThis.document = {
    getElementById: (id) => (id === 'react-settings-host' ? host : null),
  };
  try {
    const state = createInitialState({ platform: 'windows' });
    state.isSettingsOpen = true;
    state.settingsSection = 'general';
    state.gatewayConnected = true;
    state.connectionPhase = 'connected';
    state.gatewayUrl = 'http://127.0.0.1:18642';
    state.profiles = [{ name: 'default', displayName: 'Default' }];
    state.settingsProfiles = { status: 'ready', data: [{ name: 'default', displayName: 'Default', isDefault: true }] };
    state.botManagementStatus = { status: 'idle', activeBotId: 'default' };
    state.botManagementActiveBotId = 'default';
    state.botManagementDetail = {
      id: 'default',
      displayName: 'Default',
      description: '',
      model: 'm1',
      provider: 'p1',
      isDefault: true,
      soul: '',
      skills: { authoritative: true, rows: [] },
      toolsets: { authoritative: true, rows: [] },
      mcpServers: { authoritative: true, rows: [] },
    };

    let fullRenders = 0;
    let pushedSnapshots = 0;
    let getSnapReadsInsideMount = 0;
    const rpcCalls = [];
    const fakeClient = {
      call: async (method, params) => {
        rpcCalls.push([method, params]);
        if (method === 'profiles.describe') {
          return { profile: { name: params.profile, display_name: params.profile } };
        }
        return {};
      },
      request: async (method, params) => {
        rpcCalls.push([method, params]);
        if (method === 'profiles.describe') {
          return { name: params.name, profile: { name: params.name, display_name: params.name } };
        }
        return {};
      },
    };

    const service = createSettingsDataService({
      getState: () => state,
      getGatewayClient: () => fakeClient,
      getCurrentTicket: () => null,
      getEffectiveUrl: (u) => u,
      getDesktopApi: () => ({ checkForUpdates: async () => {} }),
      fetchProjects: async () => {},
      render: () => { fullRenders += 1; },
      t: (k) => k,
      describeRpcError: (e) => String(e),
      showToast: () => {},
      bootLog: { warn: () => {} },
      fetchModelOptions: async () => {},
      fetchProfiles: async () => {},
      testConnection: async () => ({ ok: true }),
      connect: async () => {},
      disconnect: () => {},
      getFontPreferences: () => ({ uiFont: DEFAULT_UI_FONT, monoFont: DEFAULT_MONO_FONT, sizeScale: 'medium' }),
      setFontPreferences: () => {},
      applyFontPreferences: () => {},
      getActivityIndicatorVariant: () => 'surf-ribbon',
      setActivityIndicatorVariant: () => {},
      saveActivityIndicatorVariant: () => {},
      resolveActivityIndicatorVariant: () => 'surf-ribbon',
      resolveSkinId: (v) => v,
      writePresenceLayout: () => {},
      onPresenceLayoutChanged: () => {},
      profileAvatarCache: new Map(),
      persistAvatarCache: () => {},
      mountSettings: (_host, getSnap) => (nextSnapshot) => {
        pushedSnapshots += 1;
        if (!nextSnapshot) {
          getSnap();
          getSnapReadsInsideMount += 1;
        }
      },
    });

    const actions = service.createSettingsActions();

    actions.onSelectSection('about');
    assert.equal(state.settingsSection, 'about');
    assert.equal(fullRenders, 0, '桌面设置弹窗打开时切左侧分类不得触发整页 deps.render()');
    assert.equal(pushedSnapshots, 1, '切左侧分类必须直推设置岛');
    assert.equal(getSnapReadsInsideMount, 0, '传入预计算快照时不得在 mount 桥内二次调用 getSettingsSnapshot()');

    actions.onScopeProfileChange('ops');
    assert.equal(state.settingsScopedProfile, 'ops');
    assert.equal(fullRenders, 0, '切提供商作用域不得触发整页 deps.render()');

    actions.onBotDraftChange('default', { displayName: 'Renamed' });
    assert.equal(state.botDrafts.default?.displayName, 'Renamed');
    assert.equal(fullRenders, 0, '修改 BOT 草稿不得触发整页 deps.render()');
    assert.equal(getSnapReadsInsideMount, 0);

    state.appUpdate = {
      status: 'idle',
      currentVersion: '0.1.4',
      platformKey: 'win32-x64',
      canAutoInstall: true,
    };
    actions.onCheckForUpdates();
    assert.equal(state.appUpdate.status, 'checking', '检查更新必须立即切换 checking 状态');
    assert.equal(fullRenders, 0, '桌面设置弹窗内检查更新不得触发整页 deps.render()');
    await actions.onRefreshProjects();

    // Workspace-affecting action must still call full deps.render()
    actions.onThemeChange('jade-white');
    assert.equal(fullRenders, 1, '换肤会影响主工作区，必须调用 deps.render()');

    actions.onClose();
    assert.equal(state.isSettingsOpen, false);
    assert.equal(fullRenders, 2, '关闭设置弹窗必须调用 deps.render()');

    // onSelectBotSettle must dispatch profiles.describe immediately (no 160ms wait)
    state.isSettingsOpen = true;
    state.settingsSection = 'agents';
    actions.onSelectBotSettle('arch');
    assert.ok(
      rpcCalls.some(([m, p]) => m === 'profiles.describe' && p?.name === 'arch'),
      'onSelectBotSettle 必须立即发起 profiles.describe，不得等待 160ms 防抖',
    );

    // Fallback to deps.render() when mobile root host exists
    globalThis.document = {
      getElementById: (id) => (id === 'react-settings-host' ? host : id === 'react-mobile-root-host' ? { id } : null),
    };
    const rendersBeforeMobile = fullRenders;
    actions.onScopeProfileChange('mobile-ops');
    assert.equal(fullRenders, rendersBeforeMobile + 1, '移动端壳层下必须回退调用 deps.render()');
  } finally {
    globalThis.document = prevDocument;
  }
});

test('telemetryService.setEnabled flips snapshot immediately before IPC settles', async () => {
  const consentDeferred = createDeferred();
  let renderCount = 0;
  let enabledAtFirstRender;

  const state = createInitialState({ platform: 'windows' });
  const service = createTelemetryService({
    getState: () => state,
    getDesktopApi: () => ({
      telemetryGetState: async () => ({
        consent: 'declined',
        anonInstallId: '12345678-aaaa-bbbb-cccc-000000000000',
        promptedAt: 1,
        updatedAt: 1,
      }),
      telemetrySetConsent: async (choice) => {
        await consentDeferred.promise;
        return {
          consent: choice,
          anonInstallId: '12345678-aaaa-bbbb-cccc-000000000000',
          promptedAt: 1,
          updatedAt: 2,
        };
      },
    }),
    render: () => {
      renderCount += 1;
      if (enabledAtFirstRender === undefined && renderCount >= 2) {
        enabledAtFirstRender = service.getSnapshot().enabled;
      }
    },
  });

  await service.init();
  assert.equal(service.getSnapshot().enabled, false);
  const rendersBefore = renderCount;

  const pending = service.setEnabled(true);
  assert.equal(service.getSnapshot().enabled, true, 'IPC 返回前 getSnapshot().enabled 必须立即为 true');
  assert.ok(renderCount > rendersBefore, 'IPC 返回前必须立即触发 render()');
  assert.equal(enabledAtFirstRender, true);

  consentDeferred.resolve();
  await pending;
  assert.equal(service.getSnapshot().enabled, true);
  service.dispose();
});

test('settingsGatewayActions marks connecting and renders immediately before async sync resolves', async () => {
  const syncDeferred = createDeferred();
  const state = createInitialState({ platform: 'windows' });
  state.gatewayHealthSummary = {
    onlineCount: 0,
    totalCount: 1,
    slots: [
      {
        gatewayId: 'gw-1',
        name: 'Main',
        url: 'http://127.0.0.1:18642',
        connected: false,
        authError: false,
        status: 'disconnected',
        phase: 'offline',
      },
    ],
  };
  let configs = [
    {
      id: 'gw-1',
      name: 'Main',
      url: 'http://127.0.0.1:18642',
      enabled: false,
      routeKind: 'direct',
    },
  ];
  let renderSnapshots = [];

  const controller = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    getGatewayHealthSummary: () => state.gatewayHealthSummary,
    syncConfiguredGateways: () => syncDeferred.promise,
    connect: async () => {},
    disconnect: () => {},
    testConnection: async () => ({ ok: true }),
    render: () => {
      const item = controller.getItems()[0];
      renderSnapshots.push({ enabled: item?.enabled, status: item?.status });
    },
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (fn) => fn(),
  });

  const togglePromise = controller.actions.onToggleGatewayEnabled('gw-1', true);
  await Promise.resolve();
  assert.equal(controller.getItems()[0].enabled, true, '开启后在 await 返回前 enabled 必须立即为 true');
  assert.equal(controller.getItems()[0].status, 'connecting', '开启后在 await 返回前 status 必须立即为 connecting');
  assert.ok(renderSnapshots.some((s) => s.enabled === true && s.status === 'connecting'), '必须在 await 前触发 render()');

  syncDeferred.resolve();
  await togglePromise;
  assert.equal(controller.getItems()[0].status, 'offline', '连接未成功结束后必须清除临时 connecting 状态');

  const reconnectDeferred = createDeferred();
  renderSnapshots = [];
  const controller2 = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    getGatewayHealthSummary: () => state.gatewayHealthSummary,
    connectGatewayInstance: () => reconnectDeferred.promise,
    connect: async () => {},
    disconnect: () => {},
    testConnection: async () => ({ ok: true }),
    render: () => {
      const item = controller2.getItems()[0];
      renderSnapshots.push({ enabled: item?.enabled, status: item?.status });
    },
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (fn) => fn(),
  });

  const reconnectPromise = controller2.actions.onConnectGatewayInstance('gw-1');
  assert.equal(controller2.getItems()[0].status, 'connecting', '重连后在 await 返回前 status 必须立即为 connecting');
  assert.ok(renderSnapshots.some((s) => s.status === 'connecting'), '重连必须在 await 前触发 render()');
  reconnectDeferred.resolve(false);
  await reconnectPromise;
  assert.equal(controller2.getItems()[0].status, 'offline', '重连完成后必须清除临时 connecting 状态');

  // Without slotHealth, inFlightConnectingIds must still report connecting
  state.gatewayHealthSummary = undefined;
  const noSlotDeferred = createDeferred();
  const controller3 = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    connectGatewayInstance: () => noSlotDeferred.promise,
    connect: async () => {},
    disconnect: () => {},
    testConnection: async () => ({ ok: true }),
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (fn) => fn(),
  });
  const noSlotPending = controller3.actions.onConnectGatewayInstance('gw-1');
  assert.equal(controller3.getItems()[0].status, 'connecting', '无 slotHealth 时也必须立即显示 connecting');
  noSlotDeferred.resolve(false);
  await noSlotPending;
  assert.equal(controller3.getItems()[0].status, 'offline');
});
