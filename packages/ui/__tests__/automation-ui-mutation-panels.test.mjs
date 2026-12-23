/**
 * 定时任务与蓝图弹窗 / 详情 / 看板组件变异测试扩展套件
 * (packages/ui/__tests__/automation-ui-mutation-panels.test.mjs)
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { BUILTIN_BLUEPRINTS } from '@hermes-flux/core';
import { setLocale } from '../dist/index.js';
import { AutomationDashboard } from '../dist/components-react/automation/AutomationDashboard.js';
import { BlueprintLaunchDialog } from '../dist/components-react/automation/BlueprintLaunchDialog.js';
import { CronJobCreateDialog } from '../dist/components-react/automation/CronJobCreateDialog.js';
import { CronJobDetailPanel } from '../dist/components-react/automation/CronJobDetailPanel.js';
import { MobileAutomationScreen } from '../dist/components-react/automation/MobileAutomationScreen.js';
import { Select } from '../dist/components-react/primitives/Select.js';

function createHookDriver({ shallowComponents = [] } = {}) {
  const slots = new Map();
  let pendingEffects = [];
  const shallowSet = new Set(shallowComponents);

  function resolve(node, key = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node;
    }
    if (Array.isArray(node)) return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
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
          return [slot.states[i], (n) => { slot.states[i] = typeof n === 'function' ? n(slot.states[i]) : n; }];
        },
        useReducer(red, arg, init) {
          const i = sIdx++;
          if (i >= slot.states.length) slot.states.push(init ? init(arg) : arg);
          return [slot.states[i], (a) => { slot.states[i] = red(slot.states[i], a); }];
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
          if (!/^(?:Automation|Blueprint|CronJob|Mobile)/.test(compName)) return;
          const i = eIdx++;
          const prev = slot.effects[i];
          const changed = !prev || !deps || !prev.deps || deps.some((v, idx) => !Object.is(v, prev.deps[idx]));
          if (changed) pendingEffects.push({ slot, idx: i, fn, deps });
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
  return { preventDefault() {}, stopPropagation() {}, isPropagationStopped: () => false, defaultPrevented: false, ...overrides };
}

const makeInputEv = (value) => ({ target: { value }, currentTarget: { value } });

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

test('CronJobDetailPanel, CronJobCreateDialog & BlueprintLaunchDialog cover every phase, badge, fallback & error state', async () => {
  setLocale('zh-CN');
  const d = createHookDriver();

  // 1. CronJobDetailPanel: all runState phases, cancel guard, variants, badges, copy, delete outcomes, fields
  const phases = [
    ['submitting', '提交中...'],
    ['queued', '已入队'],
    ['running', '执行中'],
    ['completed', '本次触发已完成'],
    ['cancelled', '已取消触发'],
    ['failed', 'GW Fail', 'GW Fail'],
    ['failed', '本次触发失败', ''],
  ];
  for (const [phase, expected, msg] of phases) {
    const vp = d.mount(() =>
      React.createElement(CronJobDetailPanel, {
        job: makeJob({ jobId: `p-${phase}` }),
        profileOption: { id: 'default', displayName: 'Default Label' },
        variant: 'docked',
        runState: {
          jobId: `p-${phase}`,
          phase,
          requestId: 'r1',
          sessionId: phase === 'running' ? 's1' : '',
          admissionId: phase === 'running' ? 'a1' : '',
          message: msg,
          startedAtMs: 1,
          updatedAtMs: 2,
        },
        onRunNow: async () => ({ ok: true }),
        onCancelRun: async () => ({ ok: true }),
        onTogglePause: async () => ({ ok: true }),
        onDelete: async () => ({ ok: true }),
        onCopyText: async () => true,
        onNotify: () => {},
        onClose: () => {},
      }),
    );
    assert.ok(textOf(vp.tree).includes(expected));
    assert.ok(textOf(vp.tree).includes('Default Label'));
    assert.equal(collect(vp.tree, (n) => n.props?.['aria-label'] === '关闭任务详情').length, 0);
    assert.equal(collect(vp.tree, (n) => n.type === 'button' && textOf(n).includes('取消执行')).length, phase === 'running' ? 1 : 0);
    const runDisabledExpected = phase === 'submitting' || phase === 'queued' || phase === 'running';
    assert.equal(collect(vp.tree, (n) => n.props?.['data-testid'] === 'cron-detail-run-btn')[0].props.disabled, runDisabledExpected);
    vp.unmount();
  }

  for (const [patch, expectedText, expectedClass] of [
    [{ status: 'error', enabled: false }, '异常', 'badge-tint-destructive'],
    [{ status: 'active', enabled: true }, '运行中', 'bg-primary-subtle'],
    [{ status: 'paused', enabled: false }, '已暂停', 'bg-secondary'],
  ]) {
    const copyNotifies = [];
    const vb = d.mount(() =>
      React.createElement(CronJobDetailPanel, {
        job: makeJob({
          ...patch,
          profile: 'ops',
          model: '',
          schedule: '0 8 * * 1-5',
          deliver: '',
          repeat: null,
          continuity: true,
          monitorScript: 'watch.py',
        }),
        profileOption: { id: 'ops', displayName: '' },
        variant: 'mobile',
        onEdit: () => {},
        onRunNow: async () => ({ ok: true }),
        onTogglePause: async () => ({ ok: true }),
        onDelete: async () => ({ ok: true }),
        onCopyText: async () => false,
        onNotify: (m) => copyNotifies.push(m),
        onClose: () => {},
      }),
    );
    assert.ok(textOf(vb.tree).includes(expectedText));
    assert.ok(textOf(vb.tree).includes('ops'));
    assert.equal(collect(vb.tree, (n) => n.props?.['data-testid'] === 'cron-detail-run-btn')[0].props.disabled, false);
    assert.ok(collect(vb.tree, (n) => String(n.props?.className || '').includes(expectedClass)).length >= 1);
    const txt = textOf(vb.tree);
    assert.ok(txt.includes('跟随配置'));
    assert.ok(txt.includes('无限次'));
    assert.ok(txt.includes('保留上下文'));
    assert.ok(txt.includes('watch.py'));
    assert.ok(txt.includes('#1'));
    assert.ok(txt.includes('#3'));
    for (const id of ['run', 'edit', 'copy']) {
      const [button] = collect(vb.tree, (n) => n.props?.['data-testid'] === 'cron-detail-' + id + '-btn');
      assert.equal(button.props['data-density'], 'mobile');
      assert.match(button.props.className, /\bh-8\b/);
      assert.match(button.props.className, /\btext-aux\b/);
      assert.match(button.props.className, /after:-inset-y-2/);
    }
    const [deleteButton] = collect(vb.tree, (n) => n.props?.['data-testid'] === 'cron-detail-delete-btn');
    assert.match(deleteButton.props.className, /\bmin-h-8\b/);
    assert.match(deleteButton.props.className, /after:-inset-y-2/);
    assert.match(deleteButton.props.className, /\btext-action\b/);
    const copyBtn = collect(vb.tree, (n) => n.props?.['data-testid'] === 'cron-detail-copy-btn')[0];
    await copyBtn.props.onClick();
    collect(vb.tree, (n) => n.props?.['data-testid'] === 'cron-detail-edit-btn')[0].props.onClick();
    assert.deepEqual(copyNotifies, ['脚本类任务暂不支持在线表单编辑']);
    vb.unmount();
  }

  // Delete failure without/with message, delete success, edit callback, & copy true notice
  const delLogs = [];
  let delRes = { ok: false, message: '' };
  const vd = d.mount(() =>
    React.createElement(CronJobDetailPanel, {
      job: makeJob({ jobId: 'del-1' }),
      variant: 'desktop',
      onEdit: (j) => delLogs.push(['edit', j.jobId]),
      onRunNow: async () => ({ ok: true }),
      onTogglePause: async () => ({ ok: true }),
      onDelete: async () => delRes,
      onCopyText: async () => true,
      onNotify: (m) => delLogs.push(['n', m]),
      onClose: () => delLogs.push(['close']),
    }),
  );
  await collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-detail-copy-btn')[0].props.onClick();
  collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-detail-edit-btn')[0].props.onClick();
  collect(vd.tree, (n) => n.props?.['aria-label'] === '关闭任务详情')[0].props.onClick();
  collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-detail-delete-btn')[0].props.onClick();
  vd.rerender();
  await collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-confirm-delete-btn')[0].props.onClick();
  vd.rerender();
  delRes = { ok: false, message: 'Forbidden' };
  await collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-confirm-delete-btn')[0].props.onClick();
  delRes = { ok: true };
  await collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-confirm-delete-btn')[0].props.onClick();
  vd.rerender();
  assert.deepEqual(delLogs, [
    ['n', '已复制 /cron 指令'],
    ['edit', 'del-1'],
    ['close'],
    ['n', 'Forbidden'],
    ['close'],
  ]);
  assert.equal(collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-confirm-delete-btn').length, 0);
  vd.unmount();

  // Edit mode prefill & submit in CronJobCreateDialog
  const editCalls = [];
  const editDialog = d.mount(() =>
    React.createElement(CronJobCreateDialog, {
      open: true,
      editingJob: makeJob({
        jobId: 'edit-1',
        name: 'Daily Digest',
        schedule: '0 8 * * *',
        promptFull: 'Summarize updates',
        deliver: 'origin',
        repeat: 5,
        continuity: true,
      }),
      profiles: [{ id: 'default', displayName: 'Default' }],
      onCancel: () => editCalls.push('cancel'),
      onSubmit: async (draft) => {
        editCalls.push(['submit', draft]);
        return { ok: true };
      },
      onNotify: (m) => editCalls.push(['notify', m]),
    }),
  );
  assert.equal(collect(editDialog.tree, (n) => n.props?.['data-testid'] === 'cron-create-name')[0].props.value, 'Daily Digest');
  assert.ok(textOf(editDialog.tree).includes('编辑定时任务'));
  await collect(editDialog.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.equal(editCalls.some(([k]) => k === 'submit'), true);
  assert.equal(editCalls.includes('cancel'), true);
  editDialog.unmount();

  // 2. CronJobCreateDialog: profile fallback, range/syntax/repeat errors, field clearing, nextRunPreview, mobile size
  let cancelCreate = 0;
  let createResp = { ok: false, message: '' };
  let submittedCreate = null;
  const vc = d.mount(() =>
    React.createElement(CronJobCreateDialog, {
      open: true,
      profiles: [],
      initialProfile: 'all',
      mobile: true,
      onSubmit: async (draft) => {
        submittedCreate = draft;
        return createResp;
      },
      onCancel: () => {
        cancelCreate += 1;
      },
    }),
  );
  assert.ok(collect(vc.tree, (n) => String(n.props?.className || '').includes('min-h-11')).length >= 1);
  const setIn = (tid, val) => collect(vc.tree, (n) => n.props?.['data-testid'] === tid)[0].props.onChange(makeInputEv(val));
  const submitCreateForm = () => collect(vc.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());

  setIn('cron-create-name', 'Night Check');
  setIn('cron-create-deliver', '');
  setIn('cron-create-schedule', 'bad');
  setIn('cron-create-prompt', '');
  setIn('cron-create-repeat', '0');
  vc.rerender();
  assert.equal(textOf(vc.tree).includes('下次触发'), false);
  submitCreateForm();
  vc.rerender();
  const cTxt = textOf(vc.tree);
  assert.ok(cTxt.includes('表达式格式无效'));
  assert.ok(cTxt.includes('请输入任务提示词'));
  assert.ok(cTxt.includes('重复次数须为大于 0 的整数'));

  setIn('cron-create-schedule', '99 * * * *');
  vc.rerender();
  submitCreateForm();
  vc.rerender();
  assert.ok(textOf(vc.tree).includes('时间字段超出有效范围'));

  setIn('cron-create-repeat', '4');
  setIn('cron-create-prompt', 'Run audit');
  collect(vc.tree, (n) => n.props?.['data-testid'] === 'cron-preset-weekdays_morning')[0].props.onClick();
  collect(vc.tree, (n) => n.props?.role === 'switch')[0]?.props?.onClick?.(fakeEvent());
  vc.rerender();
  assert.ok(textOf(vc.tree).includes('下次触发'));
  submitCreateForm();
  await Promise.resolve();
  await Promise.resolve();
  vc.rerender();
  assert.equal(submittedCreate.profile, 'default');
  assert.equal(submittedCreate.repeat, '4');
  assert.equal(submittedCreate.deliver, undefined);
  assert.equal(submittedCreate.continuity, true);
  collect(vc.tree, (n) => n.type === 'button' && textOf(n).trim() === '取消')[0].props.onClick();
  assert.equal(cancelCreate, 1);
  vc.unmount();

  // 3. BlueprintLaunchDialog: open: true, onCreateJob, select/time slots, preview toggle, prefill chat, blueprint switch reset
  const customBp = {
    slug: 'custom-slot-bp',
    category: 'custom',
    origin: 'gateway',
    title: 'Custom Slot BP',
    description: '',
    defaultSchedule: '0 9 * * *',
    defaultDeliver: 'telegram',
    promptTemplate: '{{mode}}-{{mode2}}-{{at}}',
    slots: [
      { key: 'mode', type: 'select', label: 'Mode', defaultValue: 'fast', options: [{ value: 'fast', label: 'Fast' }, { value: 'deep', label: 'Deep' }] },
      { key: 'mode2', type: 'select', label: 'Mode2', defaultValue: 'act', options: [{ value: 'act', labelKey: 'automation.statusActive' }] },
      { key: 'at', type: 'time', label: 'Time', defaultValue: '09:00' },
    ],
  };
  let activeBp = customBp;
  let launchResp = { ok: false, message: '' };
  const launchEvents = [];
  let launchProfiles = [];
  const vl = d.mount(() =>
    React.createElement(BlueprintLaunchDialog, {
      open: true,
      blueprint: activeBp,
      profiles: launchProfiles,
      initialProfile: 'all',
      onCreateJob: async (draft) => {
        launchEvents.push(['sub', draft]);
        return launchResp;
      },
      onPrefillChat: (cmd, prof) => launchEvents.push(['prefill', cmd, prof]),
      onNotify: (m) => launchEvents.push(['notify', m]),
      onCancel: () => launchEvents.push(['cancel']),
    }),
  );
  assert.ok(textOf(vl.tree).includes('Fast'));
  assert.ok(textOf(vl.tree).includes('运行中'));
  collect(vl.tree, (n) => n.type === 'button' && textOf(n).includes('编译后提示词预览'))[0].props.onClick();
  vl.rerender();
  assert.ok(textOf(vl.tree).includes('fast-act-09:00'));
  collect(vl.tree, (n) => n.props?.['data-testid'] === 'bp-slot-at')[0].props.onChange(makeInputEv('10:30'));
  vl.rerender();
  collect(vl.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  await Promise.resolve();
  await Promise.resolve();
  vl.rerender();
  assert.equal(launchEvents[0][1].profile, 'default');
  assert.equal(launchEvents[0][1].deliver, 'telegram');
  assert.ok(launchEvents[0][1].prompt.includes('fast-act-10:30'));
  const alerts = collect(vl.tree, (n) => n.props?.role === 'alert');
  assert.equal(alerts.length, 1);
  assert.ok(textOf(alerts[0]).trim().length > 0);

  activeBp = BUILTIN_BLUEPRINTS[0];
  vl.rerender();
  vl.rerender();
  assert.equal(collect(vl.tree, (n) => n.props?.['data-testid'] === 'bp-launch-schedule')[0].props.value, BUILTIN_BLUEPRINTS[0].defaultSchedule);
  assert.equal(collect(vl.tree, (n) => n.props?.role === 'alert').length, 0);
  vl.unmount();

  const vl2 = d.mount(() =>
    React.createElement(BlueprintLaunchDialog, {
      open: true,
      blueprint: { ...BUILTIN_BLUEPRINTS[0], slots: [] },
      profiles: [{ id: 'ops', displayName: 'Ops Bot' }],
      initialProfile: 'ops',
      onCreateJob: async (draft) => {
        launchEvents.push(['sub', draft]);
        return { ok: true };
      },
      onPrefillChat: (cmd, prof) => launchEvents.push(['prefill', cmd, prof]),
      onNotify: (m) => launchEvents.push(['notify', m]),
      onCancel: () => launchEvents.push(['cancel']),
    }),
  );
  assert.ok(textOf(vl2.tree).includes('Ops Bot'));
  collect(vl2.tree, (n) => n.type === 'form')[0].props.onSubmit(fakeEvent());
  await Promise.resolve();
  await Promise.resolve();
  vl2.rerender();
  assert.equal(launchEvents.some(([k]) => k === 'notify'), true);
  assert.equal(launchEvents.some(([k]) => k === 'cancel'), true);
  collect(vl2.tree, (n) => n.props?.['data-testid'] === 'bp-launch-prefill-btn')[0].props.onClick();
  assert.equal(launchEvents.some(([k]) => k === 'prefill'), true);
  vl2.unmount();
});

test('AutomationDashboard & MobileAutomationScreen verify KPI, profile/status filters, loading/error/empty states & local tabs', async () => {
  setLocale('zh-CN');
  const d = createHookDriver({ shallowComponents: [Select] });

  const calls = [];
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  const dashSnap = makeSnapshot({
    profiles: [
      { id: 'DEFAULT', displayName: 'Default Bot', isDefault: true },
      { id: 'ops', displayName: '' },
    ],
    jobsState: {
      status: 'ready',
      data: [
        makeJob({ nextRunAt: futureIso }),
        makeJob({ jobId: 'job-2', profile: 'ops', name: 'Error Watch', status: 'error', lastError: '502 Bad Gateway', noAgent: true, script: 'watch.py', nextRunAt: null }),
        makeJob({ jobId: 'job-3', profile: 'default', name: 'Paused Sync', enabled: false, status: 'paused', nextRunAt: null }),
      ],
    },
    gateways: [
      { id: 'gw1', name: 'Primary', url: 'http://127.0.0.1:8000', status: 'connected' },
      { id: 'gw2', name: 'Secondary', url: 'http://127.0.0.1:9000', status: 'offline' },
    ],
    activeGatewayId: 'gw1',
    gatewayRunning: false,
  });
  const dashActs = makeActions({
    onSelectTab: undefined,
    onSelectProfileFilter: (p) => calls.push(['prof', p]),
    onToggleFullscreen: () => calls.push(['fs']),
    onRefresh: () => calls.push(['ref']),
    onOpenGatewaySettings: () => calls.push(['gw']),
  });
  const vd = d.mount(() => React.createElement(AutomationDashboard, { snapshot: dashSnap, actions: dashActs }));
  assert.equal(textOf(vd.tree).includes('暂无计划'), false);
  const vdProfSel = collect(vd.tree, (n) => n.props?.['data-testid'] === 'automation-profile-filter')[0];
  assert.ok(textOf(vdProfSel.props.renderOption({ value: 'all', label: '全部智能体' })).includes('3'));
  assert.ok(textOf(vdProfSel.props.renderOption({ value: 'DEFAULT', label: 'Default Bot' })).includes('2'));
  const opsOptTxt = textOf(vdProfSel.props.renderOption({ value: 'ops', label: 'ops' }));
  assert.ok(opsOptTxt.includes('ops') && opsOptTxt.includes('1'));
  vdProfSel.props.onChange('ops');
  assert.deepEqual(calls.at(-1), ['prof', 'ops']);
  assert.ok(collect(vd.tree, (n) => String(n.props?.className || '').includes('text-destructive')).length >= 1);

  // Select job -> docked detail opens -> remove selected job -> effect clears selection
  collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-job-card-job-1')[0].props.onClick();
  vd.rerender();
  assert.equal(collect(vd.tree, (n) => n.props?.['data-testid'] === 'automation-docked-back-btn').length, 1);
  dashSnap.jobsState = { status: 'ready', data: dashSnap.jobsState.data.slice(1) };
  vd.rerender();
  vd.rerender();
  assert.equal(collect(vd.tree, (n) => n.props?.['data-testid'] === 'automation-docked-back-btn').length, 0);
  assert.equal(textOf(vd.tree).includes('暂无计划'), true);

  dashSnap.jobsState = { status: 'error', message: 'BoomErr', data: [] };
  vd.rerender();
  assert.ok(textOf(vd.tree).includes('BoomErr'));
  dashSnap.jobsState = { status: 'ready', data: [] };
  dashSnap.gatewayConnected = false;
  vd.rerender();
  assert.equal(collect(vd.tree, (n) => n.type === 'button' && textOf(n).includes('新建定时任务'))[0].props.disabled, true);
  dashSnap.gatewayConnected = true;
  vd.rerender();
  collect(vd.tree, (n) => n.type === 'button' && textOf(n).includes('新建定时任务'))[0].props.onClick();
  vd.rerender();
  assert.equal(collect(vd.tree, (n) => n.props?.['data-testid'] === 'cron-create-name').length, 1);
  collect(vd.tree, (n) => n.type === 'button' && textOf(n).trim() === '取消')[0].props.onClick();
  vd.rerender();

  collect(vd.tree, (n) => n.type === 'button' && textOf(n).includes('蓝图目录'))[0].props.onClick();
  vd.rerender();
  assert.equal(collect(vd.tree, (n) => n.props?.['data-testid'] === 'automation-profile-filter').length, 0);
  const allBpCount = collect(vd.tree, (n) => String(n.props?.['data-testid'] || '').startsWith('blueprint-launch-btn-')).length;
  collect(vd.tree, (n) => n.props?.['data-testid'] === 'automation-category-filter')[0].props.onChange('engineering');
  vd.rerender();
  const engBpCount = collect(vd.tree, (n) => String(n.props?.['data-testid'] || '').startsWith('blueprint-launch-btn-')).length;
  assert.ok(engBpCount > 0 && engBpCount < allBpCount);
  collect(vd.tree, (n) => n.props?.['data-testid'] === 'automation-category-filter')[0].props.onChange('all');
  vd.rerender();
  assert.equal(collect(vd.tree, (n) => String(n.props?.['data-testid'] || '').startsWith('blueprint-launch-btn-')).length, allBpCount);
  collect(vd.tree, (n) => String(n.props?.['data-testid'] || '').startsWith('blueprint-launch-btn-'))[0].props.onClick();
  vd.rerender();
  assert.equal(collect(vd.tree, (n) => n.props?.['data-testid'] === 'bp-launch-name').length, 1);
  collect(vd.tree, (n) => n.type === 'button' && textOf(n).trim() === '取消')[0].props.onClick();
  vd.rerender();
  assert.equal(collect(vd.tree, (n) => n.props?.['data-testid'] === 'bp-launch-name').length, 0);
  vd.unmount();

  // Defined onSelectTab & blueprints loading skeleton count
  const ctrlTabs = [];
  const vCtrl = d.mount(() =>
    React.createElement(AutomationDashboard, {
      snapshot: makeSnapshot({ activeTab: 'blueprints', blueprintsState: { status: 'loading', data: [] } }),
      actions: makeActions({ onSelectTab: (tab) => ctrlTabs.push(tab) }),
    }),
  );
  assert.equal(collect(vCtrl.tree, (n) => String(n.props?.className || '').includes('h-5 w-44')).length, 4);
  collect(vCtrl.tree, (n) => n.type === 'button' && textOf(n).includes('定时任务'))[0].props.onClick();
  assert.deepEqual(ctrlTabs, ['jobs']);
  vCtrl.unmount();

  const mCalls = [];
  const mFutureIso = new Date(Date.now() + 3600_000).toISOString();
  const mSnap = makeSnapshot({
    activeTab: 'jobs',
    profileFilter: undefined,
    profiles: [
      { id: 'DEFAULT', displayName: 'Default Bot', isDefault: true },
      { id: 'ops', displayName: '' },
    ],
    jobsState: {
      status: 'ready',
      data: [
        makeJob({ nextRunAt: mFutureIso }),
        makeJob({ jobId: 'job-2', profile: 'ops', name: 'Error Watch', status: 'error', lastError: null, lastFireError: 'FireOnly', noAgent: true, script: 'watch.py', schedule: '', nextRunAt: null }),
        makeJob({ jobId: 'job-3', profile: 'default', name: 'Paused Sync', enabled: false, status: 'paused', nextRunAt: null, promptPreview: '', repeat: null, continuity: false, skill: null }),
      ],
    },
    pendingJobIds: ['job-1'],
    runStatesByJobId: {
      'job-2': { jobId: 'job-2', phase: 'submitting', requestId: 'r', startedAtMs: 1, updatedAtMs: 2 },
    },
  });
  const mActs = makeActions({
    onSelectTab: undefined,
    onRefresh: () => mCalls.push('ref'),
    onSelectProfileFilter: (p) => mCalls.push(['prof', p]),
    onRunJobNow: async (j) => { mCalls.push(['run', j.jobId]); return { ok: true }; },
    onTogglePauseJob: async (j) => { mCalls.push(['tog', j.jobId]); return { ok: true }; },
  });
  let mOverlay = null;
  const vm = d.mount(() =>
    React.createElement(MobileAutomationScreen, {
      snapshot: mSnap,
      actions: mActs,
      overlay: mOverlay,
      onChangeOverlay: (next) => {
        mOverlay = next;
      },
    }),
  );
  assert.equal(textOf(vm.tree).includes('暂无计划'), false);
  assert.ok(collect(vm.tree, (n) => String(n.props?.className || '').includes('text-destructive')).length >= 1);
  const tabJobs = collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-tab-jobs')[0];
  const tabBps = collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-tab-blueprints')[0];
  assert.equal(tabJobs.props['aria-selected'], true);
  assert.equal(tabJobs.props['data-active'], 'true');
  assert.equal(tabBps.props['data-active'], 'false');

  // Open consolidated filter sheet & verify Bot list (all active by default, ops fallback & count)
  collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-filter-btn')[0].props.onClick();
  vm.rerender();
  const allBotRow = collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-profile-chip-all')[0];
  assert.equal(allBotRow.props['data-active'], 'true');
  const opsBotRow = collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-profile-chip-ops')[0];
  assert.ok(textOf(opsBotRow).includes('ops') && textOf(opsBotRow).includes('1'));
  opsBotRow.props.onClick();
  assert.deepEqual(mCalls.at(-1), ['prof', 'ops']);
  assert.ok(textOf(collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-cron-card-job-2')[0]).includes('FireOnly'));
  assert.ok(collect(vm.tree, (n) => String(n.props?.className || '').includes('bg-destructive')).length >= 1);
  assert.ok(collect(vm.tree, (n) => String(n.props?.className || '').includes('bg-success')).length >= 1);
  assert.ok(collect(vm.tree, (n) => String(n.props?.className || '').includes('bg-muted-foreground')).length >= 1);

  // Run & Switch pending/running guards vs enabled job-3 callbacks
  assert.equal(collect(vm.tree, (n) => n.props?.['aria-label'] === '立即执行 Morning Brief')[0].props.disabled, true);
  assert.equal(collect(vm.tree, (n) => n.props?.['aria-label'] === '立即执行 Error Watch')[0].props.disabled, true);
  const run3 = collect(vm.tree, (n) => n.props?.['aria-label'] === '立即执行 Paused Sync')[0];
  assert.equal(run3.props.disabled, false);
  run3.props.onClick();
  assert.deepEqual(mCalls.at(-1), ['run', 'job-3']);

  // Status filter options inside sheet (paused -> all) + close sheet
  collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-status-opt-paused')[0].props.onClick();
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => String(n.props?.['data-testid'] || '').startsWith('mobile-cron-card-')).length, 1);
  collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-filter-reset')[0].props.onClick();
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => String(n.props?.['data-testid'] || '').startsWith('mobile-cron-card-')).length, 3);
  collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-filter-done')[0].props.onClick();
  vm.rerender();

  // Keyboard open & Escape ignore + overlays (create, missing detail, launch cancel)
  const c1 = collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-cron-card-job-1')[0];
  c1.props.onKeyDown(fakeEvent({ key: 'Escape' }));
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'cron-detail-run-btn').length, 0);
  c1.props.onKeyDown(fakeEvent({ key: 'Enter' }));
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'cron-detail-run-btn').length, 1);
  mOverlay = { kind: 'create' };
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'cron-create-name').length, 1);
  mOverlay = { kind: 'detail', jobId: 'missing' };
  vm.rerender();
  assert.ok(textOf(vm.tree).includes('任务详情'));
  mOverlay = { kind: 'launch', blueprint: BUILTIN_BLUEPRINTS[0] };
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'bp-launch-name').length, 1);
  collect(vm.tree, (n) => n.type === 'button' && textOf(n).trim() === '取消')[0].props.onClick();
  assert.equal(mOverlay, null);
  vm.rerender();

  // Blueprints tab via local click, consolidated category filter, origin badges
  collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-tab-blueprints')[0].props.onClick();
  vm.rerender();
  collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-filter-btn')[0].props.onClick();
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-profile-filter').length, 0);
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-tab-blueprints')[0].props['data-active'], 'true');
  mSnap.blueprintsState = {
    status: 'ready',
    data: [
      { ...BUILTIN_BLUEPRINTS[0], origin: 'gateway', category: 'engineering' },
      { ...BUILTIN_BLUEPRINTS[1], origin: 'builtin', category: 'briefing' },
    ],
  };
  vm.rerender();
  assert.ok(textOf(vm.tree).includes('网关'));
  assert.ok(textOf(vm.tree).includes('内置'));
  collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-cat-opt-engineering')[0].props.onClick();
  vm.rerender();
  assert.equal(textOf(vm.tree).includes('网关'), true);
  collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-inline-reset')[0].props.onClick();
  vm.rerender();

  mSnap.activeTab = 'blueprints';
  vm.rerender();
  mSnap.activeTab = 'jobs';
  vm.rerender();
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-tab-jobs')[0].props['aria-selected'], true);

  // Loading, error, empty+create, single-profile hide chips, error===0
  mSnap.profiles = [{ id: 'default', displayName: 'Default' }];
  mSnap.jobsState = { status: 'loading', data: [] };
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-profile-filter').length, 0);
  mSnap.jobsState = { status: 'error', message: 'MobileErr', data: [] };
  vm.rerender();
  assert.ok(textOf(vm.tree).includes('MobileErr'));
  mSnap.jobsState = { status: 'ready', data: [] };
  mSnap.gatewayConnected = true;
  vm.rerender();
  assert.equal(textOf(vm.tree).includes('暂无计划'), true);
  collect(vm.tree, (n) => n.type === 'button' && textOf(n).includes('新建定时任务'))[0].props.onClick();
  assert.deepEqual(mOverlay, { kind: 'create' });
  mSnap.gatewayConnected = false;
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.type === 'button' && textOf(n).includes('新建定时任务'))[0].props.disabled, true);
  collect(vm.tree, (n) => n.type === 'button' && textOf(n).includes('浏览蓝图目录'))[0].props.onClick();
  vm.rerender();
  assert.equal(collect(vm.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-tab-blueprints')[0].props['aria-selected'], true);
  vm.unmount();

  // Defined actions.onSelectTab path
  const mobCtrlTabs = [];
  const vmCtrl = d.mount(() =>
    React.createElement(MobileAutomationScreen, {
      snapshot: makeSnapshot({ activeTab: 'jobs' }),
      actions: makeActions({ onSelectTab: (tab) => mobCtrlTabs.push(tab) }),
      overlay: null,
      onChangeOverlay: () => {},
    }),
  );
  collect(vmCtrl.tree, (n) => n.props?.['data-testid'] === 'mobile-auto-tab-blueprints')[0].props.onClick();
  assert.deepEqual(mobCtrlTabs, ['blueprints']);
  vmCtrl.unmount();
});

test('CronJobCreateDialog edit mode sanitizes non-numeric gateway repeat strings and preserves fraction total', async () => {
  setLocale('en');
  const d = createHookDriver();
  const submittedDrafts = [];
  const baseEditJob = makeJob({
    jobId: 'job-edit-repeat',
    name: 'Real GW Job',
    schedule: '0 9 * * *',
    promptFull: 'Check status',
  });

  const checkEditRepeat = async (rawRepeat, expectedRepeatInput, expectedSubmitRepeat) => {
    const view = d.mount(() =>
      React.createElement(CronJobCreateDialog, {
        open: true,
        editingJob: { ...baseEditJob, repeat: rawRepeat },
        profiles: [{ id: 'default', displayName: 'Default' }],
        onCancel: () => {},
        onSubmit: async (draft) => {
          submittedDrafts.push(draft);
          return { ok: true };
        },
        onNotify: () => {},
      }),
    );
    const repeatInput = collect(view.tree, (n) => n.props?.['data-testid'] === 'cron-create-repeat')[0];
    assert.equal(repeatInput.props.value, expectedRepeatInput);
    const form = collect(view.tree, (n) => n.type === 'form')[0];
    await form.props.onSubmit(fakeEvent());
    await new Promise((r) => setTimeout(r, 0));
    view.rerender();
    assert.equal(textOf(view.tree).includes('positive integer'), false);
    assert.equal(submittedDrafts.at(-1)?.repeat, expectedSubmitRepeat);
    view.unmount();
  };

  await checkEditRepeat('forever', '', undefined);
  await checkEditRepeat('0', '', undefined);
  await checkEditRepeat('1/5', '5', '5');
  assert.equal(submittedDrafts.length, 3);
});
