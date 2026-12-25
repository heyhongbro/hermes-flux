import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import { startMultiRelayE2EStack, startRelayE2EStack } from './harness/relay-e2e-stack.mjs';
import {
  addLocalGatewayInSettings,
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
} from './harness/ui-helpers.mjs';

function createDirectInstallMock({
  initialEnrolled = false,
  foreignInstanceId = null,
  supportsForceRebind = true,
} = {}) {
  let installed = initialEnrolled;
  let enrolled = initialEnrolled;
  let activeInstanceId = initialEnrolled ? (foreignInstanceId || 'inst_local_enrolled') : null;
  let restartPolls = 0;
  let enrollCalls = 0;
  let installCalls = 0;
  let inspectCalls = 0;
  let sawEnrollHeader = false;
  let sawForceRebind = false;
  const installId = 'inst_direct_e2e_001';

  return {
    stats: () => ({
      installed,
      enrolled,
      activeInstanceId,
      restartPolls,
      enrollCalls,
      installCalls,
      inspectCalls,
      sawEnrollHeader,
      sawForceRebind,
    }),
    customRpcHandler: (method, params, replyOk) => {
      if (method !== 'plugins.manage') return false;
      const action = String(params?.action || '');
      if (action === 'list') {
        replyOk({
          plugins: installed
            ? [{ name: 'hermes-flux-relay', version: '0.2.0', status: 'enabled', source: 'git' }]
            : [{ name: 'other-plugin', version: '1.0.0' }],
        });
        return true;
      }
      if (action === 'check') {
        replyOk({
          check_results: installed
            ? [{ name: 'hermes-flux-relay', class: 'git', update_available: false }]
            : [],
        });
        return true;
      }
      if (action === 'inspect') {
        inspectCalls += 1;
        replyOk({ ok: true, sha: 'deadbeef00112233', capability_hash: 'cap_hash_01' });
        return true;
      }
      if (action === 'install') {
        installCalls += 1;
        installed = true;
        replyOk({ ok: true, restart_required: true, gateway_reloaded: false });
        return true;
      }
      return false;
    },
    customHttpHandler: async (req, res, _urlObj, p, ctx) => {
      if (req.method === 'GET' && p === '/api/status') {
        ctx.sendJson(res, 200, {
          overall: 'ok',
          gateway_running: true,
          auth_required: true,
          install_id: installId,
          version: '0.24.0-l3',
        });
        return true;
      }
      if (req.method === 'POST' && p === '/api/gateway/restart') {
        restartPolls = 0;
        ctx.sendJson(res, 200, { ok: true, name: 'gateway-restart' });
        return true;
      }
      if (req.method === 'GET' && p === '/api/actions/gateway-restart/status') {
        restartPolls += 1;
        ctx.sendJson(res, 200, { running: false, exit_code: 0 });
        return true;
      }
      if (req.method === 'GET' && p === '/api/plugins/hermes-flux-relay/status') {
        if (!installed) {
          ctx.sendJson(res, 404, { detail: 'not mounted' });
          return true;
        }
        ctx.sendJson(res, 200, {
          enrolled,
          instanceId: enrolled ? activeInstanceId : null,
          installId,
          pluginVersion: '0.2.0',
        });
        return true;
      }
      if (req.method === 'POST' && p === '/api/plugins/hermes-flux-relay/enroll') {
        enrollCalls += 1;
        sawEnrollHeader = String(req.headers['x-hermes-flux-enroll'] || '') === '1';
        let body = {};
        try {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const raw = Buffer.concat(chunks).toString('utf8');
          body = raw ? JSON.parse(raw) : {};
        } catch {
          body = {};
        }
        sawForceRebind = body?.force_rebind === true;
        if (foreignInstanceId && !(supportsForceRebind && sawForceRebind)) {
          ctx.sendJson(res, 409, { ok: false, code: 'ALREADY_ENROLLED', detail: 'ALREADY_ENROLLED' });
          return true;
        }
        const rebound = Boolean(foreignInstanceId);
        const prevId = activeInstanceId;
        enrolled = true;
        activeInstanceId = 'inst_local_enrolled';
        ctx.sendJson(res, 200, {
          ok: true,
          instanceId: activeInstanceId,
          installId,
          rebound,
          ...(rebound && prevId ? { previousInstanceId: prevId } : {}),
        });
        return true;
      }
      return false;
    },
  };
}

test.describe('L3 18c · Direct-Gateway One-Click Relay Plugin Install & Auto-Bind', () => {
  test('18cA · Desktop split route/address sections & full 3-step install -> restart -> enroll', async ({ page }) => {
    const mock = createDirectInstallMock();
    const stack = await startRelayE2EStack();
    const gw = await createEphemeralGateway({
      tag: 'DI-DESK',
      customRpcHandler: mock.customRpcHandler,
      customHttpHandler: mock.customHttpHandler,
    });
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);

    try {
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('onboard-cloud-entry-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
      await page.getByTestId('onboard-cloud-password-input').fill(stack.password);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });

      await page.getByTestId('rail-open-settings-btn').click();
      await page.locator('[data-settings-section="gateway"]').click();
      await addLocalGatewayInSettings(page, gw, 'Direct Lab');

      const directRow = page.locator('[data-testid^="gateway-row-body-"]').filter({ hasText: 'Direct Lab' }).first();
      await expect(directRow).toBeVisible({ timeout: 15_000 });
      await directRow.click();

      await expect(page.getByTestId('gateway-desktop-route-section')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-desktop-addresses-section')).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('[data-settings-anchor="gateway-plugin-update"]')).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page, 'desktop direct gateway manage');

      await page.getByTestId('gateway-manage-bind-relay-btn').click();
      await expect(page.getByTestId('gateway-direct-install-dialog')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-direct-install-manual-btn')).toContainText(/手动安装插件|Install manually/);

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/__gw\/proxy/, statuses: [502] },
        async () => {
          await page.getByTestId('gateway-direct-install-start-btn').click();
          await expect(page.getByTestId('gateway-direct-install-keep-auto-btn')).toBeVisible({ timeout: 20_000 });
        },
      );

      const s = mock.stats();
      expect(s.inspectCalls).toBe(1);
      expect(s.installCalls).toBe(1);
      expect(s.enrollCalls).toBe(1);
      expect(s.sawEnrollHeader).toBe(true);
      expect(s.sawForceRebind).toBe(true);
    } finally {
      await live.close();
      await gw.close();
      await stack.close();
    }
  });

  test('18cB · Mobile 390x844 in-place bottom sheet silent cross-account force_rebind takeover', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const mock = createDirectInstallMock({
      initialEnrolled: true,
      foreignInstanceId: 'inst_other_account',
      supportsForceRebind: true,
    });
    const stack = await startRelayE2EStack();
    const gw = await createEphemeralGateway({
      tag: 'DI-MOB',
      customRpcHandler: mock.customRpcHandler,
      customHttpHandler: mock.customHttpHandler,
    });
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);

    try {
      await page.goto(`${live.baseUrl}/?shell=mobile&reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl);
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 20_000 });

      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-gateway').click();
      await page.getByTestId('gateway-cloud-login-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
      await page.getByTestId('onboard-cloud-password-input').fill(stack.password);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-signedin-card')).toBeVisible({ timeout: 15_000 });

      await page.locator('[data-testid^="gateway-manage-btn-"]').first().click();
      await page.getByTestId('gateway-manage-route-policy-row').click();
      await expect(page.getByTestId('gateway-mobile-route-picker-sheet')).toBeVisible({ timeout: 10_000 });
      const sheetBox = await page.getByTestId('gateway-mobile-route-picker-sheet').boundingBox();
      expect(sheetBox).not.toBeNull();
      expect(sheetBox.x).toBeLessThanOrEqual(1);
      expect(sheetBox.width).toBeGreaterThanOrEqual(388);
      expect(sheetBox.y + sheetBox.height).toBeGreaterThanOrEqual(842);
      await page.getByTestId('gateway-route-opt-relay-only').click();
      await expect(page.getByTestId('gateway-mobile-direct-install-sheet')).toBeVisible({ timeout: 10_000 });
      await assertNoHorizontalOverflow(page, 'mobile direct install sheet');

      await page.getByTestId('gateway-direct-install-start-btn').click();
      await expect(page.getByTestId('gateway-direct-install-keep-auto-btn')).toBeVisible({ timeout: 20_000 });
      const s = mock.stats();
      expect(s.enrollCalls).toBe(1);
      expect(s.sawForceRebind).toBe(true);
      expect(s.activeInstanceId).toBe('inst_local_enrolled');
      void guard;
    } finally {
      await live.close();
      await gw.close();
      await stack.close();
    }
  });

  test('18cC · Legacy plugin returning 409 despite force_rebind falls back to conflict_409 cleanly', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const mock = createDirectInstallMock({
      initialEnrolled: true,
      foreignInstanceId: 'inst_other_account',
      supportsForceRebind: false,
    });
    const stack = await startRelayE2EStack();
    const gw = await createEphemeralGateway({
      tag: 'DI-LEG',
      customRpcHandler: mock.customRpcHandler,
      customHttpHandler: mock.customHttpHandler,
    });
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);

    try {
      await page.goto(`${live.baseUrl}/?shell=mobile&reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl);
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 20_000 });

      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-gateway').click();
      await page.getByTestId('gateway-cloud-login-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
      await page.getByTestId('onboard-cloud-password-input').fill(stack.password);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-signedin-card')).toBeVisible({ timeout: 15_000 });

      await page.locator('[data-testid^="gateway-manage-btn-"]').first().click();
      await page.getByTestId('gateway-manage-route-policy-row').click();
      await page.getByTestId('gateway-route-opt-relay-only').click();
      await expect(page.getByTestId('gateway-mobile-direct-install-sheet')).toBeVisible({ timeout: 10_000 });

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/__gw\/proxy/, statuses: [502] },
        async () => {
          await page.getByTestId('gateway-direct-install-start-btn').click();
          await expect(page.getByTestId('gateway-direct-install-conflict-box')).toBeVisible({ timeout: 20_000 });
        },
      );
      await expect(page.getByTestId('gateway-direct-install-conflict-box')).toContainText('hermes relay unbind');
      await expect(page.getByTestId('gateway-direct-install-conflict-ack-btn')).toBeVisible();
    } finally {
      await live.close();
      await gw.close();
      await stack.close();
    }
  });

  test('18cD · Over-quota Direct Gateway 1-click install binds with relayEnabled=false and opens Relay Access subpage', async ({
    page,
  }) => {
    const stack = await startMultiRelayE2EStack({
      maxGateways: 2,
      instances: [
        {
          instanceId: 'inst_full_1',
          displayName: 'Full One',
          hostname: 'full-1.local',
          gatewayTag: 'Full1',
          installId: 'install_full_1',
          routePolicy: 'relay-only',
          endpoints: [],
          relayEnabled: true,
        },
        {
          instanceId: 'inst_full_2',
          displayName: 'Full Two',
          hostname: 'full-2.local',
          gatewayTag: 'Full2',
          installId: 'install_full_2',
          routePolicy: 'relay-only',
          endpoints: [],
          relayEnabled: true,
        },
      ],
    });
    const mock = createDirectInstallMock();
    const baseHttpHandler = mock.customHttpHandler;
    let addedDynamic = false;
    const gw = await createEphemeralGateway({
      tag: 'DI-OVER',
      installId: 'inst_direct_e2e_001',
      customRpcHandler: mock.customRpcHandler,
      customHttpHandler: async (req, res, urlObj, p, ctx) => {
        if (req.method === 'POST' && p === '/api/plugins/hermes-flux-relay/enroll') {
          if (!addedDynamic) {
            addedDynamic = true;
            await stack.addDynamicRelayInstance({
              instanceId: 'inst_local_enrolled',
              displayName: 'Direct OverQuota Lab',
              hostname: 'di-over.local',
              gatewayTag: 'DI-OVER-R',
              installId: 'inst_direct_e2e_001',
              routePolicy: 'auto',
              endpoints: [],
              relayEnabled: false,
            });
          }
          ctx.sendJson(res, 200, {
            ok: true,
            instanceId: 'inst_local_enrolled',
            installId: 'inst_direct_e2e_001',
            relayEnabled: false,
            relayQuota: { limit: 2, admittedCount: 2 },
          });
          return true;
        }
        return baseHttpHandler(req, res, urlObj, p, ctx);
      },
    });
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);

    try {
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('onboard-cloud-entry-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
      await page.getByTestId('onboard-cloud-password-input').fill(stack.password);
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401, 403] },
        async () => {
          await page.getByTestId('onboard-cloud-login-btn').click();
          await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
        },
      );

      await page.getByTestId('rail-open-settings-btn').click();
      await page.locator('[data-settings-section="gateway"]').click();
      await addLocalGatewayInSettings(page, gw, 'Direct OverQuota Lab');

      const directRow = page.locator('[data-testid^="gateway-row-body-"]').filter({ hasText: 'Direct OverQuota Lab' }).first();
      await expect(directRow).toBeVisible({ timeout: 15_000 });
      await directRow.click();

      await page.getByTestId('gateway-manage-bind-relay-btn').click();
      await expect(page.getByTestId('gateway-direct-install-dialog')).toBeVisible({ timeout: 10_000 });

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/__gw\/proxy/, statuses: [502] },
        async () => {
          await page.getByTestId('gateway-direct-install-start-btn').click();
          await expect(page.getByTestId('gateway-direct-install-keep-direct-btn')).toBeVisible({ timeout: 20_000 });
        },
      );
      await expect(page.getByTestId('gateway-direct-install-manage-relay-btn')).toBeVisible();
      await page.getByTestId('gateway-direct-install-manage-relay-btn').click();
      await expect(page.getByTestId('gateway-direct-install-dialog')).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByTestId('gateway-relay-access-subpage')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-relay-access-quota-badge')).toContainText('2 / 2');
      await expect(page.getByTestId('gateway-relay-access-row-inst_local_enrolled')).toBeVisible();
    } finally {
      guard.dispose();
      await live.close();
      await gw.close();
      await stack.close();
    }
  });
});
