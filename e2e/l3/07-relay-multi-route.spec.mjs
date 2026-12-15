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

  test('Desktop & isolated Mobile render merged gateway active route badge, multi-endpoint failover, and valid geometry', async ({
    page,
    browser,
  }) => {
    const guard = attachPageErrorGuard(page);
    try {
      // 1. Isolated Mobile browserContext (390x844): verify merged multi-route card & geometry independently of Desktop
      const mobileCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
      });
      const mobilePage = await mobileCtx.newPage();
      const mobileGuard = attachPageErrorGuard(mobilePage);
      try {
        await mobilePage.goto(`${live.baseUrl}/?shell=mobile&reset=1`);
        await expect(mobilePage.getByTestId('gateway-onboarding-flow')).toBeVisible();
        await mobilePage.getByTestId('onboard-mobile-tab-direct').click();
        await expect(mobilePage.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
        await mobilePage.getByTestId('onboard-direct-host').fill(gw.baseUrl.replace(/^https?:\/\//, ''));
        await mobilePage.getByTestId('onboard-direct-user').fill(gw.username);
        await mobilePage.getByTestId('onboard-direct-pass').fill(gw.password);
        await mobilePage.getByTestId('onboard-connect-btn').click();
        await expect(mobilePage.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
        await expect(mobilePage.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });

        await mobilePage.getByTestId('mobile-settings-trigger').click();
        await mobilePage.getByTestId('mobile-settings-row-gateway').click();
        await expect(mobilePage.getByTestId('mobile-settings-gateway')).toBeVisible();

        await addLocalGatewayInSettings(mobilePage, gwBackup, 'RouteGW');
        const mobileCards = mobilePage.locator('[data-testid^="gateway-item-"]');
        await expect(mobileCards).toHaveCount(1);
        const mobileActiveBadge = mobilePage.locator('[data-testid^="gateway-active-route-"]').first();
        await expect(mobileActiveBadge).toBeVisible({ timeout: 10_000 });
        await expect(mobileActiveBadge).toContainText(/直连|局域网|Direct|LAN/i);
        await assertNoHorizontalOverflow(mobilePage);
        await assertLayoutIntegrity(mobilePage, '[data-testid="mobile-settings-gateway"]');
        mobileGuard.assertClean();
      } finally {
        mobileGuard.dispose();
        await mobileCtx.close();
      }

      // 2. Desktop (1280x800): connect direct gateway and verify single active-route card in Settings -> Gateway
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

      // 3. Add a second endpoint sharing the same installId -> merges into 1 card, and Manage shows `直连 ×2` / `Direct ×2`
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

      // Reload so GatewayConnectionPool hydrates the persisted 2-endpoint Direct x2 config
      // (Note: onAddGateway currently skips syncConfiguredGateways when merging a 2nd endpoint onto a single gateway)
      await page.reload();
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 15_000 });

      // 4. Send a prompt on the currently elected active endpoint, then shut that active endpoint down
      //    and verify automatic failover to the surviving standby endpoint
      gw.resetRequestCounts();
      gwBackup.resetRequestCounts();
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await input.fill('Before Active Endpoint Shutdown');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [RouteGW]: Before Active Endpoint Shutdown', {
        timeout: 15_000,
      });

      const activeIsPrimary = gw.getRequestCounts().rpcCalls.includes('prompt.submit');
      const activeGw = activeIsPrimary ? gw : gwBackup;
      const standbyGw = activeIsPrimary ? gwBackup : gw;
      expect(activeGw.getRequestCounts().rpcCalls.includes('prompt.submit')).toBe(true);

      standbyGw.resetRequestCounts();
      await activeGw.close();
      if (activeIsPrimary) gw = null;
      else gwBackup = null;

      await expect
        .poll(() => standbyGw.getRequestCounts().wsConnect, { timeout: 25_000 })
        .toBeGreaterThanOrEqual(1);
      await expect(input).toBeEnabled({ timeout: 20_000 });

      await input.fill('After Endpoint Failover');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [RouteGW]: After Endpoint Failover', {
        timeout: 15_000,
      });
      expect(standbyGw.getRequestCounts().rpcCalls.includes('prompt.submit')).toBe(true);

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
