import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralCloudPlane,
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  addLocalGatewayInSettings,
  assertLayoutIntegrity,
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
  closeSettingsDialog,
  connectFirstDirectGateway,
  openDesktopGatewaySettings,
} from './harness/ui-helpers.mjs';

test.describe('L3 07 · Multi-Route Gateway Card, Active Route Badge & Mobile Parity', () => {
  let gw;
  let gwBackup;
  let cloud;
  let live;

  test.beforeAll(async () => {
    gw = await createEphemeralGateway({
      tag: 'RouteGW',
      installId: 'install_l3_route',
      password: 'route-l3-pass',
    });
    gwBackup = await createEphemeralGateway({
      tag: 'RouteGW',
      installId: 'install_l3_route',
      password: 'route-l3-pass',
    });
    cloud = await createEphemeralCloudPlane();
    live = await startEphemeralBrowserLive({ controlPlaneUrl: cloud.baseUrl });
  });

  test.afterAll(async () => {
    await live?.close();
    await gw?.close();
    await gwBackup?.close();
    await cloud?.close();
  });

  test('Desktop & Mobile render merged gateway active route badge, multi-endpoint manage flow, and valid geometry', async ({ page }) => {
    const guard = attachPageErrorGuard(page);
    try {
      // 1. Desktop (1280x800): connect direct gateway and verify single active-route card in Settings -> Gateway
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await openDesktopGatewaySettings(page);

      const gwPanel = page.getByTestId('gateway-settings-panel');
      await expect(gwPanel).toBeVisible();
      const cards = page.locator('[data-testid^="gateway-item-"]');
      await expect(cards).toHaveCount(1);

      const activeBadge = page.locator('[data-testid^="gateway-active-route-"]').first();
      await expect(activeBadge).toBeVisible({ timeout: 10_000 });
      await expect(activeBadge).toContainText(/直连|局域网|Direct|LAN/i);
      // Direct active route must not leak cloud region text onto the active badge
      await expect(activeBadge).not.toContainText(/us-west|cn-east/);

      // 2. Add a second endpoint sharing the same installId -> merges into 1 card, and Manage shows `直连 ×2` / `Direct ×2`
      await addLocalGatewayInSettings(page, gwBackup, 'RouteGW');
      await expect(cards).toHaveCount(1);
      await expect(activeBadge).toBeVisible();
      await expect(activeBadge).toContainText(/直连|局域网|Direct|LAN/i);
      await cards.first().locator('[data-testid^="gateway-manage-btn-"]').click();
      await expect(page.locator('[data-testid^="gateway-manage-subpage-"]')).toContainText(/(?:直连|Direct)\s*×2/i);
      await page.getByTestId('gateway-subpage-back-btn').click();
      await expect(page.getByTestId('gateway-subpage-back-btn')).toHaveCount(0);
      await page.evaluate(async () => {
        await Promise.allSettled(document.getAnimations().map((anim) => anim.finished));
      });

      await assertNoHorizontalOverflow(page);
      await assertLayoutIntegrity(page, '[data-testid="gateway-settings-panel"]');
      await closeSettingsDialog(page);

      // 3. Mobile (390x844): preserve connected gateway, inspect Mobile Settings -> Gateway geometry
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${live.baseUrl}/?shell=mobile`);
      await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-gateway').click();
      await expect(page.getByTestId('mobile-settings-gateway')).toBeVisible();

      const mobileActiveBadge = page.locator('[data-testid^="gateway-active-route-"]').first();
      await expect(mobileActiveBadge).toBeVisible({ timeout: 10_000 });
      await expect(mobileActiveBadge).toContainText(/直连|局域网|Direct|LAN/i);

      await assertNoHorizontalOverflow(page);
      await assertLayoutIntegrity(page, '[data-testid="mobile-settings-gateway"]');
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
