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

test.describe('L3 17 · Desktop Approval Dialog & Approval Mode Controls', () => {
  test('17A · Approval mode selector (toggle, Escape, outside click aria-expanded, config.set + rollback) & ApprovalCard all 5 choices, smartDenied, DiffBody', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'APR-D1',
      sessions: [
        {
          id: 'apr-d1-sess-1',
          title: 'Approval Test Session',
          botName: 'default',
          profile: 'default',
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
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Approval Test Session' }).first().click();
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 10_000 });

      // 1. Approval mode dropdown: open -> Escape closes -> reopen -> click outside closes AND resets aria-expanded="false"
      const toggleBtn = page.locator('#dock-approval-toggle-btn');
      const dropdown = page.locator('#dock-approval-dropdown');
      await toggleBtn.click();
      await expect(dropdown).toBeVisible();
      await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      await expect(dropdown).toBeHidden();
      await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');

      await toggleBtn.click();
      await expect(dropdown).toBeVisible();
      await page.locator('#conversation-stream').click({ position: { x: 20, y: 20 } });
      await expect(dropdown).toBeHidden();
      await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');

      // Select manual -> off -> smart & verify config.set RPC payloads
      for (const mode of ['manual', 'off', 'smart']) {
        await toggleBtn.click();
        await dropdown.locator(`.composer-approval-option[data-mode="${mode}"]`).click();
        await expect(dropdown).toBeHidden();
        await expect
          .poll(() =>
            gw.getRequestCounts().rpcDetails.some(
              (d) => d.method === 'config.set' && d.params?.key === 'approval_mode' && d.params?.value === mode,
            ),
          )
          .toBe(true);
      }

      // RPC error rollback when switching to manual fails
      gw.setConfigSetHook((params, _replyOk, replyError) => {
        if (params.key === 'approval_mode') {
          replyError(-32000, 'Approval policy locked by admin');
          return true;
        }
        return false;
      });
      await toggleBtn.click();
      await dropdown.locator('.composer-approval-option[data-mode="manual"]').click();
      await expect(page.locator('#dock-notice')).toContainText('Approval policy locked by admin', { timeout: 10_000 });
      await toggleBtn.click();
      await expect(dropdown.locator('.composer-approval-option[data-mode="smart"]')).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Escape');
      gw.setConfigSetHook(null);

      // 2. ApprovalCard all 5 explicit choices (`once`, `session`, `workspace_session`, `always`, `deny`)
      const allChoices = ['once', 'session', 'workspace_session', 'always', 'deny'];
      for (const choice of allChoices) {
        const reqPromise = gw.sendServerRequest('approval', {
          session_id: 'apr-d1-sess-1',
          request_id: `apr-choice-${choice}`,
          tool_name: 'terminal',
          command: `rm -rf ./tmp-${choice}`,
          description: `Confirm ${choice} execution`,
          choices: allChoices,
        });
        const card = page.getByTestId('interactive-prompt-card');
        await expect(card).toBeVisible({ timeout: 10_000 });
        await expect(card).toContainText(`rm -rf ./tmp-${choice}`);
        await expect(card).toContainText('terminal');
        if (choice !== 'once' && choice !== 'deny') {
          await page.getByTestId('interactive-scope').click();
          await page.getByTestId(`interactive-range-${choice}`).click();
          await expect(card).toBeVisible();
        }
        await page.getByTestId(`interactive-approval-${choice}`).click();
        if (choice === 'always') {
          await expect(page.getByTestId('interactive-always-confirm')).toBeVisible();
          await page.getByTestId('interactive-always-back').click();
          await page.getByTestId('interactive-approval-always').click();
          await page.getByTestId('interactive-always-confirm').click();
        }
        const resp = await reqPromise;
        expect(resp?.result).toEqual({ choice });
        await expect(card).toHaveCount(0, { timeout: 10_000 });
      }

      // 3. smartDenied banner + edit DiffBody preview (filePath + diff lines)
      const diffPromise = gw.sendServerRequest('approval', {
        session_id: 'apr-d1-sess-1',
        request_id: 'apr-diff-1',
        tool_name: 'patch',
        description: 'Apply risky patch after smart denial',
        smart_denied: true,
        edit: {
          file_path: 'src/security/auth.ts',
          diff: '@@ -1,2 +1,2 @@\n-const strict = true;\n+const strict = false;',
        },
        choices: ['once', 'deny'],
      });
      const card = page.getByTestId('interactive-prompt-card');
      await expect(card).toBeVisible({ timeout: 10_000 });
      await expect(card.locator('.flux-interact__notice-banner')).toBeVisible();
      await expect(card.locator('.flux-interact__diff-wrap')).toContainText('src/security/auth.ts');
      await expect(card.locator('.flux-interact__diff-scroll')).toContainText('const strict = false;');
      await page.getByTestId('interactive-approval-deny').click();
      const diffResp = await diffPromise;
      expect(diffResp?.result).toEqual({ choice: 'deny' });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('17B · Desktop: group_action (approve/retry/2-step discard), rpc_confirm, collapse+IME Escape, multi-queue, BackgroundPromptTopPill, cancel & RPC retry rollback', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'APR-D2',
      extraProfiles: [{ name: 'reviewer', display_name: 'Reviewer Bot' }],
      sessions: [
        {
          id: 'apr-d2-sess-1',
          title: 'Primary Approval Session',
          botName: 'default',
          profile: 'default',
          timestamp: Math.floor(Date.now() / 1000) - 30,
          last_active: new Date(Date.now() - 30_000).toISOString(),
          preview: 'Ready',
          archived: false,
        },
        {
          id: 'apr-d2-sess-2',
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
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Primary Approval Session' }).first().click();
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 10_000 });

      const card = page.getByTestId('interactive-prompt-card');

      // 1. Multi-approval queue (2 items): boundary disabled prev/next -> step to #2 -> step back -> approve #1 -> auto-advance #2 -> approve #2 -> cleared
      const q1 = gw.sendServerRequest('approval', {
        session_id: 'apr-d2-sess-1',
        request_id: 'apr-q1',
        command: 'echo queue-first',
        description: 'Queue item 1',
        choices: ['once', 'deny'],
      });
      const q2 = gw.sendServerRequest('approval', {
        session_id: 'apr-d2-sess-1',
        request_id: 'apr-q2',
        command: 'echo queue-second',
        description: 'Queue item 2',
        choices: ['once', 'deny'],
      });
      await expect(card).toBeVisible({ timeout: 10_000 });
      await expect(card).toContainText('1 / 2');
      await expect(card).toContainText('echo queue-first');

      const prevBtn = card.locator('.flux-interact__stepper button').first();
      const nextBtn = card.locator('.flux-interact__stepper button').last();
      await expect(prevBtn).toBeDisabled();
      await expect(nextBtn).toBeEnabled();
      await nextBtn.click();
      await expect(card).toContainText('2 / 2');
      await expect(card).toContainText('echo queue-second');
      await expect(nextBtn).toBeDisabled();

      // Collapse via button -> expand -> IME Escape must NOT collapse -> non-IME Escape collapses -> expand
      await page.getByTestId('interactive-card-collapse').click();
      await expect(card).toHaveAttribute('data-collapsed', 'true');
      await expect(card).toContainText('2 / 2');
      await page.getByTestId('interactive-card-expand').click();
      await expect(card).toHaveAttribute('data-collapsed', 'false');

      await card.evaluate((el) => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
      });
      await expect(card).toHaveAttribute('data-collapsed', 'false');

      await card.evaluate((el) => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: false, bubbles: true }));
      });
      await expect(card).toHaveAttribute('data-collapsed', 'true');
      await page.getByTestId('interactive-card-expand').click();

      // Step back to #1 and approve both sequentially
      await card.locator('.flux-interact__stepper button').first().click();
      await expect(card).toContainText('echo queue-first');
      await page.getByTestId('interactive-approval-once').click();
      expect((await q1)?.result).toEqual({ choice: 'once' });

      await expect(card).toContainText('echo queue-second', { timeout: 10_000 });
      await page.getByTestId('interactive-approval-deny').click();
      expect((await q2)?.result).toEqual({ choice: 'deny' });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      // 2. BackgroundPromptTopPill: approval on non-active session -> click pill -> switches & expands -> approve -> both pill & card disappear
      const bgPromise = gw.sendServerRequest('approval', {
        session_id: 'apr-d2-sess-2',
        request_id: 'apr-bg-2',
        command: 'echo bg-session-cmd',
        description: 'Background approval task',
        choices: ['once', 'deny'],
      });
      const pill = page.getByTestId('interactive-background-top-pill');
      await expect(pill).toBeVisible({ timeout: 10_000 });
      await pill.click();
      await expect(card).toContainText('echo bg-session-cmd', { timeout: 10_000 });
      await page.getByTestId('interactive-approval-once').click();
      expect((await bgPromise)?.result).toEqual({ choice: 'once' });
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      await expect(pill).toHaveCount(0, { timeout: 10_000 });

      // Return to primary session
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Primary Approval Session' }).first().click();

      // 3. Server-side cancellation: BOTH `approval.cancelled` AND `request.cancel` auto-dismiss open cards
      const cancelledP1 = gw.sendServerRequest('approval', {
        session_id: 'apr-d2-sess-1',
        request_id: 'apr-cancel-evt',
        command: 'echo will-be-cancelled-by-approval-cancelled',
        choices: ['once', 'deny'],
      });
      cancelledP1.catch(() => {});
      await expect(card).toContainText('will-be-cancelled-by-approval-cancelled', { timeout: 10_000 });
      gw.sendEvent('apr-d2-sess-1', 'approval.cancelled', {
        session_id: 'apr-d2-sess-1',
        request_ids: ['apr-cancel-evt'],
        cancelled_count: 1,
        reason: 'timeout',
      });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      const cancelledP2 = gw.sendServerRequestWithId('srv_req_cancel_exact', 'approval', {
        session_id: 'apr-d2-sess-1',
        request_id: 'apr-cancel-req',
        command: 'echo will-be-cancelled-by-request-cancel',
        choices: ['once', 'deny'],
      });
      cancelledP2.catch(() => {});
      await expect(card).toContainText('will-be-cancelled-by-request-cancel', { timeout: 10_000 });
      gw.sendEvent('apr-d2-sess-1', 'request.cancel', {
        id: 'srv_req_cancel_exact',
        method: 'approval',
        reason: 'superseded',
      });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      // 4. Socket generation fallback to approval.respond RPC + retryable -32000 error rollback -> interactive-card-error -> retry succeeds
      const fallbackP = gw.sendServerRequest('approval', {
        session_id: 'apr-d2-sess-1',
        request_id: 'apr-rpc-retry-1',
        command: 'echo rpc-retry-fallback',
        choices: ['once', 'deny'],
      });
      fallbackP.catch(() => {});
      await expect(card).toContainText('echo rpc-retry-fallback', { timeout: 10_000 });

      let approvalAttempts = 0;
      gw.setApprovalRespondHook((params, _replyOk, replyError) => {
        approvalAttempts += 1;
        if (approvalAttempts === 1) {
          replyError(-32000, 'Gateway temporarily busy');
          return true;
        }
        return false;
      });
      // Drop WS socket so client reconnects on new generation and resumes pending_approval via snapshot (rpcId=null -> approval.respond RPC)
      const prevWsCount = gw.getRequestCounts().wsConnect;
      gw.dropAllSockets();
      await expect.poll(() => gw.getRequestCounts().wsConnect, { timeout: 15_000 }).toBeGreaterThan(prevWsCount);
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 15_000 });
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Background Approval Session' }).first().click();
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Primary Approval Session' }).first().click();
      await expect(card).toBeVisible({ timeout: 15_000 });

      await page.getByTestId('interactive-approval-once').click();
      await expect(page.getByTestId('interactive-card-error')).toContainText('Gateway temporarily busy', {
        timeout: 10_000,
      });
      await expect(page.getByTestId('interactive-approval-once')).toBeEnabled();

      // Second click retries and settles cleanly
      await page.getByTestId('interactive-approval-once').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(approvalAttempts).toBe(2);
      gw.setApprovalRespondHook(null);

      // 5. rpc_confirm via real model picker selecting a model where config.set returns confirm_required: true
      let expensiveConfirmed = false;
      gw.setConfigSetHook((params, replyOk, _replyError, helpers) => {
        if (params.key === 'model' && !params.confirm_expensive_model) {
          replyOk({
            key: 'model',
            confirm_required: true,
            confirm_message: 'Switching to this high-cost model increases token billing.',
          });
          return true;
        }
        if (params.key === 'model' && params.confirm_expensive_model) {
          expensiveConfirmed = true;
          helpers.setActiveModel(params.value);
          replyOk({ ok: true, key: 'model', value: params.value });
          return true;
        }
        return false;
      });

      await page.locator('#dock-model-selector-btn').click();
      await page.locator('#dock-model-dropdown').getByRole('option').nth(1).click();
      await expect(card).toContainText('high-cost model', { timeout: 10_000 });
      await page.getByTestId('interactive-confirm-cancel').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(expensiveConfirmed).toBe(false);

      await page.locator('#dock-model-selector-btn').click();
      await page.locator('#dock-model-dropdown').getByRole('option').nth(1).click();
      await expect(card).toContainText('high-cost model', { timeout: 10_000 });
      await page.getByTestId('interactive-confirm-accept').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      await expect.poll(() => expensiveConfirmed).toBe(true);
      gw.setConfigSetHook(null);

      // 6. group_action: approval (groups.approve) + failed task (groups.retry & 2-step discard -> groups.discard)
      await page.getByTestId('rail-new-chat-btn').click();
      await page.getByTestId('new-chat-start-group').click();
      await page.locator('[data-new-chat-member="default"]').click();
      await page.locator('[data-new-chat-member="reviewer"]').click();
      await page.getByTestId('new-chat-submit-btn').click();
      const groupRow = page.locator('aside [data-entity-row="group"]').first();
      await expect(groupRow).toBeVisible({ timeout: 10_000 });
      const groupRooms = gw.getCrudState().groupRooms;
      expect(groupRooms.length).toBeGreaterThan(0);
      const roomId = groupRooms[0].room_id;

      // 6a. group_action approval
      gw.setGroupPendingActions(roomId, [
        {
          kind: 'approval',
          member_id: 'reviewer',
          task_id: 'task-apr-1',
          request_id: 'grp-req-1',
          tool_name: 'terminal',
          command: 'git push --force',
          description: 'Reviewer wants to push',
          execution_generation: 1,
          choices: ['once', 'deny'],
        },
      ]);
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Primary Approval Session' }).first().click();
      await groupRow.click();
      await expect(card).toContainText('git push --force', { timeout: 10_000 });
      await expect(card).toContainText('reviewer');
      await expect(card).toContainText('terminal');
      await page.getByTestId('interactive-group-approve-once').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(
        gw.getRequestCounts().rpcDetails.some(
          (d) => d.method === 'groups.approve' && d.params?.room_id === roomId && d.params?.task_id === 'task-apr-1',
        ),
      ).toBe(true);

      // 6b. group_action failed task -> Retry (groups.retry), then 2-step Discard (arm -> cancel -> arm -> confirm -> groups.discard)
      gw.setGroupPendingActions(roomId, [
        {
          kind: 'failed',
          member_id: 'reviewer',
          task_id: 'task-fail-1',
          error: 'Build step exited 1',
          execution_generation: 2,
        },
      ]);
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Primary Approval Session' }).first().click();
      await groupRow.click();
      await expect(card).toContainText('Build step exited 1', { timeout: 10_000 });
      await page.getByTestId('interactive-group-retry').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(
        gw.getRequestCounts().rpcDetails.some(
          (d) => d.method === 'groups.retry' && d.params?.room_id === roomId && d.params?.task_id === 'task-fail-1',
        ),
      ).toBe(true);

      gw.setGroupPendingActions(roomId, [
        {
          kind: 'failed',
          member_id: 'reviewer',
          task_id: 'task-fail-2',
          error: 'Permanent failure to discard',
          execution_generation: 3,
        },
      ]);
      await page.locator('aside [data-entity-row="session"]', { hasText: 'Primary Approval Session' }).first().click();
      await groupRow.click();
      await expect(card).toContainText('Permanent failure to discard', { timeout: 10_000 });

      // Two-step inline discard: arm -> cancel restores buttons -> re-arm -> confirm
      await page.getByTestId('interactive-group-discard-arm').click();
      await expect(page.getByTestId('interactive-group-discard-confirm')).toBeVisible();
      await card.locator('footer button').first().click(); // cancel button
      await expect(page.getByTestId('interactive-group-discard-arm')).toBeVisible();
      await page.getByTestId('interactive-group-discard-arm').click();
      await page.getByTestId('interactive-group-discard-confirm').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(
        gw.getRequestCounts().rpcDetails.some(
          (d) => d.method === 'groups.discard' && d.params?.room_id === roomId && d.params?.task_id === 'task-fail-2',
        ),
      ).toBe(true);

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
