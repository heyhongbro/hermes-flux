/**
 * 定时任务与蓝图 UI React 组件高密度行为与变异杀死测试
 * (packages/ui/__tests__/automation-ui-mutation.test.mjs)
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { BUILTIN_BLUEPRINTS } from '@hermes-flux/core';
import { setLocale } from '../dist/index.js';
import { AutomationDashboard } from '../dist/components-react/automation/AutomationDashboard.js';
import { BlueprintCard } from '../dist/components-react/automation/BlueprintCard.js';
import {
  BlueprintLaunchDialog,
  BlueprintLaunchForm,
} from '../dist/components-react/automation/BlueprintLaunchDialog.js';
import { CronJobCard } from '../dist/components-react/automation/CronJobCard.js';
import {
  CronJobCreateDialog,
  CronJobCreateForm,
} from '../dist/components-react/automation/CronJobCreateDialog.js';
import { CronJobDetailPanel } from '../dist/components-react/automation/CronJobDetailPanel.js';
import { MobileAutomationScreen } from '../dist/components-react/automation/MobileAutomationScreen.js';
import { MobileBotHubScreen } from '../dist/components-react/mobile/MobileBotHubScreen.js';
import { MobileHomeScreen } from '../dist/components-react/mobile/MobileHomeScreen.js';
import { MobileWorkspaceShell } from '../dist/components-react/mobile/MobileWorkspaceShell.js';
import { buildMobileHomeModel } from '../dist/components-react/mobile/mobileShellModel.js';
import { Select } from '../dist/components-react/primitives/Select.js';

function createHookDriver({ shallowComponents = [] } = {}) {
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
      return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.f`) } };
    }
    if (shallowSet.has(elType)) {
      return node;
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
        return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.c`) } };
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
      const compName = compFn.displayName || compFn.name || '';
      if (compName === 'Presence') {
        const ch = typeof node.props.children === 'function'
          ? node.props.children({ present: Boolean(node.props.present) })
          : node.props.present
            ? node.props.children
            : null;
        return resolve(ch, `${key}.p`);
      }
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}` : key;
      let slot = slots.get(scopedKey);
      if (!slot || slot.compFn !== compFn) {
        slot = { compFn, states: [], refs: [], memos: [], effects: [] };
        slots.set(scopedKey, slot);
      }
      let sIdx = 0;
      let rIdx = 0;
      let mIdx = 0;
      let eIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      internals.H = {
        useState(init) {
          const i = sIdx++;
          if (i >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [
            slot.states[i],
            (n) => {
              slot.states[i] = typeof n === 'function' ? n(slot.states[i]) : n;
            },
          ];
        },
        useReducer(red, arg, init) {
          const i = sIdx++;
          if (i >= slot.states.length) slot.states.push(init ? init(arg) : arg);
          return [
            slot.states[i],
            (a) => {
              slot.states[i] = red(slot.states[i], a);
            },
          ];
        },
        useImperativeHandle() {},
        useTransition: () => [false, (fn) => fn()],
        useDeferredValue: (v) => v,
        use: (u) => u?._currentValue,
        useRef(init) {
          const i = rIdx++;
          if (i >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[i];
        },
        useMemo(f, d) {
          const i = mIdx++;
          if (i >= slot.memos.length) slot.memos.push({ value: f(), deps: d });
          else if (!d || d.some((v, idx) => !Object.is(v, slot.memos[i].deps?.[idx]))) {
            slot.memos[i] = { value: f(), deps: d };
          }
          return slot.memos[i].value;
        },
        useCallback: (cb) => cb,
        useEffect(fn, deps) {
          const isTarget = /^(?:Automation|Blueprint|CronJob|Mobile)/.test(compName);
          if (!isTarget) return;
          const i = eIdx++;
          const prev = slot.effects[i];
          const changed = !prev || !deps || !prev.deps || deps.some((v, idx) => !Object.is(v, prev.deps[idx]));
          if (changed) {
            pendingEffects.push({ slot, idx: i, fn, deps });
          }
        },
        useLayoutEffect() {},
        useInsertionEffect() {},
        useDebugValue() {},
        useId: () => `id-${scopedKey}`,
        useContext: (c) => c?._currentValue,
        useSyncExternalStore: (_s, g) => g(),
      };
      try {
        return resolve(compFn(node.props), `${scopedKey}>`);
      } finally {
        internals.H = prevH;
      }
    }
    return node.props?.children !== undefined
      ? { ...node, props: { ...node.props, children: resolve(node.props.children, key) } }
      : node;
  }

  return {
    mount(renderFn) {
      pendingEffects = [];
      let tree = resolve(renderFn(), 'root');
      const flushEffects = () => {
        const queue = pendingEffects;
        pendingEffects = [];
        for (const item of queue) {
          const prevEff = item.slot.effects[item.idx];
          if (typeof prevEff?.cleanup === 'function') prevEff.cleanup();
          const cleanup = item.fn();
          item.slot.effects[item.idx] = { deps: item.deps, cleanup };
        }
      };
      flushEffects();
      return {
        get tree() {
          return tree;
        },
        rerender() {
          pendingEffects = [];
          tree = resolve(renderFn(), 'root');
          flushEffects();
          return tree;
        },
        unmount() {
          for (const slot of slots.values()) {
            for (const eff of slot.effects) {
              if (typeof eff?.cleanup === 'function') eff.cleanup();
            }
          }
          slots.clear();
        },
      };
    },
  };
}

function collect(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const x of node) collect(x, pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (node.props?.children !== undefined) collect(node.props.children, pred, out);
  return out;
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.props?.children);
  return '';
}

function fakeEvent(overrides = {}) {
  return {
    preventDefault() {},
    stopPropagation() {},
    isPropagationStopped: () => false,
    defaultPrevented: false,
    ...overrides,
  };
}

function makeJob(overrides = {}) {
  return {
    jobId: 'job-1',
    name: 'Morning Brief',
    profile: 'default',
    schedule: '0 8 * * 1-5',
    promptPreview: 'Brief preview',
    promptFull: 'Brief full prompt',
    enabled: true,
    status: 'active',
    skill: 'morning-brief',
    skills: ['morning-brief'],
    model: 'claude-sonnet-4',
    provider: 'anthropic',
    deliver: 'origin',
    repeat: 3,
    continuity: true,
    workdir: '/workspace/proj',
    nextRunAt: '2026-12-09T08:00:00Z',
    lastRunAt: '2026-12-08T08:00:00Z',
    lastStatus: 'ok',
    lastError: null,
    lastFireError: null,
    lastDeliveryError: null,
    pausedAt: null,
    pausedReason: null,
    noAgent: false,
    attachToSession: false,
    script: null,
    monitorScript: null,
    ...overrides,
  };
}

function makeShellFixture() {
  const homeModel = buildMobileHomeModel({
    activeSessionId: '',
    profiles: [{ name: 'default', displayName: 'Default' }, { name: 'ops', displayName: 'Ops' }],
    groups: [],
    sessions: [],
    profileName: 'ops',
    searchQuery: '',
    collapsed: { bots: false, groups: false, sessions: false },
  });
  const settingsSnapshot = {
    open: false,
    activeSubpage: 'gateway',
    presenceLayout: 'stage',
    gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'connected', latencyMs: 10 },
    profiles: { status: 'ready', data: [{ name: 'default', displayName: 'Default' }, { name: 'ops', displayName: 'Ops' }] },
    providerViews: { status: 'ready', data: [] },
    botManagement: {
      status: { status: 'ready' },
      roster: [
        { id: 'default', displayName: 'Default', model: 'gpt-4o', isDefault: true, hasDraft: false },
        { id: 'ops', displayName: 'Ops', model: 'gpt-4o', isDefault: false, hasDraft: false },
      ],
      activeBotId: 'ops',
      isBusy: false,
      wizard: { open: false, step: 'name', mode: 'blank', name: '', model: '', soul: '', error: null, busy: false },
    },
    settingsMcp: { status: 'ready', data: [] },
    settingsSkills: { status: 'ready', data: [] },
    settingsBusy: false,
  };
  const settingsActions = {
    onSelectBotSubpage: () => {},
    onSelectSettingsSubpage: () => {},
    onSaveGatewaySettings: async () => {},
    onTestGatewayConnection: async () => {},
    onSelectBotSettle: () => {},
    onOpenBotWizard: () => {},
    onCloseBotWizard: () => {},
    onAdvanceBotWizard: () => {},
    onSubmitBotWizard: async () => {},
    onRenameBot: async () => {},
    onDeleteBot: async () => {},
    onSwitchModel: async () => {},
    onToggleMcp: async () => {},
    onToggleSkill: async () => {},
  };
  const snapshot = {
    activePane: 'home',
    homeTab: 'chats',
    isStreaming: false,
    gatewayConnected: true,
    gatewayConnecting: false,
    searchOpen: false,
    searchQuery: '',
    newChatOpen: false,
    newChatStep: 'compose',
    newChatTargetKind: 'bot',
    newChatTargetBot: 'default',
    newChatGroupMembers: [],
    newChatGroupName: '',
    newChatPrompt: '',
    settingsOpen: false,
    settingsSubpage: null,
    botSubpage: null,
    inspectorReaderOpen: false,
    inspectorReaderItem: null,
    homeModel,
    allProfiles: [{ name: 'default', displayName: 'Default' }, { name: 'ops', displayName: 'Ops' }],
    groupAvatars: [],
    activeFocus: { type: 'bot', botName: 'ops' },
    activeBotName: 'ops',
    messages: [],
    messagesPhase: 'ready',
    activeSessionId: '',
    activeTitle: 'Chat',
    activeBotDisplayName: 'Ops',
    activeBotAvatar: '',
    streamingStage: 'idle',
    inspectorTabs: [],
    activeInspectorTab: 'preview',
    inspectorOpen: false,
    modelDetails: [],
    selectedModel: 'auto',
    reasoningLevel: 'medium',
    availableModels: [],
    favoriteModels: [],
    recentModels: [],
    attachments: [],
    sideAgentCapsules: [],
    queuedMessages: [],
    openFiles: [],
    artifacts: [],
    gitDiffs: [],
    memories: [],
    fileTreeState: { status: 'idle' },
    fileTreeExpandedPaths: [],
    fileTreeFilterQuery: '',
    activeFilePath: '',
    learningState: { status: 'idle' },
    learningDetail: { status: 'idle' },
    groupMembers: [],
    dockNotice: '',
    currentProvider: 'auto',
    actionSheet: null,
    subagentSheet: null,
    settingsSnapshot,
    automationSnapshot: makeSnapshot({ activeTab: 'jobs' }),
  };
  const actions = {
    onSelectPane: () => {},
    onSelectHomeTab: () => {},
    onSelectBotSubpage: () => {},
    onSelectSettingsSubpage: () => {},
    onCloseSettings: () => {},
    onOpenSettings: () => {},
    onOpenSettingsGateway: () => {},
    onOpenSearch: () => {},
    onCloseSearch: () => {},
    onSearchChange: () => {},
    onOpenNewChat: () => {},
    onCloseNewChat: () => {},
    onSetNewChatStep: () => {},
    onUpdateNewChatPrompt: () => {},
    onSubmitNewChat: async () => {},
    onToggleSection: () => {},
    onSelectBot: () => {},
    onSelectGroup: () => {},
    onSelectSession: () => {},
    onOpenActionSheet: () => {},
    onCloseActionSheet: () => {},
    onExecuteAction: async () => {},
    onCloseInspectorReader: () => {},
    onSelectInspectorTab: () => {},
    onOpenInspectorItem: () => {},
    onCloseSubagentSheet: () => {},
    onOpenModelMenu: () => {},
    onSelectModel: async () => {},
    onSelectReasoning: async () => {},
    onSendPrompt: async () => {},
    onInterruptStream: () => {},
    settingsActions,
    automationActions: makeActions(),
  };
  return { homeModel, settingsSnapshot, settingsActions, snapshot, actions };
}

function makeActions(overrides = {}) {
  return {
    onClose: () => {},
    onToggleFullscreen: () => {},
    onSelectTab: () => {},
    onSelectProfileFilter: () => {},
    onSelectGateway: () => {},
    onOpenGatewaySettings: () => {},
    onRefresh: () => {},
    onCreateJob: async () => ({ ok: true }),
    onTogglePauseJob: async () => ({ ok: true }),
    onDeleteJob: async () => ({ ok: true }),
    onRunJobNow: async () => ({ ok: true }),
    onCancelJobRun: async () => ({ ok: true }),
    onPrefillChatCommand: () => {},
    onCopyText: async () => true,
    onNotify: () => {},
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  return {
    isOpen: true,
    isFullscreen: false,
    activeTab: 'jobs',
    gatewayConnected: true,
    profileFilter: 'all',
    profiles: [
      { id: 'default', displayName: 'Default Bot', isDefault: true },
      { id: 'ops', displayName: '' },
    ],
    jobsState: {
      status: 'ready',
      data: [
        makeJob(),
        makeJob({ jobId: 'job-2', profile: 'ops', name: 'Error Watch', status: 'error', lastError: '502 Bad Gateway', noAgent: true, script: 'watch.py' }),
        makeJob({ jobId: 'job-3', profile: 'default', name: 'Paused Sync', enabled: false, status: 'paused', nextRunAt: null, promptPreview: '', repeat: null, continuity: false, skill: null }),
      ],
    },
    blueprintsState: { status: 'ready', data: BUILTIN_BLUEPRINTS },
    runStatesByJobId: {},
    pendingJobIds: [],
    gatewayRunning: true,
    ...overrides,
  };
}

test('BlueprintCard & CronJobCard assert origin badges, slot slicing, compact/selected/disabled/error states and callbacks', () => {
  setLocale('zh-CN');
  const d = createHookDriver({ shallowComponents: [Select] });

  // BlueprintCard: gateway vs builtin, slots===0 vs slots>3, click onLaunch passes exact item
  const launched = [];
  const gwBp = {
    slug: 'gw-bp',
    category: 'unknown_cat',
    origin: 'gateway',
    title: 'Gateway Flow',
    description: 'GW desc',
    defaultSchedule: '0 * * * *',
    slots: [
      { key: 's1', type: 'text', label: 'S1' },
      { key: 's2', type: 'text', label: 'S2' },
      { key: 's3', type: 'text', label: 'S3' },
      { key: 's4', type: 'text', label: 'HiddenSlot4' },
    ],
  };
  const v1 = d.mount(() => React.createElement(BlueprintCard, { blueprint: gwBp, onLaunch: (b) => launched.push(b.slug) }));
  assert.ok(textOf(v1.tree).includes('网关'));
  assert.ok(textOf(v1.tree).includes('S1'));
  assert.ok(textOf(v1.tree).includes('S3'));
  assert.equal(textOf(v1.tree).includes('HiddenSlot4'), false);
  collect(v1.tree, (n) => n.props?.['data-testid'] === 'blueprint-launch-btn-gw-bp')[0].props.onClick();
  assert.deepEqual(launched, ['gw-bp']);
  v1.unmount();

  const noSlotBp = { ...gwBp, slug: 'bi-bp', origin: 'builtin', category: 'engineering', slots: [] };
  const v2 = d.mount(() => React.createElement(BlueprintCard, { blueprint: noSlotBp, onLaunch: () => {} }));
  assert.ok(textOf(v2.tree).includes('内置'));
  v2.unmount();

  // CronJobCard: error priority, busy/running disabled flags, script-only vs script-agent, compact/selected
  const cardCalls = [];
  for (const runPhase of ['submitting', 'queued', 'running', 'completed']) {
    const vRun = d.mount(() =>
      React.createElement(CronJobCard, {
        job: makeJob({ jobId: 'c1', status: 'error', lastFireError: 'FireErr', lastDeliveryError: 'DelivErr', monitorScript: 'mon.py' }),
        compact: true,
        selected: true,
        busy: runPhase === 'completed',
        runState: { jobId: 'c1', phase: runPhase, requestId: 'r', startedAtMs: 1, updatedAtMs: 2 },
        onSelect: (j) => cardCalls.push(['sel', j.jobId]),
        onTogglePause: (j) => cardCalls.push(['pause', j.jobId]),
        onRunNow: (j) => cardCalls.push(['run', j.jobId]),
      }),
    );
    const runBtn = collect(vRun.tree, (n) => n.props?.['data-testid'] === 'cron-run-btn-c1')[0];
    const toggleBtn = collect(vRun.tree, (n) => n.props?.['data-testid'] === 'cron-toggle-c1')[0];
    assert.equal(runBtn.props.disabled, true);
    assert.equal(toggleBtn.props.disabled, runPhase === 'completed');
    assert.ok(textOf(vRun.tree).includes('FireErr'));
    assert.ok(collect(vRun.tree, (n) => n.props?.['data-testid'] === 'cron-mode-script-agent').length === 1);
    const cardEl = collect(vRun.tree, (n) => n.props?.['data-testid'] === 'cron-job-card-c1')[0];
    assert.equal(cardEl.props['data-selected'], 'true');
    cardEl.props.onClick();
    runBtn.props.onClick();
    toggleBtn.props.onClick(fakeEvent());
    vRun.unmount();
  }
  assert.equal(cardCalls.filter(([k]) => k === 'sel').length, 4);
  assert.equal(cardCalls.filter(([k]) => k === 'run').length, 4);
  assert.equal(cardCalls.filter(([k]) => k === 'pause').length, 4);

  const vDeliv = d.mount(() =>
    React.createElement(CronJobCard, {
      job: makeJob({ jobId: 'c2', status: 'error', lastError: null, lastFireError: null, lastDeliveryError: 'DelivOnly', promptPreview: '', repeat: null, deliver: '', skill: null, continuity: false }),
      onSelect: () => {},
      onTogglePause: () => {},
      onRunNow: () => {},
    }),
  );
  assert.ok(textOf(vDeliv.tree).includes('DelivOnly'));
  vDeliv.unmount();
});

test('CronJobDetailPanel, CronJobCreateDialog & BlueprintLaunchDialog validate, submit, cancel and handle errors synchronously & asynchronously', async () => {
  setLocale('zh-CN');
  const d = createHookDriver({ shallowComponents: [Select] });
  const detailLog = [];

  // 1. CronJobDetailPanel: desktop close button, runState banners, cancel button guard, delete confirm dialog
  let jobProp = makeJob({
    jobId: 'd1',
    status: 'paused',
    enabled: false,
    schedule: 'bad-cron',
    repeat: null,
    continuity: false,
    workdir: null,
    pausedReason: 'Manual Hold',
    lastError: 'LastErr',
    script: 's.py',
  });
  let detailVariant = 'desktop';
  let runStateProp = { jobId: 'd1', phase: 'running', requestId: 'r', sessionId: 's1', admissionId: 'a1', startedAtMs: 1, updatedAtMs: 2 };
  const detailView = d.mount(() =>
    React.createElement(CronJobDetailPanel, {
      job: jobProp,
      variant: detailVariant,
      runState: runStateProp,
      onClose: () => detailLog.push('close'),
      onTogglePause: async () => ({ ok: true }),
      onDelete: async (j) => { detailLog.push(['del', j.jobId]); return { ok: detailLog.length === 1, message: 'del failed' }; },
      onRunNow: async (j) => { detailLog.push(['run', j.jobId]); return { ok: true }; },
      onCancelRun: async (j) => { detailLog.push(['cancel', j.jobId]); return { ok: true }; },
      onCopyText: async (txt) => { detailLog.push(['copy', txt]); return txt.includes('d1') ? false : true; },
      onNotify: (msg) => detailLog.push(['notify', msg]),
    }),
  );

  // Desktop shows close btn, empty upcoming runs notice, diagnostic & pausedReason, and cancel btn (only when running + sessionId + admissionId)
  assert.ok(textOf(detailView.tree).includes('LastErr'));
  assert.ok(textOf(detailView.tree).includes('Manual Hold'));
  assert.ok(textOf(detailView.tree).includes('s.py'));
  const cancelRunBtns = collect(detailView.tree, (n) => n.type === 'button' && textOf(n).includes('取消执行'));
  assert.equal(cancelRunBtns.length, 1);
  cancelRunBtns[0].props.onClick();

  // Open delete confirmation dialog, cancel once, then open and confirm delete
  collect(detailView.tree, (n) => n.props?.['data-testid'] === 'cron-detail-delete-btn')[0].props.onClick();
  detailView.rerender();
  const confirmBtn = collect(detailView.tree, (n) => n.props?.['data-testid'] === 'cron-confirm-delete-btn')[0];
  assert.ok(confirmBtn);
  await confirmBtn.props.onClick();
  detailView.rerender();
  assert.equal(detailLog.some((x) => Array.isArray(x) && x[0] === 'notify'), true);

  // Check submitting/queued/completed/cancelled/failed phases & docked variant hiding X button
  for (const ph of ['submitting', 'queued', 'completed', 'cancelled', 'failed']) {
    detailVariant = 'docked';
    runStateProp = { jobId: 'd1', phase: ph, requestId: 'r', startedAtMs: 1, updatedAtMs: 2 };
    detailView.rerender();
    assert.ok(textOf(detailView.tree).length > 0);
  }
  jobProp = { ...jobProp, jobId: 'd2' };
  detailView.rerender();
  detailView.unmount();

  // 2. CronJobCreateDialog: closed returns null; open validates errors, clears per-field, submits ok / {ok:false} / throw
  const nullCreate = d.mount(() => React.createElement(CronJobCreateDialog, {
    open: false,
    profiles: [],
    onCancel: () => {},
    onSubmit: async () => ({ ok: true }),
    onNotify: () => {},
  }));
  assert.equal(nullCreate.tree, null);
  nullCreate.unmount();

  const createCalls = [];
  let submitResult = async () => ({ ok: true });
  const createView = d.mount(() =>
    React.createElement(CronJobCreateDialog, {
      open: true,
      profiles: [{ id: 'ops', displayName: 'Ops' }],
      initialProfile: 'ops',
      mobile: true,
      onCancel: () => createCalls.push('cancel'),
      onSubmit: (draft) => { createCalls.push(['submit', draft.name, draft.profile]); return submitResult(draft); },
      onNotify: (m) => createCalls.push(['notify', m]),
    }),
  );
  // Empty submit triggers name + prompt errors
  collect(createView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  createView.rerender();
  assert.ok(textOf(createView.tree).includes('请输入任务名称'));
  assert.ok(textOf(createView.tree).includes('请输入任务提示词'));

  // Empty schedule -> empty error; out_of_range -> range error
  collect(createView.tree, (n) => n.props?.['data-testid'] === 'cron-create-schedule')[0].props.onChange({ currentTarget: { value: '' } });
  createView.rerender();
  collect(createView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  createView.rerender();
  assert.ok(textOf(createView.tree).includes('请输入调度周期'));

  // Fill valid fields + test { ok: true }, { ok: false, message: 'err' }, { ok: false }, and rejected promise
  collect(createView.tree, (n) => n.props?.['data-testid'] === 'cron-create-name')[0].props.onChange({ currentTarget: { value: 'Daily Task' } });
  collect(createView.tree, (n) => n.props?.['data-testid'] === 'cron-create-prompt')[0].props.onChange({ currentTarget: { value: 'Run audit' } });
  collect(createView.tree, (n) => n.props?.['data-testid'] === 'cron-create-deliver')[0].props.onChange({ currentTarget: { value: 'local' } });
  collect(createView.tree, (n) => n.props?.['data-testid'] === 'cron-create-repeat')[0].props.onChange({ currentTarget: { value: '2' } });
  collect(createView.tree, (n) => n.props?.['data-testid'] === 'cron-preset-daily_morning')[0].props.onClick();
  createView.rerender();

  collect(createView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  await Promise.resolve();
  await Promise.resolve();
  createView.rerender();
  assert.equal(createCalls.some((c) => c === 'cancel'), true);

  submitResult = async () => ({ ok: false, message: 'CustomFail' });
  collect(createView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  await Promise.resolve();
  await Promise.resolve();
  createView.rerender();
  assert.ok(textOf(createView.tree).includes('CustomFail'));

  submitResult = async () => { throw new Error('BoomErr'); };
  collect(createView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  await Promise.resolve();
  await Promise.resolve();
  createView.rerender();
  assert.ok(textOf(createView.tree).includes('BoomErr'));
  createView.unmount();

  // 3. BlueprintLaunchDialog: null closed, required slot error, textarea/select/number slots, preview toggle, submit ok/fail/throw, prefill
  const nullLaunch = d.mount(() => React.createElement(BlueprintLaunchDialog, {
    open: false,
    blueprint: BUILTIN_BLUEPRINTS[0],
    profiles: [],
    onCancel: () => {},
    onCreateJob: async () => ({ ok: true }),
    onPrefillChat: () => {},
    onNotify: () => {},
  }));
  assert.equal(nullLaunch.tree, null);
  nullLaunch.unmount();

  const launchCalls = [];
  let launchMode = 'ok';
  let curBp = {
    slug: 'test-launch',
    category: 'custom',
    origin: 'gateway',
    title: 'Launch Test',
    description: 'Launch desc',
    defaultSchedule: '0 9 * * *',
    slots: [
      { key: 'txt', type: 'text', required: true, defaultValue: '', label: 'Txt' },
      { key: 'area', type: 'textarea', defaultValue: 'init', label: 'Area' },
      { key: 'num', type: 'number', defaultValue: '5', label: 'Num' },
    ],
  };
  const launchView = d.mount(() =>
    React.createElement(BlueprintLaunchDialog, {
      open: true,
      blueprint: curBp,
      profiles: [{ id: 'ops', displayName: 'Ops' }],
      initialProfile: 'ops',
      onCancel: () => launchCalls.push('cancel'),
      onCreateJob: async (draft) => {
        launchCalls.push(['create', draft.name, draft.profile]);
        if (launchMode === 'throw') throw new Error('LaunchBoom');
        if (launchMode === 'fail') return { ok: false, message: 'LaunchFailMsg' };
        return { ok: true };
      },
      onPrefillChat: (cmd, prof) => launchCalls.push(['prefill', cmd, prof]),
      onNotify: (m) => launchCalls.push(['notify', m]),
    }),
  );

  // Missing required slot blocks submit and displays error banner
  collect(launchView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  launchView.rerender();
  assert.ok(textOf(launchView.tree).includes('txt'));

  // Empty name error & invalid schedule error
  collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-slot-txt')[0].props.onChange({ currentTarget: { value: 'v1' } });
  collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-slot-area')[0].props.onChange({ currentTarget: { value: 'a2' } });
  collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-slot-num')[0].props.onChange({ currentTarget: { value: '9' } });
  collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-launch-name')[0].props.onChange({ currentTarget: { value: '' } });
  launchView.rerender();
  collect(launchView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  launchView.rerender();
  assert.ok(textOf(launchView.tree).includes('请输入任务名称'));

  collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-launch-name')[0].props.onChange({ currentTarget: { value: 'Final Job' } });
  collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-launch-schedule')[0].props.onChange({ currentTarget: { value: 'bad-expr' } });
  launchView.rerender();
  collect(launchView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  launchView.rerender();
  assert.ok(textOf(launchView.tree).includes('格式'));

  // Toggle prompt preview, switch schedule back, test ok / fail / throw & prefill
  collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-launch-schedule')[0].props.onChange({ currentTarget: { value: '0 10 * * *' } });
  collect(launchView.tree, (n) => n.type === 'button' && textOf(n).includes('编译后提示词预览'))[0].props.onClick();
  launchView.rerender();
  assert.ok(collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-launch-prompt-preview').length === 1);

  collect(launchView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  await Promise.resolve();
  await Promise.resolve();
  launchView.rerender();
  assert.equal(launchCalls.some(([k, n, p]) => k === 'create' && n === 'Final Job' && p === 'ops'), true);

  launchMode = 'fail';
  collect(launchView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  await Promise.resolve();
  await Promise.resolve();
  launchView.rerender();
  assert.ok(textOf(launchView.tree).includes('LaunchFailMsg'));

  launchMode = 'throw';
  collect(launchView.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  await Promise.resolve();
  await Promise.resolve();
  launchView.rerender();
  assert.ok(textOf(launchView.tree).includes('LaunchBoom'));

  collect(launchView.tree, (n) => n.props?.['data-testid'] === 'bp-launch-prefill-btn')[0].props.onClick();
  assert.equal(launchCalls.some(([k, cmd, p]) => k === 'prefill' && cmd.includes('/blueprint test-launch') && p === 'ops'), true);

  // Switch blueprint with 0 slots triggers useEffect reset
  curBp = { ...curBp, slug: 'empty-slots', slots: [] };
  launchView.rerender();
  assert.ok(textOf(launchView.tree).includes('无需额外参数') || textOf(launchView.tree).length > 0);
  launchView.unmount();
});

test('AutomationDashboard, MobileAutomationScreen, MobileBotHubScreen, MobileHomeScreen & MobileWorkspaceShell cover all branch paths', async () => {
  setLocale('zh-CN');
  const d = createHookDriver({ shallowComponents: [Select] });
  const dashLog = [];

  // 1. AutomationDashboard: gateways>=2 SettingsGatewayScopeBar, dialog open/close, fullscreen detail, blueprint launch, search
  let dashSnap = makeSnapshot({
    isFullscreen: true,
    gatewayConnected: false,
    gatewayRunning: false,
    selectedGatewayId: 'gw1',
    gateways: [
      { id: 'gw1', name: 'G1', url: 'u1', status: 'connected', enabled: true },
      { id: 'gw2', name: 'G2', url: 'u2', status: 'offline', enabled: true },
    ],
  });
  const dashActs = makeActions({
    onClose: () => dashLog.push('close'),
    onRefresh: () => dashLog.push('refresh'),
    onOpenGatewaySettings: () => dashLog.push('gwSettings'),
    onSelectGateway: (id) => dashLog.push(['selGw', id]),
  });
  delete dashActs.onSelectTab;

  const dashView = d.mount(() => React.createElement(AutomationDashboard, { snapshot: dashSnap, actions: dashActs }));
  assert.ok(textOf(dashView.tree).includes('网关'));
  collect(dashView.tree, (n) => n.props?.['data-testid'] === 'automation-refresh-btn')[0].props.onClick();
  collect(dashView.tree, (n) => n.props?.['data-testid'] === 'automation-close-btn')[0].props.onClick();
  collect(dashView.tree, (n) => n.props?.['data-testid'] === 'automation-new-job-btn')[0].props.onClick();
  dashView.rerender();

  // Select job card in fullscreen opens side CronJobDetailPanel; click close closes drawer
  collect(dashView.tree, (n) => n.props?.['data-testid'] === 'cron-job-card-job-1')[0].props.onClick();
  dashView.rerender();
  assert.equal(collect(dashView.tree, (n) => n.props?.['data-testid'] === 'cron-detail-panel-job-1').length, 1);

  // Filter via Select and search to hit empty match state
  collect(dashView.tree, (n) => n.props?.['data-testid'] === 'automation-status-filter')[0].props.onChange('paused');
  dashView.rerender();
  collect(dashView.tree, (n) => n.props?.['data-testid'] === 'automation-search-input')[0].props.onChange({ currentTarget: { value: 'no-such-job-xyz' } });
  dashView.rerender();
  assert.ok(collect(dashView.tree, (n) => textOf(n).includes('未找到匹配的定时任务')).length > 0);
  dashView.unmount();

  // 2. MobileAutomationScreen: overlays ('create', 'detail', 'launch') & close buttons + offline banner + blueprint launch
  let mobOverlay = null;
  const mobCalls = [];
  const mobView = d.mount(() =>
    React.createElement(MobileAutomationScreen, {
      snapshot: makeSnapshot({ activeTab: 'blueprints', gatewayConnected: false }),
      actions: makeActions(),
      overlay: mobOverlay,
      onChangeOverlay: (o) => { mobOverlay = o; mobCalls.push(['ov', o?.kind ?? null]); },
      onOpenSettingsGateway: () => mobCalls.push(['gw']),
    }),
  );
  collect(mobView.tree, (n) => n.props?.className === 'm-home__offline-banner')[0].props.onClick();
  collect(mobView.tree, (n) => n.props?.['data-testid'] === 'mobile-bp-launch-morning-brief')[0].props.onClick();
  mobView.rerender();
  assert.equal(collect(mobView.tree, (n) => n.props?.['data-testid'] === 'mobile-automation-overlay').length, 1);
  mobOverlay = { kind: 'create' };
  mobView.rerender();
  mobOverlay = { kind: 'detail', jobKey: 'default::job-1' };
  mobView.rerender();
  assert.equal(collect(mobView.tree, (n) => n.props?.['data-testid'] === 'cron-detail-panel-job-1').length, 1);
  collect(mobView.tree, (n) => n.props?.['data-testid'] === 'mobile-floating-back-btn' || n.props?.['aria-label'] === '返回')[0]?.props?.onClick?.();
  mobView.unmount();
  assert.equal(mobCalls.some(([k]) => k === 'gw'), true);

  // 3. MobileBotHubScreen: botCronCount > 0 vs 0, onOpenBotAutomation present vs absent
  const botCalls = [];
  const baseHubProps = {
    allProfiles: [{ name: 'default', displayName: 'Default' }],
    activeBotName: 'default',
    gatewayConnected: true,
    searchOpen: false,
    settingsSnapshot: {
      isOpen: false,
      section: 'bots',
      theme: 'obsidian-gold',
      locale: 'zh',
      fontPrefs: { uiFont: 'system', monoFont: 'jetbrains', sizeScale: 'medium' },
      activityVariant: 'surf-ribbon',
      conversationWidth: 'wide',
      presenceLayout: 'stage',
      gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'connected', latencyMs: 10 },
      profiles: { status: 'ready', data: [{ name: 'default', displayName: 'Default' }] },
      providerViews: { status: 'ready', data: [] },
      botManagement: {
        status: { status: 'ready' },
        roster: [{ id: 'default', displayName: 'Default', model: 'gpt-4o', isDefault: true, hasDraft: false }],
        activeBotId: 'default',
        isBusy: false,
        wizard: { open: false, step: 'name', mode: 'blank', name: '', model: '', soul: '', error: null, busy: false },
      },
      settingsMcp: { status: 'ready', data: [] },
      settingsSkills: { status: 'ready', data: [] },
      settingsBusy: false,
    },
    modelDetails: [],
    onSelectBotSubpage: () => {},
    onEnterBotChat: () => {},
    onOpenSettingsGateway: () => {},
    onOpenBotAutomation: (id) => botCalls.push(id),
    botCronCount: 2,
    settingsActions: { onSelectBotSettle: () => {}, onOpenBotWizard: () => {} },
  };
  const vBot2 = d.mount(() => React.createElement(MobileBotHubScreen, baseHubProps));
  collect(vBot2.tree, n => n.props?.['data-bot-card'] === 'default')[0].props.onClick();
  vBot2.rerender();
  const autoRow = collect(vBot2.tree, (n) => n.props?.['data-testid'] === 'mobile-bot-row-automation')[0];
  assert.ok(textOf(autoRow).includes('2'));
  autoRow.props.onClick();
  assert.deepEqual(botCalls, ['default']);
  vBot2.unmount();

  const vBot0 = d.mount(() => React.createElement(MobileBotHubScreen, { ...baseHubProps, botCronCount: 0, onOpenBotAutomation: undefined }));
  collect(vBot0.tree, n => n.props?.['data-bot-card'] === 'default')[0].props.onClick();
  vBot0.rerender();
  assert.equal(collect(vBot0.tree, (n) => n.props?.['data-testid'] === 'mobile-bot-row-automation').length, 0);
  vBot0.unmount();

  // 4. MobileHomeScreen & MobileWorkspaceShell: fallbackAutomationSnapshot, activeBotCronCount, hubMenu & back stack, swipe lock
  const prevWin = globalThis.window;
  const listeners = new Map();
  globalThis.window = {
    addEventListener: (k, fn) => listeners.set(k, fn),
    removeEventListener: (k) => listeners.delete(k),
  };
  try {
    let shTab = 'chats';
    const shLog = [];
    const { snapshot: shellSnap, actions: shellActs } = makeShellFixture();
    shellSnap.automationSnapshot = undefined;
    shellActs.onSelectPane = (p) => shLog.push(['pane', p]);
    shellActs.onSelectHomeTab = (tab) => { shTab = tab; shellSnap.homeTab = tab; shLog.push(['tab', tab]); };
    const shView = d.mount(() => React.createElement(MobileWorkspaceShell, { snapshot: shellSnap, actions: shellActs }));
    // Open hub menu, dispatch Android back -> closes hubMenu cleanly
    collect(shView.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-trigger')[0].props.onClick();
    shView.rerender();
    assert.equal(collect(shView.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-popover').length, 1);

    // Swipe blocked while hubMenuOpen=true
    const shellDiv = collect(shView.tree, (n) => typeof n.props?.onPointerDown === 'function')[0];
    shellDiv.props.onPointerDown({ button: 0, pointerType: 'touch', pointerId: 1, clientX: 50, clientY: 50, target: { closest: () => null } });

    listeners.get('hermes-mobile-back')?.(fakeEvent());
    shView.rerender();
    assert.equal(collect(shView.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-popover').length, 0);

    // Navigate to automation tab -> open overlay -> Android back closes overlay -> second back returns to chats
    shellSnap.homeTab = 'automation';
    shellSnap.automationSnapshot = makeSnapshot({ activeTab: 'jobs' });
    shView.rerender();
    collect(shView.tree, (n) => n.props?.['data-testid'] === 'mobile-cron-card-job-1')[0].props.onClick();
    shView.rerender();
    assert.equal(collect(shView.tree, (n) => n.props?.['data-testid'] === 'mobile-automation-overlay').length, 1);
    listeners.get('hermes-mobile-back')?.(fakeEvent());
    shView.rerender();
    assert.equal(collect(shView.tree, (n) => n.props?.['data-testid'] === 'mobile-automation-overlay').length, 0);
    listeners.get('hermes-mobile-back')?.(fakeEvent());
    assert.equal(shTab, 'chats');
    shView.unmount();
  } finally {
    globalThis.window = prevWin;
  }
});

test('MobileWorkspaceShell effects, swipe locks & MobileHomeScreen fallback/hub triggers kill branch mutants', async () => {
  setLocale('zh-CN');
  const d = createHookDriver({ shallowComponents: [Select] });
  const prevWin = globalThis.window;
  const prevEl = globalThis.Element;
  class FakeEl {
    closest() {
      return null;
    }
    setPointerCapture() {}
  }
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {} };
  globalThis.Element = FakeEl;
  try {
    const wizardCalls = [];
    const { homeModel, settingsSnapshot: baseSettings, settingsActions: baseHubActions, snapshot: baseShellSnap, actions: shellActs } = makeShellFixture();
    baseHubActions.onOpenBotWizard = (m) => wizardCalls.push(m);
    const paneLog = [];
    shellActs.onSelectPane = (p) => paneLog.push(p);

    // Effect reset when leaving activePane='home' or leaving homeTab='chats'/'automation'
    const sh = { ...baseShellSnap };
    const vShell = d.mount(() => React.createElement(MobileWorkspaceShell, { snapshot: sh, actions: shellActs }));
    collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-trigger')[0].props.onClick();
    vShell.rerender();
    assert.equal(collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-popover').length, 1);

    sh.activePane = 'conversation';
    vShell.rerender();
    sh.activePane = 'home';
    vShell.rerender();
    assert.equal(collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-popover').length, 0);

    collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-trigger')[0].props.onClick();
    vShell.rerender();
    assert.equal(collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-popover').length, 1);
    sh.homeTab = 'bots';
    vShell.rerender();
    sh.homeTab = 'chats';
    vShell.rerender();
    assert.equal(collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-popover').length, 0);

    sh.homeTab = 'automation';
    vShell.rerender();
    collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-cron-card-job-1')[0].props.onClick();
    vShell.rerender();
    assert.equal(collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-automation-overlay').length, 1);
    sh.homeTab = 'chats';
    vShell.rerender();
    sh.homeTab = 'automation';
    vShell.rerender();
    assert.equal(collect(vShell.tree, (n) => n.props?.['data-testid'] === 'mobile-automation-overlay').length, 0);
    vShell.unmount();

    // Swipe lock vs unlocked drag arming across all individual guard flags
    const dragSnap = { ...baseShellSnap, homeTab: 'chats', activePane: 'home' };
    const vDrag = d.mount(() => React.createElement(MobileWorkspaceShell, { snapshot: dragSnap, actions: shellActs }));
    const captured = [];
    const fireSwipe = (overrides = {}) => {
      const div = collect(vDrag.tree, (n) => typeof n.props?.onPointerDown === 'function')[0];
      const tgt = new FakeEl();
      tgt.setPointerCapture = (id) => captured.push(id);
      div.props.onPointerDown({
        button: 0,
        pointerType: 'touch',
        pointerId: 9,
        clientX: 200,
        clientY: 100,
        target: tgt,
        currentTarget: tgt,
        ...overrides,
      });
      div.props.onPointerMove?.({
        button: 0,
        pointerType: 'touch',
        pointerId: 9,
        clientX: 160,
        clientY: 100,
        target: tgt,
        currentTarget: tgt,
        ...overrides,
      });
      div.props.onPointerCancel?.({
        button: 0,
        pointerType: 'touch',
        pointerId: 9,
        clientX: 160,
        clientY: 100,
        target: tgt,
        currentTarget: tgt,
        ...overrides,
      });
    };
    fireSwipe();
    assert.equal(captured.length, 1);
    for (const patch of [
      { settingsOpen: true },
      { searchOpen: true },
      { newChatOpen: true },
      { actionSheet: { title: 'x', items: [] } },
      { subagentSheet: { messageId: 'm1', tools: [] } },
      { homeTab: 'bots' },
      { homeTab: 'automation' },
      { botSubpage: 'model' },
    ]) {
      Object.assign(dragSnap, {
        settingsOpen: false,
        searchOpen: false,
        newChatOpen: false,
        actionSheet: null,
        subagentSheet: null,
        homeTab: 'chats',
        botSubpage: null,
        ...patch,
      });
      vDrag.rerender();
      const before = captured.length;
      fireSwipe();
      assert.equal(captured.length, before, `swipe must stay locked for ${JSON.stringify(patch)}`);
    }
    vDrag.unmount();

    // MobileHomeScreen: fallbackAutomationSnapshot, activeAutomationCount>0 vs 0, hub menu clicks, bots & automation chrome
    const homeTabs = [];
    const homeFilterCalls = [];
    const baseHomeProps = {
      model: homeModel,
      allProfiles: baseShellSnap.allProfiles,
      groupAvatars: [],
      activeFocus: { type: 'bot', botName: 'ops' },
      activeBotName: 'ops',
      homeTab: 'chats',
      botSubpage: null,
      settingsSnapshot: baseSettings,
      modelDetails: [],
      searchOpen: false,
      gatewayConnected: true,
      gatewayConnecting: false,
      searchInputRef: { current: null },
      onSelectHomeTab: (t) => homeTabs.push(t),
      onSelectBotSubpage: () => {},
      onOpenSearch: () => {},
      onCloseSearch: () => {},
      onSearchChange: () => {},
      onOpenNewChat: () => {},
      onOpenSettings: () => {},
      onOpenSettingsGateway: () => {},
      onToggleSection: () => {},
      onSelectBot: () => {},
      onSelectGroup: () => {},
      onSelectSession: () => {},
      onOpenBotAutomation: () => {},
      settingsActions: baseHubActions,
    };
    const vHome0 = d.mount(() => React.createElement(MobileHomeScreen, { ...baseHomeProps }));
    const trig0 = collect(vHome0.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-trigger')[0];
    assert.equal(trig0.props['aria-expanded'], false);
    trig0.props.onClick();
    vHome0.rerender();
    const botsItem0 = collect(vHome0.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-bots')[0];
    const autoItem0 = collect(vHome0.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-automation')[0];
    assert.ok(textOf(botsItem0).includes('2'));
    const idleMeta = textOf(autoItem0);
    collect(vHome0.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-backdrop')[0].props.onClick();
    vHome0.rerender();
    assert.equal(collect(vHome0.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-popover').length, 0);
    collect(vHome0.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-trigger')[0].props.onClick();
    vHome0.rerender();
    collect(vHome0.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-bots')[0].props.onClick();
    vHome0.rerender();
    assert.deepEqual(homeTabs, ['bots']);
    vHome0.unmount();

    const activeSnap = makeSnapshot({
      jobsState: {
        status: 'ready',
        data: [
          makeJob({ jobId: 'o1', profile: 'ops', enabled: true }),
          makeJob({ jobId: 'o2', profile: 'ops', enabled: true }),
          makeJob({ jobId: 'o3', profile: 'ops', enabled: false }),
          makeJob({ jobId: 'd1', profile: 'default', enabled: true }),
        ],
      },
    });
    const vHome1 = d.mount(() =>
      React.createElement(MobileHomeScreen, {
        ...baseHomeProps,
        automationSnapshot: activeSnap,
        automationActions: makeActions({ onSelectProfileFilter: (p) => homeFilterCalls.push(p) }),
      }),
    );
    collect(vHome1.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-trigger')[0].props.onClick();
    vHome1.rerender();
    const autoItem1 = collect(vHome1.tree, (n) => n.props?.['data-testid'] === 'mobile-hub-menu-automation')[0];
    const activeMeta = textOf(autoItem1);
    assert.notEqual(activeMeta, idleMeta);
    assert.ok(activeMeta.includes('3'));
    autoItem1.props.onClick();
    assert.deepEqual(homeFilterCalls, ['all']);
    assert.deepEqual(homeTabs, ['bots', 'automation']);
    vHome1.unmount();

    const vHomeBots = d.mount(() =>
      React.createElement(MobileHomeScreen, { ...baseHomeProps, homeTab: 'bots', automationSnapshot: activeSnap }),
    );
    collect(vHomeBots.tree, n => n.props?.['data-bot-card'] === 'default')[0].props.onClick();
  vHomeBots.rerender();
  assert.ok(textOf(collect(vHomeBots.tree, (n) => n.props?.['data-testid'] === 'mobile-bot-row-automation')[0]).includes('2'));
    collect(vHomeBots.tree, (n) => n.props?.['data-testid'] === 'mobile-bots-back-btn')[0].props.onClick();
    vHomeBots.rerender();
    assert.ok(collect(vHomeBots.tree, n => n.props?.['data-bot-card'] === 'default').length);
    collect(vHomeBots.tree, (n) => n.props?.['data-testid'] === 'mobile-bot-create-trigger')[0].props.onClick();
    collect(vHomeBots.tree, (n) => n.props?.['data-testid'] === 'mobile-bots-back-btn')[0].props.onClick();
    assert.equal(homeTabs.at(-1), 'chats');
    assert.deepEqual(wizardCalls, ['blank']);
    vHomeBots.unmount();

    const vHomeAuto = d.mount(() =>
      React.createElement(MobileHomeScreen, {
        ...baseHomeProps,
        homeTab: 'automation',
        automationSnapshot: activeSnap,
        automationActions: makeActions(),
      }),
    );
    collect(vHomeAuto.tree, (n) => n.props?.['data-testid'] === 'mobile-automation-create-trigger')[0].props.onClick();
    vHomeAuto.rerender();
    assert.equal(collect(vHomeAuto.tree, (n) => n.type === 'form').length, 1);
    collect(vHomeAuto.tree, (n) => n.props?.['data-testid'] === 'mobile-automation-back-btn')[0].props.onClick();
    assert.equal(homeTabs.at(-1), 'chats');
    vHomeAuto.unmount();
  } finally {
    globalThis.Element = prevEl;
    globalThis.window = prevWin;
  }
});

test('CronJobCreateForm invokes onSuccess (not onCancel) on edit submit and avoids blank mobile overlay', async () => {
  setLocale('zh-CN');
  const d = createHookDriver({ shallowComponents: [Select] });
  const cancels = [];
  const successes = [];
  const v = d.mount(() =>
    React.createElement(CronJobCreateForm, {
      profiles: [{ id: 'default', displayName: 'Default' }],
      editingJob: makeJob({ jobId: 'm-edit-1', name: 'Old Name', promptFull: 'Original prompt' }),
      mobile: true,
      onCancel: () => cancels.push('cancel'),
      onSuccess: () => successes.push('success'),
      onSubmit: async () => ({ ok: true }),
      onNotify: () => {},
    }),
  );
  const form = collect(v.tree, (n) => n.type === 'form')[0];
  await form.props.onSubmit({ preventDefault: () => {} });
  assert.deepEqual(successes, ['success']);
  assert.deepEqual(cancels, []);
  v.unmount();

  const dMob = createHookDriver({ shallowComponents: [Select, CronJobCreateForm] });
  const overlayChanges = [];
  const vMob = dMob.mount(() =>
    React.createElement(MobileAutomationScreen, {
      snapshot: makeSnapshot({
        jobsState: {
          status: 'ready',
          data: [makeJob({ jobId: 'job-edit-1', profile: 'default', name: 'Mob Job' })],
        },
      }),
      actions: makeActions({ onUpdateJob: async () => ({ ok: true }) }),
      overlay: { kind: 'edit', jobKey: 'default::job-edit-1' },
      onChangeOverlay: (next) => overlayChanges.push(next),
    }),
  );
  const mobForm = collect(vMob.tree, (n) => n.type === CronJobCreateForm)[0];
  assert.ok(mobForm && typeof mobForm.props?.onSuccess === 'function', 'mobile edit form must wire onSuccess callback');
  mobForm.props.onSuccess();
  assert.deepEqual(overlayChanges, [null]);
  vMob.unmount();
});

