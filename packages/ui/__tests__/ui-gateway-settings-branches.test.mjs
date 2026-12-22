import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { setLocale } from '../dist/i18n/index.js';
import { GatewaySettingsPanel, GatewayManageSubpage } from '../dist/index.js';
import { GatewayDevicesSubpage, GatewayDirectSubpage } from '../dist/components-react/settings/index.js';

function createReactHookDriver(opts = {}) {
  const slots = new Map();
  let pendingEffects = [];
  let visitedSlots = null;
  let capturedOpenChanges = [];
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
    closest: opts.closest ?? (() => null),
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

    if (typeof node.props?.onOpenChange === 'function') {
      capturedOpenChanges.push(node.props.onOpenChange);
    }
    if (compFn) {
      const compTag = compFn.name || 'Fn';
      const scopedKey = node.key != null ? `${key}>${compTag}#k=${String(node.key)}` : `${key}>${compTag}`;
      visitedSlots?.add(scopedKey);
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
      if (rendered && typeof rendered === 'object' && rendered.props?.ref !== undefined) {
        // no-op
      }
      return resolve(rendered, `${scopedKey}>${compFn.name || 'Fn'}`);
    }

    if (node.props?.['data-testid'] === 'gateway-settings-panel' && node.props?.ref && typeof node.props.ref === 'object') {
      node.props.ref.current = fakeNode();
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
            capturedOpenChanges = [];
            visitedSlots = new Set();
            tree = resolve(renderFn(), 'root');
            for (const [slotKey, slot] of Array.from(slots.entries())) {
              if (!visitedSlots.has(slotKey)) {
                for (const entry of slot.effects) {
                  if (typeof entry.cleanup === 'function') {
                    entry.cleanup();
                    entry.cleanup = undefined;
                  }
                }
                slots.delete(slotKey);
              }
            }
            visitedSlots = null;
            const current = pendingEffects;
            pendingEffects = [];
            for (const fn of current) fn();
            if (current.length === 0) break;
          }
          return tree;
        });
      tree = rerender();
      return {
        get tree() { return tree; },
        getOpenChanges: () => capturedOpenChanges,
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
    section: 'gateway',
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
 * 1. GatewayManageSubpage: relay/direct fallback, persist errors, rename, addresses, default, reprobe, undo
 * ============================================================================ */
test('GatewayManageSubpage covers directEndpoints fallback, persist error/throw, rename cloud fallback, address edit/auth/offline, setDefault & undo', async (t) => {
  setLocale('zh-CN');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    // 1a. Relay gateway without onUpdateGateway -> uses onRelayRenameInstance & onRelayUpdateInstanceRoutes + hideBackHeader
    let gw = {
      id: 'relay_inst_m1',
      name: 'Relay Node',
      url: '',
      username: undefined,
      enabled: true,
      routeKind: 'relay',
      hasRelay: true,
      relayInstanceId: 'inst_m1',
      status: 'connected',
      routePolicy: 'direct-only',
      endpoints: [
        { id: 'ep1', kind: 'lan', url: 'http://10.0.0.1:9119', enabled: true },
      ],
    };
    let renameRes = { ok: false };
    let routeRes = { ok: false };
    let reauthRes = { ok: false };
    let testMode = 'auth-fail';
    const testDef = createDeferred();
    const reprobeDef = createDeferred();
    let setDefaultMode = 'fail';
    let modalBack = null;

    let acts = makeActions({
      onRelayRenameInstance: async () => renameRes,
      onRelayUpdateInstanceRoutes: async () => routeRes,
      onReauthGateway: async () => reauthRes,
      onTestGatewayInstance: async () => {
        if (testMode === 'pending') return testDef.promise;
        if (testMode === 'throw') throw new Error('probe boom');
        if (testMode === 'auth-fail') return { ok: false, authError: true, message: '401 Unauthorized' };
        if (testMode === 'net-fail') return { ok: false, authError: false, message: 'ECONNREFUSED' };
        return { ok: true };
      },
      onReprobeGatewayRoutes: async () => reprobeDef.promise,
      onSetDefaultGateway: async () => {
        if (setDefaultMode === 'throw') throw new Error('default boom');
        return { ok: false };
      },
    });

    const driver = createReactHookDriver();
    const mounted = driver.mount(() =>
      React.createElement(GatewayManageSubpage, {
        gateway: gw,
        cloudSignedIn: true,
        canRemove: true,
        showDefaultOption: true,
        hideBackHeader: true,
        mobileSheet: true,
        onSubModalBackChange: (v) => { modalBack = v; },
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: acts,
      }),
    );
    try {
      // Open rename sheet on mobile -> save name: fail, then ok
      findByTestId(mounted.tree, 'gateway-mobile-rename-btn').props.onClick();
      mounted.rerender();
      findByTestId(mounted.tree, 'gateway-manage-name-input').props.onChange({ target: { value: 'Relay Renamed' } });
      mounted.rerender();
      findByTestId(mounted.tree, 'gateway-manage-name-save-btn').props.onClick();
      await flushMicrotasks();
      mounted.rerender();
      assert.ok(collectText(mounted.tree).join(' ').length > 0);
      renameRes = { ok: true };
      findByTestId(mounted.tree, 'gateway-mobile-rename-btn').props.onClick();
      mounted.rerender();
      findByTestId(mounted.tree, 'gateway-manage-name-save-btn').props.onClick();
      await flushMicrotasks();
      mounted.rerender();

      findByTestId(mounted.tree, 'gateway-open-addresses').props.onClick();
      mounted.rerender();
      // Edit address subpage: remove last direct endpoint on a relay gateway -> nextEndpoints becomes [] -> nextPrimaryUrl uses gateway.url & routeRes fails
      findByTestId(mounted.tree, 'gateway-manage-edit-addr-ep1').props.onClick();
      mounted.rerender();
      findByTestId(mounted.tree, 'gateway-manage-del-addr-ep1').props.onClick();
      await flushMicrotasks();
      mounted.rerender();

      // Re-open edit address subpage: test empty url, invalid scheme, wss:// conversion, auth failure -> show password -> reauth failure -> reauth ok + route ok
      findByTestId(mounted.tree, 'gateway-manage-edit-addr-ep1').props.onClick();
      mounted.rerender();
      assert.ok(modalBack);
      const addrForm = () => findByTestId(mounted.tree, 'gateway-address-subpage');
      findByTestId(mounted.tree, 'gateway-add-addr-url-input').props.onChange({ target: { value: '' } });
      mounted.rerender();
      addrForm().props.onSubmit({ preventDefault: () => {} });

      findByTestId(mounted.tree, 'gateway-add-addr-url-input').props.onChange({ target: { value: 'ftp://bad' } });
      mounted.rerender();
      addrForm().props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();

      findByTestId(mounted.tree, 'gateway-add-addr-url-input').props.onChange({ target: { value: 'wss://10.0.0.1:9119/' } });
      mounted.rerender();
      addrForm().props.onSubmit({ preventDefault: () => {} });
      await flushMicrotasks();
      mounted.rerender();

      findByTestId(mounted.tree, 'gateway-add-addr-username-input').props.onChange({ target: { value: 'admin' } });
      findByTestId(mounted.tree, 'gateway-add-addr-password-input').props.onChange({ target: { value: 'pw' } });
      const eyeBtn = findAll(findByTestId(mounted.tree, 'gateway-address-subpage'), (n) => n.type === 'button' && typeof n.props?.['aria-label'] === 'string' && !n.props?.['data-testid'])[0];
      eyeBtn.props.onClick();
      mounted.rerender();

      testMode = 'ok';
      findByTestId(mounted.tree, 'gateway-add-addr-label-input').props.onChange({ target: { value: '' } });
      mounted.rerender();
      addrForm().props.onSubmit({ preventDefault: () => {} });
      await flushMicrotasks();
      mounted.rerender();

      reauthRes = { ok: true };
      routeRes = { ok: true };
      addrForm().props.onSubmit({ preventDefault: () => {} });
      await flushMicrotasks();
      mounted.rerender();

      // Add address subpage: cleartext public http warning, probe throws -> Save Offline, busy guard, label non-empty
      modalBack.rightAction.props.onClick();
      mounted.rerender();
      findAll(findByTestId(mounted.tree, 'gateway-address-subpage'), (n) => n.props?.['data-segmented-value'] === 'public')[0].props.onClick();
      findByTestId(mounted.tree, 'gateway-add-addr-url-input').props.onChange({ target: { value: 'http://8.8.8.8:9119' } });
      findByTestId(mounted.tree, 'gateway-add-addr-label-input').props.onChange({ target: { value: 'Public Label' } });
      mounted.rerender();
      testMode = 'throw';
      addrForm().props.onSubmit({ preventDefault: () => {} });
      await flushMicrotasks();
      mounted.rerender();
      assert.ok(findByTestId(mounted.tree, 'gateway-add-addr-save-offline-btn'));
      findByTestId(mounted.tree, 'gateway-add-addr-url-input').props.onChange({ target: { value: 'https://10.0.0.1:9119' } });
      mounted.rerender();
      addrForm().props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();
      findByTestId(mounted.tree, 'gateway-add-addr-url-input').props.onChange({ target: { value: 'http://10.0.0.2:9119' } });
      mounted.rerender();

      testMode = 'pending';
      addrForm().props.onSubmit({ preventDefault: () => {} });
      mounted.rerender();
      addrForm().props.onSubmit({ preventDefault: () => {} });
      testDef.resolve({ ok: true });
      await flushMicrotasks();
      mounted.rerender();

      assert.ok(findByTestId(mounted.tree, 'gateway-address-subpage'));
      modalBack.onBack();
      mounted.rerender();
      assert.ok(modalBack.rightAction?.props?.['data-testid'] === 'gateway-manage-add-address-btn');
      modalBack.onBack();
      mounted.rerender();
      // Set default when isDefault is already true (line 404) & fail (line 410) & throw (line 412)
      gw = { ...gw, isDefault: true };
      mounted.rerender();
      gw = { ...gw, isDefault: false };
      mounted.rerender();
      // Open mobile service sheet for default gateway and reprobe actions
      findByTestId(mounted.tree, 'gateway-mobile-service-row').props.onClick();
      mounted.rerender();
      findByTestId(mounted.tree, 'gateway-manage-set-default-btn').props.onClick();
      await flushMicrotasks();
      mounted.rerender();
      setDefaultMode = 'throw';
      findByTestId(mounted.tree, 'gateway-manage-set-default-btn').props.onClick();
      await flushMicrotasks();
      mounted.rerender();

      // Reprobe busy guard (line 450)
      findByTestId(mounted.tree, 'gateway-manage-reprobe-btn').props.onClick();
      mounted.rerender();
      findByTestId(mounted.tree, 'gateway-manage-reprobe-btn').props.onClick();
      reprobeDef.resolve();
      await flushMicrotasks();
      mounted.rerender();
    } finally {
      mounted.unmount();
    }

    // 1b. Direct gateway with onUpdateGateway: directEndpoints fallback (routeKind: 'lan' vs 'public', line 165), fail/throw (lines 201, 226, 255), undo + timer
    let updateMode = 'fail';
    const undoDef = createDeferred();
    const directActs = makeActions({
      onUpdateGateway: async () => {
        if (updateMode === 'pending') return undoDef.promise;
        if (updateMode === 'throw') throw new Error('update boom');
        if (updateMode === 'throw-str') throw 'non-error';
        if (updateMode === 'fail') return { ok: false };
        return { ok: true };
      },
    });
    let directGw = {
      id: 'gw_direct_1',
      name: 'Direct GW',
      url: 'http://192.168.1.50:9119',
      enabled: true,
      routeKind: 'lan',
      status: 'connected',
    };
    const dDriver = createReactHookDriver();
    const dMount = dDriver.mount(() =>
      React.createElement(GatewayManageSubpage, {
        gateway: directGw,
        cloudSignedIn: true,
        canRemove: true,
        hideBackHeader: false,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: directActs,
      }),
    );
    try {
      // Failed save keeps the draft available for retry.
      findByTestId(dMount.tree, 'gateway-manage-name-edit-btn').props.onClick();
      dMount.rerender();
      findByTestId(dMount.tree, 'gateway-manage-name-input').props.onChange({ target: { value: 'New Name' } });
      dMount.rerender();
      findByTestId(dMount.tree, 'gateway-manage-name-save-btn').props.onClick();
      await flushMicrotasks();
      dMount.rerender();

      assert.equal(findByTestId(dMount.tree, 'gateway-manage-name-input').props.value, 'New Name');
      assert.ok(findByTestId(dMount.tree, 'gateway-manage-name-error'));
      // Remove when directEndpoints.length <= 1 && !hasRelay -> early return (line 420)
      findByTestId(dMount.tree, 'gateway-manage-del-addr-ep_primary').props.onClick();

      // Update gateway with 2 endpoints & pinned policy -> remove pinned endpoint -> undo while busy -> timer expire
      directGw = {
        ...directGw,
        routeKind: 'public',
        routePolicy: 'pinned:e1',
        endpoints: [
          { id: 'e1', kind: 'public', url: 'https://pub.example.com', enabled: true },
          { id: 'e2', kind: 'lan', url: 'http://192.168.1.51:9119', enabled: true },
        ],
      };
      dMount.rerender();

      // Persist throw non-Error (line 227) & fail (line 201) via pin button
      findByTestId(dMount.tree, 'gateway-manage-pin-addr-e2').props.onClick();
      await flushMicrotasks();
      updateMode = 'throw-str';
      findByTestId(dMount.tree, 'gateway-manage-pin-addr-e2').props.onClick();
      await flushMicrotasks();

      // Remove e1 -> clears pinned:e1 (line 422), sets undoDelete; remove e2 right away -> clears existing undoTimerRef (line 427)
      updateMode = 'ok';
      directGw = {
        ...directGw,
        hasRelay: true,
        routeKind: 'tailscale',
        routePolicy: 'relay-only',
        enabled: false,
      };
      dMount.rerender();
      findByTestId(dMount.tree, 'gateway-manage-del-addr-e1').props.onClick();
      await flushMicrotasks();
      dMount.rerender();
      assert.ok(findByTestId(dMount.tree, 'gateway-manage-undo-banner'));
      findByTestId(dMount.tree, 'gateway-manage-del-addr-e2').props.onClick();
      await flushMicrotasks();
      dMount.rerender();

      // Undo while busy guard (line 439): start pin pending while undo banner is open, rerender, then click undo button
      updateMode = 'pending';
      findByTestId(dMount.tree, 'gateway-manage-pin-addr-e2').props.onClick();
      dMount.rerender();
      findByTestId(dMount.tree, 'gateway-manage-undo-btn').props.onClick();
      undoDef.resolve({ ok: true });
      await flushMicrotasks();
      dMount.rerender();

      // Now trigger normal undo
      updateMode = 'ok';
      findByTestId(dMount.tree, 'gateway-manage-undo-btn').props.onClick();
      await flushMicrotasks();
      dMount.rerender();

      // Remove e1 again and unmount before 5000ms timer expires -> hits unmount timer cleanup (line 129)
      updateMode = 'ok';
      findByTestId(dMount.tree, 'gateway-manage-del-addr-e1').props.onClick();
      await flushMicrotasks();
      dMount.rerender();
      t.mock.timers.tick(5100);
      dMount.rerender();
      assert.equal(findByTestId(dMount.tree, 'gateway-manage-undo-banner'), null);
      findByTestId(dMount.tree, 'gateway-manage-del-addr-e2').props.onClick();
      await flushMicrotasks();
      dMount.rerender();
    } finally {
      dMount.unmount();
    }
  } finally {
    t.mock.timers.reset();
  }
});

/* ============================================================================
 * 2. GatewaySettingsPanel: squircle, scroller, focusRequest, mobileShell, reauth/remove/toggle, legacy form
 * ============================================================================ */
test('GatewaySettingsPanel covers focusRequest, mobileShell nestedNav, reauth/remove fallbacks, toggle guards, devices & legacy draft', async (t) => {
  setLocale('zh-CN');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  try {
  const navCalls = [];
  let scroller = { scrollTop: 120 };
  const driver = createReactHookDriver({ closest: () => scroller });

  let draftState = { url: undefined, username: '', password: '', profileName: 'default' };
  const toggleDef = createDeferred();
  const reauthDef = createDeferred();
  const removeDef = createDeferred();
  let reauthMode = 'fail';
  let useReauthFn = true;
  let removeFail = true;
  let addGwMode = 'none';
  let revokeInDevice = false;

  let snap = makeSnapshot({
    gateways: [
      { id: 'gw_ts', name: 'Tailscale GW', url: 'http://100.64.0.1:9119', username: 'u', enabled: true, routeKind: 'tailscale', status: 'connected', activeRouteKind: 'tailscale', latencyMs: 12 },
      { id: 'gw_pub', name: 'Public GW', url: 'https://gw.pub', username: 'u', enabled: false, routeKind: 'public', status: 'auth_error' },
      { id: 'relay_r1', name: 'Cloud R1', url: '', username: '', enabled: true, routeKind: 'relay', status: 'offline' },
    ],
    relayAccount: {
      status: 'signed_in',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      email: 'a@b.com',
      instances: [],
      devices: [{ deviceId: 'd1', label: 'Laptop', lastSeenMs: Date.now() }],
      busy: false,
    },
  });
  let focusReq = { gatewayId: 'missing_id', anchorId: 'gateway-url', seq: 1 };

  const getActions = () =>
    makeActions({
      onReauthGateway: useReauthFn
        ? async () => (reauthMode === 'pending' ? reauthDef.promise : reauthMode === 'throw' ? (() => { throw 'reauth str'; })() : { ok: false })
        : undefined,
      onUpdateGateway: async () => (reauthMode === 'fail' ? { ok: false } : { ok: true }),
      onConnectGatewayInstance: async () => {},
      onRemoveGateway: async () => (removeFail === 'pending' ? removeDef.promise : removeFail ? { ok: false } : { ok: true }),
      onRelayUnbindInstance: async () => (removeFail === 'pending' ? removeDef.promise : removeFail ? { ok: false } : { ok: true }),
      onToggleGatewayEnabled: async () => toggleDef.promise,
      onAddGateway: addGwMode === 'none' ? undefined : async () => ({ ok: addGwMode === 'ok' }),
      onRelayRevokeDevice: revokeInDevice ? async () => ({ ok: true }) : undefined,
      onRelayRequestOtp: async () => ({ ok: true, expiresInSec: 60 }),
    });

  const mounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: snap,
      actions: getActions(),
      gateway: {
        draft: draftState,
        onDraftChange: (next) => { draftState = next; },
        testedDraft: null,
        onTested: () => {},
      },
      mobileShell: {
        onNestedNavChange: (nav) => navCalls.push(nav),
      },
      focusRequest: focusReq,
    }),
  );

  try {
    // focusRequest seq=1 opened manage subpage for fallback unifiedGateways[0] (line 270) & reset scroller.scrollTop (line 243)
    assert.equal(scroller.scrollTop, 0);
    assert.ok(findByTestId(mounted.tree, 'gateway-manage-subpage-gw_ts'));

    findByTestId(mounted.tree, 'gateway-open-addresses').props.onClick();
    mounted.rerender();
    // Open add-address full-screen subpage inside manage -> triggers subModalBack in mobileShell, then close it via nav onBack
    navCalls.at(-1).rightAction.props.onClick();
    mounted.rerender();
    assert.ok(navCalls.some((n) => n && typeof n.onBack === 'function'));
    navCalls[navCalls.length - 1].onBack();
    mounted.rerender();

    // focusRequest seq=2 -> cloud-account resets subpage to null
    focusReq = { anchorId: 'cloud-account', seq: 2 };
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-manage-subpage-gw_ts'), null);

    // focusRequest seq=3 -> gateway-password opens reauth dialog
    focusReq = { gatewayId: 'gw_pub', anchorId: 'gateway-password', seq: 3 };
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'gateway-reauth-dialog'));

    // Reauth: fail (line 378), busy guard (line 370), throw non-Error (line 398), fallback onUpdateGateway fail & ok (line 382)
    const reauthForm = () => findByTestId(mounted.tree, 'gateway-reauth-form-gw_pub');
    await reauthForm().props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    reauthMode = 'pending';
    const pReauth = reauthForm().props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    await reauthForm().props.onSubmit({ preventDefault: () => {} }); // line 370 busy guard
    reauthDef.resolve({ ok: false });
    await pReauth;
    mounted.rerender();
    reauthMode = 'throw';
    await reauthForm().props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();

    useReauthFn = false;
    reauthMode = 'fail';
    mounted.rerender();
    await reauthForm().props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    reauthMode = 'ok';
    await reauthForm().props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-reauth-dialog'), null);

    // Toggle switch busy guard (line 438)
    const switchEvent = { isPropagationStopped: () => false, stopPropagation: () => {} };
    findByTestId(mounted.tree, 'gateway-enable-switch-gw_ts').props.onClick(switchEvent);
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-enable-switch-gw_ts').props.onClick(switchEvent);
    toggleDef.resolve({ ok: true });
    await flushMicrotasks();
    mounted.rerender();

    // Subpages: add-direct (missing onAddGateway -> line 516, then ok), add-relay (line 325), devices (line 327, 528)
    findByTestId(mounted.tree, 'gateway-add-btn').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-choice-local-btn').props.onClick();
    mounted.rerender();
    // Submit add-direct when onAddGateway is undefined (line 516)
    findByTestId(mounted.tree, 'gateway-form-url').props.onChange({ target: { value: 'http://127.0.0.1:9119' } });
    mounted.rerender();
    findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    mounted.rerender();
    addGwMode = 'ok';
    mounted.rerender();
    findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    mounted.rerender();

    // Open add-relay subpage (line 325) then back
    findByTestId(mounted.tree, 'gateway-add-btn').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-choice-relay-btn').props.onClick();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'gateway-relay-subpage'));
    navCalls[navCalls.length - 1].onBack();
    mounted.rerender();

    assert.ok(findByTestId(mounted.tree, 'gateway-add-choice-page'));
    navCalls.at(-1).onBack();
    mounted.rerender();
    // Open devices subpage (lines 327, 528) & test onRevokeDevice when onRelayRevokeDevice undefined vs defined
    findByTestId(mounted.tree, 'gateway-open-devices-btn').props.onClick();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'gateway-devices-subpage'));
    findByTestId(mounted.tree, 'cloud-revoke-device-d1').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'cloud-revoke-confirm-d1').props.onClick();
    await flushMicrotasks();
    mounted.rerender();
    revokeInDevice = true;
    mounted.rerender();
    findByTestId(mounted.tree, 'cloud-revoke-confirm-d1').props.onClick();
    await flushMicrotasks();
    mounted.rerender();

    // Back via mobileShell nav
    navCalls[navCalls.length - 1].onBack();
    mounted.rerender();

    // Open manage for relay_r1 -> open remove confirm -> fail (line 424), busy guard (line 405), succeed (closes manage subpage line 428)
    findByTestId(mounted.tree, 'gateway-manage-btn-relay_r1').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-manage-remove-btn').props.onClick();
    mounted.rerender();
    await findByTestId(mounted.tree, 'gateway-remove-confirm-btn').props.onClick();
    mounted.rerender();
    removeFail = 'pending';
    const pRem = findByTestId(mounted.tree, 'gateway-remove-confirm-btn').props.onClick();
    mounted.rerender();
    await findByTestId(mounted.tree, 'gateway-remove-confirm-btn').props.onClick(); // line 405 guard
    removeDef.resolve({ ok: true });
    await pRem;
    mounted.rerender();
    assert.equal(findByTestId(mounted.tree, 'gateway-remove-dialog'), null);

    // Open cloud-auth subpage and advance to OTP verify step -> triggers otpStepBack in mobileShell (line 311)
    snap = { ...snap, relayAccount: { status: 'signed_out', controlPlaneUrl: 'https://cp', instances: [], busy: false } };
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-cloud-login-btn').props.onClick();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'gateway-cloud-auth-subpage'));
    findByTestId(mounted.tree, 'onboard-cloud-email-input').props.onChange({ target: { value: 'otp@test.com' } });
    mounted.rerender();
    await findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'onboard-cloud-otp-verify'));
    // Legacy draft & connecting/connected badges (lines 574-576, 603-605, 954)
    const legacyTestMount = driver.mount(() =>
      React.createElement(GatewaySettingsPanel, {
        snapshot: makeSnapshot({
          gateways: [],
          gateway: { url: 'http://gw.ok:9119', username: '', hasStoredPassword: false, profileName: 'default', status: 'connecting', latencyMs: 15, test: { ok: false, message: '' } },
        }),
        actions: makeActions(),
        gateway: {
          draft: { url: 'http://gw.ok:9119', username: '', password: '', profileName: 'default' },
          onDraftChange: () => {},
          testedDraft: { url: 'http://gw.ok:9119', username: '', password: '', profileName: 'default' },
          onTested: () => {},
        },
      }),
    );
    legacyTestMount.unmount();
  } finally {
    mounted.unmount();
  }

  // Legacy draft.url with wss:// conversion (line 869) & non-stale test result (line 574) + connected latency badge (line 603)
  let legacyDraft = { url: 'wss://gw.legacy:9119', username: '', password: '', profileName: '' };
  const legDriver = createReactHookDriver();
  const legMount = legDriver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        gateways: [],
        gateway: { url: 'wss://gw.legacy:9119', username: '', hasStoredPassword: true, profileName: '', status: 'connected', latencyMs: 5, test: { ok: true, message: '' } },
      }),
      actions: makeActions(),
      gateway: {
        draft: legacyDraft,
        onDraftChange: (n) => { legacyDraft = n; },
        testedDraft: legacyDraft,
        onTested: () => {},
      },
    }),
  );
  try {
    findByTestId(legMount.tree, 'gateway-convert-ws-btn').props.onClick();
    assert.equal(legacyDraft.url, 'https://gw.legacy:9119');
  } finally {
    legMount.unmount();
  }
  } finally {
    t.mock.timers.reset();
  }
});

/* ============================================================================
 * 3. GatewayDevicesSubpage & GatewayDirectSubpage remaining branches
 * ============================================================================ */
test('GatewayDevicesSubpage covers undefined devices, busy/refreshing guards, revoke error & Dialog onOpenChange', async (t) => {
  setLocale('zh-CN');
  t.mock.timers.enable({ apis: ['Date'] });
  try {
    const now = 1_760_000_000_000;
    t.mock.timers.setTime(now);

    // Undefined devices (line 61) + hideBackHeader without onRefreshDevices
    const emptyDriver = createReactHookDriver();
    const emptyMount = emptyDriver.mount(() =>
      React.createElement(GatewayDevicesSubpage, {
        relayAccount: { status: 'signed_in', controlPlaneUrl: 'https://cp', instances: [], busy: false },
        hideBackHeader: true,
        onBack: () => {},
        onRevokeDevice: async () => ({ ok: true }),
      }),
    );
    assert.ok(findByTestId(emptyMount.tree, 'gateway-devices-subpage'));
    emptyMount.unmount();

    const refreshDef = createDeferred();
    const revokeDef = createDeferred();
    let revokeMode = 'fail-empty';
    const driver = createReactHookDriver();
    const mounted = driver.mount(() =>
      React.createElement(GatewayDevicesSubpage, {
        relayAccount: {
          status: 'signed_in',
          controlPlaneUrl: 'https://cp',
          deviceId: 'd_cur',
          instances: [],
          devices: [
            { deviceId: 'd_cur', label: 'iPhone 16', lastSeenMs: now - 10_000 },
            { deviceId: 'd_hrs', label: '', lastSeenMs: now - 5 * 3600_000 },
            { deviceId: 'd_days', label: 'Linux', lastSeenMs: now - 5 * 86400_000 },
            { deviceId: 'd_2', label: 'Workstation', lastSeenMs: now - 1800_000 },
            { deviceId: 'd_3', label: 'Old Box', lastSeenMs: now - 40 * 86400_000, revokedAtMs: now - 1000 },
          ],
          busy: false,
        },
        hideBackHeader: true,
        mobileSheet: true,
        onBack: () => {},
        onRefreshDevices: async () => refreshDef.promise,
        onRevokeDevice: async () => {
          if (revokeMode === 'pending') return revokeDef.promise;
          return { ok: false };
        },
      }),
    );
    try {
      // Refresh busy guard (line 82)
      findByTestId(mounted.tree, 'cloud-devices-refresh-btn').props.onClick();
      mounted.rerender();
      findByTestId(mounted.tree, 'cloud-devices-refresh-btn').props.onClick();
      refreshDef.resolve();
      await flushMicrotasks();
      mounted.rerender();

      // Expand revoked devices
      findByTestId(mounted.tree, 'cloud-devices-revoked-toggle').props.onClick();
      mounted.rerender();

      // Open revoke dialog for current device (line 131), fail without message (line 74), close via Dialog onOpenChange (line 247)
      findByTestId(mounted.tree, 'cloud-revoke-device-d_cur').props.onClick();
      mounted.rerender();
      assert.ok(findByTestId(mounted.tree, 'gateway-revoke-device-dialog'));
      findByTestId(mounted.tree, 'cloud-revoke-confirm-d_cur').props.onClick();
      await flushMicrotasks();
      mounted.rerender();

      // Busy guard on revoke (line 66) & Dialog onOpenChange while busy (line 247)
      revokeMode = 'pending';
      findByTestId(mounted.tree, 'cloud-revoke-confirm-d_cur').props.onClick();
      mounted.rerender();
      findByTestId(mounted.tree, 'cloud-revoke-confirm-d_cur').props.onClick();
      const onOpenChange = mounted.getOpenChanges().at(-1);
      assert.ok(onOpenChange);
      onOpenChange(false); // blocked while busy
      revokeDef.resolve({ ok: false });
      await flushMicrotasks();
      mounted.rerender();
      mounted.getOpenChanges().at(-1)(true);
      // Click cancel button inside Dialog (line 282)
      const cancelBtn = findAll(findByTestId(mounted.tree, 'gateway-revoke-device-dialog'), (n) => n.type === 'button' && !n.props?.['data-testid'])[0];
      cancelBtn.props.onClick();
      mounted.rerender();
      assert.equal(findByTestId(mounted.tree, 'gateway-revoke-device-dialog'), null);
    } finally {
      mounted.unmount();
    }
  } finally {
    t.mock.timers.reset();
  }
});

test('GatewayDirectSubpage covers test validation/busy guards, cleartext/ws conversion, error/catch & submit saving guard', async () => {
  setLocale('zh-CN');
  const testDef = createDeferred();
  const submitDef = createDeferred();
  let testBehavior = 'pending';
  let submitBehavior = 'pending';
  const driver = createReactHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewayDirectSubpage, {
      hideBackHeader: false,
      onBack: () => {},
      onTestConnection: async () => {
        if (testBehavior === 'throw') throw new Error('net err');
        if (testBehavior === 'fail-auth') return { ok: false, authError: true };
        if (testBehavior === 'ok-msg') return { ok: true, message: 'Reachable' };
        return testDef.promise;
      },
      onSubmit: async () => {
        if (submitBehavior === 'fail') return { ok: false };
        if (submitBehavior === 'throw') throw new Error('save err');
        return submitDef.promise;
      },
    }),
  );
  try {
    // handleTest with empty URL & invalid scheme -> buildDraftPayload error (lines 82, 116)
    findByTestId(mounted.tree, 'gateway-direct-test-btn').props.onClick();
    mounted.rerender();
    assert.ok(findByTestId(mounted.tree, 'gateway-direct-error'));
    findByTestId(mounted.tree, 'gateway-form-url').props.onChange({ target: { value: 'ftp://bad' } });
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-direct-test-btn').props.onClick();
    mounted.rerender();

    // Public cleartext http + label + wss conversion + password eye toggle (lines 87, 92, 256, 353, 395)
    findAll(mounted.tree, (n) => n.props?.['data-segmented-value'] === 'public')[0].props.onClick();
    findByTestId(mounted.tree, 'gateway-form-url').props.onChange({ target: { value: 'http://8.8.8.8:9119' } });
    const epLabel = findAll(findByTestId(mounted.tree, 'gateway-direct-endpoint-row-0'), (n) => n.type === 'input' && !n.props?.['data-testid'])[0];
    epLabel.props.onChange({ target: { value: 'Main Pub' } });
    findByTestId(mounted.tree, 'gateway-form-password').props.onChange({ target: { value: 'pw' } });
    const directEye = findAll(mounted.tree, (n) => n.type === 'button' && n.props?.className === 'hf-onboard-pass-eye')[0];
    directEye.props.onClick();
    mounted.rerender();

    // Test throwing & auth failure & net failure without message & ok without latency (lines 131, 134, 142, 145)
    testBehavior = 'throw';
    findByTestId(mounted.tree, 'gateway-direct-test-btn').props.onClick();
    await flushMicrotasks();
    mounted.rerender();
    testBehavior = 'fail-auth';
    findByTestId(mounted.tree, 'gateway-direct-test-btn').props.onClick();
    await flushMicrotasks();
    mounted.rerender();
    testBehavior = 'fail-net';
    findByTestId(mounted.tree, 'gateway-direct-test-btn').props.onClick();
    await flushMicrotasks();
    mounted.rerender();
    testBehavior = 'ok-msg';
    findByTestId(mounted.tree, 'gateway-direct-test-btn').props.onClick();
    await flushMicrotasks();
    mounted.rerender();

    // Enter wss:// URL, click test -> busy guard on second click (line 113)
    findByTestId(mounted.tree, 'gateway-form-url').props.onChange({ target: { value: 'wss://127.0.0.1:9119' } });
    mounted.rerender();
    testBehavior = 'pending';
    findByTestId(mounted.tree, 'gateway-direct-test-btn').props.onClick();
    mounted.rerender();
    findByTestId(mounted.tree, 'gateway-direct-test-btn').props.onClick();
    testDef.resolve({ ok: true, latency: 12 });
    await flushMicrotasks();
    mounted.rerender();

    // Submit fail -> throw -> offline save -> saving guard (lines 107, 157, 173)
    submitBehavior = 'fail';
    findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    mounted.rerender();
    submitBehavior = 'throw';
    findByTestId(mounted.tree, 'gateway-form-save-offline').props.onClick();
    await flushMicrotasks();
    mounted.rerender();
    submitBehavior = 'pending';
    findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    mounted.rerender();
    findForm(mounted.tree).props.onSubmit({ preventDefault: () => {} });
    submitDef.resolve({ ok: true });
    await flushMicrotasks();
  } finally {
    mounted.unmount();
  }
});

test('Plugin update hook branches: copyCmdTimer cleanup on unmount, GatewaySettingsPanel focusRequest, and SettingsModal pendingGatewayFocus sync', async () => {
  const { SettingsModal } = await import('../dist/components-react/settings/SettingsModal.js');
  setLocale('zh-CN');

  // 1. GatewayManageSubpage copyCmdTimerRef unmount cleanup (line 149-151)
  const driver = createReactHookDriver();
  const subMounted = driver.mount(() =>
    React.createElement(GatewayManageSubpage, {
      gateway: {
        id: 'gw-copy',
        name: 'Copy GW',
        url: 'http://127.0.0.1:9119',
        username: '',
        enabled: true,
        status: 'connected',
        pluginUpdate: {
          gatewayId: 'gw-copy',
          installed: true,
          checkedAtMs: 1,
          phase: 'manual_required',
          currentVersion: '0.1.8',
          currentSha: null,
          latestVersion: '0.1.10',
          latestSha: null,
          updateTarget: '0.1.10',
          updateAvailable: true,
          autoUpdateSupported: false,
          provenanceClass: 'manual',
          manualCommand: 'hermes plugins install https://github.com/heyhongbro/hermes-flux-relay-plugin --force',
        },
      },
      cloudSignedIn: false,
      canRemove: false,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: {
        onClose: () => {},
        onSelectSection: () => {},
        onThemeChange: () => {},
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: () => {},
        onConversationWidthChange: () => {},
        onCopy: async () => true,
      },
    }),
  );
  const copyBtn = findByTestId(subMounted.tree, 'gateway-plugin-copy-cmd-btn');
  assert.ok(copyBtn);
  copyBtn.props.onClick();
  await flushMicrotasks();
  subMounted.rerender();
  subMounted.unmount();

  // 2. GatewaySettingsPanel focusRequest anchorId='gateway-plugin-update' with installed fallback & updateAvailable match (lines 270-272, 277)
  let focusReq = { anchorId: 'gateway-plugin-update', seq: 10 };
  const panelDriver = createReactHookDriver();
  let gateways = [
    {
      id: 'gw-installed-only',
      name: 'Installed Only',
      url: 'http://127.0.0.1:9119',
      username: '',
      enabled: true,
      status: 'connected',
      pluginUpdate: {
        gatewayId: 'gw-installed-only',
        installed: true,
        checkedAtMs: 1,
        phase: 'up_to_date',
        currentVersion: '0.1.10',
        currentSha: null,
        latestVersion: '0.1.10',
        latestSha: null,
        updateTarget: null,
        updateAvailable: false,
        autoUpdateSupported: true,
        provenanceClass: 'catalog',
        manualCommand: null,
      },
    },
  ];
  const baseSnapshot = {
    isOpen: true,
    section: 'gateway',
    gateways,
    selectedGatewayId: 'gw-installed-only',
    theme: 'aura-dark',
    locale: 'zh',
    fontPrefs: { uiFont: 'system', codeFont: 'mono', textSize: 'default' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'wide',
    profiles: { status: 'idle' },
    mcp: { status: 'idle' },
    skills: { status: 'idle' },
    bots: [],
    botManagement: {
      status: 'idle',
      roster: [],
      activeBotId: '',
      availableModels: [],
      isBusy: false,
      wizard: { open: false, draft: { mode: 'blank', name: '', displayName: '', description: '', model: '', provider: '', cloneFrom: '', cloneChannels: true, mirrorCredentials: true }, busy: false },
      exitPrompt: null,
    },
    scopedProfile: 'default',
    providerViews: { status: 'idle' },
    providerFailures: [],
    subscriptionCatalog: { status: 'idle' },
    customEndpoints: { status: 'idle' },
    endpointProfiles: {},
    endpointFailures: [],
    providerAdminBusy: false,
    gateway: { url: 'http://127.0.0.1:9119', username: '', hasStoredPassword: false, profileName: 'default', status: 'connected', latencyMs: 5 },
    platform: 'linux',
    busy: false,
    presenceLayout: 'stage',
    pendingGatewayFocus: focusReq,
  };
  const modalDriver = createReactHookDriver();
  const modalMounted = modalDriver.mount(() =>
    React.createElement(SettingsModal, {
      snapshot: { ...baseSnapshot, pendingGatewayFocus: focusReq },
      actions: {
        onClose: () => {},
        onSelectSection: () => {},
        onThemeChange: () => {},
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: () => {},
        onConversationWidthChange: () => {},
      },
    }),
  );
  try {
    assert.ok(findByTestId(modalMounted.tree, 'gateway-manage-subpage-gw-installed-only'));
    focusReq = { anchorId: 'gateway-plugin-update', seq: 11 };
    modalMounted.rerender();
    assert.ok(findByTestId(modalMounted.tree, 'gateway-manage-subpage-gw-installed-only'));
  } finally {
    modalMounted.unmount();
  }

  // Also test GatewaySettingsPanel directly with updateAvailable priority over installed-only
  const panelMounted = panelDriver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: {
        ...baseSnapshot,
        gateways: [
          ...gateways,
          {
            ...gateways[0],
            id: 'gw-has-update',
            name: 'Has Update',
            pluginUpdate: { ...gateways[0].pluginUpdate, gatewayId: 'gw-has-update', phase: 'available', updateAvailable: true },
          },
        ],
      },
      actions: {
        onClose: () => {},
        onSelectSection: () => {},
        onThemeChange: () => {},
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: () => {},
        onConversationWidthChange: () => {},
      },
      gateway: { draft: { url: 'http://127.0.0.1:9119', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      focusRequest: { anchorId: 'gateway-plugin-update', seq: 99 },
    }),
  );
  try {
    assert.ok(findByTestId(panelMounted.tree, 'gateway-manage-subpage-gw-has-update'));
  } finally {
    panelMounted.unmount();
  }

  // 3. SettingsModal & MobileSettingsPage clear pending focus on section switch & close
  let modalOpen = true;
  let modalSection = 'gateway';
  const focusOnce = { gatewayId: 'gw-installed-only', anchorId: 'gateway-plugin-update', seq: 201 };
  const clearModalDriver = createReactHookDriver();
  const clearModalMounted = clearModalDriver.mount(() =>
    React.createElement(SettingsModal, {
      snapshot: { ...baseSnapshot, isOpen: modalOpen, section: modalSection, pendingGatewayFocus: focusOnce },
      actions: {
        onClose: () => {},
        onSelectSection: () => {},
        onThemeChange: () => {},
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: () => {},
        onConversationWidthChange: () => {},
      },
    }),
  );
  try {
    assert.ok(findByTestId(clearModalMounted.tree, 'gateway-manage-subpage-gw-installed-only'));
    modalSection = 'general';
    clearModalMounted.rerender();
    modalSection = 'gateway';
    clearModalMounted.rerender();
    assert.equal(findByTestId(clearModalMounted.tree, 'gateway-manage-subpage-gw-installed-only'), null);

    // Trigger via close too
    modalOpen = false;
    clearModalMounted.rerender();
    modalOpen = true;
    clearModalMounted.rerender();
    assert.equal(findByTestId(clearModalMounted.tree, 'gateway-manage-subpage-gw-installed-only'), null);
  } finally {
    clearModalMounted.unmount();
  }

  const { MobileSettingsPage } = await import('../dist/components-react/mobile/MobileSettingsPage.js');
  let mobSubpage = 'gateway';
  const mobDriver = createReactHookDriver();
  const mobMounted = mobDriver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      snapshot: { ...baseSnapshot, pendingGatewayFocus: focusOnce },
      settingsActions: {
        onClose: () => {},
        onSelectSection: () => {},
        onThemeChange: () => {},
        onLocaleChange: () => {},
        onFontPrefsChange: () => {},
        onActivityVariantChange: () => {},
        onConversationWidthChange: () => {},
      },
      subpage: mobSubpage,
      onSelectSubpage: () => {},
      onBack: () => {},
    }),
  );
  try {
    assert.ok(findByTestId(mobMounted.tree, 'gateway-manage-subpage-gw-installed-only'));
    mobSubpage = 'about';
    mobMounted.rerender();
    mobSubpage = 'gateway';
    mobMounted.rerender();
    assert.equal(findByTestId(mobMounted.tree, 'gateway-manage-subpage-gw-installed-only'), null);
  } finally {
    mobMounted.unmount();
  }
});

