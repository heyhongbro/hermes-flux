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

test.describe('L3 16 · Desktop Composer: Slash Commands, Slash Skills & @ File Mentions', () => {
  test('16A · slash popper keyboard/seq/fallback, badge lifecycle, all 5 dispatch types, alias, /compress reload & error notice', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'CMP-D1',
      workspaceFiles: {
        '/workspace/demo/README.md': '# Demo\n',
        '/workspace/demo/src/app.ts': 'export const ok = true;\n',
      },
      projects: [{ id: 'proj-demo', name: 'Demo', path: '/workspace/demo', primary_path: '/workspace/demo' }],
      sessions: [
        {
          id: 'cmp-d1-sess-1',
          title: 'Desktop Composer Session',
          botName: 'default',
          profile: 'default',
          cwd: '/workspace/demo',
          timestamp: Math.floor(Date.now() / 1000) - 30,
          last_active: new Date(Date.now() - 30_000).toISOString(),
          preview: 'Ready',
          archived: false,
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeEnabled({ timeout: 10_000 });

      // 1. Mid-word `/` must NOT open popper
      await input.fill('https://example.com/a/b');
      await expect(page.locator('.composer-slash-popper')).toHaveCount(0);

      // 2. Out-of-order complete.slash sequence guard: slow `/b` must NOT overwrite fast `/di`
      gw.setCompleteSlashHook((params, replyOk) => {
        const text = String(params.text || '');
        if (text === '/b') {
          setTimeout(() => {
            replyOk({ items: [{ kind: 'command', text: '/btw', meta: 'Slow stale response' }], replace_from: 0 });
          }, 260);
          return;
        }
        replyOk({ items: [{ kind: 'command', text: '/diff', meta: 'Fast newer response' }], replace_from: 0 });
      });
      await input.fill('/b');
      await input.fill('/di');
      const popper = page.locator('.composer-slash-popper');
      await expect(popper).toBeVisible({ timeout: 10_000 });
      await expect(popper).toContainText('/diff');
      await expect(popper).not.toContainText('/btw');
      gw.setCompleteSlashHook(null);

      // 3. Keyboard navigation (ArrowDown / ArrowUp wrap / Shift+Enter no-op / Tab select / Escape / outside-click)
      await input.fill('/');
      await expect(popper).toBeVisible({ timeout: 10_000 });
      await expect(popper).toContainText('/usage', { timeout: 10_000 });
      await expect(popper).not.toContainText('/mouse'); // TUI command filtered
      await input.press('ArrowDown');
      await expect(popper.locator('.composer-popper__row.is-active')).toHaveCount(1);
      await input.press('ArrowUp');
      await expect(popper.locator('.composer-popper__row').last()).toHaveClass(/is-active/);
      // Shift+Enter must neither select popper nor submit
      await input.press('Shift+Enter');
      await expect(page.locator('.composer-badge-command')).toHaveCount(0);
      await input.fill('/');
      await expect(popper).toBeVisible({ timeout: 10_000 });
      await input.press('Escape');
      await expect(popper).toHaveCount(0);

      // Outside click closes open slash popper
      await input.fill('/');
      await expect(popper).toBeVisible({ timeout: 10_000 });
      await page.locator('#conversation-stream').click({ position: { x: 20, y: 20 } });
      await expect(popper).toHaveCount(0);

      // Tab selects active option into command badge
      await input.fill('/us');
      await expect(popper).toContainText('/usage', { timeout: 10_000 });
      await input.press('ArrowDown');
      await input.press('Tab');
      await expect(page.locator('.composer-badge-command')).toContainText('/usage');
      await input.press('Backspace');
      await expect(page.locator('.composer-badge-command')).toHaveCount(0);

      // Re-open, click command -> singleton command badge replaces previous command badge
      await input.fill('/');
      await expect(popper).toBeVisible();
      await popper.locator('.slash-item-option[data-command="/btw"]').first().click();
      await expect(page.locator('.composer-badge-command')).toContainText('/btw');
      await input.fill('/diff');
      await expect(popper).toBeVisible();
      await popper.locator('.slash-item-option[data-command="/diff"]').first().click();
      await expect(page.locator('.composer-badge-command')).toHaveCount(1);
      await expect(page.locator('.composer-badge-command')).toContainText('/diff');

      // Remove badge via Backspace at caret 0
      await input.press('Backspace');
      await expect(page.locator('.composer-badge-command')).toHaveCount(0);

      // 4. All dispatch types: exec (executing -> result -> #dock-notice-close), send, prefill, alias, /compact -> /compress, error
      let slashCalls = [];
      gw.setSlashExecHook((params, replyOk, replyError) => {
        const cmd = String(params.command || '').trim();
        slashCalls.push(cmd);
        if (cmd === '/usage') {
          setTimeout(() => replyOk({ type: 'exec', output: 'Usage: 1200 tokens' }), 180);
          return;
        }
        if (cmd === '/plan test') {
          replyOk({ type: 'send', message: 'Expanded plan prompt for test' });
          return;
        }
        if (cmd === '/goal draft') {
          replyOk({ type: 'prefill', target: 'Draft goal text ready to send', display: 'Prefilled draft goal' });
          return;
        }
        if (cmd === '/diff') {
          replyOk({ type: 'alias', target: '/usage' });
          return;
        }
        if (cmd === '/insights') {
          replyError(-32000, 'Synthetic analytics failure');
          return;
        }
        replyOk({ type: 'exec', output: `OK ${cmd}` });
      });

      // 4a. exec + executing notice + close button
      await input.fill('/usage');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#dock-notice')).toContainText(/正在执行|Executing/i);
      await expect(page.locator('#dock-notice')).toContainText('Usage: 1200 tokens', { timeout: 10_000 });
      await page.locator('#dock-notice-close').click();
      await expect(page.locator('#dock-notice')).toHaveCount(0);

      // 4b. send -> triggers prompt.submit & stream echo
      await input.fill('/plan test');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [CMP-D1]: Expanded plan prompt for test', {
        timeout: 10_000,
      });

      // 4c. prefill -> populates #dock-prompt-input AND unlocks #dock-send-btn
      await input.fill('/goal draft');
      await page.locator('#dock-send-btn').click();
      await expect(input).toHaveValue('Draft goal text ready to send', { timeout: 10_000 });
      await expect(page.locator('#dock-send-btn')).toBeEnabled();
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [CMP-D1]: Draft goal text ready to send', {
        timeout: 10_000,
      });

      // 4d. alias recursion (/diff -> /usage)
      await input.fill('/diff');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#dock-notice')).toContainText('Usage: 1200 tokens', { timeout: 10_000 });

      // 4e. /compact -> /compress normalization + /compress reloadSessionMessages check (--preview vs normal)
      const beforePreviewReload = gw.getRequestCounts().httpRequests.filter((r) => /\/api\/sessions\/.+\/messages$/.test(r.path)).length;
      await input.fill('/compact --preview');
      await page.locator('#dock-send-btn').click();
      await expect.poll(() => slashCalls.includes('/compress --preview')).toBe(true);
      await expect(page.locator('#dock-notice')).toContainText('OK /compress --preview', { timeout: 10_000 });
      const afterPreviewReload = gw.getRequestCounts().httpRequests.filter((r) => /\/api\/sessions\/.+\/messages$/.test(r.path)).length;
      expect(afterPreviewReload).toBe(beforePreviewReload);

      await input.fill('/compress');
      await page.locator('#dock-send-btn').click();
      await expect
        .poll(() => gw.getRequestCounts().httpRequests.filter((r) => /\/api\/sessions\/.+\/messages$/.test(r.path)).length)
        .toBeGreaterThan(afterPreviewReload);

      // 4f. RPC error surfaces real error in #dock-notice (never "gateway not connected")
      await input.fill('/insights');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#dock-notice')).toContainText('Synthetic analytics failure', { timeout: 10_000 });
      gw.setSlashExecHook(null);

      // 5. complete.slash failure falls back to commands.catalog snapshot without leaking TUI commands
      gw.setCompleteSlashHook((_params, _replyOk, replyError) => {
        replyError(-32000, 'complete.slash temporarily unavailable');
      });
      await input.fill('/us');
      await expect(popper).toBeVisible({ timeout: 10_000 });
      await expect(popper).toContainText('/usage');
      await expect(popper).not.toContainText('/mouse');
      await input.fill('');
      gw.setCompleteSlashHook(null);

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('16B · Desktop: 3-mode session isolation, slash skills (command.dispatch), and @file mentions + offline fallback', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'CMP-D2',
      extraProfiles: [{ name: 'reviewer', display_name: 'Reviewer Bot' }],
      workspaceFiles: {
        '/workspace/demo/README.md': '# Demo README\n',
        '/workspace/demo/src/alpha-notes.txt': 'alpha notes\n',
      },
      projects: [{ id: 'proj-demo', name: 'Demo', path: '/workspace/demo', primary_path: '/workspace/demo' }],
      sessions: [
        {
          id: 'cmp-d2-sess-1',
          title: 'Files & Skills Session',
          botName: 'default',
          profile: 'default',
          cwd: '/workspace/demo',
          timestamp: Math.floor(Date.now() / 1000) - 30,
          last_active: new Date(Date.now() - 30_000).toISOString(),
          preview: 'Ready',
          archived: false,
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Files & Skills Session' }).first().click();
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeEnabled({ timeout: 10_000 });

      // 1. Hand-typed Tier-1 excluded command intercepted with dock.cmdExcludedOnDesktop
      const beforeExcl = gw.getRequestCounts().rpcCalls.filter((m) => m === 'slash.exec').length;
      await input.fill('/mouse');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#dock-notice')).toContainText(/\/mouse/, { timeout: 10_000 });
      expect(gw.getRequestCounts().rpcCalls.filter((m) => m === 'slash.exec').length).toBe(beforeExcl);

      // 2. Slash skill via popper (including catalog-only-skill merge) -> badge + arg -> 4018 -> command.dispatch -> prompt.submit
      await input.fill('/catalog-only');
      const slashPopper = page.locator('.composer-slash-popper');
      await expect(slashPopper).toBeVisible({ timeout: 10_000 });
      const catalogSkillRow = slashPopper.locator('.slash-item-option[data-command="/catalog-only-skill"][data-is-skill="true"]').first();
      await expect(catalogSkillRow).toBeVisible();
      await catalogSkillRow.click();

      const skillBadge = page.locator('.composer-badge-pill--skill');
      await expect(skillBadge).toContainText('catalog-only-skill');
      // Verify badge removal then re-pick
      await skillBadge.locator('[data-action="remove-badge"]').click();
      await expect(skillBadge).toHaveCount(0);

      await input.fill('/cmp-d2-skill');
      await expect(slashPopper).toBeVisible();
      await slashPopper.locator('.slash-item-option[data-command="/cmp-d2-skill"][data-is-skill="true"]').first().click();
      await input.fill('verify dispatch arg');
      await input.press('Enter');
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'command.dispatch').length)
        .toBeGreaterThan(0);
      await expect(page.locator('#conversation-stream')).toContainText(
        'L3 Echo [CMP-D2]: Skill /cmp-d2-skill executed with: verify dispatch arg',
        { timeout: 10_000 },
      );

      // Hand-typed no-arg skill sends arg: null
      await input.fill('/cmp-d2-skill');
      await page.locator('#dock-send-btn').click();
      await expect
        .poll(() =>
          gw.getRequestCounts().rpcDetails.some(
            (d) => d.method === 'command.dispatch' && d.params?.name === 'cmp-d2-skill' && d.params?.arg === null,
          ),
        )
        .toBe(true);

      // 3. @ mentions: mid-word foo@bar.com must NOT open popper
      await input.fill('contact foo@bar.com');
      await expect(page.locator('.composer-mention-popper')).toHaveCount(0);

      // Mixed `@`: Agents strictly above Files (wait for 120ms debounced complete.path file rows)
      await input.fill('@');
      const mentionPopper = page.locator('.composer-mention-popper');
      await expect(mentionPopper).toBeVisible({ timeout: 10_000 });
      await expect(mentionPopper.locator('.mention-item-option[data-type="file"]').first()).toBeVisible({ timeout: 10_000 });
      const rowTypes = await mentionPopper.locator('.mention-item-option').evaluateAll((rows) =>
        rows.map((r) => r.getAttribute('data-type')),
      );
      const firstFileIdx = rowTypes.indexOf('file');
      const lastAgentIdx = rowTypes.lastIndexOf('agent');
      expect(firstFileIdx).toBeGreaterThanOrEqual(0);
      expect(lastAgentIdx).toBeGreaterThanOrEqual(0);
      expect(lastAgentIdx).toBeLessThan(firstFileIdx);

      // Path prefix `@src/` hides Agents, shows only files; pick via Enter
      await input.fill('@src/');
      await expect(mentionPopper.locator('.mention-item-option[data-type="agent"]')).toHaveCount(0);
      await expect(mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'alpha-notes.txt' })).toBeVisible();
      await input.press('Enter');
      const alphaBadge = page.locator('.composer-badge-pill--file', { hasText: 'alpha-notes.txt' });
      await expect(alphaBadge).toBeVisible();
      await expect(alphaBadge).toHaveAttribute('title', 'src/alpha-notes.txt');

      // Gateway fuzzy result not literally matching includes() survives un-filtered
      gw.setCompletePathHook((_params, replyOk) => {
        replyOk({ items: [{ text: 'src/opt/fuzzy-match.ts', meta: '/workspace/demo' }] });
      });
      await input.fill('@sopt');
      await expect(mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'src/opt/fuzzy-match.ts' })).toBeVisible({
        timeout: 10_000,
      });
      gw.setCompletePathHook(null);

      // Second file badge (.md) + submit verifies plain prompt.submit (NOT prompt.btw!) with both file paths
      await input.fill('@README');
      await mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'README.md' }).first().click();
      await expect(page.locator('.composer-badge-pill--file')).toHaveCount(2);
      await input.fill('review these two files');
      await input.press('Enter');
      await expect(page.locator('#conversation-stream')).toContainText('@src/alpha-notes.txt @README.md review these two files', {
        timeout: 10_000,
      });
      expect(gw.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.btw').length).toBe(0);

      // Desktop FT-CMP-AT-06: complete.path failure falls back to locally opened file in Inspector
      await page.locator('#flux-inspector-rail .vertical-tab-item[data-tab="preview"]').click();
      const treePane = page.locator('.inspector-file-tree-pane');
      await expect(treePane).toBeVisible({ timeout: 10_000 });
      const deskFileItem = treePane.getByText('README.md').first();
      await expect(deskFileItem).toBeVisible({ timeout: 10_000 });
      await deskFileItem.click();
      gw.setCompletePathHook((_params, _replyOk, replyError) => {
        replyError(-32000, 'desktop complete.path offline');
      });
      await input.fill('@README');
      await expect(mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'README.md' })).toBeVisible({
        timeout: 10_000,
      });
      await input.fill('');
      gw.setCompletePathHook(null);

      // 4. Bot Forever Chat: /handoff blocked (dock.cmdNotSupportedInBot), skills still allowed
      await page.locator('aside [data-entity-row="bot"]', { hasText: 'CMP-D2 Default' }).first().click();
      await input.fill('/handoff');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#dock-notice')).toContainText(/Bot|主工位|not supported/i, { timeout: 10_000 });
      await input.fill('/cmp-d2-skill');
      await expect(slashPopper.locator('.slash-item-option[data-is-skill="true"]')).toHaveCount(1, { timeout: 10_000 });
      await input.fill('');

      // 5. Group Room: `/` hides all skills & submitting `/compress` is blocked (0 slash.exec AND 0 groups.send!)
      await page.getByTestId('rail-new-chat-btn').click();
      await page.getByTestId('new-chat-start-group').click();
      await page.locator('[data-new-chat-member="default"]').click();
      await page.locator('[data-new-chat-member="reviewer"]').click();
      await page.getByTestId('new-chat-submit-btn').click();
      await expect(page.locator('aside [data-entity-row="group"]').first()).toBeVisible({ timeout: 10_000 });
      await page.locator('aside [data-entity-row="group"]').first().click();

      await input.fill('/cmp-d2');
      await expect(page.locator('.composer-slash-popper .slash-item-option[data-is-skill="true"]')).toHaveCount(0);

      const beforeGroupSlash = gw.getRequestCounts().rpcCalls.filter((m) => m === 'slash.exec').length;
      const beforeGroupSend = gw.getRequestCounts().rpcCalls.filter((m) => m === 'groups.send').length;
      await input.fill('/compress');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#dock-notice')).toContainText(/群聊|group/i, { timeout: 10_000 });
      expect(gw.getRequestCounts().rpcCalls.filter((m) => m === 'slash.exec').length).toBe(beforeGroupSlash);
      expect(gw.getRequestCounts().rpcCalls.filter((m) => m === 'groups.send').length).toBe(beforeGroupSend);

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
