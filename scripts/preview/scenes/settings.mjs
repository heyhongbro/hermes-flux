import { connectDirectInUi, smoothClick } from '../scene-helpers.mjs';

export default {
  id: 'settings',
  title: 'Settings & Gateway Configuration (Desktop)',
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness);
    }
    await smoothClick(page, page.locator('#rail-open-settings-btn'));
    const dialog = page.getByTestId('settings-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    await smoothClick(page, dialog.locator('[data-settings-section="gateway"]'));
    await page.getByTestId('gateway-settings-panel').waitFor({ state: 'visible', timeout: 10_000 });

    await capture({
      shotId: 'gateway',
      label: 'Gateway Settings Dialog',
      level: 'L1',
      bilingual: true,
      testId: 'gateway-settings-panel',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const settingsText = await p.evaluate(() => document.querySelector('[data-testid="settings-dialog"]')?.textContent || '');
        const expectedManage = isZh ? '管理' : 'Manage';
        const expectedSection = isZh ? '网关' : 'Gateway';
        if (!settingsText.includes(expectedManage) || !settingsText.includes(expectedSection)) {
          throw new Error(`[preview] Settings localization check failed (${loc}).`);
        }
      },
    });
  },
};
