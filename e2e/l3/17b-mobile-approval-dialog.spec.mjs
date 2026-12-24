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

async function assertCardButtonsInMobileViewport(page, card) {
  // Wait for 260ms horizontal .m-shell__track slide transition to finish before measuring viewport geometry
  await expect
    .poll(async () => Math.abs((await page.locator('.m-stage').boundingBox())?.x ?? 999), { timeout: 5_000 })
    .toBeLessThanOrEqual(1);
  await assertNoHorizontalOverflow(page);
  await expect(card).toHaveAttribute('data-surface', 'mobile-dock');
  await expect(card).toHaveAttribute('data-gesture-ignore', 'pan-x');
  await expect(card).toHaveClass(/\bm-no-swipe\b/);
  const buttons = card.locator('button:visible');
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const box = await buttons.nth(i).boundingBox();
    expect(box, `Mobile card button #${i} must have boundingBox`).toBeTruthy();
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(391);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(845);
  }
}

test.describe('L3 17b · Mobile 390x844 Approval Dialog & Approval Mode Sheet', () => {
  test('17bA · Mobile ApprovalModeSheet (3 modes, dismiss, back event, rollback) & ApprovalCard all 5 choices, smartDenied, DiffBody + viewport geometry', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'APR-M1',
      sessions: [
        {
          id: 'apr-m1-sess-1',
          title: 'Mobile Approval Chat',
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
      await connectMobileDirect(page, live.baseUrl, gw);
      await page.locator('[data-kind="session"]', { hasText: 'Mobile Approval Chat' }).first().click();

      const input = page.locator('#mobile-stage-prompt-input');
      await expect(input).toBeVisible({ timeout: 10_000 });
      await input.click();

      // 1. MobileApprovalModeSheet open -> dismiss via hermes-mobile-back without changing mode
      await page.getByTestId('mobile-composer-approval-pill').click();
      const sheet = page.getByTestId('mobile-approval-picker-sheet');
      await expect(sheet).toBeVisible({ timeout: 10_000 });
      await expect(sheet.locator('[data-approval-mode="smart"]')).toHaveAttribute('data-active', 'true');
      await assertNoHorizontalOverflow(page);
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await expect(sheet).toHaveCount(0, { timeout: 10_000 });

      // Switch across manual -> off -> smart
      for (const mode of ['manual', 'off', 'smart']) {
        await input.click();
        await page.getByTestId('mobile-composer-approval-pill').click();
        await expect(sheet).toBeVisible();
        await sheet.locator(`[data-approval-mode="${mode}"]`).click();
        await expect(sheet).toHaveCount(0, { timeout: 10_000 });
        await expect
          .poll(() =>
            gw.getRequestCounts().rpcDetails.some(
              (d) => d.method === 'config.set' && d.params?.key === 'approval_mode' && d.params?.value === mode,
            ),
          )
          .toBe(true);
      }

      // RPC error rollback on Mobile
      gw.setConfigSetHook((params, _replyOk, replyError) => {
        if (params.key === 'approval_mode') {
          replyError(-32000, 'Mobile approval policy rejected');
          return true;
        }
        return false;
      });
      await input.click();
      await page.getByTestId('mobile-composer-approval-pill').click();
      await sheet.locator('[data-approval-mode="manual"]').click();
      await expect(page.locator('.m-stage__notice')).toContainText('Mobile approval policy rejected', { timeout: 10_000 });
      await input.click();
      await page.getByTestId('mobile-composer-approval-pill').click();
      await expect(sheet.locator('[data-approval-mode="smart"]')).toHaveAttribute('data-active', 'true');
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      gw.setConfigSetHook(null);

      // 2. Mobile ApprovalCard: all 5 choices + viewport button geometry assertions
      const allChoices = ['once', 'session', 'workspace_session', 'always', 'deny'];
      const card = page.getByTestId('interactive-prompt-card');
      for (const choice of allChoices) {
        const reqPromise = gw.sendServerRequest('approval', {
          session_id: 'apr-m1-sess-1',
          request_id: `mob-apr-${choice}`,
          tool_name: 'terminal',
          command: `rm -rf ./mob-${choice}`,
          description: `Mobile confirm ${choice}`,
          choices: allChoices,
        });
        await expect(card).toBeVisible({ timeout: 10_000 });
        await assertCardButtonsInMobileViewport(page, card);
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

      // 3. smartDenied banner + edit DiffBody preview on Mobile
      const diffPromise = gw.sendServerRequest('approval', {
        session_id: 'apr-m1-sess-1',
        request_id: 'mob-apr-diff',
        tool_name: 'patch',
        description: 'Mobile smart denied file edit',
        smart_denied: true,
        edit: {
          file_path: 'packages/mobile/config.ts',
          diff: '@@ -1,2 +1,2 @@\n-export const safe = true;\n+export const safe = false;',
        },
        choices: ['once', 'deny'],
      });
      await expect(card).toBeVisible({ timeout: 10_000 });
      await expect(card.locator('.flux-interact__notice-banner')).toBeVisible();
      await expect(card.locator('.flux-interact__diff-wrap')).toContainText('packages/mobile/config.ts');
      await assertCardButtonsInMobileViewport(page, card);
      await page.getByTestId('interactive-approval-deny').click();
      expect((await diffPromise)?.result).toEqual({ choice: 'deny' });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });

  test('17bB · Mobile: multi-queue, collapse+hermes-mobile-back, BackgroundPromptTopPill & Home waiting banner, cancel, RPC retry rollback, rpc_confirm & group_action', async ({
    page,
  }) => {
    const gw = await createEphemeralGateway({
      tag: 'APR-M2',
      extraProfiles: [{ name: 'reviewer', display_name: 'Reviewer Bot' }],
      sessions: [
        {
          id: 'apr-m2-sess-1',
          title: 'Mobile Primary Approval',
          botName: 'default',
          profile: 'default',
          timestamp: Math.floor(Date.now() / 1000) - 30,
          last_active: new Date(Date.now() - 30_000).toISOString(),
          preview: 'Ready',
          archived: false,
        },
        {
          id: 'apr-m2-sess-2',
          title: 'Mobile Background Approval',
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
      await connectMobileDirect(page, live.baseUrl, gw);
      await page.locator('[data-kind="session"]', { hasText: 'Mobile Primary Approval' }).first().click();
      await expect(page.locator('#conversation-stream')).toContainText('Initial reply from APR-M2', { timeout: 10_000 });

      const card = page.getByTestId('interactive-prompt-card');

      // 1. Multi-queue (1/2) + hermes-mobile-back collapse + IME Escape guard + sequential consumption
      const q1 = gw.sendServerRequest('approval', {
        session_id: 'apr-m2-sess-1',
        request_id: 'mob-q1',
        command: 'echo mob-first',
        choices: ['once', 'deny'],
      });
      const q2 = gw.sendServerRequest('approval', {
        session_id: 'apr-m2-sess-1',
        request_id: 'mob-q2',
        command: 'echo mob-second',
        choices: ['once', 'deny'],
      });
      await expect(card).toContainText('1 / 2', { timeout: 10_000 });
      await assertCardButtonsInMobileViewport(page, card);

      // IME Escape guard (isComposing: true must NOT collapse expanded card)
      await page.evaluate(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
      });
      await expect(card).toHaveAttribute('data-collapsed', 'false');

      // hermes-mobile-back collapses expanded card
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await expect(card).toHaveAttribute('data-collapsed', 'true');
      await assertNoHorizontalOverflow(page);
      await page.getByTestId('interactive-card-expand').click();
      await expect(card).toHaveAttribute('data-collapsed', 'false');

      // Approve #1 -> auto-advance to #2 -> approve #2 -> cleared
      await page.getByTestId('interactive-approval-once').click();
      expect((await q1)?.result).toEqual({ choice: 'once' });
      await expect(card).toContainText('echo mob-second', { timeout: 10_000 });
      await page.getByTestId('interactive-approval-deny').click();
      expect((await q2)?.result).toEqual({ choice: 'deny' });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      // 2. BackgroundPromptTopPill on Mobile Stage -> tap -> switches to background session & expands -> approve -> both clear
      const bgStageP = gw.sendServerRequest('approval', {
        session_id: 'apr-m2-sess-2',
        request_id: 'mob-bg-stage',
        command: 'echo mob-bg-stage',
        choices: ['once', 'deny'],
      });
      const topPill = page.getByTestId('interactive-background-top-pill');
      await expect(topPill).toBeVisible({ timeout: 10_000 });
      await topPill.click();
      await expect(card).toContainText('echo mob-bg-stage', { timeout: 10_000 });
      await page.getByTestId('interactive-approval-once').click();
      expect((await bgStageP)?.result).toEqual({ choice: 'once' });
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      await expect(topPill).toHaveCount(0, { timeout: 10_000 });

      // 3. Server cancel (`approval.cancelled` + `request.cancel`)
      const c1 = gw.sendServerRequest('approval', {
        session_id: 'apr-m2-sess-2',
        request_id: 'mob-c1',
        command: 'echo mob-cancel-1',
        choices: ['once', 'deny'],
      });
      c1.catch(() => {});
      await expect(card).toContainText('echo mob-cancel-1', { timeout: 10_000 });
      gw.sendEvent('apr-m2-sess-2', 'approval.cancelled', {
        session_id: 'apr-m2-sess-2',
        request_ids: ['mob-c1'],
        cancelled_count: 1,
      });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      const c2 = gw.sendServerRequestWithId('mob_req_cancel_exact', 'approval', {
        session_id: 'apr-m2-sess-2',
        request_id: 'mob-c2',
        command: 'echo mob-cancel-2',
        choices: ['once', 'deny'],
      });
      c2.catch(() => {});
      await expect(card).toContainText('echo mob-cancel-2', { timeout: 10_000 });
      gw.sendEvent('apr-m2-sess-2', 'request.cancel', {
        id: 'mob_req_cancel_exact',
        method: 'approval',
        reason: 'cancelled',
      });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      // 4. Socket reconnect fallback to approval.respond RPC + retryable -32000 error -> interactive-card-error -> retry succeeds
      const retryP = gw.sendServerRequest('approval', {
        session_id: 'apr-m2-sess-2',
        request_id: 'mob-rpc-retry',
        command: 'echo mob-rpc-retry',
        choices: ['once', 'deny'],
      });
      retryP.catch(() => {});
      await expect(card).toContainText('echo mob-rpc-retry', { timeout: 10_000 });

      let attempts = 0;
      gw.setApprovalRespondHook((_params, _replyOk, replyError) => {
        attempts += 1;
        if (attempts === 1) {
          replyError(-32000, 'Mobile transient RPC error');
          return true;
        }
        return false;
      });
      const prevCaps = gw.getRequestCounts().rpcCalls.filter((m) => m === 'client.capabilities').length;
      gw.dropAllSockets();
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.filter((m) => m === 'client.capabilities').length, { timeout: 15_000 })
        .toBeGreaterThan(prevCaps);
      await expect(page.locator('#mobile-stage-prompt-input')).toBeEnabled({ timeout: 15_000 });
      // First hermes-mobile-back collapses open ApprovalCard if expanded; second returns to Home
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      const shellEl = page.getByTestId('mobile-workspace-shell');
      if ((await shellEl.getAttribute('data-active-pane')) !== 'home') {
        await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      }
      await expect(shellEl).toHaveAttribute('data-active-pane', 'home', { timeout: 10_000 });
      await page.locator('[data-kind="session"]', { hasText: 'Mobile Primary Approval' }).first().click();
      await expect(shellEl).toHaveAttribute('data-active-pane', 'stage', { timeout: 10_000 });
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await expect(shellEl).toHaveAttribute('data-active-pane', 'home', { timeout: 10_000 });
      await page.locator('[data-kind="session"]', { hasText: 'Mobile Background Approval' }).first().click();
      await expect(shellEl).toHaveAttribute('data-active-pane', 'stage', { timeout: 10_000 });
      await expect(card).toBeVisible({ timeout: 15_000 });
      if ((await card.getAttribute('data-collapsed')) === 'true') {
        await page.getByTestId('interactive-card-expand').click();
      }
      await expect(card).toHaveAttribute('data-collapsed', 'false', { timeout: 5_000 });

      await page.getByTestId('interactive-approval-once').click();
      await expect(page.getByTestId('interactive-card-error')).toContainText('Mobile transient RPC error', {
        timeout: 10_000,
      });
      await page.getByTestId('interactive-approval-once').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(attempts).toBe(2);
      gw.setApprovalRespondHook(null);

      // 5. rpc_confirm via MobileModelPickerSheet expensive model switch
      let mobExpensiveOk = false;
      gw.setConfigSetHook((params, replyOk, _replyError, helpers) => {
        if (params.key === 'model' && !params.confirm_expensive_model) {
          replyOk({
            key: 'model',
            confirm_required: true,
            confirm_message: 'Mobile high-cost model confirmation.',
          });
          return true;
        }
        if (params.key === 'model' && params.confirm_expensive_model) {
          mobExpensiveOk = true;
          helpers.setActiveModel(params.value);
          replyOk({ ok: true, key: 'model', value: params.value });
          return true;
        }
        return false;
      });
      const input = page.locator('#mobile-stage-prompt-input');
      await input.click();
      await page.getByTestId('mobile-composer-model-pill').click();
      const modelSheet = page.getByTestId('mobile-model-picker-sheet');
      await expect(modelSheet).toBeVisible();
      await modelSheet.locator('.m-sheet-option[data-active="false"]').first().click();
      await expect(card).toContainText('Mobile high-cost model confirmation', { timeout: 10_000 });
      await assertCardButtonsInMobileViewport(page, card);
      // Cancel first -> dismissed without confirming expensive switch
      await page.getByTestId('interactive-confirm-cancel').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(mobExpensiveOk).toBe(false);

      // Re-trigger -> accept confirms expensive model switch
      await input.click();
      await page.getByTestId('mobile-composer-model-pill').click();
      await expect(modelSheet).toBeVisible();
      await modelSheet.locator('.m-sheet-option[data-active="false"]').first().click();
      await expect(card).toContainText('Mobile high-cost model confirmation', { timeout: 10_000 });
      await page.getByTestId('interactive-confirm-accept').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      await expect.poll(() => mobExpensiveOk).toBe(true);
      gw.setConfigSetHook(null);

      // 6. Navigate to Mobile Home -> receive background approval -> tap mobile-home-waiting-banner -> slides to stage & expands
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await expect(page.getByTestId('mobile-workspace-shell')).toHaveAttribute('data-active-pane', 'home', {
        timeout: 10_000,
      });
      const homeWaitP = gw.sendServerRequest('approval', {
        session_id: 'apr-m2-sess-1',
        request_id: 'mob-home-wait',
        command: 'echo from-home-banner',
        choices: ['once', 'deny'],
      });
      const homeBanner = page.getByTestId('mobile-home-waiting-banner');
      await expect(homeBanner).toBeVisible({ timeout: 10_000 });
      await homeBanner.click();
      await expect(page.getByTestId('mobile-workspace-shell')).toHaveAttribute('data-active-pane', 'stage', {
        timeout: 10_000,
      });
      await expect(card).toContainText('echo from-home-banner', { timeout: 10_000 });
      await page.getByTestId('interactive-approval-once').click();
      expect((await homeWaitP)?.result).toEqual({ choice: 'once' });
      await expect(card).toHaveCount(0, { timeout: 10_000 });

      // 7. Mobile Group Room: approval button hidden + group_action approval & 2-step discard
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await expect(page.getByTestId('mobile-workspace-shell')).toHaveAttribute('data-active-pane', 'home', {
        timeout: 10_000,
      });
      await page.getByTestId('mobile-new-chat-trigger').click();
      const newChatSheet = page.getByTestId('mobile-new-chat-sheet');
      await expect(newChatSheet).toBeVisible({ timeout: 10_000 });
      await newChatSheet.locator('.m-target-pill').click();
      await page.getByTestId('mobile-newchat-start-group').click();
      await page.getByTestId('mobile-confirm-group-members').click();
      const newChatArea = newChatSheet.locator('.m-newchat__composer-wrap textarea').first();
      await newChatArea.click();
      await newChatArea.fill('Group approval setup');
      await newChatSheet.locator('.m-newchat__composer-wrap .m-composer__toolbar .m-composer__send-btn').first().click();
      await expect(newChatSheet).toHaveCount(0, { timeout: 15_000 });

      // Approval mode pill is hidden in group rooms on Mobile
      await input.click();
      await expect(page.getByTestId('mobile-composer-approval-pill')).toHaveCount(0);

      const groupRooms = gw.getCrudState().groupRooms;
      expect(groupRooms.length).toBeGreaterThan(0);
      const roomId = groupRooms[0].room_id;
      gw.setGroupPendingActions(roomId, [
        {
          kind: 'approval',
          member_id: 'reviewer',
          task_id: 'mob-grp-apr-1',
          request_id: 'mob-grp-req-1',
          tool_name: 'terminal',
          command: 'npm publish --dry-run',
          execution_generation: 1,
          choices: ['once', 'deny'],
        },
      ]);
      // Re-enter group from home to trigger immediate groups.state reconcile
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await page.locator('[data-kind="group"]').first().click();
      await expect(card).toContainText('npm publish --dry-run', { timeout: 10_000 });
      await assertCardButtonsInMobileViewport(page, card);
      await page.getByTestId('interactive-group-approve-once').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(
        gw.getRequestCounts().rpcDetails.some(
          (d) => d.method === 'groups.approve' && d.params?.room_id === roomId && d.params?.task_id === 'mob-grp-apr-1',
        ),
      ).toBe(true);

      // Group failed task -> Retry (groups.retry), then 2-step inline discard (arm -> cancel -> arm -> confirm -> groups.discard)
      gw.setGroupPendingActions(roomId, [
        {
          kind: 'failed',
          member_id: 'reviewer',
          task_id: 'mob-grp-retry-1',
          error: 'Mobile group retryable task',
          execution_generation: 2,
        },
      ]);
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await page.locator('[data-kind="group"]').first().click();
      await expect(card).toContainText('Mobile group retryable task', { timeout: 10_000 });
      await page.getByTestId('interactive-group-retry').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(
        gw.getRequestCounts().rpcDetails.some(
          (d) => d.method === 'groups.retry' && d.params?.room_id === roomId && d.params?.task_id === 'mob-grp-retry-1',
        ),
      ).toBe(true);

      gw.setGroupPendingActions(roomId, [
        {
          kind: 'failed',
          member_id: 'reviewer',
          task_id: 'mob-grp-fail-1',
          error: 'Mobile group failed task',
          execution_generation: 3,
        },
      ]);
      await page.evaluate(() => window.dispatchEvent(new Event('hermes-mobile-back')));
      await page.locator('[data-kind="group"]').first().click();
      await expect(card).toContainText('Mobile group failed task', { timeout: 10_000 });
      await page.getByTestId('interactive-group-discard-arm').click();
      await expect(page.getByTestId('interactive-group-discard-confirm')).toBeVisible();
      await card.locator('footer button').first().click(); // cancel restores arm button
      await expect(page.getByTestId('interactive-group-discard-arm')).toBeVisible();
      await page.getByTestId('interactive-group-discard-arm').click();
      await page.getByTestId('interactive-group-discard-confirm').click();
      await expect(card).toHaveCount(0, { timeout: 10_000 });
      expect(
        gw.getRequestCounts().rpcDetails.some(
          (d) => d.method === 'groups.discard' && d.params?.room_id === roomId && d.params?.task_id === 'mob-grp-fail-1',
        ),
      ).toBe(true);

      guard.assertClean();
    } finally {
      await gw.close();
      await live.close();
    }
  });
});
