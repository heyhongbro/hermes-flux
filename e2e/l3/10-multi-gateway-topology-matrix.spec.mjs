import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  PNG_BLUE_B64,
  PNG_RED_B64,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { startMultiRelayE2EStack } from './harness/relay-e2e-stack.mjs';
import {
  addLocalGatewayInSettings,
  attachPageErrorGuard,
  closeSettingsDialog,
  connectFirstDirectGateway,
  openDesktopGatewaySettings,
} from './harness/ui-helpers.mjs';

function buildSideFixture(side, prefix) {
  const isAlpha = side === 'A';
  const tag = `${prefix}${isAlpha ? 'Alpha' : 'Beta'}`;
  const slug = `${prefix.toLowerCase()}-${isAlpha ? 'alpha' : 'beta'}`;
  const cwd = `/workspace/${slug}`;
  const nowSec = Math.floor(Date.now() / 1000);
  const botId = isAlpha ? 'alpha-analyst' : 'beta-coder';
  const botDisplayName = isAlpha ? 'Alpha Analyst' : 'Beta Coder';
  const fileRootName = isAlpha ? 'alpha-report.md' : 'beta-notes.md';
  const dirName = isAlpha ? 'alpha-dir' : 'beta-dir';
  const nestedName = isAlpha ? 'alpha-nested.ts' : 'beta-nested.ts';
  const fileMarker = isAlpha ? `Verified Alpha File Content [${tag}]` : `Verified Beta File Content [${tag}]`;
  const cronJobId = isAlpha ? 'alpha-cron-1' : 'beta-cron-1';
  const cronJobName = isAlpha ? 'Alpha Morning Brief' : 'Beta Nightly Audit';
  const projectName = isAlpha ? 'Alpha Project Workspace' : 'Beta Project Workspace';
  const endpointName = isAlpha ? 'Alpha Endpoint' : 'Beta Endpoint';
  const soulMarker = isAlpha ? `Alpha Default Soul (${tag})` : `Beta Default Soul (${tag})`;

  return {
    tag,
    cwd,
    botId,
    botDisplayName,
    sessionTitle: `${tag} Active Session`,
    fileRootName,
    dirName,
    nestedName,
    fileMarker,
    cronJobId,
    cronJobName,
    projectName,
    endpointName,
    soulMarker,
    gatewayOptions: {
      tag,
      installId: `install_mgw_${slug}`,
      avatarBase64: isAlpha ? PNG_RED_B64 : PNG_BLUE_B64,
      defaultWorkspaceCwd: cwd,
      extraProfiles: [
        {
          name: botId,
          display_name: botDisplayName,
          description: `${tag} specialized agent`,
          model: 'gpt-4o-mini',
          avatarBase64: isAlpha ? PNG_RED_B64 : PNG_BLUE_B64,
        },
      ],
      profileDetails: {
        default: {
          description: `${tag} Primary Assistant`,
          soul: `# ${soulMarker}\nDedicated instructions for ${tag}.`,
          skills: [{ name: `${slug}-skill`, enabled: true }],
          mcpServers: [{ name: `${slug}-mcp`, enabled: true, transport: 'stdio', tool_count: 2 }],
        },
        [botId]: {
          description: `${tag} ${botDisplayName} Specialist`,
          soul: `# ${botDisplayName} Soul (${tag})`,
          skills: [{ name: `${botId}-skill`, enabled: true }],
          mcpServers: [{ name: `${botId}-mcp`, enabled: true, transport: 'stdio', tool_count: 1 }],
        },
      },
      sessions: [
        {
          id: `${tag}-sess-1`,
          title: `${tag} Active Session`,
          botName: 'default',
          profile: 'default',
          cwd,
          timestamp: nowSec - (isAlpha ? 60 : 30),
          last_active: new Date(Date.now() - (isAlpha ? 60_000 : 30_000)).toISOString(),
          preview: `Hello from ${tag}`,
          archived: false,
        },
      ],
      workspaceFiles: {
        [cwd]: [
          {
            name: fileRootName,
            isDirectory: false,
            content: `# ${tag} Workspace\n${fileMarker}`,
          },
          {
            name: dirName,
            isDirectory: true,
            children: [
              {
                name: nestedName,
                isDirectory: false,
                content: `export const originTag = '${tag}';`,
              },
            ],
          },
        ],
      },
      cronJobs: [
        {
          job_id: cronJobId,
          name: cronJobName,
          profile: 'default',
          schedule: isAlpha ? '0 9 * * *' : '0 2 * * *',
          prompt: `Run scheduled check for ${tag}`,
          enabled: true,
          state: 'active',
        },
      ],
      projects: [
        {
          id: `proj-${slug}`,
          name: projectName,
          slug: `proj-${slug}`,
          path: cwd,
          primary_path: cwd,
        },
      ],
      customEndpoints: [
        {
          id: `ep-${slug}`,
          name: endpointName,
          base_url: `https://${slug}.example.com/v1`,
          model: `${slug}-chat`,
          models: [`${slug}-chat`, `${slug}-pro`],
          api_mode: 'chat_completions',
          discover_models: true,
          has_api_key: true,
          is_current: false,
          source: 'providers',
        },
      ],
      oauthProviders: [
        {
          id: 'xai-oauth',
          name: `${tag} Grok OAuth`,
          flow: 'device_code',
          status: { logged_in: true, account_tier: `${tag}Tier` },
        },
      ],
    },
  };
}

async function selectScopeGateway(page, container, optionRegex) {
  const trigger = container.getByTestId('settings-gateway-select');
  await expect(trigger).toBeVisible({ timeout: 10_000 });
  await trigger.click();
  const menuItem = page.locator('[role="menuitemradio"]', { hasText: optionRegex }).first();
  await expect(menuItem).toBeVisible({ timeout: 10_000 });
  await menuItem.click();
}

async function reauthGatewayInSettings(page, gatewayId, username, password) {
  const reauthBtn = page.getByTestId(`gateway-reauth-btn-${gatewayId}`);
  await expect(reauthBtn).toBeVisible({ timeout: 15_000 });
  await reauthBtn.click();
  await page.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(username);
  await page.getByTestId(`gateway-reauth-password-${gatewayId}`).fill(password);
  await page.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
  await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });
}

/**
 * Shared closed-loop verifier exercising all 7 functional areas against GW-A and GW-B.
 */
async function verifyAllSevenDomains(page, cfg) {
  const { gwA, gwB, fixA, fixB, gwANamePattern, gwBNamePattern, gwARouteRegex, gwBRouteRegex, label } = cfg;
  const leftRail = page.getByTestId('react-left-rail');

  await test.step(`[${label}] TC-MGW-004: BOT list shows distinct bots & avatars from both gateways`, async () => {
    await expect(leftRail).toContainText(fixA.botDisplayName, { timeout: 15_000 });
    await expect(leftRail).toContainText(fixB.botDisplayName, { timeout: 15_000 });

    const defaultBotImgs = leftRail.locator('[data-profile="default"] img');
    await expect(defaultBotImgs).toHaveCount(2, { timeout: 15_000 });
    const avatarMeta = await defaultBotImgs.evaluateAll((imgs) =>
      imgs.map((el) => ({
        src: el.getAttribute('src') || '',
        complete: el.complete,
        naturalWidth: el.naturalWidth,
      })),
    );
    expect(avatarMeta[0].src).toBeTruthy();
    expect(avatarMeta[1].src).toBeTruthy();
    expect(avatarMeta[0].complete && avatarMeta[0].naturalWidth > 0).toBe(true);
    expect(avatarMeta[1].complete && avatarMeta[1].naturalWidth > 0).toBe(true);
    expect(avatarMeta[0].src).not.toEqual(avatarMeta[1].src);
  });

  await test.step(`[${label}] TC-MGW-005: Session list aggregates active sessions from both gateways`, async () => {
    await expect(leftRail).toContainText(fixA.sessionTitle, { timeout: 15_000 });
    await expect(leftRail).toContainText(fixB.sessionTitle, { timeout: 15_000 });
  });

  await test.step(`[${label}] TC-MGW-006/007: New session creation routes strictly to target gateway`, async () => {
    gwA.resetRequestCounts();
    gwB.resetRequestCounts();

    await page.getByTestId('rail-new-chat-btn').click();
    const newChatDialog = page.getByTestId('new-chat-dialog');
    await expect(newChatDialog).toBeVisible({ timeout: 10_000 });
    await newChatDialog.locator(`[data-new-chat-bot="${fixA.botId}"]`).click();
    await expect(newChatDialog).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(() => gwA.getRequestCounts().rpcCalls.filter((m) => m === 'session.create').length).toBe(1);
    expect(gwB.getRequestCounts().rpcCalls.filter((m) => m === 'session.create').length).toBe(0);

    gwA.resetRequestCounts();
    gwB.resetRequestCounts();

    await page.getByTestId('rail-new-chat-btn').click();
    await expect(newChatDialog).toBeVisible({ timeout: 10_000 });
    await newChatDialog.locator(`[data-new-chat-bot="${fixB.botId}"]`).click();
    await expect(newChatDialog).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(() => gwB.getRequestCounts().rpcCalls.filter((m) => m === 'session.create').length).toBe(1);
    expect(gwA.getRequestCounts().rpcCalls.filter((m) => m === 'session.create').length).toBe(0);
  });

  await test.step(`[${label}] TC-MGW-008/009: Prompt submit & streaming replies are isolated per gateway`, async () => {
    gwA.resetRequestCounts();
    gwB.resetRequestCounts();

    await leftRail.locator('.session-item', { hasText: fixA.sessionTitle }).first().click();
    await expect(page.locator('#conversation-stream')).toContainText(`Initial reply from ${fixA.tag}`, {
      timeout: 15_000,
    });
    const promptA = `Ping Alpha ${label}`;
    await page.locator('#dock-prompt-input').fill(promptA);
    await page.locator('#dock-send-btn').click();
    await expect(page.locator('#conversation-stream')).toContainText(`L3 Echo [${fixA.tag}]: ${promptA}`, {
      timeout: 15_000,
    });
    expect(gwA.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.submit').length).toBe(1);
    expect(gwB.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.submit').length).toBe(0);

    await leftRail.locator('.session-item', { hasText: fixB.sessionTitle }).first().click();
    await expect(page.locator('#conversation-stream')).toContainText(`Initial reply from ${fixB.tag}`, {
      timeout: 15_000,
    });
    await expect(page.locator('#conversation-stream')).not.toContainText(promptA);
    const promptB = `Ping Beta ${label}`;
    await page.locator('#dock-prompt-input').fill(promptB);
    await page.locator('#dock-send-btn').click();
    await expect(page.locator('#conversation-stream')).toContainText(`L3 Echo [${fixB.tag}]: ${promptB}`, {
      timeout: 15_000,
    });
    expect(gwB.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.submit').length).toBe(1);
    expect(gwA.getRequestCounts().rpcCalls.filter((m) => m === 'prompt.submit').length).toBe(1);
  });

  await test.step(`[${label}] TC-MGW-010/011: Workspace File Tree & File Read stay isolated per active gateway`, async () => {
    await leftRail.locator('.session-item', { hasText: fixA.sessionTitle }).first().click();
    await expect(page.locator('#conversation-stream')).toContainText(`Initial reply from ${fixA.tag}`, {
      timeout: 15_000,
    });

    gwA.resetRequestCounts();
    gwB.resetRequestCounts();

    const filesRailBtn = page.locator('#flux-inspector-rail .vertical-tab-item[data-tab="preview"]');
    await filesRailBtn.click();
    const treePane = page.locator('.inspector-file-tree-pane');
    await expect(treePane).toBeVisible({ timeout: 15_000 });
    await expect(treePane).toContainText(fixA.fileRootName, { timeout: 15_000 });
    await expect(treePane).not.toContainText(fixB.fileRootName);

    // Expand nested directory and open root file on GW-A
    await treePane.locator(`[data-tree-dir*="${fixA.dirName}"]`).click();
    await expect(treePane).toContainText(fixA.nestedName, { timeout: 10_000 });
    await treePane.locator(`[data-tree-file*="${fixA.fileRootName}"]`).click();
    await expect(page.locator('.inspector-content-pane')).toContainText(fixA.fileMarker, { timeout: 15_000 });

    expect(gwA.getRequestCounts().httpRequests.some((r) => r.path === '/api/files' || r.path === '/api/fs/list')).toBe(true);
    expect(gwB.getRequestCounts().httpRequests.filter((r) => r.path.startsWith('/api/files') || r.path.startsWith('/api/fs/')).length).toBe(0);

    // Switch active session to GW-B -> File Tree must reload GW-B files & read GW-B content
    gwA.resetRequestCounts();
    gwB.resetRequestCounts();
    await leftRail.locator('.session-item', { hasText: fixB.sessionTitle }).first().click();
    await expect(page.locator('#conversation-stream')).toContainText(`Initial reply from ${fixB.tag}`, {
      timeout: 15_000,
    });
    await expect(treePane).toContainText(fixB.fileRootName, { timeout: 15_000 });
    await expect(treePane).not.toContainText(fixA.fileRootName);

    await treePane.locator(`[data-tree-file*="${fixB.fileRootName}"]`).click();
    await expect(page.locator('.inspector-content-pane')).toContainText(fixB.fileMarker, { timeout: 15_000 });
    expect(gwB.getRequestCounts().httpRequests.some((r) => r.path === '/api/files' || r.path === '/api/fs/list')).toBe(true);
    expect(gwA.getRequestCounts().httpRequests.filter((r) => r.path.startsWith('/api/files') || r.path.startsWith('/api/fs/')).length).toBe(0);
  });

  await test.step(`[${label}] TC-MGW-012/013/014: Scheduled Jobs (Cron) list, create & toggle isolate per gateway`, async () => {
    await page.getByTestId('desktop-automation-rail-btn').click();
    const dashboard = page.getByTestId('automation-dashboard');
    await expect(dashboard).toBeVisible({ timeout: 15_000 });

    // Both gateways are visible at once. Each row must keep its own source.
    await expect(dashboard.getByTestId('settings-gateway-select')).toHaveCount(0);
    for (const [fixture, gateway] of [[fixA, gwANamePattern], [fixB, gwBNamePattern]]) {
      const row = dashboard.getByTestId(`cron-job-card-${fixture.cronJobId}`);
      await expect(row).toContainText(fixture.cronJobName, { timeout: 15_000 });
      await expect(row.getByTestId('automation-owner')).toContainText(gateway);
    }

    gwA.resetRequestCounts();
    gwB.resetRequestCounts();
    await page.getByTestId('automation-create-trigger').click();
    await page.getByRole('dialog').getByRole('button', { name: /^(Gateway|网关)$/ }).click();
    await page.getByRole('menuitemradio', { name: gwANamePattern }).click();
    const createdCronName = `Alpha E2E Cron ${label}`;
    await page.getByTestId('cron-create-name').fill(createdCronName);
    await page.getByTestId('cron-create-prompt').fill('Automated multi-gateway health check');
    await page.getByTestId('cron-create-submit-btn').click();
    await expect(page.getByRole('dialog').locator('.task-title')).toHaveText(createdCronName, { timeout: 15_000 });
    await page.keyboard.press('Escape');
    const created = dashboard.locator('[data-testid^="cron-job-card-"]', { hasText: createdCronName });
    await expect(created.getByTestId('automation-owner')).toContainText(gwANamePattern);

    const gwAAddCalls = gwA.getRequestCounts().rpcDetails.filter(
      (c) => c.method === 'cron.manage' && c.params?.action === 'add',
    );
    const gwBAddCalls = gwB.getRequestCounts().rpcDetails.filter(
      (c) => c.method === 'cron.manage' && c.params?.action === 'add',
    );
    expect(gwAAddCalls.length).toBe(1);
    expect(gwBAddCalls.length).toBe(0);

    // Pause B in the same list. A must receive neither its request nor its UI state.
    await expect(dashboard.getByTestId(`cron-toggle-${fixA.cronJobId}`)).toHaveAttribute('aria-checked', 'true');
    gwA.resetRequestCounts();
    gwB.resetRequestCounts();
    const betaCronSwitch = page.getByTestId(`cron-toggle-${fixB.cronJobId}`);
    await expect(betaCronSwitch).toHaveAttribute('aria-checked', 'true');
    await betaCronSwitch.click();
    await expect(betaCronSwitch).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 });

    const gwBPauseCalls = gwB.getRequestCounts().rpcDetails.filter(
      (c) => c.method === 'cron.manage' && c.params?.action === 'pause',
    );
    const gwAPauseCalls = gwA.getRequestCounts().rpcDetails.filter(
      (c) => c.method === 'cron.manage' && c.params?.action === 'pause',
    );
    expect(gwBPauseCalls.length).toBe(1);
    expect(gwAPauseCalls.length).toBe(0);

    await expect(dashboard.getByTestId(`cron-toggle-${fixA.cronJobId}`)).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('desktop-automation-rail-btn').click();
    await expect(dashboard).toHaveCount(0, { timeout: 10_000 });
  });

  await test.step(`[${label}] TC-MGW-015/016/017/018: All 7 Settings sections & GatewayScopeBar switching`, async () => {
    await page.locator('#rail-open-settings-btn').click();
    const dialog = page.getByTestId('settings-dialog');
    await expect(dialog).toBeVisible({ timeout: 10_000 });

    // 1. General
    await dialog.locator('[data-settings-section="general"]').click();
    await expect(dialog.locator('[data-settings-anchor="language"]')).toBeVisible();
    await expect(dialog.locator('[data-settings-anchor="follow-up-mode"]')).toBeVisible();

    // 2. Appearance
    await dialog.locator('[data-settings-section="appearance"]').click();
    await expect(dialog.locator('[data-settings-anchor="theme"]')).toBeVisible();
    await expect(dialog.locator('[data-settings-anchor="activity"]')).toBeVisible();

    // 3. Gateway (verify both cards & accurate Direct vs Relay active route badges)
    await dialog.locator('[data-settings-section="gateway"]').click();
    await expect(page.getByTestId('gateway-settings-panel')).toBeVisible();
    const gwCards = dialog.locator('[data-testid^="gateway-item-"]');
    await expect(gwCards).toHaveCount(2, { timeout: 15_000 });
    const cardA = gwCards.filter({ hasText: gwANamePattern }).first();
    const cardB = gwCards.filter({ hasText: gwBNamePattern }).first();
    await expect(cardA.locator('[data-testid^="gateway-active-route-"]')).toContainText(gwARouteRegex, {
      timeout: 15_000,
    });
    await expect(cardB.locator('[data-testid^="gateway-active-route-"]')).toContainText(gwBRouteRegex, {
      timeout: 15_000,
    });

    // 4. Projects (gatewayScoped)
    await dialog.locator('[data-settings-section="projects"]').click();
    await selectScopeGateway(page, dialog, gwANamePattern);
    await expect(dialog).toContainText(fixA.projectName, { timeout: 15_000 });
    await expect(dialog).not.toContainText(fixB.projectName);

    await selectScopeGateway(page, dialog, gwBNamePattern);
    await expect(dialog).toContainText(fixB.projectName, { timeout: 15_000 });
    await expect(dialog).not.toContainText(fixA.projectName);

    // 5. Providers (gatewayScoped)
    await dialog.locator('[data-settings-section="providers"]').click();
    await selectScopeGateway(page, dialog, gwANamePattern);
    await expect(dialog).toContainText(fixA.endpointName, { timeout: 15_000 });
    await expect(dialog).not.toContainText(fixB.endpointName);

    await selectScopeGateway(page, dialog, gwBNamePattern);
    await expect(dialog).toContainText(fixB.endpointName, { timeout: 15_000 });
    await expect(dialog).not.toContainText(fixA.endpointName);

    // 6. Agents / BOTs (Switch BOT popover multi-gateway scope + SOUL isolation)
    await dialog.locator('[data-settings-section="agents"]').click();
    await dialog.getByTestId('bot-switch-trigger').click();
    const botPicker = dialog.getByTestId('bot-switcher-popover');
    await expect(botPicker).toBeVisible({ timeout: 10_000 });
    const botScope = botPicker.locator('[data-bot-gateway-scope="true"]');
    await expect(botScope).toBeVisible({ timeout: 10_000 });
    await botScope.getByRole('radio', { name: gwANamePattern }).click();
    await expect(botPicker).toContainText(fixA.botDisplayName, { timeout: 15_000 });
    await expect(botPicker).not.toContainText(fixB.botDisplayName);
    await botPicker.locator('[data-bot-card="default"]').first().click();
    await dialog.locator('[data-bot-tab="soul"]').click();
    await expect(dialog.locator('#bot-soul')).toHaveValue(
      new RegExp(fixA.soulMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      { timeout: 15_000 },
    );

    await dialog.getByTestId('bot-switch-trigger').click();
    await expect(botPicker).toBeVisible({ timeout: 10_000 });
    await botScope.getByRole('radio', { name: gwBNamePattern }).click();
    await expect(botPicker).toContainText(fixB.botDisplayName, { timeout: 15_000 });
    await expect(botPicker).not.toContainText(fixA.botDisplayName);
    await botPicker.locator('[data-bot-card="default"]').first().click();
    await dialog.locator('[data-bot-tab="soul"]').click();
    await expect(dialog.locator('#bot-soul')).toHaveValue(
      new RegExp(fixB.soulMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      { timeout: 15_000 },
    );

    // 7. About
    await dialog.locator('[data-settings-section="about"]').click();
    await expect(dialog.locator('[data-settings-anchor="about-version"]')).toBeVisible();
    await expect(dialog.getByTestId('settings-about-github')).toBeVisible();

    await closeSettingsDialog(page);
  });
}

test.describe('L3 10 · Multi-Gateway Topology Matrix (Direct+Direct, Relay+Relay, Direct+Relay)', () => {
  test('Topology A (Dual Direct): covers all 7 functional domains with strict per-gateway isolation', async ({ page }) => {
    test.setTimeout(90_000);
    const fixA = buildSideFixture('A', 'Dir');
    const fixB = buildSideFixture('B', 'Dir');
    const gwA = await createEphemeralGateway(fixA.gatewayOptions);
    const gwB = await createEphemeralGateway(fixB.gatewayOptions);
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    try {
      await test.step('TC-MGW-001: Connect Direct GW-A and add Direct GW-B in Settings', async () => {
        await connectFirstDirectGateway(page, live.baseUrl, gwA);
        await openDesktopGatewaySettings(page);
        await addLocalGatewayInSettings(page, gwB, 'Direct Beta Node');
        await closeSettingsDialog(page);
      });

      await verifyAllSevenDomains(page, {
        label: 'Dual-Direct',
        gwA,
        gwB,
        fixA,
        fixB,
        gwANamePattern: /127\.0\.0\.1|Direct Alpha|DirAlpha/i,
        gwBNamePattern: /Direct Beta Node/i,
        gwARouteRegex: /直连|局域网|Direct|LAN/i,
        gwBRouteRegex: /直连|局域网|Direct|LAN/i,
      });

      guard.assertClean();
    } finally {
      guard.dispose();
      await live.close();
      await gwA.close();
      await gwB.close();
    }
  });

  test('Topology B (Dual Relay): covers two simultaneous Noise_IK+Yamux tunnels across all 7 domains', async ({ page }) => {
    test.setTimeout(90_000);
    const fixA = buildSideFixture('A', 'Rel');
    const fixB = buildSideFixture('B', 'Rel');
    const stack = await startMultiRelayE2EStack({
      instances: [
        {
          instanceId: 'inst_relay_alpha',
          displayName: 'Relay Alpha Node',
          gatewayTag: fixA.tag,
          installId: fixA.gatewayOptions.installId,
          gatewayOptions: fixA.gatewayOptions,
        },
        {
          instanceId: 'inst_relay_beta',
          displayName: 'Relay Beta Node',
          gatewayTag: fixB.tag,
          installId: fixB.gatewayOptions.installId,
          gatewayOptions: fixB.gatewayOptions,
        },
      ],
    });
    const instA = stack.instances[0];
    const instB = stack.instances[1];
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);

    try {
      await test.step('TC-MGW-002: Sign into Cloud & authenticate both Relay instances via POP Noise_IK tunnels', async () => {
        await page.goto(`${live.baseUrl}/?reset=1`);
        await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
        await page.getByTestId('onboard-cloud-entry-btn').click();
        await page.getByTestId('onboard-toggle-auth-mode').click();
        await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
        await page.getByTestId('onboard-cloud-password-input').fill(stack.password);

        await guard.allowExpectedHttpErrors(
          { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401] },
          async () => {
            await page.getByTestId('onboard-cloud-login-btn').click();
            await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
          },
        );

        await openDesktopGatewaySettings(page);
        await reauthGatewayInSettings(page, `relay_${instA.instanceId}`, instA.gatewayUsername, instA.gatewayPassword);
        await reauthGatewayInSettings(page, `relay_${instB.instanceId}`, instB.gatewayUsername, instB.gatewayPassword);
        await closeSettingsDialog(page);

        await expect.poll(() => instA.getStats().noiseHandshakes, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
        await expect.poll(() => instB.getStats().noiseHandshakes, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      });

      await verifyAllSevenDomains(page, {
        label: 'Dual-Relay',
        gwA: instA.gateway,
        gwB: instB.gateway,
        fixA,
        fixB,
        gwANamePattern: /Relay Alpha Node/i,
        gwBNamePattern: /Relay Beta Node/i,
        gwARouteRegex: /中继|Relay/i,
        gwBRouteRegex: /中继|Relay/i,
      });

      // TC-MGW-020: Both POP tunnels carried real encrypted HTTP & WS traffic
      expect(instA.getStats().httpRequests).toBeGreaterThanOrEqual(2);
      expect(instA.getStats().wsOpens).toBeGreaterThanOrEqual(1);
      expect(instB.getStats().httpRequests).toBeGreaterThanOrEqual(2);
      expect(instB.getStats().wsOpens).toBeGreaterThanOrEqual(1);

      guard.assertClean();
    } finally {
      guard.dispose();
      await live.close();
      await stack.close();
    }
  });

  test('Topology C (Hybrid Direct + Relay): covers Direct GW-A + Relay GW-B across all 7 domains', async ({ page }) => {
    test.setTimeout(90_000);
    const fixA = buildSideFixture('A', 'HybDir');
    const fixB = buildSideFixture('B', 'HybRel');
    const gwDirect = await createEphemeralGateway(fixA.gatewayOptions);
    const relayStack = await startMultiRelayE2EStack({
      instances: [
        {
          instanceId: 'inst_hybrid_relay',
          displayName: 'Hybrid Relay Beta',
          gatewayTag: fixB.tag,
          installId: fixB.gatewayOptions.installId,
          gatewayOptions: fixB.gatewayOptions,
        },
      ],
    });
    const instRelay = relayStack.instances[0];
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: relayStack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);

    try {
      await test.step('TC-MGW-003: Connect Direct GW-A, then sign into Cloud in Settings & connect Relay GW-B', async () => {
        await connectFirstDirectGateway(page, live.baseUrl, gwDirect);
        await openDesktopGatewaySettings(page);

        await page.getByTestId('gateway-cloud-login-btn').click();
        await expect(page.getByTestId('gateway-cloud-auth-subpage')).toBeVisible({ timeout: 10_000 });
        await page.getByTestId('onboard-toggle-auth-mode').click();
        await page.getByTestId('onboard-cloud-email-input').fill(relayStack.email);
        await page.getByTestId('onboard-cloud-password-input').fill(relayStack.password);

        await guard.allowExpectedHttpErrors(
          { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401] },
          async () => {
            await page.getByTestId('onboard-cloud-login-btn').click();
            await expect(page.getByTestId('gateway-cloud-auth-subpage')).toHaveCount(0, { timeout: 15_000 });
          },
        );

        await reauthGatewayInSettings(
          page,
          `relay_${instRelay.instanceId}`,
          instRelay.gatewayUsername,
          instRelay.gatewayPassword,
        );
        await closeSettingsDialog(page);

        await expect.poll(() => instRelay.getStats().noiseHandshakes, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      });

      await verifyAllSevenDomains(page, {
        label: 'Hybrid-Direct-Relay',
        gwA: gwDirect,
        gwB: instRelay.gateway,
        fixA,
        fixB,
        gwANamePattern: /127\.0\.0\.1|HybDirAlpha/i,
        gwBNamePattern: /Hybrid Relay Beta/i,
        gwARouteRegex: /直连|局域网|Direct|LAN/i,
        gwBRouteRegex: /中继|Relay/i,
      });

      expect(instRelay.getStats().httpRequests).toBeGreaterThanOrEqual(2);
      expect(instRelay.getStats().wsOpens).toBeGreaterThanOrEqual(1);

      guard.assertClean();
    } finally {
      guard.dispose();
      await live.close();
      await relayStack.close();
      await gwDirect.close();
    }
  });
});
