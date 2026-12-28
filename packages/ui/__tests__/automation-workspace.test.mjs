import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeCronJobRow } from '@hermes-flux/core';
import { AutomationDashboard, MobileAutomationScreen, setLocale } from '../dist/index.js';

const gateways = ['Studio Local', 'Prod Relay'].map((name, i) => ({
  id: String(i),
  name,
  status: 'connected',
  enabled: true,
}));
const jobs = gateways.map((g) => ({
  ...normalizeCronJobRow({
    id: 'same',
    profile: 'bot',
    name: 'Daily',
    prompt: 'Prepare a report',
    schedule: 'every 15m',
  }),
  gatewayId: g.id,
}));
const snapshot = {
  isOpen: true,
  activeTab: 'jobs',
  gatewayConnected: true,
  gateways,
  profiles: [{ id: 'bot', displayName: 'Bot' }],
  profileFilter: 'all',
  jobsState: { status: 'ready', data: jobs },
  blueprintsState: { status: 'ready', data: [] },
  runStatesByJobId: {},
  pendingJobIds: [],
};
const render = (Component, extra = {}) =>
  renderToStaticMarkup(React.createElement(Component, { snapshot, actions: { onClose: () => {} }, ...extra }));
test('desktop and mobile show each owner without a gateway switcher', () => {
  setLocale('zh-CN');
  for (const component of [AutomationDashboard, MobileAutomationScreen]) {
    const html = render(component);
    assert.equal(html.match(/data-testid="automation-owner"/g)?.length, 2);
    assert.match(html, /Prod Relay/);
    assert.match(html, /Studio Local/);
    assert.doesNotMatch(html, /data-testid="gateway-switcher/);
  }
});
test('mobile create opens grouped cards without mounting picker content', () => {
  const html = render(MobileAutomationScreen, { overlay: { kind: 'create' } });
  assert.equal(html.match(/data-editor-card=/g)?.length, 4);
  assert.doesNotMatch(html, /data-testid="automation-picker"/);
});

import { createHookDriver, findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import { Select } from '../dist/components-react/primitives/Select.js';
import { BotSelector } from '../dist/components-react/patterns/BotSelector.js';
import { Switch } from '../dist/components-react/primitives/Switch.js';
import { SegmentedControl } from '../dist/components-react/patterns/SegmentedControl.js';
import { FilterTabs } from '../dist/components-react/patterns/FilterTabs.js';
import { automationJobKey } from '@hermes-flux/core';

function workspace(initial, overrides = {}, mobile = true, changes = {}) {
  const events = [];
  const log =
    (k) =>
    (...args) =>
      events.push([k, ...args]);
  const mutate =
    (k) =>
    async (...args) => {
      log(k)(...args);
      return { ok: true, jobId: 'same' };
    };
  const actions = {
    onCreateJob: mutate('create'),
    onUpdateJob: mutate('edit'),
    onNotify: log('notice'),
    onTogglePauseJob: mutate('toggle'),
    onRunJobNow: mutate('run'),
    onCancelJobRun: mutate('cancel'),
    onDeleteJob: mutate('delete'),
    onPrefillChatCommand: log('prefill'),
    onCopyText: async (v) => {
      log('copy')(v);
      return true;
    },
    openRun: log('open'),
    onRefresh: log('refresh'),
    readOptions: async (kind, id, profile, job) => {
      log('load')(kind, id, profile, job);
      return kind === 'runs'
        ? [
            {
              id: 'r',
              sessionId: 'chat',
              status: 'ok',
              duration: 1000,
              name: 'OK',
              time: 1720000000000,
              delivery: 'delivered',
            },
          ]
        : kind === 'model'
          ? [{ id: 'mx', name: 'mx', provider: 'test' }]
          : [{ id: 'ops', name: 'Ops', description: 'ops', missingHome: true }];
    },
    ...overrides,
  };
  let overlay = initial;
  const view = createHookDriver(
    {},
    { shallowComponents: [Select, Switch, BotSelector, SegmentedControl, FilterTabs] },
  ).mount(() =>
    React.createElement(mobile ? MobileAutomationScreen : AutomationDashboard, {
      snapshot: { ...snapshot, ...changes },
      actions,
      overlay,
      onChangeOverlay: (n) => {
        overlay = n;
      },
    }),
  );
  const all = (pred) => findAll(view.tree, pred);
  const get = (k) => {
    const el = typeof k === 'function' ? all(k)[0] : findByTestId(view.tree, k);
    assert.ok(el, 'Missing ' + k);
    return el.props;
  };
  const byType = (type) => (n) => n.type === type;
  const next = async () => {
    view.rerender();
    await flushMicrotasks();
    view.rerender();
  };
  const click = async (k) => {
    await get(k).onClick({ preventDefault() {}, stopPropagation() {} });
    await next();
  };
  const change = async (k, v) => {
    get(k).onChange(typeof k === 'string' ? { target: { value: v } } : v);
    await next();
  };
  return { get, click, change, all, next, events, byType, view, current: () => overlay };
}

test('create and edit keep scoped drafts and commit only applied options', async () => {
  const { click, change, next, get, events, view, byType, current } = workspace({ kind: 'create' });
  await click('cron-create-submit-btn');
  assert.equal(events.length, 0);
  await change('cron-create-name', 'brief');
  await change('cron-create-prompt', 'summary');
  await change((n) => n.type === Select && n.props.ariaLabel === '网关', '1');
  for (const key of ['skills', 'delivery', 'failure', 'model', 'tools']) {
    if (key === 'model') await click('automation-advanced');
    await click('automation-choose-' + key);
    assert.equal(current().picker, key);
    if (key === 'tools') await change(byType(SegmentedControl), 'chooseTools');
    await click((n) => n.props?.className === 'option-item' && n.key?.endsWith(key === 'model' ? ':mx' : ':ops'));
    await click('automation-apply');
    assert.equal(current().picker, undefined);
  }
  await click('automation-choose-schedule');
  for (const mode of ['daily', 'weekly', 'monthly', 'once', 'custom', 'interval']) {
    await change(byType(SegmentedControl), mode);
    if (mode === 'monthly') await change('automation-schedule-day', '12');
    if (mode === 'weekly') await change('automation-schedule-time', '07:13');
    if (mode === 'once') await change('automation-schedule-once', '2031-01-22T14:00');
    if (mode === 'custom') await change('automation-schedule-custom', 'not valid');
    assert.equal(get('automation-apply').disabled, mode === 'custom');
  }
  await change('automation-schedule-count', '42');
  await click('automation-apply');
  await change('cron-workdir', '/work');
  await change('cron-monitor_url', 'https://example.test/');
  await change('cron-grace_minutes', '15');
  get((n) => n.type === Switch && n.props['aria-label'] === '创建后暂停').onCheckedChange(true);
  await next();
  await change('cron-paused_reason', 'waiting');
  await click('cron-create-submit-btn');
  const draft = events.find((e) => e[0] === 'create')[1];
  assert.equal(draft.gatewayId, '1');
  assert.equal(draft.schedule, 'every 42m');
  assert.equal(draft.deliver, 'local,ops');
  assert.equal(draft.options.failure_deliver, 'ops');
  assert.equal(draft.options.model, 'mx');
  assert.equal(draft.options.provider, 'test');
  assert.deepEqual(draft.options.enabled_toolsets, ['ops']);
  assert.deepEqual(draft.options.skills, ['ops']);
  assert.equal(draft.options.grace_minutes, 15);
  assert.equal(draft.options.workdir, '/work');
  assert.equal(draft.options.paused_reason, 'waiting');
  assert.equal(draft.paused, true);
  assert.equal(current().jobKey, automationJobKey(jobs[1]));
  await click('cron-detail-edit-btn');
  await change('cron-create-name', 'revised');
  await click('cron-create-submit-btn');
  assert.equal(events.find((e) => e[0] === 'edit')[1].gatewayId, '1');
  assert.equal(events.find((e) => e[0] === 'edit')[2].name, 'revised');
  view.unmount();
});

test('desktop list matches gateway, opens detail, run history and copy, confirms removal', async () => {
  const { click, get, change, all, next, view, events } = workspace(null, {}, false);
  await change('automation-search-input', 'Prod Relay');
  assert.equal(all((n) => n.props?.['data-testid'] === 'automation-owner').length, 1);
  await click('cron-job-card-same');
  assert.deepEqual(events[0], ['load', 'runs', '1', 'bot', 'same']);
  await click('cron-detail-run-btn');
  await click('cron-detail-copy-btn');
  await click((n) => n.type === 'button' && n.props.children === '在对话中打开');
  assert.ok(events.some((e) => e[0] === 'open' && e[2] === 'chat'));
  assert.ok(events.some((e) => e[0] === 'copy' && e[1] === '/cron Daily'));
  assert.ok(events.some((e) => e[0] === 'run' && e[1] === jobs[1]));
  get((n) => n.type === Switch).onCheckedChange(false);
  await next();
  assert.ok(events.some((e) => e[0] === 'toggle' && e[1] === jobs[1]));
  await click('cron-detail-delete-btn');
  assert.equal(
    events.some((e) => e[0] === 'delete'),
    false,
  );
  await click('cron-confirm-delete-btn');
  assert.ok(events.some((e) => e[0] === 'delete' && e[1] === jobs[1]));
  view.unmount();
});

test('blueprint transfer and inline preview preserve slots', async () => {
  const { click, change, get, events, byType, view } = workspace(null);
  await change(byType(FilterTabs), 'blueprints');
  await click('blueprint-launch-btn-morning-brief');
  await change('bp-slot-time', '07:35');
  await click('bp-launch-prefill-btn');
  assert.match(events.at(-1)[1], /07:35/);
  await click((n) => n.type === 'button' && n.props.children === '高级编辑');
  assert.match(get('cron-create-prompt').value, /briefing/);
  await click('cron-create-submit-btn');
  assert.equal(events.find((e) => e[0] === 'create')[1].schedule, '35 7 * * *');
  view.unmount();
});

test('mobile header omits filter/refresh and expands inline search, missing delivery destination is visible in details', async () => {
  const { click, change, all, view } = workspace(null);
  assert.equal(all(testId('mobile-auto-filter-btn')).length, 0);
  assert.equal(all(testId('automation-refresh-btn')).length, 0);
  assert.equal(all(testId('automation-search-input')).length, 0);
  await click('mobile-automation-search-btn');
  await change('automation-search-input', 'Prod Relay');
  assert.equal(all(testId('automation-owner')).length, 1);
  await click('mobile-automation-search-done');
  assert.equal(all(testId('automation-search-input')).length, 0);
  view.unmount();
  const job = { ...jobs[0], deliver: 'ops' };
  const detail = workspace({ kind: 'detail', jobKey: automationJobKey(job) }, {}, true, {
    jobsState: { status: 'ready', data: [job] },
  });
  await detail.next();
  assert.equal(detail.get('automation-missing-home').role, 'status');
  detail.view.unmount();
});

test('schedule and script validation preserve input across picker navigation', async () => {
  const { click, current, view, events, byType, change, get, all } = workspace({ kind: 'create' });
  await click('automation-choose-schedule');
  for (const variant of ['weekly', 'daily', 'monthly', 'once', 'interval', 'custom']) {
    await change(byType(SegmentedControl), variant);
    if (variant === 'once') await change('automation-schedule-once', '2035-08-04T15:15');
    if (variant === 'custom') await change('automation-schedule-custom', '5 8 * * 1-5');
    if (variant === 'monthly') await change('automation-schedule-day', '12');
    assert.equal(get('automation-apply').disabled, false);
  }
  await click('automation-apply');
  await change((n) => n.type === Select && n.props.ariaLabel === '执行方式', 'script_only');
  await click('cron-create-submit-btn');
  assert.equal(all((n) => n.props?.role === 'alert').length, 1);
  await change('cron-script', '/tmp/job.py');
  await click('cron-create-submit-btn');
  const data = events.find((e) => e[0] === 'create')[1];
  assert.equal(data.schedule, '5 8 * * 1-5');
  assert.equal(data.options.no_agent, true);
  assert.equal(data.prompt, '');
  assert.equal(current().kind, 'detail');
  view.unmount();
});

test('gateways with the same display name keep distinct labels on the task list', () => {
  const same = gateways.map((g) => ({ ...g, name: 'Studio' }));
  const html = render(AutomationDashboard, { snapshot: { ...snapshot, gateways: same } });
  assert.match(html, /Studio · 0/);
  assert.match(html, /Studio · 1/);
});

test('plugin deployment and chat prefill use its own profile and applied destinations', async () => {
  const blueprint = {
    slug: 'demo:reports',
    nativeKey: 'demo:reports',
    origin: 'gateway',
    title: 'Reports',
    gatewayId: '1',
    availableProfiles: ['ops'],
    defaultSchedule: '0 9 * * *',
    slots: [{ key: 'deliver', type: 'text', required: true }],
  };
  const { click, events, view } = workspace({ kind: 'launch', blueprint }, {}, true, {
    profiles: [...snapshot.profiles, { id: 'ops', displayName: 'Ops', gatewayId: '1' }],
  });
  await click('automation-choose-delivery');
  await click('automation-option-origin');
  await click('automation-apply');
  await click('bp-launch-prefill-btn');
  assert.match(events.at(-1)[1], /deliver=.*origin/);
  await click('bp-launch-submit-btn');
  const data = events.find((e) => e[0] === 'create')[1];
  assert.equal(data.profile, 'ops');
  assert.equal(data.blueprint.values.deliver, 'local,origin');
  view.unmount();
});

test('history uses separate execution and delivery labels, and only known failures show a red cross', async () => {
  setLocale('zh-CN');
  const rows = [
    { status: 'completed' },
    { status: 'ended' },
    { status: 'cancelled' },
    { status: 'incomplete' },
    { status: 'running' },
    { status: 'queued' },
    { status: 'missed' },
    { status: 'error', delivery: 'skipped' },
    { status: 'ok', delivery: 'delivery_failed' },
    { status: 'success', description: '[SILENT]' },
    {},
    { status: 'new_code' },
  ];
  const { all, next, view } = workspace(
    { kind: 'detail', jobKey: automationJobKey(jobs[0]) },
    {
      readOptions: async () => rows.map((r, i) => ({ ...r, id: String(i), name: 'job', time: 1700000000000 })),
    },
  );
  await next();
  const elements = (cls) => all((n) => n.props?.className === cls);
  assert.deepEqual(
    elements('task-result').map((n) => n.props.children.at(-1)),
    [
      '运行成功',
      '已结束',
      '已取消',
      '未完成',
      '执行中',
      '等待执行',
      '错过执行',
      '运行失败',
      '投递失败',
      '静默跳过',
      '状态未知',
      '状态未知',
    ],
  );
  assert.equal(elements('task-mark failed').length, 2);
  assert.equal(all((n) => n.props?.children === '未投递').length, 0);
  view.unmount();
});

import { cronOptions } from '@hermes-flux/core';
import {
  buildDraft, compileBlueprint, gatewayLabel, makeDraft, owners, visibleJobs,
} from '../dist/components-react/automation/workspaceModel.js';

test('draft defaults handle unknown owners, offline snapshots and plugin profile restrictions', () => {
  const offline = { ...snapshot, gateways: undefined, profiles: [], jobsState: { status: 'loading' } };
  assert.equal(gatewayLabel(offline), '');
  assert.deepEqual(owners(offline, jobs[0]), ['0', 'bot']);
  assert.deepEqual(visibleJobs(offline), []);
  const empty = makeDraft(offline);
  assert.equal(empty.gatewayId, '');
  assert.equal(empty.profile, 'default');
  assert.equal(buildDraft(empty).name, '');
  const plugin = { slug: 'plugin', title: 'Report', availableProfiles: ['ops'], defaultDeliver: 'origin' };
  const draft = makeDraft({ ...snapshot, selectedGatewayId: '1' }, undefined, plugin);
  assert.equal(draft.gatewayId, '1');
  assert.equal(draft.profile, 'ops');
  assert.equal(draft.deliver, 'origin');
  assert.equal(makeDraft(snapshot, undefined, { ...plugin, availableProfiles: [] }).profile, 'default');
  const job = { ...jobs[0], options: undefined, repeat: '2/5', script: 'go.py', skills: ['daily'] };
  const edit = makeDraft(snapshot, job);
  assert.equal(edit.mode, 'script_agent');
  assert.equal(buildDraft(edit).repeat, '5');
  assert.deepEqual(edit.options.skills, ['daily']);
  assert.equal(buildDraft(makeDraft(snapshot, { ...job, repeat: '1' })).repeat, '1');
  assert.equal(buildDraft({ ...edit, prompt: '', name: '' }).name, 'daily');
});

test('blueprint placeholders encode weekly and weekend schedules without leaking missing values', () => {
  const item = { slug: 'demo', defaultSchedule: '{minute} {hour} * * {dow}', promptTemplate: 'Hi {missing}' };
  for (const [values, dow] of [[{ day: 'saturday' }, '6'], [{ recurrence: 'weekdays' }, '1-5'], [{ recurrence: 'weekends' }, '0,6']]) {
    assert.deepEqual(compileBlueprint(item, values), { schedule: '0 8 * * ' + dow, prompt: 'Hi ' });
  }
});

const ready = (...data) => ({ status: 'ready', data });
const testId = (id) => (n) => n.props?.['data-testid'] === id;

test('list facets separate paused, stale, blocked and delivery failures, and reset when changing tabs', async () => {
  const rows = [
    { enabled: true, overdue: true }, { enabled: false }, { enabled: true, heartbeatAge: 300 },
    { status: 'error', lastStatus: 'blocked_config', lastError: 'setup' },
    { status: 'error', lastStatus: 'delivery_failed', lastDeliveryError: 'offline' },
    { status: 'error', lastFireError: 'schedule' },
  ].map((props, i) => ({ ...jobs[0], jobId: String(i), ...props }));
  const selected = [];
  const { all, change, byType, view } = workspace(null, {
    onSelectTab: (v) => selected.push(v), onSelectProfileFilter: (v) => selected.push(v),
  }, false, { jobsState: ready(...rows, { ...jobs[1], profile: 'other' }), profileFilter: 'bot' });
  const cards = () => all((n) => n.props?.className === 'job-row').map((n) => n.props['data-status']);
  assert.deepEqual(cards(), ['active', 'paused', 'active', 'error', 'error', 'error']);
  for (const [facet, count] of [['active', 2], ['paused', 1], ['error', 3]]) {
    await change(testId('automation-status-filter'), facet);
    assert.equal(cards().length, count);
  }
  await change(byType(FilterTabs), 'blueprints');
  assert.deepEqual(selected, ['all', 'blueprints']);
  view.unmount();
});

test('desktop plugin facet excludes built-ins and searches plugin tags', async () => {
  const plugin = { slug: 'reports', title: 'Report', defaultSchedule: '0 9 * * *', promptTemplate: 'Brief', origin: 'gateway', tags: ['finances'], slots: [] };
  const { change, byType, all, view } = workspace(null, {}, false, { blueprintsState: ready(plugin) });
  await change(byType(FilterTabs), 'blueprints');
  await change(testId('automation-category-filter'), 'plugin');
  await change('automation-search-input', 'finances');
  assert.equal(all(testId('blueprint-launch-btn-reports')).length, 1);
  await change('automation-search-input', 'missing');
  assert.equal(all(testId('blueprint-launch-btn-reports')).length, 0);
  view.unmount();
});

test('live detail keeps cancel available while pending and resolves upstream links within the owner only', async () => {
  setLocale('zh-CN');
  const parent = { ...jobs[0], jobId: 'up', name: 'Upstream' };
  const job = {
    ...jobs[0], icon: 'mail', repeat: '4', nextRunAt: '2035-01-10T00:00:00Z',
    options: cronOptions({ skills: ['brief'], context_from: ['up', 'deleted'], provider: 'custom', pinned: true, model: 'mx' }),
  };
  const key = automationJobKey(job);
  const { next, get, all, click, current, events, view } = workspace({ kind: 'detail', jobKey: key }, {
    readOptions: async () => [{ id: 'r', status: 'blocked_config', delivery: 'unsent', name: 'blocked' }],
    onCopyText: async () => false,
    onDeleteJob: async () => ({ ok: false }),
  }, true, {
    jobsState: ready(job, { ...parent, gatewayId: '1', name: 'Other' }, parent),
    pendingJobIds: [key], runStatesByJobId: { [key]: { phase: 'running', updatedAtMs: 10 } },
  });
  await next();
  assert.equal(get('cron-detail-cancel-run-btn').disabled, false);
  await click('cron-detail-cancel-run-btn');
  assert.ok(events.some(([kind, j]) => kind === 'cancel' && j === job));
  await click('cron-detail-copy-btn');
  assert.equal(events.at(-1)[0], 'notice');
  assert.equal(all((n) => n.props?.className === 'task-skill').length, 1);
  assert.equal(all((n) => n.type === 'code' && n.props.children === 'deleted').length, 1);
  await click((n) => n.type === 'button' && n.props.children?.[0] === 'Upstream');
  assert.equal(current().jobKey, automationJobKey(parent));
  view.unmount();
});

test('legacy, script and paused tasks keep their detail actions if deletion fails', async () => {
  for (const extra of [
    { noAgent: true, script: 'run.sh', enabled: false },
    { icon: 'sun', options: undefined, gatewayId: undefined, repeat: '1', completedRuns: 1 },
  ]) {
    const job = { ...jobs[0], ...extra };
    const key = automationJobKey(job);
    const { next, click, current, view } = workspace({ kind: 'detail', jobKey: key }, {
      onDeleteJob: async () => ({ ok: false }),
    }, true, { aggregate: true, jobsState: ready(job) });
    await next();
    await click('cron-detail-delete-btn');
    await click('cron-confirm-delete-btn');
    assert.equal(current().jobKey, key);
    view.unmount();
  }
});

test('edit decodes calendar plans, preserves zone and invalidates cleared time', async () => {
  for (const [schedule, mode] of [
    ['0 9 * * 2,4', 'weekly'], ['0 9 * * *', 'daily'], ['30 12 5 * *', 'monthly'],
    ['2035-12-12T09:00', 'once'], ['15 8 5 * 2', 'custom'], ['*/5 * * * *', 'custom'],
  ]) {
    const job = { ...jobs[0], schedule, options: cronOptions({ timezone: 'UTC' }) };
    const { click, get, change, byType, view } = workspace({ kind: 'edit', jobKey: automationJobKey(job) }, {}, true, {
      jobsState: ready(job),
    });
    await click('automation-choose-schedule');
    assert.equal(get(byType(SegmentedControl)).value, mode);
    if (mode === 'weekly') {
      await change('automation-schedule-time', '');
      assert.equal(get('automation-apply').disabled, true);
    }
    view.unmount();
  }
});

test('editor validates limits, reports refusals and routes partial saves to the job already created', async () => {
  const results = [new Error('lost'), { ok: false }, { ok: false, message: 'refused' }, { ok: false, jobId: 'same' }];
  const { click, change, events, current, all, view } = workspace({ kind: 'create' }, {
    onCreateJob: async () => {
      const value = results.shift();
      if (value instanceof Error) throw value;
      return value;
    },
  });
  await change('cron-create-prompt', 'brief');
  await click('automation-advanced');
  await change(testId('cron-select-repeatLimit'), 'count');
  for (const invalid of ['0', '1.5']) {
    await change('cron-create-repeat', invalid);
    await click('cron-create-submit-btn');
    assert.equal(results.length, 4);
  }
  await change('cron-create-repeat', '3');
  await change('cron-grace_minutes', '-1');
  await click('cron-create-submit-btn');
  assert.equal(results.length, 4);
  await change('cron-grace_minutes', '');
  for (let i = 0; i < 3; i++) {
    await click('cron-create-submit-btn');
    assert.equal(all((n) => n.props?.role === 'alert').length, 1);
    assert.equal(current().kind, 'create');
  }
  await click('cron-create-submit-btn');
  assert.ok(events.some(([kind]) => kind === 'notice'));
  assert.equal(current().jobKey, automationJobKey(jobs[0]));
  view.unmount();
});

test('manual delivery checks composition, duplicates and invalid addresses before applying', async () => {
  const { get, click, next, all, change, events, view } = workspace({ kind: 'create' });
  await change('cron-create-prompt', 'report');
  await click('automation-choose-delivery');
  const field = (n) => n.props?.placeholder === 'platform:chat_id';
  const enter = async (value, isComposing = false) => {
    get(field).onChange({ target: { value } });
    await next();
    get(field).onKeyDown({ key: 'Enter', nativeEvent: { isComposing }, preventDefault() {} });
    await next();
  };
  const alerts = () => all((n) => n.props?.role === 'alert').length;
  await enter('incomplete', true);
  assert.equal(alerts(), 0);
  await enter('incomplete');
  assert.equal(alerts(), 1);
  await enter('chat:42');
  assert.equal(alerts(), 0);
  await enter('chat:42');
  assert.equal(alerts(), 1);
  await click('automation-option-local');
  await click('automation-apply');
  await click('cron-create-submit-btn');
  assert.equal(events.find(([k]) => k === 'create')[1].deliver, 'chat:42');
  view.unmount();
});

test('upstream and tool selection only stores applied values and clears model defaults', async () => {
  const { change, click, events, view, byType, all } = workspace({ kind: 'create' });
  await change('cron-create-prompt', 'Daily');
  await click('automation-advanced');
  await click('automation-choose-upstream');
  assert.equal(all(testId('automation-option-same')).length, 1);
  await click('automation-option-same');
  await click('automation-apply');
  await click('automation-choose-tools');
  await change(byType(SegmentedControl), 'noTools');
  await change(byType(SegmentedControl), 'chooseTools');
  await change(byType(SegmentedControl), 'allTools');
  await click('automation-apply');
  await click('automation-choose-model');
  const provider = (n) => n.type === Select && n.props.groups?.[0]?.options.some((item) => item.value === 'test');
  await change(provider, 'test');
  assert.equal(all(testId('automation-option-')).length, 0);
  await change(provider, '');
  await click('automation-option-mx');
  await click('automation-option-');
  await click('automation-apply');
  await click('automation-choose-failure');
  await click('automation-option-');
  await click('automation-apply');
  await click('cron-create-submit-btn');
  const { options } = events.find(([k]) => k === 'create')[1];
  assert.deepEqual(options.context_from, ['same']);
  assert.equal(options.enabled_toolsets, null);
  assert.equal(options.failure_deliver, null);
  assert.equal(options.model, null);
  assert.equal(options.provider, null);
  view.unmount();
});

test('gateway failures keep recovery available and a missing schedule prevents an edit', async () => {
  const job = { ...jobs[0], schedule: '' };
  const form = workspace({ kind: 'edit', jobKey: automationJobKey(job) }, {}, true, { jobsState: ready(job) });
  await form.click('cron-create-submit-btn');
  assert.equal(form.all((n) => n.props?.role === 'alert').length, 1);
  assert.equal(form.events.length, 0);
  form.view.unmount();
  const list = workspace(null, {}, false, {
    aggregate: true, jobsState: { status: 'error', message: 'offline' }, blueprintsState: { status: 'loading' },
  });
  assert.equal(list.get((n) => n.props?.role === 'alert').children[0], 'offline');
  list.view.unmount();
});

test('save without returned ID closes create and a non-running pending job disables execution', async () => {
  const form = workspace({ kind: 'create' }, { onCreateJob: async () => ({ ok: true }) });
  await form.change('cron-create-prompt', 'check');
  await form.click('cron-create-submit-btn');
  assert.equal(form.current(), null);
  form.view.unmount();
  const key = automationJobKey(jobs[0]);
  const detail = workspace({ kind: 'detail', jobKey: key }, {}, true, { pendingJobIds: [key] });
  assert.equal(detail.get('cron-detail-run-btn').disabled, true);
  detail.view.unmount();
});
