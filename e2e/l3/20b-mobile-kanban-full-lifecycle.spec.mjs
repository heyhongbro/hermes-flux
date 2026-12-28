import { test, expect } from '@playwright/test';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
} from './harness/ui-helpers.mjs';

async function connectMobileDirectGateway(page, baseUrl, gw) {
  await page.goto(`${baseUrl}/?shell=mobile&reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
  await page.getByTestId('onboard-mobile-tab-direct').click();
  await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
  await page.getByTestId('onboard-direct-host').fill(gw.baseUrl);
  await page.getByTestId('onboard-direct-user').fill(gw.username);
  await page.getByTestId('onboard-direct-pass').fill(gw.password);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
}

test.describe('L3 20b · Mobile (390x844) Kanban Full Lifecycle, Sticky Footer & Back-Stack', () => {
  test('20b-A · top-left hub menu entry, zero overflow, create/filter sheets, sticky footer feedback & approve/archive close (BUG-01), back-stack', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'KB-MOB',
      kanbanBoards: [{ slug: 'main', name: '主看板', is_current: true }],
      kanbanTasks: [
        {
          id: 'm-rev',
          board: 'main',
          title: '移动端首屏排版与留白确认超长标题验证零溢出',
          status: 'in_review',
          assignee: 'reviewer',
          result: '已完成 390px 布局适配',
          log: { exists: true, size_bytes: 64, content: 'mob-log-1\nmob-log-2\n', truncated: false },
        },
        {
          id: 'm-blk',
          board: 'main',
          title: '备份上传异常任务',
          status: 'blocked',
          assignee: 'main',
          consecutive_failures: 3,
          last_failure_error: '401 Unauthorized',
        },
        {
          id: 'm-bl',
          board: 'main',
          title: '待开始草稿任务',
          status: 'backlog',
          assignee: 'coder',
        },
        {
          id: 'm-done',
          board: 'main',
          title: '已完成待归档',
          status: 'done',
          assignee: 'coder',
        },
        {
          id: 'm-run',
          board: 'main',
          title: '后台跑批任务',
          status: 'in_progress',
          assignee: 'coder',
          log: { exists: true, size_bytes: 32, content: 'mob running line 1', truncated: false },
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page, { expectedHttpRule: { urlPattern: '/__live/relay-plugin-latest', statuses: [502] } });

    try {
      await connectMobileDirectGateway(page, live.baseUrl, gw);

      // 1. Top-left 4-dot menu -> peer to automation -> open kanban
      await page.getByTestId('mobile-hub-menu-trigger').click();
      await expect(page.getByTestId('mobile-hub-menu-popover')).toBeVisible();
      await expect(page.getByTestId('mobile-hub-menu-automation')).toBeVisible();
      await expect(page.getByTestId('mobile-hub-menu-kanban')).toBeVisible();
      await page.getByTestId('mobile-hub-menu-kanban').click();

      const screen = page.getByTestId('mobile-kanban-screen');
      await expect(screen).toBeVisible({ timeout: 15_000 });
      const mobTabsBox = await screen.locator('.kanban-mobile-tabs-bar').boundingBox();
      expect(mobTabsBox && mobTabsBox.height <= 56).toBe(true);
      await assertNoHorizontalOverflow(page);

      // 2. Physical back-stack: filter sheet exposes orchestration button -> close sheet
      await page.getByTestId('mobile-kanban-filter-btn').click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByTestId('mobile-kanban-open-orch-btn')).toBeVisible();
      const backFilter = await page.evaluate(() => {
        const ev = new Event('hermes-mobile-back', { cancelable: true });
        window.dispatchEvent(ev);
        return ev.defaultPrevented;
      });
      expect(backFilter).toBe(true);
      await expect(screen).toBeVisible();

      // Create sheet: empty title disabled + create task
      await page.getByTestId('mobile-kanban-create-btn').click();
      const submitCreate = page.getByTestId('mobile-kanban-create-submit-btn');
      await expect(submitCreate).toBeDisabled();
      await page.getByRole('dialog').locator('input').first().fill('手机端新建任务');
      await submitCreate.click();
      await expect(screen.locator('[data-status="ready"]', { hasText: '手机端新建任务' })).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // 3. Backlog -> Start from mobile sticky footer
      await screen.locator('[data-status="backlog"]', { hasText: '待开始草稿任务' }).getByTestId('kanban-card-open-btn').click();
      await expect(page.getByTestId('mobile-kanban-detail')).toBeVisible();
      await page.getByTestId('mobile-kanban-start-btn').click();
      await expect(page.getByTestId('mobile-kanban-detail')).toContainText(/待开始|Ready/i);
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back', { cancelable: true })));
      await expect(page.getByTestId('mobile-kanban-detail')).toHaveCount(0);

      // 4. Review -> Request changes keeps sticky footer visible inside 844px viewport
      await screen.getByTestId('kanban-bucket-todo').click();
      await screen.locator('[data-status="review"]', { hasText: '移动端首屏排版' }).getByTestId('kanban-card-open-btn').click();
      const detail = page.getByTestId('mobile-kanban-detail');
      await expect(detail).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Lazy log load & send button not squished
      const mobSendBox = await detail.getByTestId('kanban-comment-send-btn').boundingBox();
      expect(mobSendBox && mobSendBox.width >= 44 && mobSendBox.height <= 48).toBe(true);
      await detail.getByTestId('kanban-log-toggle-btn').click();
      await expect(detail.getByTestId('kanban-log-content')).toContainText('mob-log-1');

      await page.getByTestId('mobile-kanban-request-changes-btn').click();
      const cancelFb = page.getByTestId('mobile-kanban-cancel-feedback-btn');
      const submitFb = page.getByTestId('mobile-kanban-submit-feedback-btn');
      await expect(cancelFb).toBeVisible();
      await expect(submitFb).toBeVisible();
      const footBox = await page.getByTestId('mobile-kanban-footer').boundingBox();
      expect(footBox && footBox.y >= 0 && footBox.y + footBox.height <= 844).toBe(true);

      await cancelFb.click();
      await expect(page.getByTestId('mobile-kanban-approve-btn')).toBeVisible();

      // Approve MUST close mobile detail overlay (regression BUG-01!)
      await page.getByTestId('mobile-kanban-approve-btn').click();
      await expect(page.getByTestId('mobile-kanban-detail')).toHaveCount(0);

      // 5. Blocked -> Retry
      await screen.locator('[data-status="blocked"]', { hasText: '备份上传异常任务' }).getByTestId('kanban-card-reason-btn').click();
      await expect(detail).toContainText('401 Unauthorized');
      await page.getByTestId('mobile-kanban-retry-btn').click();
      await expect.poll(() =>
        gw.kanban.getKanbanRequests().some((r) => r.method === 'POST' && r.path === '/api/plugins/kanban/tasks/m-blk/reclaim'),
      ).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back', { cancelable: true })));
      await expect(page.getByTestId('mobile-kanban-detail')).toHaveCount(0);

      // 6. Done -> Archive MUST close mobile detail overlay (regression BUG-01!)
      await screen.getByTestId('kanban-bucket-done').click();
      await screen.locator('[data-status="done"]', { hasText: '已完成待归档' }).getByTestId('kanban-card-open-btn').click();
      await page.getByTestId('mobile-kanban-archive-btn').click();
      await expect(page.getByTestId('mobile-kanban-detail')).toHaveCount(0);
      await expect(screen.locator('[data-status="archived"]', { hasText: '已完成待归档' })).toBeVisible();

      // 6.5. Running task sticky footer shows abort button & live execution card, continue-in-chat preserves back-stack
      await screen.getByTestId('kanban-bucket-active').click();
      await screen.locator('[data-status="running"]', { hasText: '后台跑批任务' }).getByTestId('kanban-card-open-btn').click();
      await expect(page.getByTestId('mobile-kanban-detail').getByTestId('kanban-live-execution-card')).toBeVisible();
      await expect(page.getByTestId('mobile-kanban-abort-btn')).toBeVisible();

      await page.getByTestId('mobile-kanban-detail').getByTestId('kanban-continue-in-chat-btn').click();
      await expect(page.locator('.m-stage textarea').first()).toHaveValue(/\[Kanban\] 后台跑批任务/, { timeout: 10_000 });
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back', { cancelable: true })));
      await expect(page.getByTestId('mobile-kanban-detail')).toBeVisible();
      await expect(page.getByTestId('mobile-kanban-detail')).toContainText('后台跑批任务');

      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back', { cancelable: true })));
      await expect(page.getByTestId('mobile-kanban-detail')).toHaveCount(0);

      // 7. Physical back from Kanban root returns to chats
      const backHome = await page.evaluate(() => {
        const ev = new Event('hermes-mobile-back', { cancelable: true });
        window.dispatchEvent(ev);
        return ev.defaultPrevented;
      });
      expect(backHome).toBe(true);
      await expect(page.getByTestId('mobile-kanban-screen')).toHaveCount(0);
      await expect(page.getByTestId('mobile-hub-menu-trigger')).toBeVisible();

      guard.assertClean();
    } finally {
      await live.close();
      await gw.close();
    }
  });
});
