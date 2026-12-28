import { connectDirectInUi, openSeededRichSession } from '../scene-helpers.mjs';

export default {
  id: 'chat',
  title: 'Chat Workspace, Markdown & Deliverables (Desktop)',
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  locales: ['zh-CN', 'en-US'],
  async run(ctx) {
    const { page, liveUrl, harness, initialConnect, capture } = ctx;
    if (initialConnect) {
      await connectDirectInUi(page, liveUrl, harness);
    }
    await openSeededRichSession(page);

    await capture({
      shotId: 'workspace',
      label: 'Chat Workspace',
      level: 'L1',
      bilingual: true,
      testId: 'react-left-rail',
      verify: async (p, loc) => {
        const isZh = loc.startsWith('zh');
        const snap = await p.evaluate(() => ({
          dockPlaceholder: document.querySelector('#dock-prompt-input')?.getAttribute('placeholder') || '',
          leftRailText: document.querySelector('[data-testid="react-left-rail"]')?.textContent || '',
        }));
        const expectedPlaceholder = isZh ? '规划、构建或提问' : 'Plan, build, or ask';
        const expectedRail = isZh ? '普通会话' : 'Sessions';
        if (!snap.dockPlaceholder.includes(expectedPlaceholder) || !snap.leftRailText.includes(expectedRail)) {
          throw new Error(
            `[preview] Chat localization check failed (${loc}): placeholder="${snap.dockPlaceholder}", rail="${snap.leftRailText.slice(0, 120)}".`,
          );
        }
      },
    });
  },
};
