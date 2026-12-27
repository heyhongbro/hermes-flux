import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { createRenderCoordinator } from '../../dist/renderer/renderCoordinator.mjs';
import { installDomStub } from './renderDomStub.mjs';
import { loadProviderCatalog } from '../../dist/renderer/providerCatalog.mjs';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { createTelemetryService } from '../../dist/renderer/services/telemetryService.mjs';
import { createSettingsDataService } from '../../dist/renderer/services/settingsDataService.mjs';
import {
  canRenderSettingsIslandDirectly,
  createAvailableModelsMemo,
  fingerprintSettingsSnapshot,
} from '../../dist/renderer/services/settingsSnapshotHelper.mjs';
import { StreamViewportManager } from '../../dist/renderer/viewport/streamViewportManager.mjs';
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

test('StreamViewportManager.captureStreamAnchor uses binary search for sorted rows and avoids O(N) layout reads', () => {
  let rowGbrCalls = 0;
  const rows = Array.from({ length: 400 }, (_, i) => ({
    getAttribute: (name) => (name === 'data-msg-id' ? `row-${i}` : null),
    getBoundingClientRect: () => {
      rowGbrCalls += 1;
      const top = (i - 395) * 100;
      return { top, bottom: top + 100, height: 100 };
    },
  }));
  const fakeStream = {
    scrollTop: 39500,
    scrollHeight: 40000,
    clientHeight: 500,
    style: { setProperty: () => {}, getPropertyValue: () => '' },
    getBoundingClientRect: () => ({ top: 0, bottom: 500 }),
    querySelectorAll: (selector) => (selector === '.conv-turn' ? [] : rows),
  };
  const manager = new StreamViewportManager({
    getStreamElement: () => fakeStream,
    getActiveSessionId: () => 'sess-binsearch',
    getPresenceLayout: () => 'stage',
    isPromptJumpSettling: () => false,
    getMessageWindowEnd: () => 400,
    getTotalMessages: () => 400,
    layoutSignature: () => '',
    markProgrammaticScroll: () => {},
  });

  const anchor = manager.captureStreamAnchor();
  assert.equal(anchor.id, 'row-395', '必须精确定位首条 bottom > streamTop 的消息行');
  assert.equal(anchor.offset, 0);
  assert.ok(rowGbrCalls <= 25, `必须使用 O(log N) 二分查找，实际 getBoundingClientRect=${rowGbrCalls}`);

  // Edge case: all rows scrolled above viewport -> null
  const allAbove = Array.from({ length: 10 }, (_, i) => ({
    getAttribute: () => `above-${i}`,
    getBoundingClientRect: () => ({ top: -1000 + i * 50, bottom: -950 + i * 50, height: 50 }),
  }));
  fakeStream.querySelectorAll = (selector) => (selector === '.conv-turn' ? [] : allAbove);
  assert.equal(manager.captureStreamAnchor().id, null);

  // Edge case: zero-rect (display: none) row in middle must fall back safely without skipping visible rows
  const withHidden = [
    { getAttribute: () => 'vis-0', getBoundingClientRect: () => ({ top: 10, bottom: 60, height: 50 }) },
    { getAttribute: () => 'hidden-1', getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) },
    { getAttribute: () => 'vis-2', getBoundingClientRect: () => ({ top: 60, bottom: 110, height: 50 }) },
  ];
  fakeStream.querySelectorAll = (selector) => (selector === '.conv-turn' ? [] : withHidden);
  assert.equal(manager.captureStreamAnchor().id, 'vis-0');

  // Edge case: first row visible + zero-height row
  const firstVisible = [
    { getAttribute: () => 'zero-row', getBoundingClientRect: () => ({ top: 0, bottom: 1, height: 0 }) },
    { getAttribute: () => 'second', getBoundingClientRect: () => ({ top: 1, bottom: 50, height: 49 }) },
  ];
  fakeStream.querySelectorAll = (selector) => (selector === '.conv-turn' ? [] : firstVisible);
  const firstAnchor = manager.captureStreamAnchor();
  assert.equal(firstAnchor.id, 'zero-row');
});

test('StreamViewportManager.sampleTurnIntrinsicHeight memoizes repeated passes with unchanged state', () => {
  let turnAttrCalls = 0;
  let turnCvCalls = 0;
  let turnGbrCalls = 0;
  let streamingFlag = 'false';
  const makeTurn = (id, h) => ({
    getAttribute: (name) => {
      turnAttrCalls += 1;
      return name === 'data-conv-turn' ? id : name === 'data-conv-streaming' ? streamingFlag : null;
    },
    checkVisibility: () => {
      turnCvCalls += 1;
      return true;
    },
    getBoundingClientRect: () => {
      turnGbrCalls += 1;
      return { top: 0, bottom: h, height: h };
    },
  });
  let turns = [makeTurn('t-1', 260), makeTurn('t-2', 320)];
  const fakeStream = {
    scrollTop: 100,
    scrollHeight: 2000,
    clientHeight: 800,
    style: { setProperty: () => {}, getPropertyValue: () => '' },
    getBoundingClientRect: () => ({ top: 0, bottom: 800 }),
    querySelectorAll: (selector) => (selector === '.conv-turn' ? turns : []),
  };
  const manager = new StreamViewportManager({
    getStreamElement: () => fakeStream,
    getActiveSessionId: () => 'sess-turn-memo',
    getPresenceLayout: () => 'stage',
    isPromptJumpSettling: () => false,
    getMessageWindowEnd: () => 2,
    getTotalMessages: () => 2,
    layoutSignature: () => '',
    markProgrammaticScroll: () => {},
  });

  manager.captureStreamAnchor();
  assert.equal(turnCvCalls, 2);
  assert.equal(turnGbrCalls, 2);
  const attrsAfterFirst = turnAttrCalls;

  // Identical sessionId, scrollTop, turns, and no streaming turns -> cache hit (0 reads)
  manager.captureStreamAnchor();
  assert.equal(turnAttrCalls, attrsAfterFirst, '状态未变且无流式回合时必须命中缓存跳过整轮遍历');
  assert.equal(turnCvCalls, 2, '状态未变且无流式回合时必须跳过 checkVisibility');
  assert.equal(turnGbrCalls, 2, '状态未变且无流式回合时必须跳过 getBoundingClientRect');

  // Scroll change -> re-scan (new un-sampled turn is picked up)
  fakeStream.scrollTop = 240;
  turns = [...turns, makeTurn('t-3', 300)];
  manager.captureStreamAnchor();
  assert.equal(turnCvCalls, 3, 'scrollTop 与回合变更时必须重新采样新回合');

  // clientHeight/scrollHeight change (e.g. resize/font change) -> invalidate cache and re-scan
  fakeStream.clientHeight = 960;
  const attrsBeforeResize = turnAttrCalls;
  manager.captureStreamAnchor();
  assert.ok(turnAttrCalls > attrsBeforeResize, '视口尺寸变更时必须失效回合采样缓存');

  // Streaming turn -> bypass cache on next pass even if scrollTop unchanged
  streamingFlag = 'true';
  turns = [makeTurn('t-1', 260), makeTurn('t-4', 320)];
  manager.captureStreamAnchor();
  const afterStreaming = turnAttrCalls;
  streamingFlag = 'false';
  manager.captureStreamAnchor();
  assert.ok(turnAttrCalls > afterStreaming, '上一轮存在流式回合时下一轮不得命中缓存');
});

test('StreamViewportManager.syncStreamBottomInset skips redundant pod style writes', () => {
  const prevDoc = globalThis.document;
  globalThis.document = { querySelector: () => null };
  try {
    const podWrites = [];
    const pod = {
      style: { setProperty: (name, value) => podWrites.push(`${name}=${value}`) },
      getBoundingClientRect: () => ({ top: 0, bottom: 800, height: 800 }),
      querySelector: () => null,
    };
    const dock = {
      getBoundingClientRect: () => ({ top: 700, bottom: 800, height: 100 }),
    };
    const fakeStream = {
      scrollTop: 100,
      scrollHeight: 200,
      clientHeight: 100,
      style: {
        values: new Map(),
        setProperty(name, value) { this.values.set(name, value); },
        getPropertyValue(name) { return this.values.get(name) ?? ''; },
      },
      getBoundingClientRect: () => ({ top: 0, bottom: 800 }),
    };
    const manager = new StreamViewportManager({
      getStreamElement: () => fakeStream,
      getVirtualWindowElement: () => null,
      getMiddlePodElement: () => pod,
      getInputDockElement: () => dock,
      getActiveSessionId: () => 'sess-pod-memo',
      getPresenceLayout: () => 'stage',
      isPromptJumpSettling: () => false,
      getMessageWindowEnd: () => 1,
      getTotalMessages: () => 1,
      layoutSignature: () => '',
      markProgrammaticScroll: () => {},
    });

    manager.syncStreamBottomInset();
    assert.equal(podWrites.length, 3, '首次必须写入三个 --flux-* 高度变量');

    manager.syncStreamBottomInset();
    assert.equal(podWrites.length, 3, 'dock/prompt 高度未变时不得重复写入 pod.style');

    dock.getBoundingClientRect = () => ({ top: 660, bottom: 800, height: 140 });
    manager.syncStreamBottomInset();
    assert.equal(podWrites.length, 6, 'dock 高度变更时必须重新写入 pod.style');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('settingsDataService minimizes getGatewayConfigs calls per snapshot and routes relay actions to settings island', async () => {
  const prevDocument = globalThis.document;
  const host = { id: 'react-settings-host', isConnected: true };
  globalThis.document = {
    getElementById: (id) => (id === 'react-settings-host' ? host : null),
  };
  try {
    let configReads = 0;
    let fullRenders = 0;
    let islandPushes = 0;
    const state = createInitialState({ platform: 'windows' });
    state.isSettingsOpen = true;
    state.settingsSection = 'gateway';
    state.profiles = Array.from({ length: 12 }, (_, i) => ({
      name: `bot-${i}`,
      displayName: `Bot ${i}`,
      gatewayId: 'gw-1',
    }));
    state.settingsProfiles = {
      status: 'ready',
      data: state.profiles.map((p) => ({ name: p.name, displayName: p.displayName })),
    };

    const service = createSettingsDataService({
      getState: () => state,
      getGatewayClient: () => null,
      getCurrentTicket: () => null,
      getEffectiveUrl: (u) => u,
      getGatewayConfigs: () => {
        configReads += 1;
        return [{ id: 'gw-1', name: 'Main', url: 'http://127.0.0.1:18642', enabled: true, routeKind: 'direct' }];
      },
      getDesktopApi: () => ({
        relayRefreshInstances: async () => ({
          ok: true,
          status: { loggedIn: true, controlPlaneUrl: 'https://relay.example.com', user: { email: 'a@b.c' }, instances: [] },
        }),
        relayLogout: async () => ({ ok: true }),
      }),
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
      mountSettings: () => () => { islandPushes += 1; },
    });

    configReads = 0;
    service.getSettingsSnapshot();
    assert.ok(configReads <= 2, `单次 getSettingsSnapshot() 读取 getGatewayConfigs 应 <= 2 次，实际=${configReads}`);

    const actions = service.createSettingsActions();
    await actions.onRelayRefreshInstances();
    assert.equal(fullRenders, 0, '桌面设置打开时 relay 刷新不得触发整页 deps.render()');
    assert.ok(islandPushes > 0, 'relay 刷新必须直推设置岛');

    await actions.onRelayLogout();
    assert.equal(fullRenders, 0, '桌面设置打开时 relay 登出不得触发整页 deps.render()');

    // settingsProviderActions onLogoutProvider sets confirmModal -> must fall back to full deps.render()
    state.settingsProviderViews = {
      status: 'ready',
      data: [{
        key: 'sub:openai',
        id: 'openai',
        name: 'OpenAI',
        kind: 'subscription',
        availability: 'ready',
        models: ['gpt-4o'],
        logoutProfiles: ['bot-0'],
        agents: [{ profile: 'bot-0', displayName: 'Bot 0', state: 'ready', models: ['gpt-4o'] }],
      }],
    };
    const logoutPromise = actions.onLogoutProvider('openai', { gatewayId: 'gw-1', profile: 'bot-0' });
    assert.ok(state.confirmModal, '退出订阅必须打开 confirmModal');
    assert.equal(fullRenders, 1, '打开 confirmModal 时 renderSettingsSurface 必须回退调用 deps.render()');
    state.confirmModal.onCancel();
    await logoutPromise;

    // Cover default-arg helpers directly
    assert.ok(service.botRoster().length > 0);
    assert.equal(typeof service.scopedProfileName(), 'string');
    assert.ok(Array.isArray(service.getBotManagementSnapshot().roster));

    // Cover syncReactOnboarding fingerprint path
    const marker = { id: 'react-onboarding-host', isConnected: true, closest: () => ({ setAttribute: () => {} }) };
    const overlay = { id: 'react-desktop-onboarding-host', isConnected: true, setAttribute: () => {}, removeAttribute: () => {} };
    globalThis.document = {
      documentElement: { dataset: {} },
      getElementById: (id) => (id === 'react-onboarding-host' ? marker : id === 'react-desktop-onboarding-host' ? overlay : id === 'react-settings-host' ? host : null),
      querySelector: () => null,
    };
    let onboardingMounts = 0;
    let onboardingUpdates = 0;
    const onboardingService = createSettingsDataService({
      getState: () => state,
      getGatewayClient: () => null,
      getCurrentTicket: () => null,
      getEffectiveUrl: (u) => u,
      getGatewayConfigs: () => [{ id: 'gw-1', name: 'Main', url: 'http://127.0.0.1:18642', enabled: true, routeKind: 'direct' }],
      render: () => {},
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
      mountOnboarding: () => {
        onboardingMounts += 1;
        return () => { onboardingUpdates += 1; };
      },
    });
    onboardingService.syncReactOnboarding();
    assert.equal(onboardingMounts, 1);
    onboardingService.syncReactOnboarding();
    assert.equal(onboardingUpdates, 0, 'onboarding 快照指纹未变时不得重复更新');
    // active=false while overlay host remains connected covers false branch of fp ternary
    marker.isConnected = false;
    onboardingService.syncReactOnboarding();
    assert.equal(onboardingUpdates, 1, 'onboarding 退出后必须通知已挂载实例隐藏');
  } finally {
    globalThis.document = prevDocument;
  }
});

test('RenderCoordinator skips background stream layout reads when Settings is open and messages are unchanged', () => {
  const dom = installDomStub();
  try {
    const messages = [{ id: 'm-1', role: 'user', content: 'hello' }];
    const state = {
      activeSessionId: 'sess-opt',
      activeFocus: { type: 'session', sessionId: 'sess-opt' },
      messages,
      gatewayConnected: true,
      gatewayConnecting: false,
      connectionPhase: 'connected',
      hasOlderMessages: false,
      isLoadingOlder: false,
      messagesPhase: 'ready',
      profileName: 'default',
      lang: 'en',
      artifacts: [], attachments: [], availableModels: [], collapsedProviders: [], favoriteModels: [],
      gitDiffs: [], memories: [], mentionItems: [], modelCatalog: {}, modelDetails: [], openFiles: [],
      queuedMessages: [], recentModels: [], sideAgentCapsules: [], slashItems: [],
      browserFrame: null, rollbackArmed: null, testStatus: null, activeFilePath: '',
      activeInspectorTab: 'files', approvalMode: 'smart', currentProvider: 'auto', dockNotice: '',
      fileSearchOpen: false, fileSearchQuery: '', fileShowLineNumbers: false, fileViewMode: 'preview',
      fileWordWrap: false, inspectorCollapsed: true, inspectorFullscreen: false, isMaximized: false,
      isSettingsOpen: false, leftRailCollapsed: false, mentionPopperOpen: false, modelMenuOpen: false,
      modelSearchQuery: '', selectedModel: 'auto', reasoningLevel: 'medium', settingsSection: 'general',
      conversationWidth: 'wide', leftRailLayout: 'grouped', slashPopperOpen: false,
      theme: 'obsidian-gold', username: '', gatewayUrl: 'http://localhost', modelCatalogHash: '',
    };
    const counts = { nearBottom: 0, capture: 0, bottomInset: 0, settle: 0, syncSettings: 0, presenceHost: 0, interactiveHosts: 0, bindEvents: 0 };
    const ensuredSections = [];
    let capturedOpenSettings = null;
    const presenceAttrs = new Map();
    const presenceHost = {
      dataset: {},
      getAttribute: (k) => presenceAttrs.get(k) ?? null,
      setAttribute: (k, v) => presenceAttrs.set(k, v),
    };
    const settingsHost = { isConnected: true };
    const origGetEl = globalThis.document.getElementById.bind(globalThis.document);
    globalThis.document.getElementById = (id) => {
      if (id === 'react-conv-presence-host') return presenceHost;
      if (id === 'react-settings-host') return settingsHost;
      return origGetEl(id);
    };
    const origQuerySelector = globalThis.document.querySelector.bind(globalThis.document);
    globalThis.document.querySelector = (sel) => (sel === '.flux-body-container' ? { className: 'flux-body-container' } : origQuerySelector(sel));

    const coordinator = createRenderCoordinator({
      getState: () => state,
      messageWindowManager: {
        ensureMessageWindow: () => {},
        getMessageWindowStart: () => 0,
        getMessageWindowEnd: () => messages.length,
        computeContentOffsetPx: () => 0,
        computeVirtualHeightPx: () => 100,
        scheduleVirtualHeightSync: () => {},
        markProgrammaticScroll: () => {},
      },
      modalInteractionController: { renderTaskModalHtml: () => '', updateModals: () => {} },
      isStreamingActiveForCurrentSession: () => false,
      resolveSessionKnownFiles: () => [],
      getTitlebarSnapshot: () => ({ title: 'Flux' }),
      getLeftRailSnapshot: () => ({ items: [] }),
      createLeftRailActions: () => ({}),
      getPromptNavigatorSnapshot: () => ({ entries: [] }),
      createPromptNavigatorActions: () => ({}),
      rebuildPromptEntries: () => {},
      syncPromptNavigatorMeta: () => {},
      syncPromptNavigator: () => {},
      syncReactSettings: () => { counts.syncSettings += 1; },
      syncReactOnboarding: (chrome) => { capturedOpenSettings = chrome?.onOpenSettings ?? null; },
      ensureSettingsSectionData: (sec) => { ensuredSections.push(sec); },
      syncAgentPresenceHost: () => { counts.presenceHost += 1; },
      syncInteractiveHosts: () => { counts.interactiveHosts += 1; },
      syncAgentPresence: () => {},
      captureStreamAnchor: () => { counts.capture += 1; return { sessionId: 'sess-opt', id: 'm-1', offset: 0, rawScrollTop: 0 }; },
      applyStreamAnchor: () => {},
      stabilizeStreamAnchor: () => {},
      isStreamNearBottom: () => { counts.nearBottom += 1; return true; },
      syncStreamBottomInset: () => { counts.bottomInset += 1; },
      settleInitialBottom: () => { counts.settle += 1; },
      isSessionEnterPending: () => false,
      settleSessionEnter: () => {},
      bindEvents: () => { counts.bindEvents += 1; },
      syncComposerPoppers: () => {},
    });

    // Initial full mount (Settings closed) -> runs normal stream layout reads
    coordinator.render();
    assert.equal(counts.nearBottom, 1);
    assert.equal(counts.capture, 1);
    assert.equal(counts.bottomInset, 1);
    assert.equal(presenceAttrs.get('data-replaced'), 'false');

    // Incremental render while Settings is open and messages are unchanged -> skips background stream layout
    state.isSettingsOpen = true;
    coordinator.setCanvasStructureDirty(false);
    coordinator.setSessionSwitchPending(false);
    const before = { ...counts };
    coordinator.render();
    assert.equal(counts.nearBottom, before.nearBottom, '设置打开且消息未变时不得读取 isStreamNearBottom');
    assert.equal(counts.capture, before.capture, '设置打开且消息未变时不得调用 captureStreamAnchor');
    assert.equal(counts.bottomInset, before.bottomInset, '设置打开且消息未变时不得调用 syncStreamBottomInset');
    assert.equal(counts.settle, before.settle, '设置打开且消息未变时不得调用 settleInitialBottom');

    // Dock change triggers interactive host resync
    state.reasoningLevel = 'high';
    const interactiveBeforeDock = counts.interactiveHosts;
    coordinator.render();
    assert.ok(counts.interactiveHosts > interactiveBeforeDock + 1, 'dock 变更时增量分支必须重新同步 interactive hosts');

    // Messages changed while Settings is open -> stream layout runs normally
    messages.push({ id: 'm-2', role: 'assistant', content: 'hi' });
    coordinator.render();
    assert.equal(counts.nearBottom, before.nearBottom + 1, '消息变更时必须恢复 isStreamNearBottom');
    assert.equal(counts.capture, before.capture + 1, '消息变更时必须恢复 captureStreamAnchor');

    // Direct openDesktopSettings path (no confirmModal, connected host) skips full render
    assert.equal(typeof capturedOpenSettings, 'function');
    state.isSettingsOpen = false;
    state.confirmModal = null;
    const beforeDirect = { ...counts };
    capturedOpenSettings();
    assert.equal(state.isSettingsOpen, true);
    assert.equal(ensuredSections.at(-1), 'general');
    assert.equal(counts.syncSettings, beforeDirect.syncSettings + 1, '桌面宿主就绪时 openDesktopSettings 必须直推 syncReactSettings');
    assert.equal(counts.bindEvents, beforeDirect.bindEvents, '直推路径不得触发整页 render()/bindEvents()');
    assert.equal(counts.capture, beforeDirect.capture, '直推路径不得触发 captureStreamAnchor()');

    // Fallback path when desktopOnboarding is active must run full render()
    state.isSettingsOpen = false;
    state.confirmModal = null;
    globalThis.document.documentElement.dataset.desktopOnboarding = 'true';
    const beforeOnboard = { ...counts };
    capturedOpenSettings();
    assert.equal(counts.bindEvents, beforeOnboard.bindEvents + 1, 'desktopOnboarding 激活时 openDesktopSettings 必须回退整页 render()');
    delete globalThis.document.documentElement.dataset.desktopOnboarding;

    // Fallback path when confirmModal is open must run full render()
    state.isSettingsOpen = false;
    state.confirmModal = { title: 'c', message: 'm', onConfirm: () => {}, onCancel: () => {} };
    const beforeFallback = { ...counts };
    capturedOpenSettings();
    assert.equal(state.isSettingsOpen, true);
    assert.equal(counts.bindEvents, beforeFallback.bindEvents + 1, '存在 confirmModal 时 openDesktopSettings 必须回退整页 render()');
    coordinator.dispose();
  } finally {
    dom.restore();
  }
});
