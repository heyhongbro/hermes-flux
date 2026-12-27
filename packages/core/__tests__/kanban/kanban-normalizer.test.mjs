import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKanbanDraftFromMessage,
  computeKanbanCounts,
  extractKanbanBoardAssignees,
  filterKanbanTasks,
  kanbanBoardKey,
  kanbanBucketOf,
  normalizeKanbanBoards,
  normalizeKanbanBoardTasks,
  normalizeKanbanDecomposeResult,
  normalizeKanbanOrchestration,
  normalizeKanbanProfileRoster,
  normalizeKanbanStatus,
  normalizeKanbanTaskDetail,
  normalizeKanbanWorkerLog,
  parseKanbanBoardKey,
  toGatewayKanbanStatus,
} from '../../dist/index.js';

test('normalizeKanbanStatus and toGatewayKanbanStatus map Hermes columns symmetrically', () => {
  assert.equal(normalizeKanbanStatus('backlog'), 'backlog');
  assert.equal(normalizeKanbanStatus('triage'), 'backlog');
  assert.equal(normalizeKanbanStatus('todo'), 'ready');
  assert.equal(normalizeKanbanStatus('scheduled'), 'ready');
  assert.equal(normalizeKanbanStatus('in_progress'), 'running');
  assert.equal(normalizeKanbanStatus('in_review'), 'review');
  assert.equal(normalizeKanbanStatus('blocked'), 'blocked');
  assert.equal(normalizeKanbanStatus('completed'), 'done');
  assert.equal(normalizeKanbanStatus('archived'), 'archived');

  assert.equal(toGatewayKanbanStatus('backlog'), 'triage');
  assert.equal(toGatewayKanbanStatus('ready'), 'ready');
  assert.equal(toGatewayKanbanStatus('running'), 'running');
  assert.equal(toGatewayKanbanStatus('review'), 'review');
  assert.equal(toGatewayKanbanStatus('done'), 'done');
  assert.deepEqual(extractKanbanBoardAssignees({ assignees: ['default', { name: 'coder' }, 'default', ''] }), ['default', 'coder']);
});

test('normalizeKanbanBoards and board key helpers preserve gateway scoping', () => {
  const res = normalizeKanbanBoards(
    {
      current: 'product',
      boards: [
        { slug: 'product', name: 'Product', total: 4 },
        { slug: 'ops', name: 'Ops', total: 2 },
      ],
    },
    'gw-1',
  );
  assert.equal(res.current, 'product');
  assert.equal(res.boards.length, 2);
  assert.equal(res.boards[0].isCurrent, true);
  assert.equal(res.boards[1].isCurrent, false);
  const key = kanbanBoardKey('gw-1', 'product');
  assert.deepEqual(parseKanbanBoardKey(key), { gatewayId: 'gw-1', boardSlug: 'product' });
});

test('normalizeKanbanBoardTasks, counts, and filterKanbanTasks handle buckets and queries', () => {
  const tasks = normalizeKanbanBoardTasks(
    {
      columns: [
        {
          name: 'in_progress',
          tasks: [{ id: 't1', title: 'Optimize settings', assignee: 'coder', progress: { done: 2, total: 3 } }],
        },
        {
          name: 'in_review',
          tasks: [{ id: 't2', title: 'Review mobile bar', assignee: 'reviewer' }],
        },
        {
          name: 'blocked',
          tasks: [{ id: 't3', title: 'Upload snapshot', assignee: 'main', consecutive_failures: 3 }],
        },
        {
          name: 'done',
          tasks: [{ id: 't4', title: 'Write release notes', assignee: 'main' }],
        },
      ],
    },
    'gw-local',
    'default',
    'Default',
  );
  assert.equal(tasks.length, 4);
  assert.deepEqual(tasks[0].progress, { done: 2, total: 3 });
  assert.equal(kanbanBucketOf('review'), 'todo');
  assert.equal(kanbanBucketOf('blocked'), 'todo');
  assert.equal(kanbanBucketOf('running'), 'active');
  assert.equal(kanbanBucketOf('done'), 'done');

  const counts = computeKanbanCounts(tasks);
  assert.deepEqual(counts, { active: 1, review: 1, blocked: 1, todo: 2, done: 1, all: 4 });

  assert.equal(filterKanbanTasks(tasks, { bucket: 'todo' }).length, 2);
  assert.equal(filterKanbanTasks(tasks, { bucket: 'all', query: 'mobile' }).length, 1);
  assert.equal(filterKanbanTasks(tasks, { bucket: 'all', assignee: 'coder' }).length, 1);
});

test('normalizeKanbanTaskDetail and normalizeKanbanWorkerLog parse sibling collections safely', () => {
  const detail = normalizeKanbanTaskDetail(
    {
      task: {
        id: 't1',
        title: 'Export PDF',
        status: 'in_review',
        result: 'Generated [report](outputs/report.pdf) and `charts/summary.png`.',
        workspace_path: '/work/proj',
        branch_name: 'feat/pdf',
      },
      comments: [{ id: 1, author: 'alice', body: 'Looks great', created_at: 1700000000 }],
      runs: [{ id: 9, profile: 'coder', status: 'completed', summary: 'Exported cleanly' }],
      attachments: [{ id: 'a1', filename: 'report.pdf', stored_path: 'outputs/report.pdf', size: 2048 }],
      child_results: [{ id: 'c1', title: 'Style layout', status: 'done', result: 'CSS ready' }],
      events: [{ id: 1, kind: 'commented', payload: { author: 'alice' }, created_at: 1700000010 }],
      links: { children: ['c1'], parents: [] },
      link_tasks: [{ id: 'c1', title: 'Style layout', status: 'done' }],
    },
    'gw-1',
    'default',
    'Default',
  );
  assert.ok(detail);
  assert.equal(detail.task.workspacePath, '/work/proj');
  assert.equal(detail.task.branchName, 'feat/pdf');
  assert.equal(detail.result, 'Generated [report](outputs/report.pdf) and `charts/summary.png`.');
  assert.equal(detail.comments.length, 1);
  assert.equal(detail.attachments.length, 1);
  assert.equal(detail.attachments[0].filename, 'report.pdf');
  assert.equal(detail.childResults.length, 1);
  assert.equal(detail.childResults[0].result, 'CSS ready');
  assert.equal(detail.events.length, 1);
  assert.equal(detail.events[0].detail, 'alice');
  assert.equal(detail.children[0].title, 'Style layout');
  assert.equal(detail.children[0].status, 'done');

  const log = normalizeKanbanWorkerLog({ exists: true, size_bytes: 128, content: 'line1\nline2', truncated: false });
  assert.deepEqual(log, { exists: true, sizeBytes: 128, content: 'line1\nline2', truncated: false });
});

test('Kanban v2 normalizers parse parent/child links, orchestration, roster, decompose, and chat drafts', () => {
  const tasks = normalizeKanbanBoardTasks(
    {
      columns: [
        {
          name: 'ready',
          tasks: [
            { id: 'p1', title: 'Parent goal', child_ids: ['c1', 'c2', 'c1'] },
            { id: 'c1', title: 'Child 1', parents: [{ id: 'p1' }] },
          ],
        },
      ],
    },
    'gw-1',
    'default',
    'Default',
  );
  assert.deepEqual(tasks[0].childIds, ['c1', 'c2']);
  assert.deepEqual(tasks[1].parentIds, ['p1']);

  const orch = normalizeKanbanOrchestration(
    {
      explicit: { orchestrator_profile: 'architect', default_assignee: 'coder', auto_decompose: false },
      resolved: { orchestrator_profile: 'architect', default_assignee: 'default' },
    },
    'gw-1',
  );
  assert.deepEqual(orch, {
    gatewayId: 'gw-1',
    orchestratorProfile: 'architect',
    defaultAssignee: 'coder',
    resolvedOrchestrator: 'architect',
    resolvedDefaultAssignee: 'default',
    autoDecompose: false,
  });

  const flatOrch = normalizeKanbanOrchestration(
    {
      orchestrator_profile: '',
      default_assignee: '',
      auto_decompose: true,
      resolved_orchestrator_profile: 'default',
      resolved_default_assignee: 'coder',
    },
    'gw-2',
  );
  assert.deepEqual(flatOrch, {
    gatewayId: 'gw-2',
    resolvedOrchestrator: 'default',
    resolvedDefaultAssignee: 'coder',
    autoDecompose: true,
  });

  const roster = normalizeKanbanProfileRoster({
    profiles: [
      { name: 'default', is_default: true, model: 'claude', description: 'Generalist', description_auto: false, skill_count: 5 },
      { name: 'coder', is_default: false, description: '', description_auto: true, skill_count: 2 },
    ],
  });
  assert.equal(roster.length, 2);
  assert.equal(roster[0].isDefault, true);
  assert.equal(roster[0].skillCount, 5);
  assert.equal(roster[1].descriptionAuto, true);

  const decomposed = normalizeKanbanDecomposeResult(
    { ok: true, task_id: 'p1', fanout: 3, child_ids: ['c1', 'c2', 'c3'], new_title: 'Refined goal' },
    'fallback',
  );
  assert.deepEqual(decomposed, {
    ok: true,
    taskId: 'p1',
    fanout: 3,
    childIds: ['c1', 'c2', 'c3'],
    newTitle: 'Refined goal',
  });

  const shortDraft = buildKanbanDraftFromMessage('Fix the login button alignment on mobile.');
  assert.equal(shortDraft.mode, 'direct');
  assert.equal(shortDraft.title, 'Fix the login button alignment on mobile');

  const planDraft = buildKanbanDraftFromMessage(
    '# Rollout Plan\n1. Update backend schema\n2. Add frontend view\n3. Run E2E checks',
  );
  assert.equal(planDraft.mode, 'decompose');
  assert.equal(planDraft.title, 'Rollout Plan');
});
