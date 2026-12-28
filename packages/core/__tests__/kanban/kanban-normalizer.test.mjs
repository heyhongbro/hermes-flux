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

test('normalizer edge cases: all status aliases, timestamps, malformed rows, file extraction, and long drafts', async () => {
  const {
    extractKanbanResultFilePaths,
    kanbanTaskKey,
  } = await import('../../dist/index.js');

  // Every status alias and unknown fallback
  const statusMap = {
    inbox: 'backlog',
    draft: 'backlog',
    ready: 'ready',
    queued: 'ready',
    open: 'ready',
    running: 'running',
    active: 'running',
    claimed: 'running',
    working: 'running',
    review: 'review',
    needs_review: 'review',
    awaiting_review: 'review',
    failed: 'blocked',
    stalled: 'blocked',
    paused: 'blocked',
    done: 'done',
    closed: 'done',
    archive: 'archived',
    weird_unknown: 'ready',
    '': 'ready',
  };
  for (const [raw, expected] of Object.entries(statusMap)) {
    assert.equal(normalizeKanbanStatus(raw), expected, `status ${raw}`);
  }
  assert.equal(normalizeKanbanStatus(null), 'ready');
  assert.equal(normalizeKanbanStatus(123), 'ready');
  assert.equal(toGatewayKanbanStatus('blocked'), 'blocked');
  assert.equal(toGatewayKanbanStatus('archived'), 'archived');

  assert.equal(parseKanbanBoardKey('no-sep'), null);
  assert.equal(parseKanbanBoardKey('::slug'), null);
  assert.equal(parseKanbanBoardKey('gw::'), null);
  assert.equal(kanbanTaskKey({ gatewayId: 'g1', boardSlug: 'b1', id: 't1' }), 'g1::b1::t1');

  // normalizeKanbanBoards from array and malformed rows
  const arrBoards = normalizeKanbanBoards(
    [null, {}, { slug: 's1', description: 'Main', total: -3, is_current: true }, { slug: 's2', name: 'Two', total: 2.9 }],
    'gw-x',
  );
  assert.equal(arrBoards.current, '');
  assert.equal(arrBoards.boards.length, 2);
  assert.equal(arrBoards.boards[0].name, 's1');
  assert.equal(arrBoards.boards[0].description, 'Main');
  assert.equal(arrBoards.boards[0].total, 0);
  assert.equal(arrBoards.boards[0].isCurrent, true);
  assert.deepEqual(normalizeKanbanBoards(null, 'gw-x'), { boards: [], current: '' });
  assert.deepEqual(extractKanbanBoardAssignees(null), []);
  assert.deepEqual(extractKanbanBoardAssignees({ assignees: [null, { name: '' }, 'a1'] }), ['a1']);

  // normalizeKanbanBoardTasks flat fallback + malformed rows + timestamps (sec, ms, ISO, invalid)
  const flatTasks = normalizeKanbanBoardTasks(
    {
      columns: [null, { name: 'ready', tasks: 'not-array' }, { tasks: [null, { id: 'no-title' }] }],
      tasks: [
        null,
        { id: 'f1', title: 'Flat ms', created_at: 1700000000000, started_at: '2026-01-01T00:00:00Z', completed_at: 'invalid', progress: { done: 9, total: 5 }, comment_count: -2, block_kind: 'deps', block_recurrences: 2, last_failure_error: 'boom', workspace_kind: 'git', body: 'details', priority: 3, latest_summary: 'ok' },
        { id: 'f2', title: 'Bad progress', progress: { done: 1, total: 0 }, updated_at: 1700000000, parents: 'not-array', child_ids: [null, {}, { id: 'c9' }, 'c9'] },
        { id: 'f3', title: 'Zero progress', progress: { done: 'x', total: 3 }, updated_at: '   ' },
      ],
    },
    'gw-1',
    'default',
    'Default',
  );
  assert.equal(flatTasks.length, 3);
  assert.equal(flatTasks[0].createdAt, 1700000000000);
  assert.ok(Number.isFinite(flatTasks[0].startedAt));
  assert.equal(flatTasks[0].completedAt, undefined);
  assert.deepEqual(flatTasks[0].progress, { done: 5, total: 5 });
  assert.equal(flatTasks[0].commentCount, 0);
  assert.equal(flatTasks[0].blockKind, 'deps');
  assert.equal(flatTasks[0].blockRecurrences, 2);
  assert.equal(flatTasks[0].lastFailureError, 'boom');
  assert.equal(flatTasks[0].workspaceKind, 'git');
  assert.equal(flatTasks[0].priority, 3);
  assert.equal(flatTasks[1].progress, null);
  assert.equal(flatTasks[1].updatedAt, 1700000000 * 1000);
  assert.deepEqual(flatTasks[1].childIds, ['c9']);
  assert.equal(flatTasks[2].progress, null);
  assert.equal(flatTasks[2].updatedAt, undefined);

  // filterKanbanTasks gatewayId mismatch & search miss & search on body/boardName/summary
  assert.equal(filterKanbanTasks(flatTasks, { bucket: 'all', gatewayId: 'other' }).length, 0);
  assert.equal(filterKanbanTasks(flatTasks, { bucket: 'all', gatewayId: 'gw-1', query: 'details' }).length, 1);
  assert.equal(filterKanbanTasks(flatTasks, { bucket: 'all', query: 'nonexistent-xyz' }).length, 0);

  // normalizeKanbanTaskDetail malformed & rich event payloads
  assert.equal(normalizeKanbanTaskDetail(null, 'g', 'b', 'B'), null);
  assert.equal(normalizeKanbanTaskDetail({ task: {} }, 'g', 'b', 'B'), null);
  const richDetail = normalizeKanbanTaskDetail(
    {
      id: 'd1',
      title: 'Direct root task',
      comments: [null, { body: '   ' }, { body: 'kept', author: 'bot' }],
      runs: [null, { status: 'failed', outcome: 'err', error: 'fail', started_at: 100, ended_at: 200 }],
      link_tasks: [null, { id: 'l1' }, { id: '' }],
      links: { children: ['', 'l1', 'missing'], parents: 'bad' },
      attachments: [null, { filename: '  ' }, { filename: 'note.txt', size: 12.8 }],
      child_results: [null, { id: '' }, { id: 'cr1', latest_summary: 'done summary' }],
      events: [
        null,
        { kind: '' },
        { kind: 'str_ev', payload: '  plain payload  ', created_at: 1700000000 },
        { kind: 'reason_ev', payload: { reason: 'retry' } },
        { kind: 'summary_ev', payload: { summary: 'sum' } },
        { kind: 'assignee_ev', payload: { assignee: 'coder' } },
        { kind: 'empty_obj_ev', payload: {} },
      ],
    },
    'g',
    'b',
    'B',
  );
  assert.ok(richDetail);
  assert.equal(richDetail.comments.length, 1);
  assert.equal(richDetail.comments[0].id, '0');
  assert.equal(richDetail.comments[0].author, 'bot');
  assert.equal(richDetail.runs.length, 1);
  assert.equal(richDetail.runs[0].error, 'fail');
  assert.equal(richDetail.children.length, 2);
  assert.equal(richDetail.children[0].title, 'l1');
  assert.equal(richDetail.children[1].id, 'missing');
  assert.equal(richDetail.attachments.length, 1);
  assert.equal(richDetail.attachments[0].size, 12);
  assert.equal(richDetail.childResults.length, 1);
  assert.equal(richDetail.childResults[0].latestSummary, 'done summary');
  assert.equal(richDetail.events.length, 5);
  assert.equal(richDetail.events[0].detail, 'plain payload');
  assert.equal(richDetail.events[1].detail, 'retry');
  assert.equal(richDetail.events[2].detail, 'sum');
  assert.equal(richDetail.events[3].detail, 'coder');
  assert.equal(richDetail.events[4].detail, undefined);

  // extractKanbanResultFilePaths covers markdown links, backticks, dedup, ignores URLs/data/mailto/long/spaces
  const extracted = extractKanbanResultFilePaths(
    [
      'See [doc](file:///tmp/out.md#L10-L20) and [dup](/tmp/out.md)',
      'Ignore [web](https://example.com/a.md), [d](data:text/plain;base64,a), [m](mailto:a@b.com), [noext](foo/bar)',
      'Code `src/app/main.ts`, `win\\dir\\file.py`, `has space/a.ts`, `plain.ts`, and `' + 'a/'.repeat(140) + 'x.ts`',
    ].join('\n'),
    [{ id: '1', filename: 'a.pdf' }, { id: '2', filename: 'b.pdf', storedPath: 'out/b.pdf' }, { id: '3', filename: '' }],
  );
  assert.deepEqual(extracted, ['a.pdf', 'out/b.pdf', '/tmp/out.md', 'src/app/main.ts', 'win\\dir\\file.py']);
  assert.deepEqual(extractKanbanResultFilePaths(''), []);

  // normalizeKanbanWorkerLog defaults, orchestration empty, roster array/malformed, decompose defaults
  assert.deepEqual(normalizeKanbanWorkerLog(null), { exists: false, sizeBytes: 0, content: '', truncated: false });
  assert.deepEqual(normalizeKanbanOrchestration(null, 'g0'), { gatewayId: 'g0' });
  assert.deepEqual(normalizeKanbanProfileRoster([null, {}, { name: 'ops', provider: 'openai', skill_count: -1 }]), [
    { name: 'ops', isDefault: false, provider: 'openai', description: '', descriptionAuto: false, skillCount: 0 },
  ]);
  assert.deepEqual(normalizeKanbanProfileRoster(null), []);
  assert.deepEqual(normalizeKanbanDecomposeResult({ reason: 'too small', child_ids: ['a', 'b'] }, 'fb'), {
    ok: false,
    taskId: 'fb',
    reason: 'too small',
    fanout: 2,
    childIds: ['a', 'b'],
  });
  assert.deepEqual(normalizeKanbanDecomposeResult(null, 'fb2'), {
    ok: false,
    taskId: 'fb2',
    fanout: 0,
    childIds: [],
  });

  // buildKanbanDraftFromMessage empty & long >48 chars & >=220 chars auto decompose
  assert.deepEqual(buildKanbanDraftFromMessage('   '), { title: '', body: '', mode: 'direct' });
  const longText = 'A'.repeat(230);
  const longDraft = buildKanbanDraftFromMessage(longText);
  assert.equal(longDraft.mode, 'decompose');
  assert.ok(longDraft.title.endsWith('…'));
  assert.equal(longDraft.title.length, 48);
  const listDraft = buildKanbanDraftFromMessage('- item one\n- item two');
  assert.equal(listDraft.mode, 'decompose');
  assert.equal(listDraft.title, 'item one');
  const nullDraft = buildKanbanDraftFromMessage(null);
  assert.deepEqual(nullDraft, { title: '', body: '', mode: 'direct' });
  const quoteDraft = buildKanbanDraftFromMessage('> Quoted insight! Second sentence.');
  assert.equal(quoteDraft.title, 'Quoted insight');
  assert.equal(quoteDraft.mode, 'direct');
  assert.deepEqual(normalizeKanbanBoardTasks(null, 'g', 'b', 'B'), []);
  assert.deepEqual(
    normalizeKanbanProfileRoster([{ name: 'p1', description: 123, skill_count: 1 }])[0].description,
    '',
  );
  const negAtt = normalizeKanbanTaskDetail(
    { id: 'n1', title: 'Neg att', attachments: [{ filename: 'x.txt', size: -5 }] },
    'g',
    'b',
    'B',
  );
  assert.equal(negAtt.attachments[0].size, undefined);
  assert.deepEqual(extractKanbanResultFilePaths('See [empty]() and [ok](a/b.md "title")'), ['a/b.md']);
  const noCreated = normalizeKanbanBoardTasks({ tasks: [{ id: 'nc', title: 'No ts' }] }, 'g', 'b', 'B');
  assert.equal(noCreated[0].createdAt, undefined);
  const bothHeading = buildKanbanDraftFromMessage('## H1\n## H2\nbody');
  assert.equal(bothHeading.mode, 'decompose');
  assert.equal(bothHeading.title, 'H1');
});
