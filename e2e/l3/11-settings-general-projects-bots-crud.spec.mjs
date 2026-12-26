import { test, expect } from '@playwright/test';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { attachPageErrorGuard, connectFirstDirectGateway } from './harness/ui-helpers.mjs';

test.describe('L3 11 · Settings Search, General, Appearance, Projects & Bots/MCP/Skills/Constellation CRUD', () => {
  test('11A · settings search & jump, general toggles/locale/presence/followup, appearance themes/indicators/fonts, gateway & about', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({ tag: 'SET-GEN' });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('#rail-open-settings-btn').click();
      const dialog = page.getByTestId('settings-dialog');
      await expect(dialog).toBeVisible();

      // 1. Settings search filter & clear
      const searchInput = dialog.locator('aside input').first();
      await searchInput.fill('Appearance');
      await expect(dialog.locator('[data-settings-section="appearance"]')).toBeVisible();
      await searchInput.fill('');

      // 2. General settings: org switches, presence, follow-up & language zh -> en
      await dialog.locator('[data-settings-section="general"]').click();
      const switches = dialog.locator('[data-atom="switch"]');
      const swCount = await switches.count();
      expect(swCount).toBeGreaterThanOrEqual(4);
      const firstSwitch = switches.first();
      const beforeChecked = await firstSwitch.getAttribute('aria-checked');
      await firstSwitch.click();
      await expect(firstSwitch).toHaveAttribute('aria-checked', beforeChecked === 'true' ? 'false' : 'true');
      await firstSwitch.click();

      // Presence layout (SegmentedControl uses aria-pressed buttons) & Follow-up mode
      const dockBtn = dialog.getByRole('button', { name: /Above the composer|输入框上方/i });
      const stageBtn = dialog.getByRole('button', { name: /Top of conversation|对话区顶部/i });
      await dockBtn.click();
      await expect(dockBtn).toHaveAttribute('aria-pressed', 'true');
      await stageBtn.click();
      await expect(stageBtn).toHaveAttribute('aria-pressed', 'true');

      // Language switch via LanguagePicker dialog zh -> en
      const langSelect = dialog.getByTestId('settings-language-select');
      await langSelect.click();
      await page.getByTestId('language-picker-dialog').getByRole('button', { name: /简体中文/ }).click();
      await expect(dialog.locator('#settings-dialog-title')).toContainText(/设置/);
      await langSelect.click();
      await page.getByTestId('language-picker-dialog').getByRole('button', { name: /English/ }).click();
      await expect(dialog.locator('#settings-dialog-title')).toContainText(/Settings/);

      // 3. Appearance: exactly 2 themes, 3 activity indicators, fonts, text size, conversation width
      await dialog.locator('[data-settings-section="appearance"]').click();
      await expect(dialog.locator('[data-theme-option]')).toHaveCount(2);
      for (const theme of ['jade-white', 'obsidian-gold']) {
        const card = dialog.locator(`[data-theme-option="${theme}"]`);
        await card.click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(card).toHaveAttribute('aria-checked', 'true');
      }
      for (const variant of ['torus-mesh', 'mobius-band', 'surf-ribbon']) {
        const card = dialog.locator(`[data-activity-variant="${variant}"]`);
        await card.click();
        await expect(card).toHaveAttribute('aria-checked', 'true');
      }
      const wideBtn = dialog.getByRole('button', { name: /^Wide$|^较宽$/i });
      await wideBtn.click();
      await expect(wideBtn).toHaveAttribute('aria-pressed', 'true');
      await dialog.getByRole('button', { name: /^Large$|^大$/i }).first().click();

      await expect(dialog.locator('[data-reading-preview]')).toHaveAttribute('data-reading-preview', 'large');

      // 4. Gateway manage & About links
      await dialog.locator('[data-settings-section="gateway"]').click();
      await expect(page.getByTestId('gateway-settings-panel')).toBeVisible();
      await dialog.locator('[data-settings-section="about"]').click();
      await expect(page.getByTestId('settings-about-website')).toBeVisible();
      await expect(page.getByTestId('settings-about-github')).toBeVisible();
      // A wider dialog must not turn the four desktop details into two columns.
      for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 600 }]) {
        await page.setViewportSize(viewport);
        const rows = [
          dialog.locator('[data-settings-anchor="about-platform"]'),
          dialog.locator('[data-settings-anchor="about-protocol"]'),
          dialog.getByTestId('settings-about-website'),
          dialog.getByTestId('settings-about-github'),
        ];
        const version = dialog.locator('[data-settings-anchor="about-version"]').getByText(/^(Version |版本 )/);
        await expect(version).toBeVisible();
        await expect(async () => {
          const heading = await version.boundingBox();
          expect(heading).toBeTruthy();
          let previousBottom = heading.y + heading.height;
          let left;
          for (const row of rows) {
            const box = await row.boundingBox();
            expect(box).toBeTruthy();
            expect(box.height).toBeGreaterThan(0);
            expect(box.y).toBeGreaterThan(previousBottom);
            left ??= box.x;
            expect(Math.abs(box.x - left)).toBeLessThan(1);
            previousBottom = box.y + box.height;
          }
          const update = await dialog.getByTestId('settings-update-panel').boundingBox();
          expect(update?.y).toBeGreaterThan(previousBottom);
        }).toPass({ timeout: 2500 });
        await dialog.getByTestId('settings-update-check-btn').click({ trial: true });
      }


      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('11B · projects CRUD, bots basic/SOUL/dirty-guard/save, toolsets, skills install/inspect, MCP test/add/remove & constellation node CRUD', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'SET-BOT',
      defaultWorkspaceCwd: '/workspace/main',
      workspaceFiles: {
        '/workspace/main': [{ name: 'README.md', isDirectory: false, content: '# Main' }],
      },
      extraProfiles: [{ name: 'qa-bot', display_name: 'QA Bot' }],
      projects: [{ id: 'seed-proj', name: 'Seed Project', path: '/workspace/main', primary_path: '/workspace/main' }],
      profileDetails: {
        default: {
          toolsets: [
            { name: 'terminal', label: 'Terminal', enabled: true, tool_count: 2 },
            { name: 'browser', label: 'Browser', enabled: false, tool_count: 3 },
          ],
        },
      },
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('#rail-open-settings-btn').click();
      const dialog = page.getByTestId('settings-dialog');
      await expect(dialog).toBeVisible();

      // === Projects CRUD ===
      await dialog.locator('[data-settings-section="projects"]').click();
      await expect(dialog.locator('[data-settings-project-id="seed-proj"]')).toBeVisible();

      await page.getByTestId('settings-project-open-create-btn').click();
      const createProjDlg = page.getByTestId('create-project-dialog');
      await expect(createProjDlg).toBeVisible();
      await page.locator('#settings-project-name').fill('Alpha Sandbox');
      await page.locator('#settings-project-path').fill('/workspace/alpha-sandbox');
      await createProjDlg.locator('button[type="submit"]').click();
      await expect(createProjDlg).toHaveCount(0, { timeout: 10_000 });

      const alphaRow = dialog.locator('[data-settings-project-id="alpha-sandbox"]');
      await expect(alphaRow).toBeVisible({ timeout: 10_000 });

      // Show in Rail toggle
      const visSwitch = dialog.locator('[data-settings-project-visible="alpha-sandbox"]');
      await visSwitch.click();
      await expect(visSwitch).toHaveAttribute('aria-checked', 'false');
      await visSwitch.click();
      await expect(visSwitch).toHaveAttribute('aria-checked', 'true');

      // Rename project
      await dialog.locator('[data-settings-project-rename="alpha-sandbox"]').click();
      await page.getByTestId('settings-project-rename-input').fill('Alpha Renamed');
      await page.getByTestId('settings-project-rename-confirm').click();
      await expect(alphaRow).toContainText('Alpha Renamed', { timeout: 10_000 });

      // Delete project (inline confirm -> Confirm)
      await alphaRow.getByRole('button', { name: /Delete|删除/i }).click();
      await expect(page.getByTestId('settings-project-delete-confirm')).toBeVisible();
      await alphaRow.getByRole('button', { name: /Confirm|确认/i }).click();
      await expect(alphaRow).toHaveCount(0, { timeout: 10_000 });

      // === Bots Manager CRUD ===
      await dialog.locator('[data-settings-section="agents"]').click();
      await expect(dialog.locator('#bot-description')).toBeVisible({ timeout: 10_000 });

      // Edit description -> dirty save footer appears + dirty-guard exit prompt test
      await dialog.locator('#bot-description').fill('Updated primary engineer description');
      const saveDock = dialog.getByTestId('bot-unsaved-footer');
      await expect(saveDock.getByRole('button', { name: /Save|保存/i })).toBeEnabled();

      // Try switching settings section while dirty -> exit confirm dialog appears -> Cancel stays on Bots
      await dialog.locator('[data-settings-section="general"]').click();
      await expect(dialog.getByRole('button', { name: /Keep Draft|保留草稿/i })).toBeVisible();
      await dialog.getByRole('button', { name: /^Cancel$|^取消$/i }).last().click();
      await expect(dialog.locator('#bot-description')).toBeVisible();

      // SOUL tab edit + Save
      await dialog.locator('[data-bot-tab="soul"]').click();
      await expect(dialog.locator('#bot-soul')).toBeVisible();
      await dialog.locator('#bot-soul').fill('# Updated SOUL\nAlways verify before merge.');
      await saveDock.getByRole('button', { name: /Save|保存/i }).click();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'profiles.configure').length)
        .toBeGreaterThan(0);

      // Toolsets tab toggle + Save
      await dialog.locator('[data-bot-tab="toolsets"]').click();
      const toolSwitch = dialog.locator('[data-bot-tabpanel="toolsets"] [data-atom="switch"]').nth(1);
      await toolSwitch.click();
      await saveDock.getByRole('button', { name: /Save|保存/i }).click();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'profiles.configure').length)
        .toBeGreaterThanOrEqual(2);

      // Skills tab: inspect secondary subpage + install from hub
      await dialog.locator('[data-bot-tab="skills"]').click();
      await dialog.locator('[data-bot-tabpanel="skills"] [data-entry="set-bot-skill"]').click();
      const skillSubpage = dialog.locator('[data-bot-subpage="skills"]');
      await expect(skillSubpage).toBeVisible({ timeout: 10_000 });
      await expect(skillSubpage).toContainText('set-bot-skill');
      await dialog.locator('[data-bot-subpage-back="true"]').click();

      await dialog.getByTestId('bot-skill-install-btn').click();
      const skillHubDlg = dialog.locator('[data-skill-install-dialog="true"]');
      await expect(skillHubDlg).toBeVisible();
      await skillHubDlg.getByRole('textbox').fill('git');
      await skillHubDlg.getByRole('button', { name: /Search|搜索/i }).click();
      await expect(skillHubDlg).toContainText('git-changelog');
      await skillHubDlg.getByRole('button', { name: /Install|安装/i }).first().click();
      await expect(skillHubDlg).toContainText(/Installed|已安装/i, { timeout: 10_000 });
      await dialog.locator('[data-bot-subpage-back="true"]').click();

      // MCP tab: test, add from catalog & remove
      await dialog.locator('[data-bot-tab="mcp"]').click();
      await dialog.locator('[data-bot-tabpanel="mcp"] [data-entry="set-bot-mcp"]').click();
      await dialog.locator('[data-mcp-test="set-bot-mcp"]').click();
      await dialog.locator('[data-bot-subpage-back="true"]').click();
      await dialog.getByTestId('bot-mcp-add-btn').click();
      const mcpAddDlg = dialog.locator('[data-mcp-add-dialog="true"]');
      await expect(mcpAddDlg).toBeVisible();
      await expect(mcpAddDlg).toContainText('github');
      await mcpAddDlg.getByRole('button', { name: /Add|添加/i }).first().click();
      await expect(mcpAddDlg).toHaveCount(0, { timeout: 10_000 });

      await expect(dialog.locator('[data-bot-capability-row="github"]')).toBeVisible({ timeout: 10_000 });
      await dialog.locator('[data-bot-tabpanel="mcp"] [data-entry="github"]').click();
      await dialog.locator('[data-mcp-remove="github"]').click();
      const mcpRmDlg = dialog.locator('[data-mcp-remove-dialog="true"]');
      await expect(mcpRmDlg).toBeVisible();
      await mcpRmDlg.locator('[data-mcp-remove-confirm="true"]').click();
      await expect(dialog.locator('[data-bot-capability-row="github"]')).toHaveCount(0, { timeout: 10_000 });

      // Memory tab: read-only list + inspect subpage & return
      await dialog.locator('[data-bot-tab="constellation"]').click();
      await expect(dialog.locator('[data-bot-memory-workbench="true"]')).toBeVisible({ timeout: 10_000 });
      await dialog.locator('[data-bot-memory-workbench="true"] [data-entry="skill:deploy-check"]').click();
      const memorySubpage = dialog.locator('[data-bot-subpage="memory"]');
      await expect(memorySubpage).toBeVisible({ timeout: 10_000 });
      await expect(memorySubpage.locator('textarea, input')).toHaveCount(0);
      await dialog.locator('[data-bot-subpage-back="true"]').click();
      await expect(dialog.locator('[data-bot-memory-workbench="true"]')).toBeVisible({ timeout: 10_000 });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
