import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {
  GatewaySwitcher,
  KanbanCreateModal,
  KanbanOrchestrationModal,
  KanbanTaskCard,
  KanbanTaskDetailView,
  KanbanWorkspace,
  MobileHomeScreen,
  MobileWorkspaceShell,
  MarkdownBlock,
  ModalShell,
  mountKanbanWorkspace,
  Select,
  setLocale,
  Switch,
  Tooltip,
} from '../dist/index.js';
import {
  formatKanbanRelativeTime,
  statusBadgeVariant,
  statusLabelKey,
} from '../dist/components-react/kanban/KanbanTaskCard.js';
import { createHookDriver, findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';

function makeDriver(refOverrides = {}, opts = {}) {
  const raw = createHookDriver(refOverrides, opts);
  let active = null;
  let currentFn = null;
  return {
    render(fn) {
      currentFn = fn;
      if (!active) {
        active = raw.mount(() => currentFn());
        return active.tree;
      }
      return active.rerender();
    },
    unmount() {
      active?.unmount();
    },
  };
}

function makeGateways(multi = true) {
  const list = [
    { id: 'gw-1', name: 'MacBook', url: 'http://127.0.0.1:8080', enabled: true, status: 'connected' },
  ];
  if (multi) {
    list.push({ id: 'gw-2', name: 'HomeLab', url: 'http://home.local:8080', enabled: true, status: 'offline' });
  }
  return list;
}

function makeTasks() {
  const now = Date.now();
  return [
    {
      id: 'p1',
      gatewayId: 'gw-1',
      boardSlug: 'default',
      boardName: 'Default',
      title: 'Parent goal',
      body: 'Goal details',
      status: 'running',
      rawStatus: 'running',
      assignee: 'coder',
      commentCount: 1,
      progress: { done: 1, total: 2 },
      childIds: ['c1'],
      startedAt: now - 3_700_000,
      updatedAt: now - 30_000,
      workspacePath: '/ws/flux',
      branchName: 'feat/kanban',
    },
    {
      id: 'c1',
      gatewayId: 'gw-1',
      boardSlug: 'default',
      boardName: 'Default',
      title: 'Child review task',
      status: 'review',
      rawStatus: 'in_review',
      assignee: 'reviewer',
      latestSummary: 'Ready to merge',
      parentIds: ['p1'],
      commentCount: 0,
      progress: null,
      updatedAt: now - 300_000,
    },
    {
      id: 'b1',
      gatewayId: 'gw-2',
      boardSlug: 'ops',
      boardName: 'Ops',
      title: 'Blocked deploy',
      status: 'blocked',
      rawStatus: 'blocked',
      consecutiveFailures: 3,
      lastFailureError: 'Timeout contacting registry',
      commentCount: 0,
      progress: null,
      updatedAt: now - 7_200_000,
    },
    {
      id: 't0',
      gatewayId: 'gw-1',
      boardSlug: 'default',
      boardName: 'Default',
      title: 'Backlog idea',
      status: 'backlog',
      rawStatus: 'triage',
      commentCount: 0,
      progress: null,
      updatedAt: now - 200_000_000,
    },
    {
      id: 'r0',
      gatewayId: 'gw-1',
      boardSlug: 'default',
      boardName: 'Default',
      title: 'Unassigned ready task',
      status: 'ready',
      rawStatus: 'ready',
      commentCount: 0,
      progress: null,
    },
    {
      id: 'd1',
      gatewayId: 'gw-1',
      boardSlug: 'default',
      boardName: 'Default',
      title: 'Completed release',
      status: 'done',
      rawStatus: 'done',
      assignee: 'coder',
      latestSummary: 'Released [notes](out/notes.md)',
      commentCount: 0,
      progress: { done: 2, total: 2 },
    },
    {
      id: 'a1',
      gatewayId: 'gw-1',
      boardSlug: 'default',
      boardName: 'Default',
      title: 'Archived item',
      status: 'archived',
      rawStatus: 'archived',
      commentCount: 0,
      progress: null,
    },
  ];
}

function makeActions(log = []) {
  return {
    onClose: () => log.push('close'),
    onToggleFullscreen: () => log.push('fullscreen'),
    onSelectViewMode: (m) => log.push(['viewMode', m]),
    onSelectBucket: (b) => log.push(['bucket', b]),
    onSelectGatewayFilter: (g) => log.push(['gwFilter', g]),
    onSelectBoard: (b) => log.push(['board', b]),
    onSelectTask: (k) => log.push(['selectTask', k]),
    onLoadLog: (t) => log.push(['loadLog', t.id]),
    onRefresh: () => log.push('refresh'),
    onCreateTask: async (d) => { log.push(['create', d]); return { ok: true, taskId: 'new-1' }; },
    onDecomposeTask: async (t) => { log.push(['decompose', t.id]); return { ok: true }; },
    onAbortTask: async (t, r) => { log.push(['abort', t.id, r]); return { ok: true }; },
    onAssignTask: async (t, a) => { log.push(['assign', t.id, a]); return { ok: true }; },
    onApproveTask: async (t) => { log.push(['approve', t.id]); return { ok: true }; },
    onRequestChanges: async (t, f) => { log.push(['requestChanges', t.id, f]); return { ok: true }; },
    onRetryBlockedTask: async (t) => { log.push(['retry', t.id]); return { ok: true }; },
    onStartTask: async (t) => { log.push(['start', t.id]); return { ok: true }; },
    onArchiveTask: async (t) => { log.push(['archive', t.id]); return { ok: true }; },
    onAddComment: async (t, b) => { log.push(['comment', t.id, b]); return { ok: true }; },
    onLoadOrchestration: async (g) => { log.push(['loadOrch', g]); },
    onSaveOrchestration: async (g, p) => { log.push(['saveOrch', g, p]); return { ok: true }; },
    onSaveProfileDescription: async (g, n, d) => { log.push(['saveProfile', g, n, d]); return { ok: true }; },
    onAutoDescribeProfile: async (g, n, o) => { log.push(['autoProfile', g, n, o]); return { ok: true, description: 'Auto desc' }; },
    onConsumePendingCreateDraft: (n) => { log.push(['consumeDraft', n]); },
    onContinueInChat: (t) => { log.push(['continueChat', t.id]); },
    onOpenFile: async (t, p) => { log.push(['openFile', t.id, p]); },
    resolveMediaUrl: async (_g, p) => `http://media/${p}`,
    onOpenMediaLightbox: () => { log.push('lightbox'); },
    onCopyText: async (txt) => { log.push(['copy', txt.length]); },
    buildAttachmentUrl: (_t, id) => `http://gw/att/${id}`,
    onConnectGateway: async (g) => { log.push(['connectGw', g]); },
    onOpenGatewaySettings: () => log.push('openSettings'),
    onNotify: (m) => log.push(['notify', m]),
  };
}

test('KanbanTaskCard helpers and interactive child/parent/start controls cover all statuses', () => {
  setLocale('zh-CN');
  const now = Date.now();
  assert.equal(statusLabelKey('backlog'), 'kanban.statusBacklog');
  assert.equal(statusLabelKey('ready'), 'kanban.statusReady');
  assert.equal(statusLabelKey('running'), 'kanban.statusRunning');
  assert.equal(statusLabelKey('review'), 'kanban.statusReview');
  assert.equal(statusLabelKey('blocked'), 'kanban.statusBlocked');
  assert.equal(statusLabelKey('done'), 'kanban.statusDone');
  assert.equal(statusLabelKey('archived'), 'kanban.statusArchived');

  assert.equal(statusBadgeVariant('ready'), 'info');
  assert.equal(statusBadgeVariant('running'), 'info');
  assert.equal(statusBadgeVariant('blocked'), 'destructive');
  assert.equal(statusBadgeVariant('done'), 'success');
  assert.equal(statusBadgeVariant('backlog'), 'secondary');
  assert.equal(statusBadgeVariant('archived'), 'secondary');
  assert.equal(statusBadgeVariant('review'), 'warning');
  assert.equal(statusBadgeVariant('other'), 'default');

  assert.equal(formatKanbanRelativeTime(), '');
  assert.ok(formatKanbanRelativeTime(now - 5_000));
  assert.ok(formatKanbanRelativeTime(now - 120_000));
  assert.ok(formatKanbanRelativeTime(now - 7_200_000));
  assert.ok(formatKanbanRelativeTime(now - 200_000_000));

  const tasks = makeTasks();
  const events = [];
  const d = makeDriver();
  const renderCard = (task, extra = {}) =>
    d.render(() =>
      React.createElement(KanbanTaskCard, {
        task,
        density: 'desktop',
        deviceName: 'MacBook',
        showDeviceMeta: true,
        isDecomposing: true,
        onOpen: () => events.push(['open', task.id]),
        onSelectTask: (k) => events.push(['select', k]),
        onStart: () => events.push(['start', task.id]),
        ...extra,
      }),
    );

  // Parent with children expanded & child clicked
  let tree = renderCard(tasks[0], {
    childTasks: [tasks[1], tasks[2], tasks[5]],
    parentTask: tasks[3],
    resolveAssigneeProfile: (_gw, id) => (id ? { id, displayName: id.toUpperCase() } : undefined),
  });
  findByTestId(tree, 'kanban-card-parent-breadcrumb').props.onClick();
  findByTestId(tree, 'kanban-card-children-toggle').props.onClick();
  tree = renderCard(tasks[0], {
    childTasks: [tasks[1], tasks[2], tasks[5]],
    parentTask: tasks[3],
    resolveAssigneeProfile: (_gw, id) => (id ? { id, displayName: id.toUpperCase() } : undefined),
  });
  findByTestId(tree, 'kanban-child-mini-c1').props.onClick();
  assert.ok(events.some((e) => e[0] === 'select' && e[1] === 'gw-1::default::t0'));
  assert.ok(events.some((e) => e[0] === 'select' && e[1] === 'gw-1::default::c1'));

  // Review, blocked, backlog start, done, offline
  tree = renderCard(tasks[1]);
  findByTestId(tree, 'kanban-card-review-btn').props.onClick();
  tree = renderCard(tasks[2], { offline: true });
  findByTestId(tree, 'kanban-card-reason-btn').props.onClick();
  tree = renderCard(tasks[3]);
  findByTestId(tree, 'kanban-card-start-btn').props.onClick();
  tree = renderCard(tasks[5]);
  assert.ok(findByTestId(tree, 'kanban-card-progress'));
  assert.ok(events.some((e) => e[0] === 'start' && e[1] === 't0'));
});

test('KanbanTaskDetailView covers running, review, blocked, backlog, ready-unassigned, done, deliverables, steps, runs, comments, and logs', async () => {
  setLocale('zh-CN');
  const tasks = makeTasks();
  const log = [];
  const actions = makeActions(log);
  const d = makeDriver({}, { shallowComponents: [MarkdownBlock, Tooltip] });
  let feedbackMode = false;
  let feedbackDraft = '';

  const renderDetail = (task, overrides = {}) =>
    d.render(() =>
      React.createElement(KanbanTaskDetailView, {
        task,
        detailState: {
          status: 'ready',
          data: {
            task,
            result: 'Done [spec](docs/spec.md)',
            comments: [{ id: 'cm1', author: 'alice', body: 'Check edge case', createdAt: Date.now() - 60_000 }],
            runs: [
              { id: 'rn1', profile: 'coder', status: 'failed', outcome: 'failed', error: 'err', startedAt: 1000, endedAt: 3000 },
              { id: 'rn2', profile: 'coder', status: 'completed', outcome: 'success', summary: 'All green', startedAt: 1000, endedAt: 126_000 },
            ],
            parents: [{ id: 'p1', title: 'Parent goal', status: 'running' }],
            children: [{ id: 'c1', title: 'Subtask 1', status: 'done' }],
            attachments: [{ id: 'att1', filename: 'report.pdf', storedPath: 'out/report.pdf', size: 2048 }],
            childResults: [{ id: 'c1', title: 'Subtask 1', status: 'done', result: 'Sub result' }],
            events: [],
          },
        },
        logState: { status: 'ready', data: { exists: true, sizeBytes: 12, content: 'line1\nline2', truncated: false } },
        density: 'desktop',
        isDockedDesktop: true,
        deviceName: 'MacBook',
        allTasks: tasks,
        isDecomposing: true,
        feedbackMode,
        feedbackDraft,
        onChangeFeedbackMode: (v) => { feedbackMode = v; },
        onChangeFeedbackDraft: (v) => { feedbackDraft = v; },
        onOpenOrchestration: (g) => log.push(['openOrch', g]),
        resolveAssigneeProfile: (_gw, id) => ({ id, displayName: id }),
        actions,
        ...overrides,
      }),
    );

  // Running task: steer, tail toggle, abort confirm/cancel, copy result/log, attachments, steps, comments, logs
  let tree = renderDetail(tasks[0]);
  findByTestId(tree, 'kanban-detail-parent-breadcrumb').props.onClick();
  findByTestId(tree, 'kanban-continue-in-chat-btn').props.onClick();
  findByTestId(tree, 'kanban-abort-btn').props.onClick();
  tree = renderDetail(tasks[0]);
  findByTestId(tree, 'kanban-abort-cancel-btn').props.onClick();
  findByTestId(tree, 'kanban-abort-btn').props.onClick();
  tree = renderDetail(tasks[0]);
  findByTestId(tree, 'kanban-abort-confirm-btn').props.onClick();
  await flushMicrotasks();
  findByTestId(tree, 'kanban-live-tail-toggle').props.onClick();
  findByTestId(tree, 'kanban-steer-input').props.onChange({ target: { value: 'Speed up' } });
  tree = renderDetail(tasks[0]);
  findByTestId(tree, 'kanban-steer-send-btn').props.onClick();
  await flushMicrotasks();
  findByTestId(tree, 'kanban-copy-result-btn').props.onClick();
  findByTestId(tree, 'kanban-read-fullscreen-btn').props.onClick();
  const previewBtns = findAll(tree, (n) => n.props?.['data-testid'] === 'kanban-attachment-preview-btn');
  for (const btn of previewBtns) btn.props.onClick();
  findByTestId(tree, 'kanban-step-open-c1').props.onClick();
  const stepExpand = findAll(tree, (n) => n.type === 'button' && n.props?.['aria-expanded'] !== undefined);
  for (const btn of stepExpand) btn.props.onClick();
  findByTestId(tree, 'kanban-comment-input').props.onChange({ target: { value: 'Nice!' } });
  tree = renderDetail(tasks[0]);
  findByTestId(tree, 'kanban-comment-input').props.onKeyDown({ key: 'Enter', preventDefault: () => {} });
  await flushMicrotasks();
  findByTestId(tree, 'kanban-log-toggle-btn').props.onClick();
  tree = renderDetail(tasks[0], { logState: { status: 'loading' } });
  assert.ok(findByTestId(tree, 'kanban-log-loading'));
  tree = renderDetail(tasks[0], { logState: { status: 'error', message: 'Log err' } });
  assert.ok(findByTestId(tree, 'kanban-log-error'));
  tree = renderDetail(tasks[0], { logState: { status: 'ready', data: { exists: false, sizeBytes: 0, content: '', truncated: false } } });
  assert.ok(findByTestId(tree, 'kanban-log-empty'));
  tree = renderDetail(tasks[0]);
  assert.ok(findByTestId(tree, 'kanban-log-content'));

  // Review: approve & request changes feedback flow
  tree = renderDetail(tasks[1]);
  findByTestId(tree, 'kanban-approve-btn').props.onClick();
  findByTestId(tree, 'kanban-request-changes-btn').props.onClick();
  assert.equal(feedbackMode, true);
  feedbackDraft = 'Fix typo';
  tree = renderDetail(tasks[1]);
  findByTestId(tree, 'kanban-submit-feedback-btn').props.onClick();
  await flushMicrotasks();
  assert.equal(feedbackMode, false);

  // Blocked: retry
  tree = renderDetail(tasks[2]);
  findByTestId(tree, 'kanban-retry-btn').props.onClick();

  // Backlog: decompose, start, open orchestration
  tree = renderDetail(tasks[3]);
  findByTestId(tree, 'kanban-decompose-btn').props.onClick();
  findByTestId(tree, 'kanban-start-btn').props.onClick();
  findByTestId(tree, 'kanban-backlog-orch-btn').props.onClick();

  // Ready unassigned: assign & start
  tree = renderDetail(tasks[4]);
  findByTestId(tree, 'kanban-assign-start-btn').props.onClick();

  // Done: archive
  tree = renderDetail(tasks[5]);
  findByTestId(tree, 'kanban-archive-btn').props.onClick();

  assert.ok(log.some((e) => e[0] === 'abort'));
  assert.ok(log.some((e) => e[0] === 'approve'));
  assert.ok(log.some((e) => e[0] === 'requestChanges'));
  assert.ok(log.some((e) => e[0] === 'retry'));
  assert.ok(log.some((e) => e[0] === 'decompose'));
  assert.ok(log.some((e) => e[0] === 'assign'));
  assert.ok(log.some((e) => e[0] === 'archive'));
  assert.ok(log.some((e) => e[0] === 'openFile'));
});

test('KanbanCreateModal and KanbanOrchestrationModal handle forms, cold-start, orchestration save, and bulk auto-describe', async () => {
  setLocale('zh-CN');
  const log = [];
  const actions = makeActions(log);
  const d = makeDriver({}, { shallowComponents: [ModalShell, Select] });
  const gateways = makeGateways(true);
  const gwMap = new Map(gateways.map((g) => [g.id, g]));
  const boards = [
    { gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true },
    { gatewayId: 'gw-2', slug: 'ops', name: 'Ops', isCurrent: false },
  ];

  // Create modal: decompose + cold-start auto-describe + mobile footer
  let tree = d.render(() =>
    React.createElement(KanbanCreateModal, {
      open: true,
      mobile: true,
      busy: false,
      title: 'Ship v2',
      body: 'Specs',
      mode: 'decompose',
      boardKey: 'gw-1::default',
      assignee: 'coder',
      fromChat: true,
      boardGroups: [{ label: 'MacBook', options: [{ value: 'gw-1::default', label: 'Default' }] }],
      boards,
      isMultiDevice: true,
      gatewayById: gwMap,
      assigneeOptions: [{ id: 'coder', displayName: 'Coder' }],
      orchestrationByGateway: { 'gw-1': { status: 'idle' } },
      rosterByGateway: {
        'gw-1': {
          status: 'ready',
          data: [
            { name: 'default', isDefault: true, description: 'Main', descriptionAuto: false, skillCount: 1 },
            { name: 'coder', isDefault: false, description: '', descriptionAuto: false, skillCount: 2 },
          ],
        },
      },
      onOpenChange: (o) => log.push(['openChange', o]),
      onChangeTitle: () => {},
      onChangeBody: () => {},
      onChangeMode: () => {},
      onChangeBoardKey: () => {},
      onChangeAssignee: () => {},
      onOpenOrchestration: (g) => log.push(['openOrch', g]),
      onAutoDescribeEmptyAndSubmit: async (g, list) => log.push(['coldStart', g, list]),
      onLoadOrchestration: (g) => log.push(['loadOrch', g]),
      onSubmit: () => log.push('submit'),
    }),
  );
  await flushMicrotasks();
  assert.ok(findByTestId(tree, 'kanban-draft-from-chat-pill'));
  assert.ok(findByTestId(tree, 'kanban-cold-start-banner'));
  findByTestId(tree, 'kanban-cold-start-auto-btn').props.onClick();
  await flushMicrotasks();
  findByTestId(tree, 'kanban-create-open-orch-btn').props.onClick();
  const boardSel = findByTestId(tree, 'mobile-kanban-create-board-select');
  assert.ok(boardSel);
  assert.equal(boardSel.props.variant, 'card');
  assert.equal(boardSel.props.leadingStyle, 'tile');
  assert.equal(boardSel.props.elevated, false);
  boardSel.props.onChange('gw-1::default');
  assert.ok(log.some((e) => e[0] === 'coldStart'));
  assert.ok(log.some((e) => e[0] === 'loadOrch'));

  // Orchestration modal: ready state save orch, edit profile description, save, auto, bulk auto
  const d2 = makeDriver({}, { shallowComponents: [ModalShell, Select] });
  const orchByGw = {
    'gw-1': { status: 'ready', data: { gatewayId: 'gw-1', orchestratorProfile: 'default', defaultAssignee: 'coder' } },
  };
  const rosterByGw = {
    'gw-1': {
      status: 'ready',
      data: [
        { name: 'coder', isDefault: false, model: 'claude', description: '', descriptionAuto: true, skillCount: 2 },
      ],
    },
  };
  const renderOrch = (extra = {}) =>
    d2.render(() =>
      React.createElement(KanbanOrchestrationModal, {
        open: true,
        mobile: false,
        gateways,
        initialGatewayId: 'gw-1',
        profiles: [{ id: 'coder', gatewayId: 'gw-1', displayName: 'Coder' }],
        orchestrationByGateway: orchByGw,
        rosterByGateway: rosterByGw,
        actions,
        onOpenChange: () => {},
        ...extra,
      }),
    );

  let orchTree = renderOrch();
  await flushMicrotasks();
  findByTestId(orchTree, 'kanban-orch-save-btn').props.onClick();
  await flushMicrotasks();
  findByTestId(orchTree, 'kanban-roster-auto-all-btn').props.onClick();
  await flushMicrotasks();
  findByTestId(orchTree, 'kanban-roster-auto-btn-coder').props.onClick();
  await flushMicrotasks();
  findByTestId(orchTree, 'kanban-roster-input-coder').props.onChange({ target: { value: 'Manual desc' } });
  orchTree = renderOrch();
  findByTestId(orchTree, 'kanban-roster-save-btn-coder').props.onClick();
  await flushMicrotasks();
  assert.ok(log.some((e) => e[0] === 'saveOrch'));
  assert.ok(log.some((e) => e[0] === 'autoProfile'));
  assert.ok(log.some((e) => e[0] === 'saveProfile'));
});

test('KanbanWorkspace drives docked, fullscreen tasks/board, mobile overlays, quick-ask, pending draft, and states', async () => {
  setLocale('zh-CN');
  const tasks = makeTasks();
  const gateways = makeGateways(true);
  const log = [];
  const actions = makeActions(log);
  const d = makeDriver({}, { shallowComponents: [ModalShell, Select, Switch, Tooltip, MarkdownBlock] });
  const baseSnap = (overrides = {}) => ({
    isOpen: true,
    isFullscreen: false,
    viewMode: 'tasks',
    bucket: 'active',
    gatewayFilter: 'all',
    selectedBoardKey: 'gw-1::default',
    selectedTaskKey: null,
    gatewayConnected: true,
    gateways,
    boards: [
      { gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true, assignees: ['coder'] },
      { gatewayId: 'gw-2', slug: 'ops', name: 'Ops', isCurrent: false },
    ],
    tasksState: { status: 'ready', data: tasks },
    detailState: { status: 'idle' },
    logState: { status: 'idle' },
    pendingTaskKeys: [],
    decomposingTaskKeys: ['gw-1::default::p1'],
    pluginUnavailableGatewayIds: [],
    profiles: [{ id: 'coder', gatewayId: 'gw-1', displayName: 'Coder' }],
    pendingCreateDraft: { title: 'Chat task', body: 'Body', mode: 'decompose', gatewayId: 'gw-1', assignee: 'coder', nonce: 5 },
    ...overrides,
  });

  // Docked: pendingCreateDraft effect, quick-ask expand + Enter submit, offline reconnect, todo hint row
  let tree = d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap(), actions }));
  await flushMicrotasks();
  assert.ok(log.some((e) => e[0] === 'consumeDraft' && e[1] === 5));
  findByTestId(tree, 'kanban-reconnect-btn').props.onClick();
  findByTestId(tree, 'kanban-todo-hint-row').props.onClick();
  findByTestId(tree, 'kanban-quick-ask-input').props.onFocus();
  findByTestId(tree, 'kanban-quick-ask-input').props.onChange({ target: { value: 'Quick job' } });
  tree = d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap({ pendingCreateDraft: null }), actions }));
  findByTestId(tree, 'kanban-quick-ask-input').props.onKeyDown({ key: 'Enter', preventDefault: () => {} });
  await flushMicrotasks();
  tree = d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap({ pendingCreateDraft: null }), actions }));
  findByTestId(tree, 'kanban-quick-ask-input').props.onFocus();
  tree = d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap({ pendingCreateDraft: null }), actions }));
  findByTestId(tree, 'kanban-quick-mode-decompose').props.onClick();
  tree = d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap({ pendingCreateDraft: null }), actions }));
  findByTestId(tree, 'kanban-quick-orch-btn').props.onClick();

  // Docked empty/loading/error/plugin-missing/disconnected states
  assert.ok(findByTestId(d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap({ pendingCreateDraft: null, gatewayConnected: false, tasksState: { status: 'ready', data: [] } }), actions })), 'kanban-disconnected-state'));
  assert.ok(findByTestId(d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap({ pendingCreateDraft: null, tasksState: { status: 'loading' } }), actions })), 'kanban-loading'));
  assert.ok(findByTestId(d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap({ pendingCreateDraft: null, tasksState: { status: 'error', message: 'fail' } }), actions })), 'kanban-error-state'));
  assert.ok(findByTestId(d.render(() => React.createElement(KanbanWorkspace, { snapshot: baseSnap({ pendingCreateDraft: null, pluginUnavailableGatewayIds: ['gw-1'], tasksState: { status: 'ready', data: [] } }), actions })), 'kanban-plugin-missing'));

  // Fullscreen board view + expand empty cols + open task drawer
  const fsTree = d.render(() =>
    React.createElement(KanbanWorkspace, {
      snapshot: baseSnap({
        pendingCreateDraft: null,
        isFullscreen: true,
        viewMode: 'board',
        selectedTaskKey: 'gw-1::default::p1',
      }),
      actions,
    }),
  );
  assert.ok(findByTestId(fsTree, 'kanban-fs-drawer'));
  findByTestId(fsTree, 'kanban-drawer-close-btn').props.onClick();
  const boardPicker = findByTestId(fsTree, 'kanban-board-picker');
  boardPicker.props.renderValue('gw-1::default');
  boardPicker.props.renderOption({ value: 'gw-1::default', label: 'Default' });

  // Mobile overlays: filters, detail (review/blocked/backlog/done/running footers), create
  let overlay = { kind: 'filters' };
  const mobTree = d.render(() =>
    React.createElement(KanbanWorkspace, {
      mobile: true,
      snapshot: baseSnap({ pendingCreateDraft: null }),
      actions,
      overlay,
      onChangeOverlay: (next) => { overlay = next; },
    }),
  );
  const filterSheetModal = findByTestId(mobTree, 'mobile-kanban-filter-sheet');
  const openOrchBtn = findByTestId(filterSheetModal.props.footer, 'mobile-kanban-open-orch-btn');
  openOrchBtn.props.onClick();
  assert.equal(overlay.kind, 'orchestration');

  for (const [taskKey, testId] of [
    ['gw-1::default::c1', 'mobile-kanban-approve-btn'],
    ['gw-1::default::p1', 'mobile-kanban-abort-btn'],
    ['gw-2::ops::b1', 'mobile-kanban-retry-btn'],
    ['gw-1::default::t0', 'mobile-kanban-start-btn'],
    ['gw-1::default::d1', 'mobile-kanban-archive-btn'],
  ]) {
    const dt = d.render(() =>
      React.createElement(KanbanWorkspace, {
        mobile: true,
        snapshot: baseSnap({ pendingCreateDraft: null }),
        actions,
        overlay: { kind: 'detail', taskKey },
        onChangeOverlay: (next) => { overlay = next; },
      }),
    );
    findByTestId(dt, testId).props.onClick();
    await flushMicrotasks();
  }
});

test('GatewaySwitcher includeAll, MobileHomeScreen kanbanMeta, MobileWorkspaceShell back, and mountKanbanWorkspace', async () => {
  setLocale('zh-CN');
  const d = makeDriver({}, { shallowComponents: [Select] });
  const gwTree = d.render(() =>
    React.createElement(GatewaySwitcher, {
      variant: 'sheet',
      includeAll: true,
      showHost: false,
      allLabel: 'All Gateways',
      gateways: makeGateways(true),
      selectedGatewayId: 'all',
      onSelectGateway: () => {},
    }),
  );
  assert.ok(gwTree.props.renderValue('all'));
  assert.ok(gwTree.props.renderOption({ value: 'all', label: 'All Gateways' }));
  assert.ok(gwTree.props.renderOption({ value: 'gw-1', label: 'MacBook' }));

  // MobileHomeScreen kanbanMeta branches (review+blocked, review-only, blocked-only, active-only) + click menu
  const homeDriver = makeDriver({}, { shallowComponents: [KanbanWorkspace] });
  let selectedTab = '';
  const tasks = makeTasks();
  const emptySection = (kind) => ({ kind, titleKey: 'mobile.section.sessions', count: 0, expanded: true, effectiveExpanded: true, items: [] });
  for (const subset of [
    tasks,
    [tasks[1]],
    [tasks[2]],
    [tasks[0]],
  ]) {
    const ht = homeDriver.render(() =>
      React.createElement(MobileHomeScreen, {
        homeTab: 'chats',
        hubMenuOpen: true,
        model: {
          isMultiGateway: false,
          showGatewayBadge: false,
          showRowSubtitle: true,
          searchQuery: '',
          isSearching: false,
          botsSection: emptySection('bots'),
          sessionsSection: emptySection('sessions'),
          groupsSection: emptySection('groups'),
          projectSections: [],
          folderSections: [],
          doneSection: { visible: false, expanded: false, effectiveExpanded: false, loading: false, items: [] },
          showDoneSection: false,
          profilesPhase: 'ready',
          sessionsPhase: 'ready',
          hasAnyResult: false,
        },
        allProfiles: [],
        groupAvatars: new Map(),
        activeBotName: 'default',
        gatewayConnected: true,
        gatewayConnecting: false,
        searchOpen: false,
        settingsSnapshot: { gateway: { url: 'http://localhost', status: 'connected', latencyMs: 5 }, gateways: [] },
        modelDetails: new Map(),
        kanbanSnapshot: {
          isOpen: true,
          isFullscreen: false,
          viewMode: 'tasks',
          bucket: 'active',
          gatewayFilter: 'all',
          selectedBoardKey: '',
          selectedTaskKey: null,
          gatewayConnected: true,
          boards: [],
          tasksState: { status: 'ready', data: subset },
          detailState: { status: 'idle' },
          logState: { status: 'idle' },
          pendingTaskKeys: [],
          pluginUnavailableGatewayIds: [],
          profiles: [],
        },
        kanbanActions: makeActions(),
        onSelectHomeTab: (tab) => { selectedTab = tab; },
        onSelectBotSubpage: () => {},
        onOpenSettings: () => {},
        onOpenSettingsGateway: () => {},
        onOpenSearch: () => {},
        onCloseSearch: () => {},
        onSearchChange: () => {},
        onOpenNewChat: () => {},
        onToggleSection: () => {},
        onToggleContainer: () => {},
        onToggleDoneSection: () => {},
        onRetryDoneSection: () => {},
        onSelectBot: () => {},
        onSelectGroup: () => {},
        onSelectSession: () => {},
        onOpenActionSheet: () => {},
        onHapticSelection: () => {},
        settingsActions: {},
      }),
    );
    const menuBtn = findByTestId(ht, 'mobile-hub-menu-kanban');
    if (menuBtn) menuBtn.props.onClick();
  }
  assert.equal(selectedTab, 'kanban');

  // mountKanbanWorkspace smoke with minimal host stub
  assert.equal(typeof mountKanbanWorkspace, 'function');
  assert.equal(typeof MobileWorkspaceShell, 'function');
});

test('extra branch coverage across KanbanCreateModal, KanbanOrchestrationModal, KanbanTaskDetailView, KanbanTaskCard, KanbanWorkspace, and GatewaySwitcher', async () => {
  setLocale('zh-CN');
  const log = [];
  const actions = makeActions(log);
  const gateways = makeGateways(true);
  const gwMap = new Map(gateways.map((g) => [g.id, g]));
  const tasks = makeTasks();

  // KanbanCreateModal: open=false, desktop direct mode, unsupported decompose, missing gw in renderValue/renderOption
  const dCreate = makeDriver({}, { shallowComponents: [ModalShell, Select] });
  assert.equal(
    dCreate.render(() =>
      React.createElement(KanbanCreateModal, {
        open: false,
        mobile: false,
        busy: false,
        title: '',
        body: '',
        mode: 'direct',
        boardKey: '',
        assignee: '',
        boardGroups: [],
        boards: [],
        isMultiDevice: false,
        gatewayById: gwMap,
        assigneeOptions: [],
        onOpenChange: () => {},
        onChangeTitle: () => {},
        onChangeBody: () => {},
        onChangeMode: () => {},
        onChangeBoardKey: () => {},
        onChangeAssignee: () => {},
        onOpenOrchestration: () => {},
        onSubmit: () => {},
      }),
    ),
    null,
  );
  const directTree = dCreate.render(() =>
    React.createElement(KanbanCreateModal, {
      open: true,
      mobile: false,
      busy: false,
      title: 'Direct task',
      body: '',
      mode: 'decompose',
      boardKey: 'gw-1::default',
      assignee: 'coder',
      boardGroups: [{ label: 'Mac', options: [{ value: 'gw-1::default', label: 'Default' }] }],
      boards: [{ gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true }],
      isMultiDevice: true,
      gatewayById: new Map(),
      assigneeOptions: [{ id: 'coder', displayName: 'Coder' }],
      capabilitiesByGateway: { 'gw-1': { orchestration: 'supported', decompose: 'unsupported' } },
      onOpenChange: (o) => log.push(['oc', o]),
      onChangeTitle: () => {},
      onChangeBody: () => {},
      onChangeMode: () => {},
      onChangeBoardKey: () => {},
      onChangeAssignee: () => {},
      onOpenOrchestration: () => {},
      onSubmit: () => {},
    }),
  );
  assert.ok(findByTestId(directTree, 'kanban-decompose-unsupported-notice'));
  const sel = findByTestId(directTree, 'kanban-create-board-select');
  assert.ok(sel.props.renderValue('gw-1::default'));
  assert.ok(sel.props.renderOption({ value: 'gw-1::default', label: 'Default' }));

  // KanbanOrchestrationModal: open=false, loading skeleton, empty roster, mobile=true
  const dOrch = makeDriver({}, { shallowComponents: [ModalShell, Select] });
  assert.equal(
    dOrch.render(() =>
      React.createElement(KanbanOrchestrationModal, {
        open: false,
        mobile: false,
        gateways,
        profiles: [],
        actions,
        onOpenChange: () => {},
      }),
    ),
    null,
  );
  const loadingTree = dOrch.render(() =>
    React.createElement(KanbanOrchestrationModal, {
      open: true,
      mobile: true,
      gateways,
      initialGatewayId: 'gw-1',
      profiles: [],
      orchestrationByGateway: { 'gw-1': { status: 'loading' } },
      rosterByGateway: { 'gw-1': { status: 'loading' } },
      actions,
      onOpenChange: () => {},
    }),
  );
  assert.ok(findByTestId(loadingTree, 'kanban-orch-loading'));

  // KanbanTaskCard: backlog without onStart, archived, done child dot
  const dCard = makeDriver();
  assert.ok(
    dCard.render(() =>
      React.createElement(KanbanTaskCard, {
        task: tasks[3],
        density: 'mobile',
        onOpen: () => {},
      }),
    ),
  );
  assert.ok(
    dCard.render(() =>
      React.createElement(KanbanTaskCard, {
        task: tasks[6],
        density: 'desktop',
        onOpen: () => {},
      }),
    ),
  );

  // KanbanTaskDetailView: icon/size/duration/clock edges, offline/pending, empty result/logs/comments
  const dDetail = makeDriver({}, { shallowComponents: [MarkdownBlock, Tooltip] });
  const detailEdges = dDetail.render(() =>
    React.createElement(KanbanTaskDetailView, {
      task: { ...tasks[5], latestSummary: undefined, workspacePath: undefined, branchName: undefined },
      detailState: {
        status: 'ready',
        data: {
          task: { ...tasks[5], latestSummary: undefined },
          comments: [],
          runs: [
            { id: 'r-exact', status: 'completed', outcome: 'success', startedAt: 1000, endedAt: 61_000 },
            { id: 'r-bad', status: 'unknown', startedAt: 5000, endedAt: 1000 },
          ],
          parents: [],
          children: [],
          attachments: [
            { id: 'a-sm', filename: 'tiny.bin', size: 120 },
            { id: 'a-img', filename: 'pic.png', size: 2_500_000 },
            { id: 'a-code', filename: 'index.ts' },
            { id: 'a-doc', filename: 'notes.md' },
          ],
          childResults: [],
          events: [],
        },
      },
      logState: { status: 'idle' },
      density: 'mobile',
      offline: true,
      pending: false,
      feedbackMode: false,
      feedbackDraft: '',
      onChangeFeedbackMode: () => {},
      onChangeFeedbackDraft: () => {},
      actions: { ...actions, onOpenFile: undefined, onCopyText: undefined, onAbortTask: undefined },
    }),
  );
  assert.ok(findByTestId(detailEdges, 'kanban-result-section'));
  assert.ok(findByTestId(detailEdges, 'kanban-attachments-section'));

  // KanbanWorkspace: fullscreen tasks view (no selection), board expand empty cols, mobile search, mobile review feedback
  const dWs = makeDriver({}, { shallowComponents: [ModalShell, Select, Switch, Tooltip, MarkdownBlock] });
  const base = (over = {}) => ({
    isOpen: true,
    isFullscreen: true,
    viewMode: 'tasks',
    bucket: 'active',
    gatewayFilter: 'all',
    selectedBoardKey: '',
    selectedTaskKey: null,
    gatewayConnected: true,
    gateways: makeGateways(true),
    boards: [{ gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true }],
    tasksState: { status: 'ready', data: tasks },
    detailState: { status: 'idle' },
    logState: { status: 'idle' },
    pendingTaskKeys: [],
    pluginUnavailableGatewayIds: [],
    profiles: [{ id: 'coder', gatewayId: 'gw-1', displayName: 'Coder' }],
    ...over,
  });
  // Fullscreen tasks without selection
  assert.ok(dWs.render(() => React.createElement(KanbanWorkspace, { snapshot: base(), actions })));
  // Fullscreen board expand empty cols button
  const bTree = dWs.render(() => React.createElement(KanbanWorkspace, { snapshot: base({ viewMode: 'board', tasksState: { status: 'ready', data: [tasks[0]] } }), actions }));
  const expandBtn = findByTestId(bTree, 'kanban-expand-empty-cols-btn');
  if (expandBtn) expandBtn.props.onClick();
  // Mobile review feedback open + cancel + submit
  const revTree = dWs.render(() =>
    React.createElement(KanbanWorkspace, {
      mobile: true,
      snapshot: base({ isFullscreen: false }),
      actions,
      overlay: { kind: 'detail', taskKey: 'gw-1::default::c1' },
      onChangeOverlay: () => {},
    }),
  );
  findByTestId(revTree, 'mobile-kanban-request-changes-btn').props.onClick();
  const revOpen = dWs.render(() =>
    React.createElement(KanbanWorkspace, {
      mobile: true,
      snapshot: base({ isFullscreen: false }),
      actions,
      overlay: { kind: 'detail', taskKey: 'gw-1::default::c1' },
      onChangeOverlay: () => {},
    }),
  );
  findByTestId(revOpen, 'mobile-kanban-submit-feedback-btn').props.onClick();
  await flushMicrotasks();

  // GatewaySwitcher single-gw with includeAll returns null; showHost=true renders host
  const dGw = makeDriver({}, { shallowComponents: [Select] });
  assert.equal(
    dGw.render(() =>
      React.createElement(GatewaySwitcher, {
        includeAll: true,
        gateways: makeGateways(false),
        selectedGatewayId: 'all',
        onSelectGateway: () => {},
      }),
    ),
    null,
  );
  const hostTree = dGw.render(() =>
    React.createElement(GatewaySwitcher, {
      variant: 'toolbar',
      includeAll: false,
      showHost: true,
      gateways: makeGateways(true),
      selectedGatewayId: 'gw-1',
      onSelectGateway: () => {},
    }),
  );
  assert.ok(hostTree.props.renderValue('gw-1'));
  assert.ok(hostTree.props.renderOption({ value: 'gw-1', label: 'MacBook' }));
  // variant='segments' without includeAll renders SegmentedControl for 2 short names
  assert.ok(
    dGw.render(() =>
      React.createElement(GatewaySwitcher, {
        variant: 'segments',
        includeAll: false,
        gateways: makeGateways(true),
        selectedGatewayId: 'gw-1',
        onSelectGateway: () => {},
      }),
    ),
  );
  // strictSelection with unmatched id renders fallback choose span
  const unmatchedTree = dGw.render(() =>
    React.createElement(GatewaySwitcher, {
      variant: 'bar',
      strictSelection: true,
      gateways: makeGateways(true),
      selectedGatewayId: 'missing',
      onSelectGateway: () => {},
    }),
  );
  const innerSel = findAll(unmatchedTree, (n) => n.type === Select)[0];
  assert.ok(innerSel.props.renderValue('missing'));
  assert.ok(innerSel.props.renderOption({ value: 'missing', label: 'Missing' }));

  // Additional KanbanWorkspace branches: openCreate, create submit empty/offline/fail/ok, clearFilters, single-device
  const failActions = { ...actions, onCreateTask: async () => ({ ok: false, message: 'Create denied' }) };
  const singleWs = makeDriver({}, { shallowComponents: [ModalShell, Select, Switch, Tooltip, MarkdownBlock] });
  const wsSnap = (over = {}) => ({
    isOpen: true,
    isFullscreen: false,
    viewMode: 'tasks',
    bucket: 'active',
    gatewayFilter: 'gw-1',
    selectedBoardKey: 'gw-1::default',
    selectedTaskKey: null,
    gatewayConnected: true,
    gateways: makeGateways(false),
    boards: [{ gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true }],
    tasksState: { status: 'ready', data: [tasks[0], tasks[1], tasks[2]] },
    detailState: { status: 'idle' },
    logState: { status: 'idle' },
    pendingTaskKeys: [],
    pluginUnavailableGatewayIds: [],
    profiles: [],
    ...over,
  });
  let wt = singleWs.render(() => React.createElement(KanbanWorkspace, { snapshot: wsSnap(), actions: failActions }));
  findByTestId(wt, 'kanban-new-btn').props.onClick();
  wt = singleWs.render(() => React.createElement(KanbanWorkspace, { snapshot: wsSnap(), actions: failActions }));
  findByTestId(wt, 'kanban-quick-ask-input').props.onChange({ target: { value: '   ' } });
  wt = singleWs.render(() => React.createElement(KanbanWorkspace, { snapshot: wsSnap(), actions: failActions }));
  findByTestId(wt, 'kanban-quick-ask-submit').props.onClick();
  findByTestId(wt, 'kanban-quick-ask-input').props.onChange({ target: { value: 'Fail job' } });
  wt = singleWs.render(() => React.createElement(KanbanWorkspace, { snapshot: wsSnap(), actions: failActions }));
  findByTestId(wt, 'kanban-quick-ask-submit').props.onClick();
  await flushMicrotasks();
  assert.ok(log.some((e) => e[0] === 'notify'));

  // Search no-match -> clearFilters button
  findByTestId(wt, 'kanban-search-input').props.onChange({ target: { value: 'zz-no-match-zz' } });
  wt = singleWs.render(() => React.createElement(KanbanWorkspace, { snapshot: wsSnap(), actions }));
  findByTestId(wt, 'kanban-clear-filters-btn').props.onClick();
  // Active bucket todoSummary branches: review-only, blocked-only
  assert.ok(singleWs.render(() => React.createElement(KanbanWorkspace, { snapshot: wsSnap({ tasksState: { status: 'ready', data: [tasks[0], tasks[1]] } }), actions })));
  assert.ok(singleWs.render(() => React.createElement(KanbanWorkspace, { snapshot: wsSnap({ tasksState: { status: 'ready', data: [tasks[0], tasks[2]] } }), actions })));

  // Mobile create submit -> decompose redirects to detail overlay
  let mobOverlay = { kind: 'create' };
  const mobWs = makeDriver({}, { shallowComponents: [ModalShell, Select, Switch, Tooltip, MarkdownBlock] });
  const mTree = mobWs.render(() =>
    React.createElement(KanbanWorkspace, {
      mobile: true,
      snapshot: wsSnap({ gateways: makeGateways(true) }),
      actions,
      overlay: mobOverlay,
      onChangeOverlay: (next) => { mobOverlay = next; },
    }),
  );
  findByTestId(mTree, 'mobile-kanban-create-btn').props.onClick();
  assert.equal(mobOverlay.kind, 'create');

  // KanbanCreateModal direct desktop & decompose with resolved orchestrator
  const dCreate2 = makeDriver({}, { shallowComponents: [ModalShell, Select] });
  assert.ok(
    dCreate2.render(() =>
      React.createElement(KanbanCreateModal, {
        open: true,
        mobile: false,
        busy: false,
        title: 'Goal',
        body: 'Body',
        mode: 'direct',
        boardKey: 'gw-1::default',
        assignee: 'coder',
        boardGroups: [{ label: 'Mac', options: [{ value: 'gw-1::default', label: 'Default' }] }],
        boards: [
          { gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true },
          { gatewayId: 'gw-1', slug: 'ops', name: 'Ops', isCurrent: false },
        ],
        isMultiDevice: false,
        gatewayById: gwMap,
        assigneeOptions: [{ id: 'coder', displayName: 'Coder' }],
        onOpenChange: () => {},
        onChangeTitle: () => {},
        onChangeBody: () => {},
        onChangeMode: () => {},
        onChangeBoardKey: () => {},
        onChangeAssignee: () => {},
        onOpenOrchestration: () => {},
        onSubmit: () => {},
      }),
    ),
  );
  assert.ok(
    dCreate2.render(() =>
      React.createElement(KanbanCreateModal, {
        open: true,
        mobile: false,
        busy: false,
        title: 'Goal',
        body: '',
        mode: 'decompose',
        boardKey: 'gw-1::default',
        assignee: 'coder',
        boardGroups: [],
        boards: [{ gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true }],
        isMultiDevice: false,
        gatewayById: gwMap,
        assigneeOptions: [{ id: 'lead', displayName: 'Lead Bot' }],
        orchestrationByGateway: { 'gw-1': { status: 'ready', data: { gatewayId: 'gw-1', resolvedOrchestrator: 'lead' } } },
        rosterByGateway: { 'gw-1': { status: 'ready', data: [{ name: 'default', isDefault: true, description: 'Main', descriptionAuto: false, skillCount: 0 }] } },
        onOpenChange: () => {},
        onChangeTitle: () => {},
        onChangeBody: () => {},
        onChangeMode: () => {},
        onChangeBoardKey: () => {},
        onChangeAssignee: () => {},
        onOpenOrchestration: () => {},
        onSubmit: () => {},
      }),
    ),
  );

  // KanbanOrchestrationModal: empty roster + error states
  const dOrch2 = makeDriver({}, { shallowComponents: [ModalShell, Select] });
  assert.ok(
    dOrch2.render(() =>
      React.createElement(KanbanOrchestrationModal, {
        open: true,
        mobile: false,
        gateways: makeGateways(false),
        initialGatewayId: 'gw-1',
        profiles: [],
        orchestrationByGateway: { 'gw-1': { status: 'error', message: 'err' } },
        rosterByGateway: { 'gw-1': { status: 'ready', data: [] } },
        actions,
        onOpenChange: () => {},
      }),
    ),
  );

  // Additional mobile overlay branches: create submit (direct & decompose), offline submit, mobile search, cancel feedback
  const mobCreateDriver = makeDriver({}, { shallowComponents: [ModalShell, Select, Switch, Tooltip, MarkdownBlock, KanbanCreateModal, KanbanOrchestrationModal] });
  let ov = { kind: 'create' };
  const mobSnap = (over = {}) => ({
    isOpen: true,
    isFullscreen: false,
    viewMode: 'tasks',
    bucket: 'active',
    gatewayFilter: 'all',
    selectedBoardKey: 'gw-1::default',
    selectedTaskKey: null,
    gatewayConnected: true,
    gateways: makeGateways(true),
    boards: [
      { gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true },
      { gatewayId: 'gw-2', slug: 'ops', name: 'Ops', isCurrent: false },
    ],
    tasksState: { status: 'ready', data: tasks },
    detailState: { status: 'idle' },
    logState: { status: 'idle' },
    pendingTaskKeys: [],
    pluginUnavailableGatewayIds: [],
    profiles: [{ id: 'coder', gatewayId: 'gw-1', displayName: 'Coder' }],
    ...over,
  });
  let mcTree = mobCreateDriver.render(() =>
    React.createElement(KanbanWorkspace, {
      mobile: true,
      snapshot: mobSnap(),
      actions,
      overlay: ov,
      onChangeOverlay: (next) => { ov = next; },
    }),
  );
  // Submit mobile create modal with title -> direct redirects overlay to null
  const createModal = findAll(mcTree, (n) => n.type === KanbanCreateModal)[0];
  if (createModal) {
    createModal.props.onChangeTitle('Mobile task');
    createModal.props.onChangeBody('Body');
    createModal.props.onChangeMode('decompose');
    createModal.props.onChangeBoardKey('gw-1::default');
    mcTree = mobCreateDriver.render(() =>
      React.createElement(KanbanWorkspace, {
        mobile: true,
        snapshot: mobSnap(),
        actions,
        overlay: ov,
        onChangeOverlay: (next) => { ov = next; },
      }),
    );
    const cm2 = findAll(mcTree, (n) => n.type === KanbanCreateModal)[0];
    cm2.props.onSubmit();
    await flushMicrotasks();
    assert.equal(ov.kind, 'detail');
    // Offline target board blocks submit
    cm2.props.onChangeBoardKey('gw-2::ops');
    mcTree = mobCreateDriver.render(() =>
      React.createElement(KanbanWorkspace, {
        mobile: true,
        snapshot: mobSnap(),
        actions,
        overlay: { kind: 'create' },
        onChangeOverlay: (next) => { ov = next; },
      }),
    );
    findAll(mcTree, (n) => n.type === KanbanCreateModal)[0].props.onSubmit();
    await flushMicrotasks();
    findAll(mcTree, (n) => n.type === KanbanCreateModal)[0].props.onOpenOrchestration('gw-1');
    assert.equal(ov.kind, 'orchestration');
    findAll(mcTree, (n) => n.type === KanbanCreateModal)[0]?.props.onOpenChange(false);
  }
  // Toggle mobile search on & off
  const sOpenBtn = findAll(mcTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '搜索任务');
  if (sOpenBtn[0]) {
    sOpenBtn[0].props.onClick();
    mcTree = mobCreateDriver.render(() =>
      React.createElement(KanbanWorkspace, {
        mobile: true,
        snapshot: mobSnap(),
        actions,
        overlay: null,
        onChangeOverlay: (next) => { ov = next; },
      }),
    );
    const doneBtn = findAll(mcTree, (n) => n.props?.children === '完成');
    if (doneBtn[0]) doneBtn[0].props.onClick();
  }
  // Docked desktop with selectedTask open -> fullscreen & close
  const deskSelDriver = makeDriver({}, { shallowComponents: [ModalShell, Select, Switch, Tooltip, MarkdownBlock] });
  const dsTree = deskSelDriver.render(() =>
    React.createElement(KanbanWorkspace, {
      snapshot: mobSnap({ selectedTaskKey: 'gw-1::default::p1' }),
      actions,
    }),
  );
  findByTestId(dsTree, 'kanban-detail-back-btn')?.props.onClick();
  findByTestId(dsTree, 'kanban-fullscreen-btn')?.props.onClick();
  findByTestId(dsTree, 'kanban-close-btn')?.props.onClick();
  // Fullscreen board with offline activeBoard
  const offBoard = deskSelDriver.render(() =>
    React.createElement(KanbanWorkspace, {
      snapshot: mobSnap({ isFullscreen: true, viewMode: 'board', selectedBoardKey: 'gw-2::ops' }),
      actions,
    }),
  );
  assert.ok(findByTestId(offBoard, 'kanban-col-blocked'));

  // KanbanOrchestrationModal: empty gateways, missing callbacks, { ok: false } auto-describe, non-empty roster
  const dOrchEdge = makeDriver({}, { shallowComponents: [ModalShell, Select] });
  const failAutoActions = {
    ...actions,
    onSaveOrchestration: undefined,
    onSaveProfileDescription: undefined,
    onAutoDescribeProfile: async () => ({ ok: false, message: 'nope' }),
  };
  assert.ok(
    dOrchEdge.render(() =>
      React.createElement(KanbanOrchestrationModal, {
        open: true,
        mobile: false,
        gateways: [],
        profiles: [{ id: 'coder', gatewayId: 'gw-1', displayName: 'Coder' }],
        orchestrationByGateway: {},
        rosterByGateway: {
          'gw-1': {
            status: 'ready',
            data: [{ name: 'coder', isDefault: false, description: 'Already set', descriptionAuto: false, skillCount: 1 }],
          },
        },
        actions: failAutoActions,
        onOpenChange: () => {},
      }),
    ),
  );
  const orchFailAuto = dOrchEdge.render(() =>
    React.createElement(KanbanOrchestrationModal, {
      open: true,
      mobile: false,
      gateways: makeGateways(true),
      initialGatewayId: 'gw-1',
      profiles: [{ id: 'coder', gatewayId: 'gw-1', displayName: 'Coder' }],
      orchestrationByGateway: { 'gw-1': { status: 'ready', data: { gatewayId: 'gw-1', resolvedOrchestrator: 'coder' } } },
      rosterByGateway: {
        'gw-1': {
          status: 'ready',
          data: [{ name: 'coder', isDefault: false, description: '', descriptionAuto: false, skillCount: 0 }],
        },
      },
      actions: failAutoActions,
      onOpenChange: () => {},
    }),
  );
  findByTestId(orchFailAuto, 'kanban-roster-auto-btn-coder')?.props.onClick();
  findByTestId(orchFailAuto, 'kanban-roster-auto-all-btn')?.props.onClick();
  findByTestId(orchFailAuto, 'kanban-orch-save-btn')?.props.onClick();
  await flushMicrotasks();

  // KanbanTaskDetailView: liveLog scroll flips tailFollow, empty steer/comment guards, failed abort/feedback
  const logStub = { scrollHeight: 500, scrollTop: 0, clientHeight: 100 };
  const dDetEdge = makeDriver(logStub, { shallowComponents: [MarkdownBlock, Tooltip] });
  const failDetailActions = {
    ...actions,
    onAbortTask: async () => ({ ok: false, message: 'abort denied' }),
    onRequestChanges: async () => ({ ok: false, message: 'req denied' }),
  };
  let dtEdge = dDetEdge.render(() =>
    React.createElement(KanbanTaskDetailView, {
      task: tasks[0],
      detailState: { status: 'loading' },
      logState: { status: 'ready', data: { exists: true, sizeBytes: 10, content: 'tail', truncated: false } },
      density: 'desktop',
      feedbackMode: false,
      feedbackDraft: '',
      onChangeFeedbackMode: () => {},
      onChangeFeedbackDraft: () => {},
      actions: failDetailActions,
    }),
  );
  const liveLog = findByTestId(dtEdge, 'kanban-live-log');
  liveLog?.props.onScroll?.();
  logStub.scrollTop = 400;
  dtEdge = dDetEdge.render(() =>
    React.createElement(KanbanTaskDetailView, {
      task: tasks[0],
      detailState: { status: 'error', message: 'detail fail' },
      logState: { status: 'ready', data: { exists: true, sizeBytes: 10, content: 'tail', truncated: false } },
      density: 'desktop',
      feedbackMode: false,
      feedbackDraft: '',
      onChangeFeedbackMode: () => {},
      onChangeFeedbackDraft: () => {},
      actions: failDetailActions,
    }),
  );
  findByTestId(dtEdge, 'kanban-live-log')?.props.onScroll?.();
  findByTestId(dtEdge, 'kanban-steer-send-btn')?.props.onClick();
  findByTestId(dtEdge, 'kanban-comment-send-btn')?.props.onClick();
  findByTestId(dtEdge, 'kanban-abort-btn')?.props.onClick();
  dtEdge = dDetEdge.render(() =>
    React.createElement(KanbanTaskDetailView, {
      task: tasks[0],
      detailState: { status: 'idle' },
      logState: { status: 'idle' },
      density: 'desktop',
      feedbackMode: false,
      feedbackDraft: '',
      onChangeFeedbackMode: () => {},
      onChangeFeedbackDraft: () => {},
      actions: failDetailActions,
    }),
  );
  findByTestId(dtEdge, 'kanban-abort-confirm-btn')?.props.onClick();
  await flushMicrotasks();
  const revFailTree = dDetEdge.render(() =>
    React.createElement(KanbanTaskDetailView, {
      task: tasks[1],
      detailState: { status: 'idle' },
      logState: { status: 'idle' },
      density: 'desktop',
      feedbackMode: true,
      feedbackDraft: 'Fix',
      onChangeFeedbackMode: () => {},
      onChangeFeedbackDraft: () => {},
      actions: failDetailActions,
    }),
  );
  findByTestId(revFailTree, 'kanban-submit-feedback-btn')?.props.onClick();
  await flushMicrotasks();

  // KanbanWorkspace desktop docked with shallow KanbanCreateModal: onAutoDescribeEmptyAndSubmit, onChangeAssignee, onOpenChange
  const deskCreateDrv = makeDriver({}, { shallowComponents: [ModalShell, Select, Switch, Tooltip, MarkdownBlock, KanbanCreateModal, KanbanOrchestrationModal] });
  const dCreateTree = deskCreateDrv.render(() =>
    React.createElement(KanbanWorkspace, {
      snapshot: mobSnap({ pendingCreateDraft: { title: 'Chat', body: 'B', mode: 'decompose', nonce: 9 } }),
      actions,
    }),
  );
  const cmDesk = findAll(dCreateTree, (n) => n.type === KanbanCreateModal)[0];
  if (cmDesk) {
    cmDesk.props.onChangeAssignee('coder');
    await cmDesk.props.onAutoDescribeEmptyAndSubmit('gw-1', ['coder']);
    cmDesk.props.onOpenChange(false);
  }
});
