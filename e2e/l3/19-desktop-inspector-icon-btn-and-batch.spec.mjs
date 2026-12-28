import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
  connectFirstDirectGateway,
} from './harness/ui-helpers.mjs';

const PNG_1X1_BUF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const DEMO_CWD = '/workspace/demo';

function createDesktopFiles() {
  return {
    [DEMO_CWD]: [
      { name: 'notes.md', isDirectory: false, content: '# Demo Notes\n\nRendered markdown check.\n' },
      { name: 'pic1.png', isDirectory: false, binary: PNG_1X1_BUF, size: PNG_1X1_BUF.length },
      { name: 'pic2.png', isDirectory: false, binary: PNG_1X1_BUF, size: PNG_1X1_BUF.length },
      {
        name: 'blob.bin',
        isDirectory: false,
        binary: Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff]),
        size: 5,
      },
      {
        name: 'src',
        isDirectory: true,
        children: [{ name: 'index.ts', isDirectory: false, content: 'export const ready = true;\n' }],
      },
    ],
  };
}

async function resolveCssVarColor(page, varName) {
  return page.evaluate((vn) => {
    const probe = document.createElement('div');
    probe.style.backgroundColor = `var(${vn})`;
    probe.style.display = 'none';
    document.body.appendChild(probe);
    const val = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return val;
  }, varName);
}

async function inspectIconBtnStyle(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      exists: true,
      disabled: el.hasAttribute('disabled'),
      activeTool: el.classList.contains('active-tool-btn'),
      backgroundColor: cs.backgroundColor,
      borderTopWidth: cs.borderTopWidth,
      borderTopColor: cs.borderTopColor,
      color: cs.color,
      opacity: cs.opacity,
      outlineColor: cs.outlineColor,
      outlineStyle: cs.outlineStyle,
      width: r.width,
      height: r.height,
    };
  }, selector);
}

test.describe('L3 19 · Desktop Inspector .icon-btn Fix, TurnDeliverables & ArtifactsPane BatchActionBar', () => {
  test('19A · Desktop Inspector .icon-btn computed styles (dark & light), file toolbar & ArtifactsPane BatchActionBar', async ({
    page,
  }) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const gw = await createEphemeralGateway({
      tag: 'DSK-ICO',
      defaultWorkspaceCwd: DEMO_CWD,
      workspaceFiles: createDesktopFiles(),
      projects: [{ id: 'proj-demo', name: 'Demo', path: DEMO_CWD, primary_path: DEMO_CWD }],
      sessions: [
        {
          id: 'dsk-s1-single',
          title: 'Single Deliverable Session',
          botName: 'default',
          profile: 'default',
          cwd: DEMO_CWD,
          timestamp: nowSec - 120,
          last_active: new Date((nowSec - 120) * 1000).toISOString(),
          preview: 'One file',
          archived: false,
        },
        {
          id: 'dsk-s2-multi',
          title: 'Multi Deliverables Session',
          botName: 'default',
          profile: 'default',
          cwd: DEMO_CWD,
          timestamp: nowSec - 30,
          last_active: new Date((nowSec - 30) * 1000).toISOString(),
          preview: 'Three deliverables',
          archived: false,
        },
      ],
      messagesBySession: {
        'dsk-s1-single': [
          { row_id: 1, role: 'user', content: 'Generate one image', timestamp: nowSec - 115 },
          {
            row_id: 2,
            role: 'assistant',
            content: `Here is one image:\nMEDIA:${DEMO_CWD}/pic1.png`,
            timestamp: nowSec - 110,
          },
        ],
        'dsk-s2-multi': [
          { row_id: 1, role: 'user', content: 'Generate three outputs', timestamp: nowSec - 25 },
          {
            row_id: 2,
            role: 'assistant',
            content: [
              'Done generating outputs:',
              `MEDIA:${DEMO_CWD}/pic1.png`,
              `MEDIA:${DEMO_CWD}/pic2.png`,
              `[notes.md](${DEMO_CWD}/notes.md)`,
            ].join('\n'),
            tool_calls: [
              {
                id: 'tc-md-1',
                name: 'write_file',
                status: 'done',
                args: JSON.stringify({ path: `${DEMO_CWD}/notes.md` }),
                output: `MEDIA:${DEMO_CWD}/notes.md`,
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
      await connectFirstDirectGateway(page, live.baseUrl, gw);

      // 1. Session S1 (1 deliverable): TurnDeliverables hides multi-select toggle
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Single Deliverable Session' }).first().click();
      await expect(page.getByTestId('turn-deliverables')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('turn-deliverables-select-toggle')).toHaveCount(0);

      // 2. Session S2 (3 deliverables): TurnDeliverables shows select toggle -> batch bar without share button
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Multi Deliverables Session' }).first().click();
      const tdToggle = page.getByTestId('turn-deliverables-select-toggle');
      await expect(tdToggle).toBeVisible({ timeout: 10_000 });
      await tdToggle.click();

      const tdBatchBar = page.getByTestId('turn-deliverables-batch-bar');
      await expect(tdBatchBar).toBeVisible();
      await expect(tdBatchBar).toHaveAttribute('data-pattern', 'batch-action-bar');
      await expect(page.getByTestId('turn-deliverables-batch-share')).toHaveCount(0);
      await expect(page.getByTestId('turn-deliverables-batch-download')).toBeDisabled();

      await page.getByTestId('turn-deliverable-image').first().click();
      await page.getByTestId('turn-deliverable-file').first().click();
      await expect(page.getByTestId('turn-deliverables-batch-download')).toBeEnabled();
      await tdToggle.click();

      // 3. Open Desktop Inspector Workspace File Tree (dark obsidian-gold)
      await page.locator('#flux-inspector-rail .vertical-tab-item[data-tab="preview"]').click();
      const treePane = page.locator('.inspector-file-tree-pane');
      await expect(treePane).toBeVisible({ timeout: 10_000 });

      const treeControls = [
        '#btn-file-tree-refresh',
        '#btn-file-tree-toggle',
        '#toggle-inspector-fullscreen-btn',
        '#toggle-inspector-close-btn',
      ];
      for (const sel of treeControls) {
        const s = await inspectIconBtnStyle(page, sel);
        expect(s, `${sel} must render`).not.toBeNull();
        expect(s.backgroundColor, `${sel} must be transparent`).toBe('rgba(0, 0, 0, 0)');
        expect(s.borderTopWidth).toBe('1px');
        expect(s.borderTopColor).toBe('rgba(0, 0, 0, 0)');
        expect(s.color).not.toBe('rgb(0, 0, 0)');
        expect(s.width).toBeGreaterThanOrEqual(27);
        expect(s.width).toBeLessThanOrEqual(29);
        expect(s.height).toBeGreaterThanOrEqual(27);
        expect(s.height).toBeLessThanOrEqual(29);
      }

      // Hover state triggers --card-hover (poll past 150ms CSS transition)
      const expectedHoverBg = await resolveCssVarColor(page, '--card-hover');
      await page.locator('#btn-file-tree-refresh').hover();
      await expect(async () => {
        const hoveredRefresh = await inspectIconBtnStyle(page, '#btn-file-tree-refresh');
        expect(hoveredRefresh?.backgroundColor).toBe(expectedHoverBg);
      }).toPass({ timeout: 2_000 });

      // Collapse file tree -> check #btn-file-tree-expand -> expand back
      await page.locator('#btn-file-tree-toggle').click();
      await expect(page.locator('#btn-file-tree-expand')).toBeVisible({ timeout: 5_000 });
      const expandStyle = await inspectIconBtnStyle(page, '#btn-file-tree-expand');
      expect(expandStyle.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      expect(expandStyle.width).toBeGreaterThanOrEqual(27);
      expect(expandStyle.width).toBeLessThanOrEqual(29);
      await page.locator('#btn-file-tree-expand').click();
      await expect(treePane).toBeVisible();

      // Open notes.md -> rendered mode makes #btn-file-toggle-mode active-tool-btn; toggling raw makes it transparent
      await treePane.getByText('notes.md').first().click();
      await expect(page.locator('#btn-file-toggle-mode')).toBeVisible({ timeout: 10_000 });
      const expectedActiveBg = await resolveCssVarColor(page, '--card-active');
      await expect(async () => {
        const mdRenderedStyle = await inspectIconBtnStyle(page, '#btn-file-toggle-mode');
        expect(mdRenderedStyle?.activeTool).toBe(true);
        expect(mdRenderedStyle?.backgroundColor).toBe(expectedActiveBg);
      }).toPass({ timeout: 2_000 });

      // Toggle to raw source -> clear hover pointer and wait for 150ms transition back to transparent
      await page.locator('#btn-file-toggle-mode').click();
      await page.mouse.move(0, 0);
      await expect(async () => {
        const mdRawStyle = await inspectIconBtnStyle(page, '#btn-file-toggle-mode');
        expect(mdRawStyle?.activeTool).toBe(false);
        expect(mdRawStyle?.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      }).toPass({ timeout: 2_000 });

      // #btn-file-toggle-lineno defaults active (showLineNumbers=true) -> toggling off makes it transparent
      const linenoActiveStyle = await inspectIconBtnStyle(page, '#btn-file-toggle-lineno');
      expect(linenoActiveStyle?.activeTool).toBe(true);
      expect(linenoActiveStyle?.backgroundColor).toBe(expectedActiveBg);
      await page.locator('#btn-file-toggle-lineno').click();
      await page.mouse.move(0, 0);
      await expect(async () => {
        const linenoOffStyle = await inspectIconBtnStyle(page, '#btn-file-toggle-lineno');
        expect(linenoOffStyle?.activeTool).toBe(false);
        expect(linenoOffStyle?.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      }).toPass({ timeout: 2_000 });

      for (const sel of [
        '#btn-file-search',
        '#btn-file-open-external',
        '#btn-file-copy-content',
        '#btn-file-copy-path',
        '#btn-file-download',
      ]) {
        const s = await inspectIconBtnStyle(page, sel);
        expect(s, `${sel} must render`).not.toBeNull();
        expect(s.backgroundColor, `${sel} must stay transparent`).toBe('rgba(0, 0, 0, 0)');
        expect(s.width).toBeGreaterThanOrEqual(27);
        expect(s.width).toBeLessThanOrEqual(29);
      }

      // Open search -> verify #btn-close-search, auto-focus on search input, and focus-visible rings via Tab
      await page.locator('#btn-file-search').click();
      await expect(page.locator('#btn-close-search')).toBeVisible({ timeout: 5_000 });
      await expect(page.locator('#inspector-search-input')).toBeFocused({ timeout: 5_000 });
      const closeSearchStyle = await inspectIconBtnStyle(page, '#btn-close-search');
      expect(closeSearchStyle.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      await page.keyboard.press('Tab');
      const closeSearchFocusRing = await page.evaluate(() => {
        const ae = document.activeElement;
        if (!ae || ae.id !== 'btn-close-search') return false;
        const cs = getComputedStyle(ae);
        return ae.matches(':focus-visible') && (cs.outlineStyle !== 'none' || cs.boxShadow !== 'none');
      });
      expect(closeSearchFocusRing).toBe(true);
      await page.locator('#btn-file-refresh-focus-target, #btn-file-tree-refresh').first().focus();
      await page.keyboard.press('Tab');
      const hasFocusRing = await page.evaluate(() => {
        const ae = document.activeElement;
        if (!ae || ae.id !== 'btn-file-tree-toggle' || !ae.classList.contains('icon-btn')) return false;
        return ae.matches(':focus-visible') && getComputedStyle(ae).outlineStyle !== 'none';
      });
      // Tab from #btn-file-tree-refresh lands on #btn-file-tree-toggle with :focus-visible outline
      expect(hasFocusRing).toBe(true);

      // Binary file check: open blob.bin -> await disabled state and assert opacity === 0.35 unconditionally
      await treePane.getByText('blob.bin').first().click();
      const copyContentBtn = page.locator('#btn-file-copy-content');
      await expect(copyContentBtn).toBeDisabled({ timeout: 5_000 });
      const disabledBtnOpacity = await copyContentBtn.evaluate((el) => getComputedStyle(el).opacity);
      expect(disabledBtnOpacity).toBe('0.35');

      // Switch to light skin (jade-white) -> re-verify non-active .icon-btn stays transparent (not white square)
      await page.locator('#rail-open-settings-btn').click();
      const dlg = page.getByTestId('settings-dialog');
      await expect(dlg).toBeVisible();
      await dlg.locator('[data-settings-section="appearance"]').click();
      await dlg.locator('[data-theme-option="jade-white"]').click();
      await dlg.locator('[data-testid="modal-close-btn"], button[aria-label*="关闭"], button[aria-label*="Close"]').first().click().catch(async () => {
        await page.keyboard.press('Escape');
      });
      await expect(dlg).toHaveCount(0, { timeout: 5_000 });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'jade-white');
      await page.mouse.move(0, 0);

      for (const sel of ['#btn-file-tree-refresh', '#btn-file-tree-toggle', '#toggle-inspector-close-btn']) {
        await expect(async () => {
          const lightStyle = await inspectIconBtnStyle(page, sel);
          expect(lightStyle?.backgroundColor, `${sel} in jade-white must stay transparent`).toBe('rgba(0, 0, 0, 0)');
          expect(lightStyle?.borderTopColor).toBe('rgba(0, 0, 0, 0)');
        }).toPass({ timeout: 2_000 });
      }

      // Restore obsidian-gold before opening ArtifactsPane
      await page.locator('#rail-open-settings-btn').click();
      await expect(dlg).toBeVisible();
      await dlg.locator('[data-settings-section="appearance"]').click();
      await dlg.locator('[data-theme-option="obsidian-gold"]').click();
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0, { timeout: 5_000 });

      // 4. Desktop ArtifactsPane: list <-> grid + SelectionModeToggle + BatchActionBar (reusable pattern)
      await page.locator('#flux-inspector-rail .vertical-tab-item[data-tab="artifacts"]').click();
      const artPane = page.getByTestId('desktop-artifacts-pane');
      await expect(artPane).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('desktop-artifacts-list')).toBeVisible();

      await page.getByTestId('desktop-artifacts-select-toggle').click();
      const deskBatchBar = page.getByTestId('desktop-artifacts-batch-bar');
      await expect(deskBatchBar).toBeVisible();
      await expect(deskBatchBar).toHaveAttribute('data-pattern', 'batch-action-bar');
      await expect(page.getByTestId('desktop-artifacts-batch-download-btn')).toBeDisabled();
      expect(await page.locator('[data-testid="desktop-artifacts-list"] [data-pattern="selection-check-badge"]').count()).toBeGreaterThanOrEqual(2);

      // List -> Grid toggle preserves SelectionCheckBadge
      await page.getByTestId('desktop-artifacts-view-toggle').click();
      await expect(page.getByTestId('desktop-artifacts-grid')).toBeVisible();
      expect(await page.locator('[data-testid="desktop-artifacts-grid"] [data-pattern="selection-check-badge"]').count()).toBeGreaterThanOrEqual(2);

      await page.getByTestId('desktop-artifacts-select-all-btn').click();
      await expect(page.getByTestId('desktop-artifacts-batch-download-btn')).toBeEnabled();
      await page.getByTestId('desktop-artifacts-batch-download-btn').click();
      await expect(page.getByTestId('desktop-artifacts-batch-bar')).toHaveCount(0);

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
