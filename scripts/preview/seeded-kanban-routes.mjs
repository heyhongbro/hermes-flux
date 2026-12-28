/**
 * 确定性 PR 视觉预览 Kanban 插件路由挂点（供 `seeded-preview-harness.mjs` 挂载）。
 * 对齐 PR #89 `e2e/l3/harness/ephemeral-kanban-state.mjs` 契约，全程使用冻结时钟 `fixedNowSec`。
 */

export function createSeededKanbanHandler({ tag = 'Primary', fixedNowSec = 1_760_000_000 } = {}) {
  const boards = [{ slug: 'main', name: '主看板', is_current: true }];
  const tasks = [
    {
      id: `${tag}-kb-run`,
      board: 'main',
      title: '执行回归测试与契约校验',
      body: '在桌面与移动端核对网关 RPC 协议与关键页面布局。',
      status: 'in_progress',
      assignee: 'architect',
      latest_summary: '正在运行 API 契约测试与视觉检查',
      progress: { done: 3, total: 5 },
      parent_ids: [],
      child_ids: ['c1', 'c2'],
      comment_count: 1,
      started_at: fixedNowSec - 120,
      created_at: fixedNowSec - 900,
      updated_at: fixedNowSec - 120,
    },
    {
      id: `${tag}-kb-rev`,
      board: 'main',
      title: '评审首页改版与响应式留白',
      body: '确认桌面 1280px 与移动 390px 布局无横向溢出且触控热区 >= 44px。',
      status: 'in_review',
      assignee: 'default',
      latest_summary: '已完成视觉稿核对，等待人工确认',
      workspace_path: '/workspace/hermes-flux',
      branch_name: 'feat/kanban-workspace',
      result: '## 改版交付摘要\n\n已完成桌面与移动端布局适配，详情见 `reports/homepage.md`。\n\n- 覆盖浅色 / 深色双主题\n- 390px 窄屏零横向溢出',
      parent_ids: [],
      child_ids: [],
      comment_count: 1,
      created_at: fixedNowSec - 1800,
      updated_at: fixedNowSec - 300,
    },
    {
      id: `${tag}-kb-blk`,
      board: 'main',
      title: '同步远端备份快照',
      body: '将加密快照同步至目标存储节点。',
      status: 'blocked',
      assignee: 'default',
      consecutive_failures: 2,
      last_failure_error: 'HTTP 502 upstream timeout',
      parent_ids: [],
      child_ids: [],
      comment_count: 0,
      created_at: fixedNowSec - 2400,
      updated_at: fixedNowSec - 600,
    },
    {
      id: `${tag}-kb-backlog`,
      board: 'main',
      title: '整理 v0.1.11 发布说明',
      body: '汇总本迭代关键变更与升级提示。',
      status: 'triage',
      assignee: 'default',
      parent_ids: [],
      child_ids: [],
      comment_count: 0,
      created_at: fixedNowSec - 3600,
      updated_at: fixedNowSec - 1200,
    },
  ];

  let orchestration = {
    explicit: { orchestrator_profile: 'default', default_assignee: 'architect', auto_decompose: false },
    resolved: { orchestrator_profile: 'default', default_assignee: 'architect' },
  };
  const profiles = [
    { name: 'default', is_default: true, model: 'gpt-4o-mini', description: '工作区助手与日常协调', description_auto: false, skill_count: 3 },
    { name: 'architect', is_default: false, model: 'claude-sonnet-4-5', description: '架构评审、任务拆解与回归测试', description_auto: false, skill_count: 4 },
  ];

  const BOARD_COLUMN_ORDER = [
    'triage',
    'backlog',
    'todo',
    'ready',
    'running',
    'in_progress',
    'review',
    'in_review',
    'blocked',
    'done',
    'archived',
  ];

  function buildBoardColumns() {
    const cols = new Map(BOARD_COLUMN_ORDER.map((name) => [name, []]));
    for (const item of tasks) {
      const bucket = cols.has(item.status) ? item.status : 'ready';
      cols.get(bucket).push({ ...item });
    }
    return BOARD_COLUMN_ORDER.map((name) => ({ name, tasks: cols.get(name) }));
  }

  return async function handleKanbanHttp(req, res, urlObj, { sendJson, readJsonReqBody, hasValidCookie }) {
    const p = urlObj.pathname;
    if (!p.startsWith('/api/plugins/kanban')) return false;
    if (!hasValidCookie(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return true;
    }

    if (req.method === 'GET' && p === '/api/plugins/kanban/boards') {
      const list = boards.map((b) => ({ ...b, total: tasks.length }));
      sendJson(res, 200, { boards: list, current: 'main', total: tasks.length });
      return true;
    }
    if (req.method === 'GET' && p === '/api/plugins/kanban/board') {
      sendJson(res, 200, {
        columns: buildBoardColumns(),
        tenants: [],
        assignees: ['default', 'architect'],
        latest_event_id: 1,
        now: fixedNowSec,
      });
      return true;
    }
    if (req.method === 'GET' && p === '/api/plugins/kanban/tasks') {
      sendJson(res, 200, { tasks, board: 'main' });
      return true;
    }
    if (req.method === 'POST' && p === '/api/plugins/kanban/tasks') {
      const body = await readJsonReqBody(req);
      const created = {
        id: `${tag}-kb-${tasks.length + 1}`,
        board: String(body.board || 'main'),
        title: String(body.title || 'Untitled Task'),
        body: body.body ?? null,
        status: body.triage ? 'triage' : 'todo',
        assignee: body.assignee ?? 'default',
        parent_ids: [],
        child_ids: [],
        comment_count: 0,
        created_at: fixedNowSec,
        updated_at: fixedNowSec,
      };
      tasks.unshift(created);
      sendJson(res, 201, { task: created });
      return true;
    }
    if (req.method === 'GET' && p === '/api/plugins/kanban/orchestration') {
      sendJson(res, 200, orchestration);
      return true;
    }
    if (req.method === 'PUT' && p === '/api/plugins/kanban/orchestration') {
      const body = await readJsonReqBody(req);
      orchestration = {
        explicit: { ...orchestration.explicit, ...body },
        resolved: { ...orchestration.resolved, ...body },
      };
      sendJson(res, 200, orchestration);
      return true;
    }
    if (req.method === 'GET' && p === '/api/plugins/kanban/profiles') {
      sendJson(res, 200, { profiles });
      return true;
    }
    if (req.method === 'POST' && p === '/api/plugins/kanban/dispatch') {
      sendJson(res, 200, { ok: true, dispatched: true });
      return true;
    }

    const detailMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)$/.exec(p);
    if (detailMatch) {
      const id = decodeURIComponent(detailMatch[1]);
      const task = tasks.find((item) => item.id === id) || tasks[0];
      if (req.method === 'GET') {
        const isUnstartedBacklog = task.status === 'triage' || task.status === 'backlog';
        sendJson(res, 200, {
          task,
          comments: isUnstartedBacklog
            ? []
            : [
                { id: 1, author: 'reviewer', body: '请确认窄屏与暗色模式下的按钮层次。', created_at: fixedNowSec - 180 },
              ],
          attachments: isUnstartedBacklog
            ? []
            : [
                { id: 'att-1', filename: 'route-latency.png', stored_path: '/workspace/charts/route-latency.png', size: 4096 },
              ],
          runs: isUnstartedBacklog
            ? []
            : [
                { id: 1, profile: task.assignee || 'default', status: 'completed', outcome: 'success', summary: 'Preview seeded run', started_at: fixedNowSec - 400, ended_at: fixedNowSec - 320 },
              ],
          links: { children: task.child_ids || [], parents: task.parent_ids || [] },
          link_tasks: task.child_ids?.length
            ? [
                { id: 'c1', title: '核对接口返回结构', status: 'done' },
                { id: 'c2', title: '运行端到端用例', status: 'in_progress' },
              ]
            : [],
          child_results: [],
        });
        return true;
      }
      if (req.method === 'PATCH') {
        const body = await readJsonReqBody(req);
        Object.assign(task, body, { updated_at: fixedNowSec });
        sendJson(res, 200, { task });
        return true;
      }
    }

    const logMatch = /^\/api\/plugins\/kanban\/tasks\/([^/]+)\/log$/.exec(p);
    if (req.method === 'GET' && logMatch) {
      sendJson(res, 200, {
        exists: true,
        size_bytes: 96,
        truncated: false,
        content: '[12:00:01] Starting seeded kanban worker\n[12:00:04] Verified contract assertions\n',
      });
      return true;
    }

    sendJson(res, 200, { ok: true });
    return true;
  };
}
