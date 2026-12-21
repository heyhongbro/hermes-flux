import { test, expect } from './harness/pw.mjs';
import { startEphemeralBrowserLive } from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
  closeSettingsDialog,
} from './harness/ui-helpers.mjs';

const REAL_GW_URL = (process.env.E2E_REAL_GATEWAY_URL || '').trim().replace(/\/+$/, '');
const REAL_GW_USER = process.env.E2E_REAL_GATEWAY_USER || 'admin';
const REAL_GW_PASSWORD = process.env.E2E_REAL_GATEWAY_PASSWORD || 'l3-real-pass';
const MOCK_OPENAI_URL = (process.env.E2E_MOCK_OPENAI_URL || '').trim().replace(/\/+$/, '');

// Safe, non-destructive argument fixtures for real Docker Hermes Gateway visible slash commands
const SLASH_COMMAND_ARGS = {
  '/btw': 'Quick architecture check',
  '/compress': '',
  '/compact': '',
  '/diff': '--stat',
  '/goal': 'status',
  '/subgoal': 'Check subgoal criterion',
  '/loop': 'status',
  '/plan': 'Outline two verification steps',
  '/review': 'Briefly review last message',
  '/refine': 'Summarize one lesson',
  '/init': 'Summarize workspace layout',
  '/learn': 'Short verification note',
  '/moa': '',
  '/blueprint': 'list',
  '/bp': 'list',
  '/insights': '7',
};

const HARD_ERROR_RE =
  /(?:命令执行失败|Command failed|Unknown command|Traceback \(most recent call last\)|AttributeError|TypeError|not a git repository|Session ID is mandatory|session not found)/i;
const EXECUTING_NOTICE_RE = /(?:正在执行|Executing\s+\/|正在压缩|Compressing)/i;

const UNIVERSAL_EXCLUDED_SAMPLE = new Set([
  '/mouse', '/density', '/logs', '/palette', '/skin', '/battery',
  '/clear', '/redraw', '/quit', '/exit', '/new', '/reset', '/help',
  '/status', '/model', '/yolo', '/approvals', '/reasoning', '/cron',
  '/agents', '/tasks', '/prompt', '/compose', '/rewind', '/handoff',
  '/backup', '/mcp', '/retry', '/compact', '/bp',
]);

let sharedWorkspaceProjName = null;

async function fetchMockStats() {
  const res = await fetch(`${MOCK_OPENAI_URL}/stats`);
  expect(res.status).toBe(200);
  return await res.json();
}

async function connectDesktopRealGateway(page, baseUrl) {
  await page.goto(`${baseUrl}/?reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('onboard-direct').click();
  await page.getByTestId('onboard-direct-host').fill(REAL_GW_URL);
  await page.getByTestId('onboard-direct-user').fill(REAL_GW_USER);
  await page.getByTestId('onboard-direct-pass').fill(REAL_GW_PASSWORD);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 25_000 });
  await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 20_000 });
}

async function connectMobileRealGateway(page, baseUrl) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/?shell=mobile&reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('onboard-mobile-tab-direct').click();
  await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
  await page.getByTestId('onboard-direct-host').fill(REAL_GW_URL);
  await page.getByTestId('onboard-direct-user').fill(REAL_GW_USER);
  await page.getByTestId('onboard-direct-pass').fill(REAL_GW_PASSWORD);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 25_000 });
  await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 20_000 });
}

async function createAndBindWorkspaceSessionDesktop(page, tag) {
  let resolvedProjName = sharedWorkspaceProjName || `Workspace ${tag}`;
  if (!sharedWorkspaceProjName) {
    await page.locator('#rail-open-settings-btn').click();
    const settingsDlg = page.getByTestId('settings-dialog');
    await expect(settingsDlg).toBeVisible({ timeout: 10_000 });
    await settingsDlg.locator('[data-settings-section="projects"]').click();
    await expect(page.getByTestId('settings-project-open-create-btn')).toBeVisible({ timeout: 10_000 });

    // Wait for projects list hydration so an existing /opt/data/workspace project is detected reliably
    const existingWorkspaceCard = settingsDlg
      .locator('[data-settings-project-id]', { hasText: '/opt/data/workspace' })
      .first();
    const alreadyExists = await existingWorkspaceCard
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false);

    if (alreadyExists) {
      const nameNode = existingWorkspaceCard.getByTestId('settings-project-name').first();
      const hasNameNode = (await nameNode.count()) > 0;
      if (hasNameNode) {
        const cleanName = ((await nameNode.textContent()) || '').trim();
        if (cleanName) resolvedProjName = cleanName;
      } else {
        const existingText = ((await existingWorkspaceCard.textContent()) || '').trim();
        const firstLine = existingText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
        if (firstLine) resolvedProjName = firstLine;
      }
    } else {
      await page.getByTestId('settings-project-open-create-btn').click();
      const createDlg = page.getByTestId('create-project-dialog');
      await expect(createDlg).toBeVisible();
      await page.locator('#settings-project-name').fill(resolvedProjName);
      await page.locator('#settings-project-path').fill('/opt/data/workspace');
      await createDlg.locator('button[type="submit"]').click();
      await expect(createDlg).toHaveCount(0, { timeout: 15_000 });
      await expect(settingsDlg.locator('[data-settings-project-id]', { hasText: resolvedProjName }).first()).toBeVisible({
        timeout: 15_000,
      });
    }
    sharedWorkspaceProjName = resolvedProjName;
    await closeSettingsDialog(page);
  }

  await page.getByTestId('rail-new-chat-btn').click();
  const newChatDlg = page.getByTestId('new-chat-dialog');
  await expect(newChatDlg).toBeVisible({ timeout: 10_000 });
  const projectTrigger = newChatDlg.locator('#new-chat-project-select');
  await expect(projectTrigger).toBeVisible({ timeout: 10_000 });
  await projectTrigger.click();
  // primitives/Select renders Radix MenuRadioItem (role="menuitemradio") on desktop
  const projOption = page.locator('[role="menuitemradio"]', { hasText: resolvedProjName }).first();
  await expect(projOption).toBeVisible({ timeout: 10_000 });
  await projOption.click();
  await newChatDlg.locator('[data-new-chat-bot="default"]').first().click();
  await expect(newChatDlg).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 15_000 });
}

const SLASH_TRACKED_METHODS = new Set([
  'slash.exec',
  'command.dispatch',
  'session.compress',
  'session.mutate',
  'prompt.btw',
]);

function attachSlashRpcTracker(page) {
  const inflight = new Map();
  let slashResponseCount = 0;
  let lastSlashError = null;
  page.on('websocket', (ws) => {
    ws.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return;
      try {
        const msg = JSON.parse(payload);
        if (msg && msg.id !== undefined && SLASH_TRACKED_METHODS.has(msg.method)) {
          inflight.set(String(msg.id), msg.method);
        }
      } catch {}
    });
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      try {
        const msg = JSON.parse(payload);
        if (msg && msg.id !== undefined && inflight.has(String(msg.id))) {
          const method = inflight.get(String(msg.id));
          inflight.delete(String(msg.id));
          slashResponseCount += 1;
          if (!msg.error) {
            lastSlashError = null;
          } else {
            // Intermediate fallback-triggering errors (4001 on slash.exec, -32601 on legacy session.compress/prompt.btw)
            // are cleared automatically if the subsequent fallback RPC succeeds.
            lastSlashError = `${method}: ${String(msg.error.message || JSON.stringify(msg.error))}`;
          }
        }
      } catch {}
    });
  });
  return {
    getSlashResponseCount: () => slashResponseCount,
    getInflightCount: () => inflight.size,
    getLastSlashError: () => lastSlashError,
    resetLastError: () => {
      lastSlashError = null;
    },
  };
}

async function orderSlashCommands(commands) {
  // Run synchronous/read/prompt commands first; run background-spawning commands (/refine, /review) LAST
  // so async delegation completion callbacks never make the session busy mid-loop.
  const priority = new Map([
    ['/usage', 1],
    ['/diff', 2],
    ['/billing', 3],
    ['/insights', 4],
    ['/verbose', 5],
    ['/loop', 6],
    ['/goal', 7],
    ['/blueprint', 8],
    ['/compress', 9],
    ['/btw', 10],
    ['/moa', 11],
    ['/plan', 12],
    ['/learn', 13],
    ['/init', 14],
    ['/refine', 98],
    ['/review', 99],
  ]);
  return [...commands].sort((a, b) => (priority.get(a) ?? 50) - (priority.get(b) ?? 50));
}

async function waitTurnIdleDesktop(page) {
  await expect(page.locator('#dock-send-btn')).toBeVisible({ timeout: 45_000 });
}

async function waitTurnIdleMobile(page) {
  await expect(page.locator('.m-composer__send-btn--stop')).toHaveCount(0, { timeout: 45_000 });
}

async function assertButtonsInsideMobileViewport(page, container) {
  const buttons = container.locator('button:visible');
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const box = await buttons.nth(i).boundingBox();
    expect(box, `Mobile button #${i} should have non-null boundingBox`).toBeTruthy();
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(391);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(845);
  }
}

test.describe('L3 05c · Real Upstream Hermes Gateway Composer (Slash/Skill/@File) & Approvals (Desktop + Mobile)', () => {
  let live;

  test.beforeAll(async () => {
    if (!REAL_GW_URL) {
      throw new Error(
        'E2E_REAL_GATEWAY_URL must be set to run 05c-real-hermes-gateway-composer-and-approvals.spec.mjs (never silently skip).',
      );
    }
    if (!MOCK_OPENAI_URL) {
      throw new Error(
        'E2E_MOCK_OPENAI_URL must be set to run 05c-real-hermes-gateway-composer-and-approvals.spec.mjs (never silently skip).',
      );
    }
    live = await startEphemeralBrowserLive();
  });

  test.afterAll(async () => {
    await live?.close();
  });

  test('TC-REAL-01 · Desktop: every visible slash command in real Gateway menu executes cleanly + alias & /compress', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const guard = attachPageErrorGuard(page);
    const rpcTracker = attachSlashRpcTracker(page);
    const tag = `D-SL-${Date.now().toString().slice(-5)}`;

    try {
      await connectDesktopRealGateway(page, live.baseUrl);
      await createAndBindWorkspaceSessionDesktop(page, tag);

      const input = page.locator('#dock-prompt-input');
      // Warm-up real turn so /retry, /compress, /review have conversation history
      await input.fill(`Warmup turn ${tag}`);
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_E2E_OK: Warmup turn ${tag}`, {
        timeout: 45_000,
      });
      await waitTurnIdleDesktop(page);

      // Trigger `/` popper and extract EVERY visible non-skill slash command from real Docker Hermes Gateway
      await input.fill('/');
      const popper = page.locator('.composer-slash-popper');
      await expect(popper).toBeVisible({ timeout: 15_000 });

      const visibleCommands = await popper.locator('.slash-item-option[data-is-skill="false"]').evaluateAll((rows) =>
        Array.from(new Set(rows.map((r) => String(r.getAttribute('data-command') || '').trim()).filter(Boolean))),
      );
      expect(visibleCommands.length).toBeGreaterThanOrEqual(5);
      for (const excluded of UNIVERSAL_EXCLUDED_SAMPLE) {
        expect(visibleCommands, `Excluded TUI command ${excluded} leaked into Desktop slash menu`).not.toContain(excluded);
      }
      expect(visibleCommands).toContain('/compress');
      expect(visibleCommands).toContain('/btw');
      expect(visibleCommands).toContain('/diff');
      expect(visibleCommands).toContain('/usage');

      // Verify clicking an option creates a badge and removing via x / Backspace works
      await popper.locator('.slash-item-option[data-command="/usage"]').first().click();
      const cmdBadge = page.locator('.composer-badge-command');
      await expect(cmdBadge).toBeVisible();
      await expect(cmdBadge).toContainText('/usage');
      await cmdBadge.locator('[data-action="remove-badge"]').click();
      await expect(cmdBadge).toHaveCount(0);

      // Execute EVERY visible slash command against the REAL Docker Hermes Gateway (collect full matrix before asserting)
      const ordered = await orderSlashCommands(visibleCommands);
      const desktopFailures = [];
      for (const cmd of ordered) {
        await waitTurnIdleDesktop(page);
        const closeBtn = page.locator('#dock-notice-close');
        if (await closeBtn.isVisible().catch(() => false)) {
          await closeBtn.click();
        }
        const beforeStats = await fetchMockStats();
        const beforeSlashResps = rpcTracker.getSlashResponseCount();
        rpcTracker.resetLastError();
        const arg = SLASH_COMMAND_ARGS[cmd] ?? '';
        const fullCmd = arg ? `${cmd} ${arg}` : cmd;

        await input.fill(fullCmd);
        await input.press('Escape');
        await page.locator('#dock-send-btn').click();

        // Wait until real WS slash/compress/btw RPC response arrives AND executing/streaming completes
        await expect
          .poll(
            async () => {
              if (rpcTracker.getSlashResponseCount() <= beforeSlashResps || rpcTracker.getInflightCount() > 0) {
                return 'rpc-inflight';
              }
              const notice = ((await page.locator('#dock-notice').textContent().catch(() => '')) || '').trim();
              const isStopVisible = await page.locator('#dock-stop-btn').isVisible().catch(() => false);
              if (isStopVisible) return 'streaming';
              if (notice && EXECUTING_NOTICE_RE.test(notice)) return 'executing';
              const curVal = await input.inputValue();
              const curStats = await fetchMockStats();
              if (curStats.chatCompletionsCount > beforeStats.chatCompletionsCount) return 'sent';
              if (curVal.trim().length > 0 && curVal.trim() !== fullCmd) return 'prefilled';
              return 'settled';
            },
            { timeout: 60_000, message: `Slash command "${fullCmd}" did not settle` },
          )
          .not.toMatch(/^(?:rpc-inflight|executing|streaming)$/);

        const rpcErr = rpcTracker.getLastSlashError();
        const settledNotice = ((await page.locator('#dock-notice').textContent().catch(() => '')) || '').trim();
        console.log(`[TC-REAL-01] ${fullCmd} => rpcErr=${rpcErr ?? 'null'} notice=${JSON.stringify(settledNotice.slice(0, 120))}`);
        const hardNoticeErr = HARD_ERROR_RE.test(settledNotice);
        // For /btw canonical fallback, slash.exec(4001) + prompt.btw(-32601) degrade cleanly to send (no hard notice error)
        const isExpectedBtwSendFallback =
          cmd === '/btw' && !hardNoticeErr && typeof rpcErr === 'string' && /prompt\.btw:.*unknown method/i.test(rpcErr);
        if ((rpcErr && !isExpectedBtwSendFallback) || hardNoticeErr) {
          desktopFailures.push({ cmd: fullCmd, rpcErr, settledNotice });
        }

        // If prefilled, assert send button is unlocked then clear input for next command
        const curVal = await input.inputValue();
        if (curVal.trim().length > 0) {
          await expect(page.locator('#dock-send-btn')).toBeEnabled();
          await input.fill('');
        }
        await waitTurnIdleDesktop(page);
      }
      expect(desktopFailures, `Desktop real-gateway slash failures: ${JSON.stringify(desktopFailures, null, 2)}`).toEqual([]);

      // Verify /compact alias normalization AND direct /compress execution
      for (const compressCmd of ['/compact', '/compress']) {
        await waitTurnIdleDesktop(page);
        const closeBtn = page.locator('#dock-notice-close');
        if (await closeBtn.isVisible().catch(() => false)) {
          await closeBtn.click();
        }
        const beforeResps = rpcTracker.getSlashResponseCount();
        rpcTracker.resetLastError();
        await input.fill(compressCmd);
        await input.press('Escape');
        await page.locator('#dock-send-btn').click();
        await expect
          .poll(
            async () => {
              if (rpcTracker.getSlashResponseCount() <= beforeResps || rpcTracker.getInflightCount() > 0) {
                return 'rpc-inflight';
              }
              const notice = ((await page.locator('#dock-notice').textContent().catch(() => '')) || '').trim();
              if (notice && EXECUTING_NOTICE_RE.test(notice)) return 'executing';
              return notice || 'settled';
            },
            { timeout: 60_000, message: `${compressCmd} did not settle` },
          )
          .not.toMatch(/^(?:rpc-inflight|executing)$/);
        expect(rpcTracker.getLastSlashError(), `Real gateway RPC error for "${compressCmd}"`).toBeNull();
        const compNotice = ((await page.locator('#dock-notice').textContent().catch(() => '')) || '').trim();
        expect(compNotice).not.toMatch(HARD_ERROR_RE);
      }

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('TC-REAL-02 · Desktop: real slash skill (command.dispatch) & real @file mentions', async ({ page }) => {
    test.setTimeout(180_000);
    const guard = attachPageErrorGuard(page);
    const tag = `D-SK-${Date.now().toString().slice(-5)}`;

    try {
      await connectDesktopRealGateway(page, live.baseUrl);
      await createAndBindWorkspaceSessionDesktop(page, tag);

      const input = page.locator('#dock-prompt-input');

      // 1. Real Slash Skill discovery, selection, badge, and execution via command.dispatch -> LLM
      const beforeSkillStats = await fetchMockStats();
      await input.fill('/e2e-echo');
      const slashPopper = page.locator('.composer-slash-popper');
      await expect(slashPopper).toBeVisible({ timeout: 15_000 });
      const skillOpt = slashPopper.locator('.slash-item-option[data-command="/e2e-echo-skill"][data-is-skill="true"]').first();
      await expect(skillOpt).toBeVisible({ timeout: 10_000 });
      await skillOpt.click();

      const skillBadge = page.locator('.composer-badge-pill--skill');
      await expect(skillBadge).toBeVisible();
      await expect(skillBadge).toContainText('e2e-echo-skill');

      await input.fill(`desktop-skill-arg-${tag}`);
      await page.locator('#dock-send-btn').click();
      await expect
        .poll(async () => (await fetchMockStats()).chatCompletionsCount, { timeout: 45_000 })
        .toBeGreaterThan(beforeSkillStats.chatCompletionsCount);
      await waitTurnIdleDesktop(page);

      const afterSkillStats = await fetchMockStats();
      const skillEvidence = afterSkillStats.recentPrompts
        .slice(-4)
        .map((r) => `${r.prompt}\n${r.allText}`)
        .join('\n');
      expect(skillEvidence).toContain('SKILL_MARKER_E2E_ECHO_9421');
      expect(skillEvidence).toContain(`desktop-skill-arg-${tag}`);

      // 2. Real @file mention: root Markdown file + nested @src/ file + verify full prompt reached Mock OpenAI
      const beforeFileStats = await fetchMockStats();
      await input.fill('@README');
      const mentionPopper = page.locator('.composer-mention-popper');
      await expect(mentionPopper).toBeVisible({ timeout: 15_000 });
      const readmeOpt = mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'README-e2e.md' }).first();
      await expect(readmeOpt).toBeVisible({ timeout: 10_000 });
      await readmeOpt.click();
      await expect(page.locator('.composer-badge-pill--file', { hasText: 'README-e2e.md' })).toBeVisible();

      await input.fill('@src/');
      await expect(mentionPopper).toBeVisible({ timeout: 15_000 });
      await expect(mentionPopper.locator('.mention-item-option[data-type="agent"]')).toHaveCount(0);
      const alphaOpt = mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'alpha-notes.txt' }).first();
      await expect(alphaOpt).toBeVisible({ timeout: 10_000 });
      await alphaOpt.click();

      const alphaBadge = page.locator('.composer-badge-pill--file', { hasText: 'alpha-notes.txt' });
      await expect(alphaBadge).toBeVisible();
      await expect(alphaBadge).toHaveAttribute('title', /src\/alpha-notes\.txt/);

      await input.fill(`inspect both files ${tag}`);
      await page.locator('#dock-send-btn').click();
      await expect
        .poll(async () => (await fetchMockStats()).chatCompletionsCount, { timeout: 45_000 })
        .toBeGreaterThan(beforeFileStats.chatCompletionsCount);
      await waitTurnIdleDesktop(page);

      const afterFileStats = await fetchMockStats();
      expect(afterFileStats.lastFullPrompt).toContain('README-e2e.md');
      expect(afterFileStats.lastFullPrompt).toContain('alpha-notes.txt');

      // 3. Hand-typed @README-e2e.md without clicking popper
      const beforeDirectStats = await fetchMockStats();
      await input.fill(`@README-e2e.md direct-check-${tag}`);
      await page.locator('#dock-send-btn').click();
      await expect
        .poll(async () => (await fetchMockStats()).chatCompletionsCount, { timeout: 45_000 })
        .toBeGreaterThan(beforeDirectStats.chatCompletionsCount);
      await waitTurnIdleDesktop(page);
      expect((await fetchMockStats()).lastFullPrompt).toContain('README-e2e.md');

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('TC-REAL-03 · Desktop: real Hermes Gateway dangerous-command ApprovalCard (Deny, Once, and YOLO Off)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const guard = attachPageErrorGuard(page);
    const runId = Date.now().toString().slice(-5);

    try {
      await connectDesktopRealGateway(page, live.baseUrl);
      const input = page.locator('#dock-prompt-input');

      // 1. Switch approval mode to manual via real UI dropdown
      await page.locator('#dock-approval-toggle-btn').click();
      const dropdown = page.locator('#dock-approval-dropdown');
      await expect(dropdown).toBeVisible();
      const manualOpt = dropdown.locator('.composer-approval-option[data-mode="manual"]');
      await manualOpt.click();
      await expect(dropdown).toBeHidden();

      // Re-open briefly to verify aria-checked persisted, then close via Escape
      await page.locator('#dock-approval-toggle-btn').click();
      await expect(manualOpt).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Escape');
      await expect(dropdown).toBeHidden();

      // 2. Real Deny flow
      const denyNonce = `D1_${runId}`;
      await input.fill(`[TRIGGER_APPROVAL_DENY:${denyNonce}] Run dangerous cleanup`);
      await page.locator('#dock-send-btn').click();

      const card = page.getByTestId('interactive-prompt-card');
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText('rm -rf /tmp/hermes-e2e-approval-sentinel');
      await expect(page.getByTestId('interactive-approval-deny')).toBeVisible();
      await expect(page.getByTestId('interactive-approval-once')).toBeVisible();

      await page.getByTestId('interactive-approval-deny').click();
      await expect(card).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_APPROVAL_RESULT: DENIED_${denyNonce}`, {
        timeout: 45_000,
      });
      await waitTurnIdleDesktop(page);

      // 3. Real Approve Once flow (container executes real terminal command and echoes nonce)
      const onceNonce = `D2_${runId}`;
      await input.fill(`[TRIGGER_APPROVAL_ONCE:${onceNonce}] Run dangerous cleanup`);
      await page.locator('#dock-send-btn').click();

      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText(`APPROVAL_RAN_${onceNonce}`);
      await page.getByTestId('interactive-approval-once').click();
      await expect(card).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_APPROVAL_RESULT: EXECUTED_${onceNonce}`, {
        timeout: 45_000,
      });
      await waitTurnIdleDesktop(page);

      // 4. Real YOLO (off) control: card must NEVER appear during execution
      await page.locator('#dock-approval-toggle-btn').click();
      await dropdown.locator('.composer-approval-option[data-mode="off"]').click();
      await expect(dropdown).toBeHidden();

      await page.evaluate(() => {
        window.__e2eApprovalObserved = 0;
        const obs = new MutationObserver(() => {
          if (document.querySelector('[data-testid="interactive-prompt-card"]')) {
            window.__e2eApprovalObserved += 1;
          }
        });
        obs.observe(document.body, { childList: true, subtree: true });
        window.__e2eApprovalObserver = obs;
      });

      const offNonce = `D3_${runId}`;
      await input.fill(`[TRIGGER_APPROVAL_OFF:${offNonce}] Run dangerous cleanup yolo`);
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_APPROVAL_RESULT: EXECUTED_${offNonce}`, {
        timeout: 45_000,
      });
      await waitTurnIdleDesktop(page);

      const observedCount = await page.evaluate(() => {
        window.__e2eApprovalObserver?.disconnect();
        return window.__e2eApprovalObserved || 0;
      });
      expect(observedCount).toBe(0);

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      // Always restore smart approval mode for subsequent tests sharing container
      try {
        const btn = page.locator('#dock-approval-toggle-btn');
        if (await btn.isVisible().catch(() => false)) {
          await btn.click();
          const smartOpt = page.locator('#dock-approval-dropdown .composer-approval-option[data-mode="smart"]');
          if (await smartOpt.isVisible().catch(() => false)) {
            await smartOpt.click();
          }
        }
      } catch {}
      guard.dispose();
    }
  });

  test('TC-REAL-04 · Mobile 390x844: every visible slash command, real slash skill, and real @file mentions', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const guard = attachPageErrorGuard(page);
    const rpcTracker = attachSlashRpcTracker(page);
    const tag = `M-CMP-${Date.now().toString().slice(-5)}`;

    try {
      await connectMobileRealGateway(page, live.baseUrl);
      await assertNoHorizontalOverflow(page);

      // Create a fresh normal Mobile session explicitly bound to the /opt/data/workspace project via MobileNewChatSheet
      await page.getByTestId('mobile-new-chat-trigger').click();
      const newChatSheet = page.getByTestId('mobile-new-chat-sheet');
      await expect(newChatSheet).toBeVisible({ timeout: 10_000 });
      const projChip = page.getByTestId('mobile-newchat-project-chip');
      await expect(projChip).toBeVisible({ timeout: 10_000 });
      await projChip.click();
      const projPicker = page.getByTestId('mobile-newchat-project-picker');
      await expect(projPicker).toBeVisible({ timeout: 10_000 });
      const workspaceOpt = projPicker.locator('.m-sheet-option', { hasText: '/opt/data/workspace' }).first();
      await expect(workspaceOpt).toBeVisible({ timeout: 10_000 });
      await workspaceOpt.click();
      await expect(projPicker).toHaveCount(0, { timeout: 10_000 });

      const newChatInput = newChatSheet.locator('.m-newchat__composer-wrap textarea').first();
      await newChatInput.click();
      await newChatInput.fill(`Mobile warmup ${tag}`);
      await newChatSheet.locator('.m-newchat__composer-wrap .m-composer__toolbar .m-composer__send-btn').first().click();
      await expect(newChatSheet).toHaveCount(0, { timeout: 15_000 });

      const input = page.locator('#mobile-stage-prompt-input');
      await expect(input).toBeVisible({ timeout: 15_000 });
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_E2E_OK: Mobile warmup ${tag}`, {
        timeout: 45_000,
      });
      await waitTurnIdleMobile(page);

      const sendBtn = page.locator('.m-composer__toolbar .m-composer__send-btn:not(.m-composer__send-btn--stop)').first();

      // 1. Mobile `/` popper -> verify viewport geometry & extract EVERY visible non-skill command
      await input.click();
      await input.fill('/');
      const slashPopper = page.locator('.composer-slash-popper');
      await expect(slashPopper).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);
      const popperBox = await slashPopper.boundingBox();
      expect(popperBox).toBeTruthy();
      expect(popperBox.x).toBeGreaterThanOrEqual(0);
      expect(popperBox.x + popperBox.width).toBeLessThanOrEqual(391);

      const visibleCommands = await slashPopper.locator('.slash-item-option[data-is-skill="false"]').evaluateAll((rows) =>
        Array.from(new Set(rows.map((r) => String(r.getAttribute('data-command') || '').trim()).filter(Boolean))),
      );
      expect(visibleCommands.length).toBeGreaterThanOrEqual(5);
      for (const excluded of UNIVERSAL_EXCLUDED_SAMPLE) {
        expect(visibleCommands, `Excluded TUI command ${excluded} leaked into Mobile slash menu`).not.toContain(excluded);
      }

      // Tap selection -> badge -> remove
      await slashPopper.locator('.slash-item-option[data-command="/usage"]').first().click();
      await expect(page.locator('.composer-badge-command')).toContainText('/usage');
      await page.locator('.composer-badge-command [data-action="remove-badge"]').click();
      await expect(page.locator('.composer-badge-command')).toHaveCount(0);

      // Execute EVERY visible slash command on Mobile against REAL Docker Hermes Gateway (collect full matrix before asserting)
      const ordered = await orderSlashCommands(visibleCommands);
      const mobileFailures = [];
      for (const cmd of ordered) {
        await waitTurnIdleMobile(page);
        const beforeStats = await fetchMockStats();
        const beforeSlashResps = rpcTracker.getSlashResponseCount();
        rpcTracker.resetLastError();
        const arg = SLASH_COMMAND_ARGS[cmd] ?? '';
        const fullCmd = arg ? `${cmd} ${arg}` : cmd;

        await input.click();
        await input.fill(fullCmd);
        await expect(sendBtn).toBeEnabled();
        await sendBtn.click();

        await expect
          .poll(
            async () => {
              if (rpcTracker.getSlashResponseCount() <= beforeSlashResps || rpcTracker.getInflightCount() > 0) {
                return 'rpc-inflight';
              }
              const notice = ((await page.locator('.m-stage__notice').textContent().catch(() => '')) || '').trim();
              const isStopVisible = (await page.locator('.m-composer__send-btn--stop').count()) > 0;
              if (isStopVisible) return 'streaming';
              if (notice && EXECUTING_NOTICE_RE.test(notice)) return 'executing';
              const curVal = await input.inputValue();
              const curStats = await fetchMockStats();
              if (curStats.chatCompletionsCount > beforeStats.chatCompletionsCount) return 'sent';
              if (curVal.trim().length > 0 && curVal.trim() !== fullCmd) return 'prefilled';
              return 'settled';
            },
            { timeout: 60_000, message: `Mobile slash command "${fullCmd}" did not settle` },
          )
          .not.toMatch(/^(?:rpc-inflight|executing|streaming)$/);

        const rpcErr = rpcTracker.getLastSlashError();
        const settledNotice = ((await page.locator('.m-stage__notice').textContent().catch(() => '')) || '').trim();
        console.log(`[TC-REAL-04] ${fullCmd} => rpcErr=${rpcErr ?? 'null'} notice=${JSON.stringify(settledNotice.slice(0, 120))}`);
        const hardNoticeErr = HARD_ERROR_RE.test(settledNotice);
        const isExpectedBtwSendFallback =
          cmd === '/btw' && !hardNoticeErr && typeof rpcErr === 'string' && /prompt\.btw:.*unknown method/i.test(rpcErr);
        if ((rpcErr && !isExpectedBtwSendFallback) || hardNoticeErr) {
          mobileFailures.push({ cmd: fullCmd, rpcErr, settledNotice });
        }

        const curVal = await input.inputValue();
        if (curVal.trim().length > 0) {
          await input.fill('');
        }
        await waitTurnIdleMobile(page);
      }
      expect(mobileFailures, `Mobile real-gateway slash failures: ${JSON.stringify(mobileFailures, null, 2)}`).toEqual([]);

      // Verify /compact alias AND direct /compress on Mobile
      for (const compressCmd of ['/compact', '/compress']) {
        const beforeResps = rpcTracker.getSlashResponseCount();
        rpcTracker.resetLastError();
        await input.click();
        await input.fill(compressCmd);
        await expect(sendBtn).toBeEnabled();
        await sendBtn.click();
        await expect
          .poll(
            async () => {
              if (rpcTracker.getSlashResponseCount() <= beforeResps || rpcTracker.getInflightCount() > 0) {
                return 'rpc-inflight';
              }
              const notice = ((await page.locator('.m-stage__notice').textContent().catch(() => '')) || '').trim();
              if (notice && EXECUTING_NOTICE_RE.test(notice)) return 'executing';
              return notice || 'settled';
            },
            { timeout: 60_000, message: `Mobile ${compressCmd} did not settle` },
          )
          .not.toMatch(/^(?:rpc-inflight|executing)$/);
        expect(rpcTracker.getLastSlashError(), `Mobile RPC error for "${compressCmd}"`).toBeNull();
        const compNotice = ((await page.locator('.m-stage__notice').textContent().catch(() => '')) || '').trim();
        expect(compNotice).not.toMatch(HARD_ERROR_RE);
      }

      // 2. Mobile real slash skill execution
      const beforeSkillStats = await fetchMockStats();
      await input.click();
      await input.fill('/e2e-echo');
      await expect(slashPopper).toBeVisible({ timeout: 15_000 });
      await slashPopper.locator('.slash-item-option[data-command="/e2e-echo-skill"][data-is-skill="true"]').first().click();
      await expect(page.locator('.composer-badge-pill--skill')).toContainText('e2e-echo-skill');
      await input.fill(`mobile-skill-arg-${tag}`);
      await sendBtn.click();
      await expect
        .poll(async () => (await fetchMockStats()).chatCompletionsCount, { timeout: 45_000 })
        .toBeGreaterThan(beforeSkillStats.chatCompletionsCount);
      await waitTurnIdleMobile(page);

      const afterSkillStats = await fetchMockStats();
      const mobileSkillEvidence = afterSkillStats.recentPrompts
        .slice(-4)
        .map((r) => `${r.prompt}\n${r.allText}`)
        .join('\n');
      expect(mobileSkillEvidence).toContain('SKILL_MARKER_E2E_ECHO_9421');
      expect(mobileSkillEvidence).toContain(`mobile-skill-arg-${tag}`);

      // 3. Mobile real @file mentions (README-e2e.md + @src/ alpha-notes.txt)
      const beforeFileStats = await fetchMockStats();
      await input.click();
      await input.fill('@README');
      const mentionPopper = page.locator('.composer-mention-popper');
      await expect(mentionPopper).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);
      await mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'README-e2e.md' }).first().click();
      await expect(page.locator('.composer-badge-pill--file', { hasText: 'README-e2e.md' })).toBeVisible();

      await input.fill('@src/');
      await expect(mentionPopper).toBeVisible({ timeout: 15_000 });
      await mentionPopper.locator('.mention-item-option[data-type="file"]', { hasText: 'alpha-notes.txt' }).first().click();
      await expect(page.locator('.composer-badge-pill--file', { hasText: 'alpha-notes.txt' })).toBeVisible();

      await input.fill(`mobile file check ${tag}`);
      await sendBtn.click();
      await expect
        .poll(async () => (await fetchMockStats()).chatCompletionsCount, { timeout: 45_000 })
        .toBeGreaterThan(beforeFileStats.chatCompletionsCount);
      await waitTurnIdleMobile(page);

      const afterFileStats = await fetchMockStats();
      expect(afterFileStats.lastFullPrompt).toContain('README-e2e.md');
      expect(afterFileStats.lastFullPrompt).toContain('alpha-notes.txt');

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('TC-REAL-05 · Mobile 390x844: real Hermes Gateway dangerous-command ApprovalCard (Deny, Once, YOLO Off) + geometry', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const guard = attachPageErrorGuard(page);
    const runId = Date.now().toString().slice(-5);

    try {
      await connectMobileRealGateway(page, live.baseUrl);
      const firstRow = page.locator('[data-kind="session"], [data-kind="bot"]').first();
      await expect(firstRow).toBeVisible({ timeout: 15_000 });
      await firstRow.click();

      const input = page.locator('#mobile-stage-prompt-input');
      await expect(input).toBeVisible({ timeout: 15_000 });
      await expect(input).toBeEnabled({ timeout: 15_000 });
      const sendBtn = page.locator('.m-composer__toolbar .m-composer__send-btn').first();

      // 1. Switch approval mode to manual via MobileApprovalModeSheet
      await input.click();
      await page.getByTestId('mobile-composer-approval-pill').click();
      const sheet = page.getByTestId('mobile-approval-picker-sheet');
      await expect(sheet).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page);
      await sheet.locator('[data-approval-mode="manual"]').click();
      await expect(sheet).toHaveCount(0, { timeout: 10_000 });

      // 2. Real Deny flow on Mobile
      const denyNonce = `M1_${runId}`;
      await input.click();
      await input.fill(`[TRIGGER_APPROVAL_DENY:${denyNonce}] mobile danger deny`);
      await sendBtn.click();

      const card = page.getByTestId('interactive-prompt-card');
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toHaveAttribute('data-surface', 'mobile-dock');
      await expect(card).toHaveAttribute('data-gesture-ignore', 'pan-x');
      await expect(card).toHaveClass(/\bm-no-swipe\b/);
      await expect(card).toContainText('rm -rf /tmp/hermes-e2e-approval-sentinel');
      await assertNoHorizontalOverflow(page);
      await assertButtonsInsideMobileViewport(page, card);

      await page.getByTestId('interactive-approval-deny').click();
      await expect(card).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_APPROVAL_RESULT: DENIED_${denyNonce}`, {
        timeout: 45_000,
      });
      await waitTurnIdleMobile(page);

      // 3. Real Approve Once flow on Mobile
      const onceNonce = `M2_${runId}`;
      await input.click();
      await input.fill(`[TRIGGER_APPROVAL_ONCE:${onceNonce}] mobile danger approve`);
      await sendBtn.click();

      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText(`APPROVAL_RAN_${onceNonce}`);
      await assertButtonsInsideMobileViewport(page, card);
      await page.getByTestId('interactive-approval-once').click();
      await expect(card).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_APPROVAL_RESULT: EXECUTED_${onceNonce}`, {
        timeout: 45_000,
      });
      await waitTurnIdleMobile(page);

      // 4. Real YOLO (off) control on Mobile
      await input.click();
      await page.getByTestId('mobile-composer-approval-pill').click();
      await expect(sheet).toBeVisible();
      await sheet.locator('[data-approval-mode="off"]').click();
      await expect(sheet).toHaveCount(0);

      await page.evaluate(() => {
        window.__e2eMobApprovalObserved = 0;
        const obs = new MutationObserver(() => {
          if (document.querySelector('[data-testid="interactive-prompt-card"]')) {
            window.__e2eMobApprovalObserved += 1;
          }
        });
        obs.observe(document.body, { childList: true, subtree: true });
        window.__e2eMobApprovalObserver = obs;
      });

      const offNonce = `M3_${runId}`;
      await input.click();
      await input.fill(`[TRIGGER_APPROVAL_OFF:${offNonce}] mobile yolo`);
      await sendBtn.click();
      await expect(page.locator('#conversation-stream')).toContainText(`REAL_GW_APPROVAL_RESULT: EXECUTED_${offNonce}`, {
        timeout: 45_000,
      });
      await waitTurnIdleMobile(page);

      const mobObserved = await page.evaluate(() => {
        window.__e2eMobApprovalObserver?.disconnect();
        return window.__e2eMobApprovalObserved || 0;
      });
      expect(mobObserved).toBe(0);

      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      // Always restore smart mode on Mobile container
      try {
        const mobInput = page.locator('#mobile-stage-prompt-input');
        if (await mobInput.isVisible().catch(() => false)) {
          await mobInput.click();
          const pill = page.getByTestId('mobile-composer-approval-pill');
          if (await pill.isVisible().catch(() => false)) {
            await pill.click();
            const smartOpt = page.getByTestId('mobile-approval-mode-sheet').locator('[data-approval-mode="smart"]');
            if (await smartOpt.isVisible().catch(() => false)) {
              await smartOpt.click();
            }
          }
        }
      } catch {}
      guard.dispose();
    }
  });
});
