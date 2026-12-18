/**
 * 顶栏状态与窗口按键控制器纯单测 (Titlebar Controller Unit Test)
 * (packages/desktop/__tests__/unit/titlebarController.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createTitlebarController, detectInitialPlatform } from '../../dist/renderer/titlebarController.mjs';

function createMockDeps(overrides = {}) {
  let renderCount = 0;
  const state = {
    platform: 'windows',
    isMaximized: false,
    gatewayConnected: true,
    gatewayLatencyMs: 42,
    theme: 'obsidian-gold',
    activeFocus: { type: 'session', sessionId: 'sess-1' },
    profiles: [{ name: 'default', displayName: 'Default Bot' }],
    groupRooms: [],
    sessions: [{ id: 'sess-1', title: 'Work Session', botName: 'default' }],
    activeSessionId: 'sess-1',
    profileName: 'default',
    ...(overrides.state || {}),
  };

  let minimized = false;
  let closed = false;
  let windowStateChangeCb = null;

  const desktopApi = overrides.desktopApi ?? {
    minimize: () => {
      minimized = true;
    },
    maximize: async () => {
      return true;
    },
    isMaximized: async () => true,
    close: () => {
      closed = true;
    },
    getSystemInfo: async () => ({
      platform: 'windows',
      appVersion: '1.2.3',
    }),
    onWindowStateChange: (cb) => {
      windowStateChangeCb = cb;
    },
  };

  const deps = {
    getState: () => state,
    render: () => {
      renderCount += 1;
    },
    getDesktopApi: () => desktopApi,
    t: (key) => key,
  };

  return {
    deps,
    state,
    desktopApi,
    getRenderCount: () => renderCount,
    isMinimized: () => minimized,
    isClosed: () => closed,
    triggerWindowStateChange: (ws) => windowStateChangeCb?.(ws),
  };
}

test('TitlebarController: getTitlebarSnapshot 正确提取快照与平台状态', () => {
  const { deps } = createMockDeps();
  const controller = createTitlebarController(deps);

  const snapshot = controller.getTitlebarSnapshot();
  assert.equal(snapshot.platform, 'windows');
  assert.equal(snapshot.isMaximized, false);
  assert.equal(snapshot.gatewayConnected, true);
  // 用户裁决（2026-11-20）：顶栏延迟数字已拔除，快照不得再携带 latencyMs，
  // 否则组件层会静默复活一条文字读数（渲染层已无该字段的消费者）。
  assert.equal('latencyMs' in snapshot, false, '快照不得再携带 statusBar 时代的 latencyMs 字段');
  assert.ok(snapshot.title.length > 0);
});

test('TitlebarController: 快照必须透传左栏与检查舱折叠态（顶栏几何的唯一驱动源）', () => {
  const { deps, state } = createMockDeps();
  const controller = createTitlebarController(deps);

  // 这两项驱动顶栏左段宽度与标题居中基准；一旦漏传，Titlebar 会按默认值渲染，
  // 展开态标题偏右 210px、折叠态左段宽度失真，且任何测试都不会变红。
  state.leftRailCollapsed = true;
  state.inspectorCollapsed = false;
  const snapshot = controller.getTitlebarSnapshot();
  assert.equal(snapshot.leftRailCollapsed, true, '必须透传 leftRailCollapsed');
  assert.equal(snapshot.inspectorCollapsed, false, '必须透传 inspectorCollapsed');

  state.leftRailCollapsed = false;
  state.inspectorCollapsed = true;
  const next = controller.getTitlebarSnapshot();
  assert.equal(next.leftRailCollapsed, false);
  assert.equal(next.inspectorCollapsed, true);
  assert.equal(next.rightPodMode, 'closed');
  assert.equal(next.runningSubagentCount, 0);

  const subagentController = createTitlebarController({
    ...deps,
    getRunningSubagentCount: () => 2,
  });
  state.rightPodMode = { kind: 'status' };
  state.inspectorCollapsed = false;
  const withStatus = subagentController.getTitlebarSnapshot();
  assert.equal(withStatus.rightPodMode, 'status');
  assert.equal(withStatus.runningSubagentCount, 2);
  assert.equal('leftRailLayout' in withStatus, false);
});

test('TitlebarController: 窗口最小化与关闭委托给 desktopApi', () => {
  const { deps, isMinimized, isClosed } = createMockDeps();
  const controller = createTitlebarController(deps);

  controller.onMinimizeWindow();
  assert.equal(isMinimized(), true);

  controller.onCloseWindow();
  assert.equal(isClosed(), true);
});

test('TitlebarController: onMaximizeWindow 切换最大化状态并触发 render', async () => {
  const { deps, state, getRenderCount } = createMockDeps();
  const controller = createTitlebarController(deps);

  await controller.onMaximizeWindow();
  assert.equal(state.isMaximized, true);
  assert.equal(getRenderCount(), 1);
});

test('TitlebarController: syncSystemWindow 同步平台信息并监听窗口状态', async () => {
  const { deps, state, triggerWindowStateChange, getRenderCount } = createMockDeps();
  const controller = createTitlebarController(deps);

  await controller.syncSystemWindow();
  assert.equal(state.platform, 'windows');
  assert.equal(state.appVersion, '1.2.3');
  assert.equal(state.isMaximized, true);

  // 模拟窗口反最大化事件
  triggerWindowStateChange({ isMaximized: false });
  assert.equal(state.isMaximized, false);
  assert.ok(getRenderCount() >= 1);
});

test('TitlebarController: syncSystemWindow 同步全屏状态并响应全屏切换广播', async () => {
  const { deps, state, triggerWindowStateChange } = createMockDeps({
    desktopApi: {
      minimize: () => {},
      maximize: async () => true,
      isMaximized: async () => true,
      isFullScreen: async () => true,
      close: () => {},
      getSystemInfo: async () => ({ platform: 'macos', appVersion: '0.1.0' }),
      onWindowStateChange: (cb) => {
        deps._wsCb = cb;
      },
    },
  });
  // 捕获回调以便触发
  let capturedCb = null;
  deps.getDesktopApi = () => ({
    minimize: () => {},
    maximize: async () => true,
    isMaximized: async () => true,
    isFullScreen: async () => true,
    close: () => {},
    getSystemInfo: async () => ({ platform: 'macos', appVersion: '0.1.0' }),
    onWindowStateChange: (cb) => {
      capturedCb = cb;
    },
  });

  const controller = createTitlebarController(deps);
  await controller.syncSystemWindow();
  assert.equal(state.platform, 'macos');
  assert.equal(state.isFullScreen, true);

  capturedCb?.({ isMaximized: false, isFullScreen: false });
  assert.equal(state.isFullScreen, false);
  assert.equal(state.isMaximized, false);
});

test('TitlebarController: syncSystemWindow 同步初始更新状态、订阅变更并按语言触发检查', async () => {
  let updateCb = null;
  const checkCallsEn = [];
  const depsA = createMockDeps({
    state: { lang: 'en' },
    desktopApi: {
      minimize: () => {},
      maximize: async () => true,
      isMaximized: async () => false,
      isFullScreen: async () => false,
      close: () => {},
      getSystemInfo: async () => ({ platform: 'windows', appVersion: '1.2.3' }),
      onWindowStateChange: () => {},
      getUpdateState: async () => ({ status: 'available', latestVersion: '2.0.0' }),
      onUpdateStateChange: (cb) => {
        updateCb = cb;
      },
      checkForUpdates: (opts) => {
        checkCallsEn.push(opts);
      },
    },
  });

  const controllerA = createTitlebarController(depsA.deps);
  await controllerA.syncSystemWindow();
  assert.deepEqual(depsA.state.appUpdate, { status: 'available', latestVersion: '2.0.0' });
  assert.deepEqual(checkCallsEn, [{ locale: 'en' }]);

  const rendersBefore = depsA.getRenderCount();
  updateCb?.({ status: 'downloading', downloadPercent: 60 });
  assert.deepEqual(depsA.state.appUpdate, { status: 'downloading', downloadPercent: 60 });
  assert.equal(depsA.getRenderCount(), rendersBefore + 1);

  updateCb?.(null);
  assert.deepEqual(depsA.state.appUpdate, { status: 'downloading', downloadPercent: 60 });
  assert.equal(depsA.getRenderCount(), rendersBefore + 1);

  const checkCallsZh = [];
  const depsB = createMockDeps({
    state: { lang: 'zh-CN' },
    desktopApi: {
      minimize: () => {},
      maximize: async () => false,
      isMaximized: async () => false,
      isFullScreen: async () => false,
      close: () => {},
      getSystemInfo: async () => ({ platform: 'windows', appVersion: '1.2.3' }),
      onWindowStateChange: () => {},
      getUpdateState: async () => null,
      checkForUpdates: (opts) => {
        checkCallsZh.push(opts);
      },
    },
  });

  const controllerB = createTitlebarController(depsB.deps);
  await controllerB.syncSystemWindow();
  assert.equal(depsB.state.appUpdate, undefined);
  assert.deepEqual(checkCallsZh, [{ locale: 'zh' }]);
});

test('TitlebarController: detectInitialPlatform 根据 desktopApi 推导平台', () => {
  assert.equal(detectInitialPlatform({}), 'windows');
  assert.equal(detectInitialPlatform(undefined), 'web');
});

test('TitlebarController: attaches pluginUpdateSummary and reflects updates in mergeLeftRailFooterSnapshot & fingerprint', async () => {
  const { mergeLeftRailFooterSnapshot, buildLeftRailFooterFingerprint } = await import('../../dist/renderer/titlebarController.mjs');
  let summary = {
    totalCount: 1,
    updateAvailableCount: 1,
    updatingCount: 0,
    restartManualCount: 0,
    hasUpdates: true,
    primaryGatewayId: 'gw_direct_1',
    items: [
      {
        gatewayId: 'gw_direct_1',
        gatewayName: 'Direct GW',
        isRelay: false,
        state: {
          gatewayId: 'gw_direct_1',
          installed: true,
          checkedAtMs: 1,
          phase: 'available',
          currentVersion: '0.1.9',
          currentSha: null,
          latestVersion: '0.1.10',
          latestSha: null,
          updateTarget: '0.1.10',
          updateAvailable: true,
          autoUpdateSupported: true,
          provenanceClass: 'git',
          manualCommand: null,
        },
      },
    ],
  };
  const { deps } = createMockDeps({
    state: {
      gatewayHealthSummary: {
        onlineCount: 1,
        aggregateStatus: 'connected',
        slots: [{ gatewayId: 'gw_direct_1', name: 'Direct GW', status: 'connected', connected: true }],
      },
    },
  });
  const controller = createTitlebarController({
    ...deps,
    getPluginUpdateSummary: () => summary,
  });
  const tb = controller.getTitlebarSnapshot();
  assert.equal(tb.pluginUpdateSummary?.hasUpdates, true);
  assert.equal(tb.gateways?.[0]?.pluginUpdateAvailable, true);
  assert.equal(tb.gateways?.[0]?.pluginUpdateTarget, '0.1.10');

  const rail = mergeLeftRailFooterSnapshot({ groupedModel: {}, collapsed: false, searchQuery: '' }, tb, undefined);
  assert.equal(rail.pluginUpdateSummary?.primaryGatewayId, 'gw_direct_1');

  const fpBefore = buildLeftRailFooterFingerprint(tb, undefined);
  const fpNullPrimaryFalseFlag = buildLeftRailFooterFingerprint(
    {
      ...tb,
      gateways: [{ gatewayId: 'gw_direct_1', name: 'Direct GW', status: 'connected', connected: true, pluginUpdateAvailable: false }],
      pluginUpdateSummary: { ...summary, primaryGatewayId: null },
    },
    undefined,
  );
  assert.notEqual(fpBefore, fpNullPrimaryFalseFlag);
  summary = undefined;
  const tbNone = controller.getTitlebarSnapshot();
  const fpNone = buildLeftRailFooterFingerprint(tbNone, undefined);
  assert.notEqual(fpBefore, fpNone);
});

