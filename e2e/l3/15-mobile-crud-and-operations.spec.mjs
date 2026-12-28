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

test.describe('L3 15 · Mobile (390x844) Providers OAuth, Multi-GW Projects, Automation & Bot Hub CRUD', () => {
  test('15A · mobile settings providers OAuth + custom endpoint CRUD & multi-gateway scoped projects CRUD', async ({
    page,
  }) => {
    const gwA = await createEphemeralGateway({
      tag: 'MOB-A',
      defaultWorkspaceCwd: '/workspace/moba',
      workspaceFiles: {
        '/workspace/moba': [{ name: 'README.md', content: '# Mobile A' }],
      },
      oauthProviders: [
        {
          id: 'mob-sub',
          name: 'Mobile OAuth Sub',
          flow: 'device_code',
          models: ['mob-pro', 'mob-lite'],
          status: { logged_in: false },
        },
      ],
      oauthPollSequences: {
        'mob-sub': ['pending', 'approved'],
      },
      probeModels: ['edge-chat', 'edge-mini'],
    });
    const gwB = await createEphemeralGateway({
      tag: 'MOB-B',
      defaultWorkspaceCwd: '/workspace/mobb',
      workspaceFiles: {
        '/workspace/mobb': [{ name: 'README.md', content: '# Mobile B' }],
      },
      projects: [{ id: 'mob-b-seed', name: 'Mobile B Seed', path: '/workspace/mobb', primary_path: '/workspace/mobb' }],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectMobileDirectGateway(page, live.baseUrl, gwA);

      // 1. Add GW-B so multi-gateway scoped project & provider checks are real
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-gateway').click();
      await page.getByTestId('gateway-add-btn').click();
      const choiceDlg = page.getByTestId('gateway-add-choice-page');
      if (await choiceDlg.isVisible().catch(() => false)) {
        await page.getByTestId('gateway-choice-local-btn').click();
      }
      await page.getByTestId('gateway-form-name').fill('MobB');
      await page.getByTestId('gateway-form-url').fill(gwB.baseUrl);
      await page.getByTestId('gateway-form-username').fill(gwB.username);
      await page.getByTestId('gateway-form-password').fill(gwB.password);
      await page.getByTestId('gateway-form-save').click();
      await expect(page.getByTestId('gateway-direct-subpage')).toHaveCount(0, { timeout: 15_000 });
      await page.getByTestId('mobile-settings-back').click();

      // 2. Mobile Providers: OAuth poll -> approved -> view models -> logout + Custom Endpoint CRUD
      await page.getByTestId('mobile-settings-row-providers').click();
      await expect(page.getByTestId('mobile-settings-providers')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      await page.getByTestId('provider-add-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveAttribute('data-presentation', 'page');
      await page.getByTestId('provider-tab-subscription').click();
      await page.getByTestId('provider-sub-login-mob-sub').click();
      await expect(page.getByTestId('provider-login-dismiss')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('provider-login-dismiss').click();
      await page.getByTestId('mobile-settings-back').click();

      await page.getByTestId('mobile-settings-back').click();
      const mobSubRow = page.locator('[data-provider-key="subscription:mob-sub"]');
      await expect(mobSubRow).toBeVisible({ timeout: 10_000 });
      await mobSubRow.click();
      await page.getByTestId('provider-row-logout-mob-sub').click();
      await page.getByTestId('provider-disconnect-default').click();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(mobSubRow).toHaveCount(0, { timeout: 10_000 });

      // Custom endpoint add (without makeDefault) -> view models -> edit -> delete
      await page.getByTestId('provider-add-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveAttribute('data-presentation', 'page');
      await page.getByTestId('provider-tab-custom').click();
      await page.locator('#provider-endpoint-name').fill('Edge Proxy');
      await page.locator('#provider-endpoint-url').fill('https://edge.example.com/v1');
      await page.locator('#provider-endpoint-key').fill('sk-edge-123');
      await page.getByTestId('provider-probe-btn').click();
      await page.getByTestId('provider-next-model').click();
      await page.getByTestId('provider-next-bots').click();
      await expect(page.getByTestId('custom-endpoint-make-default-switch')).toHaveAttribute('aria-checked', 'false');
      await page.getByTestId('provider-save-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveCount(0, { timeout: 10_000 });

      const edgeRow = page.locator('[data-provider-key="custom:edge-proxy"]');
      await expect(edgeRow).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('provider-manage-edge-proxy').click();
      await page.getByTestId('provider-row-models-edge-proxy').click();
      await expect(page.getByTestId('provider-models-page')).toHaveAttribute('data-presentation', 'page');
      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('provider-row-edit-edge-proxy').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveAttribute('data-presentation', 'page');
      await page.locator('#provider-endpoint-name').fill('Edge Proxy v2');
      await page.getByTestId('provider-next-model').click();
      await page.getByTestId('provider-save-btn').click();
      await expect(edgeRow).toContainText('Edge Proxy v2', { timeout: 10_000 });

      await page.getByTestId('provider-row-delete-edge-proxy').click();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(edgeRow).toHaveCount(0, { timeout: 10_000 });
      await assertNoHorizontalOverflow(page);

      // 3. Mobile Projects CRUD under Multi-Gateway (exercises isSelectedSettingsGatewayConnected fix)
      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('mobile-settings-row-projects').click();
      await expect(page.getByTestId('mobile-settings-projects')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      await page.getByTestId('mobile-projects-open-create-btn').click();
      await expect(page.getByTestId('create-project-dialog')).toHaveAttribute('data-presentation', 'page');
      await page.locator('#settings-project-name').fill('Mob Project');
      await page.locator('#settings-project-path').fill('/workspace/mob-proj');
      await page.getByTestId('create-project-dialog').locator('button[type="submit"]').click();
      await expect(page.getByTestId('create-project-dialog')).toHaveCount(0, { timeout: 10_000 });

      const mobProjRow = page.locator('[data-mobile-project-id="mob-project"]');
      await expect(mobProjRow).toBeVisible({ timeout: 10_000 });

      await page.locator('[data-mobile-project-rename="mob-project"]').click();
      await page.getByTestId('mobile-project-rename-input').fill('Mob Renamed');
      await page.getByTestId('mobile-project-rename-confirm').click();
      await expect(mobProjRow).toContainText('Mob Renamed', { timeout: 10_000 });

      await mobProjRow.getByRole('button', { name: /Delete|删除/i }).click();
      await expect(page.getByTestId('mobile-project-delete-confirm')).toBeVisible();
      await mobProjRow.getByRole('button', { name: /Confirm|确认/i }).click();
      await expect(mobProjRow).toHaveCount(0, { timeout: 10_000 });

      guard.assertClean();
    } finally {
      await gwA.close();
      await gwB.close();
      await live.close();
    }
  });

  test('15B · mobile automation CRUD (filter, create, pause, detail->edit closes cleanly without blank overlay, delete, blueprint launch) & bot hub/new chat', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'MOB-AUTO',
      extraProfiles: [{ name: 'mob-bot', display_name: 'Mobile Helper' }],
      projects: [{ id: 'mob-p', name: 'Mobile Repo', path: '/workspace/mob', primary_path: '/workspace/mob' }],
      cronJobs: [
        {
          job_id: 'mob-paused-1',
          name: 'Mobile Paused Check',
          profile: 'default',
          schedule: '0 6 * * *',
          prompt: 'Check status',
          enabled: false,
          state: 'paused',
          deliver: 'origin',
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectMobileDirectGateway(page, live.baseUrl, gw);

      // 1. Open Automation via Mobile Hub Menu
      await page.getByTestId('mobile-hub-menu-trigger').click();
      await page.getByTestId('mobile-hub-menu-automation').click();
      const autoScreen = page.getByTestId('mobile-automation-screen');
      await expect(autoScreen).toBeVisible({ timeout: 10_000 });
      await expect(autoScreen.getByTestId('cron-job-card-mob-paused-1')).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page);

      // 2. Inline Search -> Filter Miss -> Done -> Inline Reset
      await expect(page.getByTestId('mobile-auto-filter-btn')).toHaveCount(0);
      await page.getByTestId('mobile-automation-search-btn').click();
      const searchInput = page.getByTestId('automation-search-input');
      await expect(searchInput).toBeVisible();
      await searchInput.fill('NoSuchJobMatch');
      await expect(autoScreen.getByTestId('cron-job-card-mob-paused-1')).toHaveCount(0);
      await page.getByTestId('mobile-automation-search-done').click();
      await expect(page.getByTestId('mobile-automation-search-btn')).toHaveAttribute('data-active', 'true');
      await autoScreen.getByRole('button', { name: /Clear search and filters|清除搜索和筛选/ }).first().click();
      await expect(autoScreen.getByTestId('cron-job-card-mob-paused-1')).toBeVisible();

      // 3. Create Job on mobile (header "+ New Schedule" button)
      await page.getByTestId('mobile-automation-create-trigger').click();
      await expect(page.getByTestId('mobile-automation-overlay')).toBeVisible();
      await page.getByTestId('cron-create-name').fill('Mobile Pulse');
      await page.getByTestId('cron-create-prompt').fill('Initial mobile prompt');
      await page.getByTestId('cron-create-submit-btn').click();
      await expect(page.getByTestId('mobile-automation-overlay').locator('.task-title')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('mobile-automation-overlay').getByRole('button', { name: /^(Back|返回)$/ }).click();
      await expect(page.getByTestId('mobile-automation-overlay')).toHaveCount(0, { timeout: 10_000 });

      const pulseCard = autoScreen.locator('[data-testid^="cron-job-card-"]', { hasText: 'Mobile Pulse' });
      await expect(pulseCard).toBeVisible({ timeout: 10_000 });

      // 4. Save returns to the updated detail. Back must dismiss it without a blank overlay.
      await pulseCard.click();
      await expect(page.getByTestId('mobile-automation-overlay')).toBeVisible();
      await page.getByTestId('cron-detail-edit-btn').click();
      await page.getByTestId('cron-create-prompt').fill('Edited mobile prompt');
      await page.getByTestId('cron-create-submit-btn').click();
      await expect(page.getByTestId('mobile-automation-overlay').locator('.task-title')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('mobile-automation-overlay').getByRole('button', { name: /^(Back|返回)$/ }).click();
      await expect(page.getByTestId('mobile-automation-overlay')).toHaveCount(0, { timeout: 10_000 });

      const updatedPulse = autoScreen.locator('[data-testid^="cron-job-card-"]', { hasText: 'Mobile Pulse' });
      await expect(updatedPulse).toBeVisible({ timeout: 10_000 });
      await updatedPulse.click();
      await expect(page.getByTestId('mobile-automation-overlay')).toContainText('Edited mobile prompt');

      // 5. Run Now & Delete from Detail
      await page.getByTestId('cron-detail-run-btn').click();
      await page.getByTestId('automation-more').click();
      await page.getByTestId('cron-detail-delete-btn').click();
      await page.getByTestId('cron-confirm-delete-btn').click();
      await expect(page.getByTestId('mobile-automation-overlay')).toHaveCount(0, { timeout: 10_000 });
      await expect(autoScreen.locator('[data-testid^="cron-job-card-"]', { hasText: 'Mobile Pulse' })).toHaveCount(0);

      // 6. Blueprints Tab -> Launch Morning Brief -> Create Cron
      await autoScreen.getByRole('tab').nth(1).click();
      await expect(page.getByTestId('blueprint-launch-btn-morning-brief')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('blueprint-launch-btn-morning-brief').click();
      await expect(page.getByTestId('mobile-automation-overlay')).toBeVisible();
      await page.getByTestId('cron-create-name').fill('Mobile Brief');
      await page.getByTestId('bp-slot-time').fill('08:15');
      await page.getByTestId('bp-launch-submit-btn').click();
      await expect(page.getByTestId('mobile-automation-overlay').locator('.task-title')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('mobile-automation-overlay').getByRole('button', { name: /^(Back|返回)$/ }).click();
      await expect(page.getByTestId('mobile-automation-overlay')).toHaveCount(0, { timeout: 10_000 });
      await autoScreen.getByRole('tab').first().click();
      await expect(autoScreen).toContainText('Mobile Brief', { timeout: 10_000 });

      // 7. Mobile Bot Hub & New Chat Sheet geometry & interactions
      await page.getByTestId('mobile-automation-back-btn').click();
      await page.getByTestId('mobile-hub-menu-trigger').click();
      await page.getByTestId('mobile-hub-menu-bots').click();
      await expect(page.getByTestId('mobile-bot-hub')).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page);

      await page.getByTestId('mobile-bots-back-btn').click();
      await page.getByTestId('mobile-new-chat-trigger').click();
      await expect(page.getByTestId('mobile-newchat-project-chip')).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page);

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
