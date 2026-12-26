#!/usr/bin/env node
/**
 * Real Electron Desktop Shell CRUD Smoke E2E Runner.
 * Launches the built Electron main bundle (`packages/desktop/dist/main/index.js`)
 * with Playwright `_electron.launch(...)`, verifies native Electron preload IPC,
 * connects through Onboarding (supporting real Docker Hermes Gateway via
 * E2E_REAL_GATEWAY_URL or an isolated ephemeral gateway on OS-shell CI runners),
 * and executes Providers (OAuth + Custom Endpoint), Cron Automation, and Session CRUD.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect } from '@playwright/test';
import { createEphemeralGateway } from '../../e2e/l3/harness/ephemeral-gateway-harness.mjs';
import { attachPageErrorGuard, closeSettingsDialog } from '../../e2e/l3/harness/ui-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const MAIN_ENTRY = path.join(REPO_ROOT, 'packages/desktop/dist/main/index.js');

async function resolveTargetGateway() {
  const realUrl = (process.env.E2E_REAL_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  if (realUrl) {
    return {
      isRealGateway: true,
      baseUrl: realUrl,
      username: process.env.E2E_REAL_GATEWAY_USER || 'admin',
      password: process.env.E2E_REAL_GATEWAY_PASSWORD || 'l3-real-pass',
      mockOpenAiUrl: (process.env.E2E_MOCK_OPENAI_URL || '').trim().replace(/\/+$/, ''),
      close: async () => {},
    };
  }

  const gw = await createEphemeralGateway({
    tag: 'ELEC-CRUD',
    oauthProviders: [
      {
        id: 'fail-start',
        name: 'Fail OAuth Sub',
        flow: 'device_code',
        startError: 'Electron OAuth start unavailable',
        status: { logged_in: false },
      },
      {
        id: 'elec-sub',
        name: 'Electron OAuth Sub',
        flow: 'device_code',
        models: ['elec-pro', 'elec-mini'],
        status: { logged_in: false },
      },
    ],
    oauthPollSequences: {
      'elec-sub': ['pending', 'approved'],
    },
    probeModels: ['elec-ep-pro', 'elec-ep-fast'],
  });

  return {
    isRealGateway: false,
    baseUrl: gw.baseUrl,
    username: gw.username,
    password: gw.password,
    mockOpenAiUrl: '',
    close: () => gw.close(),
  };
}

async function main() {
  if (!fs.existsSync(MAIN_ENTRY)) {
    throw new Error(`Built Electron main entry not found: ${MAIN_ENTRY}. Run "npm run build" first.`);
  }

  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-flux-electron-crud-'));
  const targetGw = await resolveTargetGateway();
  let app = null;

  try {
    const launchEnv = {
      ...process.env,
      FLUX_USER_DATA_DIR: tmpUserData,
      FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      APPDATA: tmpUserData,
      XDG_CONFIG_HOME: tmpUserData,
      XDG_DATA_HOME: tmpUserData,
      ...(process.platform === 'darwin' ? { HOME: tmpUserData } : {}),
    };
    const launchArgs = [
      MAIN_ENTRY,
      `--user-data-dir=${tmpUserData}`,
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    ];

    app = await electron.launch({
      args: launchArgs,
      cwd: REPO_ROOT,
      env: launchEnv,
      timeout: 30_000,
    });

    const page = await app.firstWindow();
    const guard = attachPageErrorGuard(page);

    try {
      await page.waitForLoadState('domcontentloaded');
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 20_000 });

      // 1. Verify Electron native preload IPC bridge (not browser proxy mode)
      const bridgeShape = await page.evaluate(() => ({
        hasHttpProxy: typeof window.hermesDesktop?.httpProxy === 'function',
        hasAuthGateway: typeof window.hermesDesktop?.authenticateGateway === 'function',
        hasProxyWsUrl: typeof window.hermesDesktop?.proxyWebSocketUrl === 'function',
      }));
      assert.equal(bridgeShape.hasHttpProxy, true, 'Electron preload must expose httpProxy');
      assert.equal(bridgeShape.hasAuthGateway, true, 'Electron preload must expose authenticateGateway');
      assert.equal(bridgeShape.hasProxyWsUrl, false, 'Electron preload must not expose browser proxyWebSocketUrl');

      // 2. Connect to Direct Gateway through real Electron Onboarding UI
      await page.getByTestId('onboard-direct').click();
      await page.getByTestId('onboard-direct-host').fill(targetGw.baseUrl);
      await page.getByTestId('onboard-direct-user').fill(targetGw.username);
      await page.getByTestId('onboard-direct-pass').fill(targetGw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 25_000 });
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 20_000 });
      guard.assertClean();

      // 3. Settings -> Model Providers CRUD (OAuth error/dismiss + poll + logout; Custom Endpoint Add/Edit/Delete)
      await page.locator('#rail-open-settings-btn').click();
      const settingsDlg = page.getByTestId('settings-dialog');
      await expect(settingsDlg).toBeVisible({ timeout: 10_000 });
      await settingsDlg.locator('[data-settings-section="providers"]').click();
      await expect(page.getByTestId('provider-add-btn')).toBeVisible({ timeout: 15_000 });

      if (!targetGw.isRealGateway) {
        await page.getByTestId('provider-add-btn').click();
        await expect(page.getByTestId('provider-add-dialog')).toBeVisible();

        await page.getByTestId('provider-tab-subscription').click();
        await guard.allowExpectedHttpErrors(
          { urlPattern: '/api/providers/oauth/fail-start/start', statuses: [500, 502] },
          async () => {
            await page.getByTestId('provider-sub-login-fail-start').click();
            await expect(page.getByTestId('provider-login-dismiss')).toBeVisible({ timeout: 10_000 });
          },
        );
        await expect(page.getByTestId('provider-sub-login-elec-sub')).toBeEnabled();
        await page.getByTestId('provider-login-dismiss').click();

        await page.getByTestId('provider-sub-login-elec-sub').click();
        await expect(page.getByTestId('provider-login-dismiss')).toBeVisible({ timeout: 15_000 });
        await page.getByTestId('provider-login-dismiss').click();
        await page.getByTestId('provider-page-back').click();
        await page.getByTestId('provider-page-back').click();

        const oauthRow = settingsDlg.locator('[data-provider-key="subscription:elec-sub"]');
        await expect(oauthRow).toBeVisible({ timeout: 10_000 });
        await page.getByTestId('provider-manage-elec-sub').click();
        await page.getByTestId('provider-row-logout-elec-sub').click();
        await page.getByTestId('provider-disconnect-default').click();
        await expect(page.locator('#flux-confirm-modal-overlay')).toBeVisible();
        await page.locator('#btn-confirm-modal-ok').click();
        await expect(oauthRow).toHaveCount(0, { timeout: 10_000 });
      }

      // Custom endpoint Add -> Edit -> Delete (non-default so deletion stays unlocked)
      await page.getByTestId('provider-add-btn').click();
      await page.getByTestId('provider-tab-custom').click();
      await page.locator('#provider-endpoint-name').fill('Electron Endpoint');
      const epUrl = targetGw.mockOpenAiUrl ? `${targetGw.mockOpenAiUrl}/v1` : 'https://elec.example.com/v1';
      await page.locator('#provider-endpoint-url').fill(epUrl);
      await page.locator('#provider-endpoint-key').fill('sk-elec-key');
      await page.getByTestId('provider-probe-btn').click();
      await page.getByTestId('provider-next-model').click();
      await page.getByTestId('provider-next-bots').click();
      await expect(page.getByTestId('provider-save-btn')).toBeEnabled({ timeout: 10_000 });
      const makeDefault = page.getByTestId('custom-endpoint-make-default-switch');
      await expect(makeDefault).toHaveAttribute('aria-checked', 'false');
      await page.getByTestId('provider-save-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveCount(0, { timeout: 15_000 });

      const customRow = settingsDlg.locator('[data-provider-key="custom:electron-endpoint"]');
      await expect(customRow).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('provider-manage-electron-endpoint').click();
      await page.getByTestId('provider-row-edit-electron-endpoint').click();
      await page.locator('#provider-endpoint-name').fill('Electron Endpoint v2');
      await page.getByTestId('provider-next-model').click();
      await page.getByTestId('provider-save-btn').click();
      await expect(customRow).toContainText('Electron Endpoint v2', { timeout: 15_000 });

      await page.getByTestId('provider-row-delete-electron-endpoint').click();
      await expect(page.locator('#flux-confirm-modal-overlay')).toBeVisible();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(customRow).toHaveCount(0, { timeout: 15_000 });
      await closeSettingsDialog(page);
      guard.assertClean();

      // 4. Scheduled Tasks (Cron): Open -> Create -> Pause/Resume -> Edit -> Delete
      await page.getByTestId('desktop-automation-rail-btn').click();
      const dashboard = page.getByTestId('automation-dashboard');
      await expect(dashboard).toBeVisible({ timeout: 15_000 });
      await dashboard.getByTestId('automation-create-trigger').click();
      await page.getByTestId('cron-create-name').fill('Electron Cron Job');
      await page.getByTestId('cron-create-prompt').fill('Verify electron cron CRUD');
      await page.getByTestId('cron-create-submit-btn').click();

      await expect(page.getByRole('dialog').locator('.task-title')).toHaveText('Electron Cron Job');
      await page.keyboard.press('Escape');
      const cronCard = dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: 'Electron Cron Job' }).first();
      await expect(cronCard).toBeVisible({ timeout: 15_000 });
      const cronId = String(await cronCard.getAttribute('data-testid')).replace('cron-job-card-', '');

      await dashboard.getByTestId(`cron-toggle-${cronId}`).click();
      await expect(dashboard.getByTestId(`cron-toggle-${cronId}`)).toHaveAttribute('aria-checked', 'false', {
        timeout: 10_000,
      });
      await dashboard.getByTestId(`cron-toggle-${cronId}`).click();
      await expect(dashboard.getByTestId(`cron-toggle-${cronId}`)).toHaveAttribute('aria-checked', 'true', {
        timeout: 10_000,
      });

      await cronCard.click();
      await expect(page.locator('[data-testid^="cron-detail-panel-"]')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('cron-detail-edit-btn').click();
      await page.getByTestId('cron-create-prompt').fill('Updated electron cron prompt');
      await page.getByTestId('cron-create-submit-btn').click();

      const savedDetail = page.locator('[data-testid^="cron-detail-panel-"]');
      await expect(savedDetail).toContainText('Updated electron cron prompt', { timeout: 15_000 });
      await page.keyboard.press('Escape');
      await expect(savedDetail).toHaveCount(0);
      await cronCard.click();
      await expect(page.locator('[data-testid^="cron-detail-panel-"]')).toContainText(
        'Updated electron cron prompt',
        { timeout: 15_000 },
      );
      await page.getByTestId('automation-more').click();
      await page.getByTestId('cron-detail-delete-btn').click();
      await page.getByTestId('cron-confirm-delete-btn').click();
      await expect(dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: 'Electron Cron Job' })).toHaveCount(0, {
        timeout: 15_000,
      });
      await page.getByTestId('desktop-automation-rail-btn').click();
      guard.assertClean();

      // 5. Left Rail New Chat -> Send Prompt & Reply -> Mark Done -> Restore -> Delete
      await page.getByTestId('rail-new-chat-btn').click();
      const newChatDlg = page.getByTestId('new-chat-dialog');
      await expect(newChatDlg).toBeVisible({ timeout: 10_000 });
      await newChatDlg.locator('[data-new-chat-bot="default"]').first().click();
      await expect(newChatDlg).toHaveCount(0, { timeout: 15_000 });

      const input = page.locator('#dock-prompt-input');
      await input.fill('Ping Electron CRUD Smoke');
      await page.locator('#dock-send-btn').click();
      const expectedReply = targetGw.isRealGateway ? 'REAL_GW_E2E_OK' : 'L3 Echo [ELEC-CRUD]: Ping Electron CRUD Smoke';
      await expect(page.locator('#conversation-stream')).toContainText(expectedReply, { timeout: 30_000 });

      const targetSession = page.locator('aside [data-entity-row="session"]').first();
      await targetSession.click({ button: 'right' });
      const ctxMenu = page.locator('#session-context-menu');
      await expect(ctxMenu).toBeVisible();
      await ctxMenu.locator('[data-action="mark-done"]').click();
      await page.locator('#btn-confirm-modal-ok').click();

      await page.getByTestId('rail-done-toggle').click();
      const doneRow = page.locator('#rail-done-nested-list [data-entity-row="session"]').first();
      await expect(doneRow).toBeVisible({ timeout: 10_000 });
      await doneRow.click({ button: 'right' });
      await ctxMenu.locator('[data-action="restore-active"]').click();

      const activeAgain = page.locator('aside [data-section="sessions"] [data-entity-row="session"]').first();
      await expect(activeAgain).toBeVisible({ timeout: 10_000 });
      await activeAgain.click({ button: 'right' });
      await ctxMenu.locator('[data-action="delete"]').click();
      await page.locator('#btn-confirm-modal-ok').click();

      guard.assertClean();
      console.log(`✔ Electron (${process.platform}) CRUD smoke E2E passed.`);
    } finally {
      guard.dispose();
    }
  } finally {
    if (app) {
      await Promise.race([
        app.close().catch((err) => {
          console.warn('[run-electron-crud-e2e] app.close() error ignored during cleanup:', err?.message || err);
        }),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
      try {
        app.process()?.kill('SIGKILL');
      // gate-degrade: process may have already exited cleanly on app.close()
      } catch {}
    }
    await targetGw.close();
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('✖ Electron CRUD smoke E2E failed:', err);
    process.exit(1);
  });
