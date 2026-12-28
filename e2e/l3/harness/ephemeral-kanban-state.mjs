/**
 * Stateful mock Hermes Gateway `/api/plugins/kanban/*` HTTP router for L3 E2E tests.
 * Kept standalone so `ephemeral-gateway-harness.mjs` stays below the 1500-line gate limit.
 */

export function createEphemeralKanbanController(opts = {}) {
  let pluginMissingStatus = opts.kanbanPluginMissingStatus ?? 0; // 404 / 405 / 501
  let reclaimMissingStatus = opts.kanbanReclaimMissingStatus ?? 0;
  let orchestrationMissingStatus = opts.kanbanOrchestrationMissingStatus ?? 0;
  let decomposeMissingStatus = opts.kanbanDecomposeMissingStatus ?? 0;
  let orchestrationState = {
    explicit: { orchestrator_profile: 'default', default_assignee: 'coder', auto_decompose: false },
    resolved: { orchestrator_profile: 'default', default_assignee: 'default' },
  };
  let profilesState = [
    { name: 'default', is_default: true, model: 'claude', description: 'General assistant', description_auto: false, skill_count: 3 },
    { name: 'coder', is_default: false, model: 'claude', description: 'Writes code and tests', description_auto: false, skill_count: 4 },
    { name: 'reviewer', is_default: false, model: 'claude', description: '', description_auto: false, skill_count: 2 },
  ];
  let boardsListStatus = opts.kanbanBoardsStatus ?? 200;
  let boardsErrorMessage = opts.kanbanBoardsError ?? 'Internal database locked';
  let forcePatchErrorStatus = 0;
  let forceCommentErrorStatus = 0;
  let forceCreateErrorStatus = 0;
  let currentBoard = opts.kanbanCurrentBoard ?? '';
  let seq = 1;
  let eventId = 1;
  const kanbanRequests = [];
  const boards = new Map();
  const tasksByBoard = new Map(); // slug -> Map<id, taskObj>
  const commentsByTask = new Map(); // `${slug}::${id}` -> comments[]
  const logsByTask = new Map(); // `${slug}::${id}` -> { exists, content, size_bytes, truncated, status?, error? }
  const linksByTask = new Map(); // `${slug}::${id}` -> { children: [], parents: [] }
  const linkTasksByTask = new Map(); // `${slug}::${id}` -> [{ id, title, status }]
  const attachmentsByTask = new Map(); // `${slug}::${id}` -> attachments[]
  const runsByTask = new Map(); // `${slug}::${id}` -> runs[]
  const childResultsByTask = new Map(); // `${slug}::${id}` -> child_results[]

  const ensureBoard = (slug, name = slug, extra = {}) => {
    if (!boards.has(slug)) {
      boards.set(slug, { slug, name, is_current: extra.is_current ?? false, ...extra });
      tasksByBoard.set(slug, new Map());
    }
    if (!currentBoard) currentBoard = slug;
    return boards.get(slug);
  };

  if (Array.isArray(opts.kanbanBoards)) {
    for (const b of opts.kanbanBoards) {
      ensureBoard(b.slug, b.name || b.slug, b);
    }
    if (opts.kanbanBoards.length === 0) currentBoard = '';
  } else {
    ensureBoard('main', '主看板', { is_current: true });
  }

  const keyOf = (slug, id) => `${slug}::${id}`;

  const seedTask = (slug, task) => {
    ensureBoard(slug);
    const id = task.id || `k-${seq++}`;
    const stored = {
      id,
      title: task.title || 'Untitled',
      body: task.body ?? null,
      status: task.status || 'todo',
      assignee: task.assignee ?? null,
      latest_summary: task.latest_summary ?? null,
      result: task.result ?? null,
      progress: task.progress ?? null,
      consecutive_failures: task.consecutive_failures ?? 0,
      last_failure_error: task.last_failure_error ?? null,
      block_kind: task.block_kind ?? null,
      workspace_path: task.workspace_path ?? null,
      branch_name: task.branch_name ?? null,
      parent_ids: Array.isArray(task.parent_ids) ? task.parent_ids : [],
      child_ids: Array.isArray(task.child_ids) ? task.child_ids : [],
      comment_count: Array.isArray(task.comments) ? task.comments.length : (task.comment_count ?? 0),
      created_at: task.created_at ?? Math.floor(Date.now() / 1000) - 300,
      updated_at: task.updated_at ?? Math.floor(Date.now() / 1000) - 120,
    };
    tasksByBoard.get(slug).set(id, stored);
    if (Array.isArray(task.comments)) {
      commentsByTask.set(keyOf(slug, id), task.comments.map((c, idx) => ({
        id: c.id ?? idx + 1,
        author: c.author ?? 'user',
        body: c.body,
        created_at: c.created_at ?? Math.floor(Date.now() / 1000) - 60,
      })));
    }
    if (task.log) {
      logsByTask.set(keyOf(slug, id), task.log);
    }
    if (task.links || task.link_tasks) {
      linksByTask.set(keyOf(slug, id), task.links ?? { children: [], parents: [] });
      linkTasksByTask.set(keyOf(slug, id), task.link_tasks ?? []);
    }
    if (Array.isArray(task.attachments)) {
      attachmentsByTask.set(keyOf(slug, id), task.attachments);
    }
    if (Array.isArray(task.runs)) {
      runsByTask.set(keyOf(slug, id), task.runs);
    }
    if (Array.isArray(task.child_results)) {
      childResultsByTask.set(keyOf(slug, id), task.child_results);
    }
    return stored;
  };

  if (Array.isArray(opts.kanbanTasks)) {
    for (const item of opts.kanbanTasks) {
      seedTask(item.board || currentBoard || 'main', item);
    }
  }

  function buildBoardColumns(slug) {
    const map = tasksByBoard.get(slug) ?? new Map();
    const cols = new Map();
    const order = ['triage', 'backlog', 'todo', 'ready', 'running', 'in_progress', 'review', 'in_review', 'blocked', 'done', 'archived'];
    for (const c of order) cols.set(c, []);
    for (const t of map.values()) {
      const bucket = cols.has(t.status) ? t.status : 'ready';
      const comments = commentsByTask.get(keyOf(slug, t.id)) ?? [];
      cols.get(bucket).push({ ...t, comment_count: comments.length || t.comment_count });
    }
    return order.map((name) => ({ name, tasks: cols.get(name) }));
  }

  async function handle(req, res, urlObj, helpers) {
    const p = urlObj.pathname;
    if (!p.startsWith('/api/plugins/kanban')) return false;
    const { sendJson, readJsonReqBody, hasValidCookie } = helpers;
    if (!hasValidCookie(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return true;
    }

    const boardSlug = urlObj.searchParams.get('board') || currentBoard || 'default';
    let body = {};
    if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') {
      body = await readJsonReqBody(req);
    }
    kanbanRequests.push({
      method: req.method,
      path: p,
      query: urlObj.search,
      board: boardSlug,
      body,
    });

    if (pluginMissingStatus > 0) {
      sendJson(res, pluginMissingStatus, { detail: `Kanban plugin unavailable (${pluginMissingStatus})` });
      return true;
    }

    if (req.method === 'GET' && p === '/api/plugins/kanban/boards') {
      if (boardsListStatus >= 400) {
        sendJson(res, boardsListStatus, { detail: boardsErrorMessage });
        return true;
      }
      const list = [...boards.values()].map((b) => ({
        ...b,
        is_current: b.slug === currentBoard,
        total: tasksByBoard.get(b.slug)?.size ?? 0,
      }));
      sendJson(res, 200, { boards: list, current: currentBoard });
      return true;
    }

    if (req.method === 'GET' && p === '/api/plugins/kanban/board') {
      sendJson(res, 200, {
        columns: buildBoardColumns(boardSlug),
        tenants: [],
        assignees: ['default', 'coder', 'reviewer'],
        latest_event_id: eventId,
        now: Math.floor(Date.now() / 1000),
      });
      return true;
    }

    if (req.method === 'POST' && p === '/api/plugins/kanban/dispatch') {
      sendJson(res, 200, { spawned: [] });
      return true;
    }

    if (p === '/api/plugins/kanban/orchestration') {
      if (orchestrationMissingStatus > 0) {
        sendJson(res, orchestrationMissingStatus, { detail: 'Orchestration unavailable' });
        return true;
      }
      if (req.method === 'GET') {
        sendJson(res, 200, orchestrationState);
        return true;
      }
      if (req.method === 'PUT') {
        orchestrationState = {
          explicit: {
            orchestrator_profile: body.orchestrator_profile || '',
            default_assignee: body.default_assignee || '',
            auto_decompose: Boolean(body.auto_decompose),
          },
          resolved: {
            orchestrator_profile: body.orchestrator_profile || 'default',
            default_assignee: body.default_assignee || 'default',
          },
        };
        sendJson(res, 200, orchestrationState);
        return true;
      }
    }

    if (req.method === 'GET' && p === '/api/plugins/kanban/profiles') {
      if (orchestrationMissingStatus > 0) {
        sendJson(res, orchestrationMissingStatus, { detail: 'Profiles unavailable' });
        return true;
      }
      sendJson(res, 200, { profiles: profilesState });
      return true;
    }

    const describeMatch = /^\/api\/plugins\/kanban\/profiles\/([^/]+)\/describe-auto$/.exec(p);
    if (req.method === 'POST' && describeMatch) {
      if (orchestrationMissingStatus > 0) {
        sendJson(res, orchestrationMissingStatus, { detail: 'Describe auto unavailable' });
        return true;
      }
      const name = decodeURIComponent(describeMatch[1]);
      const prof = profilesState.find((item) => item.name === name);
      if (!prof) {
        sendJson(res, 404, { detail: `Unknown profile: ${name}` });
        return true;
      }
      prof.description = `Auto profile for ${name}`;
      prof.description_auto = true;
      sendJson(res, 200, { ok: true, profile: name, description: prof.description });
      return true;
    }

    const profilePatchMatch = /^\/api\/plugins\/kanban\/profiles\/([^/]+)$/.exec(p);
    if (req.method === 'PATCH' && profilePatchMatch) {
      const name = decodeURIComponent(profilePatchMatch[1]);
      const prof = profilesState.find((item) => item.name === name);
      if (!prof) {
        sendJson(res, 404, { detail: `Unknown profile: ${name}` });
        return true;
      }
      prof.description = String(body.description ?? '');
      prof.description_auto = false;
      sendJson(res, 200, { profile: prof });
      return true;
    }

    const decomposeMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)\/decompose$/.exec(p);
    if (req.method === 'POST' && decomposeMatch) {
      if (decomposeMissingStatus > 0) {
        sendJson(res, decomposeMissingStatus, { detail: 'Decompose unavailable' });
        return true;
      }
      const id = decodeURIComponent(decomposeMatch[1]);
      const parent = tasksByBoard.get(boardSlug)?.get(id);
      if (!parent) {
        sendJson(res, 404, { detail: `Unknown task: ${id}` });
        return true;
      }
      const c1 = seedTask(boardSlug, {
        id: `${id}-c1`,
        title: `${parent.title} · 实现`,
        status: 'running',
        assignee: 'coder',
        parent_ids: [id],
        started_at: Math.floor(Date.now() / 1000) - 8,
      });
      const c2 = seedTask(boardSlug, {
        id: `${id}-c2`,
        title: `${parent.title} · 复核`,
        status: 'review',
        assignee: 'reviewer',
        parent_ids: [id],
        latest_summary: '等待你确认复核结果',
      });
      parent.child_ids = [c1.id, c2.id];
      parent.status = 'running';
      parent.updated_at = Math.floor(Date.now() / 1000);
      linksByTask.set(keyOf(boardSlug, id), { children: [c1.id, c2.id], parents: [] });
      linkTasksByTask.set(keyOf(boardSlug, id), [
        { id: c1.id, title: c1.title, status: c1.status },
        { id: c2.id, title: c2.title, status: c2.status },
      ]);
      linksByTask.set(keyOf(boardSlug, c1.id), { children: [], parents: [id] });
      linkTasksByTask.set(keyOf(boardSlug, c1.id), [{ id, title: parent.title, status: parent.status }]);
      linksByTask.set(keyOf(boardSlug, c2.id), { children: [], parents: [id] });
      linkTasksByTask.set(keyOf(boardSlug, c2.id), [{ id, title: parent.title, status: parent.status }]);
      logsByTask.set(keyOf(boardSlug, c1.id), {
        exists: true,
        size_bytes: 36,
        content: 'step 1: scaffold ready\nstep 2: tests running',
        truncated: false,
      });
      eventId += 1;
      sendJson(res, 200, { ok: true, task_id: id, fanout: 2, child_ids: [c1.id, c2.id] });
      return true;
    }

    if (req.method === 'POST' && p === '/api/plugins/kanban/tasks') {
      if (forceCreateErrorStatus >= 400) {
        sendJson(res, forceCreateErrorStatus, { detail: 'Create task failed' });
        return true;
      }
      const created = seedTask(boardSlug, {
        id: `k-${seq++}`,
        title: String(body.title || '').trim(),
        body: body.body ?? null,
        status: body.triage === true ? 'triage' : (body.status || 'ready'),
        assignee: body.assignee ?? null,
      });
      eventId += 1;
      sendJson(res, 200, { task: created });
      return true;
    }

    const logMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)\/log$/.exec(p);
    if (req.method === 'GET' && logMatch) {
      const id = decodeURIComponent(logMatch[1]);
      const entry = logsByTask.get(keyOf(boardSlug, id));
      if (entry && entry.status && entry.status >= 400) {
        sendJson(res, entry.status, { detail: entry.error || 'log unreadable' });
        return true;
      }
      sendJson(res, 200, entry ?? { exists: false, size_bytes: 0, content: '', truncated: false });
      return true;
    }

    const commentMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)\/comments$/.exec(p);
    if (req.method === 'POST' && commentMatch) {
      if (forceCommentErrorStatus >= 400) {
        sendJson(res, forceCommentErrorStatus, { detail: 'Comment write failed' });
        return true;
      }
      const id = decodeURIComponent(commentMatch[1]);
      const k = keyOf(boardSlug, id);
      const list = commentsByTask.get(k) ?? [];
      const row = {
        id: list.length + 1,
        author: 'you',
        body: String(body.body || ''),
        created_at: Math.floor(Date.now() / 1000),
      };
      list.push(row);
      commentsByTask.set(k, list);
      const task = tasksByBoard.get(boardSlug)?.get(id);
      if (task) {
        task.comment_count = list.length;
        task.updated_at = Math.floor(Date.now() / 1000);
      }
      eventId += 1;
      sendJson(res, 200, { comment: row });
      return true;
    }

    const reclaimMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)\/reclaim$/.exec(p);
    if (req.method === 'POST' && reclaimMatch) {
      if (reclaimMissingStatus > 0) {
        sendJson(res, reclaimMissingStatus, { detail: `reclaim error ${reclaimMissingStatus}` });
        return true;
      }
      const id = decodeURIComponent(reclaimMatch[1]);
      const task = tasksByBoard.get(boardSlug)?.get(id);
      if (task) {
        task.consecutive_failures = 0;
        task.updated_at = Math.floor(Date.now() / 1000);
      }
      eventId += 1;
      sendJson(res, 200, { ok: true });
      return true;
    }

    const taskMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)$/.exec(p);
    if (taskMatch) {
      const id = decodeURIComponent(taskMatch[1]);
      const task = tasksByBoard.get(boardSlug)?.get(id);
      if (!task) {
        sendJson(res, 404, { detail: `Unknown task: ${id}` });
        return true;
      }
      if (req.method === 'GET') {
        const k = keyOf(boardSlug, id);
        const comments = commentsByTask.get(k) ?? [];
        const links = linksByTask.get(k) ?? { children: [], parents: [] };
        const linkTasks = linkTasksByTask.get(k) ?? [];
        const attachments = attachmentsByTask.get(k) ?? [];
        const runs = runsByTask.get(k) ?? [];
        const childResults = childResultsByTask.get(k) ?? [];
        sendJson(res, 200, {
          task: { ...task, comment_count: comments.length },
          comments,
          events: [],
          runs,
          attachments,
          child_results: childResults,
          links,
          link_tasks: linkTasks,
        });
        return true;
      }
      if (req.method === 'PATCH') {
        if (forcePatchErrorStatus >= 400) {
          sendJson(res, forcePatchErrorStatus, { detail: 'Task update failed' });
          return true;
        }
        if (typeof body.status === 'string') task.status = body.status;
        if (typeof body.title === 'string') task.title = body.title;
        if (body.assignee !== undefined) task.assignee = body.assignee || null;
        if (body.latest_summary !== undefined) task.latest_summary = body.latest_summary;
        task.updated_at = Math.floor(Date.now() / 1000);
        eventId += 1;
        sendJson(res, 200, { task });
        return true;
      }
    }

    sendJson(res, 404, { error: 'kanban route not found' });
    return true;
  }

  return {
    handle,
    getKanbanRequests: () => [...kanbanRequests],
    clearKanbanRequests: () => { kanbanRequests.length = 0; },
    setKanbanTask: (slug, task) => seedTask(slug, task),
    setKanbanLog: (slug, id, log) => { logsByTask.set(keyOf(slug, id), log); },
    setKanbanPluginMissing: (status) => { pluginMissingStatus = status; },
    setKanbanReclaimMissing: (status) => { reclaimMissingStatus = status; },
    setKanbanOrchestrationMissing: (status) => { orchestrationMissingStatus = status; },
    setKanbanDecomposeMissing: (status) => { decomposeMissingStatus = status; },
    setKanbanBoardsStatus: (status, msg) => {
      boardsListStatus = status;
      if (msg) boardsErrorMessage = msg;
    },
    setKanbanMutationErrors: ({ patch = 0, comment = 0, create = 0 } = {}) => {
      forcePatchErrorStatus = patch;
      forceCommentErrorStatus = comment;
      forceCreateErrorStatus = create;
    },
  };
}
