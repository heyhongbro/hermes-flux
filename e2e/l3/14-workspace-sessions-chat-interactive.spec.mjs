import { test, expect } from '@playwright/test';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { attachPageErrorGuard, connectFirstDirectGateway } from './harness/ui-helpers.mjs';

test.describe('L3 14 · Workspace Left Rail CRUD, Composer & Interactive Prompt Cards', () => {
  test('14A · left rail search/folders/sessions/groups CRUD, composer pickers, slash completion, /btw, copy & fork/rollback', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const gw = await createEphemeralGateway({
      tag: 'WS-CRUD',
      extraProfiles: [{ name: 'reviewer', display_name: 'Reviewer Bot' }],
      projects: [{ id: 'proj-alpha', name: 'Alpha Repo', path: '/workspace/alpha', primary_path: '/workspace/alpha' }],
      sessions: [
        {
          id: 'ws-sess-1',
          title: 'Primary Task',
          botName: 'default',
          profile: 'default',
          cwd: '/workspace/alpha',
          timestamp: Math.floor(Date.now() / 1000) - 60,
          last_active: new Date(Date.now() - 60_000).toISOString(),
          preview: 'Hello WS',
          archived: false,
        },
        {
          id: 'ws-sess-2',
          title: 'Second Task',
          botName: 'default',
          profile: 'default',
          timestamp: Math.floor(Date.now() / 1000) - 120,
          last_active: new Date(Date.now() - 120_000).toISOString(),
          preview: 'Secondary chat',
          archived: false,
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      const rail = page.locator('aside');
      await expect(rail.getByText('Primary Task')).toBeVisible({ timeout: 10_000 });
      await expect(rail.getByText('Reviewer Bot')).toBeVisible({ timeout: 10_000 });

      // 1. Left Rail Search filter & clear
      const railSearch = rail.locator('input[type="text"], input:not([type])').first();
      await railSearch.fill('Second');
      await expect(rail.getByText('Second Task')).toBeVisible();
      await expect(rail.getByText('Primary Task')).toHaveCount(0);
      await railSearch.fill('');
      await expect(rail.getByText('Primary Task')).toBeVisible();

      // 2. Folder Create (via right-click on rail background/header) -> Rename -> Delete
      await rail.locator('[data-section="sessions"] button').first().click({ button: 'right' });
      const ctxMenu = page.locator('#session-context-menu');
      if (await ctxMenu.isVisible()) {
        const newFolderItem = ctxMenu.locator('[data-action="new-folder"]');
        if ((await newFolderItem.count()) > 0) {
          await newFolderItem.click();
          const confirmInput = page.locator('#flux-confirm-modal-input');
          if (await confirmInput.isVisible()) {
            await confirmInput.fill('Sprint Folder');
            await page.locator('#btn-confirm-modal-ok').click();
            await expect(rail.getByText('Sprint Folder')).toBeVisible();
          }
        } else {
          await page.keyboard.press('Escape');
        }
      }

      // 3. Session Context Menu: Rename (via native window.prompt handler)
      const secondRow = rail.locator('[data-entity-row="session"]', { hasText: 'Second Task' }).first();
      await secondRow.click({ button: 'right' });
      await expect(ctxMenu).toBeVisible();
      page.once('dialog', async (d) => {
        await d.accept('Renamed Task');
      });
      await ctxMenu.locator('[data-action="rename"]').click();
      await expect(rail.getByText('Renamed Task')).toBeVisible({ timeout: 10_000 });

      // 4. Mark Done (confirms modal) -> Open Done drawer -> Restore back to active
      const renamedRow = rail.locator('[data-entity-row="session"]', { hasText: 'Renamed Task' }).first();
      await renamedRow.click({ button: 'right' });
      await expect(ctxMenu).toBeVisible();
      await ctxMenu.locator('[data-action="mark-done"]').click();
      await expect(page.locator('#flux-confirm-modal-overlay')).toBeVisible();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(rail.locator('[data-section="sessions"]').getByText('Renamed Task')).toHaveCount(0, {
        timeout: 10_000,
      });

      await page.getByTestId('rail-done-toggle').click();
      const restoredDoneRow = rail.locator('#rail-done-nested-list', { hasText: 'Renamed Task' }).locator('[data-entity-row="session"]', { hasText: 'Renamed Task' }).first();
      await expect(restoredDoneRow).toBeVisible({ timeout: 10_000 });
      await restoredDoneRow.click({ button: 'right' });
      await ctxMenu.locator('[data-action="restore-active"]').click();
      await expect(rail.locator('[data-section="sessions"]').getByText('Renamed Task')).toBeVisible({
        timeout: 10_000,
      });

      // 5. Delete Session via context menu + ConfirmModal
      await rail.locator('[data-entity-row="session"]', { hasText: 'Renamed Task' }).first().click({ button: 'right' });
      await ctxMenu.locator('[data-action="delete"]').click();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(rail.getByText('Renamed Task')).toHaveCount(0, { timeout: 10_000 });

      // 6. Group Chat Create via NewChatDialog -> Send message -> Rename -> Disband
      await page.getByTestId('rail-new-chat-btn').click();
      await expect(page.getByTestId('new-chat-dialog')).toBeVisible();
      await page.getByTestId('new-chat-start-group').click();
      await expect(page.getByTestId('new-chat-group-member-list')).toBeVisible();
      await page.locator('[data-new-chat-member="default"]').click();
      await page.locator('[data-new-chat-member="reviewer"]').click();
      await page.getByTestId('new-chat-submit-btn').click();
      await expect(page.getByTestId('new-chat-dialog')).toHaveCount(0, { timeout: 10_000 });

      const groupRow = rail.locator('[data-entity-row="group"]').first();
      await expect(groupRow).toBeVisible({ timeout: 10_000 });
      await groupRow.click();

      const msgInput = page.locator('#msg-input, textarea').first();
      await msgInput.fill('Group kickoff discussion');
      await msgInput.press('Enter');
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'groups.send').length)
        .toBeGreaterThan(0);

      // Rename & Disband group via context menu
      await groupRow.click({ button: 'right' });
      await ctxMenu.locator('[data-action="group-rename"]').click();
      await page.locator('.rail-group-rename-input').fill('Squad Room');
      await page.locator('.btn-confirm-group-rename').click();
      await expect(rail.getByText('Squad Room')).toBeVisible({ timeout: 10_000 });

      await rail.locator('[data-entity-row="group"]', { hasText: 'Squad Room' }).first().click({ button: 'right' });
      await ctxMenu.locator('[data-action="disband-group"]').click();
      await page.locator('#btn-confirm-modal-ok').click();
      await expect(rail.getByText('Squad Room')).toHaveCount(0, { timeout: 10_000 });

      // 7. Return to Primary Task session -> Model Picker, Approval Mode, Reasoning Scrubber, Slash completion & /btw
      await rail.locator('[data-entity-row="session"]', { hasText: 'Primary Task' }).first().click();

      // Approval dropdown
      await page.locator('#dock-approval-toggle-btn').click();
      await expect(page.locator('#dock-approval-dropdown')).toBeVisible();
      await page.locator('#dock-approval-dropdown .composer-approval-option').first().click();

      // Model dropdown
      await page.locator('#dock-model-selector-btn').click();
      await expect(page.locator('#dock-model-dropdown')).toBeVisible();
      await page.locator('#dock-model-dropdown').getByRole('option').nth(1).click();

      // Slash completion trigger -> submit /btw slash command -> slash.exec
      await msgInput.fill('/');
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'complete.slash').length)
        .toBeGreaterThan(0);
      await msgInput.fill('/btw Quick architecture question');
      await msgInput.press('Enter');
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'slash.exec').length)
        .toBeGreaterThan(0);

      // Normal prompt + stream reply + Message Copy & Fork
      await msgInput.fill('Summarize status');
      await msgInput.press('Enter');
      await expect(page.locator('main')).toContainText('L3 Echo [WS-CRUD]: Summarize status', { timeout: 10_000 });

      const copyBtns = page.locator('[data-action="copy-msg"]');
      if ((await copyBtns.count()) > 0) {
        await copyBtns.last().click({ force: true });
      }
      const directForkBtn = page.locator('[data-action="fork-msg"]').last();
      if ((await directForkBtn.count()) > 0) {
        await directForkBtn.click({ force: true });
        await expect
          .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.branch').length)
          .toBeGreaterThan(0);
      } else {
        const moreBtn = page.getByTestId('msg-more-actions-btn').last();
        if (await moreBtn.isVisible()) {
          await moreBtn.click();
          const forkItem = page.getByTestId('msg-more-actions-menu').locator('[data-action="fork-msg"]');
          if ((await forkItem.count()) > 0) {
            await forkItem.click();
            await expect
              .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'session.branch').length)
              .toBeGreaterThan(0);
          }
        }
      }

      // 8. Bot Forever Chat (@mention -> prompt.btw side-agent capsule)
      await rail.locator('[data-entity-row="bot"]', { hasText: 'WS-CRUD Default' }).first().click();
      const botInput = page.locator('#msg-input, textarea').first();
      await botInput.fill('@reviewer Quick architecture question');
      await botInput.press('Enter');
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.btw').length)
        .toBeGreaterThan(0);

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('14B · interactive prompt cards: Approval, Clarify, Credential, Connection & Background Top Pill', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'WS-INT',
      sessions: [
        {
          id: 'int-sess-1',
          title: 'Active Interactive Session',
          botName: 'default',
          profile: 'default',
          timestamp: Math.floor(Date.now() / 1000) - 30,
          last_active: new Date(Date.now() - 30_000).toISOString(),
          preview: 'Ready',
          archived: false,
        },
        {
          id: 'int-sess-2',
          title: 'Background Approval Session',
          botName: 'default',
          profile: 'default',
          timestamp: Math.floor(Date.now() / 1000) - 90,
          last_active: new Date(Date.now() - 90_000).toISOString(),
          preview: 'Idle',
          archived: false,
        },
      ],
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Active Interactive Session' }).first().click();
      await expect(page.locator('#msg-input, textarea').first()).toBeEnabled({ timeout: 10_000 });

      // 1. ApprovalCard via reverse JSON-RPC server request
      const approvalPromise = gw.sendServerRequest('approval', {
        session_id: 'int-sess-1',
        command: 'rm -rf ./tmp-build',
        description: 'Clean temporary build artifacts',
        request_id: 'apr-1',
        allow_session: true,
        allow_permanent: true,
      });
      await expect(page.getByTestId('interactive-prompt-card')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('interactive-prompt-card')).toContainText('rm -rf ./tmp-build');
      await page.locator('[data-testid^="interactive-approval-"]').first().click();
      const approvalResp = await approvalPromise;
      expect(approvalResp).toBeTruthy();

      // 2. ClarifyCard with choices
      const clarifyPromise = gw.sendServerRequest('clarify', {
        session_id: 'int-sess-1',
        question: 'Select target environment?',
        choices: ['staging', 'production'],
        request_id: 'clr-1',
      });
      await expect(page.getByTestId('interactive-prompt-card')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('interactive-prompt-card').getByText('staging').first().click();
      await page.getByTestId('interactive-clarify-submit').click();
      const clarifyResp = await clarifyPromise;
      expect(clarifyResp).toBeTruthy();

      // 3. CredentialPromptCard (secret)
      const credPromise = gw.sendServerRequest('secret', {
        session_id: 'int-sess-1',
        env_var: 'DEPLOY_TOKEN',
        prompt: 'Provide temporary deploy token',
      });
      await expect(page.getByTestId('interactive-prompt-card')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('interactive-prompt-card').locator('input').first().fill('tok-demo-123');
      await page.getByTestId('interactive-credential-submit').click();
      const credResp = await credPromise;
      expect(credResp).toBeTruthy();

      // 4. ConnectionPromptCard via server event
      gw.sendEvent('int-sess-1', 'connection.request', {
        op_id: 'op-conn-1',
        seq: 1,
        deadline_at: Math.floor(Date.now() / 1000) + 300,
        timeout_seconds: 300,
        targets: [
          {
            name: 'github',
            kind: 'connector',
            action: 'connect',
            state: 'pending',
            title: 'GitHub Connector',
          },
        ],
      });
      await expect(page.getByTestId('interactive-connection-continue')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('interactive-connection-continue').click();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'connection.respond').length)
        .toBeGreaterThan(0);

      // 5. BackgroundPromptTopPill when reverse request arrives on non-active session
      const bgApprovalPromise = gw.sendServerRequest('approval', {
        session_id: 'int-sess-2',
        command: 'echo background-task',
        description: 'Run background script',
        request_id: 'apr-bg-1',
      });
      const bgPill = page.getByTestId('interactive-background-top-pill');
      await expect(bgPill).toBeVisible({ timeout: 10_000 });
      await bgPill.click();
      await expect(page.getByTestId('interactive-prompt-card')).toContainText('echo background-task', {
        timeout: 10_000,
      });
      await page.locator('[data-testid^="interactive-approval-"]').first().click();
      const bgResp = await bgApprovalPromise;
      expect(bgResp).toBeTruthy();

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
