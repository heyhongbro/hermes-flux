import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale } from '../dist/i18n/index.js';
import {
  DEFAULT_MOBILE_SECTIONS_COLLAPSED,
  GatewayOnboardingFlow,
  MobileHomeScreen,
  MobileOnboardingScreen,
  buildMobileHomeModel,
  renderMiddlePod,
} from '../dist/index.js';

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

test('MiddlePod emits react-onboarding-host and GatewayOnboardingFlow renders Desktop split + Mobile layouts', () => {
  setLocale('zh-CN');
  const html = renderMiddlePod({
    gatewayConnected: false,
    gatewayConnecting: false,
    gatewayUrl: '',
    username: '',
    password: '',
    profileName: 'default',
    messages: [],
    messagesPhase: 'ready',
    isStreaming: false,
    dockHtml: '',
  });
  assert.ok(html.includes('id="react-onboarding-host"'));
  assert.ok(html.includes('class="gateway-onboarding-legacy-fallback"'));
  assert.ok(html.includes('id="btn-open-cloud-settings"'));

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
  assert.ok(desktopHtml.includes('hf-onboard-split-card'));
  assert.ok(desktopHtml.includes('onboard-cloud-entry-btn'));
  assert.ok(desktopHtml.includes('onboard-direct-proto'));
  assert.ok(!desktopHtml.includes('<select'), 'URL 协议应使用 Radix Select 原语而非原生 <select>');

  const mobileHtml = renderToStaticMarkup(
    React.createElement(GatewayOnboardingFlow, {
      snapshot: createBaseSnapshot(),
      actions,
      variant: 'mobile',
    }),
  );
  assert.ok(!mobileHtml.includes('hf-onboard-split-card'));
  assert.ok(mobileHtml.includes('onboard-mobile-mode-tabs'));
  assert.ok(mobileHtml.includes('onboard-mobile-tab-cloud'));
  assert.ok(mobileHtml.includes('onboard-mobile-tab-direct'));
  assert.ok(mobileHtml.includes('aria-controls="hf-onboard-panel-cloud"'));
  assert.ok(mobileHtml.includes('aria-controls="hf-onboard-panel-direct"'));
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

test('Mobile GatewayOnboardingFlow switches cleanly between Cloud and Direct 2-Tab switcher', () => {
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
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-tab-cloud').props['aria-selected'], true);
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-tab-direct').props['aria-selected'], false);
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-cloud-entry-btn'));
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-direct-screen'), null);
    findByTestId(ctrl.getTree(), 'onboard-mobile-tab-direct').props.onClick();
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-tab-direct').props['aria-selected'], true);
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-tab-cloud').props['aria-selected'], false);
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-mobile-direct-screen'));
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-direct-host'));
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-cloud-entry-btn'), null);
    findByTestId(ctrl.getTree(), 'onboard-mobile-tab-cloud').props.onClick();
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-tab-cloud').props['aria-selected'], true);
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-mobile-direct-screen'), null);
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-cloud-entry-btn'));
  } finally {
    ctrl.unmount();
  }
});

test('GatewayOnboardingDirectForm handles ws:// conversion and direct add+connect without test button', async () => {
  setLocale('zh-CN');
  const addedDrafts = [];
  const connectedIds = [];
  const snapshot = createBaseSnapshot();
  const actions = {
    onNotify: () => {},
    onCopy: async () => true,
    onTestGateway: () => {},
    onConnectGateway: () => {},
    onAddGateway: async (draft) => {
      addedDrafts.push(draft);
      return { ok: true, gatewayId: 'gw_direct_lab' };
    },
    onConnectGatewayInstance: async (id) => {
      connectedIds.push(id);
    },
  };

  const driver = createReactHookDriver();
  const ctrl = driver.mount(() =>
    React.createElement(GatewayOnboardingFlow, { snapshot, actions, variant: 'desktop' }),
  );
  try {
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-test-btn'), null, '引导页直连表单不应展示连通性测试按钮');
    findByTestId(ctrl.getTree(), 'onboard-direct-host').props.onChange({
      target: { value: 'ws://192.168.1.99:9119' },
    });
    ctrl.rerender();
    assert.ok(findByTestId(ctrl.getTree(), 'onboard-ws-warning'));
    findByTestId(ctrl.getTree(), 'onboard-convert-ws-btn').props.onClick();
    ctrl.rerender();
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-direct-host').props.value, '192.168.1.99:9119');
    assert.equal(findByTestId(ctrl.getTree(), 'onboard-ws-warning'), null);

    const directNameEl = findByTestId(ctrl.getTree(), 'onboard-direct-name');
    assert.ok(directNameEl, '显示名称输入框默认应直接展开，无需额外点击折叠开关');
    assert.notEqual(findByTestId(ctrl.getTree(), 'onboard-direct-pass').props.placeholder, '••••••');
    findByTestId(ctrl.getTree(), 'onboard-direct-user').props.onChange({ target: { value: 'admin' } });
    findByTestId(ctrl.getTree(), 'onboard-direct-pass').props.onChange({ target: { value: 'pw' } });
    directNameEl.props.onChange({ target: { value: 'Office' } });
    ctrl.rerender();

    const form = findByTestId(ctrl.getTree(), 'gateway-onboarding-flow').props.children[0];
    assert.ok(form);
    const submitBtn = findByTestId(ctrl.getTree(), 'onboard-connect-btn');
    assert.equal(submitBtn.props.type, 'submit');
    // Trigger form submit directly
    const directForm = findByTestId(ctrl.getTree(), 'onboard-direct-host');
    assert.ok(directForm);
    // Find enclosing form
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
    assert.equal(addedDrafts.length, 1);
    assert.equal(addedDrafts[0].name, 'Office');
    assert.equal(addedDrafts[0].url, 'http://192.168.1.99:9119');
    assert.deepEqual(connectedIds, [], 'onAddGateway 成功后不得再触发二次 onConnectGatewayInstance');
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
