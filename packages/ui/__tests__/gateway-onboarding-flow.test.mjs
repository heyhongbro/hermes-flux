import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale, t } from '../dist/i18n/index.js';
import * as uiExports from '../dist/index.js';
import { renderMiddlePodHtml as renderMiddlePod } from '../dist/components-react/middle-pod/middlePodStaticRender.js';
const {
  DEFAULT_MOBILE_SECTIONS_COLLAPSED,
  GatewayOnboardingFlow,
  MobileHomeScreen,
  MobileOnboardingScreen,
  buildMobileHomeModel,
} = uiExports;

function findAllNodes(node, predicate, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const item of node) findAllNodes(item, predicate, acc);
    return acc;
  }
  if (predicate(node)) acc.push(node);
  if (node.props?.children !== undefined) findAllNodes(node.props.children, predicate, acc);
  return acc;
}

function collectAllText(node, acc = []) {
  if (node == null || typeof node === 'boolean') return acc;
  if (typeof node === 'string' || typeof node === 'number') {
    acc.push(String(node));
    return acc;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectAllText(item, acc);
    return acc;
  }
  if (typeof node === 'object' && node.props?.children !== undefined) {
    collectAllText(node.props.children, acc);
  }
  return acc;
}

function createReactHookDriver() {
  const slots = new Map();
  let pendingEffects = [];
  const noop = () => {};
  const fakeNode = () => ({
    nodeType: 1,
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    getAttribute: () => null,
    removeAttribute: noop,
    appendChild: noop,
    removeChild: noop,
    remove: noop,
    addEventListener: noop,
    removeEventListener: noop,
    contains: () => false,
    focus: noop,
    blur: noop,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  function withDomGlobals(fn) {
    const keys = ['document', 'window', 'HTMLElement', 'HTMLFormElement', 'Element', 'Node'];
    const prev = Object.fromEntries(keys.map((k) => [k, globalThis[k]]));
    class FakeEl {}
    class FakeForm extends FakeEl {}
    const root = fakeNode();
    const doc = {
      nodeType: 9,
      activeElement: root,
      body: fakeNode(),
      documentElement: root,
      head: fakeNode(),
      addEventListener: noop,
      removeEventListener: noop,
      createElement: () => fakeNode(),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      contains: () => true,
    };
    const win = {
      document: doc,
      addEventListener: noop,
      removeEventListener: noop,
      getComputedStyle: () => ({}),
      setTimeout: (...args) => globalThis.setTimeout(...args),
      clearTimeout: (...args) => globalThis.clearTimeout(...args),
      setInterval: (...args) => globalThis.setInterval(...args),
      clearInterval: (...args) => globalThis.clearInterval(...args),
    };
    doc.defaultView = win;
    globalThis.HTMLElement = FakeEl;
    globalThis.HTMLFormElement = FakeForm;
    globalThis.Element = FakeEl;
    globalThis.Node = FakeEl;
    globalThis.document = doc;
    globalThis.window = win;
    try {
      return fn();
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete globalThis[k];
        else globalThis[k] = prev[k];
      }
    }
  }

  function resolve(node, key = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    }
    if (typeof node !== 'object') return node;
    const elType = node.type;
    if (typeof elType === 'symbol') {
      return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) } };
    }
    if (
      elType &&
      typeof elType === 'object' &&
      (elType.$$typeof === Symbol.for('react.context') || elType.$$typeof === Symbol.for('react.provider'))
    ) {
      const ctx = elType._context ?? elType;
      const prevVal = ctx._currentValue;
      ctx._currentValue = node.props?.value;
      try {
        return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.ctx`) } };
      } finally {
        ctx._currentValue = prevVal;
      }
    }
    const innerType =
      elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo') ? elType.type : elType;
    const compFn =
      innerType && typeof innerType === 'object' && innerType.$$typeof === Symbol.for('react.forward_ref')
        ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
        : typeof innerType === 'function'
          ? innerType
          : null;

    if (compFn) {
      const compTag = compFn.name || 'Fn';
      const scopedKey = node.key != null ? `${key}>${compTag}#k=${String(node.key)}` : `${key}>${compTag}`;
      let slot = slots.get(scopedKey);
      if (!slot) {
        slot = { states: [], refs: [], memos: [], effects: [] };
        slots.set(scopedKey, slot);
      }
      let sIdx = 0;
      let rIdx = 0;
      let mIdx = 0;
      let eIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      const scheduleEffect = (fn, deps) => {
        const idx = eIdx++;
        if (idx >= slot.effects.length) slot.effects.push({ deps, cleanup: undefined, hasRun: false });
        const entry = slot.effects[idx];
        const changed =
          !entry.hasRun ||
          deps === undefined ||
          entry.deps === undefined ||
          deps.length !== entry.deps.length ||
          deps.some((d, i) => !Object.is(d, entry.deps[i]));
        if (changed) {
          pendingEffects.push(() => {
            if (typeof entry.cleanup === 'function') {
              entry.cleanup();
              entry.cleanup = undefined;
            }
            entry.deps = deps;
            entry.hasRun = true;
            const cleanup = fn();
            if (typeof cleanup === 'function') entry.cleanup = cleanup;
          });
        }
      };
      internals.H = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [slot.states[idx], (next) => { slot.states[idx] = typeof next === 'function' ? next(slot.states[idx]) : next; }];
        },
        useReducer(reducer, initialArg, init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(init ? init(initialArg) : initialArg);
          return [slot.states[idx], (action) => { slot.states[idx] = reducer(slot.states[idx], action); }];
        },
        useImperativeHandle(ref, create) {
          if (typeof ref === 'function') ref(create());
          else if (ref) ref.current = create();
        },
        useTransition() { return [false, (fn) => fn()]; },
        useDeferredValue(val) { return val; },
        use(usable) { return usable?._currentValue; },
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo(factory, deps) {
          const idx = mIdx++;
          if (idx >= slot.memos.length) slot.memos.push({ value: factory(), deps });
          else {
            const prev = slot.memos[idx];
            const changed = !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
            if (changed) slot.memos[idx] = { value: factory(), deps };
          }
          return slot.memos[idx].value;
        },
        useCallback(cb) { return cb; },
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useInsertionEffect: scheduleEffect,
        useDebugValue() {},
        useId() { return `id-${scopedKey}`; },
        useContext(ctx) { return ctx?._currentValue; },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      };
      let rendered;
      try {
        rendered = compFn(node.props);
      } finally {
        internals.H = prevH;
      }
      return resolve(rendered, `${scopedKey}>${compFn.name || 'Fn'}`);
    }

    if (node.props && 'children' in node.props) {
      return { ...node, props: { ...node.props, children: resolve(node.props.children, key) } };
    }
    return node;
  }

  return {
    mount(renderFn) {
      let tree = null;
      const flush = () =>
        withDomGlobals(() => {
          for (let round = 0; round < 3; round += 1) {
            pendingEffects = [];
            tree = resolve(renderFn(), 'root');
            const current = pendingEffects;
            pendingEffects = [];
            for (const fn of current) fn();
            if (current.length === 0) break;
          }
          return tree;
        });
      tree = flush();
      return {
        getTree: () => tree,
        rerender: flush,
        unmount() {
          withDomGlobals(() => {
            for (const slot of slots.values()) {
              for (const eff of slot.effects) {
                if (typeof eff.cleanup === 'function') eff.cleanup();
              }
            }
          });
          slots.clear();
        },
      };
    },
  };
}

function findByTestId(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.props?.['data-testid'] === id) return node;
  const children = Array.isArray(node.props?.children) ? node.props.children : [node.props?.children];
  for (const child of children) {
    const found = findByTestId(child, id);
    if (found) return found;
  }
  return null;
}

function createBaseSnapshot(overrides = {}) {
  return {
    isOpen: false,
    section: 'cloud',
    theme: 'obsidian-gold',
    locale: 'zh',
    fontPrefs: { uiFont: 'system', monoFont: 'plex', scale: 'medium' },
    activityVariant: 'pulse-ring',
    conversationWidth: 'wide',
    profiles: { status: 'idle', data: [] },
    mcp: { status: 'idle', data: [] },
    skills: { status: 'idle', data: [] },
    bots: [],
    botManagement: { list: [], selectedBotId: '', detailsById: {}, draftsById: {}, dirtyById: {}, savingById: {}, errorById: {}, confirmById: {}, wizard: { open: false, step: 1, mode: 'blank', name: '', model: '', baseBot: '', error: '' }, exitPrompt: null, isBusy: false },
    scopedProfile: '',
    providerViews: { status: 'idle', data: [] },
    providerFailures: [],
    subscriptionCatalog: { status: 'idle', data: [] },
    customEndpoints: { status: 'idle', data: [] },
    endpointProfiles: {},
    endpointFailures: [],
    providerAdminBusy: false,
    gateways: [],
    relayAccount: {
      status: 'signed_out',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      instances: [],
      devices: [],
      bindingCode: null,
      busy: false,
    },
    gateway: {
      url: '',
      username: '',
      hasStoredPassword: false,
      profileName: 'default',
      status: 'disconnected',
      latencyMs: 0,
    },
    ...overrides,
  };
}

test('MiddlePod emits react-onboarding-host and GatewayOnboardingFlow renders both entry routes', () => {
  setLocale('zh-CN');
  const html = renderMiddlePod({
    gatewayConnected: false,
    gatewayConnecting: false,
    gatewayUrl: '',
    username: '',
    password: 'cutover-hidden-password',
    profileName: 'default',
    messages: [],
    messagesPhase: 'ready',
    isStreaming: false,
    dockHtml: '',
  });
  assert.ok(html.includes('id="react-onboarding-host"'));
  assert.doesNotMatch(html, /gateway-onboarding-legacy-fallback|btn-open-cloud-settings|cutover-hidden-password|<input\b/);

  const actions = {
    onNotify: () => {},
    onCopy: async () => true,
    onTestGateway: () => {},
    onConnectGateway: () => {},
  };
  const desktopHtml = renderToStaticMarkup(
    React.createElement(GatewayOnboardingFlow, {
      snapshot: createBaseSnapshot(),
      actions,
      variant: 'desktop',
    }),
  );
  assert.ok(desktopHtml.includes('onboard-direct'));
  assert.ok(desktopHtml.includes('onboard-cloud-entry-btn'));
  assert.ok(!desktopHtml.includes('onboard-direct-proto'), '不应再渲染 http/https 协议下拉按钮');
  assert.ok(!desktopHtml.includes('data-atom="select"'), '直连表单不应渲染任何 Select 原语');
  assert.ok(!desktopHtml.includes('<select'), '不应渲染原生 <select>');
  assert.ok(!desktopHtml.includes('role="combobox"'), '不应渲染 combobox 下拉');

  const mobileHtml = renderToStaticMarkup(
    React.createElement(GatewayOnboardingFlow, {
      snapshot: createBaseSnapshot(),
      actions,
      variant: 'mobile',
    }),
  );
  assert.ok(!mobileHtml.includes('hf-onboard-split-card'));
  assert.ok(!mobileHtml.includes('onboard-direct-host'));
  assert.ok(mobileHtml.includes('onboard-mobile-tab-direct'));
  assert.ok(mobileHtml.includes('onboard-cloud-entry-btn'));

  // Standalone MobileOnboardingScreen renders full-page onboarding without home tabs/sections
  const standaloneHtml = renderToStaticMarkup(
    React.createElement(MobileOnboardingScreen, {
      settingsSnapshot: createBaseSnapshot(),
      settingsActions: actions,
      onOpenSettings: () => {},
    }),
  );
  assert.ok(standaloneHtml.includes('mobile-onboarding-page'));
  assert.ok(standaloneHtml.includes('mobile-onboarding-settings-btn'));
  assert.ok(standaloneHtml.includes('mobile-onboarding-language'));
  assert.ok(standaloneHtml.includes('Hermes Flux'));
  assert.ok(!standaloneHtml.includes('m-home__offline-banner'));

  // MobileHomeScreen is decoupled from GatewayOnboardingFlow even when profiles/sessions are empty
  const emptyHomeModel = buildMobileHomeModel({
    activeSessionId: '',
    profiles: [],
    groups: [],
    sessions: [],
    profileName: 'default',
    searchQuery: '',
    collapsed: DEFAULT_MOBILE_SECTIONS_COLLAPSED,
    nowMs: 1_760_000_000_000,
  });
  const homeHtml = renderToStaticMarkup(
    React.createElement(MobileHomeScreen, {
      homeTab: 'chats',
      model: emptyHomeModel,
      allProfiles: [],
      groupAvatars: [],
      activeBotName: '',
      gatewayConnected: false,
      gatewayConnecting: false,
      connectionPhase: 'unconfigured',
      searchOpen: false,
      settingsSnapshot: createBaseSnapshot(),
      modelDetails: [],
      onSelectHomeTab: () => {},
      onSelectBotSubpage: () => {},
      onOpenSettings: () => {},
      onOpenSettingsGateway: () => {},
      onOpenSearch: () => {},
      onCloseSearch: () => {},
      onSearchChange: () => {},
      onOpenNewChat: () => {},
      onToggleSection: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onSelectSession: () => {},
      onOpenActionSheet: () => {},
      settingsActions: actions,
    }),
  );
  assert.ok(!homeHtml.includes('gateway-onboarding-flow'));
});

test('DesktopOnboardingScreen renders fullscreen shell, top-right Settings button, and Windows-only caption controls', () => {
  setLocale('zh-CN');
  const DesktopOnboardingScreen = uiExports.DesktopOnboardingScreen;
  assert.equal(typeof DesktopOnboardingScreen, 'function', 'packages/ui 必须导出 DesktopOnboardingScreen');

  const actions = {
    onNotify: () => {},
    onCopy: async () => true,
    onTestGateway: () => {},
    onConnectGateway: () => {},
  };

  // visible=false returns empty markup
  const hiddenHtml = renderToStaticMarkup(
    React.createElement(DesktopOnboardingScreen, {
      visible: false,
      platform: 'windows',
      isMaximized: false,
      snapshot: createBaseSnapshot(),
      actions,
    }),
  );
  assert.equal(hiddenHtml, '');

  // visible=true on macOS / linux / web hides Windows caption controls
  for (const plat of ['macos', 'linux', 'web']) {
    const html = renderToStaticMarkup(
      React.createElement(DesktopOnboardingScreen, {
        visible: true,
        platform: plat,
        isMaximized: false,
        snapshot: createBaseSnapshot(),
        actions,
        onOpenSettings: () => {},
      }),
    );
    assert.ok(html.includes('data-testid="desktop-onboarding-page"'));
    assert.ok(html.includes('data-testid="desktop-onboarding-chrome"'));
    assert.ok(html.includes('data-testid="desktop-onboarding-settings-btn"'));
    assert.ok(html.includes('data-testid="gateway-onboarding-flow"'));
    assert.ok(!html.includes('data-testid="desktop-onboarding-win-controls"'), `${plat} 不应渲染 Windows 窗控三键`);
  }

  // Windows platform renders caption controls & wires callbacks + isMaximized state
  let settingsOpened = 0;
  let minClicks = 0;
  let maxClicks = 0;
  let closeClicks = 0;
  let maximized = false;
  const driver = createReactHookDriver();
  const ctrl = driver.mount(() =>
    React.createElement(DesktopOnboardingScreen, {
      visible: true,
      platform: 'windows',
      isMaximized: maximized,
      snapshot: createBaseSnapshot(),
      actions,
      onOpenSettings: () => {
        settingsOpened += 1;
      },
      onMinimize: () => {
        minClicks += 1;
      },
      onMaximize: () => {
        maxClicks += 1;
      },
      onClose: () => {
        closeClicks += 1;
      },
    }),
  );
  try {
    const pageEl = findByTestId(ctrl.getTree(), 'desktop-onboarding-page');
    assert.ok(pageEl);
    assert.equal(pageEl.props['data-platform'], 'windows');

    const settingsBtn = findByTestId(ctrl.getTree(), 'desktop-onboarding-settings-btn');
    assert.ok(settingsBtn);
    assert.equal(settingsBtn.props['data-variant'], 'ghost');
    settingsBtn.props.onClick();
    assert.equal(settingsOpened, 1);

    const winControls = findByTestId(ctrl.getTree(), 'desktop-onboarding-win-controls');
    assert.ok(winControls);
    const buttons = findAllNodes(winControls, (n) => n.type === 'button');
    assert.equal(buttons.length, 3);
    assert.equal(buttons[1].props.title, t('titlebar.maximize'));
    buttons[0].props.onClick();
    buttons[1].props.onClick();
    buttons[2].props.onClick();
    assert.equal(minClicks, 1);
    assert.equal(maxClicks, 1);
    assert.equal(closeClicks, 1);

    maximized = true;
    ctrl.rerender();
    const maxBtnRestored = findAllNodes(findByTestId(ctrl.getTree(), 'desktop-onboarding-win-controls'), (n) => n.type === 'button')[1];
    assert.equal(maxBtnRestored.props.title, t('titlebar.restore'));
  } finally {
    ctrl.unmount();
  }
});

test('Mobile GatewayOnboardingFlow switches cleanly between Cloud and Direct via back navigation', () => {
  setLocale('zh-CN');
  const actions = {
    onNotify: () => {},
    onCopy: async () => true,
    onTestGateway: () => {},
    onConnectGateway: () => {},
  };
  const driver = createReactHookDriver();
  const ctrl = driver.mount(() =>
    React.createElement(GatewayOnboardingFlow, {
      snapshot: createBaseSnapshot(),
      actions,
      variant: 'mobile',
    }),
  );
  try {
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-cloud-entry-btn'));
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-direct-screen'), null);
    findByTestId(ctrl.getTree(), 'onboard-mobile-tab-direct').props.onClick();
    ctrl.rerender();
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-mobile-direct-screen'));
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-direct-host'));
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-cloud-entry-btn'), null);
    // Verify all mobile direct form interactive nodes enforce density="mobile"
    for (const id of ['onboard-direct-host', 'onboard-direct-user', 'onboard-direct-pass', 'onboard-direct-name', 'onboard-connect-btn']) {
      const node = findByTestId(ctrl.getTree(), id);
      assert.ok(node, `Mobile direct form missing ${id}`);
      assert.match(String(node.props.className || ''), /\bmin-h-11\b/, `Mobile ${id} must enforce >= 44px min-h-11`);
    }
    findByTestId(ctrl.getTree(), 'onboard-back-direct-btn').props.onClick();
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-direct-screen'), null);
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-cloud-entry-btn'));
  } finally {
    ctrl.unmount();
  }
});

test('GatewayOnboardingDirectForm enforces full http/https URL, rejects missing/malformed scheme, handles ws conversion & submits cleanly', async () => {
  setLocale('zh-CN');
  const addedDrafts = [];
  const connectedIds = [];
  const connectDirectCalls = [];
  let pendingAdd = null;
  let snapshot = createBaseSnapshot();
  const actions = {
    onNotify: () => {},
    onCopy: async () => true,
    onTestGateway: () => {},
    onConnectGateway: (d) => connectDirectCalls.push(d),
    onAddGateway: async (draft) => {
      addedDrafts.push(draft);
      if (pendingAdd) {
        await pendingAdd;
      }
      return { ok: true, gatewayId: 'gw_direct_lab' };
    },
    onConnectGatewayInstance: async (id) => {
      connectedIds.push(id);
    },
  };

  const findForm = (n) => {
    if (!n || typeof n !== 'object') return null;
    if (n.type === 'form') return n;
    const ch = Array.isArray(n.props?.children) ? n.props.children : [n.props?.children];
    for (const c of ch) {
      const r = findForm(c);
      if (r) return r;
    }
    return null;
  };

  const driver = createReactHookDriver();
  const ctrl = driver.mount(() =>
    React.createElement(GatewayOnboardingFlow, { snapshot, actions, variant: 'desktop' }),
  );
  try {
    findByTestId(ctrl.getTree(), 'onboard-direct').props.onClick();
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-test-btn'), null, '引导页直连表单不应展示连通性测试按钮');
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-direct-proto'), null, '引导页直连表单不应有 http/https 下拉');
    assert.equal(
      findAllNodes(ctrl.getTree(), (n) => n.type === 'select' || n.props?.['data-atom'] === 'select' || n.props?.role === 'combobox').length,
      0,
    );

    const initialHost = findByTestId(ctrl.getTree(), 'onboard-direct-host');
    assert.equal(initialHost.props.value, '', '未配置时输入框初始值应为空以露完整 URL 提示');
    assert.ok(initialHost.props.placeholder.includes('http://') && initialHost.props.placeholder.includes('https://'));

    // Empty & whitespace submit -> urlRequired, 0 network calls
    for (const emptyVal of ['', '   ']) {
      findByTestId(ctrl.getTree(), 'onboard-direct-host').props.onChange({ target: { value: emptyVal } });
      ctrl.rerender();
      await findForm(ctrl.getTree()).props.onSubmit({ preventDefault() {} });
      ctrl.rerender();
      const fb = findByTestId(ctrl.getTree(), 'onboard-direct-feedback');
      assert.ok(fb, `空白输入 "${emptyVal}" 必须报错`);
      assert.equal(findByTestId(ctrl.getTree(), 'onboard-direct-host').props['aria-invalid'], 'true');
      assert.equal(addedDrafts.length, 0);
      assert.equal(connectDirectCalls.length, 0);
    }

    // Missing scheme or malformed scheme-prefixed URLs -> scheme error, 0 calls
    const invalidUrls = [
      '192.168.1.99:9119',
      'gateway.example.com',
      'ftp://192.168.1.99:9119',
      'http://',
      'https://',
      'http:///path',
      'http://:9119',
      'http://user:pass@',
      'http://foo bar:9119',
      'http://[invalid',
      'http://127.0.0.1:99999',
    ];
    for (const badUrl of invalidUrls) {
      findByTestId(ctrl.getTree(), 'onboard-direct-host').props.onChange({ target: { value: badUrl } });
      ctrl.rerender();
      await findForm(ctrl.getTree()).props.onSubmit({ preventDefault() {} });
      ctrl.rerender();
      const fb = findByTestId(ctrl.getTree(), 'onboard-direct-feedback');
      assert.ok(fb, `非法地址 "${badUrl}" 必须展示报错`);
      const errText = collectAllText(fb).join('');
      assert.ok(errText.includes('http://') && errText.includes('https://'), `报错 "${errText}" 必须提示 http:// 或 https://`);
      assert.equal(findByTestId(ctrl.getTree(), 'onboard-direct-host').props['aria-invalid'], 'true');
      assert.equal(addedDrafts.length, 0);
    }

    // Live locale change re-translates active validation error
    setLocale('en-US');
    ctrl.rerender();
    const enErr = collectAllText(findByTestId(ctrl.getTree(), 'onboard-direct-feedback')).join('');
    assert.ok(enErr.includes('http://') && enErr.includes('https://') && /start with/i.test(enErr));
    setLocale('zh-CN');
    ctrl.rerender();

    // Typing clears stale validation error
    findByTestId(ctrl.getTree(), 'onboard-direct-host').props.onChange({
      target: { value: 'ws://192.168.1.99:9119' },
    });
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-direct-feedback'), null, '修改输入后应清除旧错');
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-ws-warning'));
    findByTestId(ctrl.getTree(), 'onboard-convert-ws-btn').props.onClick();
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-direct-host').props.value, 'http://192.168.1.99:9119');
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-ws-warning'), null);

    const directNameEl = findByTestId(ctrl.getTree(), 'onboard-direct-name');
    assert.ok(directNameEl, '显示名称输入框默认应直接展开，无需额外点击折叠开关');
    assert.notEqual(findByTestId(ctrl.getTree(), 'onboard-direct-pass').props.placeholder, '••••••');
    findByTestId(ctrl.getTree(), 'onboard-direct-user').props.onChange({ target: { value: 'admin' } });
    findByTestId(ctrl.getTree(), 'onboard-direct-pass').props.onChange({ target: { value: 'pw' } });
    directNameEl.props.onChange({ target: { value: 'Office' } });
    ctrl.rerender();

    const submitBtn = findByTestId(ctrl.getTree(), 'onboard-connect-btn');
    assert.equal(submitBtn.props.type, 'submit');

    // In-flight busy lock prevents double submit
    const flushMicrotasks = async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    };
    let releaseAdd;
    pendingAdd = new Promise((r) => {
      releaseAdd = r;
    });
    findForm(ctrl.getTree()).props.onSubmit({ preventDefault() {} });
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-connect-btn').props.disabled, true);
    findForm(ctrl.getTree()).props.onSubmit({ preventDefault() {} });
    assert.equal(addedDrafts.length, 1);
    releaseAdd();
    await flushMicrotasks();
    pendingAdd = null;
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-connect-btn').props.disabled, false);

    assert.equal(addedDrafts.length, 1);
    assert.equal(addedDrafts[0].name, 'Office');
    assert.equal(addedDrafts[0].url, 'http://192.168.1.99:9119');
    assert.deepEqual(connectedIds, [], 'onAddGateway 成功后不得再触发二次 onConnectGatewayInstance');

    // Valid uppercase HTTP://[::1]:9119 and trimmed HTTPS domain submit cleanly
    for (const [raw, expected] of [
      ['HTTP://[::1]:9119', 'HTTP://[::1]:9119'],
      ['  https://gw.example.com  ', 'https://gw.example.com'],
    ]) {
      findByTestId(ctrl.getTree(), 'onboard-direct-host').props.onChange({ target: { value: raw } });
      ctrl.rerender();
      findForm(ctrl.getTree()).props.onSubmit({ preventDefault() {} });
      await flushMicrotasks();
      ctrl.rerender();
      assert.equal(addedDrafts.at(-1).url, expected);
    }

    // Server/auth error must not mark URL input aria-invalid and clears when editing password/username/customName
    const origAdd = actions.onAddGateway;
    actions.onAddGateway = async () => ({ ok: false, message: 'Bad credentials' });
    ctrl.rerender();
    for (const fieldId of ['onboard-direct-pass', 'onboard-direct-user', 'onboard-direct-name']) {
      findForm(ctrl.getTree()).props.onSubmit({ preventDefault() {} });
      await flushMicrotasks();
      ctrl.rerender();
      assert.ok(collectAllText(findByTestId(ctrl.getTree(), 'onboard-direct-feedback')).join('').includes('Bad credentials'));
      assert.equal(findByTestId(ctrl.getTree(), 'onboard-direct-host').props['aria-invalid'], undefined);
      findByTestId(ctrl.getTree(), fieldId).props.onChange({ target: { value: `${fieldId}-v2` } });
      ctrl.rerender();
      assert.equal(findByTestId(ctrl.getTree(), 'onboard-direct-feedback'), null);
      // Edit again when serverError is already null -> covers false branch
      findByTestId(ctrl.getTree(), fieldId).props.onChange({ target: { value: `${fieldId}-v3` } });
      ctrl.rerender();
    }
    actions.onAddGateway = origAdd;
  } finally {
    ctrl.unmount();
  }
});

test('GatewayOnboardingFlow navigates Cloud OTP -> Plugin Wizard -> Gateway Login & cleans up timers', async () => {
  setLocale('zh-CN');
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  try {
    let snapshot = createBaseSnapshot();
    const calls = { otpReq: 0, otpVerify: 0, codeCreate: 0, refresh: 0, reauth: [], connectInst: [] };
    const actions = {
      onNotify: () => {},
      onCopy: async () => true,
      onTestGateway: () => {},
      onConnectGateway: () => {},
      onRelayRequestOtp: async () => {
        calls.otpReq += 1;
        return { ok: true, expiresInSec: 60 };
      },
      onRelayVerifyOtp: async ({ code }) => {
        calls.otpVerify += 1;
        assert.equal(code, '482910');
        snapshot = {
          ...snapshot,
          relayAccount: {
            ...snapshot.relayAccount,
            status: 'signed_in',
            email: 'dev@example.com',
            instances: [],
          },
        };
        return { ok: true };
      },
      onRelayCreateBindingCode: async () => {
        calls.codeCreate += 1;
        snapshot = {
          ...snapshot,
          relayAccount: {
            ...snapshot.relayAccount,
            bindingCode: { preAuthKey: 'hf_pre_test_123456', expiresAtMs: Date.now() + 900_000, ttlSec: 900 },
          },
        };
        return { ok: true };
      },
      onRelayRefreshInstances: async () => {
        calls.refresh += 1;
      },
      onReauthGateway: async (id, creds) => {
        calls.reauth.push({ id, creds });
        return { ok: true };
      },
      onRelayConnectInstance: async (instanceId) => {
        calls.connectInst.push(instanceId);
        return { ok: true };
      },
    };

    const driver = createReactHookDriver();
    const ctrl = driver.mount(() =>
      React.createElement(GatewayOnboardingFlow, { snapshot, actions, variant: 'desktop' }),
    );
    try {
      // Screen 1 -> Screen 2
      findByTestId(ctrl.getTree(), 'onboard-cloud-entry-btn').props.onClick();
      ctrl.rerender();
      assert.ok(findByTestId(ctrl.getTree(), 'onboard-cloud-auth'));
      const cloudAuthHtml = renderToStaticMarkup(ctrl.getTree());
      assert.ok(cloudAuthHtml.includes('flux-onboard-step'), 'Desktop Screen 2 必须由 .flux-onboard-step 居中包装');
      assert.ok(!cloudAuthHtml.includes('高级：自定义控制面地址'), '不应再渲染自定义控制面地址折叠项');
      assert.ok(cloudAuthHtml.includes('端到端加密'), '应使用端到端加密中文徽标');

      // Switch to password mode and back to OTP mode
      findByTestId(ctrl.getTree(), 'onboard-toggle-auth-mode').props.onClick();
      ctrl.rerender();
      assert.ok(findByTestId(ctrl.getTree(), 'onboard-cloud-password-input'));
      findByTestId(ctrl.getTree(), 'onboard-toggle-auth-mode').props.onClick();
      ctrl.rerender();

      findByTestId(ctrl.getTree(), 'onboard-cloud-email-input').props.onChange({
        target: { value: 'dev@example.com' },
      });
      ctrl.rerender();
      const findForm = (n) => {
        if (!n || typeof n !== 'object') return null;
        if (n.type === 'form') return n;
        const ch = Array.isArray(n.props?.children) ? n.props.children : [n.props?.children];
        for (const c of ch) {
          const r = findForm(c);
          if (r) return r;
        }
        return null;
      };
      await findForm(ctrl.getTree()).props.onSubmit({ preventDefault() {} });
      ctrl.rerender();
      assert.equal(calls.otpReq, 1);
      assert.ok(findByTestId(ctrl.getTree(), 'onboard-cloud-otp-verify'));

      // Paste 6-digit OTP -> signs in with 0 instances -> Screen 3 (plugin-wizard)
      await findByTestId(ctrl.getTree(), 'onboard-otp-digit-0').props.onPaste({
        preventDefault() {},
        clipboardData: { getData: () => '482910' },
      });
      ctrl.rerender();
      assert.equal(calls.otpVerify, 1);
      assert.ok(findByTestId(ctrl.getTree(), 'onboard-plugin-wizard'));
      assert.ok(findByTestId(ctrl.getTree(), 'cloud-bind-section'));
      assert.ok(findByTestId(ctrl.getTree(), 'cloud-bind-agent-code-card'));
      assert.ok(findByTestId(ctrl.getTree(), 'cloud-copy-agent-prompt-btn'));
      const wizardHtml = renderToStaticMarkup(ctrl.getTree());
      assert.ok(wizardHtml.includes('flux-onboard-step'), 'Desktop Screen 3 必须由 .flux-onboard-step 居中包装');
      assert.ok(!wizardHtml.includes('上方列表'), 'Screen 3 不应再出现指向不存在列表的文案');
      assert.ok(wizardHtml.includes('下方自动弹出登录入口'));
      assert.equal(calls.codeCreate, 1);

      // Tick 4s -> triggers polling refresh and discovers a new online instance
      snapshot = {
        ...snapshot,
        relayAccount: {
          ...snapshot.relayAccount,
          instances: [
            {
              instanceId: 'inst_new_1',
              hostname: 'sg-node',
              displayName: 'SG Node',
              gwPubKeyHex: 'aa'.repeat(32),
              activePopId: 'pop-us-1',
              activePopRegion: 'us-west',
              activePopHealthy: true,
              online: true,
              deviceCount: 0,
            },
          ],
        },
        gateways: [
          {
            id: 'relay_inst_new_1',
            name: 'SG Node',
            url: 'https://inst_new_1.relay.hermes.internal',
            enabled: true,
            routeKind: 'relay',
            status: 'auth_error',
            latencyMs: 25,
            isDefault: false,
            activeCount: 0,
            hasStoredPassword: false,
          },
        ],
      };
      mock.timers.tick(4100);
      ctrl.rerender();
      assert.ok(calls.refresh >= 1);
      assert.ok(findByTestId(ctrl.getTree(), 'onboard-discovered-banner'));

      // Screen 3 -> Screen 4 (gateway-login)
      findByTestId(ctrl.getTree(), 'onboard-discovered-login-btn').props.onClick();
      ctrl.rerender();
      assert.ok(findByTestId(ctrl.getTree(), 'onboard-gateway-login'));

      findByTestId(ctrl.getTree(), 'onboard-gw-user-input').props.onChange({ target: { value: 'admin' } });
      findByTestId(ctrl.getTree(), 'onboard-gw-pass-input').props.onChange({ target: { value: 'secret' } });
      ctrl.rerender();
      await findByTestId(ctrl.getTree(), 'onboard-gw-submit-btn').props.onClick();
      assert.deepEqual(calls.reauth, [{ id: 'relay_inst_new_1', creds: { username: 'admin', password: 'secret' } }]);
      assert.deepEqual(calls.connectInst, [], 'onReauthGateway 成功后不得重复触发 onRelayConnectInstance');

      // Passwordless skip
      await findByTestId(ctrl.getTree(), 'onboard-gw-skip-auth-btn').props.onClick();
      assert.deepEqual(calls.reauth[1], { id: 'relay_inst_new_1', creds: { username: '', password: '' } });
    } finally {
      ctrl.unmount();
    }
  } finally {
    mock.timers.reset();
  }
});

test('mountGatewayOnboarding mounts DesktopOnboardingScreen with default and custom chrome options, supports unmount & blocks post-unmount update', () => {
  const actions = { onNotify: () => {}, onCopy: async () => true, onTestGateway: () => {}, onConnectGateway: () => {} };
  assert.throws(
    () => uiExports.mountGatewayOnboarding({ isConnected: false }, () => createBaseSnapshot(), actions),
    /must be connected/,
  );

  const host = { isConnected: true };
  const renderedDefault = [];
  let defaultUnmounted = 0;
  const updateDefault = uiExports.mountGatewayOnboarding(
    host,
    () => createBaseSnapshot(),
    actions,
    {
      createRoot: () => ({
        render(el) {
          renderedDefault.push(el);
        },
        unmount() {
          defaultUnmounted += 1;
        },
      }),
    },
  );
  assert.equal(renderedDefault.length, 1);
  assert.equal(renderedDefault[0].props.visible, true);
  assert.equal(renderedDefault[0].props.platform, 'web');
  assert.equal(renderedDefault[0].props.isMaximized, false);
  updateDefault();
  assert.equal(renderedDefault.length, 2);
  updateDefault.unmount?.();
  updateDefault.unmount?.();
  updateDefault();
  assert.equal(defaultUnmounted, 1);
  assert.equal(renderedDefault.length, 2);

  let chromeState = { visible: true, platform: 'windows', isMaximized: false };
  let opens = 0;
  let dismisses = 0;
  let mins = 0;
  let maxs = 0;
  let closes = 0;
  const renderedCustom = [];
  const updateCustom = uiExports.mountGatewayOnboarding(
    host,
    () => createBaseSnapshot(),
    actions,
    {
      getChrome: () => chromeState,
      onOpenSettings: () => { opens += 1; },
      onDismissOnboarding: () => { dismisses += 1; },
      onMinimize: () => { mins += 1; },
      onMaximize: () => { maxs += 1; },
      onClose: () => { closes += 1; },
      createRoot: () => ({
        render(el) {
          renderedCustom.push(el);
        },
      }),
    },
  );
  assert.equal(renderedCustom.length, 1);
  assert.equal(renderedCustom[0].props.platform, 'windows');
  assert.equal(renderedCustom[0].props.isMaximized, false);
  renderedCustom[0].props.onOpenSettings();
  renderedCustom[0].props.onDismissOnboarding();
  renderedCustom[0].props.onMinimize();
  renderedCustom[0].props.onMaximize();
  renderedCustom[0].props.onClose();
  assert.deepEqual([opens, dismisses, mins, maxs, closes], [1, 1, 1, 1, 1]);

  chromeState = { visible: false, platform: 'windows', isMaximized: true };
  updateCustom();
  assert.equal(renderedCustom.length, 2);
  assert.equal(renderedCustom[1].props.visible, false);
  assert.equal(renderedCustom[1].props.isMaximized, true);
  updateCustom.unmount?.();
});

test('Cloud onboarding CTA buttons follow native btn-tint-primary without gradient/glow CSS overrides', () => {
  const conversationCss = fs.readFileSync(new URL('../src/styles/conversation.css', import.meta.url), 'utf8');
  assert.equal(
    /\.hf-onboard-cloud-cta\[data-variant\]/.test(conversationCss),
    false,
    '方案 A 必须移除 .hf-onboard-cloud-cta[data-variant] 的蓝紫渐变与外发光覆写规则',
  );
  assert.doesNotMatch(conversationCss, /\.hf-onboard-direct-submit|\.hf-onboard-cloud-cta/);
  const cloudStepsSrc = fs.readFileSync(
    new URL('../src/components-react/onboarding/GatewayOnboardingCloudSteps.tsx', import.meta.url),
    'utf8',
  );
  assert.equal(
    cloudStepsSrc.includes('hf-onboard-cloud-cta'),
    false,
    'GatewayOnboardingCloudSteps 内 4 个无箭头主提交按钮应直接使用原生 Button variant="default"',
  );

  const actions = { onNotify: () => {}, onCopy: async () => true, onTestGateway: () => {}, onConnectGateway: () => {} };
  for (const variant of ['desktop', 'mobile']) {
    const html = renderToStaticMarkup(
      React.createElement(GatewayOnboardingFlow, {
        snapshot: createBaseSnapshot(),
        actions,
        variant,
      }),
    );
    const btnMatch = html.match(/<button\b[^>]*data-testid="onboard-cloud-entry-btn"[^>]*>/);
    assert.ok(btnMatch, `${variant} 引导页必须渲染 onboard-cloud-entry-btn`);
    assert.ok(
      btnMatch[0].includes('flux-route') && btnMatch[0].includes('type="button"'),
      'Cloud entry is a navigable route',
    );
  }
});



test('mobile onboarding switches language via Select dropdown across 17 languages', () => {
  const changes = [];
  const tree = MobileOnboardingScreen({
    settingsSnapshot: { locale: 'zh' },
    settingsActions: { onLocaleChange: next => changes.push(next) },
    onOpenSettings() {},
  });
  const langSelect = findByTestId(tree, 'mobile-onboarding-language');
  assert.equal(langSelect.props.groups[0].options.length, 17);
  langSelect.props.onChange('ja');
  langSelect.props.onChange('en');
  langSelect.props.onChange('zh-hant');
  langSelect.props.onChange('invalid-code');
  assert.deepEqual(changes, ['ja', 'en', 'zh-hant']);
  const rendered = langSelect.props.renderValue('zh', { value: 'zh', label: '简体中文' });
  assert.ok(rendered);
});
