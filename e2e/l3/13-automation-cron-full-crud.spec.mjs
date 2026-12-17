import { test, expect } from '@playwright/test';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { attachPageErrorGuard, connectFirstDirectGateway } from './harness/ui-helpers.mjs';

test.describe('L3 13 · Automation & Scheduled Tasks (Cron) Full CRUD + Blueprints', () => {
  test('13A · jobs toolbar, filters, create validation/presets, pause/resume, async run & cancel, edit preservation, script guard & delete', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const gw = await createEphemeralGateway({
      tag: 'CRON-CRUD',
      extraProfiles: [{ name: 'ops', display_name: 'Ops Bot' }],
      cronRunMode: 'async',
      cronJobs: [
        {
          job_id: 'job-paused',
          name: 'Paused Maintenance',
          profile: 'default',
          schedule: '0 3 * * *',
          prompt: 'Run nightly cleanup',
          enabled: false,
          state: 'paused',
          deliver: 'local',
        },
        {
          job_id: 'job-script',
          name: 'Script Health Probe',
          profile: 'ops',
          schedule: '*/15 * * * *',
          prompt: 'echo ok',
          no_agent: true,
          script: 'scripts/probe.sh',
          enabled: true,
          state: 'active',
          deliver: 'local',
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      // Ensure profiles.list has populated 'Ops Bot' before opening Automation Dashboard
      await expect(page.getByText('Ops Bot')).toBeVisible({ timeout: 10_000 });

      // 1. Open Automation Dashboard from right rail
      await page.getByTestId('desktop-automation-rail-btn').click();
      const dashboard = page.getByTestId('automation-dashboard');
      await expect(dashboard).toBeVisible({ timeout: 15_000 });
      await expect(dashboard.getByTestId('cron-job-card-job-paused')).toBeVisible();
      await expect(dashboard.getByTestId('cron-job-card-job-script')).toBeVisible();
      await expect(dashboard.getByTestId('cron-mode-script-only')).toBeVisible();

      // 2. Refresh, Close & Reopen
      gw.resetRequestCounts();
      await dashboard.getByTestId('automation-refresh-btn').click();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'cron.manage').length)
        .toBeGreaterThan(0);

      await dashboard.getByTestId('automation-close-btn').click();
      await expect(dashboard).toHaveCount(0);
      await page.getByTestId('desktop-automation-rail-btn').click();
      await expect(dashboard).toBeVisible();

      // 3. Fullscreen KPI strip toggle & exit
      await dashboard.getByTestId('automation-fullscreen-btn').click();
      await expect(dashboard.getByText(/paused|已暂停/i).first()).toBeVisible();
      await dashboard.getByTestId('automation-fullscreen-btn').click();

      // 4. Search + Profile + Status filters
      await dashboard.getByTestId('automation-search-input').fill('Paused');
      await expect(dashboard.getByTestId('cron-job-card-job-paused')).toBeVisible();
      await expect(dashboard.getByTestId('cron-job-card-job-script')).toHaveCount(0);
      await dashboard.getByTestId('automation-search-input').fill('');

      await dashboard.getByTestId('automation-profile-filter').click();
      await page.getByRole('menuitemradio', { name: /Ops Bot/i }).click();
      await expect(dashboard.getByTestId('cron-job-card-job-script')).toBeVisible();
      await expect(dashboard.getByTestId('cron-job-card-job-paused')).toHaveCount(0);
      await dashboard.getByTestId('automation-profile-filter').click();
      await page.getByRole('menuitemradio', { name: /All|全部/i }).first().click();

      await dashboard.getByTestId('automation-status-filter').click();
      await page.getByRole('menuitemradio', { name: /Paused|已暂停/i }).click();
      await expect(dashboard.getByTestId('cron-job-card-job-paused')).toBeVisible();
      await expect(dashboard.getByTestId('cron-job-card-job-script')).toHaveCount(0);
      await dashboard.getByTestId('automation-status-filter').click();
      await page.getByRole('menuitemradio', { name: /All|全部/i }).first().click();

      // 5. Create Job: validation + presets + submit
      await dashboard.getByTestId('automation-new-job-btn').click();
      await page.getByTestId('cron-create-submit-btn').click();
      await expect(page.getByRole('dialog').last()).toContainText(/required|必填/i);

      await page.locator('[data-testid^="cron-preset-"]').first().click();
      await page.getByTestId('cron-create-name').fill('Daily Health Audit');
      await page.getByTestId('cron-create-prompt').fill('Check gateway latency and error rates');
      await page.getByTestId('cron-create-deliver').fill('origin');
      await page.getByTestId('cron-create-repeat').fill('5');
      await page.getByTestId('cron-create-submit-btn').click();

      const createdCard = dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: 'Daily Health Audit' });
      await expect(createdCard).toBeVisible({ timeout: 10_000 });
      const createdTestId = await createdCard.getAttribute('data-testid');
      const createdJobId = String(createdTestId).replace('cron-job-card-', '');

      // 6. Card pause/resume switch
      await dashboard.getByTestId(`cron-toggle-${createdJobId}`).click();
      await expect(dashboard.getByTestId(`cron-toggle-${createdJobId}`)).toHaveAttribute('aria-checked', 'false', {
        timeout: 10_000,
      });
      await dashboard.getByTestId(`cron-toggle-${createdJobId}`).click();
      await expect(dashboard.getByTestId(`cron-toggle-${createdJobId}`)).toHaveAttribute('aria-checked', 'true', {
        timeout: 10_000,
      });

      // 7. Docked Detail Back button
      await createdCard.click();
      await expect(dashboard.getByTestId(`cron-detail-panel-${createdJobId}`)).toBeVisible();
      await dashboard.getByTestId('automation-docked-back-btn').click();
      await expect(dashboard.getByTestId(`cron-detail-panel-${createdJobId}`)).toHaveCount(0);

      // 8. Fullscreen Split Detail: Async Run -> Cancel Run, Copy /cron, Detail Toggle, Edit Active
      await dashboard.getByTestId('automation-fullscreen-btn').click();
      await createdCard.click();
      const detail = dashboard.getByTestId(`cron-detail-panel-${createdJobId}`);
      await expect(detail).toBeVisible();

      await detail.getByTestId('cron-detail-run-btn').click();
      await expect(detail.getByTestId('cron-detail-cancel-run-btn')).toBeVisible({ timeout: 10_000 });
      await detail.getByTestId('cron-detail-cancel-run-btn').click();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'cron.cancel').length)
        .toBeGreaterThan(0);

      await detail.getByTestId('cron-detail-copy-btn').click();

      // Edit active job -> prompt updated & remains active
      await detail.getByTestId('cron-detail-edit-btn').click();
      await page.getByTestId('cron-create-prompt').fill('Updated latency and memory audit');
      await page.getByTestId('cron-create-submit-btn').click();
      await expect(createdCard).toBeVisible({ timeout: 10_000 });
      await createdCard.click();
      await expect(dashboard.locator('[data-testid^="cron-detail-panel-"]')).toContainText('Updated latency and memory audit');

      // 9. Edit paused job preserves paused state
      await dashboard.getByTestId('cron-job-card-job-paused').click();
      await expect(dashboard.getByTestId('cron-detail-panel-job-paused')).toBeVisible();
      await dashboard.getByTestId('cron-detail-edit-btn').click();
      await page.getByTestId('cron-create-prompt').fill('Updated paused cleanup');
      await page.getByTestId('cron-create-submit-btn').click();
      const updatedPausedCard = dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: 'Paused Maintenance' });
      await expect(updatedPausedCard).toBeVisible({ timeout: 10_000 });
      await expect(updatedPausedCard.locator('[data-testid^="cron-toggle-"]')).toHaveAttribute('aria-checked', 'false', {
        timeout: 10_000,
      });

      // 10. Script-only job cannot be edited via modal
      await dashboard.getByTestId('cron-job-card-job-script').click();
      await expect(dashboard.getByTestId('cron-detail-panel-job-script')).toBeVisible();
      await dashboard.getByTestId('cron-detail-edit-btn').click();
      await expect(page.getByTestId('cron-create-prompt')).toHaveCount(0);

      // 11. Delete created job with confirmation dialog
      await dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: 'Daily Health Audit' }).click();
      await dashboard.getByTestId('cron-detail-delete-btn').click();
      await page.getByTestId('cron-confirm-delete-btn').click();
      await expect(dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: 'Daily Health Audit' })).toHaveCount(0, {
        timeout: 10_000,
      });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('13B · blueprints search/category, launch slot validation, prompt preview, send to chat prefill & create cron', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'CRON-BP',
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.getByTestId('desktop-automation-rail-btn').click();
      const dashboard = page.getByTestId('automation-dashboard');
      await expect(dashboard).toBeVisible({ timeout: 15_000 });

      // Switch to Blueprints tab
      await dashboard.getByRole('tab').nth(1).click();
      await expect(dashboard.getByTestId('blueprint-card-morning-brief')).toBeVisible({ timeout: 10_000 });

      // Search & Category filter
      await dashboard.getByTestId('automation-search-input').fill('morning');
      await expect(dashboard.getByTestId('blueprint-card-morning-brief')).toBeVisible();
      await expect(dashboard.getByTestId('blueprint-card-pr-triage')).toHaveCount(0);
      await dashboard.getByTestId('automation-search-input').fill('');

      await dashboard.getByTestId('automation-category-filter').click();
      await page.getByRole('menuitemradio', { name: /Engineering|研发|工程/i }).click();
      await expect(dashboard.getByTestId('blueprint-card-pr-triage')).toBeVisible();
      await dashboard.getByTestId('automation-category-filter').click();
      await page.getByRole('menuitemradio', { name: /All|全部/i }).first().click();

      // Open Launch Dialog on morning-brief
      await dashboard.getByTestId('blueprint-launch-btn-morning-brief').click();
      await expect(page.getByTestId('bp-slot-focus')).toBeVisible();

      // Required slot validation when empty (clear default value first)
      await page.getByTestId('bp-slot-focus').fill('');
      await page.getByTestId('bp-launch-submit-btn').click();
      await expect(page.getByRole('dialog').last().getByRole('alert')).toBeVisible();

      // Fill slot & toggle Prompt Preview
      await page.getByTestId('bp-slot-focus').fill('Service reliability');
      const previewBtn = page.getByRole('button', { name: /Prompt Preview|提示词预览/i });
      await previewBtn.click();
      await expect(page.getByTestId('bp-launch-prompt-preview')).toContainText('Service reliability');

      // Send to Chat prefill closes the dashboard and focuses chat composer
      await page.getByTestId('bp-launch-prefill-btn').click();
      await expect(page.locator('#msg-input, textarea').first()).toHaveValue(/Service reliability|\/cron|\/blueprint/i);

      // Reopen dashboard -> Blueprints -> Create real Cron job from Blueprint
      await page.getByTestId('desktop-automation-rail-btn').click();
      await expect(dashboard).toBeVisible({ timeout: 10_000 });
      await dashboard.getByRole('tab').nth(1).click();
      await dashboard.getByTestId('blueprint-launch-btn-morning-brief').click();
      await page.getByTestId('bp-launch-name').fill('Morning Brief E2E');
      await page.getByTestId('bp-slot-focus').fill('Release readiness');
      await page.getByTestId('bp-launch-submit-btn').click();

      await dashboard.getByRole('tab').nth(0).click();
      await expect(dashboard).toContainText('Morning Brief E2E', { timeout: 10_000 });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
