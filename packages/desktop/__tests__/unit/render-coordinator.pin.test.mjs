/**
 * 渲染协调器「提交后单在途贴底 pin」补充契约测试 (Render Coordinator Pin Contract)
 * (packages/desktop/__tests__/unit/render-coordinator.pin.test.mjs)
 *
 * 【设计意图 (Why)】
 *   主测试文件冻结在体积上限（1519 行），pin 句柄与观察器接线的剩余缺口单独落此文件：
 *     1. 协调器级提交后观察器接线（reassertActivePin 观察器工厂装配）；
 *     2. 缺失 #conversation-stream / 样式 API 缺失时 arm 与 cleanup 必须安全；
 *     3. 取消后旧帧不得再写 scrollTop；重叠 pin 的 cleanup 不得误清新 pin；
 *     4. suppressPinBottomOnce / pendingScrollToBottom 单次语义与 fallbackAnchor；
 *     5. 三条渲染分支（移动端 / 首次全量 / 增量）的武装调用点。
 * 【约束与规则 (Rules)】
 *   - 每条用例独立安装并还原 DOM / 观察器 / rAF 全局桩；
 *   - 不使用真实定时器休眠，rAF 全部由本地队列确定性推进。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGroupedLeftRailModel } from '@hermes-flux/ui';
import { createRenderCoordinator } from '../../dist/renderer/renderCoordinator.mjs';

function createHarness(overrides = {}) {
  const messages = [
    { id: 'm-1', role: 'user', content: 'hello' },
    { id: 'm-2', role: 'assistant', content: 'world', displayKind: 'assistant' },
    { id: 'm-3', role: 'assistant', content: 'steer tool call', displayKind: 'hidden' },
  ];

  const state = {
    activeSessionId: 'sess-test',
    activeFocus: { type: 'session', sessionId: 'sess-test' },
    messages,
    gatewayConnected: true,
    gatewayConnecting: false,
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
    modelSearchQuery: '', selectedModel: 'auto', reasoningLevel: 'medium', settingsSection: 'appearance',
    conversationWidth: 'wide',
    slashPopperOpen: false, theme: 'obsidian-gold', username: '', gatewayUrl: 'http://localhost', modelCatalogHash: '',
  };

  const messageWindowManager = {
    ensureMessageWindow: () => {},
    getMessageWindowStart: () => 0,
    getMessageWindowEnd: () => messages.length,
    computeContentOffsetPx: () => 0,
    computeVirtualHeightPx: () => 300,
    scheduleVirtualHeightSync: () => {},
    markProgrammaticScroll: () => {},
  };

  const modalInteractionController = {
    renderTaskModalHtml: () => '<!-- task modal -->',
    updateModals: () => {},
  };

  const coordinator = createRenderCoordinator({
    getState: () => state,
    messageWindowManager,
    modalInteractionController,
    isStreamingActiveForCurrentSession: () => false,
    resolveSessionKnownFiles: () => ['file-a.ts'],
    getTitlebarSnapshot: () => ({ title: 'Flux' }),
    getLeftRailSnapshot: () => ({ items: [] }),
    createLeftRailActions: () => ({}),
    getPromptNavigatorSnapshot: () => ({ entries: [] }),
    createPromptNavigatorActions: () => ({}),
    rebuildPromptEntries: () => {},
    syncPromptNavigatorMeta: () => {},
    syncPromptNavigator: () => {},
    syncReactSettings: () => {},
    ensureSettingsSectionData: () => {},
    syncAgentPresenceHost: () => {},
    syncAgentPresence: () => {},
    captureStreamAnchor: () => ({ sessionId: 'sess-test', id: 'm-1', offset: 0, rawScrollTop: 0 }),
    applyStreamAnchor: () => {},
    stabilizeStreamAnchor: () => {},
    isStreamNearBottom: () => true,
    syncStreamBottomInset: () => {},
    settleInitialBottom: () => {},
    isSessionEnterPending: () => false,
    settleSessionEnter: () => {},
    bindEvents: () => {},
    syncComposerPoppers: () => {},
    ...overrides,
  });

  return { state, messageWindowManager, coordinator };
}

/** 构造带可观测 style / 监听器集合的流容器。 */
function makeObservableStream(id, initialHeight, clientHeight) {
  const props = new Map();
  const listeners = new Map();
  const addedOpts = new Map();
  let scrollTop = 0;
  let scrollTopWrites = 0;
  const el = {
    id,
    scrollHeight: initialHeight,
    clientHeight,
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
    style: {
      setProperty: (name, value) => props.set(name, value),
      getPropertyValue: (name) => props.get(name) ?? '',
      removeProperty: (name) => props.delete(name),
    },
    addEventListener: (type, fn, opts) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      addedOpts.set(type, opts);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
  };
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    enumerable: true,
    get: () => scrollTop,
    set: (value) => {
      scrollTopWrites += 1;
      scrollTop = value;
    },
  });
  return {
    el,
    props,
    listeners,
    addedOpts,
    getScrollTopWrites: () => scrollTopWrites,
    resetScrollTopWrites: () => {
      scrollTopWrites = 0;
    },
  };
}

function installDomStub(options = {}) {
  const {
    withStream = true,
    withMessageHost = false,
    withCanvas = false,
    raf = 'immediate',
  } = options;
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    raf: globalThis.requestAnimationFrame,
    gcs: globalThis.getComputedStyle,
    htmlElement: globalThis.HTMLElement,
  };
  const elements = new Map();
  const rafQueue = [];
  const makeEl = (id) => ({
    id,
    innerHTML: '',
    className: '',
    style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {} },
    dataset: {},
    children: [],
    childElementCount: 0,
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild() {},
    removeChild() {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    blur() {},
    click() {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
  });

  const root = makeEl('flux-app-root');
  elements.set('flux-app-root', root);
  if (withStream) elements.set('conversation-stream', makeEl('conversation-stream'));

  const bodyContainer = makeEl('flux-body-container');
  let bodyProbeCount = 0;
  root.querySelector = (selector) => {
    if (selector !== '.flux-body-container') return null;
    bodyProbeCount += 1;
    return bodyProbeCount > 1 ? bodyContainer : null;
  };

  const messageHost = withMessageHost ? makeEl('react-message-list-host') : null;
  const canvas = withCanvas ? makeEl('conv-canvas') : null;
  // 观察器接线只需宿主在 ensure() 时可见；随后 React 挂载阶段必须回 null，
  // 否则 Node 环境会真的 createRoot（无 DOM 内核，必然抛 "not a DOM element"）。
  let messageHostProbes = 0;

  const rootAttrs = new Map();
  const rootProps = new Map();
  globalThis.document = {
    getElementById: (id) => {
      if (id === 'react-message-list-host' && messageHost) {
        messageHostProbes += 1;
        return messageHostProbes === 1 ? messageHost : null;
      }
      return elements.get(id) ?? null;
    },
    querySelector: (selector) => (selector === '.conv-canvas' && canvas ? canvas : null),
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
    removeEventListener() {},
    documentElement: {
      style: {
        setProperty(name, value) { rootProps.set(name, value); },
        getPropertyValue: () => '',
        removeProperty() {},
      },
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute(name, value) { rootAttrs.set(name, value); },
      getAttribute: () => null,
      removeAttribute() {},
    },
    activeElement: null,
    body: makeEl('body'),
    head: makeEl('head'),
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  if (raf === 'queue') {
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
  } else {
    globalThis.requestAnimationFrame = (cb) => {
      cb();
      return 1;
    };
  }
  globalThis.getComputedStyle = () => ({ paddingBottom: '0px', getPropertyValue: () => '' });
  globalThis.HTMLElement = saved.htmlElement ?? class HTMLElement {};

  return {
    elements,
    rootAttrs,
    rootProps,
    rafQueue,
    messageHost,
    canvas,
    flushRaf(limit = 30) {
      let steps = 0;
      while (rafQueue.length > 0 && steps < limit) {
        rafQueue.shift()();
        steps += 1;
      }
      return steps;
    },
    /** 预置 data-theme，避免换肤清理帧混入 rAF 队列。 */
    primeThemeAttr() {
      globalThis.document.documentElement.getAttribute = (name) => (name === 'data-theme' ? 'obsidian-gold' : null);
      return this;
    },
    restore: () => {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.requestAnimationFrame = saved.raf;
      globalThis.getComputedStyle = saved.gcs;
      globalThis.HTMLElement = saved.htmlElement;
    },
  };
}

function installObserverStub() {
  const saved = { mo: globalThis.MutationObserver, ro: globalThis.ResizeObserver };
  const mutations = [];
  const resizes = [];
  const targets = [];
  class TrackedMutation {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.target = null;
      mutations.push(this);
    }
    observe(target) {
      this.active = true;
      this.target = target;
      targets.push({ kind: 'mutation', target });
    }
    disconnect() {
      this.active = false;
    }
    fire() {
      if (this.active) this.cb([]);
    }
  }
  class TrackedResize {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.target = null;
      resizes.push(this);
    }
    observe(target) {
      this.active = true;
      this.target = target;
      targets.push({ kind: 'resize', target });
    }
    disconnect() {
      this.active = false;
    }
    fire() {
      if (this.active) this.cb([]);
    }
  }
  globalThis.MutationObserver = TrackedMutation;
  globalThis.ResizeObserver = TrackedResize;
  return {
    mutations,
    resizes,
    targets,
    restore: () => {
      globalThis.MutationObserver = saved.mo;
      globalThis.ResizeObserver = saved.ro;
    },
  };
}

test('RenderCoordinator pin - 单在途贴底句柄与观察器接线补充契约', async (t) => {
  await t.test('P1. 协调器级提交后观察器按 deps.reassertActivePin 接线，宿主/画布各自 observe 并合并一次 reassert', () => {
    const dom = installDomStub({ withMessageHost: true, withCanvas: true, raf: 'queue' }).primeThemeAttr();
    const observers = installObserverStub();
    try {
      const reasserts = [];
      let enterPending = true;
      const { coordinator } = createHarness({
        isSessionEnterPending: () => enterPending,
        reassertActivePin: () => reasserts.push(1),
      });

      coordinator.render();

      assert.equal(observers.mutations.length, 1, 'render() 必须通过协调器接线为消息宿主建立 MutationObserver');
      assert.equal(observers.mutations[0].target, dom.messageHost, 'MutationObserver 必须观察 #react-message-list-host 本身');
      assert.equal(observers.resizes.length, 1, 'render() 必须为 .conv-canvas 建立 ResizeObserver');
      assert.equal(observers.resizes[0].target, dom.canvas, 'ResizeObserver 必须观察 .conv-canvas');

      // 宿主变更 + 画布变更在同一帧内：只允许合并成一次 reassertActivePin
      observers.mutations[0].fire();
      observers.resizes[0].fire();
      assert.equal(reasserts.length, 0, 'reassert 必须延后到排队的 rAF 帧执行');
      dom.flushRaf();
      assert.equal(reasserts.length, 1, '同一帧内多次提交后变更只能触发一次 reassertActivePin');

      // 无挂起进入计划时回调必须纯 no-op
      enterPending = false;
      observers.mutations[0].fire();
      assert.equal(dom.rafQueue.length, 0, '无挂起进入计划时不得排对齐帧');

      coordinator.dispose();
      assert.equal(observers.mutations[0].active, false, 'dispose() 必须断开协调器持有的 MutationObserver');
      assert.equal(observers.resizes[0].active, false, 'dispose() 必须断开协调器持有的 ResizeObserver');
    } finally {
      observers.restore();
      dom.restore();
    }
  });

  await t.test('P2. 缺失 #conversation-stream 时 arm 与 cleanup 必须安全降级且不注册任何监听', () => {
    const dom = installDomStub({ withStream: false, raf: 'queue' }).primeThemeAttr();
    try {
      const seenStreams = [];
      const { coordinator, state } = createHarness({
        isSessionEnterPending: () => false,
        isStreamNearBottom: (el) => {
          seenStreams.push(el);
          return true;
        },
      });

      assert.doesNotThrow(() => coordinator.render(), '缺少滚动容器时 arm 不得抛错');
      assert.equal(seenStreams[0], null, 'isStreamNearBottom 必须收到 null 而不是伪造容器');
      assert.doesNotThrow(() => dom.flushRaf(), '缺少滚动容器时 pin 首帧必须安全退出');

      state.messages.push({ id: 'm-extra', role: 'assistant', content: 'extra' });
      assert.doesNotThrow(() => coordinator.render(), '缺少滚动容器时增量分支 arm 同样不得抛错');
      assert.doesNotThrow(() => coordinator.dispose(), '缺少滚动容器时 cleanup 不得抛错');
    } finally {
      dom.restore();
    }
  });

  await t.test('P3. 流容器缺少 style / setProperty / removeProperty 时可选链必须保证 arm 与 cleanup 安全', () => {
    const dom = installDomStub({ raf: 'queue' }).primeThemeAttr();
    try {
      const stream = dom.elements.get('conversation-stream');
      const listenerTypes = [];
      stream.addEventListener = (type) => listenerTypes.push(type);
      stream.removeEventListener = () => {};

      // 场景 A：style 整体缺失 -> `style?.setProperty?.(...)` / `style?.removeProperty?.(...)` 必须短路
      stream.style = undefined;
      const { coordinator } = createHarness({
        isSessionEnterPending: () => false,
        isStreamNearBottom: () => true,
      });
      assert.doesNotThrow(() => coordinator.render(), 'style 缺失时 arm 必须短路而不是抛错');
      assert.doesNotThrow(() => coordinator.dispose(), 'style 缺失时 cleanup 同样必须短路');

      // 场景 B：style 存在但 API 缺失 -> `setProperty?.` / `removeProperty?.` 必须短路
      stream.style = {};
      const second = createHarness({
        isSessionEnterPending: () => false,
        isStreamNearBottom: () => true,
      });
      assert.doesNotThrow(() => second.coordinator.render(), '缺少 setProperty 时 arm 必须短路');
      assert.doesNotThrow(() => second.coordinator.dispose(), '缺少 removeProperty 时 cleanup 必须短路');

      assert.deepEqual(listenerTypes.slice(0, 3), ['wheel', 'pointerdown', 'touchstart'], '即使样式 API 缺失，手势监听仍必须完整注册');
    } finally {
      dom.restore();
    }
  });

  await t.test('P4. 取消在途 pin 后旧帧必须因 handle 失效而停止写 scrollTop', () => {
    const dom = installDomStub({ raf: 'queue' }).primeThemeAttr();
    try {
      const stream = makeObservableStream('conversation-stream', 2000, 800);
      dom.elements.set('conversation-stream', stream.el);

      let nearBottom = true;
      const { coordinator, state } = createHarness({
        isSessionEnterPending: () => false,
        isStreamNearBottom: () => nearBottom,
      });

      coordinator.render();
      assert.equal(stream.props.get('overflow-anchor'), 'none');
      dom.rafQueue.shift()(); // 外层 rAF -> pin 第 1 帧（写一次 scrollTop），自排第 2 帧
      assert.equal(stream.getScrollTopWrites(), 1);

      // 非贴底消息变更 -> 取消旧 pin（不得武装新 pin）
      nearBottom = false;
      state.messages.push({ id: 'm-cancel', role: 'assistant', content: 'cancel' });
      coordinator.render();
      assert.equal(stream.props.has('overflow-anchor'), false, '取消必须立即剥离 overflow-anchor');

      stream.resetScrollTopWrites();
      dom.flushRaf();
      assert.equal(stream.getScrollTopWrites(), 0, '被取消的 pin 残余帧必须因 handle 失效而停止贴底写入');
    } finally {
      dom.restore();
    }
  });

  await t.test('P5. suppressPinBottomOnce 单次生效、pendingScrollToBottom 单次消费与 #conversation-stream 精确取用', () => {
    const dom = installDomStub({ raf: 'queue' }).primeThemeAttr();
    try {
      const stream = makeObservableStream('conversation-stream', 2000, 800);
      dom.elements.set('conversation-stream', stream.el);
      const seenStreams = [];
      const { coordinator, state } = createHarness({
        isSessionEnterPending: () => false,
        isStreamNearBottom: (el) => {
          seenStreams.push(el);
          return false;
        },
      });

      // 1. 抑制一次 + 强制贴底：抑制必须胜出，本轮不得武装
      coordinator.setSuppressPinBottomOnce(true);
      coordinator.setPendingScrollToBottom(true);
      coordinator.render();
      assert.equal(stream.props.has('overflow-anchor'), false, 'suppressPinBottomOnce 必须抑制本轮的强制贴底武装');
      assert.equal(seenStreams.at(-1), stream.el, '必须按 #conversation-stream 精确取用滚动容器');

      // 2. 抑制已消费 + 再次强制贴底：本轮必须恢复武装
      state.messages.push({ id: 'm-suppress-2', role: 'assistant', content: 'after-suppress' });
      coordinator.setPendingScrollToBottom(true);
      coordinator.render();
      assert.equal(stream.props.get('overflow-anchor'), 'none', '抑制标志必须单次消费，下一轮强制贴底必须重新武装');

      // 3. pendingScrollToBottom 也必须单次消费：本轮无强制请求且非贴底时不得武装
      dom.flushRaf();
      state.messages.push({ id: 'm-suppress-3', role: 'assistant', content: 'no-force' });
      coordinator.render();
      assert.equal(stream.props.has('overflow-anchor'), false, 'pendingScrollToBottom 必须单次消费，不得让后续渲染误判为强制贴底');
    } finally {
      dom.restore();
    }
  });

  await t.test('P6. 非消息变更渲染不得取消仍在途的 pin（capture 且 messagesChanged=false）', () => {
    const dom = installDomStub({ raf: 'queue' }).primeThemeAttr();
    try {
      const stream = makeObservableStream('conversation-stream', 2000, 800);
      dom.elements.set('conversation-stream', stream.el);
      let nearBottom = true;
      const { coordinator } = createHarness({
        isSessionEnterPending: () => false,
        isStreamNearBottom: () => nearBottom,
      });

      coordinator.render();
      assert.equal(stream.props.get('overflow-anchor'), 'none');
      dom.rafQueue.shift()(); // 让 pin 进入第 2 帧在途状态

      nearBottom = false;
      const queuedBefore = dom.rafQueue.length;
      coordinator.render();
      assert.equal(
        stream.props.get('overflow-anchor'),
        'none',
        '消息未变且未武装新 pin 时，旧 pin 的在途句柄绝不能被误取消',
      );
      assert.equal(dom.rafQueue.length, queuedBefore, '消息未变时不得排新的推进帧');

      coordinator.dispose();
      assert.equal(stream.props.has('overflow-anchor'), false, 'dispose() 最终必须释放该 pin');
    } finally {
      dom.restore();
    }
  });

  await t.test('P7. 进入期 fallbackAnchor 必须以当前会话 key 兜底并透出 id=null', () => {
    const dom = installDomStub({ raf: 'queue' }).primeThemeAttr();
    try {
      const logs = [];
      const { coordinator } = createHarness({
        isSessionEnterPending: () => true,
        logRender: { debug: (name, meta) => logs.push([name, meta]) },
      });

      coordinator.render();
      assert.equal(logs.length, 1);
      assert.equal(logs[0][1].anchor, null, '进入期不捕获旧 DOM，日志锚点必须来自 fallbackAnchor（id=null）');
      assert.equal(logs[0][1].pinBottom, false, '进入期永不贴底');
    } finally {
      dom.restore();
    }
  });

  await t.test('P8. 移动端分支必须在 renderMobileShell 之前武装 pin，且非贴底时不武装', () => {
    const saved = {
      document: globalThis.document,
      window: globalThis.window,
      raf: globalThis.requestAnimationFrame,
      gcs: globalThis.getComputedStyle,
      htmlElement: globalThis.HTMLElement,
    };
    const makeMockEl = (id) => ({
      id,
      style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {} },
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      getAttribute: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
    });
    const mobileHostEl = makeMockEl('react-mobile-root-host');
    const rootEl = makeMockEl('flux-app-root');
    let mobileMounted = false;
    rootEl.querySelector = (sel) => {
      if (sel === '#react-mobile-root-host') return mobileMounted ? mobileHostEl : null;
      return null;
    };
    Object.defineProperty(rootEl, 'innerHTML', {
      set() { mobileMounted = true; },
      get() { return mobileMounted ? '<div id="react-mobile-root-host"></div>' : ''; },
      configurable: true,
    });

    const streamProps = new Map();
    const streamEl = makeMockEl('conversation-stream');
    streamEl.style = {
      setProperty: (name, value) => streamProps.set(name, value),
      getPropertyValue: (name) => streamProps.get(name) ?? '',
      removeProperty: (name) => streamProps.delete(name),
    };
    const elements = new Map([['flux-app-root', rootEl], ['conversation-stream', streamEl]]);
    globalThis.document = {
      getElementById: (id) => elements.get(id) ?? null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeMockEl(tag),
      addEventListener() {},
      removeEventListener() {},
      documentElement: makeMockEl('html'),
      activeElement: null,
      body: makeMockEl('body'),
      head: makeMockEl('head'),
    };
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
    const rafQueue = [];
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    globalThis.getComputedStyle = () => ({ paddingBottom: '0px', getPropertyValue: () => '' });
    globalThis.HTMLElement = saved.htmlElement ?? class HTMLElement {};

    try {
      let nearBottom = true;
      let mobileRenderCalls = 0;
      const { coordinator, state } = createHarness({
        state: { platform: 'android' },
        hasMobileBridge: () => true,
        isSessionEnterPending: () => false,
        isStreamNearBottom: () => nearBottom,
      });
      state.platform = 'android';
      coordinator.setMobileShellCoordinator({
        renderMobileShell() {
          mobileRenderCalls += 1;
        },
        buildSnapshot: () => ({}),
        getActions: () => ({}),
        openSubagentDetail() {},
        getActivePane: () => 'home',
        dispose() {},
      });

      // 首帧消息变更 + 贴底 -> 移动端分支必须武装 overflow-anchor（在 syncReactMessageList 前同步完成）
      coordinator.render();
      assert.equal(streamProps.get('overflow-anchor'), 'none', '移动端分支必须在 React 提交前同步武装 overflow-anchor: none');
      while (rafQueue.length > 0) rafQueue.shift()();

      // 无消息变更（非贴底）-> 不得武装，渲染后不得残留 overflow-anchor
      nearBottom = false;
      coordinator.render();
      assert.equal(streamProps.has('overflow-anchor'), false, 'shouldArmPostRenderPin 为 false 时移动端分支绝不武装 pin');
      assert.equal(mobileRenderCalls, 2, '两次渲染都必须走移动端壳分支（防止用例空转）');

      coordinator.dispose();
    } finally {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.requestAnimationFrame = saved.raf;
      globalThis.getComputedStyle = saved.gcs;
      globalThis.HTMLElement = saved.htmlElement;
    }
  });

  await t.test('P9. 首次全量渲染在非贴底场景下不得武装 pin', () => {
    const dom = installDomStub({ raf: 'queue' }).primeThemeAttr();
    try {
      const stream = makeObservableStream('conversation-stream', 2000, 800);
      dom.elements.set('conversation-stream', stream.el);
      const { coordinator } = createHarness({
        isSessionEnterPending: () => false,
        isStreamNearBottom: () => false,
      });

      coordinator.render();
      assert.equal(stream.props.has('overflow-anchor'), false, '非贴底的全量首帧不得武装 post-render pin');
      dom.flushRaf();
      assert.equal(stream.props.has('overflow-anchor'), false);
    } finally {
      dom.restore();
    }
  });

  await t.test('P10. data-fullscreen 属性切换与 React 壳岛回调/指纹去重接线', async () => {
    const saved = {
      document: globalThis.document,
      window: globalThis.window,
      raf: globalThis.requestAnimationFrame,
      gcs: globalThis.getComputedStyle,
      htmlElement: globalThis.HTMLElement,
    };
    const FakeIFrame = function HTMLIFrameElement() {};
    const makeDomNode = (tag, id = '') => {
      const node = {
        id,
        nodeType: 1,
        tagName: tag.toUpperCase(),
        nodeName: tag.toUpperCase(),
        namespaceURI: 'http://www.w3.org/1999/xhtml',
        isConnected: true,
        innerHTML: '',
        className: '',
        style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {} },
        dataset: {},
        attributes: {},
        children: [],
        childNodes: [],
        childElementCount: 0,
        parentNode: null,
        ownerDocument: null,
        setAttribute(k, v) {
          node.attributes[k] = String(v);
          if (k === 'id') node.id = String(v);
        },
        getAttribute(k) {
          return k in node.attributes ? node.attributes[k] : null;
        },
        removeAttribute(k) {
          delete node.attributes[k];
        },
        hasAttribute(k) {
          return k in node.attributes;
        },
        appendChild(child) {
          child.parentNode = node;
          node.children.push(child);
          node.childNodes.push(child);
          node.childElementCount = node.children.length;
          return child;
        },
        insertBefore(child) {
          return node.appendChild(child);
        },
        removeChild(child) {
          const i = node.children.indexOf(child);
          if (i >= 0) {
            node.children.splice(i, 1);
            node.childNodes.splice(i, 1);
            node.childElementCount = node.children.length;
          }
          return child;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {},
        focus() {},
        blur() {},
        click() {},
        contains: () => false,
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
      };
      return node;
    };

    const rootEl = makeDomNode('div', 'flux-app-root');
    const titlebarHost = makeDomNode('div', 'react-titlebar-host');
    const leftRailHost = makeDomNode('div', 'react-leftrail-host');
    const navHost = makeDomNode('div', 'react-prompt-navigator-host');
    const streamEl = makeObservableStream('conversation-stream', 1000, 800).el;
    const htmlEl = makeDomNode('html', 'html');
    const bodyEl = makeDomNode('body', 'body');
    const headEl = makeDomNode('head', 'head');
    const elements = new Map([
      ['flux-app-root', rootEl],
      ['conversation-stream', streamEl],
      ['react-titlebar-host', titlebarHost],
      ['react-leftrail-host', leftRailHost],
      ['react-prompt-navigator-host', navHost],
    ]);

    const doc = {
      nodeType: 9,
      documentElement: htmlEl,
      body: bodyEl,
      head: headEl,
      activeElement: null,
      createElement: (tag) => {
        const el = makeDomNode(tag);
        el.ownerDocument = doc;
        return el;
      },
      createElementNS: (_ns, tag) => {
        const el = makeDomNode(tag);
        el.ownerDocument = doc;
        return el;
      },
      createTextNode: (v) => ({ nodeType: 3, nodeValue: v, textContent: v, parentNode: null, ownerDocument: doc }),
      createComment: (v) => ({ nodeType: 8, nodeValue: v, parentNode: null, ownerDocument: doc }),
      getElementById: (id) => elements.get(id) ?? null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    };
    doc.defaultView = { HTMLIFrameElement: FakeIFrame, Event: globalThis.Event || function Event() {} };
    for (const el of [htmlEl, bodyEl, headEl, rootEl, titlebarHost, leftRailHost, navHost]) {
      el.ownerDocument = doc;
    }
    globalThis.document = doc;
    globalThis.window = {
      ...doc.defaultView,
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
    globalThis.requestAnimationFrame = (cb) => {
      cb();
      return 1;
    };
    globalThis.getComputedStyle = () => ({ paddingBottom: '0px', getPropertyValue: () => '' });
    globalThis.HTMLElement = saved.htmlElement ?? class HTMLElement {};

    const findByAttr = (node, attr, val) => {
      if (!node || typeof node !== 'object') return null;
      if (node.attributes?.[attr] === val) return node;
      for (const child of node.children || []) {
        const found = findByAttr(child, attr, val);
        if (found) return found;
      }
      return null;
    };
    const invokeClick = (node) => {
      const propsKey = Object.keys(node || {}).find((k) => k.startsWith('__reactProps$'));
      return propsKey ? node[propsKey]?.onClick?.({ stopPropagation() {}, preventDefault() {} }) : undefined;
    };

    try {
      let maxCalls = 0;
      let newChatCalls = [];
      let sectionDataLoads = [];
      let navUpdateCalls = 0;
      let leftSnapshotReads = 0;
      let syncPromptNavCalls = 0;
      let autoSyncCalls = 0;
      let settleInitialBottomCalls = 0;
      let fullscreenAttrWrites = 0;
      const origHtmlSetAttr = htmlEl.setAttribute.bind(htmlEl);
      htmlEl.setAttribute = (k, v) => {
        if (k === 'data-fullscreen') fullscreenAttrWrites += 1;
        origHtmlSetAttr(k, v);
      };
      const stableLeftSnap = {
        groupedModel: buildGroupedLeftRailModel({
          activeSessionId: 'sess-test',
          sessions: [],
          profileName: 'default',
          profiles: [],
          groups: [],
          searchQuery: '',
        }),
        collapsed: false,
        searchQuery: '',
        gatewayConnected: true,
        connectionStatus: 'connected',
        gateways: [],
      };
      let currentLeftSnap = stableLeftSnap;
      let titlebarMaximized = false;
      const { coordinator, state } = createHarness({
        getTitlebarSnapshot: () => ({
          platform: 'windows',
          title: 'Flux',
          isMaximized: titlebarMaximized,
          gatewayConnected: true,
          leftRailCollapsed: false,
          inspectorCollapsed: true,
          connectionStatus: 'connected',
          gateways: [],
        }),
        getLeftRailSnapshot: () => {
          leftSnapshotReads += 1;
          return currentLeftSnap;
        },
        createLeftRailActions: () => ({
          onNewChat: (mode) => newChatCalls.push(mode),
        }),
        getPromptNavigatorSnapshot: () => ({
          prompts: [],
          activeIndex: -1,
          hasOlder: false,
          isLoadingOlder: false,
        }),
        syncPromptNavigator: () => {
          syncPromptNavCalls += 1;
        },
        syncReactAutomation: () => {
          autoSyncCalls += 1;
        },
        settleInitialBottom: () => {
          settleInitialBottomCalls += 1;
        },
        ensureSettingsSectionData: (sec) => sectionDataLoads.push(sec),
        onMaximizeWindow: async () => {
          maxCalls += 1;
          state.isFullScreen = !state.isFullScreen;
        },
        setPromptNavigatorUpdateHandler: (fn) => {
          if (typeof fn === 'function') navUpdateCalls += 1;
        },
      });
      state.platform = 'windows';
      state.isFullScreen = false;
      state.isMaximized = false;
      state.appUpdate = { status: 'downloading', downloadPercent: 20 };

      coordinator.render();
      assert.equal(autoSyncCalls, 1);
      assert.equal(htmlEl.getAttribute('data-fullscreen'), 'false');
      assert.equal(fullscreenAttrWrites, 1);
      assert.equal(navUpdateCalls, 1);
      assert.equal(syncPromptNavCalls, 1);
      assert.equal(settleInitialBottomCalls, 1);
      const readsAfter1 = leftSnapshotReads;

      // Re-render unchanged -> fingerprint skips updateReactLeftRail (only 1 read, not 2) and dedups data-fullscreen write
      coordinator.render();
      assert.equal(fullscreenAttrWrites, 1);
      assert.equal(leftSnapshotReads, readsAfter1 + 1);
      assert.equal(syncPromptNavCalls, 2);
      assert.equal(settleInitialBottomCalls, 2);

      // Change leftSnap reference & flip isFullScreen + isMaximized -> pushes both leftRail & fullscreen & titlebar
      currentLeftSnap = { ...stableLeftSnap };
      state.isFullScreen = true;
      titlebarMaximized = true;
      state.isMaximized = true;
      const readsBeforeSnapChange = leftSnapshotReads;
      coordinator.render();
      assert.equal(htmlEl.getAttribute('data-fullscreen'), 'true');
      assert.equal(fullscreenAttrWrites, 2);
      assert.equal(leftSnapshotReads, readsBeforeSnapChange + 2);

      // Change appUpdate with same leftSnap reference -> gwKey mismatch pushes leftRail update
      state.appUpdate = { status: 'downloading', downloadPercent: 80 };
      const readsBeforeGwChange = leftSnapshotReads;
      coordinator.render();
      assert.equal(leftSnapshotReads, readsBeforeGwChange + 2);

      const flushReact = async () => {
        for (let i = 0; i < 4; i += 1) {
          await new Promise((r) => {
            const mc = new MessageChannel();
            mc.port1.onmessage = () => {
              mc.port1.close();
              r();
            };
            mc.port2.postMessage(null);
          });
        }
      };

      await flushReact();
      const maxBtn = findByAttr(titlebarHost, 'id', 'win-max-btn');
      assert.ok(maxBtn, 'Titlebar should mount maximize button');
      const maxTitleWhenTrue = maxBtn.attributes?.title;
      titlebarMaximized = false;
      state.isMaximized = false;
      coordinator.render();
      await flushReact();
      assert.notEqual(findByAttr(titlebarHost, 'id', 'win-max-btn')?.attributes?.title, maxTitleWhenTrue, 'syncTitlebar must update maximize glyph/title when state.isMaximized flips');

      const navBeforeMax = syncPromptNavCalls;
      await invokeClick(maxBtn);
      assert.equal(maxCalls, 1);
      assert.equal(syncPromptNavCalls, navBeforeMax + 1, 'onMaximize handler must invoke render() after onMaximizeWindow resolves');
      assert.equal(htmlEl.getAttribute('data-fullscreen'), 'false');

      const newChatBtn = findByAttr(titlebarHost, 'id', 'titlebar-new-chat-btn');
      assert.ok(newChatBtn, 'Titlebar should mount new chat button');
      invokeClick(newChatBtn);
      assert.deepEqual(newChatCalls, ['session']);

      const aboutBtn = findByAttr(leftRailHost, 'id', 'rail-download-update-btn');
      assert.ok(aboutBtn, 'LeftRail should mount RailBrandFooter update button when downloading');
      invokeClick(aboutBtn);
      assert.equal(state.settingsSection, 'about');
      assert.equal(state.isSettingsOpen, true);
      assert.ok(sectionDataLoads.includes('about'));

      const gwBtn = findByAttr(leftRailHost, 'id', 'rail-gateway-health-btn');
      assert.ok(gwBtn);
      invokeClick(gwBtn);
      assert.equal(state.settingsSection, 'gateway');

      await flushReact();
      coordinator.dispose();
      await flushReact();
    } finally {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.requestAnimationFrame = saved.raf;
      globalThis.getComputedStyle = saved.gcs;
      globalThis.HTMLElement = saved.htmlElement;
    }
  });
});

test.describe('syncRightPod 移动端检查舱同步与指纹去重契约', () => {
  function runWithMobileSyncEnv({ mobileBridge, activePane = 'inspector', mobileHost = null, withSnapshot = true, initialLang = 'zh', initialSnapshot }) {
    const saved = {
      document: globalThis.document,
      window: globalThis.window,
    };
    const stats = {
      activePaneCalls: 0,
      renderMobileCalls: 0,
      renderedHosts: [],
      mobileHostLookups: 0,
      rightPodHostLookups: 0,
      snapshotReads: 0,
    };
    let currentPane = activePane;
    let currentSnapshot = initialSnapshot ?? {
      scope: null,
      subagents: [{ id: 'sa-1', lifecycleStatus: 'running' }],
    };

    const mobileShellCoordinator = {
      getActivePane: () => {
        stats.activePaneCalls += 1;
        return currentPane;
      },
      renderMobileShell: (host) => {
        stats.renderMobileCalls += 1;
        stats.renderedHosts.push(host);
      },
      dispose: () => {},
    };

    globalThis.document = {
      getElementById: (id) => {
        if (id === 'react-mobile-root-host') {
          stats.mobileHostLookups += 1;
          return mobileHost;
        }
        if (id === 'react-right-pod-host') {
          stats.rightPodHostLookups += 1;
          return null;
        }
        return null;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      documentElement: {
        style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {} },
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        setAttribute() {},
        getAttribute: () => null,
        removeAttribute() {},
      },
    };
    globalThis.window = mobileBridge ? { hermesMobile: {} } : {};

    const harness = createHarness({
      mobileShellCoordinator,
      getRightPodSnapshot: withSnapshot
        ? () => {
            stats.snapshotReads += 1;
            return currentSnapshot;
          }
        : undefined,
      getRightPodActions: () => ({}),
    });
    harness.state.platform = 'windows';
    harness.state.lang = initialLang;

    return {
      stats,
      state: harness.state,
      coordinator: harness.coordinator,
      setPane: (pane) => {
        currentPane = pane;
      },
      setSnapshot: (snap) => {
        currentSnapshot = snap;
      },
      restore: () => {
        globalThis.document = saved.document;
        globalThis.window = saved.window;
      },
    };
  }

  test('桌面模式下即使注入 mobileShellCoordinator 也必须走桌面右舱路径', () => {
    const env = runWithMobileSyncEnv({
      mobileBridge: false,
      mobileHost: { id: 'react-mobile-root-host', isConnected: true },
    });
    try {
      env.coordinator.syncRightPod();
      assert.equal(env.stats.activePaneCalls, 0);
      assert.equal(env.stats.renderMobileCalls, 0);
      assert.equal(env.stats.mobileHostLookups, 0);
      assert.equal(env.stats.rightPodHostLookups, 1);
    } finally {
      env.restore();
    }
  });

  test('移动端非 inspector 屏（stage / home）必须跳过渲染且不触碰桌面右舱', () => {
    for (const pane of ['stage', 'home']) {
      const env = runWithMobileSyncEnv({
        mobileBridge: true,
        activePane: pane,
        mobileHost: { id: 'react-mobile-root-host', isConnected: true },
      });
      try {
        env.coordinator.syncRightPod();
        assert.equal(env.stats.activePaneCalls, 1);
        assert.equal(env.stats.renderMobileCalls, 0);
        assert.equal(env.stats.mobileHostLookups, 0);
        assert.equal(env.stats.snapshotReads, 0);
        assert.equal(env.stats.rightPodHostLookups, 0);
      } finally {
        env.restore();
      }
    }
  });

  test('移动端 inspector 屏缺少挂载节点、节点断开或无 getRightPodSnapshot 时必须安全返回', () => {
    const cases = [
      { name: 'missing host', mobileHost: null, withSnapshot: true },
      { name: 'disconnected host', mobileHost: { id: 'react-mobile-root-host', isConnected: false }, withSnapshot: true },
      { name: 'missing snapshot getter', mobileHost: { id: 'react-mobile-root-host', isConnected: true }, withSnapshot: false },
    ];
    for (const c of cases) {
      const env = runWithMobileSyncEnv({
        mobileBridge: true,
        activePane: 'inspector',
        mobileHost: c.mobileHost,
        withSnapshot: c.withSnapshot,
      });
      try {
        env.coordinator.syncRightPod();
        assert.equal(env.stats.activePaneCalls, 1, c.name);
        assert.equal(env.stats.mobileHostLookups, 1, c.name);
        assert.equal(env.stats.renderMobileCalls, 0, c.name);
        assert.equal(env.stats.snapshotReads, 0, c.name);
        assert.equal(env.stats.rightPodHostLookups, 0, c.name);
      } finally {
        env.restore();
      }
    }
  });

  test('移动端 inspector 屏首次渲染、同指纹去重、语言切换与快照变更重绘且不触碰桌面右舱', () => {
    const mobileHost = { id: 'react-mobile-root-host', isConnected: true };
    const env = runWithMobileSyncEnv({
      mobileBridge: true,
      activePane: 'inspector',
      mobileHost,
      initialLang: 'zh',
      initialSnapshot: {
        scope: null,
        subagents: [{ id: 'sa-1', lifecycleStatus: 'running' }],
      },
    });
    try {
      // 1. 首次同步触发移动端重绘，且不触碰桌面 #react-right-pod-host
      env.coordinator.syncRightPod();
      assert.equal(env.stats.renderMobileCalls, 1);
      assert.equal(env.stats.renderedHosts[0], mobileHost);
      assert.equal(env.stats.rightPodHostLookups, 0);

      // 2. 新克隆等价快照 + 相同语言命中指纹去重
      env.setSnapshot({
        scope: null,
        subagents: [{ id: 'sa-1', lifecycleStatus: 'running' }],
      });
      env.coordinator.syncRightPod();
      assert.equal(env.stats.renderMobileCalls, 1);
      assert.equal(env.stats.rightPodHostLookups, 0);

      // 3. 仅切换语言应失效指纹并重新渲染
      env.state.lang = 'en';
      env.coordinator.syncRightPod();
      assert.equal(env.stats.renderMobileCalls, 2);
      assert.equal(env.stats.renderedHosts[1], mobileHost);

      // 4. 仅变更快照内容应再次触发渲染
      env.setSnapshot({
        scope: null,
        subagents: [{ id: 'sa-1', lifecycleStatus: 'completed' }],
      });
      env.coordinator.syncRightPod();
      assert.equal(env.stats.renderMobileCalls, 3);
      assert.equal(env.stats.renderedHosts[2], mobileHost);

      // 5. 再次无变更保持去重且始终不触碰桌面右舱
      env.coordinator.syncRightPod();
      assert.equal(env.stats.renderMobileCalls, 3);
      assert.equal(env.stats.rightPodHostLookups, 0);
    } finally {
      env.restore();
    }
  });
});
