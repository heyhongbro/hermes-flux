import {
  connectDirectInUi,
  openSeededRichSession,
  smoothClick,
  waitForStableLayout,
} from '../scene-helpers.mjs';

export default {
  id: 'inspector',
  title: 'Right Inspector: Automation, Artifacts & Status (Desktop)',
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness);
    }
    if (!initialConnect && (await page.locator('.session-item').count()) > 1) {
      await smoothClick(page, page.locator('.session-item').nth(1));
    }
    await openSeededRichSession(page);
    await page.getByTestId('turn-deliverables').waitFor({ state: 'visible', timeout: 8_000 }).catch((err) => {
      // gate-degrade: 兜底等待交付物渲染，不阻塞后续多态验收
      console.warn('[preview] turn-deliverables wait warning:', err?.message || String(err));
    });
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--rail-w-right', '380px');
    });

    const artifactsTab = page.locator('#flux-inspector-rail button[data-tab="artifacts"]');
    await smoothClick(page, artifactsTab);
    await page.getByTestId('desktop-artifacts-pane').waitFor({ state: 'visible', timeout: 15_000 });
    await waitForStableLayout(page, 'desktop-artifacts-pane', 260);
    await capture({
      shotId: 'artifacts',
      label: 'Artifacts Pane',
      level: 'L2',
      bilingual: true,
      testId: 'desktop-artifacts-pane',
    });

    const statusBtn = page.locator('#toggle-inspector-btn');
    await smoothClick(page, statusBtn);
    await page.getByTestId('session-status-panel').waitFor({ state: 'visible', timeout: 15_000 });
    await waitForStableLayout(page, 'session-status-panel', 240);
    await capture({
      shotId: 'status',
      label: 'Session Status Panel',
      level: 'L2',
      bilingual: true,
      testId: 'session-status-panel',
    });

    await smoothClick(page, page.getByTestId('desktop-automation-rail-btn'));
    await page.getByTestId('automation-dashboard').waitFor({ state: 'visible', timeout: 15_000 });
    await page.locator('[data-testid^="cron-job-card-"]').first().waitFor({ state: 'visible', timeout: 15_000 });
    await waitForStableLayout(page, 'automation-dashboard', 340);
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--rail-w-right', '450px');
    });
    await waitForStableLayout(page, 'automation-dashboard', 420);
    await capture({
      shotId: 'automation',
      label: 'Automation Dashboard',
      level: 'L1',
      bilingual: true,
      testId: 'automation-dashboard',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const bodyText = await p.evaluate(() => document.body?.innerText || '');
        const expectedHeading = isZh ? '定时任务与蓝图' : 'Schedules & Blueprints';
        if (!bodyText.includes(expectedHeading)) {
          throw new Error(`[preview] Inspector localization check failed (${loc}): missing "${expectedHeading}".`);
        }
      },
    });
  },
};
