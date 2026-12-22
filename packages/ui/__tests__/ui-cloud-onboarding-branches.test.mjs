import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { setLocale } from '../dist/i18n/index.js';
import { GatewayOnboardingFlow } from '../dist/index.js';
import { CloudBindGatewaySection } from '../dist/components-react/settings/CloudBindGatewaySection.js';
import {
  OnboardingCloudAuthStep,
  OnboardingPluginWizardStep,
  OnboardingGatewayLoginStep,
} from '../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js';
import { GatewayOnboardingDirectForm } from '../dist/components-react/onboarding/GatewayOnboardingDirectForm.js';

function createReactHookDriver() {
  const slots = new Map();
  let pendingEffects = [];
  const noop = () => {};
  const fakeNode = () => ({
    nodeType: 1,
    ownerDocument: null,
    parentNode: null,
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    getAttribute: () => null,
    removeAttribute: noop,
    appendChild: noop,
    removeChild: noop,
    insertAdjacentElement: noop,
    insertAdjacentHTML: noop,
    remove: noop,
    cloneNode: () => fakeNode(),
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
    const keys = ['document', 'window', 'HTMLElement', 'HTMLFormElement', 'Element', 'Node', 'MutationObserver'];
    const prev = Object.fromEntries(keys.map((k) => [k, globalThis[k]]));
    class FakeEl {}
    class FakeForm extends FakeEl {}
    class FakeMutationObserver {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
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
      createTextNode: () => ({ nodeType: 3 }),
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
    globalThis.MutationObserver = FakeMutationObserver;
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
      const rerender = () =>
        withDomGlobals(() => {
          for (let round = 0; round < 4; round += 1) {
            pendingEffects = [];
            tree = resolve(renderFn(), 'root');
            const current = pendingEffects;
            pendingEffects = [];
            for (const fn of current) fn();
            if (current.length === 0) break;
          }
          return tree;
        });
      tree = flushFirst();
      function flushFirst() {
        return rerender();
      }
      return {
        get tree() { return tree; },
        rerender,
        unmount() {
          withDomGlobals(() => {
            for (const slot of slots.values()) {
              for (const entry of slot.effects) {
                if (typeof entry.cleanup === 'function') {
                  entry.cleanup();
                  entry.cleanup = undefined;
                }
              }
            }
            slots.clear();
          });
        },
      };
    },
  };
}

function findAll(node, predicate, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, predicate, acc);
    return acc;
  }
  if (predicate(node)) acc.push(node);
  if (node.props?.children !== undefined) findAll(node.props.children, predicate, acc);
  return acc;
}

function findByTestId(node, id) {
  return findAll(node, (n) => n.props?.['data-testid'] === id)[0] ?? null;
}

function findForm(node) {
  return findAll(node, (n) => n.type === 'form')[0] ?? null;
}

function collectText(node, acc = []) {
  if (node == null || typeof node === 'boolean') return acc;
  if (typeof node === 'string' || typeof node === 'number') {
    acc.push(String(node));
    return acc;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, acc);
    return acc;
  }
  if (typeof node === 'object' && node.props?.children !== undefined) {
    collectText(node.props.children, acc);
  }
  return acc;
}

function createDeferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function makeSnapshot(overrides = {}) {
  return {
    isOpen: true,
    section: 'cloud',
    theme: 'obsidian-gold',
    locale: 'zh',
    fontPrefs: { uiFont: 'default', codeFont: 'default', sizeScale: 'medium' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'wide',
    orgPrefs: { showDoneSection: true, autoReopenOnSend: true, collapsedIds: [], hiddenProjectIds: [] },
    projects: { status: 'ready', data: [] },
    profiles: { status: 'ready', data: [{ name: 'default', displayName: 'Hermes' }] },
    bots: [{ profile: 'default', displayName: 'Hermes' }],
    botManagement: { status: 'ready', roster: [], activeBotId: 'default', availableModels: [], wizard: { open: false, draft: {}, busy: false } },
    scopedProfile: 'default',
    providerViews: { status: 'ready', data: [] },
    providerFailures: [],
    subscriptionCatalog: { status: 'ready', data: [] },
    customEndpoints: { status: 'ready', data: [] },
    endpointProfiles: {},
    endpointFailures: [],
    providerAdminBusy: false,
    mcp: { status: 'ready', data: [] },
    skills: { status: 'ready', data: [] },
    gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'disconnected', latencyMs: 0 },
    appVersion: '0.1.0',
    platform: 'windows',
    busy: false,
    presenceLayout: 'stage',
    ...overrides,
  };
}

function makeActions(overrides = {}) {
  return {
    onClose: () => {},
    onSelectSection: () => {},
    onThemeChange: () => {},
    onLocaleChange: () => {},
    onFontPrefsChange: () => {},
    onActivityVariantChange: () => {},
    onConversationWidthChange: () => {},
    onPresenceLayoutChange: () => {},
    onRefreshProfiles: () => {},
    onOpenAgent: () => {},
    onBotDraftChange: () => {},
    onSelectBotSettle: () => {},
    onSaveBotConfig: async () => ({ ok: true }),
    onResetBotDraft: () => {},
    onOpenBotWizard: () => {},
    onCloseBotWizard: () => {},
    onBotWizardDraftChange: () => {},
    onSubmitCreateBot: async () => ({ ok: true }),
    onRetryBotList: () => {},
    onDismissBotError: () => {},
    onDismissBotConfirm: () => {},
    onConfirmBotExit: () => {},
    onCancelBotExit: () => {},
    onRegisterBotDirtyGuard: () => {},
    onRefreshExtensions: () => {},
    onReloadSkills: async () => ({ ok: true }),
    onTestGateway: () => {},
    onConnectGateway: () => {},
    onDisconnectGateway: () => {},
    onScopeProfileChange: () => {},
    onReloadProviders: () => {},
    onProbeEndpoint: async () => ({ ok: true, models: [] }),
    onSaveEndpoint: async () => ({ ok: true }),
    onDeleteEndpoint: async () => ({ ok: true }),
    onSwitchDefaultAndDisableProvider: async () => ({ ok: true }),
    onToggleProviderAgent: async () => ({ ok: true }),
    onActivateProvider: async () => ({ ok: true }),
    onStartLogin: async () => ({ ok: true }),
    onPollLogin: async () => ({ status: 'approved' }),
    onCancelLogin: () => {},
    onLogoutProvider: async () => ({ ok: true }),
    onNotify: () => {},
    onCopy: async () => true,
    ...overrides,
  };
}

/* ============================================================================
 * 3. CloudBindGatewaySection: short key, expired code, busy/error, copy/guidance branches
 * ============================================================================ */
test('CloudBindGatewaySection covers short key, expired countdown, codeBusy/codeError, copied state & guidance hints', () => {
  setLocale('zh-CN');
  let tab = 'agent';
  const copied = [];
  const driver = createReactHookDriver();
  let props = {
    activeBindingCode: { preAuthKey: 'short_key', expiresAtMs: Date.now() + 1000, ttlSec: 60 },
    bindingRemainingSec: 0,
    codeBusy: true,
    codeError: 'rate limited',
    canGenerateCode: true,
    onGenerateBindingCode: () => {},
    bindTab: tab,
    onBindTabChange: (next) => { tab = next; },
    copiedId: 'agent-prompt',
    onCopy: (id, text) => copied.push([id, text]),
    showOnlineHint: false,
    hideHeading: false,
    hideGuidance: false,
    pollingHint: undefined,
    onlineHint: undefined,
  };
  const mounted = driver.mount(() => React.createElement(CloudBindGatewaySection, props));
  try {
    assert.ok(collectText(mounted.tree).join(' ').includes('short_key'));
    assert.ok(collectText(mounted.tree).join(' ').includes('rate limited'));
    assert.ok(findByTestId(mounted.tree, 'cloud-bind-guidance'));

    // Toggle prompt collapsible & click copy code
    const toggleBtn = findAll(mounted.tree, (n) => n.type === 'button' && n.props?.onClick && !n.props?.['data-testid'] && !n.props?.['data-segmented-value'])[0];
    toggleBtn.props.onClick();
    findByTestId(mounted.tree, 'cloud-copy-code-btn').props.onClick();
    assert.deepEqual(copied[0], ['binding-code', 'short_key']);

    // Switch SegmentedControl to manual, then back to agent with copiedId=null, showOnlineHint = true with custom onlineHint
    const manualSeg = findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'manual')[0];
    manualSeg.props.onClick();
    props = {
      ...props,
      bindTab: tab,
      activeBindingCode: null,
      codeBusy: false,
      copiedId: null,
      showOnlineHint: true,
      onlineHint: 'Custom online hint',
    };
    mounted.rerender();
    assert.ok(collectText(findByTestId(mounted.tree, 'cloud-bind-guidance')).join('').includes('Custom online hint'));
    findByTestId(mounted.tree, 'cloud-copy-unix-btn').props.onClick();
    // Toggle manual OS between win & unix (line 258)
    findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'win')[0].props.onClick();
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'unix')[0].props.onClick();
    mounted.rerender();
    // Switch back to agent tab with activeBindingCode & copiedId=null (line 236) & default onlineHint (line 295)
    findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'agent')[0].props.onClick();
    props = { ...props, bindTab: tab, activeBindingCode: { preAuthKey: 'hf_long_preauth_key_123456', expiresAtMs: Date.now() + 1000, ttlSec: 60 }, copiedId: null, onlineHint: undefined, showOnlineHint: true };
    mounted.rerender();
    props = { ...props, showOnlineHint: false, pollingHint: 'Custom poll hint' };
    mounted.rerender();
    assert.equal(copied.length, 2);
  } finally {
    mounted.unmount();
  }
});

/* ============================================================================
 * 4. GatewayOnboardingCloudSteps: Auth, PluginWizard, GatewayLogin edge branches
 * ============================================================================ */
test('OnboardingCloudAuthStep covers fallback controlPlaneUrl, countdown, error branches, password login & OTP edges', async (t) => {
  setLocale('zh-CN');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  try {
    let snap = makeSnapshot({ relayAccount: undefined });
    let stepBackPayload = null;
    const reqDef = createDeferred();
    let reqMode = 'fail-no-msg';
    let verifyMode = 'fail-no-msg';
    let loginMode = 'fail-no-msg';
    let acts = makeActions();

    const driver = createReactHookDriver();
    const mounted = driver.mount(() =>
      React.createElement(OnboardingCloudAuthStep, {
        snapshot: snap,
        actions: acts,
        isMobile: true,
        hideBackButton: true,
        embeddedInSettings: true,
        onStepBackChange: (sb) => { stepBackPayload = sb; },
        onBack: () => {},
        onAuthenticated: () => {},
      }),
    );
    try {
      // Missing action guards (lines 107, 133)
      await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });

      acts = makeActions({
        onRelayRequestOtp: async () => {
          if (reqMode === 'pending') return reqDef.promise;
          if (reqMode === 'fail-no-msg') return { ok: false, retryAfterSec: 2 };
          if (reqMode === 'ok-no-retry') return { ok: true, expiresInSec: undefined };
          return { ok: true };
        },
        onRelayVerifyOtp: async () => {
          if (verifyMode === 'fail-no-msg') return { ok: false };
          return { ok: true };
        },
        onRelayLogin: async () => {
          if (loginMode === 'fail-no-msg') return { ok: false };
          return { ok: true };
        },
      });
      mounted.rerender();

      // Invalid email blur hint + clearing authError on email onChange (lines 99, 355, 357)
      const emailInput = findByTestId(mounted.tree, 'onboard-cloud-email-input');
      emailInput.props.onChange({ target: { value: 'bad-email' } });
      emailInput.props.onBlur();
      mounted.rerender();
      await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();
      // Typing again clears authError (line 357)
      findByTestId(mounted.tree, 'onboard-cloud-email-input').props.onChange({ target: { value: 'good@test.com' } });
      mounted.rerender();

      // Tick resend countdown down to 0 (line 73)
      t.mock.timers.tick(3000);
      mounted.rerender();

      // Succeed OTP request without retryAfterSec / expiresInSec (lines 116-120) & attach otpRefs
      reqMode = 'ok-no-retry';
      await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();
      const otpFocuses = [];
      for (let i = 0; i < 6; i += 1) {
        const inp = findByTestId(mounted.tree, `onboard-otp-digit-${i}`);
        if (typeof inp.ref === 'function') inp.ref({ focus: () => otpFocuses.push(i) });
      }
      t.mock.timers.tick(50);

      // OTP digit interactions: non-digits paste (!clean line 150), empty onChange (line 233), partial digits + overflow cursor >= OTP_LENGTH (line 161), focus next (line 166)
      const otp0 = findByTestId(mounted.tree, 'onboard-otp-digit-0');
      otp0.props.onPaste({ preventDefault: () => {}, clipboardData: { getData: () => 'abc' } });
      otp0.props.onChange({ target: { value: '' } });
      otp0.props.onChange({ target: { value: '12' } });
      mounted.rerender();
      findByTestId(mounted.tree, 'onboard-otp-digit-4').props.onChange({ target: { value: '5678' } }); // hits cursor >= OTP_LENGTH break (line 161)
      mounted.rerender();
      // Complete middle digits 2-3 then 4-5 so cursor === 6 && next.every(...) triggers submitOtpCode (line 167)
      findByTestId(mounted.tree, 'onboard-otp-digit-2').props.onChange({ target: { value: '34' } });
      mounted.rerender();
      findByTestId(mounted.tree, 'onboard-otp-digit-4').props.onChange({ target: { value: '56' } });
      await flushMicrotasks();
      mounted.rerender();
      // Paste >=6 digits with ref attached (lines 153-155) -> triggers submitOtpCode fail without message (line 139)
      findByTestId(mounted.tree, 'onboard-otp-digit-0').props.onPaste({ preventDefault: () => {}, clipboardData: { getData: () => '123456' } });
      await flushMicrotasks();
      mounted.rerender();
      t.mock.timers.tick(50);
      assert.ok(otpFocuses.length > 0);

      // Verify busy guard (line 133)
      const verifyDef = createDeferred();
      acts = makeActions({ ...acts, onRelayVerifyOtp: async () => verifyDef.promise });
      mounted.rerender();
      findByTestId(mounted.tree, 'onboard-otp-digit-0').props.onPaste({ preventDefault: () => {}, clipboardData: { getData: () => '654321' } });
      mounted.rerender();
      findByTestId(mounted.tree, 'onboard-verify-otp-btn').props.onClick(); // line 133 busy guard
      verifyDef.resolve({ ok: false });
      await flushMicrotasks();
      mounted.rerender();

      // StepBack callback invokes setOtpStep('email')
      assert.ok(stepBackPayload);
      stepBackPayload.onBack();
      mounted.rerender();

      // Pending OTP request -> busy guard on second submit (line 107)
      reqMode = 'pending';
      const p = findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();
      await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
      reqDef.resolve({ ok: false });
      await p;
      mounted.rerender();

      // Switch to password mode (line 383), toggle eye, submit fail -> ok
      findByTestId(mounted.tree, 'onboard-toggle-auth-mode').props.onClick();
      mounted.rerender();
      findByTestId(mounted.tree, 'onboard-cloud-email-input').props.onChange({ target: { value: 'good@test.com' } });
      findByTestId(mounted.tree, 'onboard-cloud-password-input').props.onChange({ target: { value: 'secret' } });
      const passEye = findAll(mounted.tree, (n) => n.type === 'button' && typeof n.props?.['aria-label'] === 'string')[0];
      passEye.props.onClick();
      mounted.rerender();
      await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();
      loginMode = 'fail-msg';
      acts = makeActions({ ...acts, onRelayLogin: async () => ({ ok: false, message: 'Bad password' }) });
      mounted.rerender();
      await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();
      loginMode = 'ok';
      acts = makeActions({ ...acts, onRelayLogin: async () => ({ ok: true }) });
      mounted.rerender();
      await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    } finally {
      mounted.unmount();
    }
  } finally {
    t.mock.timers.reset();
  }
});

test('OnboardingPluginWizardStep and OnboardingGatewayLoginStep cover remaining branches', async (t) => {
  setLocale('zh-CN');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  try {
    let wizardMode = 'fail';
    let copyOk = true;
    const codeDef = createDeferred();
    let skipCount = 0;
    const snap = makeSnapshot({
      gateways: [],
      relayAccount: {
        status: 'signed_in',
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        email: '',
        instances: [
          { instanceId: 'i1', hostname: 'h1', displayName: '', gwPubKeyHex: 'aa'.repeat(32), activePopId: 'pop-1', activePopRegion: '', activePopHealthy: true, online: true, deviceCount: 0 },
        ],
        busy: false,
      },
    });
    const acts = makeActions({
      onCopy: async () => copyOk,
      onRelayCreateBindingCode: async () => {
        if (wizardMode === 'fail') return { ok: false };
        if (wizardMode === 'ok-no-key') return { ok: true };
        return codeDef.promise;
      },
    });
    const driver = createReactHookDriver();
    const wizardMount = driver.mount(() =>
      React.createElement(OnboardingPluginWizardStep, {
        snapshot: snap,
        actions: acts,
        hideSkipButton: false,
        onSkip: () => { skipCount += 1; },
        onSelectGatewayForLogin: () => {},
      }),
    );
    try {
      // Let mount auto-request finish cleanly first
      await flushMicrotasks();
      wizardMount.rerender();
      // Now test 'ok-no-key' (line 522) and busy guard
      wizardMode = 'ok-no-key';
      findByTestId(wizardMount.tree, 'cloud-generate-code-btn').props.onClick();
      await flushMicrotasks();
      wizardMount.rerender();
      wizardMode = 'pending';
      findByTestId(wizardMount.tree, 'cloud-generate-code-btn').props.onClick();
      wizardMount.rerender();
      findByTestId(wizardMount.tree, 'cloud-generate-code-btn').props.onClick();
      codeDef.resolve({ ok: true, preAuthKey: 'hf_wiz_key_123456' });
      await flushMicrotasks();
      wizardMount.rerender();

      // Copy code with empty key (line 552) + onCopy false + copy code & agent prompt (line 557) + skip button
      snap.relayAccount.bindingCode = { preAuthKey: '', expiresAtMs: Date.now() + 60_000, ttlSec: 60 };
      wizardMount.rerender();
      findByTestId(wizardMount.tree, 'cloud-copy-code-btn').props.onClick();
      snap.relayAccount.bindingCode = undefined;
      copyOk = false;
      wizardMount.rerender();
      findByTestId(wizardMount.tree, 'cloud-copy-code-btn').props.onClick();
      await flushMicrotasks();
      copyOk = true;
      wizardMount.rerender();
      findByTestId(wizardMount.tree, 'cloud-copy-code-btn').props.onClick();
      await flushMicrotasks();
      findByTestId(wizardMount.tree, 'cloud-copy-agent-prompt-btn').props.onClick();
      await flushMicrotasks();
      t.mock.timers.tick(1700);
      findByTestId(wizardMount.tree, 'onboard-wizard-skip-btn').props.onClick();
      assert.equal(skipCount, 1);

      // Discovered instance without displayName/activePopRegion (line 612)
      snap.relayAccount.instances.push({
        instanceId: 'i_new',
        hostname: 'new-host',
        displayName: '',
        gwPubKeyHex: 'bb'.repeat(32),
        activePopId: '',
        activePopRegion: '',
        activePopHealthy: true,
        online: true,
        deviceCount: 0,
      });
      wizardMount.rerender();
      assert.ok(findByTestId(wizardMount.tree, 'onboard-discovered-banner'));
    } finally {
      wizardMount.unmount();
    }

    // OnboardingGatewayLoginStep: empty state with undefined gateways/relay (lines 655-657, 685) & non-relay_ prefix id (line 701)
    let bindNewCount = 0;
    const emptyDriver = createReactHookDriver();
    const emptyMount = emptyDriver.mount(() =>
      React.createElement(OnboardingGatewayLoginStep, {
        snapshot: makeSnapshot({ gateways: undefined, relayAccount: undefined }),
        actions: makeActions(),
        onBindNew: () => { bindNewCount += 1; },
      }),
    );
    const emptyDiv = findByTestId(emptyMount.tree, 'onboard-gateway-login-empty');
    assert.ok(emptyDiv);
    findAll(emptyDiv, (n) => n.type === 'button')[0].props.onClick();
    assert.equal(bindNewCount, 1);
    emptyMount.unmount();

    // Non-relay_ prefixed gateway id (line 701)
    const customRelays = [];
    const customDriver = createReactHookDriver();
    const customMount = customDriver.mount(() =>
      React.createElement(OnboardingGatewayLoginStep, {
        snapshot: makeSnapshot({
          gateways: [{ id: 'custom_gw_1', name: 'Custom', url: 'https://c.internal', enabled: true, routeKind: 'relay', status: 'offline' }],
          relayAccount: { status: 'signed_in', controlPlaneUrl: 'https://cp', instances: [], busy: false },
        }),
        actions: makeActions({
          onRelayConnectInstance: async (id) => { customRelays.push(id); return { ok: true }; },
        }),
        onBindNew: () => {},
      }),
    );
    findByTestId(customMount.tree, 'onboard-gw-submit-btn').props.onClick();
    await flushMicrotasks();
    assert.deepEqual(customRelays, ['custom_gw_1']);
    customMount.unmount();

    // Fallback from relay.instances when gateways has no relay items + error & fallback branches
    const reauthDef = createDeferred();
    let reauthMode = 'fail';
    let useReauth = true;
    let relayConnectFail = true;
    const connectedFallback = [];
    let useRelayConnect = true;
    const loginDriver = createReactHookDriver();
    const loginMount = loginDriver.mount(() =>
      React.createElement(OnboardingGatewayLoginStep, {
        snapshot: makeSnapshot({
          gateways: [{ id: 'direct_1', name: 'Direct', url: 'http://127.0.0.1:9119', enabled: true, status: 'connected' }],
          relayAccount: {
            status: 'signed_in',
            controlPlaneUrl: 'https://cp',
            instances: [
              { instanceId: 'r1', hostname: 'h1', displayName: '', gwPubKeyHex: 'aa'.repeat(32), activePopId: null, activePopRegion: null, activePopHealthy: true, online: true, deviceCount: 0 },
              { instanceId: 'r2', hostname: '', displayName: '', gwPubKeyHex: 'bb'.repeat(32), activePopId: null, activePopRegion: null, activePopHealthy: false, online: false, deviceCount: 0 },
            ],
            busy: false,
          },
        }),
        actions: makeActions({
          onReauthGateway: useReauth
            ? async () => (reauthMode === 'pending' ? reauthDef.promise : reauthMode === 'fail' ? { ok: false } : { ok: true })
            : undefined,
          onRelayConnectInstance: useRelayConnect ? async () => (relayConnectFail ? { ok: false } : { ok: true }) : undefined,
          onConnectGatewayInstance: async (id) => { connectedFallback.push(id); },
        }),
        initialTargetGatewayId: 'nonexistent',
        onBindNew: () => {},
      }),
    );
    try {
      // Switch selected gateway in multi-gateway list (line 741)
      findByTestId(loginMount.tree, 'onboard-gw-select-relay_r2').props.onClick();
      loginMount.rerender();

      // Reauth fail without message (line 704)
      findByTestId(loginMount.tree, 'onboard-gw-submit-btn').props.onClick();
      await flushMicrotasks();
      loginMount.rerender();

      // Reauth ok -> returns directly without duplicate connect call
      reauthMode = 'ok';
      findByTestId(loginMount.tree, 'onboard-gw-submit-btn').props.onClick();
      await flushMicrotasks();
      loginMount.rerender();
      assert.deepEqual(connectedFallback, []);

      // Fallback to onConnectGatewayInstance when both onReauthGateway and onRelayConnectInstance undefined
      useReauth = false;
      useRelayConnect = false;
      loginMount.rerender();
      findByTestId(loginMount.tree, 'onboard-gw-submit-btn').props.onClick();
      await flushMicrotasks();
      assert.deepEqual(connectedFallback, ['relay_r2']);

      // Restore onReauthGateway for busy guard
      useReauth = true;
      reauthMode = 'pending';
      loginMount.rerender();
      findByTestId(loginMount.tree, 'onboard-gw-submit-btn').props.onClick();
      loginMount.rerender();
      findByTestId(loginMount.tree, 'onboard-gw-submit-btn').props.onClick();
      reauthDef.resolve({ ok: true });
      await flushMicrotasks();
    } finally {
      loginMount.unmount();
    }
  } finally {
    t.mock.timers.reset();
  }
});

/* ============================================================================
 * 5. GatewayOnboardingDirectForm & GatewayOnboardingFlow remaining branches
 * ============================================================================ */
test('GatewayOnboardingDirectForm covers initial url preservation, wss conversion, malformed ws rejection, addGateway catch & mount options', async () => {
  setLocale('zh-CN');
  const connectCalls = [];
  let addResult = { ok: false };
  let addShouldThrow = false;
  let withAddAction = true;

  const driver = createReactHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewayOnboardingDirectForm, {
      snapshot: makeSnapshot({
        gateway: {
          url: '  https://gw.example.com:9119  ',
          username: 'u1',
          hasStoredPassword: false,
          profileName: '',
          status: 'disconnected',
          latencyMs: 0,
          test: { ok: false, message: 'Initial probe failed' },
        },
      }),
      actions: makeActions({
        onAddGateway: withAddAction
          ? async () => {
              if (addShouldThrow) throw new Error('Network unreachable');
              return addResult;
            }
          : undefined,
        onConnectGateway: (d) => connectCalls.push(d),
      }),
      compact: true,
      submitVariant: 'default',
    }),
  );
  try {
    assert.equal(findByTestId(mounted.tree, 'onboard-direct-host').props.value, 'https://gw.example.com:9119');
    assert.equal(findByTestId(mounted.tree, 'onboard-direct-proto'), null);
    assert.equal(findAll(mounted.tree, (n) => n.props?.['data-atom'] === 'select' || n.type === 'select').length, 0);

    // Initial feedback message from snapshot.gateway.test
    assert.ok(findByTestId(mounted.tree, 'onboard-direct-feedback'));

    // Empty url error
    findByTestId(mounted.tree, 'onboard-direct-host').props.onChange({ target: { value: '' } });
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'onboard-direct-feedback'), null);
    await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'onboard-direct-feedback'));

    // Malformed ws:// / wss:// (no host) must reject without rewriting to 'http://'
    for (const badWs of ['ws://', 'wss://']) {
      findByTestId(mounted.tree, 'onboard-direct-host').props.onChange({ target: { value: badWs } });
      mounted.rerender();
      await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();
      assert.equal(findByTestId(mounted.tree, 'onboard-direct-host').props.value, badWs);
      assert.ok(findByTestId(mounted.tree, 'onboard-direct-feedback'));
    }

    // Enter wss:// host and submit directly -> auto converts and refills input with https://
    findByTestId(mounted.tree, 'onboard-direct-host').props.onChange({ target: { value: 'WSS://gw.example.com:9119' } });
    mounted.rerender();
    const convert = findByTestId(mounted.tree, 'onboard-convert-ws-btn');
    assert.match(convert.props.className, /\bmin-h-8\b/);
    assert.match(convert.props.className, /after:-inset-y-2/);
    await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'onboard-direct-host').props.value, 'https://gw.example.com:9119');
    assert.ok(findByTestId(mounted.tree, 'onboard-direct-feedback'));

    // Rejected onAddGateway promise surfaces feedback instead of throwing unhandled rejection
    addShouldThrow = true;
    await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    assert.ok(collectText(findByTestId(mounted.tree, 'onboard-direct-feedback')).join('').includes('Network unreachable'));
    addShouldThrow = false;

    // onAddGateway ok handles connection itself -> no duplicate onConnectGateway
    addResult = { ok: true };
    await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    assert.equal(connectCalls.length, 0);

    // Without onAddGateway -> calls onConnectGateway directly
    withAddAction = false;
    mounted.rerender();
    await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    assert.equal(connectCalls.length, 1);
    assert.equal(connectCalls[0].url, 'https://gw.example.com:9119');
  } finally {
    mounted.unmount();
  }

  // Legacy plain host in snapshot.gateway.url is preserved in input and rejected until scheme is added
  const plainDriver = createReactHookDriver();
  const plainMount = plainDriver.mount(() =>
    React.createElement(GatewayOnboardingDirectForm, {
      snapshot: makeSnapshot({ gateway: { url: '10.0.0.5:9119', username: '', hasStoredPassword: false, profileName: 'work', status: 'disconnected', latencyMs: 0 } }),
      actions: makeActions({ onConnectGateway: (d) => connectCalls.push(d) }),
    }),
  );
  assert.equal(findByTestId(plainMount.tree, 'onboard-direct-host').props.value, '10.0.0.5:9119');
  await findForm(plainMount.tree).props.onSubmit({ preventDefault: () => {} });
  plainMount.rerender();
  assert.ok(findByTestId(plainMount.tree, 'onboard-direct-feedback'));
  assert.equal(connectCalls.length, 1);
  plainMount.unmount();
});

test('GatewayOnboardingFlow covers signed-in resume CTA, instance counting, mobile sub-screens, direct back & dismiss', async () => {
  setLocale('zh-CN');
  let dismissed = 0;
  let snap = makeSnapshot({
    gateways: [{ id: 'relay_g1', name: 'G1', url: 'https://g1.internal', enabled: true, routeKind: 'relay', status: 'auth_error' }],
    relayAccount: { status: 'signed_in', controlPlaneUrl: 'https://cp', email: 'resume@test.com', instances: [], busy: false },
  });
  const driver = createReactHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewayOnboardingFlow, {
      snapshot: snap,
      actions: makeActions(),
      variant: 'mobile',
      onDismissOnboarding: () => { dismissed += 1; },
    }),
  );
  try {
    // Signed-in CTA text shows resume email (lines 72-73)
    assert.ok(collectText(findByTestId(mounted.tree, 'onboard-cloud-entry-btn')).join('').includes('resume@test.com'));

    // ArrowRight / ArrowLeft keyboard navigation on mobile tabs
    findByTestId(mounted.tree, 'onboard-mobile-tab-direct').props.onClick();
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-onboarding-flow').props['data-screen'], 'direct');
    findByTestId(mounted.tree, 'onboard-back-direct-btn').props.onClick();
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-onboarding-flow').props['data-screen'], 'connect');

    // Click Cloud entry when signed_in & cloudInstanceCount > 0 -> goes to gateway-login on mobile (lines 186, 322)
    findByTestId(mounted.tree, 'onboard-cloud-entry-btn').props.onClick();
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-onboarding-flow').props['data-screen'], 'gateway-login');

    // Bind new -> plugin-wizard -> skip calls onDismissOnboarding
    findByTestId(mounted.tree, 'onboard-gw-bind-new-btn').props.onClick();
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-onboarding-flow').props['data-screen'], 'plugin-wizard');
    findByTestId(mounted.tree, 'onboard-wizard-skip-btn').props.onClick();
    assert.equal(dismissed, 1);
  } finally {
    mounted.unmount();
  }

    // Signed-out -> cloud-auth -> transitions to signed_in with cloudInstanceCount > 0 (line 195) & undefined gateways (line 181)
    let authSnap = makeSnapshot({
      gateways: undefined,
      relayAccount: undefined,
    });
    const authDriver = createReactHookDriver();
    const authMount = authDriver.mount(() =>
      React.createElement(GatewayOnboardingFlow, { snapshot: authSnap, actions: makeActions(), variant: 'desktop' }),
    );
    try {
      findByTestId(authMount.tree, 'onboard-cloud-entry-btn').props.onClick();
      authMount.rerender();
      assert.equal(findByTestId(authMount.tree, 'gateway-onboarding-flow').props['data-screen'], 'cloud-auth');
      authSnap = {
        ...authSnap,
        gateways: [{ id: 'custom_relay_id', name: 'G2', url: 'https://g2.internal', enabled: true, routeKind: 'relay', status: 'auth_error' }],
        relayAccount: { status: 'signed_in', controlPlaneUrl: 'https://cp', email: 'x@y.com', instances: [], busy: false },
      };
      authMount.rerender();
      assert.equal(findByTestId(authMount.tree, 'gateway-onboarding-flow').props['data-screen'], 'gateway-login');
      findByTestId(authMount.tree, 'onboard-gw-bind-new-btn').props.onClick();
      authMount.rerender();
      assert.equal(findByTestId(authMount.tree, 'gateway-onboarding-flow').props['data-screen'], 'plugin-wizard');
      // Skip without onDismissOnboarding -> returns to 'connect' (line 305)
      findByTestId(authMount.tree, 'onboard-wizard-skip-btn').props.onClick();
      authMount.rerender();
      assert.equal(findByTestId(authMount.tree, 'gateway-onboarding-flow').props['data-screen'], 'connect');
    } finally {
      authMount.unmount();
    }
});
