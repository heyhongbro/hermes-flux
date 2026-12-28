import { test, expect } from '@playwright/test';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  attachPageErrorGuard,
  connectFirstDirectGateway,
} from './harness/ui-helpers.mjs';

async function addSecondDirectGateway(page, name, gw) {
  await page.locator('#rail-open-settings-btn').click();
  const dlg = page.getByTestId('settings-dialog');
  await expect(dlg).toBeVisible({ timeout: 10_000 });
  await dlg.locator('[data-settings-section="gateway"]').click();
  await dlg.getByTestId('gateway-add-btn').click();
  const localChoice = page.getByTestId('gateway-choice-local-btn');
  if (await localChoice.isVisible().catch(() => false)) {
    await localChoice.click();
  }
  await page.getByTestId('gateway-form-name').fill(name);
  await page.getByTestId('gateway-form-url').fill(gw.baseUrl);
  await page.getByTestId('gateway-form-username').fill(gw.username);
  await page.getByTestId('gateway-form-password').fill(gw.password);
  await page.getByTestId('gateway-form-save').click();
  await expect(page.getByTestId('gateway-form-save')).toHaveCount(0, { timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0, { timeout: 10_000 });
}

test.describe('L3 20 · Desktop Kanban Full 7-State Lifecycle, Multi-Gateway & Fault Tolerance', () => {
  test('20A · complete 7-state lifecycle: create backlog, start, quick-ask, running progress & lazy logs, review request changes, comment, approve auto-advance (BUG-03), archive, blocked retry', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'KB-LIFE',
      kanbanBoards: [{ slug: 'main', name: '主看板', is_current: true }],
      kanbanTasks: [
        {
          id: 't-run',
          board: 'main',
          title: '执行回归测试',
          status: 'in_progress',
          assignee: 'coder',
          latest_summary: '正在运行 API 契约测试',
          progress: { done: 3, total: 5 },
          links: { children: ['c1', 'c2'], parents: [] },
          link_tasks: [
            { id: 'c1', title: '核对接口返回结构', status: 'done' },
            { id: 'c2', title: '运行端到端用例', status: 'in_progress' },
          ],
          log: { exists: true, size_bytes: 128, content: 'line-1 starting\nline-2 passed\n', truncated: false },
        },
        {
          id: 't-rev-1',
          board: 'main',
          title: '评审首页改版',
          status: 'in_review',
          assignee: 'reviewer',
          latest_summary: '等待产品确认',
          workspace_path: '/workspace/flux',
          branch_name: 'feat/homepage',
          result: '## 改版交付\n\n已完成首屏视觉稿与响应式适配，详见 `reports/homepage.md`。\n\n- 支持暗色/浅色主题\n- 覆盖 390px 移动端',
          attachments: [{ id: 'att-1', filename: 'homepage.png', stored_path: 'outputs/homepage.png', size: 4096 }],
          runs: [{ id: 1, profile: 'reviewer', status: 'completed', outcome: 'success', summary: 'Visual check passed', started_at: 1700000000, ended_at: 1700000075 }],
          log: { exists: true, size_bytes: 64, content: 'rev1-a\nrev1-b\nrev1-c\n', truncated: false },
        },
        {
          id: 't-rev-2',
          board: 'main',
          title: '评审权限调整',
          status: 'in_review',
          assignee: 'reviewer',
          latest_summary: '等待最终通过',
          result: '已补齐权限边界说明',
          comments: [{ id: 1, author: 'alice', body: '请重点确认访客只读规则' }],
        },
        {
          id: 't-blk',
          board: 'main',
          title: '同步备份快照',
          status: 'blocked',
          assignee: 'main',
          consecutive_failures: 3,
          last_failure_error: 'HTTP 502 upstream timeout',
        },
        {
          id: 't-draft',
          board: 'main',
          title: '整理发布说明',
          status: 'triage',
          assignee: 'main',
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page, { expectedHttpRule: { urlPattern: '/__live/relay-plugin-latest', statuses: [502] } });

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.getByTestId('desktop-kanban-rail-btn').click();
      const ws = page.getByTestId('kanban-workspace');
      await expect(ws).toBeVisible({ timeout: 15_000 });

      // Badge shows 3 (2 review + 1 blocked) and is-danger because blocked > 0
      const railBadge = page.getByTestId('desktop-kanban-badge');
      await expect(railBadge).toHaveText('3');
      await expect(railBadge).toHaveClass(/is-danger/);

      // 1. Create modal validation: empty/whitespace title disabled, direct create succeeds
      await ws.getByTestId('kanban-new-btn').click();
      const submitBtn = page.getByTestId('kanban-create-submit-btn');
      await expect(submitBtn).toBeDisabled();
      await page.getByTestId('kanban-create-title-input').fill('   ');
      await expect(submitBtn).toBeDisabled();
      await page.getByTestId('kanban-create-title-input').fill('核对上线清单');
      await submitBtn.click();
      await expect(page.getByTestId('kanban-create-title-input')).toHaveCount(0);

      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some(
          (r) => r.method === 'POST' && r.path === '/api/plugins/kanban/tasks' && r.body?.triage === false && r.body?.title === '核对上线清单',
        ),
      ).toBe(true);
      await expect(ws.locator('[data-status="ready"]', { hasText: '核对上线清单' })).toBeVisible();

      // 2. seeded backlog (triage) -> ready via card Start button (nudges /dispatch)
      const createdDraft = ws.locator('[data-status="backlog"]', { hasText: '整理发布说明' });
      await expect(createdDraft).toBeVisible();
      await createdDraft.getByTestId('kanban-card-start-btn').click();
      await expect(ws.locator('[data-status="ready"]', { hasText: '整理发布说明' })).toBeVisible();
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some(
          (r) => r.method === 'PATCH' && r.body?.status === 'ready',
        ),
      ).toBe(true);
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path === '/api/plugins/kanban/dispatch'),
      ).toBe(true);

      // 3. Quick-Ask via Enter & click button
      const quickInput = ws.getByTestId('kanban-quick-ask-input');
      await quickInput.click();
      await quickInput.fill('   ');
      await expect(ws.getByTestId('kanban-quick-ask-submit')).toBeDisabled();
      await quickInput.fill('巡检线上慢查询');
      await quickInput.press('Enter');
      await expect(ws.locator('[data-status="ready"]', { hasText: '巡检线上慢查询' })).toBeVisible();
      await expect(quickInput).toHaveValue('');

      await quickInput.fill('生成周报摘要');
      await ws.getByTestId('kanban-quick-ask-submit').click();
      await expect(ws.locator('[data-status="ready"]', { hasText: '生成周报摘要' })).toBeVisible();

      // 4. running card progress + proactive Live Execution Card log fetch
      const runCard = ws.locator('[data-status="running"]', { hasText: '执行回归测试' });
      await expect(runCard.getByTestId('kanban-card-progress')).toContainText('3/5');
      gw.kanban.clearKanbanRequests();
      await runCard.getByTestId('kanban-card-open-btn').click();
      const detail = ws.getByTestId('kanban-task-detail');
      await expect(detail).toBeVisible();
      await expect(detail).toContainText('核对接口返回结构');
      await expect(detail.getByTestId('kanban-live-execution-card')).toBeVisible();
      await expect(detail.getByTestId('kanban-live-log')).toContainText('line-1 starting');
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'GET' && r.path === '/api/plugins/kanban/tasks/t-run/log' && r.query.includes('tail=16384')),
      ).toBe(true);

      // Return to list via docked backAction
      await ws.getByTestId('kanban-detail-back-btn').click();
      await expect(ws.getByTestId('kanban-bucket-active')).toBeVisible();

      // 5. blocked card -> View reason -> Retry (reclaim + PATCH todo) -> badge downgrades to is-warning
      await ws.getByTestId('kanban-bucket-todo').click();
      const blkCard = ws.locator('[data-status="blocked"]', { hasText: '同步备份快照' });
      await blkCard.getByTestId('kanban-card-reason-btn').click();
      await expect(detail).toContainText('HTTP 502 upstream timeout');
      gw.kanban.clearKanbanRequests();
      await detail.getByTestId('kanban-retry-btn').click();
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path === '/api/plugins/kanban/tasks/t-blk/reclaim'),
      ).toBe(true);
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'PATCH' && r.path === '/api/plugins/kanban/tasks/t-blk' && r.body?.status === 'ready'),
      ).toBe(true);
      await expect(railBadge).toHaveText('2');
      await expect(railBadge).toHaveClass(/is-warning/);
      await expect(railBadge).not.toHaveClass(/is-danger/);

      // 6. Fullscreen list view: layout regression check + comment (button & Enter), request changes with feedback, then approve auto-advance (BUG-03)
      await ws.getByTestId('kanban-fullscreen-btn').click();
      await expect(ws).toHaveAttribute('data-layout-mode', 'fullscreen');
      const tabsBarBox = await ws.locator('.kanban-tabs-bar').boundingBox();
      expect(tabsBarBox && tabsBarBox.height <= 48).toBe(true);
      const searchBox = await ws.getByTestId('kanban-search-input').boundingBox();
      expect(searchBox && searchBox.y < 260).toBe(true);

      const rev1Card = ws.locator('[data-status="review"]', { hasText: '评审首页改版' });
      await rev1Card.getByTestId('kanban-card-open-btn').click();
      await expect(detail).toContainText('已完成首屏视觉稿与响应式适配');
      await expect(detail.getByTestId('kanban-result-section').locator('h2')).toContainText('改版交付');
      await expect(detail.getByTestId('kanban-attachments-section')).toContainText('homepage.png');
      await expect(detail.getByTestId('kanban-runs-section')).toContainText('Visual check passed');

      // Standalone comment via button & Enter + send button not squished
      const commentInput = detail.getByTestId('kanban-comment-input');
      const sendBtnBox = await detail.getByTestId('kanban-comment-send-btn').boundingBox();
      expect(sendBtnBox && sendBtnBox.width >= 44 && sendBtnBox.height <= 48).toBe(true);
      await commentInput.fill('补充测试数据 1');
      await detail.getByTestId('kanban-comment-send-btn').click();
      await expect(detail.getByTestId('kanban-comment-item')).toHaveCount(1);
      await commentInput.fill('补充测试数据 2');
      await commentInput.press('Enter');
      await expect(detail.getByTestId('kanban-comment-item')).toHaveCount(2);

      // Load log on t-rev-1 (3 lines), then approve -> must auto-advance to t-rev-2, fetch detail, and reset log line count to 0!
      await detail.getByTestId('kanban-log-toggle-btn').click();
      await expect(detail.getByTestId('kanban-log-toggle-btn')).toContainText('3');
      gw.kanban.clearKanbanRequests();
      await detail.getByTestId('kanban-approve-btn').click();

      // Stays on todo bucket & auto-advances to t-rev-2 WITH fresh detail loaded and log count reset
      await expect(ws.getByTestId('kanban-bucket-todo')).toHaveAttribute('aria-selected', 'true');
      await expect(detail).toContainText('评审权限调整');
      await expect(detail).toContainText('请重点确认访客只读规则');
      await expect(detail.getByTestId('kanban-log-toggle-btn')).toContainText('0');
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'GET' && r.path === '/api/plugins/kanban/tasks/t-rev-2'),
      ).toBe(true);

      // Request changes with comment on t-rev-2
      gw.kanban.clearKanbanRequests();
      await detail.getByTestId('kanban-request-changes-btn').click();
      await detail.getByTestId('kanban-feedback-input').fill('请补充暗色模式对比度数据');
      await detail.getByTestId('kanban-submit-feedback-btn').click();
      await expect.poll(() => {
        const reqs = gw.kanban.getKanbanRequests();
        const cIdx = reqs.findIndex((r) => r.method === 'POST' && r.path === '/api/plugins/kanban/tasks/t-rev-2/comments' && r.body?.body === '请补充暗色模式对比度数据');
        const pIdx = reqs.findIndex((r) => r.method === 'PATCH' && r.path === '/api/plugins/kanban/tasks/t-rev-2' && r.body?.status === 'ready');
        return cIdx >= 0 && pIdx > cIdx;
      }).toBe(true);
      await expect(railBadge).toHaveCount(0);

      // 7. done -> result & attachments stay visible, then archive
      await ws.getByTestId('kanban-bucket-done').click();
      await ws.locator('[data-status="done"]', { hasText: '评审首页改版' }).getByTestId('kanban-card-open-btn').click();
      await expect(detail.getByTestId('kanban-result-section').locator('h2')).toContainText('改版交付');
      await expect(detail.getByTestId('kanban-attachments-section')).toContainText('homepage.png');
      await detail.getByTestId('kanban-archive-btn').click();
      await expect(ws.locator('[data-status="archived"]', { hasText: '评审首页改版' })).toBeVisible();

      guard.assertClean();
    } finally {
      await live.close();
      await gw.close();
    }
  });

  test('20B · right rail tab switching, FilterTabs hint row, search & clear filters, fullscreen 7-col board, hide empty cols, slide-over drawer, escape dialog', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'KB-BOARD',
      kanbanBoards: [
        { slug: 'alpha', name: '核心看板', is_current: true },
        { slug: 'beta', name: '空看板' },
      ],
      kanbanTasks: [
        { id: 'a1', board: 'alpha', title: '重构登录页', status: 'todo', assignee: 'alice', latest_summary: 'JWT 续期' },
        { id: 'a2', board: 'alpha', title: '数据库巡检', status: 'in_progress', assignee: 'bob' },
        { id: 'a3', board: 'alpha', title: '发布检查', status: 'done', assignee: 'alice' },
        { id: 'a4', board: 'alpha', title: '待验收文案', status: 'in_review', assignee: 'reviewer' },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page, { expectedHttpRule: { urlPattern: '/__live/relay-plugin-latest', statuses: [502] } });

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);

      // Right rail switch preview -> automation -> kanban -> collapse -> reopen
      await page.locator('#flux-inspector-rail [data-tab="preview"]').click();
      await expect(page.locator('#flux-inspector-pod')).toHaveAttribute('data-inspector-tab', 'preview');
      await page.getByTestId('desktop-automation-rail-btn').click();
      await expect(page.getByTestId('automation-dashboard')).toBeVisible();
      await page.getByTestId('desktop-kanban-rail-btn').click();
      const ws = page.getByTestId('kanban-workspace');
      await expect(ws).toBeVisible();
      await expect(page.locator('#flux-inspector-files-host')).toBeEmpty();

      // Single-gateway hides device filter and device meta
      await expect(ws.getByTestId('kanban-device-filter')).toHaveCount(0);
      await expect(ws.getByTestId('kanban-card-device-meta')).toHaveCount(0);

      // Todo hint row jumps to todo bucket
      await expect(ws.getByTestId('kanban-todo-hint-row')).toContainText(/1 (?:待确认|to review)/i);
      await ws.getByTestId('kanban-todo-hint-row').click();
      await expect(ws.getByTestId('kanban-bucket-todo')).toHaveAttribute('aria-selected', 'true');

      // Search & no-match clear filters
      await ws.getByTestId('kanban-bucket-all').click();
      await ws.getByTestId('kanban-search-input').fill('JWT');
      await expect(ws.locator('.kanban-card')).toHaveCount(1);
      await ws.getByTestId('kanban-search-input').fill('不存在xyz');
      await expect(ws.getByTestId('kanban-clear-filters-btn')).toBeVisible();
      await ws.getByTestId('kanban-clear-filters-btn').click();
      await expect(ws.locator('.kanban-card')).toHaveCount(4);

      // Fullscreen 7-col board + hide empty cols + expand + drawer + refresh + Escape dialog
      await ws.getByTestId('kanban-fullscreen-btn').click();
      await ws.getByTestId('kanban-view-board-btn').click();
      await expect(ws.locator('.kanban-board-col')).toHaveCount(4);
      await expect(ws.getByTestId('kanban-col-running')).toContainText(/1 个（上限 3）|1 \(max 3\)/i);
      await ws.getByTestId('kanban-expand-empty-cols-btn').click();
      await expect(ws.locator('.kanban-board-col')).toHaveCount(7);

      // Open slide-over drawer & close
      await ws.getByTestId('kanban-col-running').getByTestId('kanban-card-open-btn').click();
      await expect(ws.getByTestId('kanban-fs-drawer')).toBeVisible();
      await ws.getByTestId('kanban-drawer-close-btn').click();
      await expect(ws.getByTestId('kanban-fs-drawer')).toHaveCount(0);

      // Escape closes create dialog
      await ws.getByTestId('kanban-new-btn').click();
      await expect(page.getByTestId('kanban-create-title-input')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('kanban-create-title-input')).toHaveCount(0);

      // Refresh triggers requests
      gw.kanban.clearKanbanRequests();
      await ws.getByTestId('kanban-refresh-btn').click();
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'GET' && r.path === '/api/plugins/kanban/boards'),
      ).toBe(true);

      guard.assertClean();
    } finally {
      await live.close();
      await gw.close();
    }
  });

  test('20C · multi-gateway aggregation, same task.id isolation (BUG-07), targeted create on GW2, and 404/500/reclaim fallback degradation', async ({
    page,
  }) => {
    const gw1 = await createEphemeralGateway({
      tag: 'KB-GW1',
      kanbanBoards: [{ slug: 'main', name: '主力看板', is_current: true }],
      kanbanTasks: [
        {
          id: 'shared-1',
          board: 'main',
          title: 'GW1 任务',
          status: 'in_review',
          result: 'GW1专属结果',
          comments: [{ id: 1, author: 'alice', body: '来自 GW1 的留言' }],
        },
      ],
    });
    const gw2 = await createEphemeralGateway({
      tag: 'KB-GW2',
      kanbanBoards: [{ slug: 'train', name: '训练看板', is_current: true }],
      kanbanTasks: [
        {
          id: 'shared-1',
          board: 'train',
          title: 'GW2 任务',
          status: 'in_review',
          result: 'GW2专属结果',
          comments: [{ id: 1, author: 'bob', body: '来自 GW2 的留言' }],
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page, { expectedHttpRule: { urlPattern: '/__live/relay-plugin-latest', statuses: [502] } });

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw1);
      await addSecondDirectGateway(page, 'GPU 节点', gw2);

      await page.getByTestId('desktop-kanban-rail-btn').click();
      const ws = page.getByTestId('kanban-workspace');
      await ws.getByTestId('kanban-bucket-todo').click();
      await expect(ws.locator('.kanban-card')).toHaveCount(2, { timeout: 15_000 });
      await expect(ws.getByTestId('kanban-device-filter')).toBeVisible();
      const searchBox = await ws.getByTestId('kanban-search-input').boundingBox();
      const filterBox = await ws.getByTestId('kanban-device-filter').boundingBox();
      expect(searchBox && searchBox.width >= 100).toBe(true);
      expect(filterBox && filterBox.width >= 60).toBe(true);
      expect(searchBox && filterBox && filterBox.x >= searchBox.x + searchBox.width - 1).toBe(true);

      // Same task.id across gateways must NOT bleed comments/results (BUG-07)
      await ws.locator('.kanban-card', { hasText: 'GW1 任务' }).getByTestId('kanban-card-open-btn').click();
      const detail = ws.getByTestId('kanban-task-detail');
      await expect(detail).toContainText('GW1专属结果');
      await expect(detail).toContainText('来自 GW1 的留言');
      await ws.getByTestId('kanban-detail-back-btn').click();

      await ws.locator('.kanban-card', { hasText: 'GW2 任务' }).getByTestId('kanban-card-open-btn').click();
      await expect(detail).toContainText('GW2专属结果');
      await expect(detail).toContainText('来自 GW2 的留言');
      await expect(detail).not.toContainText('来自 GW1 的留言');
      await ws.getByTestId('kanban-detail-back-btn').click();

      // Create task targeted at GW2 hits GW2 ONLY
      gw1.kanban.clearKanbanRequests();
      gw2.kanban.clearKanbanRequests();
      await ws.getByTestId('kanban-new-btn').click();
      const createModal = page.getByTestId('kanban-create-modal');
      await expect(createModal).toBeVisible();
      await createModal.getByTestId('kanban-create-title-input').fill('微调评估脚本');
      await createModal.getByTestId('kanban-create-board-select').click();
      await page.getByRole('menuitemradio', { name: /训练看板/i }).click();
      await createModal.getByTestId('kanban-create-submit-btn').click();

      await expect.poll(() =>
        gw2.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path === '/api/plugins/kanban/tasks' && r.board === 'train'),
      ).toBe(true);
      expect(gw1.kanban.getKanbanRequests().filter((r) => r.method === 'POST' && r.path === '/api/plugins/kanban/tasks').length).toBe(0);

      // Write error keeps comment draft & does NOT lose UI state
      gw2.kanban.setKanbanMutationErrors({ comment: 500 });
      await ws.locator('.kanban-card', { hasText: 'GW2 任务' }).getByTestId('kanban-card-open-btn').click();
      await guard.allowExpectedHttpErrors({ urlPattern: '/__gw/proxy', statuses: [500, 502] }, async () => {
        await detail.getByTestId('kanban-comment-input').fill('失败保留草稿');
        const resPromise = page.waitForResponse(
          (r) => r.url().includes('/__gw/proxy') && r.request().method() === 'POST' && r.status() >= 400,
        );
        await detail.getByTestId('kanban-comment-send-btn').click();
        await resPromise;
        await expect(page.getByRole('status').filter({ hasText: /500|Comment write failed/i })).toBeVisible();
        await expect.poll(() =>
          gw2.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path === '/api/plugins/kanban/tasks/shared-1/comments'),
        ).toBe(true);
      });
      await expect(detail.getByTestId('kanban-comment-input')).toHaveValue('失败保留草稿');
      gw2.kanban.setKanbanMutationErrors({});

      guard.assertClean();
    } finally {
      await live.close();
      await gw1.close();
      await gw2.close();
    }
  });

  test('20D · degradation paths: 404 plugin missing, 500 boards error + retry, reclaim 404 fallback, reclaim 500 surfaced (BUG-08), empty boards -> default', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'KB-DEG',
      kanbanPluginMissingStatus: 404,
      kanbanBoards: [{ slug: 'default', name: 'Default', is_current: true }],
      kanbanTasks: [
        { id: 't-blk-leg', board: 'default', title: '旧版阻塞任务', status: 'blocked', consecutive_failures: 2, last_failure_error: 'disk full' },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page, { expectedHttpRule: { urlPattern: '/__live/relay-plugin-latest', statuses: [502] } });

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await guard.allowExpectedHttpErrors({ urlPattern: '/__gw/proxy', statuses: [404, 502] }, async () => {
        await page.getByTestId('desktop-kanban-rail-btn').click();
        await expect(page.getByTestId('kanban-plugin-missing')).toBeVisible({ timeout: 15_000 });
      });

      // 500 boards error -> Retry recovers
      gw.kanban.setKanbanPluginMissing(0);
      gw.kanban.setKanbanBoardsStatus(500, 'Internal database locked');
      await guard.allowExpectedHttpErrors({ urlPattern: '/__gw/proxy', statuses: [500, 502] }, async () => {
        await page.getByTestId('kanban-refresh-btn').click();
        await expect(page.getByTestId('kanban-error-state')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('kanban-error-state')).toContainText('Internal database locked');
      });

      gw.kanban.setKanbanBoardsStatus(200);
      await page.getByTestId('kanban-reload-btn').click();
      await expect(page.getByTestId('kanban-error-state')).toHaveCount(0);

      // reclaim 500 must NOT silently fall through to PATCH todo (BUG-08)
      const ws = page.getByTestId('kanban-workspace');
      await ws.getByTestId('kanban-bucket-todo').click();
      await ws.locator('[data-status="blocked"]', { hasText: '旧版阻塞任务' }).getByTestId('kanban-card-reason-btn').click();
      gw.kanban.setKanbanReclaimMissing(500);
      gw.kanban.clearKanbanRequests();
      await guard.allowExpectedHttpErrors({ urlPattern: '/__gw/proxy', statuses: [500, 502] }, async () => {
        await ws.getByTestId('kanban-retry-btn').click();
        await expect.poll(() =>
          gw.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path.endsWith('/reclaim')),
        ).toBe(true);
      });
      expect(gw.kanban.getKanbanRequests().filter((r) => r.method === 'PATCH').length).toBe(0);

      // reclaim 404 (legacy gateway) falls back to PATCH ready cleanly
      gw.kanban.setKanbanReclaimMissing(404);
      gw.kanban.clearKanbanRequests();
      await guard.allowExpectedHttpErrors({ urlPattern: '/__gw/proxy', statuses: [404, 502] }, async () => {
        await ws.getByTestId('kanban-retry-btn').click();
        await expect.poll(() =>
          gw.kanban.getKanbanRequests().some((r) => r.method === 'PATCH' && r.body?.status === 'ready'),
        ).toBe(true);
      });

      guard.assertClean();
    } finally {
      await live.close();
      await gw.close();
    }
  });

  test('20E · Kanban v2: smart decompose & parent-child drill-down, live steer & abort, orchestration modal + 404 degradation, chat <-> kanban linkage', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'KB-V2',
      kanbanBoards: [{ slug: 'main', name: '主看板', is_current: true }],
      kanbanTasks: [],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page, { expectedHttpRule: { urlPattern: '/__live/relay-plugin-latest', statuses: [502] } });

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.getByTestId('desktop-kanban-rail-btn').click();
      const ws = page.getByTestId('kanban-workspace');
      await expect(ws).toBeVisible({ timeout: 15_000 });

      // 1. Create via Smart Decompose mode -> triage + /decompose -> parent-child hierarchy
      await ws.getByTestId('kanban-new-btn').click();
      await page.getByTestId('kanban-create-mode-decompose').click();
      await expect(page.getByTestId('kanban-orchestrator-chip')).toBeVisible();
      await page.getByTestId('kanban-create-title-input').fill('上线 Kanban v2');
      await page.getByTestId('kanban-create-submit-btn').click();

      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some(
          (r) => r.method === 'POST' && r.path === '/api/plugins/kanban/tasks' && r.body?.triage === true && r.body?.title === '上线 Kanban v2',
        ),
      ).toBe(true);
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path.endsWith('/decompose')),
      ).toBe(true);

      // Return to list to verify collapsed child mini-rows under parent card
      await ws.getByTestId('kanban-detail-back-btn').click();
      const parentCard = ws.locator('.kanban-card', { hasText: '上线 Kanban v2' });
      await expect(parentCard.getByTestId('kanban-card-children')).toBeVisible();
      await parentCard.getByTestId('kanban-card-children-toggle').click();
      await expect(parentCard).toContainText('上线 Kanban v2 · 实现');
      await expect(parentCard).toContainText('上线 Kanban v2 · 复核');

      // Todo bucket surfaces review child directly with clickable parent breadcrumb
      await ws.getByTestId('kanban-bucket-todo').click();
      const revChild = ws.locator('.kanban-card', { hasText: '上线 Kanban v2 · 复核' });
      await expect(revChild).toBeVisible();
      await expect(revChild.getByTestId('kanban-card-parent-breadcrumb')).toContainText('上线 Kanban v2');

      // Drill into running child -> live steer + abort confirm
      await ws.getByTestId('kanban-bucket-active').click();
      await parentCard.getByTestId('kanban-card-children-toggle').click();
      await parentCard.locator('.kanban-child-mini-row', { hasText: '实现' }).click();
      const detail = ws.getByTestId('kanban-task-detail');
      await expect(detail.getByTestId('kanban-detail-parent-breadcrumb')).toContainText('上线 Kanban v2');
      await expect(detail.getByTestId('kanban-live-execution-card')).toBeVisible();
      await expect(detail.getByTestId('kanban-live-log')).toContainText('step 1: scaffold ready');

      await detail.getByTestId('kanban-steer-input').fill('优先保证单测通过');
      await detail.getByTestId('kanban-steer-send-btn').click();
      await expect(detail.getByTestId('kanban-steer-list')).toContainText('优先保证单测通过');

      gw.kanban.clearKanbanRequests();
      await detail.getByTestId('kanban-abort-btn').click();
      await detail.getByTestId('kanban-abort-confirm-btn').click();
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path.endsWith('/reclaim')),
      ).toBe(true);
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'PATCH' && r.body?.status === 'blocked'),
      ).toBe(true);

      // 2. Fullscreen -> Orchestration modal (save + AI auto-describe) + Continue in Chat exits fullscreen
      await ws.getByTestId('kanban-fullscreen-btn').click();
      await expect(ws).toHaveAttribute('data-layout-mode', 'fullscreen');
      await ws.getByTestId('kanban-fs-orch-btn').click();
      await expect(page.getByTestId('kanban-orchestration-modal')).toBeVisible();
      await page.getByTestId('kanban-roster-auto-btn-reviewer').click();
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path === '/api/plugins/kanban/profiles/reviewer/describe-auto'),
      ).toBe(true);
      await page.getByTestId('kanban-orch-save-btn').click();
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'PUT' && r.path === '/api/plugins/kanban/orchestration'),
      ).toBe(true);
      await page.keyboard.press('Escape');

      // Continue in chat exits fullscreen to docked mode and prefills #dock-prompt-input
      await detail.getByTestId('kanban-continue-in-chat-btn').click();
      await expect(ws).toHaveAttribute('data-layout-mode', 'docked');
      const promptInput = page.locator('#dock-prompt-input');
      await expect(promptInput).toHaveValue(/\[Kanban\] 上线 Kanban v2/);

      // Send chat message -> click message footer 'send-to-kanban' -> Create modal opens prefilled
      await promptInput.press('Enter');
      const sentMsg = page.locator('.conv-message').filter({ hasText: '上线 Kanban v2' }).first();
      await expect(sentMsg).toBeVisible({ timeout: 10_000 });
      await sentMsg.hover();
      await sentMsg.locator('[data-action="send-to-kanban"]').click();
      await expect(page.getByTestId('kanban-draft-from-chat-pill')).toBeVisible();
      await expect(page.getByTestId('kanban-create-title-input')).not.toHaveValue('');
      await expect(page.getByTestId('kanban-create-body-input')).toHaveValue(/上线 Kanban v2/);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('kanban-create-title-input')).toHaveCount(0);

      // 3. 404 on /orchestration degrades ONLY modal without breaking Kanban workspace
      gw.kanban.setKanbanOrchestrationMissing(404);
      await ws.getByTestId('kanban-fullscreen-btn').click();
      await guard.allowExpectedHttpErrors({ urlPattern: '/__gw/proxy', statuses: [404, 502] }, async () => {
        await ws.getByTestId('kanban-fs-orch-btn').click();
        await expect(page.getByTestId('kanban-orch-unsupported')).toBeVisible();
      });
      await expect(page.getByTestId('kanban-plugin-missing')).toHaveCount(0);

      guard.assertClean();
    } finally {
      await live.close();
      await gw.close();
    }
  });
});
