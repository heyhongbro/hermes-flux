import { smoothClick } from '../scene-helpers.mjs';

export default {
  id: 'onboarding',
  title: 'Onboarding Flow (Desktop)',
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, initialConnect, locale, capture } = ctx;
    if (initialConnect) {
      await page.goto(`${liveUrl}/?reset=1`, { waitUntil: 'domcontentloaded' });
    }
    await page.getByTestId('gateway-onboarding-flow').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('onboard-cloud-entry-btn'));
    await page.getByTestId('onboard-cloud-auth').waitFor({ state: 'visible', timeout: 10_000 });

    await capture({
      shotId: 'cloud-auth',
      label: 'Cloud Onboarding Auth',
      level: 'L1',
      bilingual: true,
      testId: 'onboard-cloud-auth',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const bodyText = await p.evaluate(() => document.body?.innerText || '');
        const expectedHeading = isZh ? '登录或注册 Hermes Flux Cloud' : 'Sign in or Register for Hermes Flux Cloud';
        const expectedBadge = isZh ? '端到端加密' : 'End-to-End Encrypted';
        if (!bodyText.includes(expectedHeading) || !bodyText.includes(expectedBadge)) {
          throw new Error(`[preview] Onboarding localization check failed (${loc}).`);
        }
      },
    });
  },
};
