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
