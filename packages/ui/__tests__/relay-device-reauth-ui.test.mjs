/**
 * Relay Device Re-authorization UI Tests (packages/ui/__tests__/relay-device-reauth-ui.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale } from '../dist/i18n/index.js';
import {
  CloudSettingsPanel,
  GatewayOnboardingFlow,
} from '../dist/index.js';
import { GatewayCloudAccountCard } from '../dist/components-react/settings/GatewayCloudAccountCard.js';
import { OnboardingGatewayLoginStep } from '../dist/components-react/onboarding/GatewayOnboardingCloudSteps.js';
import { GatewayScopeGuard } from '../dist/components-react/patterns/GatewaySwitcher.js';
import { GatewayHealthPopover } from '../dist/components-react/GatewayHealthPopover.js';
import { MobileBotHubScreen } from '../dist/components-react/mobile/MobileBotHubScreen.js';
import { MobileSettingsPage } from '../dist/components-react/mobile/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uiSrcRoot = path.resolve(__dirname, '../src/components-react');

function createHookDriver() {
  const slots = new Map();
  let pendingEffects = [];
  let stateDirty = false;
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
      ['set' + 'Timeout']: noop,
      clearTimeout: noop,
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
      const scheduleEffect = (create, deps) => {
        const idx = eIdx++;
        const prev = slot.effects[idx];
        const changed = !prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
        if (changed) {
          pendingEffects.push(() => {
            if (typeof prev?.cleanup === 'function') prev.cleanup();
            const cleanup = create();
            slot.effects[idx] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
          });
        }
      };
      internals.H = {
        useState(initial) {
          const idx = sIdx++;
          if (idx >= slot.states.length) {
            slot.states.push(typeof initial === 'function' ? initial() : initial);
          }
          const setState = (next) => {
            const updated = typeof next === 'function' ? next(slot.states[idx]) : next;
            if (!Object.is(updated, slot.states[idx])) {
              slot.states[idx] = updated;
              stateDirty = true;
            }
          };
          return [slot.states[idx], setState];
        },
        useReducer(reducer, initArg, init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) {
            slot.states.push(init ? init(initArg) : initArg);
          }
          return [slot.states[idx], (action) => { slot.states[idx] = reducer(slot.states[idx], action); stateDirty = true; }];
        },
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useInsertionEffect: scheduleEffect,
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo(factory, deps) {
          const idx = mIdx++;
          const prev = slot.memos[idx];
          if (!prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
            slot.memos[idx] = { value: factory(), deps };
          }
          return slot.memos[idx].value;
        },
        useCallback(cb) { return cb; },
        useId() { return `id-${scopedKey}`; },
        useContext(ctx) { return ctx?._currentValue; },
        useImperativeHandle(ref, create) {
          if (typeof ref === 'function') ref(create());
          else if (ref) ref.current = create();
        },
        useTransition() { return [false, (fn) => fn()]; },
        useDeferredValue(val) { return val; },
        use(usable) { return usable?._currentValue; },
        useDebugValue() {},
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      };
      let rendered;
      try {
        rendered = compFn(node.props ?? {});
      } finally {
        internals.H = prevH;
      }
      return resolve(rendered, `${scopedKey}>${compFn.name || 'Fn'}`);
    }
    return { ...node, props: { ...node.props, children: resolve(node.props?.children, key) } };
  }

  return {
    mount(renderFn) {
      let tree = null;
      const flushEffects = () => {
        const list = pendingEffects.splice(0, pendingEffects.length);
        for (const fn of list) fn();
      };
      const rerender = () => {
        for (let pass = 0; pass < 5; pass += 1) {
          pendingEffects = [];
          stateDirty = false;
          withDomGlobals(() => {
            tree = resolve(renderFn(), 'root');
            flushEffects();
          });
          if (!stateDirty) break;
        }
        return tree;
      };
      rerender();
      return {
        get tree() { return tree; },
        rerender,
        unmount() {},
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

function makeActions(overrides = {}) {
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
    platform: 'linux',
    busy: false,
    presenceLayout: 'stage',
    ...overrides,
  };
}

test('TC-RLY-U-11: CloudSettingsPanel, GatewayCloudAccountCard, OnboardingGatewayLoginStep, GatewayOnboardingFlow, GatewayScopeGuard & MobileSettingsPage handle UNAUTHORIZED_CLIENT and SESSION_DEVICE_MISMATCH', async () => {
  setLocale('zh-CN');

  // 1) CloudSettingsPanel: when matchedGw is in auth_error with UNAUTHORIZED_CLIENT (even without relay.error),
  // both banner and row show relay-reauthorize-device-btn (NOT cloud-reauth-btn-<id>), and clicking invokes onRelayReauthorizeDevice
  let cloudPanelReauthCalls = 0;
  const cloudSnap = makeSnapshot({
    gateways: [{
      id: 'relay_inst_c1',
      name: 'C1',
      url: 'https://inst_c1.relay.hermes.internal',
      enabled: true,
      status: 'auth_error',
      routeKind: 'relay',
      error: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT',
    }],
    relayAccount: {
      status: 'signed_in',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      email: 'c1@test.com',
      instances: [{ instanceId: 'inst_c1', hostname: 'h', gwPubKeyHex: '11'.repeat(32), activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, online: true, devices: [] }],
      busy: false,
    },
  });
  const cloudActs = makeActions({
    onRelayReauthorizeDevice: async () => {
      cloudPanelReauthCalls += 1;
      return { ok: true };
    },
  });
  const cloudHtml = renderToStaticMarkup(
    React.createElement(CloudSettingsPanel, {
      snapshot: cloudSnap,
      actions: cloudActs,
    }),
  );
  assert.match(cloudHtml, /data-testid="cloud-panel-error"/);
  assert.match(cloudHtml, /data-testid="relay-reauthorize-device-btn"/);
  assert.equal(cloudHtml.includes('cloud-reauth-btn-inst_c1'), false);

  const dCloud = createHookDriver();
  const cloudMount = dCloud.mount(() =>
    React.createElement(CloudSettingsPanel, { snapshot: cloudSnap, actions: cloudActs }),
  );
  const cloudReauthBtns = findAll(cloudMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn');
  assert.ok(cloudReauthBtns.length >= 1);
  await cloudReauthBtns[0].props.onClick();
  assert.equal(cloudPanelReauthCalls, 1);
  cloudMount.unmount();

  // 2) GatewayCloudAccountCard: signed-out state renders gateway-cloud-auth-error when relayAccount.error is present
  const cardHtml = renderToStaticMarkup(
    React.createElement(GatewayCloudAccountCard, {
      relayAccount: {
        status: 'signed_out',
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        instances: [],
        busy: false,
        error: 'HTTP 403: SESSION_DEVICE_MISMATCH',
      },
      syncedGatewayCount: 0,
      onlineRelayCount: 0,
      onOpenCloudLogin: () => {},
      onRefresh: () => {},
      onOpenDevices: () => {},
      onLogout: () => {},
    }),
  );
  assert.match(cardHtml, /data-testid="gateway-cloud-pitch-card"/);
  assert.match(cardHtml, /data-testid="gateway-cloud-auth-error"/);
  assert.match(cardHtml, /SESSION_DEVICE_MISMATCH/);

  // 3) OnboardingGatewayLoginStep: renders relay-reauthorize-device-btn for UNAUTHORIZED_CLIENT and handles failure/success
  let reauthOutcome = { ok: false, message: 'Still rejected' };
  let reauthCount = 0;
  const onboardSnap = makeSnapshot({
    gateways: [{
      id: 'relay_inst_ob1',
      name: 'OB1',
      url: 'https://inst_ob1.relay.hermes.internal',
      enabled: true,
      status: 'auth_error',
      routeKind: 'relay',
      error: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT',
    }],
    relayAccount: {
      status: 'signed_in',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      email: 'ob@test.com',
      instances: [{ instanceId: 'inst_ob1', hostname: 'h', gwPubKeyHex: '11'.repeat(32), activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, online: true, devices: [] }],
      busy: false,
    },
  });
  const obActs = makeActions({
    onRelayReauthorizeDevice: async () => {
      reauthCount += 1;
      return reauthOutcome;
    },
  });
  const dOb = createHookDriver();
  const obMount = dOb.mount(() =>
    React.createElement(OnboardingGatewayLoginStep, {
      snapshot: onboardSnap,
      actions: obActs,
      onBindNew: () => {},
    }),
  );
  const obBtn = findAll(obMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn');
  assert.equal(obBtn.length, 1);
  assert.equal(findAll(obMount.tree, (n) => n.props?.['data-testid'] === 'onboard-device-reauth-card').length, 1);
  await obBtn[0].props.onClick();
  obMount.rerender();
  assert.equal(reauthCount, 1);
  assert.ok(JSON.stringify(obMount.tree).includes('Still rejected'));

  reauthOutcome = { ok: true };
  await findAll(obMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn')[0].props.onClick();
  obMount.rerender();
  assert.equal(reauthCount, 2);
  assert.equal(JSON.stringify(obMount.tree).includes('Still rejected'), false);
  obMount.unmount();

  // 4) GatewayOnboardingFlow: transitions from gateway-login back to cloud-auth when relayAccount turns signed_out
  let flowSnap = makeSnapshot({
    gateways: onboardSnap.gateways,
    relayAccount: {
      status: 'signed_in',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      email: 'ob@test.com',
      instances: onboardSnap.relayAccount.instances,
      busy: false,
    },
  });
  const dFlow = createHookDriver();
  const flowMount = dFlow.mount(() =>
    React.createElement(GatewayOnboardingFlow, {
      snapshot: flowSnap,
      actions: obActs,
    }),
  );
  findAll(flowMount.tree, (n) => n.props?.['data-testid'] === 'onboard-cloud-entry-btn')[0].props.onClick();
  flowMount.rerender();
  assert.equal(
    findAll(flowMount.tree, (n) => n.props?.['data-testid'] === 'gateway-onboarding-flow')[0]?.props['data-screen'],
    'gateway-login',
  );

  flowSnap = makeSnapshot({
    gateways: [],
    relayAccount: {
      status: 'signed_out',
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      instances: [],
      busy: false,
      error: 'HTTP 403: SESSION_DEVICE_MISMATCH',
    },
  });
  flowMount.rerender();
  assert.equal(
    findAll(flowMount.tree, (n) => n.props?.['data-testid'] === 'gateway-onboarding-flow')[0]?.props['data-screen'],
    'cloud-auth',
  );
  flowMount.unmount();

  // 5) GatewayScopeGuard: suppresses settings-scope-reconnect-btn, renders + invokes relay-reauthorize-device-btn, and hides reconnect even without handler
  let scopeReauthCalls = 0;
  const scopeGuardProps = {
    gateways: [
      { id: 'g1', name: 'G1', status: 'auth_error', error: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT', routeKind: 'relay' },
      { id: 'g2', name: 'G2', status: 'connected', routeKind: 'direct' },
    ],
    selectedGatewayId: 'g1',
    density: 'mobile',
    onConnectGateway: () => {},
    onOpenGatewaySettings: () => {},
  };
  const dScope = createHookDriver();
  const scopeMount = dScope.mount(() =>
    React.createElement(
      GatewayScopeGuard,
      {
        ...scopeGuardProps,
        onRelayReauthorizeDevice: async () => {
          scopeReauthCalls += 1;
          return { ok: true };
        },
      },
      React.createElement('div', null, 'inner'),
    ),
  );
  assert.equal(findAll(scopeMount.tree, (n) => n.props?.['data-testid'] === 'settings-scope-reconnect-btn').length, 0);
  const scopeBtn = findAll(scopeMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn');
  assert.equal(scopeBtn.length, 1);
  assert.equal(scopeBtn[0].props['data-density'], 'mobile');
  await scopeBtn[0].props.onClick();
  assert.equal(scopeReauthCalls, 1);
  scopeMount.unmount();

  const scopeNoHandlerHtml = renderToStaticMarkup(
    React.createElement(GatewayScopeGuard, scopeGuardProps, React.createElement('div', null, 'inner')),
  );
  assert.match(scopeNoHandlerHtml, /data-testid="settings-gateway-offline-guard"/);
  assert.equal(scopeNoHandlerHtml.includes('settings-scope-reconnect-btn'), false);

  // 6) MobileSettingsPage: snapshot.gateway.status === 'auth_error' shows auth error summary (not Disconnected)
  const mobAuthHtml = renderToStaticMarkup(
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: null,
      appearancePref: 'dark',
      snapshot: makeSnapshot({
        gateway: {
          url: 'https://inst_1.relay.hermes.internal',
          username: 'admin',
          hasStoredPassword: true,
          profileName: 'default',
          status: 'auth_error',
          latencyMs: 0,
        },
      }),
      onClose: () => {},
      onSelectSubpage: () => {},
      onSetAppearancePreference: () => {},
      settingsActions: makeActions(),
    }),
  );
  assert.match(mobAuthHtml, /认证失败/);

  // 6b) Signed-in GatewayCloudAccountCard renders gateway-cloud-auth-error on relayAccount.error
  const signedInErrHtml = renderToStaticMarkup(
    React.createElement(GatewayCloudAccountCard, {
      relayAccount: {
        status: 'signed_in',
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        email: 'c@test.com',
        instances: [],
        busy: false,
        error: 'All instances returned HTTP 500',
      },
      syncedGatewayCount: 0,
      onlineRelayCount: 0,
      onOpenCloudLogin: () => {},
      onRefresh: () => {},
      onOpenDevices: () => {},
      onLogout: () => {},
    }),
  );
  assert.match(signedInErrHtml, /data-testid="gateway-cloud-signedin-card"/);
  assert.match(signedInErrHtml, /data-testid="gateway-cloud-auth-error"/);
  assert.match(signedInErrHtml, /All instances returned HTTP 500/);

  // 6c) OnboardingGatewayLoginStep: triggers on relay.error even when target.status !== auth_error, and respects isMobile density
  const mobObHtml = renderToStaticMarkup(
    React.createElement(OnboardingGatewayLoginStep, {
      isMobile: true,
      snapshot: makeSnapshot({
        gateways: [{ id: 'relay_inst_ob2', name: 'OB2', url: 'https://inst_ob2.relay.hermes.internal', enabled: true, status: 'offline', routeKind: 'relay' }],
        relayAccount: {
          status: 'signed_in',
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          email: 'ob2@test.com',
          error: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT',
          instances: [{ instanceId: 'inst_ob2', hostname: 'h', gwPubKeyHex: '11'.repeat(32), activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, online: true, devices: [] }],
          busy: false,
        },
      }),
      actions: obActs,
      onBindNew: () => {},
    }),
  );
  assert.match(mobObHtml, /data-testid="onboard-device-reauth-card"/);
  assert.match(mobObHtml, /data-testid="relay-reauthorize-device-btn"/);
  assert.match(mobObHtml, /data-density="mobile"/);
  const dObEmpty = createHookDriver();
  const obEmptyMount = dObEmpty.mount(() =>
    React.createElement(OnboardingGatewayLoginStep, {
      snapshot: onboardSnap,
      actions: makeActions({ onRelayReauthorizeDevice: async () => ({ ok: false }) }),
      onBindNew: () => {},
    }),
  );
  await findAll(obEmptyMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn')[0].props.onClick();
  obEmptyMount.rerender();
  assert.ok(JSON.stringify(obEmptyMount.tree).includes('操作失败'));
  obEmptyMount.unmount();

  // CloudSettingsPanel also supports non-identity password auth_error row and busy reauth label
  const cloudPwdHtml = renderToStaticMarkup(
    React.createElement(CloudSettingsPanel, {
      snapshot: makeSnapshot({
        gateways: [{
          id: 'relay_inst_c1',
          name: 'C1',
          url: 'https://inst_c1.relay.hermes.internal',
          enabled: true,
          status: 'auth_error',
          routeKind: 'relay',
          error: 'HTTP 401: invalid gateway password',
        }],
        relayAccount: {
          status: 'signed_in',
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          email: 'c1@test.com',
          instances: [{ instanceId: 'inst_c1', hostname: 'h', gwPubKeyHex: '11'.repeat(32), activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, online: true, devices: [] }],
          busy: true,
        },
      }),
      actions: cloudActs,
    }),
  );
  assert.match(cloudPwdHtml, /data-testid="cloud-reauth-btn-inst_c1"/);
  const cloudBusyHtml = renderToStaticMarkup(
    React.createElement(CloudSettingsPanel, {
      snapshot: makeSnapshot({
        gateways: cloudSnap.gateways,
        relayAccount: { ...cloudSnap.relayAccount, busy: true },
      }),
      actions: cloudActs,
    }),
  );
  assert.match(cloudBusyHtml, /重新授权中/);

  // 6d) GatewayScopeGuard surfaces settings-scope-reauth-error (both explicit and fallback) and busy label when onRelayReauthorizeDevice fails
  let scopeErrRes = { ok: false, message: 'HTTP 500: upstream error' };
  const dScopeErr = createHookDriver();
  const scopeErrMount = dScopeErr.mount(() =>
    React.createElement(
      GatewayScopeGuard,
      {
        ...scopeGuardProps,
        relayBusy: false,
        onRelayReauthorizeDevice: async () => scopeErrRes,
      },
      React.createElement('div', null, 'inner'),
    ),
  );
  await findAll(scopeErrMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn')[0].props.onClick();
  scopeErrMount.rerender();
  const errEl = findAll(scopeErrMount.tree, (n) => n.props?.['data-testid'] === 'settings-scope-reauth-error');
  assert.equal(errEl.length, 1);
  assert.ok(JSON.stringify(errEl[0]).includes('HTTP 500: upstream error'));
  scopeErrRes = { ok: false };
  await findAll(scopeErrMount.tree, (n) => n.props?.['data-testid'] === 'relay-reauthorize-device-btn')[0].props.onClick();
  scopeErrMount.rerender();
  assert.ok(JSON.stringify(scopeErrMount.tree).includes('操作失败'));
  scopeErrMount.unmount();
  const scopeBusyHtml = renderToStaticMarkup(
    React.createElement(GatewayScopeGuard, {
      ...scopeGuardProps,
      relayBusy: true,
      onRelayReauthorizeDevice: async () => ({ ok: true }),
    }, React.createElement('div', null, 'inner')),
  );
  assert.match(scopeBusyHtml, /重新授权中/);

  // 6e) GatewayHealthPopover labels device identity errors with 重新授权本设备 and password auth with 输入账号密码
  const popoverHtml = renderToStaticMarkup(
    React.createElement(GatewayHealthPopover, {
      gateways: [
        { gatewayId: 'g-dev', name: 'DevErr', status: 'disconnected', connected: false, authError: true, reason: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT' },
        { gatewayId: 'g-pwd', name: 'PwdErr', status: 'disconnected', connected: false, authError: true, reason: 'HTTP 401: invalid password' },
      ],
      onManageGateways: () => {},
      onClose: () => {},
    }),
  );
  assert.match(popoverHtml, /重新授权本设备/);
  assert.match(popoverHtml, /输入账号密码/);

  // 6f) MobileBotHubScreen wires onRelayReauthorizeDevice to GatewayScopeGuard
  const mobBotHtml = renderToStaticMarkup(
    React.createElement(MobileBotHubScreen, {
      allProfiles: [{ name: 'default', displayName: 'Default' }],
      activeBotName: 'default',
      gatewayConnected: false,
      settingsSnapshot: makeSnapshot({
        gateways: scopeGuardProps.gateways,
        selectedGatewayId: 'g1',
        relayAccount: {
          status: 'signed_in',
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          email: 'm@test.com',
          instances: [],
          busy: false,
        },
      }),
      modelDetails: [],
      onSelectBotSubpage: () => {},
      onOpenBotChat: () => {},
      onOpenSettingsGateway: () => {},
      settingsActions: obActs,
    }),
  );
  assert.match(mobBotHtml, /data-testid="relay-reauthorize-device-btn"/);
  assert.match(mobBotHtml, /data-density="mobile"/);

  // 7) Static Design System check on changed UI components
  for (const rel of [
    'onboarding/GatewayOnboardingCloudSteps.tsx',
    'settings/GatewayCloudAccountCard.tsx',
    'settings/CloudSettingsPanel.tsx',
    'patterns/GatewaySwitcher.tsx',
    'GatewayHealthPopover.tsx',
    'mobile/MobileBotHubScreen.tsx',
  ]) {
    const src = fs.readFileSync(path.join(uiSrcRoot, rel), 'utf8');
    assert.equal(/\bbg-\[#|\btext-\[#|\bborder-\[#|\bp-\[|\bm-\[|\bgap-\[|\bh-\[|\bw-\[/.test(src), false, `${rel} must not contain arbitrary Tailwind bracket values`);
    assert.equal(/from '\.\.\/primitives\/index\.js'/.test(src), false, `${rel} must import individual primitives`);
  }
});
