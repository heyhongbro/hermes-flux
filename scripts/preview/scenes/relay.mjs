import { smoothClick, smoothFill } from '../scene-helpers.mjs';

export default {
  id: 'relay',
  title: 'Cloud Relay & Multi-Gateway Status (Desktop)',
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, capture } = ctx;
    if (initialConnect) {
      await page.goto(`${liveUrl}/?reset=1`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'visible', timeout: 15_000 });
      await smoothClick(page, page.getByTestId('onboard-cloud-entry-btn'));
      await smoothClick(page, page.getByTestId('onboard-toggle-auth-mode'));
      await smoothFill(page, page.getByTestId('onboard-cloud-email-input'), harness.cloudEmail);
      await smoothFill(page, page.getByTestId('onboard-cloud-password-input'), harness.cloudPassword);
      await smoothClick(page, page.getByTestId('onboard-cloud-login-btn'));
      await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'detached', timeout: 15_000 });
    }
    await smoothClick(page, page.locator('#rail-open-settings-btn'));
    const dialog = page.getByTestId('settings-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothClick(page, dialog.locator('[data-settings-section="gateway"]'));
    await page.getByTestId('gateway-settings-panel').waitFor({ state: 'visible', timeout: 10_000 });

    const relayGwId = `relay_${harness.onlineRelayInstanceId || 'inst_preview_online'}`;
    const activeRouteBadge = page.getByTestId(`gateway-active-route-${relayGwId}`);
    const reauthBtn = page.getByTestId(`gateway-reauth-btn-${relayGwId}`);
    if (initialConnect) {
      await activeRouteBadge.or(reauthBtn).first().waitFor({ state: 'visible', timeout: 15_000 });
      if (await reauthBtn.isVisible()) {
        await smoothClick(page, reauthBtn);
        await smoothFill(page, page.getByTestId(`gateway-reauth-username-${relayGwId}`), harness.username);
        await smoothFill(page, page.getByTestId(`gateway-reauth-password-${relayGwId}`), harness.password);
        await smoothClick(page, page.getByTestId(`gateway-reauth-submit-${relayGwId}`));
        await page.getByTestId('gateway-reauth-dialog').waitFor({ state: 'detached', timeout: 15_000 });
      }
    }
    await page.getByTestId('gateway-cloud-signedin-card').waitFor({ state: 'visible', timeout: 15_000 });
    await activeRouteBadge.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      (id) => {
        const badge = document.querySelector(`[data-testid="gateway-active-route-${id}"]`);
        const row = document.querySelector(`[data-testid="gateway-item-${id}"]`);
        return /(?:中继|Relay)/i.test(badge?.textContent || '') && /(?:已连接|Connected)/i.test(row?.textContent || '');
      },
      relayGwId,
      { timeout: 15_000 },
    );

    await capture({
      shotId: 'status',
      label: 'Cloud Relay & Active Route',
      level: 'L1',
      bilingual: true,
      testId: 'gateway-cloud-signedin-card',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const settingsText = await p.evaluate(() => document.querySelector('[data-testid="settings-dialog"]')?.textContent || '');
        const badgeText = await p.getByTestId(`gateway-active-route-${relayGwId}`).textContent();
        const expectedConn = isZh ? '已连接' : 'Connected';
        const expectedSummary = isZh ? '已同步' : 'synced Gateways';
        const expectedManage = isZh ? '管理' : 'Manage';
        if (
          !settingsText.includes(expectedConn) ||
          !settingsText.includes(expectedSummary) ||
          !settingsText.includes(expectedManage) ||
          !/(?:中继|Relay)/i.test(String(badgeText || ''))
        ) {
          throw new Error(`[preview] Relay localization check failed (${loc}): badge="${badgeText}".`);
        }
      },
    });
  },
};
