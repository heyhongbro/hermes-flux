/**
 * 启动自举与模块组装中心纯单测 (App Bootstrap Unit Test)
 * (packages/desktop/__tests__/unit/appBootstrap.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { HermesGatewayClient } from '../../../core/dist/index.js';
import {
  GATEWAY_REGISTRY_STORAGE_KEY,
  loadGatewayConfigs,
} from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import {
  clampLeftRailWidth,
  clampRail,
  clampStatusRailWidth,
  clampSubagentRailWidth,
  resolveRightRailSpec,
  restoreRailWidths,
  bindRailResizeEvents,
  bindInspectorTreeResizeHandle,
  clampInspectorTreeWidth,
  INSPECTOR_TREE_WIDTH,
  INSPECTOR_TREE_STORAGE_KEY,
  isConversationDemoMode,
  injectConversationDemo,
  createAppBootstrap,
  LEFT_RAIL_WIDTH,
  RIGHT_RAIL_WIDTH,
  STATUS_RAIL_WIDTH,
  SUBAGENT_RAIL_WIDTH,
} from '../../dist/renderer/bootstrap/appBootstrap.mjs';

function createMockDeps(overrides = {}) {
  let renderCount = 0;
  let connectCount = 0;
  let restoreCacheCount = 0;
  let syncSystemWindowCount = 0;
  const boots = [];

  const state = {
    theme: 'obsidian-gold',
    lang: 'zh',
    platform: 'windows',
    gatewayConnected: false,
    gatewayConnecting: false,
    profileName: 'default',
    messages: [],
    availableModels: [],
    modelCatalog: [],
    gatewayUrl: 'http://127.0.0.1:8080',
    ...(overrides.state || {}),
  };

  const desktopApi = overrides.desktopApi ?? {
    getDefaultGatewayConfig: async () => ({
      url: 'http://127.0.0.1:9999',
      profile: 'test-profile',
    }),
  };

  const deps = {
    getState: () => state,
    render: () => {
      renderCount += 1;
    },
    getDesktopApi: () => desktopApi,
    getGatewayClient: () => null,
    connect: () => {
      connectCount += 1;
    },
    restoreCacheToState: async () => {
      restoreCacheCount += 1;
    },
    refreshProfilesFromServer: async () => {},
    syncSystemWindow: async () => {
      syncSystemWindowCount += 1;
    },
    fontPreferences: { family: 'sans-serif', size: 14 },
    logBoot: (info) => {
      boots.push(info);
    },
  };

  return {
    deps,
    state,
    desktopApi,
    getRenderCount: () => renderCount,
    getConnectCount: () => connectCount,
    getRestoreCacheCount: () => restoreCacheCount,
    getSyncSystemWindowCount: () => syncSystemWindowCount,
    boots,
  };
}

test('AppBootstrap: clampLeftRailWidth 与 clampRail 边界防护与兜底', () => {
  // 左轨宽度夹取测试
  assert.equal(clampLeftRailWidth(null), LEFT_RAIL_WIDTH.defaultValue);
  assert.equal(clampLeftRailWidth('invalid'), LEFT_RAIL_WIDTH.defaultValue);
  assert.equal(clampLeftRailWidth('100'), LEFT_RAIL_WIDTH.min);
  assert.equal(clampLeftRailWidth('1000'), LEFT_RAIL_WIDTH.max);
  assert.equal(clampLeftRailWidth('300'), 300);

  // 通用轨宽度夹取测试
  assert.equal(clampRail(null, 200, 500, 300), 300);
  assert.equal(clampRail('150', 200, 500, 300), 200);
  assert.equal(clampRail('600', 200, 500, 300), 500);
  assert.equal(clampRail('350', 200, 500, 300), 350);
});

test('AppBootstrap: isConversationDemoMode 非 demo 环境安全回退', () => {
  assert.equal(isConversationDemoMode(), false);
});

test('AppBootstrap: injectConversationDemo 注入完整演示模型与对话消息', () => {
  const state = {
    gatewayConnected: false,
    gatewayConnecting: true,
    profileName: '',
    messages: [],
    availableModels: [],
    modelCatalog: [],
  };

  injectConversationDemo(state);

  assert.equal(state.gatewayConnected, true);
  assert.equal(state.gatewayConnecting, false);
  assert.equal(state.profileName, 'default');
  assert.ok(state.availableModels.length > 0);
  assert.ok(state.modelCatalog.length > 0);
  assert.ok(state.messages.length >= 4);
});

test('AppBootstrap: init 正常执行自举流水线，触发缓存恢复与连接建立', async () => {
  const { deps, boots, getConnectCount, getRestoreCacheCount, getSyncSystemWindowCount } = createMockDeps();
  const bootstrap = createAppBootstrap(deps);

  await bootstrap.init();

  assert.equal(boots.length, 1);
  assert.equal(getSyncSystemWindowCount(), 1);
  assert.equal(getRestoreCacheCount(), 1);
  assert.equal(getConnectCount(), 1);
});

test('AppBootstrap: RIGHT_RAIL_WIDTH 默认 640px，restoreRailWidths 与双击复位对齐该真值', () => {
  assert.equal(RIGHT_RAIL_WIDTH.min, 380);
  assert.equal(RIGHT_RAIL_WIDTH.defaultValue, 640);
  assert.deepEqual(restoreRailWidths(), {
    left: LEFT_RAIL_WIDTH.defaultValue,
    right: RIGHT_RAIL_WIDTH.defaultValue,
  });

  const savedDoc = globalThis.document;
  const savedWin = globalThis.window;
  const savedStorage = globalThis.localStorage;
  const rootProps = new Map();
  const store = new Map();
  const handle = { dataset: { railHandle: 'right' } };

  globalThis.window = { innerWidth: 1440, addEventListener() {}, removeEventListener() {} };
  globalThis.document = {
    documentElement: { style: { setProperty: (k, v) => rootProps.set(k, v) } },
    querySelectorAll: () => [handle],
  };
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  try {
    const restored = restoreRailWidths();
    assert.equal(restored.right, RIGHT_RAIL_WIDTH.defaultValue);
    assert.equal(rootProps.get('--rail-w-right'), '640px');

    bindRailResizeEvents();
    handle.ondblclick({ stopPropagation() {} });
    assert.equal(rootProps.get('--rail-w-right'), '640px');
    assert.equal(store.get('hermes_flux_rail_w_right'), '640');

    // 状态栏 / 子Agent 独立变量与夹取边界验证
    assert.equal(STATUS_RAIL_WIDTH.min, 264);
    assert.equal(STATUS_RAIL_WIDTH.defaultValue, 352);
    assert.equal(clampStatusRailWidth('288'), 288);
    assert.equal(clampStatusRailWidth('120'), 264);
    assert.equal(clampStatusRailWidth('900'), 400);
    assert.equal(SUBAGENT_RAIL_WIDTH.min, 360);
    assert.equal(SUBAGENT_RAIL_WIDTH.defaultValue, 420);
    assert.equal(clampSubagentRailWidth('200'), 360);
    assert.equal(clampSubagentRailWidth('800'), 560);
    assert.equal(resolveRightRailSpec('status').cssVar, '--rail-w-status');
    assert.equal(resolveRightRailSpec('subagent').cssVar, '--rail-w-subagent');
    assert.equal(resolveRightRailSpec('files').cssVar, '--rail-w-right');

    globalThis.document.getElementById = (id) =>
      id === 'flux-inspector-pod' ? { dataset: { podMode: 'status' } } : null;
    handle.ondblclick({ stopPropagation() {} });
    assert.equal(rootProps.get('--rail-w-status'), '352px');
    assert.equal(store.get('hermes_flux_rail_w_status'), '352');

    globalThis.document.getElementById = (id) =>
      id === 'flux-inspector-pod' ? { dataset: { podMode: 'subagent' } } : null;
    handle.ondblclick({ stopPropagation() {} });
    assert.equal(rootProps.get('--rail-w-subagent'), '420px');
    assert.equal(store.get('hermes_flux_rail_w_subagent'), '420');
  } finally {
    globalThis.document = savedDoc;
    globalThis.window = savedWin;
    globalThis.localStorage = savedStorage;
  }
});

test('AppBootstrap: setupGlobalEventListeners 统一接管焦点/可见性/网络/电源/移动桥事件并支持彻底卸载', async () => {
  const savedDoc = globalThis.document;
  const savedWin = globalThis.window;
  const savedNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const winListeners = new Map();
  const docListeners = new Map();
  const netListeners = new Map();
  let powerCb = null;
  let offPowerCalled = false;
  const wakeReasons = [];
  let pauseCalls = 0;
  let offlineCalls = 0;
  let fallbackProfileRefreshCalls = 0;

  const addTo = (map, type, fn) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  };
  const removeFrom = (map, type, fn) => {
    map.set(type, (map.get(type) ?? []).filter((f) => f !== fn));
  };
  const emit = (map, type, ev = {}) => {
    for (const fn of [...(map.get(type) ?? [])]) fn(ev);
  };

  let visibilityState = 'visible';
  const dataset = {};
  globalThis.document = {
    get visibilityState() { return visibilityState; },
    documentElement: { dataset, style: { setProperty() {}, removeProperty() {} } },
    addEventListener: (t, fn) => addTo(docListeners, t, fn),
    removeEventListener: (t, fn) => removeFrom(docListeners, t, fn),
  };
  globalThis.window = {
    addEventListener: (t, fn) => addTo(winListeners, t, fn),
    removeEventListener: (t, fn) => removeFrom(winListeners, t, fn),
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      connection: {
        addEventListener: (t, fn) => addTo(netListeners, t, fn),
        removeEventListener: (t, fn) => removeFrom(netListeners, t, fn),
      },
    },
  });

  try {
    const { deps, state } = createMockDeps();
    deps.getDesktopApi = () => ({
      onPowerEvent: (cb) => {
        powerCb = cb;
        return () => { offPowerCalled = true; };
      },
    });
    deps.onWakeOrRetry = (reason) => { wakeReasons.push(reason); };
    deps.onAppPause = () => { pauseCalls += 1; };
    deps.onNetworkOffline = () => { offlineCalls += 1; };

    const bootstrap = createAppBootstrap(deps);
    const cleanup = bootstrap.setupGlobalEventListeners();

    // focus 经过 250ms 防抖后唤醒（两次快速触发只执行一次）
    emit(winListeners, 'focus');
    emit(winListeners, 'focus');
    await new Promise((r) => setTimeout(r, 290));
    assert.deepEqual(wakeReasons, ['focus']);

    // visibilitychange hidden/visible
    visibilityState = 'hidden';
    emit(docListeners, 'visibilitychange');
    assert.equal(dataset.pageHidden, 'true');
    assert.equal(dataset.appHidden, 'true');
    assert.equal(pauseCalls, 1);

    visibilityState = 'visible';
    emit(docListeners, 'visibilitychange');
    assert.equal(dataset.pageHidden, undefined);
    assert.equal(dataset.appHidden, 'false');
    await new Promise((r) => setTimeout(r, 290));
    assert.equal(wakeReasons.at(-1), 'visibility');

    // pageshow persisted=false 忽略，persisted=true 立即唤醒
    emit(winListeners, 'pageshow', { persisted: false });
    emit(winListeners, 'pageshow', { persisted: true });
    assert.equal(wakeReasons.at(-1), 'pageshow');

    // online / offline / netinfo change
    emit(winListeners, 'offline');
    emit(winListeners, 'online');
    emit(netListeners, 'change');
    assert.equal(offlineCalls, 1);
    assert.deepEqual(wakeReasons.slice(-2), ['online', 'netinfo-change']);

    // 移动桥事件：pause / resume / network-change
    emit(winListeners, 'hermes-mobile-pause');
    emit(winListeners, 'hermes-mobile-resume');
    emit(winListeners, 'hermes-mobile-network-change', { detail: { connected: false } });
    emit(winListeners, 'hermes-mobile-network-change', { detail: { connected: true } });
    assert.equal(pauseCalls, 2);
    assert.equal(offlineCalls, 2);
    assert.deepEqual(wakeReasons.slice(-2), ['mobile-resume', 'mobile-network-change']);

    // Electron powerMonitor 事件：suspend / resume / unlock-screen
    powerCb?.('suspend');
    powerCb?.('resume');
    powerCb?.('unlock-screen');
    assert.equal(pauseCalls, 3);
    assert.deepEqual(wakeReasons.slice(-2), ['power-resume', 'power-unlock-screen']);

    // 卸载清理所有监听与挂起的防抖定时器
    emit(winListeners, 'focus');
    cleanup();
    assert.equal(offPowerCalled, true);
    assert.equal(winListeners.get('focus').length, 0);
    assert.equal(docListeners.get('visibilitychange').length, 0);
    assert.equal(netListeners.get('change').length, 0);

    // 未传入 onWakeOrRetry 时的回退行为，且 navigator=undefined 时安全跳过 network change 注册
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: undefined });
    const { deps: fallbackDeps, state: fState } = createMockDeps();
    fallbackDeps.getDesktopApi = () => ({});
    fallbackDeps.getGatewayClient = () => ({});
    fallbackDeps.refreshProfilesFromServer = async () => { fallbackProfileRefreshCalls += 1; };
    fState.isStreaming = false;
    const fbCleanup = createAppBootstrap(fallbackDeps).setupGlobalEventListeners();
    emit(winListeners, 'online');
    assert.equal(fallbackProfileRefreshCalls, 1);
    fbCleanup();
  } finally {
    globalThis.document = savedDoc;
    globalThis.window = savedWin;
    if (savedNavDesc) Object.defineProperty(globalThis, 'navigator', savedNavDesc);
    else delete globalThis.navigator;
  }
});

test('AppBootstrap: INSPECTOR_TREE_WIDTH 夹取、restoreRailWidths 恢复与 bindInspectorTreeResizeHandle 拖拽/键盘/双击调宽', () => {
  assert.deepEqual(INSPECTOR_TREE_WIDTH, { min: 200, max: 520, defaultValue: 280 });
  assert.equal(clampInspectorTreeWidth(null), 280);
  assert.equal(clampInspectorTreeWidth('90'), 200);
  assert.equal(clampInspectorTreeWidth('999'), 520);
  assert.equal(clampInspectorTreeWidth('400', 340), 340);

  const savedDoc = globalThis.document;
  const savedWin = globalThis.window;
  const savedLS = globalThis.localStorage;
  const savedGCS = globalThis.getComputedStyle;
  const savedRAF = globalThis.requestAnimationFrame;
  const savedCAF = globalThis.cancelAnimationFrame;

  const props = new Map();
  const attrs = new Map();
  const store = new Map([[INSPECTOR_TREE_STORAGE_KEY, '360']]);
  const winListeners = new Map();
  let containerWidth = 700;
  let capturedId = null;
  let releasedId = null;

  const handle = {
    closest: (sel) =>
      sel === '.inspector-floating-window'
        ? { getBoundingClientRect: () => ({ width: containerWidth }) }
        : null,
    setPointerCapture: (id) => { capturedId = id; },
    releasePointerCapture: (id) => { releasedId = id; },
    ondblclick: null,
    onkeydown: null,
    onpointerdown: null,
  };

  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
  };
  globalThis.document = {
    documentElement: {
      style: { setProperty: (k, v) => { props.set(k, v); } },
      setAttribute: (k, v) => { attrs.set(k, v); },
      removeAttribute: (k) => { attrs.delete(k); },
    },
    querySelector: (sel) => (sel === '[data-inspector-tree-handle="true"]' ? handle : null),
  };
  globalThis.window = {
    innerWidth: 1440,
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const arr = winListeners.get(t);
      if (arr) {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }
    },
  };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (k) => props.get(k) || '',
  });
  globalThis.requestAnimationFrame = (cb) => { cb(0); return 1; };
  globalThis.cancelAnimationFrame = () => {};

  try {
    const restored = restoreRailWidths();
    assert.deepEqual(restored, { left: LEFT_RAIL_WIDTH.defaultValue, right: RIGHT_RAIL_WIDTH.defaultValue });
    assert.equal(props.get('--inspector-tree-w'), '360px');

    bindInspectorTreeResizeHandle();
    assert.equal(typeof handle.onpointerdown, 'function');

    // 非主键忽略
    handle.onpointerdown({ button: 2, preventDefault() {}, stopPropagation() {} });
    assert.equal(attrs.get('data-rail-resizing'), undefined);

    // 主键拖拽，受容器 65% 上限（700 * 0.65 = 455）夹取
    handle.onpointerdown({
      button: 0,
      clientX: 300,
      pointerId: 7,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(capturedId, 7);
    assert.equal(attrs.get('data-rail-resizing'), 'inspector-tree');
    for (const fn of winListeners.get('pointermove') || []) {
      fn({ clientX: 600 });
    }
    assert.equal(props.get('--inspector-tree-w'), '455px');
    for (const fn of [...(winListeners.get('pointerup') || [])]) {
      fn({ pointerId: 7 });
    }
    assert.equal(releasedId, 7);
    assert.equal(store.get(INSPECTOR_TREE_STORAGE_KEY), '455');
    assert.equal(attrs.get('data-rail-resizing'), undefined);

    // 键盘微调 ArrowLeft / ArrowRight / Home
    let prevented = 0;
    handle.onkeydown({ key: 'ArrowLeft', preventDefault() { prevented += 1; } });
    assert.equal(props.get('--inspector-tree-w'), '439px');
    handle.onkeydown({ key: 'ArrowRight', preventDefault() { prevented += 1; } });
    assert.equal(props.get('--inspector-tree-w'), '455px');
    handle.onkeydown({ key: 'Home', preventDefault() { prevented += 1; } });
    assert.equal(props.get('--inspector-tree-w'), '280px');
    assert.equal(prevented, 3);

    // 双击复位
    props.set('--inspector-tree-w', '400px');
    handle.ondblclick({ stopPropagation() {} });
    assert.equal(props.get('--inspector-tree-w'), '280px');
    assert.equal(store.get(INSPECTOR_TREE_STORAGE_KEY), '280');

    // 无 querySelector / 未命中句柄 / 无 closest / 捕获抛错 / 未决 RAF 取消分支全覆盖
    globalThis.document.querySelector = undefined;
    bindInspectorTreeResizeHandle();
    globalThis.document.querySelector = () => null;
    bindInspectorTreeResizeHandle();

    let cancelledRaf = 0;
    const bareHandle = {
      setPointerCapture: () => { throw new Error('no capture'); },
      releasePointerCapture: () => { throw new Error('no release'); },
      ondblclick: null,
      onkeydown: null,
      onpointerdown: null,
    };
    globalThis.document.querySelector = () => bareHandle;
    globalThis.requestAnimationFrame = () => 99;
    globalThis.cancelAnimationFrame = (id) => { cancelledRaf = id; };
    bindInspectorTreeResizeHandle();
    bareHandle.onkeydown({ key: 'Enter', preventDefault() {} });
    bareHandle.onpointerdown({ button: 0, clientX: 100, pointerId: 1, preventDefault() {}, stopPropagation() {} });
    for (const fn of winListeners.get('pointermove') || []) {
      fn({ clientX: 250 });
      fn({ clientX: 400 });
    }
    for (const fn of [...(winListeners.get('pointercancel') || [])]) {
      fn({ pointerId: 1 });
    }
    assert.equal(cancelledRaf, 99);
    assert.equal(store.get(INSPECTOR_TREE_STORAGE_KEY), '520');
  } finally {
    globalThis.document = savedDoc;
    globalThis.window = savedWin;
    globalThis.localStorage = savedLS;
    globalThis.getComputedStyle = savedGCS;
    globalThis.requestAnimationFrame = savedRAF;
    globalThis.cancelAnimationFrame = savedCAF;
  }
});

test('TC-SW-P2-01: visibilitychange, online, and Capacitor Network wake immediately break backoff via probeOrWake + Happy Eyeballs', async (t) => {
  const savedDoc = globalThis.document;
  const savedWin = globalThis.window;
  const savedNav = globalThis.navigator;

  const docListeners = new Map();
  const winListeners = new Map();
  const addTo = (m, t, fn) => {
    const arr = m.get(t) || [];
    arr.push(fn);
    m.set(t, arr);
  };
  const removeFrom = (m, t, fn) => {
    const arr = m.get(t) || [];
    m.set(t, arr.filter((x) => x !== fn));
  };
  const emit = (m, t, ev = {}) => {
    for (const fn of [...(m.get(t) || [])]) fn(ev);
  };

  let visibilityState = 'hidden';
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() {
        return visibilityState;
      },
      documentElement: { dataset: {} },
      addEventListener: (t, fn) => addTo(docListeners, t, fn),
      removeEventListener: (t, fn) => removeFrom(docListeners, t, fn),
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      addEventListener: (t, fn) => addTo(winListeners, t, fn),
      removeEventListener: (t, fn) => removeFrom(winListeners, t, fn),
    },
  });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: undefined });

  const sockets = [];
  const savedWs = globalThis.WebSocket;
  globalThis.WebSocket = class FakeWs {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      sockets.push(this);
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  };

  let cleanup = null;
  let client = null;
  const probeReasons = [];
  const raceTriggers = [];

  try {
    client = new HermesGatewayClient({
      url: 'ws://127.0.0.1:9119/api/ws',
      candidateUrls: ['ws://127.0.0.1:9119/api/ws', 'wss://inst-p2.relay.hermes.internal/api/ws'],
      enableHeartbeat: false,
      enableLifecycleWake: false,
    });

    const triggerHappyEyeballs = async (reason) => {
      probeReasons.push(reason);
      raceTriggers.push(reason);
      const res = await client.probeOrWake(reason);
      return res;
    };

    const { deps } = createMockDeps();
    deps.getDesktopApi = () => ({});
    deps.getGatewayClient = () => client;
    deps.onWakeOrRetry = (reason) => {
      void triggerHappyEyeballs(reason);
    };

    const bootstrap = createAppBootstrap(deps);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    cleanup = bootstrap.setupGlobalEventListeners();

    for (const [label, fireWake] of [
      ['visibility', () => {
        visibilityState = 'visible';
        emit(docListeners, 'visibilitychange');
      }],
      ['online', () => emit(winListeners, 'online')],
      ['mobile-network-change', () => emit(winListeners, 'hermes-mobile-network-change', { detail: { connected: true } })],
    ]) {
      // Put client in backed-off RECONNECTING state (attemptCount = 5)
      client['teardownDeadSocket']('sim-drop');
      client['fsm'].transitionTo('RECONNECTING');
      client['fsm']['attemptCount'] = 5;
      const beforeSockets = sockets.length;

      fireWake();
      // visibility uses a tiny 250ms debounce while online/Capacitor Network fire immediately
      t.mock.timers.tick(300);
      await Promise.resolve();

      assert.equal(client['fsm']['attemptCount'], 0, `${label} must immediately reset exponential backoff attemptCount`);
      assert.ok(probeReasons.includes(label), `${label} must invoke probeOrWake(${label})`);
      assert.ok(raceTriggers.includes(label), `${label} must trigger Happy Eyeballs candidate reconnect`);
      assert.ok(sockets.length > beforeSockets, `${label} must open a new socket without waiting out backoff`);
      if (label === 'visibility') visibilityState = 'hidden';
    }
  } finally {
    t.mock.timers.reset();
    cleanup?.();
    client?.disconnect();
    globalThis.document = savedDoc;
    globalThis.window = savedWin;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: savedNav });
    globalThis.WebSocket = savedWs;
  }
});

test('AppBootstrap: hermes_flux_gateways_v1 为 [] 时禁止复活默认网关，为 null 时先 await 恢复缓存再建连', async () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    const emptyLs = {
      data: new Map([[GATEWAY_REGISTRY_STORAGE_KEY, '[]']]),
      getItem(k) { return this.data.has(k) ? this.data.get(k) : null; },
      setItem(k, v) { this.data.set(k, String(v)); },
      removeItem(k) { this.data.delete(k); },
    };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: emptyLs });
    let defaultCfgCalls = 0;
    const { deps, state } = createMockDeps({
      state: { gatewayUrl: '' },
      desktopApi: {
        getDefaultGatewayConfig: async () => {
          defaultCfgCalls += 1;
          return { url: 'http://127.0.0.1:9999', profile: 'default' };
        },
      },
    });
    await createAppBootstrap(deps).init();
    assert.equal(defaultCfgCalls, 0);
    assert.equal(state.gatewayUrl, '');
    assert.equal(loadGatewayConfigs(emptyLs).length, 0);

    const freshLs = {
      data: new Map(),
      getItem(k) { return this.data.has(k) ? this.data.get(k) : null; },
      setItem(k, v) { this.data.set(k, String(v)); },
      removeItem(k) { this.data.delete(k); },
    };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: freshLs });
    const order = [];
    const { deps: d2, state: s2 } = createMockDeps({
      state: { gatewayUrl: '' },
      desktopApi: {
        getDefaultGatewayConfig: async () => ({ url: 'http://127.0.0.1:9999', profile: 'test-p' }),
      },
    });
    d2.restoreCacheToState = async () => {
      await Promise.resolve();
      order.push('restored');
    };
    d2.connect = () => { order.push('connected'); };
    await createAppBootstrap(d2).init();
    assert.equal(s2.gatewayUrl, 'http://127.0.0.1:9999');
    assert.equal(loadGatewayConfigs(freshLs).length, 1);
    assert.deepEqual(order, ['restored', 'connected']);

    // Startup sequence hydrates relay account locally BEFORE restoreCacheToState & connect, then triggers background sync after connect
    const bootOrder = [];
    let resolveSync;
    const { deps: d3 } = createMockDeps();
    d3.hydrateRelayAccount = async () => {
      await Promise.resolve();
      bootOrder.push('relay-hydrated');
    };
    d3.restoreCacheToState = async () => {
      bootOrder.push('cache-restored');
    };
    d3.connect = () => {
      bootOrder.push('connected');
    };
    d3.syncRelayAccount = () => {
      bootOrder.push('relay-sync-started');
      return new Promise((r) => {
        resolveSync = r;
      });
    };
    await createAppBootstrap(d3).init();
    assert.deepEqual(bootOrder, ['relay-hydrated', 'cache-restored', 'connected', 'relay-sync-started']);
    resolveSync?.();
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete globalThis.localStorage;
  }
});

test('AppBootstrap: deduplicates unchanged hermes-mobile-network-change and filters navigator.connection rtt/downlink jitter', () => {
  const savedDoc = globalThis.document;
  const savedWin = globalThis.window;
  const savedNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const docListeners = new Map();
  const winListeners = new Map();
  const netListeners = new Map();
  const addTo = (map, type, fn) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  };
  const removeFrom = (map, type, fn) => {
    map.set(type, (map.get(type) ?? []).filter((f) => f !== fn));
  };
  const emit = (map, type, ev = {}) => {
    for (const fn of [...(map.get(type) ?? [])]) fn(ev);
  };

  globalThis.document = {
    visibilityState: 'visible',
    documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } },
    addEventListener: (t, fn) => addTo(docListeners, t, fn),
    removeEventListener: (t, fn) => removeFrom(docListeners, t, fn),
  };
  globalThis.window = {
    addEventListener: (t, fn) => addTo(winListeners, t, fn),
    removeEventListener: (t, fn) => removeFrom(winListeners, t, fn),
  };

  try {
    // 2A-1: downlink-only telemetry object without type change must not emit netinfo-change
    const wakeReasons = [];
    let offlineCalls = 0;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        connection: {
          downlink: 10,
          addEventListener: (t, fn) => addTo(netListeners, t, fn),
          removeEventListener: (t, fn) => removeFrom(netListeners, t, fn),
        },
      },
    });
    const { deps: depsDownlink } = createMockDeps();
    depsDownlink.onWakeOrRetry = (reason) => { wakeReasons.push(reason); };
    depsDownlink.onNetworkOffline = () => { offlineCalls += 1; };
    const cleanupDownlink = createAppBootstrap(depsDownlink).setupGlobalEventListeners();
    emit(netListeners, 'change');
    assert.deepEqual(wakeReasons, []);
    cleanupDownlink();

    // 2A-2: full telemetry object filters rtt jitter, ignores type='none', fires on type switch, and skips when hermesMobile is present
    const connObj = {
      type: 'wifi',
      effectiveType: '4g',
      rtt: 80,
      addEventListener: (t, fn) => addTo(netListeners, t, fn),
      removeEventListener: (t, fn) => removeFrom(netListeners, t, fn),
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { connection: connObj },
    });
    const { deps } = createMockDeps();
    deps.onWakeOrRetry = (reason) => { wakeReasons.push(reason); };
    deps.onNetworkOffline = () => { offlineCalls += 1; };
    const cleanup = createAppBootstrap(deps).setupGlobalEventListeners();

    connObj.rtt = 140;
    emit(netListeners, 'change');
    assert.deepEqual(wakeReasons, []);

    connObj.type = 'none';
    emit(netListeners, 'change');
    assert.deepEqual(wakeReasons, []);

    connObj.type = 'cellular';
    emit(netListeners, 'change');
    assert.deepEqual(wakeReasons, ['netinfo-change']);

    globalThis.window.hermesMobile = {};
    connObj.type = 'wifi';
    emit(netListeners, 'change');
    assert.deepEqual(wakeReasons, ['netinfo-change']);
    delete globalThis.window.hermesMobile;

    // 2B: renderer defense-in-depth on hermes-mobile-network-change
    emit(winListeners, 'hermes-mobile-network-change', {
      detail: { connected: true, connectionType: 'wifi', previousType: 'wifi' },
    });
    assert.deepEqual(wakeReasons, ['netinfo-change']);

    emit(winListeners, 'hermes-mobile-network-change', {
      detail: { connected: true, connectionType: 'cellular', previousType: 'wifi' },
    });
    assert.deepEqual(wakeReasons, ['netinfo-change', 'mobile-network-change']);

    emit(winListeners, 'hermes-mobile-network-change', {
      detail: { connected: true, connectionType: 'cellular', previousType: 'wifi' },
    });
    assert.deepEqual(wakeReasons, ['netinfo-change', 'mobile-network-change']);

    emit(winListeners, 'hermes-mobile-network-change', {
      detail: { connected: false, connectionType: 'none', previousType: 'cellular' },
    });
    emit(winListeners, 'hermes-mobile-network-change', {
      detail: { connected: false, connectionType: 'none', previousType: 'cellular' },
    });
    assert.equal(offlineCalls, 1);

    emit(winListeners, 'hermes-mobile-network-change', {
      detail: { connected: true, connectionType: 'cellular', previousType: 'none' },
    });
    assert.deepEqual(wakeReasons, ['netinfo-change', 'mobile-network-change', 'mobile-network-change']);

    cleanup();
  } finally {
    globalThis.document = savedDoc;
    globalThis.window = savedWin;
    if (savedNavDesc) Object.defineProperty(globalThis, 'navigator', savedNavDesc);
    else delete globalThis.navigator;
  }
});
