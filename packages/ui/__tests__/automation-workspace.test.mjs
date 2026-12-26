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

test('mobile back targets the open filter sheet, missing delivery destination is visible in details', async () => {
  const { click, current, view } = workspace(null);
  await click('mobile-auto-filter-btn');
  assert.equal(current()?.kind, 'filters');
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
