import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
} from './harness/ui-helpers.mjs';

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

test.describe('L3 16b · Mobile 390x844 Composer: Slash Commands, Slash Skills & @ File Mentions', () => {
  test('16bA · Mobile slash popper, seq guard, badge lifecycle, exec/send/prefill/alias, /compact, error & 3-mode isolation + skill dispatch', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'CMP-M1',
      extraProfiles: [{ name: 'reviewer', display_name: 'Reviewer Bot' }],
      workspaceFiles: {
        '/workspace/mob/README.md': '# Mobile Workspace\n',
        '/workspace/mob/src/alpha-notes.txt': 'mobile alpha\n',
      },
      projects: [{ id: 'proj-mob', name: 'Mobile Repo', path: '/workspace/mob', primary_path: '/workspace/mob' }],
      sessions: [
        {
          id: 'cmp-m1-sess-1',
          title: 'Mobile Composer Chat',
          botName: 'default',
          profile: 'default',
          cwd: '/workspace/mob',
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
      await connectMobileDirect(page, live.baseUrl, gw);
      await page.locator('[data-kind="session"]', { hasText: 'Mobile Composer Chat' }).first().click();

      const input = page.locator('#mobile-stage-prompt-input');
      await expect(input).toBeVisible({ timeout: 10_000 });
      const sendBtn = page.locator('.m-composer__toolbar .m-composer__send-btn:not(.m-composer__send-btn--stop)').first();

      // 1. Mobile `/` triggers popper inside 390px viewport with zero overflow
      await input.click();
      await input.fill('/');
      const slashPopper = page.locator('.composer-slash-popper');
      await expect(slashPopper).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page);
      const box = await slashPopper.boundingBox();
      expect(box).toBeTruthy();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(391);
      await expect(slashPopper).not.toContainText('/mouse');

      // Tap command -> badge renders -> send enabled -> Backspace at 0 removes badge -> send disabled
      await slashPopper.locator('.slash-item-option[data-command="/usage"]').first().click();
      const cmdBadge = page.locator('.composer-badge-command');
      await expect(cmdBadge).toContainText('/usage');
      await expect(sendBtn).toBeEnabled();
      await input.press('Backspace');
      await expect(cmdBadge).toHaveCount(0);
      await expect(sendBtn).toBeDisabled();

      // 1b. Out-of-order complete.slash sequence guard on Mobile (FT-CMP-SL-02)
      gw.setCompleteSlashHook((params, replyOk) => {
        const text = String(params.text || '');
        if (text === '/b') {
          setTimeout(() => {
            replyOk({ items: [{ kind: 'command', text: '/btw', meta: 'Stale mobile slow' }], replace_from: 0 });
          }, 260);
          return;
        }
        replyOk({ items: [{ kind: 'command', text: '/diff', meta: 'Fast mobile response' }], replace_from: 0 });
      });
      await input.fill('/b');
      await input.fill('/di');
      await expect(slashPopper).toContainText('/diff', { timeout: 10_000 });
      await expect(slashPopper).not.toContainText('/btw');
      gw.setCompleteSlashHook(null);
      await input.fill('');

      // 2. Dispatch types on Mobile: exec, send, prefill (fills #mobile-stage-prompt-input!), alias, /compact -> /compress, error
      const slashCalls = [];
      gw.setSlashExecHook((params, replyOk, replyError) => {
        const cmd = String(params.command || '').trim();
        slashCalls.push(cmd);
        if (cmd === '/usage') {
          replyOk({ type: 'exec', output: 'Mobile Usage: 888 tokens' });
          return;
        }
        if (cmd === '/plan mobile') {
          replyOk({ type: 'send', message: 'Expanded mobile plan prompt' });
          return;
        }
        if (cmd === '/goal draft') {
          replyOk({ type: 'prefill', target: 'Mobile prefilled goal draft', display: 'Prefilled on mobile' });
          return;
        }
        if (cmd === '/diff') {
          replyOk({ type: 'alias', target: '/usage' });
          return;
        }
        if (cmd === '/insights') {
          replyError(-32000, 'Mobile RPC failure test');
          return;
        }
        if (cmd.startsWith('/cmp-m1-skill')) {
          replyError(4018, 'skill command: use command.dispatch for /cmp-m1-skill');
          return;
        }
        replyOk({ type: 'exec', output: `MobOK ${cmd}` });
      });

      // exec
      await input.click();
      await input.fill('/usage');
      await sendBtn.click();
      await expect(page.locator('.m-stage__notice')).toContainText('Mobile Usage: 888 tokens', { timeout: 10_000 });

      // send
      const resumeBeforePlanTurn = gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.resume').length;
      await input.click();
      await input.fill('/plan mobile');
      await sendBtn.click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [CMP-M1]: Expanded mobile plan prompt', {
        timeout: 10_000,
      });
      await expect(page.locator('.m-composer__send-btn--stop')).toHaveCount(0, { timeout: 10_000 });
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.resume').length, { timeout: 10_000 })
        .toBeGreaterThan(resumeBeforePlanTurn);

      // prefill must refill #mobile-stage-prompt-input and unlock mobile send button!
      const resumeBeforePrefillTurn = gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.resume').length;
      await input.click();
      await input.fill('/goal draft');
      await sendBtn.click();
      await expect(input).toHaveValue('Mobile prefilled goal draft', { timeout: 10_000 });
      await expect(sendBtn).toBeEnabled();
      await sendBtn.click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [CMP-M1]: Mobile prefilled goal draft', {
        timeout: 10_000,
      });
      // Wait for turn streaming AND post-turn session.resume reload to finish so dockNotice & resume counts are deterministic
      await expect(page.locator('.m-composer__send-btn--stop')).toHaveCount(0, { timeout: 10_000 });
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.resume').length, { timeout: 10_000 })
        .toBeGreaterThan(resumeBeforePrefillTurn);
      const prevSlashCount = slashCalls.length;

      // alias
      await input.click();
      await input.fill('/diff');
      await expect(sendBtn).toBeEnabled({ timeout: 5_000 });
      await sendBtn.click();
      await expect.poll(() => slashCalls.length, { timeout: 10_000 }).toBeGreaterThan(prevSlashCount + 1);
      await expect(page.locator('.m-stage__notice')).toContainText('Mobile Usage: 888 tokens', { timeout: 10_000 });

      // /compact --preview -> /compress --preview (NO reload) vs normal /compress (triggers reload)
      const prevResumeBeforePreview = gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.resume').length;
      await input.click();
      await input.fill('/compact --preview');
      await sendBtn.click();
      await expect.poll(() => slashCalls.includes('/compress --preview')).toBe(true);
      expect(gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.resume').length).toBe(prevResumeBeforePreview);

      await input.click();
      await input.fill('/compress');
      await sendBtn.click();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.resume').length, { timeout: 10_000 })
        .toBeGreaterThan(prevResumeBeforePreview);

      // error
      await input.click();
      await input.fill('/insights');
      await sendBtn.click();
      await expect(page.locator('.m-stage__notice')).toContainText('Mobile RPC failure test', { timeout: 10_000 });

      // 3. Mobile Slash Skill via popper tap -> badge + arg -> command.dispatch -> prompt.submit
      await input.click();
      await input.fill('/cmp-m1-skill');
      await expect(slashPopper).toBeVisible({ timeout: 10_000 });
      await slashPopper.locator('.slash-item-option[data-command="/cmp-m1-skill"][data-is-skill="true"]').first().click();
      await expect(page.locator('.composer-badge-pill--skill')).toContainText('cmp-m1-skill');
      await input.fill('mobile skill payload');
      await sendBtn.click();
      await expect(page.locator('#conversation-stream')).toContainText(
        'L3 Echo [CMP-M1]: Skill /cmp-m1-skill executed with: mobile skill payload',
        { timeout: 10_000 },
      );

      // 4. complete.slash failure fallback on Mobile + Bot Forever Chat /handoff block (FT-CMP-SL-07)
      gw.setCompleteSlashHook((_params, _replyOk, replyError) => {
        replyError(-32000, 'complete.slash offline');
      });
      await input.click();
      await input.fill('/us');
      await expect(slashPopper).toContainText('/usage', { timeout: 10_000 });
      await expect(slashPopper).not.toContainText('/mouse');
      await input.fill('');
      gw.setCompleteSlashHook(null);
      gw.setSlashExecHook(null);

      // Bot Forever Chat: /handoff blocked with dock.cmdNotSupportedInBot
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await expect(page.getByTestId('mobile-workspace-shell')).toHaveAttribute('data-active-pane', 'home', {
        timeout: 10_000,
      });
      await page.locator('[data-kind="bot"]', { hasText: 'CMP-M1 Default' }).first().click();
      await expect(input).toBeVisible({ timeout: 10_000 });
      const beforeBotSlash = gw.getRequestCounts().rpcCalls.filter((m) => m === 'slash.exec').length;
      await input.click();
      await input.fill('/handoff');
      await sendBtn.click();
      await expect(page.locator('.m-stage__notice')).toContainText(/Bot|主工位|not supported/i, { timeout: 10_000 });
      expect(gw.getRequestCounts().rpcCalls.filter((m) => m === 'slash.exec').length).toBe(beforeBotSlash);

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('16bB · Mobile @file mentions (mixed, @src/ path mode, multi-file chips, offline fallback) & NewChatSheet compat', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'CMP-M2',
      extraProfiles: [{ name: 'reviewer', display_name: 'Reviewer Bot' }],
      workspaceFiles: {
        '/workspace/mob/README.md': '# Mobile README\n',
        '/workspace/mob/src/alpha-notes.txt': 'mobile alpha notes\n',
      },
      projects: [{ id: 'proj-mob', name: 'Mobile Repo', path: '/workspace/mob', primary_path: '/workspace/mob' }],
      sessions: [
        {
          id: 'cmp-m2-sess-1',
          title: 'Mobile Mention Chat',
          botName: 'default',
          profile: 'default',
          cwd: '/workspace/mob',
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
      await connectMobileDirect(page, live.baseUrl, gw);
      await page.locator('[data-kind="session"]', { hasText: 'Mobile Mention Chat' }).first().click();

      const input = page.locator('#mobile-stage-prompt-input');
      await expect(input).toBeVisible({ timeout: 10_000 });
      const sendBtn = page.locator('.m-composer__toolbar .m-composer__send-btn:not(.m-composer__send-btn--stop)').first();

      // 1. Mixed `@` popper: Agent above File, inside 390px viewport (wait for 120ms debounced complete.path file rows)
      await input.click();
      await input.fill('@');
      const mentionPopper = page.locator('.composer-mention-popper');
      await expect(mentionPopper).toBeVisible({ timeout: 10_000 });
      await expect(mentionPopper.locator('.mention-item-option[data-type="file"]').first()).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page);
      const popperBox = await mentionPopper.boundingBox();
      expect(popperBox).toBeTruthy();
      expect(popperBox.x).toBeGreaterThanOrEqual(0);
      expect(popperBox.x + popperBox.width).toBeLessThanOrEqual(391);

      const types = await mentionPopper.locator('.mention-item-option').evaluateAll((rows) =>
        rows.map((r) => r.getAttribute('data-type')),
      );
      expect(types.lastIndexOf('agent')).toBeLessThan(types.indexOf('file'));

      // 2. `@src/` path mode hides Agents & selects nested file badge with full path title
      await input.fill('@src/');
      await expect(mentionPopper.locator('.mention-item-option[data-type="agent"]')).toHaveCount(0);
      await mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'alpha-notes.txt' }).first().click();
      const alphaBadge = page.locator('.composer-badge-pill--file', { hasText: 'alpha-notes.txt' });
      await expect(alphaBadge).toBeVisible();
      await expect(alphaBadge).toHaveAttribute('title', 'src/alpha-notes.txt');

      // 3. Second file badge (.md) + submit verifies full @file paths reach prompt.submit
      await input.fill('@README');
      await mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'README.md' }).first().click();
      await expect(page.locator('.composer-badge-pill--file')).toHaveCount(2);
      await input.fill('inspect mobile files');
      await sendBtn.click();
      await expect(page.locator('#conversation-stream')).toContainText('@src/alpha-notes.txt @README.md inspect mobile files', {
        timeout: 10_000,
      });

      // 4. Open a real workspace file via Mobile Inspector, then inject complete.path error -> fallback to openFiles
      await page.getByTestId('mobile-stage-open-inspector').click();
      const inspectorPane = page.getByTestId('mobile-inspector-pane');
      await expect(inspectorPane).toBeVisible({ timeout: 10_000 });
      const filesTab = inspectorPane.getByRole('tab', { name: /文件|Files/i }).first();
      await expect(filesTab).toBeVisible({ timeout: 10_000 });
      await filesTab.click();
      const filesPane = page.getByTestId('mobile-inspector-files-pane');
      await expect(filesPane).toBeVisible({ timeout: 10_000 });
      const fileItem = filesPane.getByText('README.md').first();
      await expect(fileItem).toBeVisible({ timeout: 10_000 });
      await fileItem.click();
      await expect(inspectorPane.locator('.m-inspector__reader[data-open="true"]')).toBeVisible({ timeout: 10_000 });
      // Return from reader -> inspector list -> stage
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await expect(inspectorPane.locator('.m-inspector__reader[data-open="false"]')).toHaveCount(1, { timeout: 10_000 });
      await expect(page.getByTestId('mobile-inspector-back-stage')).toHaveCount(0);
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })));
      await expect(page.getByTestId('mobile-workspace-shell')).toHaveAttribute('data-active-pane', 'stage', {
        timeout: 10_000,
      });
      await expect(input).toBeVisible({ timeout: 10_000 });

      gw.setCompletePathHook((_params, _replyOk, replyError) => {
        replyError(-32000, 'complete.path offline');
      });
      await input.click();
      await input.fill('@README');
      await expect(mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'README.md' })).toBeVisible({
        timeout: 10_000,
      });
      await input.fill('');
      gw.setCompletePathHook(null);

      // 5. Group room on Mobile: `/` hides skills & `/compress` blocked (0 slash.exec & 0 groups.send)
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await expect(page.getByTestId('mobile-workspace-shell')).toHaveAttribute('data-active-pane', 'home', {
        timeout: 10_000,
      });
      await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('mobile-new-chat-trigger').click();
      const newChatSheet = page.getByTestId('mobile-new-chat-sheet');
      await expect(newChatSheet).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page);

      // Create group via MobileNewChatSheet (target pill -> start group -> confirm members -> first message)
      await newChatSheet.locator('.m-target-pill').click();
      await page.getByTestId('mobile-newchat-start-group').click();
      await page.getByTestId('mobile-confirm-group-members').click();
      const newChatTextarea = newChatSheet.locator('.m-newchat__composer-wrap textarea').first();
      await newChatTextarea.click();
      await newChatTextarea.fill('Mobile group kickoff');
      await newChatSheet.locator('.m-newchat__composer-wrap .m-composer__toolbar .m-composer__send-btn').first().click();
      await expect(newChatSheet).toHaveCount(0, { timeout: 15_000 });

      // Mobile Group Room: `/` hides all skills (FT-CMP-SK-04) & `/compress` blocked (0 slash.exec & 0 groups.send)
      await input.click();
      await input.fill('/cmp-m2');
      await expect(page.locator('.composer-slash-popper .slash-item-option[data-is-skill="true"]')).toHaveCount(0);

      const beforeGroupSlash = gw.getRequestCounts().rpcCalls.filter((m) => m === 'slash.exec').length;
      const beforeGroupSend = gw.getRequestCounts().rpcCalls.filter((m) => m === 'groups.send').length;
      await input.fill('/compress');
      await sendBtn.click();
      await expect(page.locator('.m-stage__notice')).toContainText(/群聊|group/i, { timeout: 10_000 });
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
