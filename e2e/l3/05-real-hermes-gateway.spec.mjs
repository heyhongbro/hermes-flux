import { test, expect } from './harness/pw.mjs';
import { startEphemeralBrowserLive } from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
  closeSettingsDialog,
  openDesktopGatewaySettings,
} from './harness/ui-helpers.mjs';

const REAL_GW_URL = (process.env.E2E_REAL_GATEWAY_URL || '').trim().replace(/\/+$/, '');
const REAL_GW_USER = process.env.E2E_REAL_GATEWAY_USER || 'admin';
const REAL_GW_PASSWORD = process.env.E2E_REAL_GATEWAY_PASSWORD || 'l3-real-pass';
const MOCK_OPENAI_URL = (process.env.E2E_MOCK_OPENAI_URL || '').trim().replace(/\/+$/, '');

test.describe('L3 05 · Real Upstream Hermes Gateway End-to-End', () => {
  let live;

  test.beforeAll(async () => {
    if (!REAL_GW_URL) {
      throw new Error(
        'E2E_REAL_GATEWAY_URL must be set to run 05-real-hermes-gateway.spec.mjs (never silently skip CI real-gateway verification).',
      );
    }
    if (!MOCK_OPENAI_URL) {
      throw new Error(
        'E2E_MOCK_OPENAI_URL must be set to run 05-real-hermes-gateway.spec.mjs (never silently skip Mock OpenAI verification).',
      );
    }
    live = await startEphemeralBrowserLive();
  });

  test.afterAll(async () => {
    await live?.close();
  });

  test('authenticates, hydrates models/profiles, streams real agent turn via Mock OpenAI, persists across reload, and guards disable/re-enable', async ({ page }) => {
    const guard = attachPageErrorGuard(page);
    try {
      // 1. Probe real upstream gateway HTTP /api/status directly
      const statusResp = await fetch(`${REAL_GW_URL}/api/status`);
      expect(statusResp.status).toBe(200);
      const statusJson = await statusResp.json();
      expect(statusJson).toBeTruthy();
      expect(statusJson.auth_required).toBe(true);

      // 2. Reject wrong password on Onboarding UI, then authenticate with real credentials
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      const gwHost = REAL_GW_URL.replace(/^https?:\/\//, '');
      await page.getByTestId('onboard-direct-host').fill(gwHost);
      await page.getByTestId('onboard-direct-user').fill(REAL_GW_USER);
      await page.getByTestId('onboard-direct-pass').fill('wrong-password-l3');
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|auth\/password-login)/, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-connect-btn').click();
          await expect(page.getByTestId('onboard-direct-feedback')).toBeVisible({ timeout: 15_000 });
        },
      );
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();

      await page.getByTestId('onboard-direct-pass').fill(REAL_GW_PASSWORD);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 25_000 });
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
      await assertNoHorizontalOverflow(page);

      // 3. Wait for real profiles + composer readiness + model selector hydration
      const leftRail = page.getByTestId('react-left-rail');
      await expect(leftRail).toBeVisible({ timeout: 20_000 });
      await expect(leftRail.locator('[data-profile="default"]').first()).toBeVisible({ timeout: 20_000 });

      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeVisible({ timeout: 20_000 });
      await expect(input).toBeEnabled({ timeout: 20_000 });
      const modelBtn = page.locator('#dock-model-selector-btn');
      await expect(modelBtn).toBeVisible({ timeout: 15_000 });
      await expect(modelBtn).toContainText(/l3[- ]mock[- ]model/i, { timeout: 15_000 });
      await modelBtn.click();
      await expect(page.locator('#btn-refresh-models')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('#dock-model-dropdown')).toContainText(/l3[- ]mock[- ]model/i);
      await page.keyboard.press('Escape');

      // 4. Send a real prompt -> real Hermes Gateway -> Mock OpenAI -> real WS stream back into #conversation-stream
      const promptText = 'Ping Real Hermes Gateway L3';
      await input.fill(promptText);
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('REAL_GW_E2E_OK', {
        timeout: 45_000,
      });

      // Wait for real streaming turn to settle before reloading so Gateway SQLite persistence completes
      await expect(page.locator('#dock-send-btn')).toBeVisible({ timeout: 25_000 });

      const statsResp = await fetch(`${MOCK_OPENAI_URL}/stats`);
      expect(statsResp.status).toBe(200);
      const statsJson = await statsResp.json();
      expect(statsJson.chatCompletionsCount).toBeGreaterThanOrEqual(1);
      expect(String(statsJson.lastPrompt || '')).toContain('Ping Real Hermes Gateway L3');

      // 5. Page reload preserves saved gateway connection and real Gateway conversation focus & history
      await page.reload();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
      await expect(leftRail.locator('[data-profile="default"]').first()).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 20_000 });
      await expect(page.locator('#conversation-stream')).toContainText('REAL_GW_E2E_OK', {
        timeout: 25_000,
      });

      // 6. Disable single real gateway -> disabled pill (`所有网关已停用`) without reconnect loop -> re-enable -> recovers & streams 2nd prompt
      await openDesktopGatewaySettings(page);
      const switchBtn = page.locator('[data-testid^="gateway-enable-switch-"]').first();
      await expect(switchBtn).toHaveAttribute('aria-checked', 'true');
      await switchBtn.click();
      await expect(switchBtn).toHaveAttribute('aria-checked', 'false');
      await closeSettingsDialog(page);

      const disabledPill = page.locator('.conn-pill[data-phase="disabled"]');
      await expect(disabledPill).toBeVisible({ timeout: 10_000 });
      await expect(disabledPill).toContainText(/所有网关已停用|All gateways disabled/i);
      await expect(disabledPill).not.toContainText(/连接已断开|disconnected/i);

      await openDesktopGatewaySettings(page);
      await switchBtn.click();
      await expect(switchBtn).toHaveAttribute('aria-checked', 'true');
      await expect(page.locator('[data-testid^="gateway-item-"]').first()).toContainText(/已连接|Connected/i, {
        timeout: 25_000,
      });
      await closeSettingsDialog(page);
      await expect(page.locator('.conn-pill[data-phase="disabled"]')).toHaveCount(0, { timeout: 10_000 });
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 20_000 });

      const secondPrompt = 'Second Real Prompt After Reenable';
      await input.fill(secondPrompt);
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_E2E_OK: ${secondPrompt}`, {
        timeout: 45_000,
      });
      await expect(page.locator('#dock-send-btn')).toBeVisible({ timeout: 25_000 });

      const statsAfterSecondResp = await fetch(`${MOCK_OPENAI_URL}/stats`);
      expect(statsAfterSecondResp.status).toBe(200);
      const statsAfterSecond = await statsAfterSecondResp.json();
      expect(statsAfterSecond.chatCompletionsCount).toBeGreaterThanOrEqual(2);
      expect(String(statsAfterSecond.lastPrompt || '')).toContain(secondPrompt);

      // 7. Stream interruption against real gateway + slow Mock OpenAI stream
      await input.fill('[SLOW] Interrupt Real Gateway Turn');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#dock-stop-btn')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('#conversation-stream')).toContainText('REAL_GW_SLOW_CHUNK_1', {
        timeout: 15_000,
      });
      await page.locator('#dock-stop-btn').click();
      await expect(page.locator('#dock-send-btn')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('#dock-notice')).toContainText(/(?:本轮生成已中断|Turn generation interrupted|已中断|Interrupted)/i, {
        timeout: 10_000,
      });
      await expect(page.locator('#conversation-stream')).not.toContainText('REAL_GW_SLOW_CHUNK_15');

      await assertNoHorizontalOverflow(page);

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
