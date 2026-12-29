import {
  connectDirectInUi,
  smoothClick,
  waitForConnPillDetach,
  waitForStableLayout,
} from '../scene-helpers.mjs';

const mobileWorkspaceScene = {
  id: 'mobile',
  title: 'Mobile Workspace & Settings (390x844)',
  viewport: { width: 390, height: 844 },
  isMobile: true,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness, { mobile: true });
    }
    await page.getByTestId('mobile-settings-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await waitForConnPillDetach(page);
    await waitForStableLayout(page, 'mobile-settings-trigger', 36);
    await capture({
      shotId: 'home',
      label: 'Mobile Home',
      level: 'L1',
      bilingual: true,
      testId: 'mobile-settings-trigger',
    });

    const nonGroupEntity = page
      .locator('.m-entity-row[data-kind="session"], .m-entity-row[data-kind="bot"]')
      .first();
    const targetEntity = (await nonGroupEntity.count()) > 0 ? nonGroupEntity : page.locator('.m-entity-row').first();
    await smoothClick(page, targetEntity);
    await smoothClick(page, page.getByTestId('mobile-stage-open-inspector'));
    await page.getByTestId('mobile-inspector-pane').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => {
      const firstTab = document.querySelector('[data-testid="mobile-inspector-pane"] [role="tab"]');
      if (!firstTab) return false;
      const label = (firstTab.textContent || '').trim();
      const isSelected = firstTab.getAttribute('aria-selected') === 'true';
      const pane = document.querySelector('[data-testid="mobile-subagents-pane"]');
      if (!isSelected || !/(?:子代理|Agents)/i.test(label) || !pane) return false;
      const r = pane.getBoundingClientRect();
      return r.width > 100 && r.left >= -1 && r.right <= window.innerWidth + 1;
    }, null, { timeout: 15_000 });
    await waitForStableLayout(page, 'mobile-inspector-pane', 36);
    await capture({
      shotId: 'subagents',
      label: 'Mobile Inspector Subagents',
      level: 'L2',
      bilingual: true,
      testId: 'mobile-inspector-pane',
    });

    await page.goto(`${liveUrl}/?shell=mobile`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('mobile-settings-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-settings-trigger'));
    await smoothClick(page, page.getByTestId('mobile-settings-row-gateway'));
    await page.getByTestId('mobile-settings-gateway').waitFor({ state: 'visible', timeout: 10_000 });
    await capture({
      shotId: 'settings-gateway',
      label: 'Mobile Gateway Settings',
      level: 'L1',
      bilingual: true,
      testId: 'mobile-settings-gateway',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const bodyText = await p.evaluate(() => document.body?.innerText || '');
        const expectedTitle = isZh ? '网关连接' : 'Gateway Connection';
        const expectedCloud = 'Hermes Flux Cloud';
        if (!bodyText.includes(expectedTitle) || !bodyText.includes(expectedCloud)) {
          throw new Error(
            `[preview] Mobile settings localization check failed (${loc}): expected "${expectedTitle}" & "${expectedCloud}".`,
          );
        }
      },
    });
  },
};

const mobileAutomationScene = {
  id: 'mobile-automation',
  title: 'Mobile Automation & Sheets (390x844)',
  viewport: { width: 390, height: 844 },
  isMobile: true,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness, { mobile: true });
    }
    await page.getByTestId('mobile-hub-menu-trigger').waitFor({ state: 'visible', timeout: 15_000 });
    await smoothClick(page, page.getByTestId('mobile-hub-menu-trigger'));
    await smoothClick(page, page.getByTestId('mobile-hub-menu-automation'));
    await page.getByTestId('mobile-automation-screen').waitFor({ state: 'visible', timeout: 15_000 });
    await page.locator('[data-testid^="cron-job-card-"]').first().waitFor({ state: 'visible', timeout: 15_000 });
    await waitForConnPillDetach(page);

    await capture({
      shotId: 'screen',
      label: 'Mobile Automation Screen',
      level: 'L1',
      bilingual: true,
      testId: 'mobile-automation-screen',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const bodyText = await p.evaluate(() => document.body?.innerText || '');
        const expectedTab = isZh ? '定时任务' : 'Schedules';
        const expectedBlueprints = isZh ? '蓝图' : 'Blueprints';
        if (!bodyText.includes(expectedTab) || !bodyText.includes(expectedBlueprints)) {
          throw new Error(`[preview] Mobile automation localization check failed (${loc}).`);
        }
      },
    });
  },
};

export default [mobileWorkspaceScene, mobileAutomationScene];
