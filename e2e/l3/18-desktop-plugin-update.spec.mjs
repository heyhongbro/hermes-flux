import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { startRelayE2EStack } from './harness/relay-e2e-stack.mjs';
import {
  addLocalGatewayInSettings,
  assertLayoutIntegrity,
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
  closeSettingsDialog,
  connectFirstDirectGateway,
} from './harness/ui-helpers.mjs';

async function mockLatestPluginManifest(page, version = '0.1.10') {
  await page.route('**/releases/relay/latest/latest.json', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ version, tag: `v${version}` }),
    });
  });
}

function createConfigurablePluginBehavior(initialMode = 'catalog_available') {
  let mode = initialMode;
  let installedVersion = '0.1.9';
  let installedSha = '1111111111111111111111111111111111111111';
  const latestVersion = '0.1.10';
  const latestSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  let restartStatusPolls = 0;
  let restarting = false;

  const stats = {
    listCalls: 0,
    checkCalls: 0,
    updateCalls: 0,
    legacyListCalls: 0,
    restartPostCalls: 0,
    restartStatusCalls: 0,
  };

  const setMode = (nextMode) => {
    mode = nextMode;
  };

  const resetRestartState = () => {
    restartStatusPolls = 0;
  };

  const customRpcHandler = (method, params, replyOk, replyError) => {
    if (method === 'plugins.list') {
      stats.legacyListCalls += 1;
      if (mode === 'no_plugin') {
        replyOk({ plugins: [{ name: 'other-plugin', version: '1.0.0' }] });
        return true;
      }
      replyOk({
        plugins: [
          {
            name: 'hermes-flux-relay',
            version: mode === 'legacy' ? '0.1.9' : installedVersion,
            installed_sha: installedSha,
          },
        ],
      });
      return true;
    }

    if (method !== 'plugins.manage') return false;

    const action = String(params?.action || '');
    if (mode === 'legacy') {
      replyError(-32601, 'Method not found: plugins.manage');
      return true;
    }

    if (action === 'list') {
      stats.listCalls += 1;
      if (mode === 'no_plugin') {
        replyOk({ plugins: [{ name: 'other-plugin', version: '1.0.0' }] });
        return true;
      }
      if (mode === 'manual') {
        replyOk({
          plugins: [{ name: 'hermes-flux-relay', version: installedVersion, source: 'user' }],
        });
        return true;
      }
      if (mode === 'self_cloned') {
        replyOk({
          plugins: [{ name: 'hermes-flux-relay', version: installedVersion, source: 'git', installed_sha: installedSha }],
        });
        return true;
      }
      replyOk({
        plugins: [
          {
            name: 'hermes-flux-relay',
            version: installedVersion,
            source: 'catalog',
            installed_sha: installedSha,
            catalog_version: latestVersion,
            catalog_sha: latestSha,
          },
        ],
      });
      return true;
    }

    if (action === 'check') {
      stats.checkCalls += 1;
      if (mode === 'self_cloned') {
        replyOk({
          check_results: [
            {
              name: 'hermes-flux-relay',
              class: 'self_cloned',
              current: installedSha,
              latest: latestSha,
              update_available: true,
              reason: 'Editable install linked to /opt/dev/hermes-flux-relay-plugin',
            },
          ],
        });
        return true;
      }
      if (mode === 'manual') {
        replyOk({
          check_results: [
            {
              name: 'hermes-flux-relay',
              class: 'manual',
              current: installedVersion,
              latest: latestVersion,
              update_available: true,
              needs_fixing: 'Installed manually outside plugin manager',
            },
          ],
        });
        return true;
      }
      const hasUpdate = mode !== 'up_to_date';
      replyOk({
        check_results: [
          {
            name: 'hermes-flux-relay',
            class: 'catalog',
            current: installedVersion,
            latest: latestVersion,
            update_available: hasUpdate,
          },
        ],
      });
      return true;
    }

    if (action === 'update') {
      stats.updateCalls += 1;
      if (mode === 'consent' && !params?.accept_capabilities) {
        replyOk({
          ok: false,
          consent_required: true,
          delta_lines: ['network: outbound.relay'],
          sha: latestSha,
        });
        return true;
      }
      if (mode === 'scan_caution' && !params?.force) {
        replyOk({
          ok: false,
          scan_blocked: true,
          scan_verdict: 'caution',
          scan_findings: [{ message: 'Native helper binary updated', severity: 'caution', code: 'C101' }],
        });
        return true;
      }
      if (mode === 'scan_blocked') {
        replyOk({
          ok: false,
          scan_blocked: true,
          scan_verdict: 'dangerous',
          scan_findings: [{ message: 'Dangerous shell invocation blocked', severity: 'dangerous', code: 'D909' }],
        });
        return true;
      }
      installedVersion = latestVersion;
      installedSha = latestSha;
      mode = 'up_to_date';
      replyOk({
        ok: true,
        unchanged: false,
        gateway_reloaded: false,
        restart_required: true,
        sha: latestSha,
      });
      return true;
    }

    return false;
  };

  const customHttpHandler = async (req, res, _urlObj, p, ctx) => {
    if (req.method === 'GET' && p === '/api/status') {
      ctx.counts.status += 1;
      ctx.sendJson(res, 200, {
        overall: 'ok',
        gateway_running: true,
        auth_required: true,
        install_id: ctx.installId,
        version: '0.24.0-l3',
        gateway_platforms: {
          flux_relay: { state: restarting ? 'starting' : 'connected' },
        },
      });
      return true;
    }
    if (req.method === 'POST' && p === '/api/gateway/restart') {
      if (!ctx.hasValidCookie(req)) {
        ctx.sendJson(res, 401, { error: 'unauthorized' });
        return true;
      }
      stats.restartPostCalls += 1;
      restartStatusPolls = 0;
      restarting = true;
      ctx.sendJson(res, 200, { ok: true, pid: 4201, name: 'gateway-restart' });
      return true;
    }
    if (req.method === 'GET' && p === '/api/actions/gateway-restart/status') {
      if (!ctx.hasValidCookie(req)) {
        ctx.sendJson(res, 401, { error: 'unauthorized' });
        return true;
      }
      stats.restartStatusCalls += 1;
      restartStatusPolls += 1;
      if (restartStatusPolls === 1) {
        ctx.sendJson(res, 200, { ok: true, running: true });
        return true;
      }
      restarting = false;
      ctx.sendJson(res, 200, { ok: true, running: false, exit_code: 0 });
      return true;
    }
    return false;
  };

  return { stats, setMode, resetRestartState, customRpcHandler, customHttpHandler };
}

test.describe('L3 18 · Desktop Plugin Update Reminders, Native Update/Restart & Relay Parity', () => {
  test('18A · Direct Gateway: no-plugin zero check, rail & collapsed titlebar dots, focus clear, consent/scan/self_cloned/manual/legacy, restart & toast geometry', async ({
    page,
  }) => {
    const noPluginBehavior = createConfigurablePluginBehavior('no_plugin');
    const pluginBehavior = createConfigurablePluginBehavior('consent');
    const gwNoPlugin = await createEphemeralGateway({
      tag: 'PU-NO',
      customRpcHandler: noPluginBehavior.customRpcHandler,
      customHttpHandler: noPluginBehavior.customHttpHandler,
    });
    const gwPlugin = await createEphemeralGateway({
      tag: 'PU-YES',
      customRpcHandler: pluginBehavior.customRpcHandler,
      customHttpHandler: pluginBehavior.customHttpHandler,
    });
    const live = await startEphemeralBrowserLive();
    const guard = attachPageErrorGuard(page);

    const cpUpdateRequests = [];
    page.on('request', (req) => {
      const url = req.url();
      if ((url.includes('/v1/') || url.includes('/__cp/')) && /plugin|update|restart/i.test(url)) {
        cpUpdateRequests.push(url);
      }
    });

    try {
      await mockLatestPluginManifest(page, '0.1.10');

      // 1. Direct gateway WITHOUT hermes-flux-relay performs 0 plugins.manage check calls
      await connectFirstDirectGateway(page, live.baseUrl, gwNoPlugin);
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 15_000 });
      await expect.poll(() => noPluginBehavior.stats.listCalls, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      expect(noPluginBehavior.stats.checkCalls).toBe(0);
      await expect(page.getByTestId('rail-plugin-update-dot')).toHaveCount(0);

      // 2. Add Direct gateway WITH hermes-flux-relay -> rail update dot appears automatically
      await page.getByTestId('rail-open-settings-btn').click();
      await expect(page.getByTestId('settings-dialog')).toBeVisible();
      await page.locator('[data-settings-section="gateway"]').click();
      await addLocalGatewayInSettings(page, gwPlugin, 'DirectPluginGW');
      await closeSettingsDialog(page);

      await expect(page.getByTestId('rail-plugin-update-dot')).toBeVisible({ timeout: 15_000 });
      expect(pluginBehavior.stats.checkCalls).toBeGreaterThanOrEqual(1);

      // 3. Collapse left rail -> titlebar bg-warning dot visible & click jumps directly to #gateway-plugin-update
      await page.locator('#toggle-left-rail-btn').click();
      const tbDot = page.getByTestId('titlebar-settings-plugin-dot');
      await expect(tbDot).toBeVisible({ timeout: 10_000 });
      await expect(tbDot).toHaveClass(/bg-warning/);
      await tbDot.locator('xpath=ancestor::button[1]').click();

      await expect(page.getByTestId('settings-dialog')).toBeVisible();
      const pluginSection = page.locator('[data-settings-anchor="gateway-plugin-update"]');
      await expect(pluginSection).toBeVisible({ timeout: 10_000 });

      // 4. Switching section clears pendingGatewayFocus so returning shows Gateway list (not stuck in subpage)
      await page.locator('[data-settings-section="general"]').click();
      await page.locator('[data-settings-section="gateway"]').click();
      await expect(page.locator('[data-testid^="gateway-manage-subpage-"]')).toHaveCount(0);

      // Verify compact list row button height <= 32px
      const listUpdateBtn = page.locator('[data-testid^="gateway-plugin-list-update-btn-"]').first();
      await expect(listUpdateBtn).toBeVisible();
      const listBtnBox = await listUpdateBtn.boundingBox();
      expect(listBtnBox.height).toBeLessThanOrEqual(32);

      // Close & reopen via regular Settings button -> stays on Gateway list (focus cleared on close)
      await closeSettingsDialog(page);
      await page.locator('#toggle-left-rail-btn').click();
      await page.getByTestId('rail-open-settings-btn').click();
      await page.locator('[data-settings-section="gateway"]').click();
      await expect(page.locator('[data-testid^="gateway-manage-subpage-"]')).toHaveCount(0);

      // Click rail gateway health reminder button -> jumps directly to #gateway-plugin-update
      await closeSettingsDialog(page);
      await page.getByTestId('rail-gateway-health-btn').click();
      await expect(page.locator('[data-settings-anchor="gateway-plugin-update"]')).toBeVisible({ timeout: 10_000 });

      // Verify compact size="xs" button heights in GatewayManageSubpage
      for (const testId of ['gateway-plugin-check-btn', 'gateway-plugin-update-btn']) {
        const box = await page.getByTestId(testId).boundingBox();
        expect(box.height).toBeLessThanOrEqual(32);
      }

      // 5. consent_required modal (footer gap-3 = 12px) -> confirm -> native POST /api/gateway/restart -> status poll -> toast geometry
      await page.getByTestId('gateway-plugin-update-btn').click();
      const consentDlg = page.getByTestId('gateway-plugin-consent-dialog');
      await expect(consentDlg).toBeVisible({ timeout: 10_000 });
      const footerGap = await consentDlg
        .locator('[data-testid="gateway-plugin-consent-confirm-btn"]')
        .locator('xpath=..')
        .evaluate((el) => getComputedStyle(el).columnGap || getComputedStyle(el).gap);
      expect(footerGap).toBe('12px');

      await page.getByTestId('gateway-plugin-consent-confirm-btn').click();
      await expect.poll(() => pluginBehavior.stats.restartPostCalls, { timeout: 15_000 }).toBe(1);
      await expect.poll(() => pluginBehavior.stats.restartStatusCalls, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

      const toast = page.locator('.flux-floating-toast[data-visible="true"]');
      await expect(toast).toBeVisible({ timeout: 10_000 });
      const toastGeom = await toast.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          borderRadius: cs.borderRadius,
          boxSizing: cs.boxSizing,
          width: rect.width,
        };
      });
      expect(toastGeom.borderRadius).toBe('12px');
      expect(toastGeom.boxSizing).toBe('border-box');
      expect(toastGeom.width).toBeGreaterThanOrEqual(200);
      expect(toastGeom.width).toBeLessThanOrEqual(360);

      await expect(page.getByTestId('gateway-plugin-status-badge')).toContainText(/已更新|已是最新|Updated|Up to date/i, {
        timeout: 15_000,
      });

      // 6. scan_caution modal -> cancel
      pluginBehavior.setMode('scan_caution');
      await page.getByTestId('gateway-plugin-check-btn').click();
      await expect(page.getByTestId('gateway-plugin-update-btn')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('gateway-plugin-update-btn').click();
      await expect(page.getByTestId('gateway-plugin-scan-dialog')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-plugin-scan-force-btn')).toBeVisible();
      await page.getByTestId('gateway-plugin-scan-cancel-btn').click();
      await expect(page.getByTestId('gateway-plugin-scan-dialog')).toHaveCount(0);

      // 7. scan_blocked renders scanFindings without manual CLI command
      pluginBehavior.setMode('scan_blocked');
      await page.getByTestId('gateway-plugin-update-btn').click();
      await expect(page.getByTestId('gateway-plugin-scan-findings')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-plugin-scan-findings')).toContainText('Dangerous shell invocation blocked');
      await expect(page.getByTestId('gateway-plugin-manual-cmd')).toHaveCount(0);

      // 8. self_cloned renders verbatim linked-to reason & git pull command
      pluginBehavior.setMode('self_cloned');
      await page.getByTestId('gateway-plugin-check-btn').click();
      await expect(page.getByTestId('gateway-plugin-manual-strip')).toContainText(
        'linked to /opt/dev/hermes-flux-relay-plugin',
        { timeout: 10_000 },
      );
      await expect(page.getByTestId('gateway-plugin-manual-cmd')).toContainText('git pull && hermes gateway restart');

      // 9. manual_required renders install command
      pluginBehavior.setMode('manual');
      await page.getByTestId('gateway-plugin-check-btn').click();
      await expect(page.getByTestId('gateway-plugin-manual-cmd')).toContainText(
        'hermes plugins install https://github.com/heyhongbro/hermes-flux-relay-plugin --force && hermes gateway restart',
        { timeout: 10_000 },
      );

      // 10. legacy -32601 fallback uses plugins.list + mocked latest.json comparison
      pluginBehavior.setMode('legacy');
      await page.getByTestId('gateway-plugin-check-btn').click();
      await expect.poll(() => pluginBehavior.stats.legacyListCalls, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      await expect(page.getByTestId('gateway-plugin-manual-cmd')).toContainText(
        'hermes plugins install https://github.com/heyhongbro/hermes-flux-relay-plugin --force && hermes gateway restart',
      );

      expect(cpUpdateRequests).toEqual([]);
      await page.getByTestId('gateway-plugin-manual-strip').scrollIntoViewIfNeeded();
      await assertLayoutIntegrity(page, '[data-settings-anchor="gateway-plugin-update"]');
      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      guard.dispose();
      await live.close();
      await gwNoPlugin.close();
      await gwPlugin.close();
    }
  });

  test('18B · Relay Gateway: plugins.manage check/update & POST /api/gateway/restart run through Noise IK tunnel with zero Control Plane update calls', async ({
    page,
  }) => {
    const relayBehavior = createConfigurablePluginBehavior('catalog_available');
    const stack = await startRelayE2EStack({
      gatewayOptions: {
        customRpcHandler: relayBehavior.customRpcHandler,
        customHttpHandler: relayBehavior.customHttpHandler,
      },
    });
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);

    const cpPluginCalls = [];
    page.on('request', (req) => {
      const url = req.url();
      if ((url.startsWith(stack.controlPlaneUrl) || url.includes('/__cp/')) && /plugin|update|restart/i.test(url)) {
        cpPluginCalls.push(url);
      }
    });

    try {
      await mockLatestPluginManifest(page, '0.1.10');
      const gatewayId = `relay_${stack.instanceId}`;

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

      // Unlock Relay Gateway credentials
      await page.getByTestId('rail-open-settings-btn').click();
      await page.locator('[data-settings-section="gateway"]').click();
      const reauthBtn = page.getByTestId(`gateway-reauth-btn-${gatewayId}`);
      await expect(reauthBtn).toBeVisible({ timeout: 15_000 });
      await reauthBtn.click();
      await page.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(stack.gatewayUsername);
      await page.getByTestId(`gateway-reauth-password-${gatewayId}`).fill(stack.gatewayPassword);
      await page.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
      await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });

      await expect(page.getByTestId(`gateway-active-route-${gatewayId}`)).toContainText(/中继|Relay/i, {
        timeout: 15_000,
      });

      // Rail update dot + one-click update & restart through Noise IK Relay
      await expect.poll(() => relayBehavior.stats.checkCalls, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      await expect(page.getByTestId(`gateway-plugin-list-update-btn-${gatewayId}`)).toBeVisible({ timeout: 15_000 });
      await page.getByTestId(`gateway-manage-btn-${gatewayId}`).click();
      await expect(page.locator('[data-settings-anchor="gateway-plugin-update"]')).toBeVisible({ timeout: 10_000 });

      await page.getByTestId('gateway-plugin-update-btn').click();
      await expect.poll(() => relayBehavior.stats.updateCalls, { timeout: 15_000 }).toBe(1);
      await expect.poll(() => relayBehavior.stats.restartPostCalls, { timeout: 15_000 }).toBe(1);
      await expect.poll(() => relayBehavior.stats.restartStatusCalls, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
      await expect(page.getByTestId('gateway-plugin-status-badge')).toContainText(/已更新|已是最新|Updated|Up to date/i, {
        timeout: 15_000,
      });

      expect(cpPluginCalls).toEqual([]);
      expect(stack.getStats().noiseHandshakes).toBeGreaterThanOrEqual(1);
      guard.assertClean();
    } finally {
      guard.dispose();
      await live.close();
      await stack.close();
    }
  });
});
