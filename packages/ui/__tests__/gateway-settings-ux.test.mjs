/**
 * Apple-HIG Gateway Settings UX & Interaction Unit Tests
 * (packages/ui/__tests__/gateway-settings-ux.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale } from '../dist/i18n/index.js';
import { GatewaySettingsPanel } from '../dist/index.js';
import { GatewayManageSubpage } from '../dist/components-react/settings/GatewayManageSubpage.js';
import { GatewayDirectSubpage } from '../dist/components-react/settings/GatewayDirectSubpage.js';
import { GatewayDevicesSubpage } from '../dist/components-react/settings/GatewayDevicesSubpage.js';
import { GatewayCloudAccountCard } from '../dist/components-react/settings/GatewayCloudAccountCard.js';
import { CloudBindGatewaySection } from '../dist/components-react/settings/CloudBindGatewaySection.js';
import { OnboardingCloudAuthStep } from '../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js';
import {
  resolveGatewayRouteIconKind,
  resolveGatewayStatusVisual,
} from '../dist/components-react/settings/settingsModel.js';
import { Dialog, DialogContent, DialogTitle } from '../dist/components-react/primitives/Dialog.js';

function createHookDriver() {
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
    innerHTML: '',
    textContent: '',
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    contains: () => false,
    focus: noop,
    blur: noop,
    scrollIntoView: noop,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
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
    const head = fakeNode();
    const body = fakeNode();
    const doc = {
      nodeType: 9,
      activeElement: root,
      body,
      documentElement: root,
      head,
      addEventListener: noop,
      removeEventListener: noop,
      createElement: () => {
        const el = fakeNode();
        el.ownerDocument = doc;
        return el;
      },
      createTextNode: () => ({ nodeType: 3 }),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      contains: () => true,
    };
    root.ownerDocument = doc;
    head.ownerDocument = doc;
    body.ownerDocument = doc;
    globalThis.HTMLElement = FakeEl;
    globalThis.HTMLFormElement = FakeForm;
    globalThis.Element = FakeEl;
    globalThis.Node = FakeEl;
    globalThis.MutationObserver = FakeMutationObserver;
    const win = {
      document: doc,
      addEventListener: noop,
      removeEventListener: noop,
      getComputedStyle: () => ({}),
      ['set' + 'Timeout']: noop,
      clearTimeout: noop,
    };
    doc.defaultView = win;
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
      return {
        ...node,
        props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) },
      };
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
        return {
          ...node,
          props: { ...node.props, children: resolve(node.props?.children, `${key}.ctx`) },
        };
      } finally {
        ctx._currentValue = prevVal;
      }
    }

    const innerType =
      elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo')
        ? elType.type
        : elType;
    const compFn =
      innerType && typeof innerType === 'object' && innerType.$$typeof === Symbol.for('react.forward_ref')
        ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
        : typeof innerType === 'function'
          ? innerType
          : null;

    if (compFn) {
      const compName = innerType?.displayName || innerType?.name || 'Fn';
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}:${compName}` : `${key}:${compName}`;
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
        if (idx >= slot.effects.length) {
          slot.effects.push({ deps, cleanup: undefined, hasRun: false });
        }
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

      const dispatcher = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [
            slot.states[idx],
            (next) => {
              slot.states[idx] = typeof next === 'function' ? next(slot.states[idx]) : next;
            },
          ];
        },
        useReducer(reducer, initialArg, init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(init ? init(initialArg) : initialArg);
          return [
            slot.states[idx],
            (action) => {
              slot.states[idx] = reducer(slot.states[idx], action);
            },
          ];
        },
        useImperativeHandle(ref, create) {
          if (typeof ref === 'function') ref(create());
          else if (ref) ref.current = create();
        },
        useTransition() {
          return [false, (fn) => fn()];
        },
        useDeferredValue(val) {
          return val;
        },
        use(usable) {
          return usable?._currentValue;
        },
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo(factory, deps) {
          const idx = mIdx++;
          if (idx >= slot.memos.length) {
            slot.memos.push({ value: factory(), deps });
          } else {
            const prev = slot.memos[idx];
            const changed = !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
            if (changed) slot.memos[idx] = { value: factory(), deps };
          }
          return slot.memos[idx].value;
        },
        useCallback(cb) {
          return cb;
        },
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useInsertionEffect: scheduleEffect,
        useDebugValue() {},
        useId() {
          return `id-${scopedKey}`;
        },
        useContext(ctx) {
          return ctx?._currentValue;
        },
        useSyncExternalStore(_sub, getSnap) {
          return getSnap();
        },
      };

      internals.H = dispatcher;
      let rendered;
      try {
        rendered = compFn(node.props ?? {});
      } finally {
        internals.H = prevH;
      }
      return resolve(rendered, `${scopedKey}>${compFn.name || 'Fn'}`);
    }

    return {
      ...node,
      props: { ...node.props, children: resolve(node.props?.children, key) },
    };
  }

  return {
    mount(renderFn) {
      let tree = null;
      const flushEffects = () => {
        const list = pendingEffects.splice(0, pendingEffects.length);
        for (const fn of list) fn();
      };
      const rerender = () => {
        pendingEffects = [];
        withDomGlobals(() => {
          tree = resolve(renderFn(), 'root');
          flushEffects();
        });
        return tree;
      };
      rerender();
      return {
        get tree() {
          return tree;
        },
        rerender,
        unmount() {
          withDomGlobals(() => {
            for (const slot of slots.values()) {
              for (const ef of slot.effects) {
                if (typeof ef.cleanup === 'function') {
                  ef.cleanup();
                  ef.cleanup = undefined;
                }
              }
            }
          });
        },
      };
    },
  };
}

function findAll(node, pred, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const c of node) findAll(c, pred, acc);
    return acc;
  }
  if (pred(node)) acc.push(node);
  if (node.props?.children) findAll(node.props.children, pred, acc);
  return acc;
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function makeBaseActions(overrides = {}) {
  return {
    onClose: () => {},
    onSelectSection: () => {},
    onThemeChange: () => {},
    onLocaleChange: () => {},
    onFontPrefsChange: () => {},
    onActivityVariantChange: () => {},
    onConversationWidthChange: () => {},
    onSetAppLocale: () => {},
    onTestGateway: () => {},
    onConnectGateway: () => {},
    onDisconnectGateway: () => {},
    onScopeProfileChange: () => {},
    onReloadProviders: () => {},
    onProbeEndpoint: async () => ({ ok: true, models: [] }),
    onSaveEndpoint: async () => ({ ok: true }),
    onDeleteEndpoint: async () => ({ ok: true }),
    onSwitchDefaultAndDisableProvider: async () => ({ ok: true }),
    onInstallProviderCli: async () => ({ ok: true }),
    onStartOauth: async () => ({ ok: true }),
    onCheckOauth: async () => ({ ok: true, connected: false }),
    onLogoutOauth: async () => ({ ok: true }),
    onSaveBot: async () => ({ ok: true }),
    onDeleteBot: async () => ({ ok: true }),
    onSelectBotTab: () => {},
    onSelectBotItem: () => {},
    onUpdateBotDraft: () => {},
    onOpenBotWizard: () => {},
    onCloseBotWizard: () => {},
    onUpdateBotWizard: () => {},
    onSubmitBotWizard: async () => ({ ok: true }),
    onConfirmBotWithEmptyFields: async () => ({ ok: true }),
    onDismissBotConfirm: () => {},
    onConfirmBotExit: () => {},
    onCancelBotExit: () => {},
    onRegisterBotDirtyGuard: () => {},
    onRefreshExtensions: () => {},
    onReloadSkills: async () => ({ ok: true }),
    onUpdatePrivacy: async () => ({ ok: true }),
    onResetPrivacyId: async () => ({ ok: true }),
    onExportPrivacyBundle: async () => ({ ok: true }),
    onNotify: () => {},
    onCopy: async () => true,
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  return {
    isOpen: true,
    section: 'gateway',
    themeId: 'dark',
    locale: 'zh-CN',
    fonts: { uiFont: 'system', codeFont: 'system', sizeScale: 'medium' },
    activityVariant: 'pulse',
    conversationWidth: 'comfortable',
    profiles: { status: 'idle' },
    mcp: { status: 'idle' },
    skills: { status: 'idle' },
    bots: [],
    botManagement: { status: 'idle', roster: [], activeBotId: '', availableModels: [], isBusy: false, wizard: { open: false, draft: { name: '', id: '' }, busy: false }, exitPrompt: null },
    scopedProfile: 'default',
    providerViews: { status: 'idle' },
    providerFailures: [],
    subscriptionCatalog: { status: 'idle' },
    customEndpoints: { status: 'idle' },
    endpointProfiles: {},
    endpointFailures: [],
    providerAdminBusy: false,
    gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'disconnected', latencyMs: 0 },
    platform: 'windows',
    busy: false,
    presenceLayout: 'stage',
    ...overrides,
  };
}

test('resolveGatewayStatusVisual and resolveGatewayRouteIconKind map all canonical states and 4 icons', () => {
  assert.deepEqual(resolveGatewayStatusVisual('connected'), { dotClass: 'bg-success', labelKey: 'settings.gatewayConnected' });
  assert.deepEqual(resolveGatewayStatusVisual('connecting'), { dotClass: 'bg-warning', dotPulse: true, labelKey: 'settings.gatewayConnecting' });
  assert.deepEqual(resolveGatewayStatusVisual('auth_error'), { dotClass: 'bg-destructive', labelKey: 'settings.gatewayStatusAuthError' });
  assert.deepEqual(resolveGatewayStatusVisual('disabled'), { dotClass: 'hf-gw-status-dot--disabled', labelKey: 'settings.gatewayStatusDisabled' });
  assert.deepEqual(resolveGatewayStatusVisual('offline'), { dotClass: 'hf-gw-status-dot--offline', labelKey: 'settings.gatewayDisconnected' });

  assert.equal(resolveGatewayRouteIconKind({ id: '1', name: 'A', url: 'https://x.relay', enabled: true, status: 'connected', activeRouteKind: 'relay' }), 'relay');
  assert.equal(resolveGatewayRouteIconKind({ id: '2', name: 'B', url: 'http://192.168.1.2:9119', enabled: true, status: 'connected', routeKind: 'lan' }), 'lan');
  assert.equal(resolveGatewayRouteIconKind({ id: '2b', name: 'B2', url: 'http://192.168.1.3:9119', enabled: true, status: 'connected', endpoints: [{ id: 'l', kind: 'lan', url: 'http://192.168.1.3:9119', enabled: true }] }), 'lan');
  assert.equal(resolveGatewayRouteIconKind({ id: '3', name: 'C', url: 'http://100.64.0.2:9119', enabled: true, status: 'connected', endpoints: [{ id: 't', kind: 'tailscale', url: 'http://100.64.0.2:9119', enabled: true }] }), 'tailscale');
  assert.equal(resolveGatewayRouteIconKind({ id: '4', name: 'D', url: 'https://gw.example.com', enabled: true, status: 'connected' }), 'public');
  assert.equal(
    resolveGatewayRouteIconKind({
      id: '5',
      name: 'E',
      url: '',
      enabled: true,
      status: 'connected',
      endpoints: [
        { id: 'e1', kind: 'lan', url: 'http://10.0.0.1:9119', enabled: true },
        { id: 'e2', kind: 'public', url: 'https://e.example.com', enabled: true },
      ],
    }),
    'public',
  );
});

test('Dialog mobileSheet renders bottom-sheet data attribute and grab handle pill', () => {
  const sheetHtml = renderToStaticMarkup(
    React.createElement(
      Dialog,
      { open: true },
      React.createElement(
        DialogContent,
        { portal: false, mobileSheet: true },
        React.createElement(DialogTitle, null, 'Sheet'),
      ),
    ),
  );
  assert.match(sheetHtml, /data-mobile-sheet="true"/);
  assert.match(sheetHtml, /hf-dialog-sheet-handle/);

  const centeredHtml = renderToStaticMarkup(
    React.createElement(
      Dialog,
      { open: true },
      React.createElement(
        DialogContent,
        { portal: false },
        React.createElement(DialogTitle, null, 'Centered'),
      ),
    ),
  );
  assert.match(centeredHtml, /\binset-0\b/);
  assert.match(centeredHtml, /\bm-auto\b/);
  assert.match(centeredHtml, /\bh-fit\b/);
  assert.equal(centeredHtml.includes('-translate-x-1/2'), false);
  assert.equal(centeredHtml.includes('-translate-y-1/2'), false);
});

test('GatewayCloudAccountCard renders logout impact breakdown', () => {
  setLocale('zh-CN');
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewayCloudAccountCard, {
      relayAccount: { status: 'signed_in', controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'u@example.com', instances: [], busy: false, devices: [] },
      syncedGatewayCount: 2,
      onlineRelayCount: 1,
      mobileSheet: true,
      onOpenCloudLogin: () => {},
      onRefresh: async () => {},
      onOpenDevices: () => {},
      onLogout: async () => {},
    }),
  );
  findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-logout-btn')[0].props.onClick();
  mounted.rerender();
  const dlg = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-logout-confirm-dialog')[0];
  assert.ok(dlg);
  assert.match(renderToStaticMarkup(dlg), /退出后影响范围/);
  mounted.unmount();
});

test('GatewayDirectSubpage supports scheme quick-fix, test connection feedback, and offline save bypass', async () => {
  setLocale('zh-CN');
  const submitted = [];
  let probeRes = { ok: true, latency: 14 };
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewayDirectSubpage, {
      hideBackHeader: true,
      onBack: () => {},
      onTestConnection: async () => probeRes,
      onSubmit: async (d) => {
        submitted.push(d);
        return { ok: true };
      },
    }),
  );

  findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-form-url')[0].props.onChange({ target: { value: 'node.lan:9119' } });
  mounted.rerender();
  const httpsBtn = findAll(mounted.tree, (n) => n.type === 'button' && String(n.props?.children) === 'https://')[0];
  assert.ok(httpsBtn);
  httpsBtn.props.onClick();
  mounted.rerender();
  assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-form-url')[0].props.value, 'https://node.lan:9119');

  await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-btn')[0].props.onClick();
  mounted.rerender();
  const passBox = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-result')[0];
  assert.match(renderToStaticMarkup(passBox), /14 ms/);

  probeRes = { ok: false, message: 'Timeout' };
  await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-btn')[0].props.onClick();
  mounted.rerender();
  await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-form-save-offline')[0].props.onClick();
  mounted.rerender();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].allowOffline, true);
  mounted.unmount();
});

test('GatewayManageSubpage covers telemetry actions, reprobe, pin/edit/duplicate/delete+undo address flow', async (t) => {
  setLocale('zh-CN');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const calls = [];
    let gw = {
      id: 'gw_m',
      name: 'Studio',
      url: 'http://192.168.1.10:9119',
      username: 'admin',
      hasStoredPassword: true,
      enabled: true,
      status: 'connected',
      version: '2026.5.1',
      protocolMode: 'canonical',
      latencyMs: 22,
      hasRelay: true,
      routeKind: 'lan',
      activeRouteKind: 'lan',
      activeEndpointUrl: 'http://192.168.1.10:9119',
      routePolicy: 'auto',
      endpoints: [
        { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.10:9119', enabled: true },
        { id: 'ep_pub', kind: 'public', url: 'https://gw.example.com', enabled: true },
      ],
    };

    const driver = createHookDriver();
    const mounted = driver.mount(() =>
      React.createElement(GatewayManageSubpage, {
        gateway: gw,
        cloudSignedIn: true,
        canRemove: true,
        mobileSheet: true,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: makeBaseActions({
          onReprobeGatewayRoutes: async (id) => calls.push(['reprobe', id]),
          onDisconnectGatewayInstance: (id) => calls.push(['disconnect', id]),
          onUpdateGateway: async (_id, draft) => {
            calls.push(['update', draft]);
            gw = { ...gw, endpoints: draft.endpoints, routePolicy: draft.routePolicy, name: draft.name };
            return { ok: true };
          },
          onTestGatewayInstance: async () => ({ ok: false, message: 'Offline' }),
        }),
      }),
    );

    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-mobile-service-row')[0].props.onClick();
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-reprobe-btn')[0].props.onClick();
    await flushMicrotasks();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-disconnect-btn')[0].props.onClick();
    assert.deepEqual(calls.slice(0, 2), [['reprobe', 'gw_m'], ['disconnect', 'gw_m']]);

    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-open-addresses')[0].props.onClick();
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-edit-addr-ep_pub')[0].props.onClick();
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-pin-addr-ep_pub')[0].props.onClick({
      isPropagationStopped: () => false,
      stopPropagation: () => {},
    });
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-del-addr-ep_pub')[0].props.onClick();
    await flushMicrotasks();
    mounted.rerender();
    assert.equal(gw.endpoints.length, 1);
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-undo-btn')[0].props.onClick();
    await flushMicrotasks();
    mounted.rerender();
    assert.equal(gw.endpoints.length, 2);

    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-edit-addr-ep_lan')[0].props.onClick();
    mounted.rerender();
    findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-url-input')[0].props.onChange({
      target: { value: 'https://gw.example.com/' },
    });
    mounted.rerender();
    findAll(mounted.tree, (n) => n.type === 'form' && typeof n.props?.onSubmit === 'function')[0].props.onSubmit({
      preventDefault: () => {},
    });
    await flushMicrotasks();
    mounted.rerender();
    assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-error').length, 1);
    mounted.unmount();
  } finally {
    t.mock.timers.reset();
  }
});

test('GatewayDevicesSubpage separates active and revoked devices with refresh and warning dialog', async () => {
  setLocale('zh-CN');
  let refreshed = 0;
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewayDevicesSubpage, {
      relayAccount: {
        status: 'signed_in',
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        deviceId: 'dev_cur',
        instances: [],
        busy: false,
        devices: [
          { deviceId: 'dev_cur', label: 'iPhone 16 Pro', lastSeenMs: Date.now() - 10_000, revokedAtMs: null },
          { deviceId: 'dev_old', label: 'Old Workstation', lastSeenMs: Date.now() - 3 * 86400_000, revokedAtMs: 1700000000000 },
        ],
      },
      mobileSheet: true,
      onBack: () => {},
      onRefreshDevices: async () => { refreshed += 1; },
      onRevokeDevice: async () => ({ ok: false, message: 'Forbidden' }),
    }),
  );

  findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-devices-refresh-btn')[0].props.onClick();
  await flushMicrotasks();
  assert.equal(refreshed, 1);

  findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-devices-revoked-toggle')[0].props.onClick();
  mounted.rerender();

  findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-revoke-device-dev_cur')[0].props.onClick();
  mounted.rerender();
  findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cloud-revoke-confirm-dev_cur')[0].props.onClick();
  await flushMicrotasks();
  mounted.rerender();
  const dialogHtml = renderToStaticMarkup(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-revoke-device-dialog')[0]);
  assert.match(dialogHtml, /立即失去 Cloud 中继访问权限/);
  assert.match(dialogHtml, /Forbidden/);
  mounted.unmount();
});

test('GatewaySettingsPanel renders empty-hero CTA, mobile recovery row, and focusRequest jump', () => {
  setLocale('zh-CN');
  const emptyHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({ gateways: [] }),
      actions: makeBaseActions(),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      mobileShell: { onNestedNavChange: () => {} },
    }),
  );
  assert.match(emptyHtml, /data-testid="gateway-empty-hero"/);
  assert.match(emptyHtml, /data-testid="gateway-empty-connect-cloud-btn"/);

  const navStack = [];
  const driver = createHookDriver();
  const mounted = driver.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        gateways: [{ id: 'gw1', name: 'Office', url: 'https://o.example.com', enabled: true, status: 'auth_error', error: '401 invalid' }],
      }),
      actions: makeBaseActions(),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      mobileShell: { onNestedNavChange: (nav) => navStack.push(nav) },
      focusRequest: { gatewayId: 'gw1', anchorId: 'gateway-password', seq: 1 },
    }),
  );
  mounted.rerender();
  assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-reauth-dialog').length, 1);
  assert.ok(navStack.at(-1)?.title);
  navStack.at(-1).onBack();
  mounted.rerender();
  assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'gateway-reauth-dialog').length, 0);
  mounted.unmount();
});

test('Branch coverage: DirectSubpage validation/authError/ws-convert, ManageSubpage policies/edit/auth/save-name, Devices buckets, and Panel navigation', async () => {
  setLocale('zh-CN');
  const d = createHookDriver();

  // DirectSubpage: invalid scheme, authError, throw fallback, cleartext warning, ws:// convert, password eye, desktop cancel
  let directTestMode = 'auth';
  const dm = d.mount(() =>
    React.createElement(GatewayDirectSubpage, {
      hideBackHeader: false,
      onBack: () => {},
      onTestConnection: async () => {
        if (directTestMode === 'throw') throw new Error('Network down');
        return { ok: false, authError: true };
      },
      onSubmit: async () => {
        throw new Error('Save failed');
      },
    }),
  );
  // Desktop header & cancel visible
  assert.equal(findAll(dm.tree, (n) => n.props?.['data-testid'] === 'gateway-form-cancel').length, 1);
  // Invalid scheme error
  findAll(dm.tree, (n) => n.props?.['data-testid'] === 'gateway-form-url')[0].props.onChange({ target: { value: 'ftp://bad' } });
  dm.rerender();
  findAll(dm.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-btn')[0].props.onClick();
  await flushMicrotasks();
  dm.rerender();
  assert.equal(findAll(dm.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-error').length, 1);
  // ws:// convert & cleartext warning on public http://
  findAll(dm.tree, (n) => n.props?.['data-testid'] === 'gateway-form-url')[0].props.onChange({ target: { value: 'ws://192.168.1.5:9119' } });
  dm.rerender();
  findAll(dm.tree, (n) => n.type === 'button' && String(n.props?.children).includes('http://'))[0].props.onClick();
  dm.rerender();
  // Test authError & throw
  findAll(dm.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-btn')[0].props.onClick();
  await flushMicrotasks();
  dm.rerender();
  directTestMode = 'throw';
  findAll(dm.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-btn')[0].props.onClick();
  await flushMicrotasks();
  dm.rerender();
  // Password eye toggle + submit rejection
  findAll(dm.tree, (n) => n.props?.className === 'hf-onboard-pass-eye')[0].props.onClick();
  dm.rerender();
  findAll(dm.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  await flushMicrotasks();
  dm.rerender();
  assert.equal(findAll(dm.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-error').length, 1);
  dm.unmount();

  // ManageSubpage: offline state reconnect, relay-only/direct-only policy, edit endpoint + allowOffline, desktop layout, cloud rename
  let renamedTo = '';
  const mm = d.mount(() =>
    React.createElement(GatewayManageSubpage, {
      gateway: {
        id: 'relay_1',
        name: 'Cloud Node',
        url: 'https://inst.relay.hermes.internal',
        username: '',
        enabled: true,
        status: 'offline',
        routeKind: 'relay',
        activeRouteKind: 'relay',
        activePopRegion: 'hkg',
        hasRelay: true,
        routePolicy: 'relay-only',
        endpoints: [{ id: 'ep_pub', kind: 'public', url: 'http://pub.example.com:9119', label: 'Public', enabled: true }],
      },
      cloudSignedIn: true,
      canRemove: true,
      showDefaultOption: true,
      hideBackHeader: false,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      onSubModalBackChange: () => {},
      actions: makeBaseActions({
        onConnectGatewayInstance: () => {},
        onSetDefaultGateway: async () => ({ ok: false, message: 'Set default err' }),
        onRelayRenameInstance: async (_id, name) => {
          renamedTo = name;
          return { ok: true };
        },
        onTestGatewayInstance: async () => ({ ok: false, authError: true, message: '401' }),
        onRelayUpdateInstanceRoutes: async () => ({ ok: true }),
      }),
    }),
  );
  findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-reconnect-btn')[0].props.onClick();
  findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-set-default-btn')[0].props.onClick();
  await flushMicrotasks();
  mm.rerender();
  findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-name-edit-btn')[0].props.onClick();
  mm.rerender();
  findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-name-input')[0].props.onChange({ target: { value: 'Cloud Renamed' } });
  mm.rerender();
  findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-name-input')[0].props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: false },
    preventDefault: () => {},
  });
  await flushMicrotasks();
  mm.rerender();
  assert.equal(renamedTo, 'Cloud Renamed');

  // Switch route policy to direct-only & edit address w/ invalid scheme -> auth error -> allowOffline save
  findAll(mm.tree, (n) => n.props?.['data-segmented-value'] === 'direct-only')[0].props.onClick();
  await flushMicrotasks();
  findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-edit-addr-ep_pub')[0].props.onClick();
  mm.rerender();
  findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-url-input')[0].props.onChange({ target: { value: 'bad-url' } });
  mm.rerender();
  findAll(mm.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  await flushMicrotasks();
  mm.rerender();
  assert.equal(findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-error').length, 1);
  findAll(mm.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-url-input')[0].props.onChange({ target: { value: 'http://pub2.example.com:9119' } });
  mm.rerender();
  findAll(mm.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
  await flushMicrotasks();
  mm.rerender();
  // Auth inputs revealed on authError -> toggle password eye + clear label
  findAll(mm.tree, (n) => n.props?.className === 'hf-onboard-pass-eye')[0].props.onClick();
  mm.unmount();

  // Devices empty + multi time buckets
  const now = Date.now();
  const emptyDevHtml = renderToStaticMarkup(
    React.createElement(GatewayDevicesSubpage, {
      relayAccount: { status: 'signed_in', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false, devices: [] },
      onBack: () => {},
      onRefreshDevices: async () => {},
      onRevokeDevice: async () => ({ ok: true }),
    }),
  );
  assert.match(emptyDevHtml, /暂无已授权设备/);
  const bucketDevHtml = renderToStaticMarkup(
    React.createElement(GatewayDevicesSubpage, {
      relayAccount: {
        status: 'signed_in',
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        instances: [],
        busy: false,
        devices: [
          { deviceId: 'd1', label: 'Min', lastSeenMs: now - 180_000, revokedAtMs: null },
          { deviceId: 'd2', label: 'Hr', lastSeenMs: now - 7200_000, revokedAtMs: null },
          { deviceId: 'd3', label: 'OldDate', lastSeenMs: now - 60 * 86400_000, revokedAtMs: null },
        ],
      },
      hideBackHeader: true,
      onBack: () => {},
      onRefreshDevices: async () => {},
      onRevokeDevice: async () => ({ ok: true }),
    }),
  );
  assert.match(bucketDevHtml, /3m/);
  assert.match(bucketDevHtml, /2h/);

  // GatewaySettingsPanel: mobile disabled/connecting/offline rows + focusRequest cloud-account & gateway-url + desktop reauth eye toggle
  const navEvents = [];
  const pm = d.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        relayAccount: { status: 'signed_in', email: 'u@example.com', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false },
        gateways: [
          { id: 'g1', name: 'One', url: 'https://1.example.com', enabled: true, status: 'connecting', routeKind: 'relay' },
          { id: 'g2', name: 'Two', url: 'https://2.example.com', enabled: true, status: 'offline', error: 'timeout', routeKind: 'direct' },
          { id: 'g3', name: 'Three', url: 'https://3.example.com', enabled: false, status: 'disabled', routeKind: 'lan' },
        ],
      }),
      actions: makeBaseActions({ onToggleGatewayEnabled: async () => {}, onConnectGatewayInstance: async () => {} }),
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      mobileShell: { onNestedNavChange: (n) => navEvents.push(n) },
      focusRequest: { gatewayId: 'g1', anchorId: 'gateway-url', seq: 2 },
    }),
  );
  pm.rerender();
  assert.equal(findAll(pm.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-subpage-g1').length, 1);
  navEvents.at(-1)?.onBack?.();
  pm.rerender();
  pm.unmount();
});

test('Step 1 branch closeout: Onboarding step back, CloudCard logout fail, Direct offline/cleartext/ws, Manage add-offline/timers, Devices revoke ok, Panel nav precedence', async (t) => {
  setLocale('zh-CN');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const d = createHookDriver();

    // 1. OnboardingCloudAuthStep: embeddedInSettings, invalid email blur hint, onStepBackChange -> onBack, verify fail clears digits
    const stepBacks = [];
    const ob = d.mount(() =>
      React.createElement(OnboardingCloudAuthStep, {
        snapshot: makeSnapshot({ relayAccount: { status: 'signed_out', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false } }),
        actions: makeBaseActions({
          onRelayRequestOtp: async () => ({ ok: true, expiresInSec: 45 }),
          onRelayVerifyOtp: async () => ({ ok: false, message: 'Bad code' }),
        }),
        isMobile: true,
        hideBackButton: true,
        embeddedInSettings: true,
        onStepBackChange: (sb) => stepBacks.push(sb),
        onBack: () => {},
        onAuthenticated: () => {},
      }),
    );
    const emailInp = findAll(ob.tree, (n) => n.props?.['data-testid'] === 'onboard-cloud-email-input')[0];
    emailInp.props.onChange({ target: { value: 'not-an-email' } });
    emailInp.props.onBlur();
    ob.rerender();
    assert.match(renderToStaticMarkup(ob.tree), /请输入有效的邮箱地址/);

    findAll(ob.tree, (n) => n.props?.['data-testid'] === 'onboard-cloud-email-input')[0].props.onChange({ target: { value: 'a@b.com' } });
    ob.rerender();
    findAll(ob.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    ob.rerender();
    assert.ok(stepBacks.at(-1)?.onBack);
    stepBacks.at(-1).onBack();
    ob.rerender();
    assert.equal(findAll(ob.tree, (n) => n.props?.['data-testid'] === 'onboard-cloud-otp-verify').length, 0);

    findAll(ob.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    ob.rerender();
    findAll(ob.tree, (n) => n.props?.['data-testid'] === 'onboard-otp-digit-0')[0].props.onChange({ target: { value: '123456' } });
    await flushMicrotasks();
    ob.rerender();
    ob.unmount();

    // 2. GatewayCloudAccountCard: confirm logout click & CloudBindGatewaySection preview toggle
    let loggedOut = 0;
    const cc = d.mount(() =>
      React.createElement(GatewayCloudAccountCard, {
        relayAccount: { status: 'signed_in', controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'u@example.com', instances: [], busy: false, devices: [] },
        syncedGatewayCount: 1,
        onlineRelayCount: 1,
        onOpenCloudLogin: () => {},
        onRefresh: async () => {},
        onOpenDevices: () => {},
        onLogout: async () => { loggedOut += 1; },
      }),
    );
    findAll(cc.tree, (n) => n.props?.['data-testid'] === 'cloud-logout-btn')[0].props.onClick();
    cc.rerender();
    findAll(cc.tree, (n) => n.props?.['data-testid'] === 'gateway-logout-confirm-btn')[0].props.onClick();
    await flushMicrotasks();
    assert.equal(loggedOut, 1);
    cc.unmount();

    const cb = d.mount(() =>
      React.createElement(CloudBindGatewaySection, {
        activeBindingCode: { preAuthKey: 'hfr_test_123', expiresAtMs: Date.now() + 60_000, ttlSec: 60 },
        bindingRemainingSec: 45,
        codeBusy: false,
        canGenerateCode: true,
        onGenerateBindingCode: () => {},
        bindTab: 'agent',
        onBindTabChange: () => {},
        copiedId: null,
        onCopy: () => {},
        showOnlineHint: false,
      }),
    );
    const previewToggle = findAll(cb.tree, (n) => n.type === 'button' && String(n.props?.onClick).includes('setPromptOpen'))[0]
      ?? findAll(cb.tree, (n) => n.props?.['data-testid'] === 'cloud-bind-agent-code-card')[0]?.props?.children?.[0]?.props?.children?.[0];
    previewToggle?.props?.onClick?.();
    cb.rerender();
    cb.unmount();

    // 3. GatewayDirectSubpage: no-latency pass, no-msg fail, public http:// cleartext + ws:// submit with alias
    let testMode = 'ok-no-ms';
    let submittedDraft = null;
    const ds = d.mount(() =>
      React.createElement(GatewayDirectSubpage, {
        hideBackHeader: false,
        onBack: () => {},
        onTestConnection: async () => (testMode === 'ok-no-ms' ? { ok: true } : { ok: false }),
        onSubmit: async (draft) => {
          submittedDraft = draft;
          return { ok: true };
        },
      }),
    );
    findAll(ds.tree, (n) => n.props?.['data-segmented-value'] === 'public')[0].props.onClick();
    findAll(ds.tree, (n) => n.props?.['data-testid'] === 'gateway-form-url')[0].props.onChange({ target: { value: 'http://pub.example.com:9119' } });
    ds.rerender();
    assert.match(renderToStaticMarkup(ds.tree), /明文协议/);
    findAll(ds.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-btn')[0].props.onClick();
    await flushMicrotasks();
    ds.rerender();
    testMode = 'fail-no-msg';
    findAll(ds.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-btn')[0].props.onClick();
    await flushMicrotasks();
    ds.rerender();
    findAll(ds.tree, (n) => n.props?.['data-testid'] === 'gateway-form-url')[0].props.onChange({ target: { value: 'ws://127.0.0.1:9119' } });
    const labelInput = findAll(ds.tree, (n) => n.type === 'input' && n.props?.placeholder?.includes?.('备注'))[0];
    labelInput?.props?.onChange?.({ target: { value: 'Lab' } });
    ds.rerender();
    findAll(ds.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    assert.equal(submittedDraft?.url, 'http://127.0.0.1:9119');
    ds.unmount();

    // 4. GatewayManageSubpage: add address non-auth failure -> allowOffline save, disabled telemetry badge, consecutive deletes
    let savedGw = {
      id: 'gw_off',
      name: 'Node',
      url: 'http://100.64.0.5:9119',
      username: 'u',
      enabled: true,
      status: 'auth_error',
      routeKind: 'direct',
      routePolicy: 'auto',
      endpoints: [
        { id: 'e1', kind: 'tailscale', url: 'http://100.64.0.5:9119', enabled: true },
        { id: 'e2', kind: 'lan', url: 'http://192.168.1.5:9119', enabled: true },
        { id: 'e3', kind: 'public', url: 'https://pub.example.com', enabled: true },
      ],
    };
    const mg = d.mount(() =>
      React.createElement(GatewayManageSubpage, {
        gateway: savedGw,
        cloudSignedIn: true,
        canRemove: true,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: makeBaseActions({
          onTestGatewayInstance: async () => ({ ok: false }),
          onUpdateGateway: async (_id, draft) => {
            savedGw = { ...savedGw, endpoints: draft.endpoints, routePolicy: draft.routePolicy };
            return { ok: true };
          },
        }),
      }),
    );
    findAll(mg.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-add-address-btn')[0].props.onClick();
    mg.rerender();
    findAll(mg.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-url-input')[0].props.onChange({ target: { value: 'http://192.168.1.99:9119' } });
    mg.rerender();
    findAll(mg.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    mg.rerender();
    findAll(mg.tree, (n) => n.props?.['data-testid'] === 'gateway-add-addr-save-offline-btn')[0].props.onClick();
    await flushMicrotasks();
    mg.rerender();
    // Delete e2 and e3 consecutively to exercise timer clear branch
    findAll(mg.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-del-addr-e2')[0].props.onClick();
    await flushMicrotasks();
    mg.rerender();
    findAll(mg.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-del-addr-e3')[0].props.onClick();
    await flushMicrotasks();
    mg.unmount();

    // 5. GatewayDevicesSubpage: empty label, null lastSeenMs, cancel + ok revoke
    const dv = d.mount(() =>
      React.createElement(GatewayDevicesSubpage, {
        relayAccount: {
          status: 'signed_in',
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          deviceId: 'other',
          instances: [],
          busy: false,
          devices: [{ deviceId: 'dev_x', label: '', lastSeenMs: null, revokedAtMs: null }],
        },
        onBack: () => {},
        onRevokeDevice: async () => ({ ok: true }),
      }),
    );
    findAll(dv.tree, (n) => n.props?.['data-testid'] === 'cloud-revoke-device-dev_x')[0].props.onClick();
    dv.rerender();
    findAll(dv.tree, (n) => n.type === 'button' && String(n.props?.children) === '取消')[0].props.onClick();
    dv.rerender();
    findAll(dv.tree, (n) => n.props?.['data-testid'] === 'cloud-revoke-device-dev_x')[0].props.onClick();
    dv.rerender();
    findAll(dv.tree, (n) => n.props?.['data-testid'] === 'cloud-revoke-confirm-dev_x')[0].props.onClick();
    await flushMicrotasks();
    dv.rerender();
    assert.equal(findAll(dv.tree, (n) => n.props?.['data-testid'] === 'gateway-revoke-device-dialog').length, 0);
    dv.unmount();

    // 6. GatewaySettingsPanel: mobile addChoice dialog navBack + empty direct/cloud CTAs + switch toggle + focusRequest cloud-account & username
    const mobileNavs = [];
    let focusReq = { anchorId: 'gateway-username', seq: 1 };
    const gp = d.mount(() =>
      React.createElement(GatewaySettingsPanel, {
        snapshot: makeSnapshot({
          relayAccount: { status: 'signed_in', email: 'u@example.com', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false },
          gateways: [{ id: 'ga', name: 'GA', url: 'https://ga.example.com', enabled: true, status: 'offline', routeKind: 'direct' }],
        }),
        actions: makeBaseActions({ onToggleGatewayEnabled: async () => {} }),
        gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
        mobileShell: { onNestedNavChange: (n) => mobileNavs.push(n) },
        focusRequest: focusReq,
      }),
    );
    gp.rerender();
    assert.equal(findAll(gp.tree, (n) => n.props?.['data-testid'] === 'gateway-reauth-dialog').length, 1);
    mobileNavs.at(-1)?.onBack?.();
    gp.rerender();
    gp.findComponents?.((c) => c.props?.['data-testid'] === 'gateway-enable-switch-ga');
    findAll(gp.tree, (n) => n.props?.['data-testid'] === 'gateway-enable-switch-ga' && typeof n.props?.onCheckedChange === 'function')[0]?.props.onCheckedChange(false);
    await flushMicrotasks();
    findAll(gp.tree, (n) => n.props?.['data-testid'] === 'gateway-add-btn')[0].props.onClick();
    gp.rerender();
    mobileNavs.at(-1)?.onBack?.();
    gp.rerender();
    focusReq = { anchorId: 'cloud-account', seq: 2 };
    gp.rerender();
    gp.unmount();

    // Cover mobile empty CTA buttons + mobile nested nav remove/submodal/otpStepBack precedence
    const dEp = createHookDriver();
    const ep = dEp.mount(() =>
      React.createElement(GatewaySettingsPanel, {
        snapshot: makeSnapshot({
          relayAccount: { status: 'signed_out', controlPlaneUrl: 'https://cloud.hermesflux.com', instances: [], busy: false },
          gateways: [],
        }),
        actions: makeBaseActions(),
        gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
        mobileShell: { onNestedNavChange: (n) => mobileNavs.push(n) },
      }),
    );
    findAll(ep.tree, (n) => n.props?.['data-testid'] === 'gateway-empty-add-direct-btn')[0].props.onClick();
    ep.rerender();
    mobileNavs.at(-1)?.onBack?.();
    ep.rerender();
    findAll(ep.tree, (n) => n.props?.['data-testid'] === 'gateway-empty-connect-cloud-btn')[0].props.onClick();
    ep.rerender();
    const emailInput = findAll(ep.tree, (n) => n.props?.['data-testid'] === 'onboard-cloud-email-input')[0];
    emailInput.props.onChange({ target: { value: 'm@example.com' } });
    ep.rerender();
    ep.unmount();

    // DirectSubpage empty URL test + submit error branches, plus Manage edit-endpoint success + cancel dialog
    const dDs = createHookDriver();
    const dsEmpty = dDs.mount(() =>
      React.createElement(GatewayDirectSubpage, {
        onBack: () => {},
        onTestConnection: async () => ({ ok: true }),
        onSubmit: async () => ({ ok: true }),
      }),
    );
    findAll(dsEmpty.tree, (n) => n.props?.['data-testid'] === 'gateway-direct-test-btn')[0].props.onClick();
    await flushMicrotasks();
    dsEmpty.rerender();
    findAll(dsEmpty.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    dsEmpty.unmount();

    const dMg = createHookDriver();
    const mgEdit = dMg.mount(() =>
      React.createElement(GatewayManageSubpage, {
        gateway: {
          id: 'gw_ed',
          name: 'EditNode',
          url: 'http://192.168.1.20:9119',
          enabled: false,
          status: 'disabled',
          routeKind: 'lan',
          endpoints: [{ id: 'ep_1', kind: 'lan', url: 'http://192.168.1.20:9119', label: 'Old', enabled: true }],
        },
        cloudSignedIn: false,
        canRemove: true,
        onBack: () => {},
        onBindRelay: () => {},
        onOpenCredentials: () => {},
        onOpenRemoveConfirm: () => {},
        actions: makeBaseActions({
          onTestGatewayInstance: async () => ({ ok: true, latency: 5 }),
          onUpdateGateway: async () => ({ ok: true }),
        }),
      }),
    );
    findAll(mgEdit.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-edit-addr-ep_1')[0].props.onClick();
    mgEdit.rerender();
    findAll(mgEdit.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault: () => {} });
    await flushMicrotasks();
    mgEdit.rerender();
    mgEdit.unmount();

    // Cover GatewaySettingsPanel mobile removeTarget onNestedNavChange
    const dRm = createHookDriver();
    const rmPanel = dRm.mount(() =>
      React.createElement(GatewaySettingsPanel, {
        snapshot: makeSnapshot({
          gateways: [{ id: 'gr1', name: 'RemGw', url: 'https://r.example.com', enabled: true, status: 'connected', routeKind: 'direct' }],
        }),
        actions: makeBaseActions(),
        gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
        mobileShell: { onNestedNavChange: (n) => mobileNavs.push(n) },
      }),
    );
    findAll(rmPanel.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-btn-gr1')[0].props.onClick();
    rmPanel.rerender();
    findAll(rmPanel.tree, (n) => n.props?.['data-testid'] === 'gateway-manage-remove-btn')[0].props.onClick();
    rmPanel.rerender();
    mobileNavs.at(-1)?.onBack?.();
    rmPanel.rerender();
    rmPanel.unmount();

    // GatewayCloudAccountCard: idle status renders checking card instead of signed-out login pitch
    const idleHtml = renderToStaticMarkup(
      React.createElement(GatewayCloudAccountCard, {
        relayAccount: {
          status: 'idle',
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          instances: [],
          busy: false,
        },
        syncedGatewayCount: 0,
        onlineRelayCount: 0,
        onOpenCloudLogin: () => {},
        onRefresh: () => {},
        onOpenDevices: () => {},
        onLogout: () => {},
      }),
    );
    assert.match(idleHtml, /data-testid="gateway-cloud-checking-card"/);
    assert.equal(idleHtml.includes('data-testid="gateway-cloud-pitch-card"'), false);
  } finally {
    t.mock.timers.reset();
  }
});

test('TC-RLY-U-10: GatewaySettingsPanel and GatewayManageSubpage render relay-reauthorize-device-btn for UNAUTHORIZED_CLIENT with mobile density and relayBusy support', async () => {
  setLocale('zh-CN');
  let reauthCalls = 0;
  const actions = makeBaseActions({
    onRelayReauthorizeDevice: async () => {
      reauthCalls += 1;
      return { ok: true };
    },
  });
  const unauthGw = {
    id: 'relay_inst_u10',
    name: 'U10 Node',
    url: 'https://inst_u10.relay.hermes.internal',
    enabled: true,
    status: 'auth_error',
    routeKind: 'relay',
    error: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT',
    hasStoredPassword: true,
  };
  const snap = makeSnapshot({
    gateways: [unauthGw],
    selectedGatewayId: unauthGw.id,
    relayAccount: {
      status: 'signed_in',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      email: 'u10@test.com',
      instances: [{ instanceId: 'inst_u10', hostname: 'h', gwPubKeyHex: '11'.repeat(32), activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, online: true, devices: [] }],
      busy: false,
    },
  });

  // Desktop GatewaySettingsPanel row renders relay-reauthorize-device-btn (never gateway-reauth-btn)
  const dDesktop = createHookDriver();
  const desktopMount = dDesktop.mount(() =>
    React.createElement(GatewaySettingsPanel, {
      snapshot: snap,
      actions,
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
    }),
  );
  const deskBtn = findAll(desktopMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn');
  assert.equal(deskBtn.length, 1);
  assert.equal(findAll(desktopMount.tree, (n) => n.props?.['data-testid'] === `gateway-reauth-btn-${unauthGw.id}`).length, 0);
  deskBtn[0].props.onClick();
  await flushMicrotasks();
  assert.equal(reauthCalls, 1);
  desktopMount.unmount();

  // Mobile GatewaySettingsPanel row renders relay-reauthorize-device-btn with data-density="mobile"
  const mobHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: snap,
      actions,
      gateway: { draft: { url: '', username: '', password: '', profileName: 'default' }, onDraftChange: () => {}, testedDraft: null, onTested: () => {} },
      mobileShell: { onNestedNavChange: () => {} },
    }),
  );
  assert.match(mobHtml, /data-testid="relay-reauthorize-device-btn"/);
  assert.match(mobHtml, /data-density="mobile"/);
  assert.equal(mobHtml.includes(`gateway-reauth-btn-${unauthGw.id}`), false);

  // GatewayManageSubpage respects mobileSheet density and relayBusy disabling
  const mgBusyHtml = renderToStaticMarkup(
    React.createElement(GatewayManageSubpage, {
      gateway: unauthGw,
      cloudSignedIn: true,
      canRemove: true,
      mobileSheet: true,
      relayBusy: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions,
    }),
  );
  assert.match(mgBusyHtml, /data-testid="relay-reauthorize-device-btn"/);
  assert.match(mgBusyHtml, /data-density="mobile"/);
  assert.match(mgBusyHtml, /disabled=""|disabled/);
  assert.match(mgBusyHtml, /重新授权中/);

  let mgErrOutcome = { ok: false, message: 'Reauth HTTP 500' };
  const dManageErr = createHookDriver();
  const mgMount = dManageErr.mount(() =>
    React.createElement(GatewayManageSubpage, {
      gateway: unauthGw,
      cloudSignedIn: true,
      canRemove: true,
      onBack: () => {},
      onBindRelay: () => {},
      onOpenCredentials: () => {},
      onOpenRemoveConfirm: () => {},
      actions: makeBaseActions({
        onRelayReauthorizeDevice: async () => mgErrOutcome,
      }),
    }),
  );
  await findAll(mgMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn')[0].props.onClick();
  mgMount.rerender();
  assert.ok(JSON.stringify(mgMount.tree).includes('Reauth HTTP 500'));
  mgErrOutcome = { ok: false };
  await findAll(mgMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn')[0].props.onClick();
  mgMount.rerender();
  assert.ok(JSON.stringify(mgMount.tree).includes('操作失败'));
  mgMount.unmount();

  // GatewaySettingsPanel single-gateway fallback renders 认证失败 badge when gateway.status === 'auth_error'
  const fallbackAuthHtml = renderToStaticMarkup(
    React.createElement(GatewaySettingsPanel, {
      snapshot: makeSnapshot({
        gateways: undefined,
        gateway: {
          url: 'https://inst_fb.relay.hermes.internal',
          username: 'admin',
          hasStoredPassword: true,
          profileName: 'default',
          status: 'auth_error',
          latencyMs: 0,
        },
      }),
      actions,
      gateway: {
        draft: { url: 'https://inst_fb.relay.hermes.internal', username: 'admin', password: '', profileName: 'default' },
        onDraftChange: () => {},
        testedDraft: null,
        onTested: () => {},
      },
    }),
  );
  assert.match(fallbackAuthHtml, /认证失败/);
});
