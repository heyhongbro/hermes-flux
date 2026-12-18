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

      // E2E-DBOT-01: Bots opens in gallery, zero BotHeroCarousel, zero redundant noise
      await dialog.locator('[data-settings-section="agents"]').click();
      const gallery = dialog.locator('[data-bot-view="gallery"]');
      await expect(gallery).toBeVisible({ timeout: 10_000 });
      await expect(dialog.locator('[data-bot-rail], [data-bot-carousel]')).toHaveCount(0);

      const galleryText = await gallery.innerText();
      expect(galleryText).not.toMatch(/:\d{2,5}|\bms\b|https?:\/\/|wss?:\/\/|彼此隔离|共\s*\d+\s*个/i);

      // Search & reset in gallery
      const searchInput = gallery.locator('[data-bot-gallery-search="true"]');
      await searchInput.fill('__no_such_bot__');
      await expect(gallery.locator('[data-bot-gallery-reset="true"]')).toBeVisible();
      await gallery.locator('[data-bot-gallery-reset="true"]').click();

      // Click first bot card to enter studio
      const firstCard = gallery.locator('[data-bot-card]').first();
      await expect(firstCard).toBeVisible();
      await firstCard.click();

      // E2E-DBOT-02: Minimal Bar 1 (only back button), iconized copy ID, SOUL edit + persist across modal reopen
      const studio = dialog.locator('[data-bot-view="studio"]');
      await expect(studio).toBeVisible({ timeout: 10_000 });
      await expect(dialog.locator('[data-bot-rail], [data-bot-carousel]')).toHaveCount(0);

      const topbar = studio.locator('[data-bot-studio-topbar="true"]');
      await expect(topbar.locator('[data-bot-back="true"]')).toBeVisible();
      await expect(topbar.locator('img, [data-bot-avatar="true"]')).toHaveCount(0);
      await expect(studio.locator('[data-bot-copy-id="true"]')).toBeVisible();
      await expect(studio.locator('[data-bot-capability-summary="true"]')).toHaveCount(0);

      // Keyboard ArrowRight to SOUL tab, edit & save
      await studio.locator('[data-bot-tab="basic"]').focus();
      await page.keyboard.press('ArrowRight');
      await expect(studio.locator('[data-bot-tab="soul"]')).toHaveAttribute('aria-selected', 'true');
      const nextSoul = '# Studio Verified SOUL\nAlways verify real persistence.';
      await studio.locator('#bot-soul').fill(nextSoul);
      await studio.locator('[data-bot-save-dock="true"]').getByRole('button', { name: /Save|保存/i }).click();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'profiles.configure').length)
        .toBeGreaterThan(0);
      await expect(studio.locator('[data-bot-save-dock="true"]').getByRole('button', { name: /Save|保存/i })).toBeDisabled({
        timeout: 10_000,
      });

      // Close and reopen SettingsModal to prove real Gateway persistence
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await page.locator('#rail-open-settings-btn').click();
      await expect(dialog).toBeVisible();
      await dialog.locator('[data-settings-section="agents"]').click();
      await dialog.locator('[data-bot-view="gallery"] [data-bot-card]').first().click();
      await studio.locator('[data-bot-tab="soul"]').click();
      await expect(studio.locator('#bot-soul')).toHaveValue(nextSoul);

      // E2E-DBOT-03: Skill sub-page (no modal, Esc returns to list without closing SettingsModal) & Memory Star/List + read-only sub-page
      const dialogsBefore = await page.locator('[role="dialog"], [aria-modal="true"]').count();

      await studio.locator('[data-bot-tab="skills"]').click();
      await studio.locator('[data-bot-tabpanel="skills"] [data-bot-capability-row] button').first().click();
      await expect(studio.locator('[data-bot-subpage="skill"]')).toBeVisible();
      expect(await page.locator('[role="dialog"], [aria-modal="true"]').count()).toBe(dialogsBefore);

      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect(studio.locator('[data-bot-subpage="skill"]')).toHaveCount(0);

      const memTab = studio.locator('[data-bot-tab="constellation"]');
      await expect(memTab).toContainText(/记忆|Memory/i);
      await memTab.click();
      await expect(studio.locator('[data-memory-inspector="true"]')).toHaveCount(0);
      await expect(studio.locator('[data-memory-view="star"]')).toBeVisible();
      await studio.locator('[data-memory-view="list"]').click();

      const firstMemRow = studio.locator('[data-memory-list-row]').first();
      await expect(firstMemRow).toBeVisible({ timeout: 10_000 });
      await firstMemRow.click();

      const memSubpage = studio.locator('[data-bot-subpage="memory"]');
      await expect(memSubpage).toBeVisible();
      expect(await page.locator('[role="dialog"], [aria-modal="true"]').count()).toBe(dialogsBefore);
      await expect(memSubpage.locator('textarea, input:not([type="hidden"]), [contenteditable="true"]')).toHaveCount(0);
      await memSubpage.locator('[data-bot-subpage-back="true"]').click();

      // E2E-DBOT-04: Toolsets & MCP regression
      await studio.locator('[data-bot-tab="toolsets"]').click();
      await studio.locator('[data-bot-tabpanel="toolsets"] [data-atom="switch"]').first().click();
      await studio.locator('[data-bot-tab="mcp"]').click();
      await studio.locator('[data-bot-add-mcp="true"]').click();
      await expect(dialog.locator('[data-mcp-add-dialog="true"]')).toBeVisible();
      await dialog.locator('[data-mcp-add-dialog="true"]').getByRole('button', { name: /Cancel|取消|Close|关闭/i }).first().click();

      // Back to gallery via Bar 1 back button (dirty toolset toggle triggers discard confirm)
      await topbar.locator('[data-bot-back="true"]').click();
      const discardBtn = dialog.getByRole('button', { name: /Discard Changes|放弃修改/i });
      await expect(discardBtn).toBeVisible({ timeout: 5_000 });
      await discardBtn.click();
      await expect(dialog.locator('[data-bot-view="gallery"]')).toBeVisible();

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
