import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { BUILTIN_BLUEPRINTS } from '@hermes-flux/core';
import {
  CronJobDetailPanel,
  MobileAutomationScreen,
  MobileSettingsPage,
  setLocale,
  t,
} from '../dist/index.js';
import { AddProviderDialog } from '../dist/components-react/settings/AddProviderDialog.js';
import { LoginPanel } from '../dist/components-react/settings/LoginPanel.js';
import { createOAuthLoginCoordinator } from '../dist/components-react/settings/providerDialogLogic.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../dist/components-react/primitives/Dialog.js';
import { Select } from '../dist/components-react/primitives/Select.js';
import { Switch } from '../dist/components-react/primitives/Switch.js';
import { Tooltip } from '../dist/components-react/primitives/Tooltip.js';
import { BotSelector } from '../dist/components-react/patterns/BotSelector.js';
import { FilterTabs } from '../dist/components-react/patterns/FilterTabs.js';
import { GatewaySwitcher } from '../dist/components-react/patterns/GatewaySwitcher.js';
import { findAll } from './helpers/reactHookDriver.mjs';

function createLocalHookDriver({ shallowComponents = [] } = {}) {
  const slots = new Map();
  let pendingEffects = [];
  const shallowSet = new Set(shallowComponents);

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
    if (shallowSet.has(elType)) {
      return node.props && 'children' in node.props
        ? { ...node, props: { ...node.props, children: resolve(node.props.children, key) } }
        : node;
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
      internals.H = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [slot.states[idx], (next) => { slot.states[idx] = typeof next === 'function' ? next(slot.states[idx]) : next; }];
        },
        useReducer(reducer, initArg, initFn) {
          const idx = sIdx++;
          if (idx >= slot.states.length) {
            slot.states.push(typeof initFn === 'function' ? initFn(initArg) : initArg);
          }
          return [slot.states[idx], (action) => { slot.states[idx] = reducer(slot.states[idx], action); }];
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
            if (!deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
              slot.memos[idx] = { value: factory(), deps };
            }
          }
          return slot.memos[idx].value;
        },
        useCallback(cb) { return cb; },
        useImperativeHandle(ref, create) {
          if (typeof ref === 'function') ref(create());
          else if (ref) ref.current = create();
        },
        useTransition() { return [false, (fn) => fn()]; },
        useDeferredValue(val) { return val; },
        use(usable) { return usable?._currentValue; },
        useDebugValue() {},
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useInsertionEffect: scheduleEffect,
        useContext(ctx) { return ctx?._currentValue; },
        useId() { return `id-${scopedKey}`; },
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
      const rerender = () => {
        pendingEffects = [];
        tree = resolve(renderFn(), 'root');
        const current = pendingEffects;
        pendingEffects = [];
        for (const fn of current) fn();
        return tree;
      };
      rerender();
      return {
        get tree() { return tree; },
        rerender,
        unmount() {
          for (const slot of slots.values()) {
            for (const entry of slot.effects) {
              if (typeof entry.cleanup === 'function') entry.cleanup();
            }
          }
        },
      };
    },
  };
}

const createHookDriver = () =>
  createLocalHookDriver({
    shallowComponents: [
      Dialog,
      DialogContent,
      DialogTitle,
      DialogDescription,
      Select,
      Switch,
      Tooltip,
      BotSelector,
      FilterTabs,
      GatewaySwitcher,
    ],
  });

const noop = () => {};
const asyncTrue = async () => ({ ok: true });

function makeBaseSettingsActions(overrides = {}) {
  return {
    onClose: noop,
    onSelectSection: noop,
    onThemeChange: noop,
    onPresenceLayoutChange: noop,
    onLocaleChange: noop,
    onFontPrefsChange: noop,
    onActivityVariantChange: noop,
    onConversationWidthChange: noop,
    onGatewayConnect: asyncTrue,
    onGatewayDisconnect: noop,
    onGatewayTest: asyncTrue,
    onSelectSettingsGateway: noop,
    onAddGateway: asyncTrue,
    onUpdateGateway: asyncTrue,
    onRemoveGateway: asyncTrue,
    onSetDefaultGateway: asyncTrue,
    onToggleGatewayEnabled: asyncTrue,
    onReauthGateway: asyncTrue,
    onConnectGatewayInstance: asyncTrue,
    onDisconnectGatewayInstance: noop,
    onRelaySignInPassword: asyncTrue,
    onRelaySendOtp: asyncTrue,
    onRelayVerifyOtp: asyncTrue,
    onRelaySignOut: asyncTrue,
    onRelaySync: asyncTrue,
    onRelayCreatePreAuthKey: asyncTrue,
    onRelayRenameInstance: asyncTrue,
    onRelayUpdateInstanceRoutes: asyncTrue,
    onRelayUnbindInstance: asyncTrue,
    onRelayRevokeDevice: asyncTrue,
    onRefreshProjects: noop,
    onCreateProject: asyncTrue,
    onUpdateProject: asyncTrue,
    onDeleteProject: asyncTrue,
    onRefreshProfiles: noop,
    onScopeProfileChange: noop,
    onReloadProviders: noop,
    onProbeEndpoint: async () => ({ kind: 'ok', models: ['m1'], modelCount: 1 }),
    onSaveEndpoint: asyncTrue,
    onDeleteEndpoint: asyncTrue,
    onToggleProviderAgent: asyncTrue,
    onSwitchDefaultAndDisableProvider: asyncTrue,
    onActivateProvider: asyncTrue,
    onLogoutProvider: asyncTrue,
    onStartLogin: async () => ({ ok: false, message: 'boom' }),
    onPollLogin: async () => ({ status: 'pending' }),
    onCancelLogin: noop,
    onCopy: async () => true,
    onNotify: noop,
    onBotDraftChange: noop,
    onSelectBotSettle: noop,
    onSaveBotConfig: asyncTrue,
    onResetBotDraft: noop,
    onOpenBotWizard: noop,
    onCloseBotWizard: noop,
    onBotWizardDraftChange: noop,
    onSubmitCreateBot: asyncTrue,
    onRetryBotList: noop,
    onDismissBotError: noop,
    onDismissBotConfirm: noop,
    onConfirmBotExit: noop,
    onCancelBotExit: noop,
    onRegisterBotDirtyGuard: noop,
    onOpenAgent: noop,
    onRefreshExtensions: noop,
    onReloadSkills: noop,
    onToggleMcpServer: asyncTrue,
    onToggleSkill: asyncTrue,
    onFetchMcpCatalog: async () => ({ ok: true, items: [] }),
    onAddMcpServer: asyncTrue,
    onRemoveMcpServer: asyncTrue,
    onTestMcpServer: async () => ({ ok: true, tools: [], oauthNeeded: false }),
    onSearchSkillsHub: async () => ({ ok: true, data: { items: [], total: 0, page: 1, pageSize: 20 } }),
    onInstallSkill: asyncTrue,
    onInspectSkill: async () => ({ ok: true, data: { name: 'x', markdown: '' } }),
    onCheckForUpdates: noop,
    onDownloadUpdate: noop,
    onInstallUpdate: noop,
    onOpenUpdateUrl: noop,
    onOpenExternalUrl: noop,
    ...overrides,
  };
}

function makeSettingsSnapshot(overrides = {}) {
  return {
    isOpen: true,
    section: 'providers',
    theme: 'obsidian-gold',
    locale: 'zh',
    fontPrefs: { uiFont: 'system', monoFont: 'jetbrains-mono', sizeScale: 'medium' },
    activityVariant: 'surf-ribbon',
    conversationWidth: 'wide',
    projects: { status: 'ready', data: [] },
    profiles: { status: 'ready', data: [] },
    bots: [{ profile: 'default', displayName: 'Default' }],
    botManagement: {
      status: { status: 'ready' },
      roster: [],
      activeBotId: 'default',
      availableModels: [],
      wizard: { open: false, mode: 'blank', name: '', cloneFrom: 'default', model: '', submitting: false },
      exitPrompt: null,
      isBusy: false,
    },
    scopedProfile: 'default',
    providerViews: { status: 'ready', data: [] },
    providerFailures: [],
    subscriptionCatalog: {
      status: 'ready',
      data: [
        { id: 'nous-oauth', name: 'Nous OAuth', flow: 'device_code', loggedIn: false, freeTier: false },
        { id: 'openai-codex', name: 'OpenAI Codex', flow: 'device_code', loggedIn: false, freeTier: false },
        {
          id: 'qwen-cli',
          name: 'Qwen CLI',
          flow: 'external',
          cliCommand: 'hermes auth login qwen',
          loggedIn: false,
          freeTier: false,
        },
      ],
    },
    customEndpoints: { status: 'ready', data: [] },
    endpointProfiles: {},
    endpointFailures: [],
    providerAdminBusy: false,
    mcp: { status: 'ready', data: [] },
    skills: { status: 'ready', data: [] },
    gateway: {
      url: 'http://127.0.0.1:9119',
      username: 'admin',
      hasStoredPassword: true,
      profileName: 'default',
      status: 'connected',
      latencyMs: 12,
      test: { state: 'idle' },
    },
    relayAccount: { status: 'signed_out', instances: [], devices: [], busy: false },
    appVersion: '0.1.4',
    platform: 'linux',
    busy: false,
    presenceLayout: 'dock',
    followUpMode: 'steer',
    ...overrides,
  };
}

test('createOAuthLoginCoordinator emits immediate pending state and clear() resets without cancel RPC', async () => {
  const states = [];
  const cancelled = [];
  const coordinator = createOAuthLoginCoordinator({
    setTimeout: (fn) => setTimeout(fn, 1000),
    clearTimeout: (id) => clearTimeout(id),
    onStartLogin: async () => ({ ok: false, message: 'OAuth down' }),
    onPollLogin: async () => ({ status: 'pending' }),
    onCancelLogin: (sid) => cancelled.push(sid),
    onReloadProviders: noop,
    onStateChange: (s) => states.push(s),
  });

  await coordinator.start('nous-oauth');
  assert.equal(states[0]?.pending, true);
  assert.equal(states[0]?.status, 'pending');
  assert.equal(states[1]?.status, 'failed');
  assert.equal(states[1]?.message, 'OAuth down');

  coordinator.clear();
  assert.equal(states.at(-1), null);
  assert.deepEqual(cancelled, []);
});

test('LoginPanel renders PKCE without empty code, copy feedback, and dismiss on terminal states', async () => {
  setLocale('zh-CN');
  const copied = [];
  let dismissed = 0;
  const driver = createHookDriver();

  const pkceTree = driver.mount(() =>
    React.createElement(LoginPanel, {
      state: {
        providerId: 'pkce-sub',
        sessionId: 's-pkce',
        userCode: '',
        verificationUrl: 'https://auth.example/pkce',
        status: 'pending',
        message: '',
        pending: false,
      },
      onCancel: noop,
      onCopy: (txt) => copied.push(txt),
    }),
  );
  assert.equal(findAll(pkceTree.tree, (n) => n.props?.['data-testid'] === 'provider-login-code').length, 0);
  assert.equal(findAll(pkceTree.tree, (n) => n.props?.['data-testid'] === 'provider-login-url').length, 1);
  pkceTree.unmount();

  const codeDriver = createHookDriver();
  const codeTree = codeDriver.mount(() =>
    React.createElement(LoginPanel, {
      state: {
        providerId: 'nous-oauth',
        sessionId: 's-1',
        userCode: 'ABCD-1234',
        verificationUrl: 'https://auth.example/device',
        status: 'pending',
        message: '',
        pending: false,
      },
      onCancel: noop,
      onCopy: (txt) => copied.push(txt),
    }),
  );
  const copyBtn = findAll(codeTree.tree, (n) => n.props?.['data-testid'] === 'provider-login-copy-code')[0];
  copyBtn.props.onClick();
  codeTree.rerender();
  assert.deepEqual(copied, ['ABCD-1234']);
  const copyBtnAfter = findAll(codeTree.tree, (n) => n.props?.['data-testid'] === 'provider-login-copy-code')[0];
  assert.equal(copyBtnAfter.props.children, t('common.copied'));
  codeTree.unmount();

  for (const status of ['approved', 'failed', 'cancelled']) {
    const termDriver = createHookDriver();
    const termTree = termDriver.mount(() =>
      React.createElement(LoginPanel, {
        state: {
          providerId: 'nous-oauth',
          sessionId: 's-1',
          userCode: 'ABCD-1234',
          verificationUrl: 'https://auth.example/device',
          status,
          message: status === 'failed' ? 'expired' : '',
          pending: false,
        },
        onCancel: noop,
        onDismiss: () => {
          dismissed += 1;
        },
        onCopy: noop,
      }),
    );
    const dismissBtn = findAll(termTree.tree, (n) => n.props?.['data-testid'] === 'provider-login-dismiss')[0];
    assert.ok(dismissBtn, `dismiss button must render on ${status}`);
    dismissBtn.props.onClick();
    termTree.unmount();
  }
  assert.equal(dismissed, 3);
});

test('AddProviderDialog does not lock subscription login buttons after a failed OAuth attempt', async () => {
  setLocale('zh-CN');
  const notifications = [];
  const copied = [];
  const prevWin = globalThis.window;
  globalThis.window = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };

  try {
    const driver = createHookDriver();
    const snap = makeSettingsSnapshot();
    let copyResult = true;
    const actions = makeBaseSettingsActions({
      onStartLogin: async (id) =>
        id === 'nous-oauth'
          ? { ok: false, message: 'start rejected' }
          : { ok: true, sessionId: 'sid-ok', userCode: 'XYZ', verificationUrl: 'https://auth.example' },
      onPollLogin: async () => ({ status: 'approved' }),
      onCopy: async (text) => {
        copied.push(text);
        return copyResult;
      },
      onNotify: (msg) => notifications.push(msg),
    });

    const mounted = driver.mount(() =>
      React.createElement(AddProviderDialog, {
        open: true,
        onClose: noop,
        bots: snap.bots,
        defaultProfile: 'default',
        snapshot: snap,
        actions,
        editing: null,
        defaultTab: 'subscription',
      }),
    );

    // External CLI copy button notifies
    const cliCopyBtn = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'provider-sub-copy-qwen-cli')[0];
    cliCopyBtn.props.onClick();
    await Promise.resolve();
    assert.deepEqual(copied, ['hermes auth login qwen']);
    assert.ok(notifications.includes(t('toast.copied')));

    // Fail login on nous-oauth -> LoginPanel shows failed, other provider button stays ENABLED
    const nousBtn = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'provider-sub-login-nous-oauth')[0];
    nousBtn.props.onClick();
    await Promise.resolve();
    await Promise.resolve();
    mounted.rerender();

    const statusNode = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'provider-login-status')[0];
    assert.ok(statusNode);
    const codexBtnAfterFail = findAll(
      mounted.tree,
      (n) => n.props?.['data-testid'] === 'provider-sub-login-openai-codex',
    )[0];
    assert.equal(codexBtnAfterFail.props.disabled, false, 'terminal failed login must not lock other login buttons');

    // Dismiss error panel cleanly
    const dismissBtn = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'provider-login-dismiss')[0];
    dismissBtn.props.onClick();
    mounted.rerender();
    assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'provider-login-panel').length, 0);

    // Start openai-codex device flow and exercise LoginPanel onCopy(false/true) + onCancel
    const codexBtn2 = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'provider-sub-login-openai-codex')[0];
    codexBtn2.props.onClick();
    await Promise.resolve();
    mounted.rerender();
    const copyCodeBtn = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'provider-login-copy-code')[0];
    if (copyCodeBtn) {
      copyResult = false;
      copyCodeBtn.props.onClick();
      await Promise.resolve();
      copyResult = true;
      copyCodeBtn.props.onClick();
      await Promise.resolve();
    }

    mounted.unmount();
  } finally {
    globalThis.window = prevWin;
  }
});

test('CronJobDetailPanel cancel run button works with sessionId-only or admissionId-only and MobileAutomationScreen edit closes overlay', async () => {
  setLocale('zh-CN');
  const job = {
    jobId: 'job-1',
    name: 'Job 1',
    profile: 'default',
    schedule: '0 9 * * *',
    promptPreview: 'p',
    promptFull: 'p',
    enabled: true,
    status: 'active',
    skill: null,
    skills: [],
    model: null,
    provider: null,
    deliver: 'origin',
    repeat: null,
    continuity: false,
    workdir: null,
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    lastFireError: null,
    lastDeliveryError: null,
    pausedAt: null,
    pausedReason: null,
    noAgent: false,
    attachToSession: false,
    script: null,
    monitorScript: null,
  };

  for (const partialIds of [{ sessionId: 's-only' }, { admissionId: 'a-only' }]) {
    const dDriver = createHookDriver();
    const mounted = dDriver.mount(() =>
      React.createElement(CronJobDetailPanel, {
        job,
        onClose: noop,
        onTogglePause: asyncTrue,
        onDelete: asyncTrue,
        onRunNow: asyncTrue,
        onCancelRun: asyncTrue,
        onCopyText: async () => true,
        onNotify: noop,
        runState: {
          jobId: 'job-1',
          phase: 'running',
          requestId: 'r1',
          startedAtMs: 1,
          updatedAtMs: 2,
          ...partialIds,
        },
      }),
    );
    assert.equal(findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'cron-detail-cancel-run-btn').length, 1);
    mounted.unmount();
  }

  // MobileAutomationScreen edit overlay closes on ok:true and stays open on ok:false
  let updateResult = { ok: false, message: 'err' };
  const overlayHistory = [];
  const mDriver = createHookDriver();
  const mSnap = {
    isOpen: true,
    activeTab: 'jobs',
    gatewayConnected: true,
    profileFilter: 'all',
    profiles: [{ id: 'default', displayName: 'Default' }],
    jobsState: { status: 'ready', data: [job] },
    blueprintsState: { status: 'ready', data: BUILTIN_BLUEPRINTS },
    runStatesByJobId: {},
    pendingJobIds: [],
  };
  const mActions = {
    onClose: noop,
    onSelectGateway: noop,
    onOpenGatewaySettings: noop,
    onRefresh: noop,
    onCreateJob: asyncTrue,
    onUpdateJob: async () => updateResult,
    onTogglePauseJob: asyncTrue,
    onDeleteJob: asyncTrue,
    onRunJobNow: asyncTrue,
    onPrefillChatCommand: noop,
    onCopyText: async () => true,
    onNotify: noop,
  };
  const mob = mDriver.mount(() =>
    React.createElement(MobileAutomationScreen, {
      snapshot: mSnap,
      actions: mActions,
      overlay: { kind: 'edit', jobKey: 'default::job-1' },
      onChangeOverlay: (next) => overlayHistory.push(next),
      onOpenSettingsGateway: noop,
    }),
  );

  const form = findAll(mob.tree, (n) => n.type === 'form')[0];
  await form.props.onSubmit({ preventDefault: noop });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(overlayHistory, []);

  updateResult = { ok: true };
  await form.props.onSubmit({ preventDefault: noop });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(overlayHistory, [null]);
  mob.unmount();
});

test('MobileSettingsPage rename & delete project check selected scoped gateway instead of primary snapshot.gateway', async () => {
  setLocale('zh-CN');
  const updated = [];
  const deleted = [];
  const driver = createHookDriver();

  const makeScopedSnap = (selectedConnected) =>
    makeSettingsSnapshot({
      selectedGatewayId: 'gw-2',
      gateways: [
        { id: 'gw-1', name: 'Primary', url: 'http://127.0.0.1:9119', enabled: true, status: 'disconnected', isDefault: true, profileName: 'default' },
        { id: 'gw-2', name: 'Secondary', url: 'http://127.0.0.1:9120', enabled: true, status: selectedConnected ? 'connected' : 'disconnected', isDefault: false, profileName: 'default' },
      ],
      gateway: {
        url: 'http://127.0.0.1:9119',
        username: 'admin',
        hasStoredPassword: true,
        profileName: 'default',
        status: 'disconnected',
        latencyMs: 0,
        test: { state: 'idle' },
      },
      projects: {
        status: 'ready',
        data: [{ id: 'p-gw2', name: 'Proj Two', slug: 'p2', path: '/ws/p2', archived: false }],
      },
    });

  let currentSnap = makeScopedSnap(true);
  const actions = makeBaseSettingsActions({
    onUpdateProject: async (id, patch) => {
      updated.push([id, patch]);
      return { ok: true };
    },
    onDeleteProject: async (id) => {
      deleted.push(id);
      return { ok: true };
    },
  });

  const mounted = driver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'projects',
      appearancePref: 'dark',
      snapshot: currentSnap,
      onClose: noop,
      onSelectSubpage: noop,
      onSetAppearancePreference: noop,
      settingsActions: actions,
    }),
  );

  findAll(mounted.tree, (n) => n.props?.['data-mobile-project-rename'] === 'p-gw2')[0].props.onClick();
  mounted.rerender();
  findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'mobile-project-rename-input')[0].props.onChange({
    currentTarget: { value: 'Proj Two Renamed' },
  });
  mounted.rerender();
  await findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'mobile-project-rename-confirm')[0].props.onClick();
  mounted.rerender();
  assert.deepEqual(updated, [['p-gw2', { name: 'Proj Two Renamed' }]]);

  findAll(mounted.tree, (n) => n.props?.['aria-label'] === t('mobile.settings.projectsDelete'))[0].props.onClick();
  mounted.rerender();
  const confirmAlert = findAll(mounted.tree, (n) => n.props?.['data-testid'] === 'mobile-project-delete-confirm')[0];
  assert.ok(confirmAlert);
  const confirmBtn = findAll(mounted.tree, (n) => n.props?.children === t('common.confirm'))[0];
  await confirmBtn.props.onClick();
  assert.deepEqual(deleted, ['p-gw2']);

  // When selected scoped gateway is disconnected, GatewayScopeGuard blocks projects list even if primary is connected
  currentSnap = {
    ...makeScopedSnap(false),
    gateway: { ...makeScopedSnap(false).gateway, status: 'connected' },
  };
  mounted.rerender();
  assert.equal(findAll(mounted.tree, (n) => n.props?.['data-mobile-project-rename'] === 'p-gw2').length, 0);

  // Single-gateway disconnected snapshot renders offline EmptyState instead of project actions
  currentSnap = makeSettingsSnapshot({
    gateways: undefined,
    selectedGatewayId: undefined,
    gateway: { ...makeSettingsSnapshot().gateway, status: 'disconnected' },
    projects: {
      status: 'ready',
      data: [{ id: 'p-single', name: 'Proj Single', slug: 'p1', path: '/ws/p1', archived: false }],
    },
  });
  mounted.rerender();
  assert.equal(findAll(mounted.tree, (n) => n.props?.['data-mobile-project-rename'] === 'p-single').length, 0);
  assert.ok(findAll(mounted.tree, (n) => n.props?.children === t('settings.projectsOfflineHint')).length >= 1);
  // Guard branch when projectBusy === true on concurrent rename / delete submits
  let resolveRenameBusy;
  let resolveDeleteBusy;
  const busySnap = makeScopedSnap(true);
  const busyActions = makeBaseSettingsActions({
    onUpdateProject: () => new Promise((r) => { resolveRenameBusy = r; }),
    onDeleteProject: () => new Promise((r) => { resolveDeleteBusy = r; }),
  });
  const mBusy = driver.mount(() =>
    React.createElement(MobileSettingsPage, {
      open: true,
      subpage: 'projects',
      appearancePref: 'dark',
      snapshot: busySnap,
      onClose: noop,
      onSelectSubpage: noop,
      onSetAppearancePreference: noop,
      settingsActions: busyActions,
    }),
  );
  findAll(mBusy.tree, (n) => n.props?.['data-mobile-project-rename'] === 'p-gw2')[0].props.onClick();
  mBusy.rerender();
  findAll(mBusy.tree, (n) => n.props?.['data-testid'] === 'mobile-project-rename-input')[0].props.onChange({
    currentTarget: { value: 'Busy Name' },
  });
  mBusy.rerender();
  const renameConfirmBtn = findAll(mBusy.tree, (n) => n.props?.['data-testid'] === 'mobile-project-rename-confirm')[0];
  const p1 = renameConfirmBtn.props.onClick();
  mBusy.rerender();
  await findAll(mBusy.tree, (n) => n.props?.['data-testid'] === 'mobile-project-rename-confirm')[0].props.onClick();
  resolveRenameBusy({ ok: true });
  await p1;
  mBusy.rerender();

  findAll(mBusy.tree, (n) => n.props?.['aria-label'] === t('mobile.settings.projectsDelete'))[0].props.onClick();
  mBusy.rerender();
  const delConfirmBtn = findAll(mBusy.tree, (n) => n.props?.children === t('common.confirm'))[0];
  const p2 = delConfirmBtn.props.onClick();
  mBusy.rerender();
  await findAll(mBusy.tree, (n) => n.props?.children === t('common.confirm'))[0].props.onClick();
  resolveDeleteBusy({ ok: true });
  await p2;
  mBusy.unmount();

  mounted.unmount();
});

test('PKCE LoginPanel submits callback code & unknown flow renders unsupported notice without login button', async () => {
  setLocale('zh-CN');
  const prevWin = globalThis.window;
  globalThis.window = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };
  try {
    const states = [];
    let submitCalls = 0;
    const coord = createOAuthLoginCoordinator({
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      pollIntervalMs: 5000,
      onStartLogin: async () => ({ ok: true, flow: 'pkce', sessionId: 's-pkce', verificationUrl: 'https://auth.example/pkce' }),
      onPollLogin: async () => ({ status: 'pending' }),
      onSubmitLoginCallback: async (_id, _sid, code) => {
        submitCalls += 1;
        return code === 'bad'
          ? { ok: false, status: 'failed', message: 'Invalid code' }
          : { ok: true, status: 'approved' };
      },
      onCancelLogin: noop,
      onReloadProviders: noop,
      onStateChange: (s) => states.push(s),
    });
    await coord.start('plugin-pkce');
    assert.equal(states.at(-1)?.flow, 'pkce');

    await coord.submitCallback('bad');
    assert.equal(states.at(-1)?.status, 'pending');
    assert.equal(states.at(-1)?.callbackError, 'Invalid code');

    await coord.submitCallback('http://127.0.0.1/cb?code=ok');
    assert.equal(states.at(-1)?.status, 'approved');
    assert.equal(submitCalls, 2);
    coord.dispose();

    const driver = createHookDriver();
    const snap = makeSettingsSnapshot({
      subscriptionCatalog: {
        status: 'ready',
        data: [
          { id: 'future-sub', name: 'Future Flow', flow: 'unknown', loggedIn: false, freeTier: false },
          { id: 'plugin-pkce', name: 'PKCE Plugin', flow: 'pkce', loggedIn: false, freeTier: false },
        ],
      },
    });
    const dlg = driver.mount(() =>
      React.createElement(AddProviderDialog, {
        open: true,
        onClose: noop,
        bots: snap.bots,
        defaultProfile: 'default',
        snapshot: snap,
        actions: makeBaseSettingsActions(),
        editing: null,
        defaultTab: 'subscription',
      }),
    );
    assert.equal(findAll(dlg.tree, (n) => n.props?.['data-testid'] === 'provider-sub-unsupported-future-sub').length, 1);
    assert.equal(findAll(dlg.tree, (n) => n.props?.['data-testid'] === 'provider-sub-login-future-sub').length, 0);
    assert.equal(findAll(dlg.tree, (n) => n.props?.['data-testid'] === 'provider-sub-login-plugin-pkce').length, 1);
    dlg.unmount();

    const pDriver = createHookDriver();
    const pTree = pDriver.mount(() =>
      React.createElement(LoginPanel, {
        state: {
          providerId: 'plugin-pkce',
          sessionId: 's-pkce',
          flow: 'pkce',
          userCode: '',
          verificationUrl: 'https://auth.example/pkce',
          status: 'pending',
          message: '',
          pending: false,
          callbackError: 'Invalid code',
        },
        onCancel: noop,
        onCopy: noop,
        onSubmitCallback: noop,
      }),
    );
    assert.equal(findAll(pTree.tree, (n) => n.props?.['data-testid'] === 'provider-login-callback-input').length, 1);
    assert.equal(findAll(pTree.tree, (n) => n.props?.['data-testid'] === 'provider-login-callback-submit').length, 1);
    assert.equal(findAll(pTree.tree, (n) => n.props?.['data-testid'] === 'provider-login-callback-error').length, 1);
    pTree.unmount();
  } finally {
    globalThis.window = prevWin;
  }
});

test('PKCE approval is terminal even when an earlier poll returns pending later', async () => {
  const pending = Promise.withResolvers();
  const states = [];
  const timers = [];
  const flow = createOAuthLoginCoordinator({
    onStateChange: s => states.push(s), setTimeout: fn => timers.push(fn), clearTimeout: () => timers.pop(),
    onStartLogin: async () => ({ok:true, flow:'pkce',sessionId:'demo'}),
    onSubmitLoginCallback: async () => ({ok:true,status:'approved'}),
    onCancelLogin: async () => {}, onPollLogin: () => pending.promise, onReloadProviders: () => {},
  });
  await flow.start('demo');
  await flow.submitCallback('callback');
  pending.resolve({status:'pending'});
  await pending.promise;
  assert.equal(states.at(-1).status,'approved');
  assert.equal(timers.length,0);
});
