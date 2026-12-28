import test from 'node:test';
import assert from 'node:assert/strict';
import { createKanbanService } from '../../dist/renderer/services/kanbanService.mjs';

function createMockState() {
  return {
    isKanbanOpen: false,
    isAutomationOpen: false,
    inspectorFullscreen: false,
    kanbanViewMode: 'tasks',
    kanbanBucket: 'active',
    kanbanGatewayFilter: 'all',
    kanbanSelectedBoardKey: '',
    kanbanSelectedTaskKey: null,
    kanbanBoards: [],
    kanbanTasksState: { status: 'idle' },
    kanbanDetailState: { status: 'idle' },
    kanbanLogState: { status: 'idle' },
    kanbanPendingTaskKeys: [],
    kanbanDecomposingTaskKeys: [],
    kanbanPluginUnavailableGatewayIds: [],
    kanbanOrchestrationByGateway: {},
    kanbanRosterByGateway: {},
    kanbanCapabilitiesByGateway: {},
    kanbanPendingCreateDraft: null,
  };
}

test('kanbanService aggregates boards across gateways and handles 404 plugin missing gracefully', async () => {
  const state = createMockState();
  const toasts = [];
  const svc = createKanbanService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: (m) => toasts.push(m),
    getConnectedGatewayIds: () => ['gw-a', 'gw-b'],
    getRestTarget: (gw) => ({ baseUrl: `http://${gw}.local:8080` }),
    getHttpProxy: () => async ({ baseUrl, path }) => {
      if (baseUrl.includes('gw-b')) {
        throw Object.assign(new Error('404 Not Found'), { status: 404 });
      }
      if (path === '/api/plugins/kanban/boards') {
        return { current: 'default', boards: [{ slug: 'default', name: 'Default' }] };
      }
      if (path === '/api/plugins/kanban/board') {
        return {
          columns: [
            { name: 'in_review', tasks: [{ id: 't1', title: 'Review me' }] },
          ],
        };
      }
      return {};
    },
  });

  await svc.refresh();
  assert.equal(state.kanbanTasksState.status, 'ready');
  assert.equal(state.kanbanTasksState.data.length, 1);
  assert.equal(state.kanbanTasksState.data[0].gatewayId, 'gw-a');
  assert.deepEqual(state.kanbanPluginUnavailableGatewayIds, ['gw-b']);
  svc.dispose();
});

test('kanbanService approves task, posts comment, and preserves offline cache on disconnect', async () => {
  const state = createMockState();
  const calls = [];
  let connected = ['gw-a'];
  const svc = createKanbanService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    getConnectedGatewayIds: () => connected,
    getRestTarget: (gw) => (gw === 'gw-a' ? { baseUrl: 'http://gw-a.local:8080' } : null),
    getHttpProxy: () => async ({ path, method, body }) => {
      calls.push({ path, method: method ?? 'GET', body });
      if (path === '/api/plugins/kanban/boards') {
        return { current: 'default', boards: [{ slug: 'default', name: 'Default' }] };
      }
      if (path === '/api/plugins/kanban/board') {
        return { columns: [{ name: 'in_review', tasks: [{ id: 't1', title: 'Ship v1' }] }] };
      }
      if (path === '/api/plugins/kanban/tasks/t1') {
        return { task: { id: 't1', title: 'Ship v1', status: 'done' }, comments: [], runs: [], links: { children: [], parents: [] } };
      }
      return {};
    },
  });

  await svc.refresh();
  const task = state.kanbanTasksState.data[0];
  const approveRes = await svc.approveTask(task);
  assert.equal(approveRes.ok, true);
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.path === '/api/plugins/kanban/tasks/t1' && c.body?.status === 'done'));

  // Disconnect keeps cached task
  connected = [];
  await svc.refresh();
  assert.equal(state.kanbanTasksState.status, 'ready');
  assert.equal(state.kanbanTasksState.data.length, 1);
  svc.dispose();
});

test('kanbanService sends Hermes create payload, surfaces gateway warning, and assigns unassigned ready tasks', async () => {
  const state = createMockState();
  const calls = [];
  const toasts = [];
  const svc = createKanbanService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: (m) => toasts.push(m),
    getConnectedGatewayIds: () => ['gw-a'],
    getRestTarget: () => ({ baseUrl: 'http://gw-a.local:8080' }),
    getHttpProxy: () => async ({ path, method, body }) => {
      calls.push({ path, method: method ?? 'GET', body });
      if (path === '/api/plugins/kanban/boards') {
        return { current: 'default', boards: [{ slug: 'default', name: 'Default' }] };
      }
      if (path === '/api/plugins/kanban/board') {
        return {
          assignees: ['default', 'coder'],
          columns: [{ name: 'ready', tasks: [{ id: 't-unassigned', title: 'Needs owner', status: 'ready' }] }],
        };
      }
      if (path === '/api/plugins/kanban/tasks') {
        return { task: { id: 't-new', title: 'Hello', status: 'ready' }, warning: 'Dispatcher disabled' };
      }
      return {};
    },
  });

  await svc.refresh();
  assert.deepEqual(state.kanbanBoards[0].assignees, ['default', 'coder']);

  const createRes = await svc.createTask({ title: 'Hello', assignee: 'default', autoStart: true });
  assert.equal(createRes.ok, true);
  assert.ok(calls.some((c) => c.method === 'POST' && c.path === '/api/plugins/kanban/tasks' && c.body?.triage === false && c.body?.assignee === 'default'));
  assert.ok(toasts.includes('Dispatcher disabled'));

  calls.length = 0;
  const assignRes = await svc.assignTask(state.kanbanTasksState.data[0], 'coder');
  assert.equal(assignRes.ok, true);
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.path === '/api/plugins/kanban/tasks/t-unassigned' && c.body?.assignee === 'coder' && c.body?.status === 'ready'));
  assert.ok(calls.some((c) => c.method === 'POST' && c.path === '/api/plugins/kanban/dispatch'));
  svc.dispose();
});

test('kanbanService handles smart decompose with 120s timeout/noRetry, granular 404 capability degradation, abort, orchestration, and chat draft', async () => {
  const state = createMockState();
  const calls = [];
  const toasts = [];
  let decompose404 = false;

  const svc = createKanbanService({
    getState: () => state,
    render: () => {},
    t: (k, p) => (p ? `${k}:${JSON.stringify(p)}` : k),
    showToast: (m) => toasts.push(m),
    getConnectedGatewayIds: () => ['gw-a'],
    getRestTarget: () => ({ baseUrl: 'http://gw-a.local:8080' }),
    getHttpProxy: () => async (opts) => {
      calls.push(opts);
      const { path, method = 'GET' } = opts;
      if (path === '/api/plugins/kanban/boards') {
        return { current: 'default', boards: [{ slug: 'default', name: 'Default' }] };
      }
      if (path === '/api/plugins/kanban/board') {
        return { columns: [{ name: 'running', tasks: [{ id: 'r1', title: 'Long job', status: 'running' }] }] };
      }
      if (path === '/api/plugins/kanban/tasks' && method === 'POST') {
        return { task: { id: 'p1', title: 'Big goal', status: 'triage' } };
      }
      if (path === '/api/plugins/kanban/tasks/p1/decompose') {
        if (decompose404) throw Object.assign(new Error('404 Not Found'), { status: 404 });
        return { ok: true, task_id: 'p1', fanout: 3, child_ids: ['c1', 'c2', 'c3'] };
      }
      if (path === '/api/plugins/kanban/orchestration' && method === 'GET') {
        return { explicit: { orchestrator_profile: 'lead', default_assignee: 'coder' }, resolved: {} };
      }
      if (path === '/api/plugins/kanban/orchestration' && method === 'PUT') {
        return { explicit: opts.body, resolved: {} };
      }
      if (path === '/api/plugins/kanban/profiles') {
        return { profiles: [{ name: 'coder', is_default: false, description: '', description_auto: false, skill_count: 1 }] };
      }
      if (path === '/api/plugins/kanban/profiles/coder/describe-auto') {
        return { ok: true, profile: 'coder', description: 'Writes TypeScript and tests' };
      }
      if (path === '/api/plugins/kanban/tasks/r1/log') {
        return { exists: true, size_bytes: 12, content: 'hello stream', truncated: false };
      }
      return {};
    },
  });

  await svc.refresh();
  const res = await svc.createTask({ title: 'Big goal', mode: 'decompose' });
  assert.equal(res.ok, true);
  assert.equal(res.taskId, 'p1');
  const createCall = calls.find((c) => c.path === '/api/plugins/kanban/tasks' && c.method === 'POST');
  assert.equal(createCall.body.triage, true);
  assert.equal(createCall.body.assignee, undefined);
  const decompCall = calls.find((c) => c.path === '/api/plugins/kanban/tasks/p1/decompose');
  assert.equal(decompCall.timeoutMs, 120_000);
  assert.equal(decompCall.noRetry, true);
  assert.equal(state.kanbanCapabilitiesByGateway['gw-a'].decompose, 'supported');
  assert.deepEqual(state.kanbanDecomposingTaskKeys, []);

  // 404 on /decompose degrades ONLY capability, never poisoning pluginUnavailableGatewayIds
  decompose404 = true;
  await svc.decomposeTask({ id: 'p1', gatewayId: 'gw-a', boardSlug: 'default', boardName: 'Default', title: 'Big goal', status: 'backlog', rawStatus: 'triage', commentCount: 0, progress: null });
  assert.equal(state.kanbanCapabilitiesByGateway['gw-a'].decompose, 'unsupported');
  assert.deepEqual(state.kanbanPluginUnavailableGatewayIds, []);

  // Silent log load does not transition through 'loading'
  state.kanbanLogState = { status: 'ready', data: { exists: true, sizeBytes: 5, content: 'prev', truncated: false } };
  await svc.loadTaskLog(state.kanbanTasksState.data[0], { silent: true });
  assert.equal(state.kanbanLogState.status, 'ready');
  assert.equal(state.kanbanLogState.data.content, 'hello stream');

  // Abort calls reclaim + PATCH blocked without /dispatch
  calls.length = 0;
  const abortRes = await svc.abortTask(state.kanbanTasksState.data[0], 'Stop now');
  assert.equal(abortRes.ok, true);
  assert.ok(calls.some((c) => c.path === '/api/plugins/kanban/tasks/r1/reclaim'));
  assert.ok(calls.some((c) => c.path === '/api/plugins/kanban/tasks/r1' && c.method === 'PATCH' && c.body?.status === 'blocked'));
  assert.ok(!calls.some((c) => c.path === '/api/plugins/kanban/dispatch'));

  // Orchestration + profile auto-describe
  await svc.loadOrchestration('gw-a');
  assert.equal(state.kanbanOrchestrationByGateway['gw-a'].status, 'ready');
  assert.equal(state.kanbanRosterByGateway['gw-a'].status, 'ready');
  await svc.saveOrchestration('gw-a', { orchestratorProfile: 'default', defaultAssignee: 'coder' });
  const autoRes = await svc.autoDescribeProfile('gw-a', 'coder', true);
  assert.equal(autoRes.ok, true);
  assert.equal(state.kanbanRosterByGateway['gw-a'].data[0].description, 'Writes TypeScript and tests');
  const autoCall = calls.find((c) => c.path === '/api/plugins/kanban/profiles/coder/describe-auto');
  assert.equal(autoCall.timeoutMs, 120_000);
  assert.equal(autoCall.noRetry, true);

  // Chat -> Kanban draft nonce lifecycle
  svc.requestCreateFromMessage({
    content: '# Ship v2\n1. Build API\n2. Ship UI',
    gatewayId: 'gw-a',
    assignee: 'coder',
  });
  assert.equal(state.kanbanPendingCreateDraft.mode, 'decompose');
  assert.equal(state.kanbanPendingCreateDraft.title, 'Ship v2');
  const nonce = state.kanbanPendingCreateDraft.nonce;
  svc.consumePendingCreateDraft(nonce);
  assert.equal(state.kanbanPendingCreateDraft, null);
  svc.dispose();
});

test('kanbanService covers lifecycle, polling, mutations, errors, offline, and orchestration/profile branches', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
  const state = createMockState();
  const toasts = [];
  const hooks = { open: 0, close: 0, fs: 0, render: 0, customOpen: 0 };
  let connected = ['gw-a'];
  let mode = 'ok';
  let proxyAvailable = true;
  let ticketVal = 'tk-1';

  const svc = createKanbanService({
    getState: () => state,
    render: () => { hooks.render += 1; },
    t: (k, p) => (p ? `${k}:${JSON.stringify(p)}` : k),
    showToast: (m) => toasts.push(m),
    getConnectedGatewayIds: () => connected,
    getRestTarget: (gw) => (gw === 'gw-a' ? { baseUrl: 'http://gw-a.local:8080', ticket: ticketVal } : null),
    getHttpProxy: () => (proxyAvailable ? async (opts) => {
      const { path, method = 'GET' } = opts;
      if (mode === 'fail-all') throw new Error('gateway down');
      if (mode === 'boards-empty' && path === '/api/plugins/kanban/boards') return { boards: [] };
      if (mode === 'board-404' && path === '/api/plugins/kanban/board') {
        throw Object.assign(new Error('404'), { status: 404 });
      }
      if (path === '/api/plugins/kanban/boards') {
        return { current: 'default', boards: [{ slug: 'default', name: 'Default' }] };
      }
      if (path === '/api/plugins/kanban/board') {
        return {
          columns: [
            { name: 'ready', tasks: [{ id: 'r1', title: 'Run one', status: 'running' }] },
            { name: 'review', tasks: [{ id: 'v1', title: 'Review one', status: 'review' }, { id: 'v2', title: 'Review two', status: 'review' }] },
            { name: 'blocked', tasks: [{ id: 'b1', title: 'Blocked one', status: 'blocked' }] },
          ],
        };
      }
      if (path === '/api/plugins/kanban/tasks/r1' && method === 'GET') {
        if (mode === 'detail-err') throw new Error('detail failed');
        return { task: { id: 'r1', title: 'Run one', status: 'running' }, comments: [], runs: [], links: { children: [], parents: [] } };
      }
      if (path === '/api/plugins/kanban/tasks/v2' && method === 'GET') {
        return { task: { id: 'v2', title: 'Review two', status: 'review' }, comments: [], runs: [], links: { children: [], parents: [] } };
      }
      if (path === '/api/plugins/kanban/tasks/r1/log') {
        if (mode === 'log-err') throw new Error('log failed');
        return { exists: true, size_bytes: 4, content: 'logs', truncated: false };
      }
      if (path === '/api/plugins/kanban/tasks/b1/reclaim') {
        if (mode === 'reclaim-404') throw Object.assign(new Error('404'), { status: 404 });
        if (mode === 'reclaim-500') throw Object.assign(new Error('500 boom'), { status: 500 });
        return {};
      }
      if (path === '/api/plugins/kanban/tasks/r1/reclaim') {
        if (mode === 'abort-404') throw Object.assign(new Error('404'), { status: 404 });
        if (mode === 'abort-500') throw Object.assign(new Error('500 boom'), { status: 500 });
        return {};
      }
      if (path === '/api/plugins/kanban/tasks/r1/decompose') {
        if (mode === 'decomp-fail') return { ok: false, task_id: 'r1', reason: 'bad prompt' };
        if (mode === 'decomp-err') throw new Error('decomp crash');
        return { ok: true, task_id: 'r1', fanout: 0, child_ids: ['c1', 'c2'] };
      }
      if (path === '/api/plugins/kanban/tasks' && method === 'POST') {
        if (mode === 'create-err') throw new Error('create failed');
        return { task: { id: 'new1', title: 'Goal', status: 'triage' } };
      }
      if (path === '/api/plugins/kanban/orchestration' && method === 'GET') {
        if (mode === 'orch-404') throw Object.assign(new Error('404'), { status: 404 });
        return { explicit: { orchestrator_profile: 'default' } };
      }
      if (path === '/api/plugins/kanban/orchestration' && method === 'PUT') {
        if (mode === 'orch-404') throw Object.assign(new Error('404'), { status: 404 });
        return { explicit: opts.body };
      }
      if (path === '/api/plugins/kanban/profiles' && method === 'GET') {
        if (mode === 'orch-404') throw Object.assign(new Error('404'), { status: 404 });
        return { profiles: [{ name: 'coder', is_default: false, description: 'old', description_auto: true, skill_count: 1 }] };
      }
      if (path === '/api/plugins/kanban/profiles/coder' && method === 'PATCH') {
        if (mode === 'prof-err') throw new Error('patch failed');
        return {};
      }
      if (path === '/api/plugins/kanban/profiles/coder/describe-auto') {
        if (mode === 'auto-fail') return { ok: false, profile: 'coder', reason: 'rate limited' };
        if (mode === 'auto-err') throw new Error('auto boom');
        return { ok: true, profile: 'coder', description: 'new desc' };
      }
      if (path === '/api/plugins/kanban/dispatch') throw new Error('dispatch ignored');
      return {};
    } : null),
    onOpenDesktopRightPod: () => { hooks.open += 1; },
    onCloseDesktopRightPod: () => { hooks.close += 1; },
    onToggleDesktopFullscreen: () => { hooks.fs += 1; },
    boardPollMs: 8000,
    detailPollMs: 4000,
    runningPollMs: 2500,
  });

  // UI state selectors
  svc.selectViewMode('board');
  assert.equal(state.kanbanViewMode, 'board');
  svc.selectBucket('todo');
  assert.equal(state.kanbanBucket, 'todo');
  svc.selectGatewayFilter('gw-a');
  assert.equal(state.kanbanGatewayFilter, 'gw-a');
  svc.selectBoard('gw-a::default');
  assert.equal(state.kanbanSelectedBoardKey, 'gw-a::default');
  svc.toggleFullscreen();
  assert.equal(hooks.fs, 1);

  // Disconnected refresh with empty cache
  connected = [];
  await svc.refresh();
  assert.deepEqual(state.kanbanTasksState, { status: 'ready', data: [] });
  assert.equal((await svc.createTask({ title: 'No gw' })).ok, false);

  // Error refresh when connected & empty cache
  connected = ['gw-a'];
  mode = 'fail-all';
  await svc.refresh();
  assert.equal(state.kanbanTasksState.status, 'error');

  // Empty boards fallback to default + board 404 handling
  mode = 'boards-empty';
  await svc.refresh();
  assert.equal(state.kanbanBoards[0].slug, 'default');
  mode = 'board-404';
  state.kanbanBoards = [];
  state.kanbanTasksState = { status: 'idle' };
  await svc.refresh();
  assert.deepEqual(state.kanbanPluginUnavailableGatewayIds, ['gw-a']);

  // Open workspace + adaptive polling (board 8s, detail 4s, running 2.5s)
  mode = 'ok';
  state.kanbanTasksState = { status: 'idle' };
  const flush = async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };
  svc.openWorkspace();
  assert.equal(hooks.open, 1);
  await svc.refresh();
  await flush();
  state.kanbanSelectedTaskKey = null;
  svc.selectTask(null);
  assert.equal(state.kanbanDetailState.status, 'idle');
  t.mock.timers.tick(8000);
  await flush();

  const runningTask = state.kanbanTasksState.data.find((x) => x.id === 'r1');
  const reviewTask = state.kanbanTasksState.data.find((x) => x.id === 'v1');
  const blockedTask = state.kanbanTasksState.data.find((x) => x.id === 'b1');

  svc.selectTask('gw-a::default::r1');
  await flush();
  assert.equal(state.kanbanDetailState.status, 'ready');
  assert.equal(state.kanbanLogState.status, 'ready');
  t.mock.timers.tick(2500);
  await flush();

  // Detail & log error branches (non-silent vs silent)
  mode = 'detail-err';
  await svc.loadTaskDetail(runningTask);
  assert.equal(state.kanbanDetailState.status, 'error');
  await svc.loadTaskDetail(runningTask, { silent: true });
  mode = 'log-err';
  await svc.loadTaskLog(runningTask);
  assert.equal(state.kanbanLogState.status, 'error');
  await svc.loadTaskLog(runningTask, { silent: true });

  // Fullscreen approve advances to next review/blocked task
  mode = 'ok';
  state.inspectorFullscreen = true;
  state.kanbanViewMode = 'tasks';
  state.kanbanSelectedTaskKey = 'gw-a::default::v1';
  const appRes = await svc.approveTask(reviewTask);
  assert.equal(appRes.ok, true);
  assert.equal(state.kanbanSelectedTaskKey, 'gw-a::default::v2');

  // requestChanges, retryBlocked (404 degrade & 500 error), start, archive, comment
  assert.equal((await svc.requestChanges(reviewTask, 'Need tests')).ok, true);
  mode = 'reclaim-404';
  assert.equal((await svc.retryBlockedTask(blockedTask)).ok, true);
  mode = 'reclaim-500';
  assert.equal((await svc.retryBlockedTask(blockedTask)).ok, false);
  mode = 'ok';
  assert.equal((await svc.startTask(blockedTask)).ok, true);
  assert.equal((await svc.addComment(runningTask, 'Ping')).ok, true);
  assert.equal((await svc.archiveTask(reviewTask)).ok, true);
  assert.equal(state.kanbanSelectedTaskKey, null);

  // Abort 404 degrade vs 500 error
  mode = 'abort-404';
  assert.equal((await svc.abortTask(runningTask)).ok, true);
  mode = 'abort-500';
  assert.equal((await svc.abortTask(runningTask)).ok, false);

  // Create error & decompose fail/err branches (via createTask & decomposeTask)
  mode = 'create-err';
  assert.equal((await svc.createTask({ title: 'Fail' })).ok, false);
  mode = 'decomp-fail';
  assert.equal((await svc.decomposeTask(runningTask)).ok, false);
  assert.equal((await svc.createTask({ title: 'G', mode: 'decompose' })).ok, true);
  mode = 'decomp-err';
  assert.equal((await svc.decomposeTask(runningTask)).ok, false);
  assert.equal((await svc.createTask({ title: 'G2', mode: 'decompose' })).ok, true);
  mode = 'board-404';
  state.kanbanTasksState = { status: 'ready', data: [runningTask] };
  assert.equal((await svc.createTask({ title: 'G3', mode: 'decompose' })).ok, true);

  // Orchestration / roster / profile save & auto-describe error & 404 branches
  mode = 'ok';
  await svc.loadOrchestration('gw-a');
  assert.equal((await svc.saveProfileDescription('gw-a', 'coder', 'manual desc')).ok, true);
  assert.equal(state.kanbanRosterByGateway['gw-a'].data[0].descriptionAuto, false);
  mode = 'prof-err';
  assert.equal((await svc.saveProfileDescription('gw-a', 'coder', 'x')).ok, false);
  mode = 'auto-fail';
  assert.equal((await svc.autoDescribeProfile('gw-a', 'coder')).ok, false);
  mode = 'auto-err';
  assert.equal((await svc.autoDescribeProfile('gw-a', 'coder')).ok, false);
  mode = 'orch-404';
  await svc.loadOrchestration('gw-a');
  assert.equal(state.kanbanCapabilitiesByGateway['gw-a'].orchestration, 'unsupported');
  assert.equal(state.kanbanOrchestrationByGateway['gw-a'].status, 'error');
  assert.equal(state.kanbanRosterByGateway['gw-a'].status, 'error');
  assert.equal((await svc.saveOrchestration('gw-a', {})).ok, false);

  // Offline proxy unavailable branches
  proxyAvailable = false;
  assert.equal((await svc.createTask({ title: 'Offline' })).ok, false);
  assert.equal((await svc.decomposeTask(runningTask)).ok, false);
  assert.equal((await svc.saveOrchestration('gw-a', {})).ok, false);
  assert.equal((await svc.saveProfileDescription('gw-a', 'coder', 'x')).ok, false);
  assert.equal((await svc.autoDescribeProfile('gw-a', 'coder')).ok, false);
  assert.equal((await svc.addComment(runningTask, 'hi')).ok, false);

  // requestCreateFromMessage empty & custom onOpenWorkspace & closeWorkspace
  svc.requestCreateFromMessage({ content: '   ' });
  assert.equal(state.kanbanPendingCreateDraft, null);
  svc.requestCreateFromMessage({ content: 'Follow up', onOpenWorkspace: () => { hooks.customOpen += 1; } });
  assert.equal(hooks.customOpen, 1);
  svc.consumePendingCreateDraft(99999);
  assert.ok(state.kanbanPendingCreateDraft);
  svc.closeWorkspace();
  assert.equal(hooks.close, 1);
  svc.dispose();
  assert.ok(toasts.length > 0);
  } finally {
    t.mock.timers.reset();
  }
});

test('kanbanRest exports cover fetchBoardTasks, extractCreatedTaskId, nudgeDispatcher, and error normalization', async () => {
  const { createKanbanRestClient } = await import('../../dist/renderer/kanbanRest.mjs');
  const seen = [];
  const client = createKanbanRestClient({
    baseUrl: 'http://gw.local',
    gatewayId: 'gw-r',
    proxy: async (opts) => {
      seen.push(opts);
      if (opts.path.endsWith('/boards')) return { current: 'b1', boards: [{ slug: 'b1', name: 'B1' }] };
      if (opts.path.endsWith('/board')) return { columns: [{ name: 'ready', tasks: [{ id: 't1', title: 'Task 1' }] }] };
      if (opts.path.endsWith('/tasks') && opts.method === 'POST') return { id: 'flat-id' };
      if (opts.path.endsWith('/tasks/t1/log')) return { exists: false };
      if (opts.path.endsWith('/describe-auto')) return { ok: true, reason: 'ok', description: 'desc' };
      if (opts.path.endsWith('/bad')) throw Object.assign(new Error('nope'), { status: 500 });
      return {};
    },
  });

  const tasks = await client.fetchBoardTasks('b1', 'B1');
  assert.equal(tasks.length, 1);
  assert.equal((await client.createTask('b1', { title: 'Flat', autoStart: false })).taskId, 'flat-id');
  assert.deepEqual(await client.fetchTaskLog('b1', 't1'), { exists: false, sizeBytes: 0, content: '', truncated: false });
  assert.deepEqual(await client.autoDescribeProfile('coder'), { ok: true, profile: 'coder', reason: 'ok', description: 'desc' });
  await client.assignTask('b1', 't1', 'coder', false);
  await client.abortTask('b1', 't1');
  assert.ok(seen.some((c) => c.path.endsWith('/tasks/t1/reclaim')));
  await assert.rejects(() => client.fetchTaskDetail('b1', 'B1', 'bad'));
  assert.equal((await client.createTask('b1', { title: 'No body', mode: 'direct' })).taskId, 'flat-id');
  assert.equal((await client.autoDescribeProfile('coder')).ok, true);

  const oddClient = createKanbanRestClient({
    baseUrl: 'http://gw.local',
    gatewayId: 'gw-r',
    proxy: async (opts) => {
      if (opts.path.endsWith('/tasks') && opts.method === 'POST') return { task: { id: 'nested' }, warning: '   ' };
      if (opts.path.endsWith('/describe-auto')) return null;
      return [];
    },
  });
  const nestedRes = await oddClient.createTask('', { title: 'Nested', body: 'B', assignee: 'a', mode: 'direct' });
  assert.equal(nestedRes.taskId, 'nested');
  assert.equal(nestedRes.warning, undefined);
  assert.deepEqual(await oddClient.autoDescribeProfile('coder'), { ok: false, profile: 'coder' });
  assert.equal((await oddClient.createTask('b1', { title: 'Arr', mode: 'direct' })).taskId, 'nested');
});

test('kanbanService covers partial multi-gw failure, non-fullscreen approve, detail poll, and empty decompose id', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const state = createMockState();
    let gw2Mode = 'throw';
    const svc = createKanbanService({
      getState: () => state,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      getConnectedGatewayIds: () => ['gw-1', 'gw-2'],
      getRestTarget: (gw) => (gw === 'gw-missing' ? null : { baseUrl: `http://${gw}.local` }),
      getHttpProxy: () => async ({ baseUrl, path, method = 'GET' }) => {
        if (baseUrl.includes('gw-2')) {
          if (gw2Mode === 'throw') throw 'plain string failure';
          if (gw2Mode === 'board-404' && path.endsWith('/board')) throw Object.assign(new Error('404'), { status: 404 });
        }
        if (path.endsWith('/boards')) return { current: 'default', boards: [{ slug: 'default', name: 'Default' }] };
        if (path.endsWith('/board')) return { columns: [{ name: 'review', tasks: [{ id: 'v1', title: 'V1', status: 'review' }] }] };
        if (path.endsWith('/tasks') && method === 'POST') return { ok: true };
        if (path.endsWith('/tasks/v1')) return { task: { id: 'v1', title: 'V1', status: 'review' }, comments: [], runs: [], links: { children: [], parents: [] } };
        if (path.endsWith('/orchestration') && method === 'GET') throw 'orch string error';
        if (path.endsWith('/profiles') && method === 'GET') throw 'roster string error';
        if (path.endsWith('/profiles/coder') && method === 'PATCH') return {};
        if (path.endsWith('/describe-auto')) return { ok: true, profile: 'coder' };
        return {};
      },
      boardPollMs: 8000,
      detailPollMs: 4000,
      runningPollMs: 2500,
    });

    await svc.refresh();
    assert.equal(state.kanbanTasksState.status, 'ready');
    gw2Mode = 'board-404';
    await svc.refresh();
    assert.ok(state.kanbanPluginUnavailableGatewayIds.includes('gw-2'));

    // Detail poll at 4s
    state.isKanbanOpen = true;
    svc.selectTask('gw-1::default::v1');
    t.mock.timers.tick(4000);
    await Promise.resolve();

    // Non-fullscreen approve clears selectedTaskKey
    state.inspectorFullscreen = false;
    await svc.approveTask(state.kanbanTasksState.data[0]);
    assert.equal(state.kanbanSelectedTaskKey, null);

    // createTask decompose with missing taskId succeeds cleanly without calling decompose
    const noId = await svc.createTask({ title: 'No id', mode: 'decompose' });
    assert.equal(noId.ok, true);
    assert.equal(noId.taskId, undefined);

    // Non-404 orchestration & roster errors + save/auto when roster not ready
    await svc.loadOrchestration('gw-1');
    assert.equal(state.kanbanOrchestrationByGateway['gw-1'].status, 'error');
    assert.equal(state.kanbanRosterByGateway['gw-1'].status, 'error');
    assert.equal((await svc.saveProfileDescription('gw-1', 'coder', 'd')).ok, true);
    assert.equal((await svc.autoDescribeProfile('gw-1', 'coder')).ok, true);
    await svc.loadOrchestration('');

    // Missing taskKey on selectTask + activeKey reload on mutateTask + explicit boardSlug
    svc.selectTask('gw-1::default::does-not-exist');
    assert.equal(state.kanbanSelectedTaskKey, 'gw-1::default::does-not-exist');
    state.kanbanSelectedTaskKey = 'gw-1::default::v1';
    await svc.addComment(state.kanbanTasksState.data[0], 'comment while selected');
    assert.equal((await svc.createTask({ title: 'Explicit', gatewayId: 'gw-1', boardSlug: 'default', autoStart: false })).ok, true);
    assert.equal((await svc.createTask({ title: 'Offline gw', gatewayId: 'gw-missing' })).ok, false);
    assert.equal((await svc.decomposeTask({ ...state.kanbanTasksState.data[0], gatewayId: 'gw-missing' })).ok, false);
    assert.equal((await svc.saveOrchestration('gw-missing', {})).ok, false);
    assert.equal((await svc.saveProfileDescription('gw-missing', 'coder', 'x')).ok, false);
    assert.equal((await svc.autoDescribeProfile('gw-missing', 'coder')).ok, false);
    await svc.loadTaskDetail({ ...state.kanbanTasksState.data[0], gatewayId: 'gw-missing' });
    await svc.loadTaskLog({ ...state.kanbanTasksState.data[0], gatewayId: 'gw-missing' });
    await svc.loadOrchestration('gw-missing');
    svc.dispose();
  } finally {
    t.mock.timers.reset();
  }
});
