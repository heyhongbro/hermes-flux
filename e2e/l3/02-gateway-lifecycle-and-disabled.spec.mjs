import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
  closeSettingsDialog,
  connectFirstDirectGateway,
  openDesktopGatewaySettings,
} from './harness/ui-helpers.mjs';

test.describe('L3 02 · Gateway Lifecycle, All-Disabled Guard & Last Gateway Deletion', () => {
  let gw;
  let live;

  test.beforeAll(async () => {
    gw = await createEphemeralGateway({ tag: 'Lifecycle' });
    live = await startEphemeralBrowserLive();
  });

  test.afterAll(async () => {
    await live?.close();
    await gw?.close();
  });

  test('disabling all gateways shows disabled pill (not disconnected/retry), fires zero connect requests, opens settings on CTA, re-enables, and deletes last gateway', async ({ page }) => {
    const guard = attachPageErrorGuard(page);
    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);

      // 1. Open Settings -> 网关 and disable the sole gateway
      await openDesktopGatewaySettings(page);
      const switchBtn = page.locator('[data-testid^="gateway-enable-switch-"]').first();
      await expect(switchBtn).toHaveAttribute('aria-checked', 'true');
      await switchBtn.click();
      await expect(switchBtn).toHaveAttribute('aria-checked', 'false');
      await closeSettingsDialog(page);

      // 2. Stage ConnectionStatusPill must show `所有网关已停用` + `前往开启` and NEVER `连接已断开` or `重试`
      const disabledPill = page.locator('.conn-pill[data-phase="disabled"]');
      await expect(disabledPill).toBeVisible();
      await expect(disabledPill).toContainText(/所有网关已停用|All gateways disabled/i);
      await expect(disabledPill.locator('.conn-pill__action')).toContainText(/前往开启|Enable/i);
      await expect(disabledPill).not.toContainText(/连接已断开|disconnected/i);
      await expect(disabledPill).not.toContainText(/重试|Retry/i);

      // 3. Reset request counters & reload while disabled -> deterministic persistence with zero connection attempts
      gw.resetRequestCounts();
      const persistedDisabled = await page.evaluate(() => {
        const raw = localStorage.getItem('hermes_flux_gateways_v1');
        return raw ? JSON.parse(raw) : [];
      });
      expect(Array.isArray(persistedDisabled) && persistedDisabled[0]?.enabled === false).toBe(true);

      await page.reload();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0);
      await expect(disabledPill).toBeVisible({ timeout: 15_000 });
      await expect(disabledPill).toContainText(/所有网关已停用|All gateways disabled/i);
      await expect(page.locator('#dock-prompt-input')).toHaveCount(0);
      const countsWhileDisabled = gw.getRequestCounts();
      expect(countsWhileDisabled.status).toBe(0);
      expect(countsWhileDisabled.login).toBe(0);
      expect(countsWhileDisabled.wsTicket).toBe(0);
      expect(countsWhileDisabled.wsConnect).toBe(0);

      // 4. Clicking `前往开启` opens Settings -> 网关 cleanly
      await disabledPill.locator('.conn-pill__action').click();
      await expect(page.getByTestId('gateway-settings-panel')).toBeVisible();
      await expect(switchBtn).toHaveAttribute('aria-checked', 'false');

      // 5. Re-enable gateway -> disabled pill disappears and gateway connects
      await switchBtn.click();
      await expect(switchBtn).toHaveAttribute('aria-checked', 'true');
      await expect(page.locator('[data-testid^="gateway-item-"]').first()).toContainText(/已连接|Connected/i, {
        timeout: 15_000,
      });
      await closeSettingsDialog(page);
      await expect(page.locator('.conn-pill[data-phase="disabled"]')).toHaveCount(0);

      // 6. Deleting the last remaining gateway succeeds cleanly and returns to onboarding
      await openDesktopGatewaySettings(page);
      await page.locator('[data-testid^="gateway-manage-btn-"]').first().click();
      await page.getByTestId('gateway-manage-remove-btn').click();
      await expect(page.getByTestId('gateway-remove-dialog')).toBeVisible();
      await page.getByTestId('gateway-remove-confirm-btn').click();
      await expect(page.getByTestId('gateway-empty-list')).toBeVisible({ timeout: 10_000 });
      await closeSettingsDialog(page);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page);

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
