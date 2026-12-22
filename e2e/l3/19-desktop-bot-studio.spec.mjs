import { test, expect } from '@playwright/test';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { attachPageErrorGuard, connectFirstDirectGateway } from './harness/ui-helpers.mjs';

test.describe('L3 19 · Desktop Bot Studio (Gallery, Minimal Studio, Read-only Memory & Skill Sub-pages)', () => {
  test('E2E-DBOT-01..04 · gallery -> studio -> SOUL persistence -> Skill/Memory read-only sub-pages -> Toolsets/MCP', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({ tag: 'BOT-STUDIO' });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('#rail-open-settings-btn').click();
      const dialog = page.getByTestId('settings-dialog');
      await expect(dialog).toBeVisible();

      // E2E-DBOT-01: Bots opens directly in DS 2.0 workbench (zero old gallery landing, zero BotHeroCarousel)
      await dialog.locator('[data-settings-section="agents"]').click();
      const studio = dialog.locator('[data-bot-view="studio"]');
      await expect(studio).toBeVisible({ timeout: 10_000 });
      await expect(dialog.locator('[data-bot-view="gallery"], [data-bot-rail], [data-bot-carousel]')).toHaveCount(0);

      // Search & reset inside Switch BOT popover, Escape closes popover without closing SettingsModal
      await studio.getByTestId('bot-switch-trigger').click();
      const picker = studio.getByTestId('bot-switcher-popover');
      await expect(picker).toBeVisible();
      const searchInput = picker.locator('[data-bot-gallery-search="true"]');
      await searchInput.fill('__no_such_bot__');
      await expect(picker.locator('[data-bot-gallery-reset="true"]')).toBeVisible();
      await picker.locator('[data-bot-gallery-reset="true"]').click();
      await expect(picker.locator('[data-bot-card]').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
      await expect(dialog).toBeVisible();

      // E2E-DBOT-02: Integrated profile header (pencil rename, copy ID, default switch) + SOUL persistence
      await expect(studio.getByTestId('bot-name-edit-btn')).toBeVisible();
      await expect(studio.locator('[data-bot-copy-id="true"]')).toBeVisible();
      await expect(studio.locator('#bot-set-default')).toBeVisible();

      // Switch to SOUL tab, verify non-resizable full-height editor, edit & save
      await studio.locator('[data-bot-tab="soul"]').click();
      await expect(studio.locator('[data-bot-tab="soul"]')).toHaveAttribute('aria-selected', 'true');
      const nextSoul = '# Studio Verified SOUL\nAlways verify real persistence.';
      await studio.locator('#bot-soul').fill(nextSoul);
      const saveFooter = studio.getByTestId('bot-unsaved-footer');
      await saveFooter.getByRole('button', { name: /Save|保存/i }).click();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'profiles.configure').length)
        .toBeGreaterThan(0);
      await expect(saveFooter).toHaveCount(0, { timeout: 10_000 });

      // Close and reopen SettingsModal to prove real Gateway persistence
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await page.locator('#rail-open-settings-btn').click();
      await expect(dialog).toBeVisible();
      await dialog.locator('[data-settings-section="agents"]').click();
      await studio.locator('[data-bot-tab="soul"]').click();
      await expect(studio.locator('#bot-soul')).toHaveValue(nextSoul);

      // E2E-DBOT-03: Skill sub-page (no modal, Esc returns to list without closing SettingsModal) & Memory read-only sub-page
      const dialogsBefore = await page.locator('[role="dialog"], [aria-modal="true"]').count();

      await studio.locator('[data-bot-tab="skills"]').click();
      await studio.locator('[data-bot-tabpanel="skills"] [data-entry]').first().click();
      await expect(studio.locator('[data-bot-subpage="skills"]')).toBeVisible();
      expect(await page.locator('[role="dialog"], [aria-modal="true"]').count()).toBe(dialogsBefore);

      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect(studio.locator('[data-bot-subpage="skills"]')).toHaveCount(0);

      const memTab = studio.locator('[data-bot-tab="constellation"]');
      await expect(memTab).toContainText(/记忆|Memory/i);
      await memTab.click();
      const memWorkbench = studio.locator('[data-bot-memory-workbench="true"]');
      await expect(memWorkbench).toBeVisible({ timeout: 10_000 });
      const firstMemRow = memWorkbench.locator('[data-entry]').first();
      await expect(firstMemRow).toBeVisible({ timeout: 10_000 });
      await firstMemRow.click();

      const memSubpage = studio.locator('[data-bot-subpage="memory"]');
      await expect(memSubpage).toBeVisible();
      expect(await page.locator('[role="dialog"], [aria-modal="true"]').count()).toBe(dialogsBefore);
      await expect(memSubpage.locator('textarea, input:not([type="hidden"]), [contenteditable="true"]')).toHaveCount(0);
      await dialog.locator('[data-bot-subpage-back="true"]').click();

      // E2E-DBOT-04: Toolsets, MCP add cancel & dirty-guard discard flow
      await studio.locator('[data-bot-tab="toolsets"]').click();
      await studio.locator('[data-bot-tabpanel="toolsets"] [data-atom="switch"]').first().click();
      await studio.locator('[data-bot-tab="mcp"]').click();
      await studio.getByTestId('bot-mcp-add-btn').click();
      await expect(dialog.locator('[data-mcp-add-dialog="true"]')).toBeVisible();
      await dialog.locator('[data-bot-subpage-back="true"]').click();

      // Click New BOT while dirty -> Discard confirm dialog appears -> Discard resets draft and opens wizard
      await studio.getByTestId('bot-create').click();
      const discardBtn = dialog.locator('[data-bot-exit-choice="discard"]');
      await expect(discardBtn).toBeVisible({ timeout: 5_000 });
      await discardBtn.click();
      await expect(dialog.locator('[data-bot-subpage="wizard"]')).toBeVisible({ timeout: 10_000 });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
