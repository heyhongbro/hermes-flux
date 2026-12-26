import { test, expect } from './harness/pw.mjs';
import { startEphemeralBrowserLive } from './harness/ephemeral-gateway-harness.mjs';
import {
  assertLayoutIntegrity,
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
  closeSettingsDialog,
} from './harness/ui-helpers.mjs';

const REAL_GW_URL = (process.env.E2E_REAL_GATEWAY_URL || '').trim().replace(/\/+$/, '');
const REAL_GW_USER = process.env.E2E_REAL_GATEWAY_USER || 'admin';
const REAL_GW_PASSWORD = process.env.E2E_REAL_GATEWAY_PASSWORD || 'l3-real-pass';
const MOCK_OPENAI_URL = (process.env.E2E_MOCK_OPENAI_URL || '').trim().replace(/\/+$/, '');

async function connectDesktopRealGateway(page, baseUrl) {
  await page.goto(`${baseUrl}/?reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('onboard-direct').click();
  await page.getByTestId('onboard-direct-host').fill(REAL_GW_URL);
  await page.getByTestId('onboard-direct-user').fill(REAL_GW_USER);
  await page.getByTestId('onboard-direct-pass').fill(REAL_GW_PASSWORD);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 25_000 });
  await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 20_000 });
}

async function connectMobileRealGateway(page, baseUrl) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/?shell=mobile&reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('onboard-mobile-tab-direct').click();
  await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
  await page.getByTestId('onboard-direct-host').fill(REAL_GW_URL);
  await page.getByTestId('onboard-direct-user').fill(REAL_GW_USER);
  await page.getByTestId('onboard-direct-pass').fill(REAL_GW_PASSWORD);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 25_000 });
  await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 20_000 });
}

test.describe('L3 05b · Real Upstream Hermes Gateway Interactive UI CRUD (Zero Mock)', () => {
  let live;

  test.beforeAll(async () => {
    if (!REAL_GW_URL) {
      throw new Error(
        'E2E_REAL_GATEWAY_URL must be set to run 05b-real-hermes-gateway-crud.spec.mjs (never silently skip real-gateway verification).',
      );
    }
    live = await startEphemeralBrowserLive();
  });

  test.afterAll(async () => {
    await live?.close();
  });

  test('Desktop 1280x800 · Real Gateway UI CRUD: Providers, Cron, Projects & Sessions persist across reload', async ({
    page,
  }) => {
    const guard = attachPageErrorGuard(page);
    const runTag = Date.now();
    const providerName = `Real E2E Prov ${runTag}`;
    const providerSlug = `real-e2e-prov-${runTag}`;
    const providerBaseUrl = MOCK_OPENAI_URL ? `${MOCK_OPENAI_URL}/v1` : `${REAL_GW_URL}/v1`;
    const cronName = `Real GW Cron ${runTag}`;
    const projName = `Real E2E Proj ${runTag}`;
    const projPath = `/tmp/real-e2e-proj-${runTag}`;

    try {
      await connectDesktopRealGateway(page, live.baseUrl);
      await assertNoHorizontalOverflow(page);

      // 1. Settings -> Model Providers (real gateway REST + config.yaml persistence)
      await page.locator('#rail-open-settings-btn').click();
      const settingsDlg = page.getByTestId('settings-dialog');
      await expect(settingsDlg).toBeVisible({ timeout: 10_000 });
      await settingsDlg.locator('[data-settings-section="providers"]').click();
      await expect(page.getByTestId('provider-add-btn')).toBeVisible({ timeout: 15_000 });

      await page.getByTestId('provider-add-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toBeVisible();
      await expect(page.getByTestId('provider-tab-subscription')).toBeVisible();

      await page.getByTestId('provider-tab-custom').click();
      await page.locator('#provider-endpoint-name').fill(providerName);
      await page.locator('#provider-endpoint-url').fill(providerBaseUrl);
      await page.locator('#provider-endpoint-key').fill('sk-real-e2e-key');
      if (MOCK_OPENAI_URL) {
        await page.getByTestId('provider-probe-btn').click();
        await expect(page.getByTestId('provider-add-dialog').getByRole('status')).toContainText(/Connected|连接正常/i, {
          timeout: 15_000,
        });
      }
      await page.getByTestId('provider-next-model').click();
      if (!MOCK_OPENAI_URL) await page.getByPlaceholder('gpt-5.4').fill('l3-mock-model');
      await page.getByTestId('provider-next-bots').click();
      const makeDefaultSwitch = page.getByTestId('custom-endpoint-make-default-switch');
      await expect(makeDefaultSwitch).toHaveAttribute('aria-checked', 'false');
      await page.getByTestId('provider-save-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveCount(0, { timeout: 15_000 });

      const customRow = settingsDlg.locator(`[data-provider-key="custom:${providerSlug}"]`);
      await expect(customRow).toBeVisible({ timeout: 15_000 });
      await closeSettingsDialog(page);

      // Verify custom endpoint persisted on real Gateway across page reload
      await page.reload();
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 20_000 });
      await page.locator('#rail-open-settings-btn').click();
      await expect(settingsDlg).toBeVisible({ timeout: 10_000 });
      await settingsDlg.locator('[data-settings-section="providers"]').click();
      await expect(customRow).toBeVisible({ timeout: 15_000 });

      await customRow.click();
      await page.getByTestId(`provider-row-edit-${providerSlug}`).click();
      await page.locator('#provider-endpoint-name').fill(`${providerName} v2`);
      await page.getByTestId('provider-next-model').click();
      await page.getByTestId('provider-save-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveCount(0, { timeout: 15_000 });
      await expect(customRow).toContainText(`${providerName} v2`, { timeout: 15_000 });

      await page.getByTestId(`provider-row-delete-${providerSlug}`).click();
      await expect(page.locator('#flux-confirm-modal-overlay')).toBeVisible();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(customRow).toHaveCount(0, { timeout: 15_000 });
      await closeSettingsDialog(page);

      // 2. Scheduled Tasks (Real Gateway cron.manage + reload persistence + edit/pause/delete)
      await page.getByTestId('desktop-automation-rail-btn').click();
      const dashboard = page.getByTestId('automation-dashboard');
      await expect(dashboard).toBeVisible({ timeout: 15_000 });

      await dashboard.getByTestId('automation-create-trigger').click();
      await page.getByTestId('cron-create-name').fill(cronName);
      await page.getByTestId('cron-create-prompt').fill('Check real gateway health status');
      await page.getByTestId('cron-create-submit-btn').click();

      await expect(page.getByRole('dialog').locator('.task-title')).toHaveText(cronName, { timeout: 15_000 });
      await page.keyboard.press('Escape');
      const cronCard = dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: cronName }).first();
      await expect(cronCard).toBeVisible({ timeout: 15_000 });

      // Reload & confirm persisted in real Gateway store
      await page.reload();
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 20_000 });
      await page.getByTestId('desktop-automation-rail-btn').click();
      await expect(dashboard).toBeVisible({ timeout: 15_000 });
      const reloadedCard = dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: cronName }).first();
      await expect(reloadedCard).toBeVisible({ timeout: 15_000 });
      const jobId = String(await reloadedCard.getAttribute('data-testid')).replace('cron-job-card-', '');

      // Pause & Resume
      await dashboard.getByTestId(`cron-toggle-${jobId}`).click();
      await expect(dashboard.getByTestId(`cron-toggle-${jobId}`)).toHaveAttribute('aria-checked', 'false', {
        timeout: 15_000,
      });
      await dashboard.getByTestId(`cron-toggle-${jobId}`).click();
      await expect(dashboard.getByTestId(`cron-toggle-${jobId}`)).toHaveAttribute('aria-checked', 'true', {
        timeout: 15_000,
      });

      // Detail -> Edit -> Verify updated prompt -> Delete
      await reloadedCard.click();
      await expect(page.locator('[data-testid^="cron-detail-panel-"]')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('cron-detail-edit-btn').click();
      await page.getByTestId('cron-create-prompt').fill('Updated real gateway cron prompt');
      await page.getByTestId('cron-create-submit-btn').click();

      const savedDetail = page.locator('[data-testid^="cron-detail-panel-"]');
      await expect(savedDetail).toContainText('Updated real gateway cron prompt', { timeout: 15_000 });
      await page.keyboard.press('Escape');
      await expect(savedDetail).toHaveCount(0);
      const editedCard = dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: cronName }).first();
      await expect(editedCard).toBeVisible({ timeout: 15_000 });
      await editedCard.click();
      await expect(page.locator('[data-testid^="cron-detail-panel-"]')).toContainText(
        'Updated real gateway cron prompt',
        { timeout: 15_000 },
      );

      await page.getByTestId('automation-more').click();
      await page.getByTestId('cron-detail-delete-btn').click();
      await page.getByTestId('cron-confirm-delete-btn').click();
      await expect(dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: cronName })).toHaveCount(0, {
        timeout: 15_000,
      });
      await page.getByTestId('desktop-automation-rail-btn').click();

      // 3. Projects CRUD against real Gateway
      await page.locator('#rail-open-settings-btn').click();
      await expect(settingsDlg).toBeVisible({ timeout: 10_000 });
      await settingsDlg.locator('[data-settings-section="projects"]').click();
      await page.getByTestId('settings-project-open-create-btn').click();
      const createProjDlg = page.getByTestId('create-project-dialog');
      await expect(createProjDlg).toBeVisible();
      await page.locator('#settings-project-name').fill(projName);
      await page.locator('#settings-project-path').fill(projPath);
      await createProjDlg.locator('button[type="submit"]').click();
      await expect(createProjDlg).toHaveCount(0, { timeout: 15_000 });

      const projRow = settingsDlg.locator('[data-settings-project-id]', { hasText: projName }).first();
      await expect(projRow).toBeVisible({ timeout: 15_000 });
      const createdProjId = String((await projRow.getAttribute('data-settings-project-id')) || '').trim();
      expect(createdProjId).not.toBe('');
      const exactProjRow = settingsDlg.locator(`[data-settings-project-id="${createdProjId}"]`);
      await settingsDlg.locator(`[data-settings-project-rename="${createdProjId}"]`).click();
      await page.getByTestId('settings-project-rename-input').fill(`${projName} v2`);
      await page.getByTestId('settings-project-rename-confirm').click();
      await expect(exactProjRow).toContainText(`${projName} v2`, { timeout: 15_000 });

      await exactProjRow.getByRole('button', { name: /Delete|删除/i }).click();
      await expect(page.getByTestId('settings-project-delete-confirm')).toBeVisible();
      await exactProjRow.getByRole('button', { name: /Confirm|确认/i }).click();
      await expect(exactProjRow).toHaveCount(0, { timeout: 15_000 });
      await closeSettingsDialog(page);

      // 4. Left Rail Session Create -> Live Turn -> Reload Persistence -> Pin -> Delete -> Drawer Toggle
      const shortTag = String(runTag).slice(-6);
      await page.getByTestId('rail-new-chat-btn').click();
      const newChatDlg = page.getByTestId('new-chat-dialog');
      await expect(newChatDlg).toBeVisible({ timeout: 10_000 });
      await newChatDlg.locator('[data-new-chat-bot="default"]').first().click();
      await expect(newChatDlg).toHaveCount(0, { timeout: 15_000 });

      const promptInput = page.locator('#dock-prompt-input');
      await expect(promptInput).toBeEnabled({ timeout: 15_000 });
      await promptInput.fill(`S${shortTag} Persist`);
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_E2E_OK: S${shortTag} Persist`, {
        timeout: 45_000,
      });
      await expect(page.locator('#dock-send-btn')).toBeVisible({ timeout: 25_000 });

      const sessionBtn = page
        .locator('aside [data-section="sessions"] button[data-entity-row="session"]', {
          hasText: `S${shortTag}`,
        })
        .first();
      await expect(sessionBtn).toBeVisible({ timeout: 15_000 });
      const initialSessionId = String((await sessionBtn.getAttribute('data-id')) || '').trim();
      expect(initialSessionId).not.toBe('');

      // Reload & confirm persisted in real Gateway SQLite store across full reload
      await page.reload();
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 20_000 });

      const persistedSession = page
        .locator('aside [data-section="sessions"] button[data-entity-row="session"]', {
          hasText: `S${shortTag}`,
        })
        .first();
      await expect(persistedSession).toBeVisible({ timeout: 15_000 });
      const sessionId = String((await persistedSession.getAttribute('data-id')) || '').trim();
      expect(sessionId).not.toBe('');

      // Context menu -> Pin & Delete -> Confirm
      await persistedSession.click({ button: 'right' });
      const ctxMenu = page.locator('#session-context-menu');
      await expect(ctxMenu).toBeVisible();
      await ctxMenu.locator('[data-action="pin"]').click();
      await expect(persistedSession).toBeVisible({ timeout: 10_000 });

      const exactSessionBtn = page
        .locator(`aside [data-section="sessions"] button[data-entity-row="session"][data-id="${sessionId}"]`)
        .first();
      await exactSessionBtn.click({ button: 'right' });
      await expect(ctxMenu).toBeVisible();
      await ctxMenu.locator('[data-action="delete"]').click();
      await expect(page.locator('#flux-confirm-modal-overlay')).toBeVisible({ timeout: 10_000 });
      await page.locator('#btn-confirm-modal-ok').click();
      try {
        await expect(page.locator(`aside button[data-entity-row="session"][data-id="${sessionId}"]`)).toHaveCount(0, {
          timeout: 15_000,
        });
      } catch (err) {
        const notice = String((await page.locator('#dock-notice').textContent().catch(() => '')) || '').trim();
        throw new Error(notice ? `${err.message}\n[#dock-notice]: ${notice}` : err.message);
      }

      // Toggle Done drawer open/closed cleanly
      await page.getByTestId('rail-done-toggle').click();
      await page.getByTestId('rail-done-toggle').click();

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('Mobile 390x844 · Real Gateway ConfirmModal Provider Delete & Automation Edit Overlay Clean Close', async ({
    page,
  }) => {
    const guard = attachPageErrorGuard(page);
    const runTag = Date.now();
    const mobProvName = `Mob Real Prov ${runTag}`;
    const mobProvSlug = `mob-real-prov-${runTag}`;
    const mobProvUrl = MOCK_OPENAI_URL ? `${MOCK_OPENAI_URL}/v1` : `${REAL_GW_URL}/v1`;
    const mobCronName = `Mob Real Cron ${runTag}`;

    try {
      await connectMobileRealGateway(page, live.baseUrl);

      // 1. Mobile Settings -> Providers -> Add & Delete via ConfirmModal
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-providers').click();
      await expect(page.getByTestId('mobile-settings-providers')).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);

      await page.getByTestId('provider-add-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveAttribute('data-presentation', 'page');
      await expect(page.locator('.m-settings-page [role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('provider-add-dialog').locator('.surface-raised')).toHaveCount(0);
      await page.getByTestId('provider-tab-custom').click();
      await expect(page.getByTestId('provider-add-dialog').locator('.surface-raised')).toHaveCount(0);
      await page.locator('#provider-endpoint-name').fill(mobProvName);
      await page.locator('#provider-endpoint-url').fill(mobProvUrl);
      await page.locator('#provider-endpoint-key').fill('sk-mob-real-key');
      if (MOCK_OPENAI_URL) {
        await page.getByTestId('provider-probe-btn').click();
        await expect(page.getByTestId('provider-add-dialog').getByRole('status')).toContainText(/Connected|连接正常/i, {
          timeout: 15_000,
        });
      }
      await page.getByTestId('provider-next-model').click();
      if (!MOCK_OPENAI_URL) await page.getByPlaceholder('gpt-5.4').fill('l3-mock-model');
      await page.getByTestId('provider-next-bots').click();
      const makeDefaultSwitch = page.getByTestId('custom-endpoint-make-default-switch');
      await expect(makeDefaultSwitch).toHaveAttribute('aria-checked', 'false');
      await expect(page.getByTestId('provider-save-btn')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('provider-save-btn').click();
      await expect(page.getByTestId('provider-add-dialog')).toHaveCount(0, { timeout: 15_000 });

      const mobRow = page.locator(`[data-provider-key="custom:${mobProvSlug}"]`);
      await expect(mobRow).toBeVisible({ timeout: 15_000 });
      await mobRow.click();
      await page.getByTestId(`provider-row-delete-${mobProvSlug}`).click();
      await expect(page.locator('#flux-confirm-modal-overlay')).toBeVisible({ timeout: 10_000 });
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(mobRow).toHaveCount(0, { timeout: 15_000 });

      // Back to chats
      await page.getByTestId('mobile-settings-back').click();
      await page.getByTestId('mobile-settings-back').click();

      // 2. Mobile Automation -> Create -> Detail -> Edit (must close overlay cleanly!) -> Delete
      await page.getByTestId('mobile-hub-menu-trigger').click();
      await page.getByTestId('mobile-hub-menu-automation').click();
      const autoScreen = page.getByTestId('mobile-automation-screen');
      await expect(autoScreen).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);

      await page.getByTestId('mobile-automation-create-trigger').click();
      await expect(page.getByTestId('mobile-automation-overlay')).toBeVisible();
      await page.getByTestId('cron-create-name').fill(mobCronName);
      await page.getByTestId('cron-create-prompt').fill('Mobile real gateway check');
      await page.getByTestId('cron-create-submit-btn').click();
      await expect(page.getByTestId('mobile-automation-overlay').locator('.task-title')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('mobile-automation-overlay').getByRole('button', { name: /^(Back|返回)$/ }).click();
      await expect(page.getByTestId('mobile-automation-overlay')).toHaveCount(0, { timeout: 15_000 });

      const mobCard = autoScreen.locator('[data-testid^="cron-job-card-"]', { hasText: mobCronName }).first();
      await expect(mobCard).toBeVisible({ timeout: 15_000 });
      await mobCard.click();
      await expect(page.getByTestId('mobile-automation-overlay')).toBeVisible();
      await page.getByTestId('cron-detail-edit-btn').click();
      await page.getByTestId('cron-create-prompt').fill('Mobile real gateway updated check');
      await page.getByTestId('cron-create-submit-btn').click();
      await expect(page.getByTestId('mobile-automation-overlay').locator('.task-title')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('mobile-automation-overlay').getByRole('button', { name: /^(Back|返回)$/ }).click();
      await expect(page.getByTestId('mobile-automation-overlay')).toHaveCount(0, { timeout: 15_000 });

      const mobEditedCard = autoScreen.locator('[data-testid^="cron-job-card-"]', { hasText: mobCronName }).first();
      await expect(mobEditedCard).toBeVisible({ timeout: 15_000 });
      await mobEditedCard.click();
      await expect(page.getByTestId('mobile-automation-overlay')).toContainText('Mobile real gateway updated check', {
        timeout: 15_000,
      });

      await page.getByTestId('automation-more').click();
      await page.getByTestId('cron-detail-delete-btn').click();
      await page.getByTestId('cron-confirm-delete-btn').click();
      await expect(page.getByTestId('mobile-automation-overlay')).toHaveCount(0, { timeout: 15_000 });
      await expect(autoScreen.locator('[data-testid^="cron-job-card-"]', { hasText: mobCronName })).toHaveCount(0, {
        timeout: 15_000,
      });

      // 3. Real Docker Gateway Mobile Bot Wizard, Skills Detail/Install & MCP Add/Remove Full-Page Flows
      await page.getByTestId('mobile-automation-back-btn').click();
      await page.getByTestId('mobile-hub-menu-trigger').click();
      await page.getByTestId('mobile-hub-menu-bots').click();
      await expect(page.getByTestId('mobile-bot-hub')).toBeVisible({ timeout: 15_000 });

      // 3a. Bot Wizard Full-Page
      await page.getByTestId('mobile-bot-create-trigger').click();
      const mobWiz = page.getByTestId('mobile-bot-wizard-sheet');
      await expect(mobWiz).toBeVisible({ timeout: 10_000 });
      await expect(mobWiz).toHaveAttribute('data-presentation', 'page');
      await expect(mobWiz).toHaveAttribute('role', 'region');
      await expect(mobWiz.locator('[role="dialog"], .m-bottom-sheet')).toHaveCount(0);
      await expect(page.locator('.m-bottom-sheet, body > [role="dialog"]:not(.m-settings-page):not(.m-bot-subpage)')).toHaveCount(0);
      await assertNoHorizontalOverflow(page);
      await page.getByTestId('mobile-bot-wizard-back').click();
      await expect(mobWiz).toHaveCount(0);

      // 3b. Bot Skills -> Seeded e2e-echo-skill Detail + Install Hub Full-Page
      await page.getByTestId('mobile-bot-row-skills').click();
      const echoRow = page.locator('[data-bot-capability-row="e2e-echo-skill"]');
      await expect(echoRow).toBeVisible({ timeout: 15_000 });
      await echoRow.locator('[data-entry="e2e-echo-skill"]').click();
      const realSkillDetail = page.locator('[data-bot-subpage="skills"]');
      await expect(realSkillDetail).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.m-bot-subpage [role="dialog"]')).toHaveCount(0);
      await expect(realSkillDetail.locator('.surface-raised')).toHaveCount(0);
      const realDetailBox = await realSkillDetail.boundingBox();
      expect(realDetailBox && realDetailBox.x >= 0 && realDetailBox.x + realDetailBox.width <= 390).toBe(true);
      await expect(realSkillDetail).toContainText('SKILL_MARKER_E2E_ECHO_9421', { timeout: 15_000 });
      await expect(realSkillDetail.locator('.surface-raised')).toHaveCount(0);
      expect(await realSkillDetail.locator('[data-atom="surface"]').count()).toBeGreaterThanOrEqual(1);
      await page.getByTestId('mobile-bot-subpage-back').click();
      await expect(realSkillDetail).toHaveCount(0);

      await page.getByTestId('bot-skill-install-btn').click();
      const realSkillInstall = page.locator('[data-skill-install-dialog="true"]');
      await expect(realSkillInstall).toBeVisible({ timeout: 10_000 });
      await expect(realSkillInstall).toHaveAttribute('data-presentation', 'page');
      await expect(page.locator('.m-bot-subpage [role="dialog"]')).toHaveCount(0);
      await expect(realSkillInstall.getByText(/正在加载技能目录|Loading skills/i)).toHaveCount(0, { timeout: 20_000 });
      await expect(realSkillInstall.locator('.surface-raised')).toHaveCount(0);
      await assertLayoutIntegrity(page, '.m-bot-subpage__scroll');
      await page.getByTestId('mobile-bot-subpage-back').click();
      await expect(realSkillInstall).toHaveCount(0);
      await page.getByTestId('mobile-bot-subpage-back').click();

      // 3c. Bot MCP -> Custom stdio add & remove full-page clean teardown
      const realMcpName = `real-mob-mcp-${runTag}`;
      await page.getByTestId('mobile-bot-row-mcp').click();
      await page.getByTestId('bot-mcp-add-btn').click();
      const realMcpAdd = page.locator('[data-mcp-add-dialog="true"]');
      await expect(realMcpAdd).toBeVisible({ timeout: 10_000 });
      await expect(realMcpAdd).toHaveAttribute('data-presentation', 'page');
      await expect(page.locator('.m-bot-subpage [role="dialog"]')).toHaveCount(0);
      await expect(realMcpAdd.getByText(/正在加载预设目录|Loading MCP catalog/i)).toHaveCount(0, { timeout: 20_000 });
      await expect(realMcpAdd.locator('.surface-raised')).toHaveCount(0);

      await realMcpAdd.locator('[data-segmented-value="custom"]').click();
      await expect(realMcpAdd.locator('.surface-raised')).toHaveCount(0);
      await page.locator('#mcp-custom-name').fill(realMcpName);
      await page.locator('#mcp-custom-command').fill('echo');
      await page.locator('#mcp-custom-args').fill('l3-real-mcp');
      await realMcpAdd.getByRole('button', { name: /添加|Add/i }).last().click();
      await expect(realMcpAdd).toHaveCount(0, { timeout: 15_000 });

      const createdRealMcpRow = page.locator(`[data-bot-capability-row="${realMcpName}"]`);
      await expect(createdRealMcpRow).toBeVisible({ timeout: 15_000 });
      await createdRealMcpRow.locator(`[data-entry="${realMcpName}"]`).click();
      await expect(page.locator('[data-bot-subpage="mcp"]')).toBeVisible({ timeout: 10_000 });
      await page.locator(`[data-mcp-remove="${realMcpName}"]`).click();
      const realMcpRemove = page.locator('[data-mcp-remove-dialog="true"]');
      await expect(realMcpRemove).toBeVisible({ timeout: 10_000 });
      await expect(realMcpRemove).toHaveAttribute('data-presentation', 'page');
      await expect(page.locator('.m-bot-subpage [role="dialog"]')).toHaveCount(0);
      await expect(realMcpRemove.locator('.surface-raised')).toHaveCount(0);
      await realMcpRemove.locator('[data-mcp-remove-confirm="true"]').click();
      await expect(realMcpRemove).toHaveCount(0, { timeout: 15_000 });
      await expect(createdRealMcpRow).toHaveCount(0, { timeout: 15_000 });

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
