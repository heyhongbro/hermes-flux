import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  PNG_BLUE_B64,
  PNG_RED_B64,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  addLocalGatewayInSettings,
  attachPageErrorGuard,
  closeSettingsDialog,
  connectFirstDirectGateway,
  openDesktopGatewaySettings,
} from './harness/ui-helpers.mjs';

test.describe('L3 03 · Multi-Gateway Avatar Isolation & Disabled Entity Hiding', () => {
  let gwA;
  let gwB;
  let live;

  test.beforeAll(async () => {
    gwA = await createEphemeralGateway({
      tag: 'AlphaGW',
      installId: 'install_l3_alpha',
      avatarBase64: PNG_RED_B64,
    });
    gwB = await createEphemeralGateway({
      tag: 'BetaGW',
      installId: 'install_l3_beta',
      avatarBase64: PNG_BLUE_B64,
    });
    live = await startEphemeralBrowserLive();
  });

  test.afterAll(async () => {
    await live?.close();
    await gwA?.close();
    await gwB?.close();
  });

  test('dual gateways isolate avatars and routing, safely degrade when active gateway is disabled, and persist across reload', async ({ page }) => {
    const guard = attachPageErrorGuard(page);
    try {
      await connectFirstDirectGateway(page, live.baseUrl, gwA);
      await openDesktopGatewaySettings(page);
      await addLocalGatewayInSettings(page, gwB, 'Beta Node');
      await closeSettingsDialog(page);

      // Both gateways' active sessions should appear in the left rail
      const leftRail = page.getByTestId('react-left-rail');
      await expect(leftRail).toContainText('AlphaGW Active Session', { timeout: 15_000 });
      await expect(leftRail).toContainText('BetaGW Active Session', { timeout: 15_000 });

      await page.locator('#rail-open-settings-btn').click();
      const botDialog = page.getByTestId('settings-dialog');
      await botDialog.locator('[data-settings-section="agents"]').click();
      await botDialog.getByTestId('bot-switch-trigger').click();
      const picker = botDialog.getByTestId('bot-switcher-popover');
      await expect(picker).toBeVisible({ timeout: 10_000 });
      const cards = picker.locator('[data-bot-card="default"]');
      await expect(cards).toHaveCount(2);
      const beta = cards.filter({ hasText: 'Beta Node' });
      const gid = await beta.getAttribute('data-bot-gateway');
      expect(gid).toBeTruthy();
      await picker.locator(`[data-segmented-value="${gid}"]`).click();
      await expect(cards).toHaveCount(1);
      await beta.click();
      const desktopHeader = botDialog.getByTestId('bot-profile-header');
      await expect(desktopHeader).toContainText(/BetaGW/, { timeout: 10_000 });
      await expect(desktopHeader).toContainText('Beta Node');
      await botDialog.getByTestId('bot-switch-trigger').click();
      await expect(picker).toBeVisible();
      await expect(cards).toHaveCount(2);
      await cards.filter({ hasText: 'AlphaGW' }).click();
      await expect(desktopHeader).toContainText(/AlphaGW/, { timeout: 10_000 });
      await closeSettingsDialog(page);

      const mobile = await page.context().newPage();
      const mobileErrors = attachPageErrorGuard(mobile);
      try {
        await mobile.setViewportSize({ width: 390, height: 844 });
        await mobile.goto(live.baseUrl + '/?shell=mobile');
        await mobile.getByTestId('mobile-hub-menu-trigger').click();
        await mobile.getByTestId('mobile-hub-menu-bots').click();
        await expect(mobile.getByTestId('mobile-bot-hub')).toBeVisible({ timeout: 15_000 });
        await mobile.getByTestId('mobile-bot-list-trigger').click();
        const allScreen = mobile.getByTestId('mobile-bot-all-screen');
        await expect(allScreen).toBeVisible({ timeout: 10_000 });
        const mobileCards = allScreen.locator('[data-bot-card="default"]');
        await expect(mobileCards).toHaveCount(2, { timeout: 15_000 });
        await allScreen.locator(`[data-segmented-value="${gid}"]`).click();
        await expect(mobileCards).toHaveCount(1);
        await mobileCards.click();
        const hub = mobile.getByTestId('mobile-bot-hub');
        await expect(hub).toContainText(/BetaGW/, { timeout: 10_000 });
        await expect(hub).toContainText('Beta Node');
        await mobile.getByTestId('mobile-bot-list-trigger').click();
        await expect(allScreen).toBeVisible();
        await allScreen.locator('[data-segmented-value="all"]').click();
        await expect(mobileCards).toHaveCount(2);
        await mobileCards.filter({ hasText: 'AlphaGW' }).click();
        await expect(hub).toContainText(/AlphaGW/, { timeout: 10_000 });
        mobileErrors.assertClean();
      } finally {
        await mobile.close();
      }

      // Both gateways have a `default` bot row; both avatars must load properly and remain distinct
      const defaultBotImgs = leftRail.locator('[data-profile="default"] img');
      await expect(defaultBotImgs).toHaveCount(2, { timeout: 15_000 });
      const avatarMeta = await defaultBotImgs.evaluateAll((imgs) =>
        imgs.map((el) => ({
          src: el.getAttribute('src') || '',
          complete: el.complete,
          naturalWidth: el.naturalWidth,
        })),
      );
      expect(avatarMeta[0].src).toBeTruthy();
      expect(avatarMeta[1].src).toBeTruthy();
      expect(avatarMeta[0].complete && avatarMeta[0].naturalWidth > 0).toBe(true);
      expect(avatarMeta[1].complete && avatarMeta[1].naturalWidth > 0).toBe(true);
      expect(avatarMeta[0].src).not.toEqual(avatarMeta[1].src);

      // Cross-gateway routing isolation: send a prompt on gwA, then on gwB, verify strict isolation
      gwA.resetRequestCounts();
      gwB.resetRequestCounts();

      const alphaSess = leftRail.locator('.session-item', { hasText: 'AlphaGW Active Session' }).first();
      await alphaSess.click();
      await expect(page.locator('#conversation-stream')).toContainText('Initial reply from AlphaGW', {
        timeout: 15_000,
      });
      await page.locator('#dock-prompt-input').fill('Ping Alpha Only');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [AlphaGW]: Ping Alpha Only', {
        timeout: 15_000,
      });
      expect(gwA.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.submit').length).toBe(1);
      expect(gwB.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.submit').length).toBe(0);

      const betaSess = leftRail.locator('.session-item', { hasText: 'BetaGW Active Session' }).first();
      await betaSess.click();
      await expect(page.locator('#conversation-stream')).toContainText('Initial reply from BetaGW', {
        timeout: 15_000,
      });
      await expect(page.locator('#conversation-stream')).not.toContainText('Ping Alpha Only');
      await page.locator('#dock-prompt-input').fill('Ping Beta Only');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [BetaGW]: Ping Beta Only', {
        timeout: 15_000,
      });
      expect(gwB.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.submit').length).toBe(1);
      expect(gwA.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.submit').length).toBe(1);

      // While actively viewing BetaGW's session, disable Beta Node -> safe degradation without crash/onboarding/disabled pill
      await openDesktopGatewaySettings(page);
      const items = page.locator('[data-testid^="gateway-item-"]');
      await expect(items).toHaveCount(2);
      const betaItem = items.filter({ hasText: 'Beta Node' });
      const betaSwitch = betaItem.locator('[data-testid^="gateway-enable-switch-"]');
      await betaSwitch.click();
      await expect(betaSwitch).toHaveAttribute('aria-checked', 'false');
      await closeSettingsDialog(page);

      await expect(leftRail).not.toContainText('BetaGW Active Session');
      await expect(leftRail).toContainText('AlphaGW Active Session');
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0);
      await expect(page.locator('.conn-pill[data-phase="disabled"]')).toHaveCount(0);
      await expect(page.locator('#dock-prompt-input')).toBeDisabled({ timeout: 10_000 });

      // Clicking AlphaGW session safely recovers interactive composer while Beta Node stays disabled
      await leftRail.locator('.session-item', { hasText: 'AlphaGW Active Session' }).first().click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [AlphaGW]: Ping Alpha Only', {
        timeout: 15_000,
      });
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 15_000 });

      // Reload persists disabled state of Beta Node and active AlphaGW
      await page.reload();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
      await expect(leftRail).toContainText('AlphaGW Active Session', { timeout: 15_000 });
      await expect(leftRail).not.toContainText('BetaGW Active Session');

      // Re-enable Beta Node -> sessions & BOT restore -> reload preserves both gateways and BetaGW chat history
      await openDesktopGatewaySettings(page);
      const betaSwitchAfterReload = page
        .locator('[data-testid^="gateway-item-"]')
        .filter({ hasText: 'Beta Node' })
        .locator('[data-testid^="gateway-enable-switch-"]');
      await expect(betaSwitchAfterReload).toHaveAttribute('aria-checked', 'false');
      await betaSwitchAfterReload.click();
      await expect(betaSwitchAfterReload).toHaveAttribute('aria-checked', 'true');
      await closeSettingsDialog(page);

      await expect(leftRail).toContainText('BetaGW Active Session', { timeout: 15_000 });
      await expect(leftRail).toContainText('AlphaGW Active Session');

      await page.reload();
      await expect(leftRail).toContainText('AlphaGW Active Session', { timeout: 15_000 });
      await expect(leftRail).toContainText('BetaGW Active Session', { timeout: 15_000 });
      await leftRail.locator('.session-item', { hasText: 'BetaGW Active Session' }).first().click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [BetaGW]: Ping Beta Only', {
        timeout: 15_000,
      });

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
