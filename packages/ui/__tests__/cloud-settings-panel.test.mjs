import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale, t } from '../dist/i18n/index.js';
import {
  CloudSettingsPanel,
  GatewaySettingsPanel,
  GatewayHealthPopover,
  SettingsModal,
  renderMiddlePod,
} from '../dist/index.js';
import {
  GatewayDirectSubpage,
  GatewayManageSubpage,
} from '../dist/components-react/settings/index.js';
import { MobileSettingsPage } from '../dist/components-react/mobile/index.js';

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
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}` : key;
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
          pendingEffects = [];
          tree = resolve(renderFn(), 'root');
          const current = pendingEffects;
          pendingEffects = [];
          for (const fn of current) fn();
          return tree;
        });
      rerender();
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
    botManagement: {
      status: 'ready',
      roster: [{ id: 'default', displayName: 'Hermes', model: 'gpt-4o', isDefault: true, hasDraft: false }],
      activeBotId: 'default',
      availableModels: [],
      wizard: {
        open: false,
        draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: 'default', cloneChannels: false, mirrorCredentials: false },
        busy: false,
      },
    },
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
    gateway: { url: 'http://127.0.0.1:9119', username: '', hasStoredPassword: false, profileName: 'default', status: 'connected', latencyMs: 10 },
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
    onCancelLogin: async () => {},
    onLogoutProvider: async () => ({ ok: true }),
    onNotify: () => {},
    onCopy: async () => true,
    ...overrides,
  };
}

test('CloudSettingsPanel signed-out: OTP 6-box grid layout, multi-digit paste, backspace/arrows, and password mode toggle', async (t) => {
  setLocale('zh');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  try {
    const otpRequests = [];
    const otpVerifies = [];
    // TC-SW-P1-04: 429 retryAfterSec & CHALLENGE_CANCELLED error states
    let nextOtpResult = { ok: true, expiresInSec: 60 };
    const driver = createReactHookDriver();
    const mounted = driver.mount(() =>
      React.createElement(CloudSettingsPanel, {
        snapshot: makeSnapshot({
          relayAccount: {
            status: 'signed_out',
            controlPlaneUrl: 'https://cloud.hermesflux.com',
            instances: [],
            busy: false,
          },
        }),
        actions: makeActions({
          onRelayRequestOtp: async (input) => {
            otpRequests.push(input);
            return nextOtpResult;
          },
          onRelayVerifyOtp: async (input) => {
            otpVerifies.push(input);
            return { ok: true };
          },
        }),
      }),
    );

    const emailInput = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-email-input')[0];
    assert.ok(emailInput);
    emailInput.props.onChange({ target: { value: 'alice@hermesflux.com' } });
    mounted.rerender();

    // Verify failure path (e.g. CHALLENGE_CANCELLED / 429 retryAfterSec) surfaces error banner
    nextOtpResult = { ok: false, retryAfterSec: 45, message: '请先完成安全验证后再试' };
    const otpFormFail = findAll(mounted.tree, (n) => typeof n.props?.onSubmit === 'function')[0];
    await otpFormFail.props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    const errNode = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-auth-error')[0];
    assert.ok(errNode);
    assert.match(JSON.stringify(errNode.props.children), /请先完成安全验证后再试/);

    nextOtpResult = { ok: true, expiresInSec: 300, retryAfterSec: 42 };
    const sendBtn = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-send-otp-btn')[0];
    assert.ok(sendBtn);
    const otpForm = findAll(mounted.tree, (n) => typeof n.props?.onSubmit === 'function')[0];
    await otpForm.props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();

    assert.equal(otpRequests.length, 2);
    assert.equal(otpRequests[1].email, 'alice@hermesflux.com');
    const resendBtn = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-resend-otp-btn')[0];
    assert.ok(resendBtn);
    assert.equal(resendBtn.props.disabled, true);
    assert.match(JSON.stringify(resendBtn.props.children), /42/);

    const grid = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-otp-grid')[0];
    assert.ok(grid);
    assert.deepEqual(grid.props.style, {
      display: 'grid',
      gridTemplateColumns: 'repeat(6, minmax(0, 44px))',
      gap: '8px',
    });

    const digit0 = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-otp-digit-0')[0];
    assert.equal(digit0.props.style.width, '100%');
    assert.equal(digit0.props.style.minWidth, 0);
    assert.equal(digit0.props.style.height, '44px');
    assert.equal(digit0.props.style.minHeight, '44px');
    assert.equal(digit0.props.style.textAlign, 'center');

    // Paste 6 digits into digit 0
    digit0.props.onPaste({
      preventDefault: () => {},
      clipboardData: { getData: () => '482910' },
    });
    mounted.rerender();
    for (let i = 0; i < 6; i += 1) {
      const box = findAll(mounted.tree, (n) => n.props?.['data-testid'] === `cloud-otp-digit-${i}`)[0];
      assert.equal(box.props.value, '482910'[i]);
    }

    // Backspace on box 5 clears it, then verify arrow navigation & backspace on empty box
    const box5 = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-otp-digit-5')[0];
    box5.props.onChange({ target: { value: '' } });
    mounted.rerender();
    const box5After = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-otp-digit-5')[0];
    assert.equal(box5After.props.value, '');
    box5After.props.onKeyDown({ key: 'Backspace', preventDefault: () => {} });
    mounted.rerender();
    const box4After = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-otp-digit-4')[0];
    assert.equal(box4After.props.value, '');

    // Fill 4 and 5 again and verify
    box4After.props.onChange({ target: { value: '1' } });
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-otp-digit-5')[0].props.onChange({ target: { value: '7' } });
    mounted.rerender();

    const verifyForm = findAll(mounted.tree, (n) => typeof n.props?.onSubmit === 'function')[0];
    await verifyForm.props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    assert.deepEqual(otpVerifies, [
      { controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'alice@hermesflux.com', code: '482917' },
    ]);

    // Toggle to password mode and back
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-toggle-password-mode')[0].props.onClick();
    mounted.rerender();
    assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-password-input').length, 1);

    mounted.unmount();
  } finally {
    t.mock.timers.reset();
  }
});

test('CloudSettingsPanel signed-in: binding code, Agent/Manual tabs, polling cleanup, auth_error reauth, rename, unbind & device revoke', async (t) => {
  setLocale('zh');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  try {
    let refreshCount = 0;
    const renamed = [];
    const unbound = [];
    const revoked = [];
    const reauthed = [];
    const copied = [];

    const snapshot = makeSnapshot({
      gateways: [
        {
          id: 'relay_inst_1',
          name: 'Office Mac',
          url: 'https://inst_1.relay.hermes.internal',
          username: 'admin',
          enabled: true,
          routeKind: 'relay',
          status: 'auth_error',
        },
      ],
      relayAccount: {
        status: 'signed_in',
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        email: 'alice@hermesflux.com',
        policyId: 'pro',
        deviceId: 'dev_current',
        usage: { monthlyBytes: 512 * 1024 * 1024, limitBytes: 2 * 1024 * 1024 * 1024 },
        instances: [
          {
            instanceId: 'inst_1',
            hostname: 'office-mac',
            displayName: 'Office Mac',
            gwPubKeyHex: 'aa'.repeat(32),
            activePopId: 'pop-1',
            activePopRegion: 'us-west',
            activePopHealthy: true,
            online: true,
            lastSeenMs: Date.now() - 120_000,
            deviceCount: 2,
          },
        ],
        devices: [
          { deviceId: 'dev_current', instanceId: 'inst_1', label: 'MacBook Pro', lastSeenMs: Date.now() },
          { deviceId: 'dev_old', instanceId: 'inst_1', label: 'Old Phone', lastSeenMs: Date.now() - 3600_000 },
        ],
        busy: false,
      },
    });

    const driver = createReactHookDriver();
    const mounted = driver.mount(() =>
      React.createElement(CloudSettingsPanel, {
        snapshot,
        actions: makeActions({
          onCopy: async (text) => {
            copied.push(text);
            return true;
          },
          onRelayRefreshInstances: async () => {
            refreshCount += 1;
          },
          onRelayCreateBindingCode: async () => ({
            ok: true,
            preAuthKey: 'hfr_preauth_secret_123456',
            expiresAtMs: Date.now() + 900_000,
            ttlSec: 900,
          }),
          onRelayRenameInstance: async (id, name) => {
            renamed.push([id, name]);
            return { ok: true };
          },
          onRelayUnbindInstance: async (id) => {
            unbound.push(id);
            return { ok: true };
          },
          onRelayRevokeDevice: async (id) => {
            revoked.push(id);
            return { ok: true };
          },
          onReauthGateway: async (gwId, creds) => {
            reauthed.push([gwId, creds]);
            return { ok: true };
          },
        }),
      }),
    );

    // Quota bar rendered
    assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-quota-row').length, 1);

    // Toggle bind section open (since instances.length > 0)
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-toggle-bind-btn')[0].props.onClick();
    mounted.rerender();
    assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-bind-section').length, 1);

    // Generate client-issued binding code -> Agent prompt contains code, mirror install scripts, Unix/Windows bind & no --start warning
    await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-generate-code-btn')[0].props.onClick();
    mounted.rerender();
    await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-copy-agent-prompt-btn')[0].props.onClick();
    assert.ok(copied[0].includes('hfr_preauth_secret_123456'));
    assert.ok(copied[0].includes('https://www.hermesflux.com/install-relay.sh'));
    assert.ok(copied[0].includes('https://www.hermesflux.com/install-relay.ps1'));
    assert.ok(copied[0].includes('hermes-flux-relay up --auth-key-stdin'));
    assert.ok(copied[0].includes("'hfr_preauth_secret_123456' | hermes relay up --auth-key-stdin"));
    assert.ok(copied[0].includes('hermes-flux-relay serve'));
    assert.ok(copied[0].includes('--start'));

    // Switch to Manual terminal tab
    const manualTabBtn = findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'manual')[0];
    manualTabBtn.props.onClick();
    mounted.rerender();
    const unixTabHtml = renderToStaticMarkup(
      findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-bind-tab-manual')[0],
    );
    assert.ok(unixTabHtml.includes('https://www.hermesflux.com/install-relay.sh'));
    assert.ok(unixTabHtml.includes('hermes-flux-relay up --auth-key-stdin'));
    assert.ok(unixTabHtml.includes('hermes-flux-relay serve'));
    assert.ok(unixTabHtml.includes('hermes-flux-relay login'));

    // Toggle Manual OS segment to Windows (PowerShell)
    const winOsBtn = findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'win')[0];
    winOsBtn.props.onClick();
    mounted.rerender();
    const manualTabHtml = renderToStaticMarkup(
      findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-bind-tab-manual')[0],
    );
    assert.ok(manualTabHtml.includes('https://www.hermesflux.com/install-relay.ps1'));
    assert.ok(
      manualTabHtml.includes('&#x27;hfr_preauth_secret_123456&#x27; | hermes-flux-relay up --auth-key-stdin') ||
        manualTabHtml.includes("'hfr_preauth_secret_123456' | hermes-flux-relay up --auth-key-stdin"),
    );

    // Polling tick fires every 4s
    t.mock.timers.tick(4100);
    assert.equal(refreshCount, 1);

    // auth_error -> explicit Enter Credentials button + inline form
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-reauth-btn-inst_1')[0].props.onClick();
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-reauth-username-inst_1')[0].props.onChange({
      target: { value: 'operator' },
    });
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-reauth-password-inst_1')[0].props.onChange({
      target: { value: 'newpass' },
    });
    mounted.rerender();
    await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-reauth-form-inst_1')[0].props.onSubmit({
      preventDefault: () => {},
    });
    mounted.rerender();
    assert.deepEqual(reauthed, [['relay_inst_1', { username: 'operator', password: 'newpass' }]]);

    // Rename instance
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-rename-btn-inst_1')[0].props.onClick();
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-rename-input-inst_1')[0].props.onChange({
      target: { value: 'Studio Mac' },
    });
    mounted.rerender();
    await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-rename-save-inst_1')[0].props.onClick();
    assert.deepEqual(renamed, [['inst_1', 'Studio Mac']]);

    // Unbind instance
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-unbind-btn-inst_1')[0].props.onClick();
    mounted.rerender();
    await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-unbind-confirm-btn-inst_1')[0].props.onClick();
    assert.deepEqual(unbound, ['inst_1']);

    // Revoke non-current device (current device has no revoke button)
    assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-revoke-device-dev_current').length, 0);
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-revoke-device-dev_old')[0].props.onClick();
    mounted.rerender();
    await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-revoke-confirm-dev_old')[0].props.onClick();
    assert.deepEqual(revoked, ['dev_old']);

    // Unmount stops polling cleanly
    mounted.unmount();
    t.mock.timers.tick(8000);
    assert.equal(refreshCount, 1);
  } finally {
    t.mock.timers.reset();
  }
});

test('GatewaySettingsPanel: ws:// -> http:// warning button, auth_error Enter Credentials inline form, and zero profile inputs', async () => {
  setLocale('zh');
  let draftState = { url: 'ws://127.0.0.1:9119/ws', username: 'u', password: '', profileName: 'default' };
  const singleHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot(),
      actions: makeActions(),
      gateway: {
        draft: draftState,
        onDraftChange: (next) => { draftState = next; },
        testedDraft: null,
        onTested: () => {},
      },
    }),
  );
  assert.match(singleHtml, /data-testid="gateway-ws-warning"/);
  assert.match(singleHtml, /data-testid="gateway-convert-ws-btn"/);
  assert.match(singleHtml, /http:\/\//);
  assert.equal(singleHtml.includes('settings-gateway-profile'), false);

  const driver = createReactHookDriver();
  const reauthCalls = [];
  const mountedSingle = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot(),
      actions: makeActions(),
      gateway: {
        draft: draftState,
        onDraftChange: (next) => { draftState = next; },
        testedDraft: null,
        onTested: () => {},
      },
    }),
  );
  findAll(mountedSingle.tree, (n) => n.props?.['data-testid'] === 'gateway-convert-ws-btn')[0].props.onClick();
  assert.equal(draftState.url, 'http://127.0.0.1:9119/ws');
  mountedSingle.unmount();

  const multiDriver = createReactHookDriver();
  const mountedMulti = multiDriver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        gateways: [
          {
            id: 'gw-1',
            name: 'Primary',
            url: 'http://127.0.0.1:9119',
            username: 'admin',
            enabled: true,
            status: 'auth_error',
          },
        ],
      }),
      actions: makeActions({
        onReauthGateway: async (id, creds) => {
          reauthCalls.push([id, creds]);
          return { ok: true };
        },
      }),
      gateway: {
        draft: draftState,
        onDraftChange: () => {},
        testedDraft: null,
        onTested: () => {},
      },
    }),
  );
  findAll(mountedMulti.tree, (n) => n.props?.['data-testid'] === 'gateway-reauth-btn-gw-1')[0].props.onClick();
  mountedMulti.rerender();
  findAll(mountedMulti.tree, (n) => n.props?.['data-testid'] === 'gateway-reauth-password-gw-1')[0].props.onChange({
    target: { value: 'secret99' },
  });
  mountedMulti.rerender();
  await findAll(mountedMulti.tree, (n) => n.props?.['data-testid'] === 'gateway-reauth-form-gw-1')[0].props.onSubmit({
    preventDefault: () => {},
  });
  assert.deepEqual(reauthCalls, [['gw-1', { username: 'admin', password: 'secret99' }]]);
  mountedMulti.unmount();
});

test('GatewayHealthPopover, MobileSettingsPage cloud subpage, SettingsModal cloud tab, and MiddlePod onboarding', () => {
  setLocale('zh');
  // 1. GatewayHealthPopover authError opens manage gateways
  let managed = 0;
  let closed = 0;
  const driver = createReactHookDriver();
  const pop = driver.mount(() =>
    React.createElement(GatewayHealthPopover, {
      gateways: [
        { gatewayId: 'gw-auth', name: 'AuthNode', status: 'offline', connected: false, authError: true, routeKind: 'relay' },
      ],
      onReconnectGateway: () => { throw new Error('should not reconnect directly'); },
      onManageGateways: () => { managed += 1; },
      onClose: () => { closed += 1; },
    }),
  );
  const actionBtn = findAll(pop.tree, (n) => n.props?.['data-testid'] === 'gw-health-action-gw-auth')[0];
  assert.ok(actionBtn);
  actionBtn.props.onClick();
  assert.equal(closed, 1);
  assert.equal(managed, 1);
  pop.unmount();

  // 2. MobileSettingsPage unified gateway row (shows Cloud online summary) & subpage
  const mobileRootHtml = renderToStaticMarkup(
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: null,
      appearancePref: 'dark',
      snapshot: makeSnapshot({
        relayAccount: {
          status: 'signed_in',
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          email: 'mob@test.com',
          instances: [
            {
              instanceId: 'i1',
              hostname: 'h1',
              gwPubKeyHex: '11'.repeat(32),
              activePopId: null,
              activePopRegion: null,
              activePopHealthy: true,
              online: true,
              deviceCount: 1,
            },
          ],
          busy: false,
        },
      }),
      onClose: () => {},
      onSelectSubpage: () => {},
      onSetAppearancePreference: () => {},
      settingsActions: makeActions(),
    }),
  );
  assert.equal(mobileRootHtml.includes('mobile-settings-row-cloud'), false);
  assert.match(mobileRootHtml, /data-testid="mobile-settings-row-gateway"/);
  assert.match(mobileRootHtml, /mob@test\.com/);

  const mobileCloudHtml = renderToStaticMarkup(
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'cloud',
      appearancePref: 'dark',
      snapshot: makeSnapshot(),
      onClose: () => {},
      onSelectSubpage: () => {},
      onSetAppearancePreference: () => {},
      settingsActions: makeActions(),
    }),
  );
  assert.match(mobileCloudHtml, /data-testid="mobile-settings-gateway"/);
  assert.match(mobileCloudHtml, /data-testid="gateway-settings-panel"/);

  // 3. SettingsModal routes legacy section 'cloud' to unified GatewaySettingsPanel
  const modalHtml = renderToStaticMarkup(
    React.createElement(SettingsModal, {
      snapshot: makeSnapshot({ section: 'cloud' }),
      actions: makeActions(),
    }),
  );
  assert.equal(modalHtml.includes('data-settings-section="cloud"'), false);
  assert.match(modalHtml, /data-testid="gateway-settings-panel"/);

  // 4. MiddlePod onboarding ws:// warning, 9119 hint, Cloud entry button, zero profile input
  const onboardHtml = renderMiddlePod({
    gatewayConnected: false,
    gatewayUrl: 'wss://gw.example.com:9119',
    messages: [],
  });
  assert.ok(onboardHtml.includes('id="onboarding-ws-warning"'));
  assert.ok(onboardHtml.includes('id="btn-convert-ws-url"'));
  assert.ok(onboardHtml.includes('id="btn-open-cloud-settings"'));
  assert.ok(onboardHtml.includes('9119'));
  assert.equal(onboardHtml.includes('onboarding-profile'), false);

  // 5. Verify zero occurrences of "Hermes" + " Cloud" (without Flux) in packages/ui/src & __tests__
  const forbiddenBrand = ['Hermes', 'Cloud'].join(' ');
  const uiRoot = path.resolve(import.meta.dirname, '..');
  for (const sub of ['src', '__tests__']) {
    const stack = [path.join(uiRoot, sub)];
    while (stack.length > 0) {
      const dir = stack.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          assert.equal(
            text.includes(forbiddenBrand),
            false,
            `Found forbidden "${forbiddenBrand}" without Flux in ${full}`,
          );
        }
      }
    }
  }
});

test('Unified GatewaySettingsPanel: pitch/signed-in cards hide plan/quota/url, 2-option picker, installId merge, and multi-address endpoints', async () => {
  setLocale('zh-CN');
  const driver = createReactHookDriver();

  // 1. Signed-out: pitch card shown without plan/quota/url or inline login inputs; CTA opens cloud-auth subpage
  const signedOutView = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        gateways: [
          {
            id: 'gw-1',
            name: 'Home',
            url: 'http://192.168.1.10:9119',
            username: 'admin',
            enabled: true,
            status: 'connected',
            installId: 'inst_same',
          },
        ],
        relayAccount: {
          status: 'signed_out',
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          instances: [],
          busy: false,
        },
      }),
      actions: makeActions({ onAddGateway: async () => ({ ok: true }), onRemoveGateway: async () => ({ ok: true }) }),
      gateway: {
        draft: { url: '', username: '', password: '', profileName: 'default' },
        onDraftChange: () => {},
        testedDraft: null,
        onTested: () => {},
      },
    }),
  );
  assert.equal(findAll(signedOutView.tree, (n) => n.props?.['data-testid'] === 'gateway-cloud-pitch-card').length, 1);
  assert.equal(findAll(signedOutView.tree, (n) => n.props?.['data-testid'] === 'cloud-email-input').length, 0);
  // Connected row hides Enter Credentials button and row trash button (delete moved to Manage)
  assert.equal(findAll(signedOutView.tree, (n) => n.props?.['data-testid'] === 'gateway-reauth-btn-gw-1').length, 0);
  assert.equal(findAll(signedOutView.tree, (n) => n.props?.['data-testid'] === 'gateway-remove-btn-gw-1').length, 0);
  const signedOutHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        relayAccount: { status: 'signed_out', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false },
      }),
      actions: makeActions({ onAddGateway: async () => ({ ok: true }), onRemoveGateway: async () => ({ ok: true }) }),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
    }),
  );
  assert.equal(signedOutHtml.includes('hf-onboard-feature-list'), false, 'Signed-out Cloud bar must stay compact single-row');
  for (const forbidden of ['方案', '流量配额', 'https://cloud.hermesflux.com']) {
    assert.equal(signedOutHtml.includes(forbidden), false, `Signed-out card must not expose ${forbidden}`);
  }
  findAll(signedOutView.tree, (n) => n.props?.['data-testid'] === 'gateway-cloud-login-btn')[0].props.onClick();
  signedOutView.rerender();
  assert.equal(findAll(signedOutView.tree, (n) => n.props?.['data-testid'] === 'gateway-cloud-auth-subpage').length, 1);
  signedOutView.unmount();

  const signedOutManageDriver = createReactHookDriver();
  const signedOutManageView = signedOutManageDriver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        gateways: [
          {
            id: 'gw-1',
            name: 'Home',
            url: 'http://192.168.1.10:9119',
            username: 'admin',
            enabled: true,
            status: 'connected',
            installId: 'inst_same',
          },
        ],
        relayAccount: { status: 'signed_out', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false },
      }),
      actions: makeActions({ onAddGateway: async () => ({ ok: true }), onRemoveGateway: async () => ({ ok: true }) }),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
    }),
  );
  findAll(signedOutManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-btn-gw-1')[0].props.onClick();
  signedOutManageView.rerender();
  assert.equal(Boolean(findAll(signedOutManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-remove-btn')[0].props.disabled), false);
  signedOutManageView.unmount();

  // 2. Signed-in + same installId merges Direct + Relay into 1 row; hides plan/quota/url; + 添加网关 opens 2-option dialog
  const signedInSnap = makeSnapshot({
    gateways: [
      {
        id: 'gw-direct-1',
        name: 'Studio Box',
        url: 'http://192.168.1.88:9119',
        username: 'admin',
        enabled: true,
        status: 'connected',
        installId: 'inst_same',
        endpoints: [
          { id: 'ep1', kind: 'lan', url: 'http://192.168.1.88:9119', enabled: true },
          { id: 'ep2', kind: 'tailscale', url: 'http://100.64.0.88:9119', enabled: true },
        ],
      },
    ],
    relayAccount: {
      status: 'signed_in',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      email: 'unified@hermesflux.com',
      policyId: 'pro_secret_plan',
      usage: { bytesUsed: 1234, bytesLimit: 99999, monthKey: '2026-12' },
      instances: [
        {
          instanceId: 'inst_cloud_1',
          installId: 'inst_same',
          hostname: 'studio-box',
          displayName: 'Studio Box',
          gwPubKeyHex: '11'.repeat(32),
          activePopId: 'pop-us-1',
          activePopRegion: 'us-west',
          activePopHealthy: true,
          online: true,
          deviceCount: 1,
        },
      ],
      busy: false,
    },
  });
  const signedInHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: signedInSnap,
      actions: makeActions({ onAddGateway: async () => ({ ok: true }), onRemoveGateway: async () => ({ ok: true }) }),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
    }),
  );
  assert.match(signedInHtml, /data-testid="gateway-cloud-signedin-card"/);
  assert.match(signedInHtml, /unified@hermesflux\.com/);
  for (const forbidden of ['pro_secret_plan', '流量配额', 'https://cloud.hermesflux.com']) {
    assert.equal(signedInHtml.includes(forbidden), false, `Signed-in card must not expose ${forbidden}`);
  }
  const mergedRows = signedInHtml.match(/data-testid="gateway-item-/g) || [];
  assert.equal(mergedRows.length, 1, 'Direct + Relay with matching installId must merge into 1 row');
  assert.doesNotMatch(signedInHtml, /gateway-default-badge-/, 'Single gateway must hide 默认 label');
  assert.doesNotMatch(signedInHtml, /云端加密|直连 ×2|192\.168\.1\.50/, 'List row shows active route only without capability pills or raw URL');
  assert.doesNotMatch(signedInHtml, /us-west/, 'POP region must stay hidden while actively connected via direct');
  assert.match(signedInHtml, /局域网/);

  const relayActiveSnap = makeSnapshot({
    gateways: [
      {
        id: 'gw_direct_1',
        name: 'Studio Box',
        url: 'http://192.168.1.50:18789',
        installId: 'inst_same',
        enabled: true,
        status: 'connected',
        routeKind: 'relay',
        activeRouteKind: 'relay',
        latencyMs: 85,
        endpoints: [
          { id: 'ep1', kind: 'lan', url: 'http://192.168.1.50:18789', enabled: true },
        ],
        hasRelay: true,
        relayInstanceId: 'inst_cloud_1',
        activePopRegion: 'cn-east',
      },
    ],
  });
  const relayActiveHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: relayActiveSnap,
      actions: makeActions({}),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
    }),
  );
  assert.match(relayActiveHtml, /badge-tint-cloud/);
  assert.match(relayActiveHtml, /Relay/);

  const signedInView = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: signedInSnap,
      actions: makeActions({ onAddGateway: async () => ({ ok: true }), onRemoveGateway: async () => ({ ok: true }) }),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
    }),
  );
  findAll(signedInView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-btn')[0].props.onClick();
  signedInView.rerender();
  assert.equal(findAll(signedInView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-choice-dialog').length, 1);
  findAll(signedInView.tree, (n) => n.props?.['data-testid'] === 'gateway-choice-relay-btn')[0].props.onClick();
  signedInView.rerender();
  assert.equal(findAll(signedInView.tree, (n) => n.props?.['data-testid'] === 'gateway-relay-subpage').length, 1);
  findAll(signedInView.tree, (n) => n.props?.['data-testid'] === 'gateway-subpage-back-btn')[0].props.onClick();
  signedInView.rerender();
  findAll(signedInView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-btn')[0].props.onClick();
  signedInView.rerender();
  findAll(signedInView.tree, (n) => n.props?.['data-testid'] === 'gateway-choice-local-btn')[0].props.onClick();
  signedInView.rerender();
  assert.equal(findAll(signedInView.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-subpage').length, 1);
  signedInView.unmount();

  // 3. GatewayDirectSubpage surfaces failure errors and auto-returns on success
  const directSubmitted = [];
  let directOutcome = { ok: false, message: '连接超时' };
  let directBackCount = 0;
  const directView = driver.mount(() =>
    React.createElement(GatewayDirectSubpage, {
      onBack: () => {
        directBackCount += 1;
      },
      onSubmit: async (draft) => {
        directSubmitted.push(draft);
        return directOutcome;
      },
    }),
  );
  findAll(directView.tree, (n) => n.props?.['data-testid'] === 'gateway-form-name')[0].props.onChange({ target: { value: 'MultiAddr' } });
  findAll(directView.tree, (n) => n.props?.['data-testid'] === 'gateway-form-url')[0].props.onChange({ target: { value: 'http://192.168.1.5:9119' } });
  findAll(directView.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-add-endpoint-btn')[0].props.onClick();
  directView.rerender();
  findAll(directView.tree, (n) => n.props?.['data-testid'] === 'gateway-form-url-1')[0].props.onChange({ target: { value: 'https://gw.example.com' } });
  directView.rerender();
  await findAll(directView.tree, (n) => n.type === 'form' && typeof n.props?.onSubmit === 'function')[0].props.onSubmit({
    preventDefault: () => {},
  });
  await Promise.resolve();
  directView.rerender();
  assert.equal(findAll(directView.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-error').length, 1);
  assert.equal(directBackCount, 0);

  directOutcome = { ok: true };
  await findAll(directView.tree, (n) => n.type === 'form' && typeof n.props?.onSubmit === 'function')[0].props.onSubmit({
    preventDefault: () => {},
  });
  await Promise.resolve();
  assert.equal(directBackCount, 1);
  assert.equal(directSubmitted.length, 2);
  assert.equal(directSubmitted[1].endpoints.length, 2);
  assert.equal(directSubmitted[1].endpoints[0].url, 'http://192.168.1.5:9119');
  assert.equal(directSubmitted[1].endpoints[1].url, 'https://gw.example.com');
  directView.unmount();

  // 4. GatewayManageSubpage Add Address: shows timeout/error inside dialog; auto-closes dialog when reachable & saved
  const manageUpdates = [];
  let addrTestOutcome = { ok: false, message: '连接超时' };
  const manageView = driver.mount(() =>
    React.createElement(GatewayManageSubpage, {
      gateway: signedInSnap.gateways[0],
      cloudSignedIn: true,
      canRemove: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions({
        onTestGatewayInstance: async () => addrTestOutcome,
        onUpdateGateway: async (id, draft) => {
          manageUpdates.push([id, draft]);
          return { ok: true };
        },
      }),
    }),
  );
  findAll(manageView.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-add-address-btn')[0].props.onClick();
  manageView.rerender();
  findAll(manageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-url-input')[0].props.onChange({
    target: { value: 'https://public.example.com:9119' },
  });
  manageView.rerender();
  await findAll(manageView.tree, (n) => n.type === 'form' && typeof n.props?.onSubmit === 'function')[0].props.onSubmit({
    preventDefault: () => {},
  });
  await Promise.resolve();
  await Promise.resolve();
  manageView.rerender();
  assert.equal(manageUpdates.length, 0);
  assert.equal(findAll(manageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-error').length, 1);
  assert.equal(findAll(manageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-address-dialog').length, 1);

  addrTestOutcome = { ok: true };
  await findAll(manageView.tree, (n) => n.type === 'form' && typeof n.props?.onSubmit === 'function')[0].props.onSubmit({
    preventDefault: () => {},
  });
  await Promise.resolve();
  await Promise.resolve();
  manageView.rerender();
  assert.equal(manageUpdates.length, 1);
  assert.equal(manageUpdates[0][0], 'gw-direct-1');
  assert.equal(manageUpdates[0][1].endpoints.length, 3);
  assert.equal(findAll(manageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-address-dialog').length, 0);
  manageView.unmount();

  // 5. LAN active route badge, custom endpoint label, multi-gateway 默认 badge & MobileSettingsPage parity
  const lanSnap = makeSnapshot({
    gateways: [
      {
        id: 'gw_lan_1',
        name: 'Home Box',
        url: 'http://192.168.1.2:9119',
        installId: 'inst_lan',
        enabled: true,
        isDefault: true,
        status: 'connected',
        routeKind: 'lan',
        activeRouteKind: 'lan',
        activeEndpointUrl: 'http://192.168.1.2:9119',
        latencyMs: 6,
        endpoints: [{ id: 'ep1', kind: 'lan', label: '家里内网', url: 'http://192.168.1.2:9119', enabled: true }],
        hasRelay: true,
        relayInstanceId: 'inst_lan_relay',
        activePopRegion: 'us-west',
      },
      {
        id: 'gw_office_2',
        name: 'Office Box',
        url: 'https://office.example.com',
        enabled: true,
        status: 'connected',
        routeKind: 'direct',
        activeRouteKind: 'direct',
        activeEndpointUrl: 'https://office.example.com',
        latencyMs: 18,
        endpoints: [{ id: 'ep2', kind: 'public', url: 'https://office.example.com', enabled: true }],
      },
    ],
  });
  const lanDesktopHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: lanSnap,
      actions: makeActions({}),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
    }),
  );
  assert.match(lanDesktopHtml, /data-testid="gateway-active-route-gw_lan_1"/);
  assert.match(lanDesktopHtml, /家里内网/);
  assert.match(lanDesktopHtml, /data-testid="gateway-default-badge-gw_lan_1"/);
  assert.match(lanDesktopHtml, /· 默认/);
  assert.doesNotMatch(lanDesktopHtml, /gateway-default-badge-gw_office_2/);
  assert.doesNotMatch(lanDesktopHtml, /192\.168\.1\.2|office\.example\.com/, 'List row must omit raw URLs');
  assert.doesNotMatch(lanDesktopHtml, /us-west/, 'LAN active route must suppress POP region badge');

  const mobileGatewayHtml = renderToStaticMarkup(
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'cloud',
      appearancePref: 'dark',
      snapshot: relayActiveSnap,
      onClose: () => {},
      onSelectSubpage: () => {},
      onSetAppearancePreference: () => {},
      settingsActions: makeActions(),
    }),
  );
  assert.match(mobileGatewayHtml, /data-testid="gateway-active-route-gw_direct_1"/);
  assert.match(mobileGatewayHtml, /Relay/);
  assert.doesNotMatch(mobileGatewayHtml, /gateway-remove-btn-gw_direct_1/, 'Mobile list hides trash icon in favor of Manage subpage');

  // 5b. GatewayManageSubpage renders 云服务 icon badge, 直连 ×2, and Set Default action when >=2 gateways
  const manageHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: {
        ...lanSnap.gateways[1],
        endpoints: [
          { id: 'ep_pub', kind: 'public', url: 'https://office.example.com', enabled: true },
          { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.2:9119', enabled: true },
        ],
      },
      cloudSignedIn: true,
      canRemove: true,
      showDefaultOption: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions({}),
    }),
  );
  assert.match(manageHtml, />公网</);
  assert.match(manageHtml, />局域网</);
  assert.doesNotMatch(manageHtml, />public</);
  assert.doesNotMatch(manageHtml, />lan</);
  assert.doesNotMatch(manageHtml, /rounded-window border border-border-subtle bg-card/, 'Desktop Manage stays borderless');
  assert.equal((manageHtml.match(/直连 ×2/g) || []).length, 1, '直连 ×2 appears only once in Manage');
  assert.ok(
    manageHtml.indexOf('支持为同一台网关添加多个直连地址') < manageHtml.indexOf('https://office.example.com'),
    'Multi-route hint appears above endpoint rows',
  );

  const mobileManageHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: {
        ...lanSnap.gateways[1],
        endpoints: [
          { id: 'ep_pub', kind: 'public', url: 'https://office.example.com', enabled: true },
        ],
      },
      cloudSignedIn: true,
      canRemove: true,
      showDefaultOption: true,
      hideBackHeader: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions({ onToggleGatewayEnabled: assert.fail }),
    }),
  );
  assert.doesNotMatch(mobileManageHtml, /rounded-window border border-border-subtle bg-card/, 'Manage uses the flat settings layout');
  assert.match(mobileManageHtml, /<button[^>]*data-density="mobile"[^>]*role="switch"|<button[^>]*role="switch"[^>]*data-density="mobile"/);

  const setDefaultCalls = [];
  const renameCalls = [];
  const manageDefaultView = driver.mount(() =>
    React.createElement(GatewayManageSubpage, {
      gateway: lanSnap.gateways[1],
      cloudSignedIn: true,
      canRemove: true,
      showDefaultOption: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions({
        onSetDefaultGateway: async (id) => {
          setDefaultCalls.push(id);
          return { ok: true };
        },
        onUpdateGateway: async (id, draft) => {
          renameCalls.push([id, draft.name]);
          return { ok: true };
        },
      }),
    }),
  );
  await findAll(manageDefaultView.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-set-default-btn')[0].props.onClick();
  await Promise.resolve();
  assert.deepEqual(setDefaultCalls, ['gw_office_2']);
  const nameInput = findAll(manageDefaultView.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-name-input')[0];
  nameInput.props.onChange({ target: { value: 'Office Renamed' } });
  manageDefaultView.rerender();
  await findAll(manageDefaultView.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-name-input')[0].props.onBlur();
  await Promise.resolve();
  assert.deepEqual(renameCalls, [['gw_office_2', 'Office Renamed']]);
  manageDefaultView.unmount();

  // 6. GatewayManageSubpage Add Address: reveals inline username/password on authError and persists credentials on save
  const authProbes = [];
  const authUpdates = [];
  let failAuthOnce = true;
  const authManageView = driver.mount(() =>
    React.createElement(GatewayManageSubpage, {
      gateway: {
        ...signedInSnap.gateways[0],
        id: 'relay_inst_auth',
        url: 'https://inst_auth.relay.hermes.internal',
        username: 'alice',
        hasRelay: true,
        relayInstanceId: 'inst_auth',
        endpoints: [],
      },
      cloudSignedIn: true,
      canRemove: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeActions({
        onTestGatewayInstance: async (draft) => {
          authProbes.push(draft);
          if (failAuthOnce) {
            failAuthOnce = false;
            return { ok: false, authError: true, message: '该网关开启了安全拦截，必须输入用户名与密码' };
          }
          return { ok: true };
        },
        onUpdateGateway: async (id, draft) => {
          authUpdates.push([id, draft]);
          return { ok: true };
        },
      }),
    }),
  );
  findAll(authManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-add-address-btn')[0].props.onClick();
  authManageView.rerender();
  assert.equal(findAll(authManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-password-input').length, 0);
  findAll(authManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-url-input')[0].props.onChange({
    target: { value: 'http://192.168.1.9:9119' },
  });
  authManageView.rerender();
  await findAll(authManageView.tree, (n) => n.type === 'form' && typeof n.props?.onSubmit === 'function')[0].props.onSubmit({
    preventDefault: () => {},
  });
  await Promise.resolve();
  await Promise.resolve();
  authManageView.rerender();
  assert.equal(findAll(authManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-username-input').length, 1);
  assert.equal(findAll(authManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-password-input').length, 1);
  findAll(authManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-password-input')[0].props.onChange({
    target: { value: 'typed-secret' },
  });
  authManageView.rerender();
  await findAll(authManageView.tree, (n) => n.type === 'form' && typeof n.props?.onSubmit === 'function')[0].props.onSubmit({
    preventDefault: () => {},
  });
  await Promise.resolve();
  await Promise.resolve();
  authManageView.rerender();
  assert.equal(authProbes.length, 2);
  assert.equal(authProbes[1].username, 'alice');
  assert.equal(authProbes[1].password, 'typed-secret');
  assert.equal(authUpdates.length, 1);
  assert.equal(authUpdates[0][1].username, 'alice');
  assert.equal(authUpdates[0][1].password, 'typed-secret');
  assert.equal(authUpdates[0][1].endpoints.length, 1);
  assert.equal(findAll(authManageView.tree, (n) => n.props?.['data-testid'] === 'gateway-add-address-dialog').length, 0);
  authManageView.unmount();
});
