import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
} from './harness/ui-helpers.mjs';

const PNG_1X1_BUF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const FAKE_MP4_BUF = Buffer.from('00000018667479706d703432', 'hex');
const DEMO_CWD = '/workspace/mob-a2';

async function connectMobileDirect(page, baseUrl, gw) {
  await page.goto(`${baseUrl}/?shell=mobile&reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('onboard-mobile-tab-direct').click();
  await page.getByTestId('onboard-direct-host').fill(gw.baseUrl);
  await page.getByTestId('onboard-direct-user').fill(gw.username);
  await page.getByTestId('onboard-direct-pass').fill(gw.password);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
}

test.describe('L3 19b · Mobile Inspector Option A2, Radix Menu Filter & Reusable BatchActionBar', () => {
  test('19bA · Mobile Inspector Option A2 tabs, label-fitted glider, Radix menu filter, keyboard nav & BatchActionBar', async ({
    page,
  }) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const gw = await createEphemeralGateway({
      tag: 'MOB-A2',
      extraProfiles: [{ name: 'reviewer', display_name: 'Reviewer Bot' }],
      defaultWorkspaceCwd: DEMO_CWD,
      workspaceFiles: {
        [DEMO_CWD]: [
          { name: 'fig1.png', isDirectory: false, binary: PNG_1X1_BUF, size: PNG_1X1_BUF.length },
          { name: 'fig2.png', isDirectory: false, binary: PNG_1X1_BUF, size: PNG_1X1_BUF.length },
          { name: 'spec.md', isDirectory: false, content: '# Mobile Spec\n' },
          { name: 'deck.html', isDirectory: false, content: '<h1>Deck</h1>' },
          { name: 'demo.mp4', isDirectory: false, binary: FAKE_MP4_BUF, size: FAKE_MP4_BUF.length },
        ],
      },
      projects: [{ id: 'proj-mob-a2', name: 'Mob A2', path: DEMO_CWD, primary_path: DEMO_CWD }],
      sessions: [
        {
          id: 'mob-s3-empty',
          title: 'Empty Artifacts Session',
          botName: 'default',
          profile: 'default',
          cwd: DEMO_CWD,
          timestamp: nowSec - 300,
          last_active: new Date((nowSec - 300) * 1000).toISOString(),
          preview: 'No outputs',
          archived: false,
        },
        {
          id: 'mob-s2-novid',
          title: 'No Video Deliverables Session',
          botName: 'default',
          profile: 'default',
          cwd: DEMO_CWD,
          timestamp: nowSec - 150,
          last_active: new Date((nowSec - 150) * 1000).toISOString(),
          preview: 'Images and doc',
          archived: false,
        },
        {
          id: 'mob-s1-rich',
          title: 'Rich Deliverables Session',
          botName: 'default',
          profile: 'default',
          cwd: DEMO_CWD,
          timestamp: nowSec - 30,
          last_active: new Date((nowSec - 30) * 1000).toISOString(),
          preview: 'Rich media outputs',
          archived: false,
        },
      ],
      messagesBySession: {
        'mob-s3-empty': [
          { row_id: 1, role: 'user', content: 'Plain chat', timestamp: nowSec - 295 },
          { row_id: 2, role: 'assistant', content: 'Just text answer.', timestamp: nowSec - 290 },
        ],
        'mob-s2-novid': [
          { row_id: 1, role: 'user', content: 'Images and doc only', timestamp: nowSec - 145 },
          {
            row_id: 2,
            role: 'assistant',
            content: [
              `MEDIA:${DEMO_CWD}/fig1.png`,
              `[spec.md](${DEMO_CWD}/spec.md)`,
            ].join('\n'),
            tool_calls: [
              {
                id: 'tc-novid-md',
                name: 'write_file',
                status: 'done',
                args: JSON.stringify({ path: `${DEMO_CWD}/spec.md` }),
                output: `MEDIA:${DEMO_CWD}/spec.md`,
              },
            ],
            timestamp: nowSec - 140,
          },
        ],
        'mob-s1-rich': [
          { row_id: 1, role: 'user', content: 'Create images, docs, and video', timestamp: nowSec - 25 },
          {
            row_id: 2,
            role: 'assistant',
            content: [
              'All deliverables ready:',
              `MEDIA:${DEMO_CWD}/fig1.png`,
              `MEDIA:${DEMO_CWD}/fig2.png`,
              `MEDIA:${DEMO_CWD}/demo.mp4`,
              `[spec.md](${DEMO_CWD}/spec.md)`,
              `[deck.html](${DEMO_CWD}/deck.html)`,
            ].join('\n'),
            tool_calls: [
              {
                id: 'tc-rich-md',
                name: 'write_file',
                status: 'done',
                args: JSON.stringify({ path: `${DEMO_CWD}/spec.md` }),
                output: `MEDIA:${DEMO_CWD}/spec.md`,
              },
              {
                id: 'tc-rich-html',
                name: 'write_file',
                status: 'done',
                args: JSON.stringify({ path: `${DEMO_CWD}/deck.html` }),
                output: `MEDIA:${DEMO_CWD}/deck.html`,
              },
            ],
            timestamp: nowSec - 20,
          },
        ],
      },
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectMobileDirect(page, live.baseUrl, gw);

      // 1. Rich session: verify TurnDeliverables mobile share + open Mobile Inspector
      await page.locator('[data-kind="session"]', { hasText: 'Rich Deliverables Session' }).first().click();
      await expect(page.getByTestId('turn-deliverables')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('turn-deliverables-select-toggle').click();
      await expect(page.getByTestId('turn-deliverables-batch-bar')).toBeVisible();
      await expect(page.getByTestId('turn-deliverables-batch-download')).toBeDisabled();
      await expect(page.getByTestId('turn-deliverables-batch-share')).toBeDisabled();
      await page.getByTestId('turn-deliverable-image').first().click();
      await expect(page.getByTestId('turn-deliverables-batch-download')).toBeEnabled();
      await expect(page.getByTestId('turn-deliverables-batch-share')).toBeEnabled();
      await page.getByTestId('turn-deliverables-select-toggle').click();

      const shell = page.locator('.m-shell');
      await page.getByTestId('mobile-stage-open-inspector').click();
      await expect(shell).toHaveAttribute('data-active-pane', 'inspector', { timeout: 10_000 });
      const pane = page.getByTestId('mobile-inspector-pane');
      await expect(pane).toBeVisible();

      // Strictly 1 role="tablist" globally inside inspector, 0 in toolbar
      expect(await pane.locator('[role="tablist"]').count()).toBe(1);
      expect(await pane.locator('.m-artifacts-toolbar [role="tablist"]').count()).toBe(0);
      await expect(pane.locator('[role="tab"]').nth(0)).toHaveAttribute('aria-selected', 'true');
      await expect(pane.locator('[role="tab"]').nth(0)).toContainText(/子代理|Agents/);
      await pane.locator('[role="tab"]').nth(1).click();
      await expect(pane.locator('[role="tab"]').nth(1)).toHaveAttribute('aria-selected', 'true');

      // 2. Geometry & label-fitted glider across 390x844, 320x740, 430x932
      for (const vp of [
        { width: 390, height: 844 },
        { width: 320, height: 740 },
        { width: 430, height: 932 },
      ]) {
        await page.setViewportSize(vp);
        await expect(async () => {
          const metrics = await page.evaluate(() => {
            const p = document.querySelector('[data-testid="mobile-inspector-pane"]');
            const wrap = p?.querySelector('.m-inspector__seg-wrap');
            const list = p?.querySelector('[role="tablist"]');
            const tabs = Array.from(list?.querySelectorAll('[role="tab"]') ?? []);
            const activeTab = list?.querySelector('[role="tab"][aria-selected="true"]');
            const activeLabel = activeTab?.querySelector('[data-tab-label="true"]');
            const glider = list?.querySelector('[data-tabs-glider="true"]');
            const contentList = p?.querySelector('[data-testid="mobile-artifacts-list"]');
            const firstItem = contentList?.querySelector('.m-artifacts-toolbar, [data-pattern="collection-filter-bar"], [data-testid="mobile-artifact-card"]');
            if (!wrap || !list || tabs.length !== 4 || !activeTab || !activeLabel || !glider || !firstItem) return null;
            const wrapR = wrap.getBoundingClientRect();
            const listR = list.getBoundingClientRect();
            const widths = tabs.map((t) => t.getBoundingClientRect().width);
            const tabR = activeTab.getBoundingClientRect();
            const labelR = activeLabel.getBoundingClientRect();
            const gliderR = glider.getBoundingClientRect();
            const firstR = firstItem.getBoundingClientRect();
            return {
              leftOffset: listR.left - wrapR.left,
              rightOffset: wrapR.right - listR.right,
              minTabW: Math.min(...widths),
              maxTabW: Math.max(...widths),
              listHeight: listR.height,
              segWrapHeight: wrapR.height,
              segWrapBottom: wrapR.bottom,
              firstTop: firstR.top,
              tabWidth: tabR.width,
              labelWidth: labelR.width,
              labelCenter: labelR.left + labelR.width / 2,
              gliderWidth: gliderR.width,
              gliderHeight: gliderR.height,
              gliderCenter: gliderR.left + gliderR.width / 2,
              overflow: document.documentElement.scrollWidth - window.innerWidth,
            };
          });
          expect(metrics).not.toBeNull();
          expect(metrics.maxTabW - metrics.minTabW).toBeLessThanOrEqual(2);
          expect(metrics.leftOffset).toBeGreaterThanOrEqual(8);
          expect(metrics.rightOffset).toBeGreaterThanOrEqual(8);
          expect(Math.abs(metrics.leftOffset - metrics.rightOffset)).toBeLessThanOrEqual(4);
          expect(metrics.listHeight).toBeLessThanOrEqual(44);
          expect(metrics.segWrapHeight).toBeLessThan(88);
          expect(metrics.firstTop).toBeGreaterThanOrEqual(metrics.segWrapBottom - 1);
          expect(Math.abs(metrics.gliderWidth - metrics.labelWidth)).toBeLessThanOrEqual(4);
          expect(metrics.gliderWidth).toBeLessThan(metrics.tabWidth - 4);
          expect(metrics.gliderHeight).toBeLessThanOrEqual(3);
          expect(Math.abs(metrics.gliderCenter - metrics.labelCenter)).toBeLessThanOrEqual(2);
          expect(metrics.overflow).toBeLessThanOrEqual(1);
        }).toPass({ timeout: 5_000 });
      }
      await page.setViewportSize({ width: 390, height: 844 });

      // 3. Keyboard navigation ArrowRight / End / Home updates active tab, glider & non-overlapping panel body
      const topBottom = await pane.locator('.m-inspector__seg-wrap').evaluate((el) => el.getBoundingClientRect().bottom);
      await pane.locator('[role="tab"]').first().focus();
      await page.keyboard.press('Home');
      await expect(pane.locator('[role="tab"]').nth(0)).toHaveAttribute('aria-selected', 'true');
      await expect(pane.locator('[role="tab"]').nth(0)).toBeFocused();
      await expect(async () => {
        const glider = await pane.locator('[data-tabs-glider="true"]').boundingBox();
        const label = await pane.locator('[role="tab"]').nth(0).locator('[data-tab-label="true"]').boundingBox();
        expect(glider).not.toBeNull();
        expect(label).not.toBeNull();
        expect(Math.abs(glider.x + glider.width / 2 - label.x - label.width / 2)).toBeLessThanOrEqual(2);
      }).toPass({ timeout: 5_000 });
      const beforeGlider = await pane.locator('[data-tabs-glider="true"]').boundingBox();
      await page.keyboard.press('ArrowRight');
      await expect(pane.locator('[role="tab"]').nth(1)).toHaveAttribute('aria-selected', 'true');
      // Selection updates before the underline's CSS transition has finished.
      await expect(async () => {
        const glider = await pane.locator('[data-tabs-glider="true"]').boundingBox();
        const label = await pane.locator('[role="tab"]').nth(1).locator('[data-tab-label="true"]').boundingBox();
        expect(glider.x).toBeGreaterThan(beforeGlider.x + 20);
        expect(Math.abs(glider.x + glider.width / 2 - label.x - label.width / 2)).toBeLessThanOrEqual(2);
      }).toPass({ timeout: 5_000 });
      const artifactsBodyTop = await pane.locator('.m-inspector__list-scroll > *:first-child').evaluate((el) => el.getBoundingClientRect().top);
      expect(artifactsBodyTop).toBeGreaterThanOrEqual(topBottom - 1);

      await page.keyboard.press('ArrowRight');
      await expect(pane.locator('[role="tab"]').nth(2)).toHaveAttribute('aria-selected', 'true');
      const diffsBodyTop = await pane.locator('.m-inspector__list-scroll > *:first-child').evaluate((el) => el.getBoundingClientRect().top);
      expect(diffsBodyTop).toBeGreaterThanOrEqual(topBottom - 1);

      await page.keyboard.press('End');
      await expect(pane.locator('[role="tab"]').nth(3)).toHaveAttribute('aria-selected', 'true');
      const filesBodyTop = await pane.locator('.m-inspector__list-scroll > *:first-child').evaluate((el) => el.getBoundingClientRect().top);
      expect(filesBodyTop).toBeGreaterThanOrEqual(topBottom - 1);

      await page.keyboard.press('Home');
      await expect(pane.locator('[role="tab"]').nth(0)).toHaveAttribute('aria-selected', 'true');
      await expect(pane.locator('[role="tab"]').nth(0)).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(pane.locator('[role="tab"]').nth(1)).toHaveAttribute('aria-selected', 'true');

      // 4. Real Radix DropdownMenu filter (`presentation="menu"`): radio items (>= 44px), counts, tinted trigger & reset
      const trigger = page.getByTestId('mobile-artifacts-filter-trigger');
      await expect(trigger).toHaveAttribute('data-variant', 'ghost');
      await expect(page.getByTestId('mobile-artifacts-filter-reset')).toHaveCount(0);
      await trigger.click();
      const menu = page.locator('[role="menu"]');
      await expect(menu).toBeVisible({ timeout: 5_000 });
      const radioItems = menu.locator('[role="menuitemradio"]');
      expect(await radioItems.count()).toBe(4);
      const menuItemHeights = await radioItems.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      for (const h of menuItemHeights) {
        expect(h).toBeGreaterThanOrEqual(44);
      }
      await expect(radioItems.nth(0)).toHaveAttribute('aria-checked', 'true');

      // Pick "image" category (2nd option) -> filtered count 2, trigger tinted, reopen sees aria-checked="true", reset clears
      await radioItems.nth(1).click();
      await expect(menu).toHaveCount(0);
      await expect(trigger).toHaveAttribute('data-variant', 'tinted');
      expect(await page.getByTestId('mobile-artifact-card').count()).toBe(2);
      await expect(page.getByTestId('mobile-artifacts-filter-reset')).toBeVisible();

      await trigger.click();
      await expect(page.locator('[role="menu"] [role="menuitemradio"]').nth(1)).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Escape');
      await expect(page.locator('[role="menu"]')).toHaveCount(0);

      await page.getByTestId('mobile-artifacts-filter-reset').click();
      await expect(trigger).toHaveAttribute('data-variant', 'ghost');
      expect(await page.getByTestId('mobile-artifact-card').count()).toBe(5);

      // 5. BatchActionBar on mobile artifacts: 0 selected disabled -> select 2 -> share keeps mode -> download exits mode
      await page.getByTestId('mobile-artifacts-select-toggle').click();
      const mobBatchBar = page.getByTestId('mobile-artifacts-batch-bar');
      await expect(mobBatchBar).toBeVisible();
      await expect(mobBatchBar).toHaveAttribute('data-pattern', 'batch-action-bar');
      await expect(page.getByTestId('mobile-artifacts-batch-download')).toBeDisabled();
      await expect(page.getByTestId('mobile-artifacts-batch-share')).toBeDisabled();

      await page.getByTestId('mobile-artifact-card').nth(0).click();
      await page.getByTestId('mobile-artifact-card').nth(1).click();
      await expect(page.getByTestId('mobile-artifacts-batch-download')).toBeEnabled();
      await expect(page.getByTestId('mobile-artifacts-batch-share')).toBeEnabled();
      await page.getByTestId('mobile-artifacts-batch-share').click();
      await expect(page.getByTestId('mobile-artifacts-list')).toHaveAttribute('data-select-mode', 'true');

      await page.getByTestId('mobile-artifacts-select-all').click();
      await page.getByTestId('mobile-artifacts-batch-download').click();
      await expect(page.getByTestId('mobile-artifacts-list')).toHaveAttribute('data-select-mode', 'false');

      // 6. Session S2 (no videos) -> menu hides 0-count video category (3 items: all, image, doc)
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await expect(shell).toHaveAttribute('data-active-pane', 'stage');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await expect(shell).toHaveAttribute('data-active-pane', 'home');

      await page.locator('[data-kind="session"]', { hasText: 'No Video Deliverables Session' }).first().click();
      await expect(shell).toHaveAttribute('data-active-pane', 'stage');
      await page.getByTestId('mobile-stage-open-inspector').click();
      await expect(shell).toHaveAttribute('data-active-pane', 'inspector');
      await pane.locator('[role="tab"]').nth(1).click();
      await page.getByTestId('mobile-artifacts-filter-trigger').click();
      expect(await page.locator('[role="menu"] [role="menuitemradio"]').count()).toBe(3);
      await page.keyboard.press('Escape');

      // 7. Session S3 (empty artifacts) -> EmptyState without filter bar
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await expect(shell).toHaveAttribute('data-active-pane', 'stage');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await expect(shell).toHaveAttribute('data-active-pane', 'home');
      await page.locator('[data-kind="session"]', { hasText: 'Empty Artifacts Session' }).first().click();
      await expect(shell).toHaveAttribute('data-active-pane', 'stage');
      await page.getByTestId('mobile-stage-open-inspector').click();
      await expect(shell).toHaveAttribute('data-active-pane', 'inspector');
      await pane.locator('[role="tab"]').nth(1).click();
      await expect(page.getByTestId('mobile-artifacts-filter-trigger')).toHaveCount(0);
      await expect(page.getByTestId('mobile-artifacts-select-toggle')).toHaveCount(0);

      // 8. Group chat check: 1st top tab becomes 成员 / Members
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await expect(shell).toHaveAttribute('data-active-pane', 'home');
      await page.getByTestId('mobile-new-chat-trigger').click();
      const newChatSheet = page.getByTestId('mobile-new-chat-sheet');
      await expect(newChatSheet).toBeVisible({ timeout: 10_000 });
      await newChatSheet.locator('.m-target-pill').click();
      await page.getByTestId('mobile-newchat-start-group').click();
      await page.getByTestId('mobile-confirm-group-members').click();
      const newChatTextarea = newChatSheet.locator('.m-newchat__composer-wrap textarea').first();
      await newChatTextarea.click();
      await newChatTextarea.fill('Mobile group check');
      await newChatSheet.locator('.m-newchat__composer-wrap .m-composer__toolbar .m-composer__send-btn').first().click();
      await expect(newChatSheet).toHaveCount(0, { timeout: 15_000 });
      await expect(shell).toHaveAttribute('data-active-pane', 'stage', { timeout: 10_000 });
      await page.getByTestId('mobile-stage-open-inspector').click();
      await expect(shell).toHaveAttribute('data-active-pane', 'inspector');
      const membersTab = pane.locator('[role="tab"]').nth(0);
      await expect(membersTab).toContainText(/成员|Members/);
      await expect(membersTab).toHaveAttribute('aria-selected', 'true');
      await expect(async () => {
        const groupMetrics = await pane.evaluate(() => {
          const tabs = Array.from(document.querySelectorAll('[data-testid="mobile-inspector-pane"] [role="tab"]'));
          const widths = tabs.map((t) => t.getBoundingClientRect().width);
          const glider = document.querySelector('[data-testid="mobile-inspector-pane"] [data-tabs-glider="true"]');
          const label = document.querySelector('[data-testid="mobile-inspector-pane"] [role="tab"][aria-selected="true"] [data-tab-label="true"]');
          if (!glider || !label) return null;
          return {
            maxTabW: Math.max(...widths),
            minTabW: Math.min(...widths),
            gliderWidth: glider.getBoundingClientRect().width,
            labelWidth: label.getBoundingClientRect().width,
          };
        });
        expect(groupMetrics).not.toBeNull();
        expect(groupMetrics.maxTabW - groupMetrics.minTabW).toBeLessThanOrEqual(2);
        expect(Math.abs(groupMetrics.gliderWidth - groupMetrics.labelWidth)).toBeLessThanOrEqual(4);
      }).toPass({ timeout: 5_000 });

      // 9. Switch between obsidian-gold (Dark) & jade-white (Light) -> verify Mobile Inspector A2 renders cleanly with zero overflow
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await expect(shell).toHaveAttribute('data-active-pane', 'home');
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-appearance').click();
      await page.getByRole('radio', { name: /^(深色|Dark)$/i }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'obsidian-gold');
      await page.getByRole('radio', { name: /^(浅色|Light)$/i }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'jade-white');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await expect(shell).toHaveAttribute('data-active-pane', 'home');
      await page.locator('[data-kind="session"]', { hasText: 'Rich Deliverables Session' }).first().click();
      await page.getByTestId('mobile-stage-open-inspector').click();
      await expect(shell).toHaveAttribute('data-active-pane', 'inspector');
      await assertNoHorizontalOverflow(page);

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
