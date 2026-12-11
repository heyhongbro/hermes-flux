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

  test('dual gateways with colliding default profiles isolate avatars and immediately hide/restore sessions on disable/enable', async ({ page }) => {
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

      // Disable Beta Node in Settings -> 网关
      await openDesktopGatewaySettings(page);
      const items = page.locator('[data-testid^="gateway-item-"]');
      await expect(items).toHaveCount(2);
      const betaItem = items.filter({ hasText: 'Beta Node' });
      const betaSwitch = betaItem.locator('[data-testid^="gateway-enable-switch-"]');
      await betaSwitch.click();
      await expect(betaSwitch).toHaveAttribute('aria-checked', 'false');
      await closeSettingsDialog(page);

      // BetaGW sessions must disappear immediately while AlphaGW remains visible
      await expect(leftRail).not.toContainText('BetaGW Active Session');
      await expect(leftRail).toContainText('AlphaGW Active Session');

      // Re-enable Beta Node -> sessions & BOT restore
      await openDesktopGatewaySettings(page);
      await betaSwitch.click();
      await expect(betaSwitch).toHaveAttribute('aria-checked', 'true');
      await closeSettingsDialog(page);

      await expect(leftRail).toContainText('BetaGW Active Session', { timeout: 15_000 });
      await expect(leftRail).toContainText('AlphaGW Active Session');

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
