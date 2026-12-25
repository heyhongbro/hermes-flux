import { test, expect } from './harness/pw.mjs';
import { startEphemeralBrowserLive } from './harness/ephemeral-gateway-harness.mjs';
import { startMultiRelayE2EStack, startRelayE2EStack } from './harness/relay-e2e-stack.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
  openDesktopGatewaySettings,
} from './harness/ui-helpers.mjs';

test.describe('L3 09 · Browser Live (9120) Relay-Only E2EE Full-Stack Connection', () => {
  let stack;
  let live;

  test.beforeAll(async () => {
    stack = await startRelayE2EStack();
    live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
  });

  test.afterAll(async () => {
    await live?.close();
    await stack?.close();
  });

  test('logs into Cloud, connects via relay-only E2EE tunnel + /__gw/ws proxy, and completes RPC handshake', async ({
    page,
  }) => {
    const guard = attachPageErrorGuard(page);
    const gatewayId = `relay_${stack.instanceId}`;

    try {
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });

      // 1. Switch to Cloud password login and authenticate against local Control Plane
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

      // 2. Open Gateway Settings, verify relay-only card, and supply gateway credentials
      await openDesktopGatewaySettings(page);
      const reauthBtn = page.getByTestId(`gateway-reauth-btn-${gatewayId}`);
      await expect(reauthBtn).toBeVisible({ timeout: 15_000 });
      await reauthBtn.click();

      await page.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(stack.gatewayUsername);
      await page.getByTestId(`gateway-reauth-password-${gatewayId}`).fill(stack.gatewayPassword);
      await page.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
      await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });

      // 3. Assert active route badge reflects Cloud Relay and connection reaches CONNECTED
      const activeBadge = page.getByTestId(`gateway-active-route-${gatewayId}`);
      await expect(activeBadge).toBeVisible({ timeout: 15_000 });
      await expect(activeBadge).toContainText(/中继|Relay/i);

      await page.keyboard.press('Escape');
      await expect(page.locator('#rail-gateway-health-btn')).toBeVisible({ timeout: 15_000 });

      // 4. Verify real Noise_IK handshake + HTTP + WebSocket RPC passed through the encrypted tunnel
      await expect
        .poll(() => stack.getStats(), { timeout: 15_000 })
        .toMatchObject({
          logins: 1,
          assigns: 1,
          noiseHandshakes: 1,
        });
      const stats = stack.getStats();
      expect(stats.httpRequests).toBeGreaterThanOrEqual(2);
      expect(stats.wsOpens).toBeGreaterThanOrEqual(1);
      expect(stats.wsMessages).toBeGreaterThanOrEqual(1);
      expect(stats.authorizedDevices.length).toBeGreaterThanOrEqual(1);
      const authDev = stats.authorizedDevices.find((d) => d.instanceId === stack.instanceId) ?? stats.authorizedDevices[0];
      expect(authDev.deviceId).toMatch(/^[0-9a-f]{24}$/i);
      expect(authDev.label).toContain('(Web)');
      expect(authDev.label).not.toBe('hermes-browser-live');
      expect(authDev.platform).toBe('web');

      // 5. Send a real chat prompt through the Relay-Only E2EE tunnel and assert streaming gateway reply
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeVisible({ timeout: 15_000 });
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await input.fill('Ping Relay E2EE Chat');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [RelayE2E]: Ping Relay E2EE Chat', {
        timeout: 15_000,
      });

      const statsAfterChat = stack.getStats();
      expect(statsAfterChat.wsMessages).toBeGreaterThan(stats.wsMessages);
      expect(stack.gateway.getRequestCounts().rpcCalls.includes('prompt.submit')).toBe(true);

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});

test.describe('L3 09B · Hybrid Route Policy Isolation, 409 DEVICE_ID_CONFLICT Re-auth & Grouped Devices', () => {
  let multi;
  let live;

  test.beforeAll(async () => {
    multi = await startMultiRelayE2EStack({
      instances: [
        {
          instanceId: 'inst_hybrid_1',
          displayName: 'HybridGW',
          hostname: 'hybrid-gw.local',
          gatewayTag: 'HybridGW',
          installId: 'install_hybrid_1',
          gatewayUsername: 'admin',
          gatewayPassword: 'hybrid-gw-password',
          routePolicy: 'auto',
        },
        {
          instanceId: 'inst_second_2',
          displayName: 'SecondGW',
          hostname: 'second-gw.local',
          gatewayTag: 'SecondGW',
          installId: 'install_second_2',
          gatewayUsername: 'admin',
          gatewayPassword: 'second-gw-password',
          routePolicy: 'relay-only',
        },
      ],
    });
    live = await startEphemeralBrowserLive({ controlPlaneUrl: multi.controlPlaneUrl });
  });

  test.afterAll(async () => {
    await live?.close();
    await multi?.close();
  });

  test('auto->relay-only stops direct & blocks visibility resurrection; 409 re-auth keeps gateway password; devices grouped by deviceId', async ({
    page,
  }) => {
    const guard = attachPageErrorGuard(page);
    const openedWsUrls = [];
    page.on('websocket', (ws) => {
      openedWsUrls.push(decodeURIComponent(ws.url()));
    });
    try {
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });

      await page.getByTestId('onboard-cloud-entry-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(multi.email);
      await page.getByTestId('onboard-cloud-password-input').fill(multi.password);
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-cloud-login-btn').click();
          await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
        },
      );

      await openDesktopGatewaySettings(page);

      const hyb = multi.instances[0];
      const sec = multi.instances[1];

      // Supply credentials for HybridGW and SecondGW
      await page.getByTestId('gateway-reauth-btn-relay_inst_hybrid_1').click();
      await page.getByTestId('gateway-reauth-username-relay_inst_hybrid_1').fill(hyb.gatewayUsername);
      await page.getByTestId('gateway-reauth-password-relay_inst_hybrid_1').fill(hyb.gatewayPassword);
      await page.getByTestId('gateway-reauth-submit-relay_inst_hybrid_1').click();
      await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });

      await page.getByTestId('gateway-reauth-btn-relay_inst_second_2').click();
      await page.getByTestId('gateway-reauth-username-relay_inst_second_2').fill(sec.gatewayUsername);
      await page.getByTestId('gateway-reauth-password-relay_inst_second_2').fill(sec.gatewayPassword);
      await page.getByTestId('gateway-reauth-submit-relay_inst_second_2').click();
      await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });

      // HybridGW initially connects via direct route
      await expect
        .poll(() => hyb.gateway.getRequestCounts().wsConnect, { timeout: 20_000 })
        .toBeGreaterThanOrEqual(1);

      // Navigate into HybridGW Manage Subpage and switch routePolicy -> relay-only
      await page.getByTestId('gateway-row-body-relay_inst_hybrid_1').click();
      const relayOnlyBtn = page.locator('button:has-text("云端中继"), button:has-text("Cloud relay")').first();
      await expect(relayOnlyBtn).toBeVisible({ timeout: 10_000 });
      openedWsUrls.length = 0;
      const wsBeforeSwitch = multi.getStats().byInstance.inst_hybrid_1.wsMessages;
      await relayOnlyBtn.click();

      // Relay E2EE must connect, and direct gateway target must NOT be dialed even after visibilitychange
      await expect
        .poll(() => openedWsUrls.some((u) => u.includes('inst_hybrid_1.relay.hermes.internal')), { timeout: 20_000 })
        .toBe(true);
      await expect
        .poll(() => multi.getStats().byInstance.inst_hybrid_1.wsOpens, { timeout: 20_000 })
        .toBeGreaterThanOrEqual(1);

      const nonRelayBeforeVis = openedWsUrls.filter((u) => !u.includes('relay.hermes.internal'));
      expect(nonRelayBeforeVis).toEqual([]);

      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForTimeout(1200);
      expect(openedWsUrls.filter((u) => !u.includes('relay.hermes.internal'))).toEqual([]);

      // Verify chat works over Cloud Relay (POP forwarded frames increase, not direct)
      await page.keyboard.press('Escape');
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await input.fill('Relay-Only After Policy Switch');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [HybridGW]: Relay-Only After Policy Switch', {
        timeout: 15_000,
      });
      expect(multi.getStats().byInstance.inst_hybrid_1.wsMessages).toBeGreaterThan(wsBeforeSwitch);

      // Verify Devices Subpage groups both instances under 1 deviceId row with real label
      await openDesktopGatewaySettings(page);
      await page.getByTestId('gateway-open-devices-btn').click();
      const devicesPage = page.getByTestId('gateway-devices-subpage');
      await expect(devicesPage).toBeVisible({ timeout: 10_000 });
      const groupRows = devicesPage.locator('[data-testid^="cloud-device-group-"]');
      await expect(groupRows).toHaveCount(1, { timeout: 10_000 });
      await expect(groupRows.first()).toContainText('HybridGW');
      await expect(groupRows.first()).toContainText('SecondGW');

      const oldDevIdAttr = await groupRows.first().getAttribute('data-testid');
      const oldDeviceId = String(oldDevIdAttr || '').replace('cloud-device-group-', '');
      expect(oldDeviceId).toMatch(/^[0-9a-f]{24}$/i);
      const oldDevs = multi.getStats().authorizedDevices.filter((d) => d.deviceId === oldDeviceId);
      expect(oldDevs.length).toBeGreaterThanOrEqual(1);
      for (const dev of oldDevs) {
        expect(dev.label).toContain('(Web)');
        expect(dev.label).not.toBe('hermes-browser-live');
        expect(dev.platform).toBe('web');
      }
      await expect(groupRows.first()).toContainText(oldDevs[0].label);

      // Simulate 409 DEVICE_ID_CONFLICT on oldDeviceId and trigger reconnect
      multi.seedDeviceIdConflict(oldDeviceId);
      const authBeforeConflict = multi.getStats().deviceAuthCalls;
      await page.getByTestId('gateway-subpage-back-btn').click();
      await page.getByTestId('gateway-row-body-relay_inst_hybrid_1').click();
      await page.getByTestId('gateway-manage-disconnect-btn').click();
      await page.getByTestId('gateway-subpage-back-btn').click();

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/connect)/, statuses: [401, 409] },
        async () => {
          await page.getByTestId('gateway-connect-btn-relay_inst_hybrid_1').click();

          // Must stop spin loop (only 1 attempt), show Re-authorize button (NOT password modal)
          const reauthBtn = page.getByTestId('relay-reauthorize-device-btn').first();
          await expect(reauthBtn).toBeVisible({ timeout: 15_000 });
          await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0);
          await page.waitForTimeout(2000);
          expect(multi.getStats().deviceAuthCalls).toBe(authBeforeConflict + 1);

          // Click Re-authorize This Device -> rotates 24-hex deviceId, preserves gateway password, reconnects over Relay
          await reauthBtn.click();
          await expect(reauthBtn).toBeHidden({ timeout: 15_000 });
        },
      );

      await expect
        .poll(async () => {
          await page.keyboard.press('Escape');
          return page.locator('#dock-prompt-input').isEnabled().catch(() => false);
        }, { timeout: 20_000 })
        .toBe(true);
      await page.locator('#dock-prompt-input').fill('After Device Reauthorize');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [HybridGW]: After Device Reauthorize', {
        timeout: 15_000,
      });

      const rotatedDevs = multi
        .getStats()
        .authorizedDevices.filter((d) => d.deviceId !== oldDeviceId && /^[0-9a-f]{24}$/i.test(d.deviceId));
      expect(rotatedDevs.length).toBeGreaterThanOrEqual(1);
      for (const dev of rotatedDevs) {
        expect(dev.label).toContain('(Web)');
        expect(dev.platform).toBe('web');
      }

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});

test.describe('L3 09C · UNAUTHORIZED_CLIENT Stop-Spin, Revoked Identity Auto-Rotation & Strict Session Reauth', () => {
  async function loginCloudAndGateway({ page, liveBaseUrl, stack, guard }) {
    const gatewayId = `relay_${stack.instanceId}`;
    await page.goto(`${liveBaseUrl}/?reset=1`);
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
    const reauthBtn = page.getByTestId(`gateway-reauth-btn-${gatewayId}`);
    await expect(reauthBtn).toBeVisible({ timeout: 15_000 });
    await reauthBtn.click();
    await page.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(stack.gatewayUsername);
    await page.getByTestId(`gateway-reauth-password-${gatewayId}`).fill(stack.gatewayPassword);
    await page.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
    await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId(`gateway-active-route-${gatewayId}`)).toBeVisible({ timeout: 15_000 });
    return gatewayId;
  }

  test('TC-RLY-L3-01: ConnectAck(UNAUTHORIZED_CLIENT) stops spin & recovers via one-click reauth on Desktop and Mobile', async ({
    page,
    browser,
  }) => {
    const stack = await startRelayE2EStack();
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    let liveMobile = null;
    const guard = attachPageErrorGuard(page);
    try {
      const gatewayId = await loginCloudAndGateway({ page, liveBaseUrl: live.baseUrl, stack, guard });
      const initialDev = stack.getStats().authorizedDevices[0];
      expect(initialDev?.deviceId).toMatch(/^[0-9a-f]{24}$/i);

      // Disconnect tunnel cleanly, seed real ConnectAck(UNAUTHORIZED_CLIENT), then re-enable
      const enableSwitch = page.getByTestId(`gateway-enable-switch-${gatewayId}`);
      await enableSwitch.click();
      await expect(enableSwitch).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 });

      stack.seedUnauthorizedClientPubKey(initialDev.clientPubKeyHex);
      const assignsBefore = stack.getStats().assigns;

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/)/, statuses: [401, 403] },
        async () => {
          await enableSwitch.click();
          const reauthBtn = page.getByTestId('relay-reauthorize-device-btn').first();
          await expect(reauthBtn).toBeVisible({ timeout: 15_000 });
          await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0);
          await expect(page.locator(`[data-testid="gateway-reauth-btn-${gatewayId}"]`)).toHaveCount(0);

          // Check Manage subpage also shows relay-reauthorize-device-btn (never password CTA)
          await page.getByTestId(`gateway-row-body-${gatewayId}`).click();
          await expect(page.getByTestId('relay-reauthorize-device-btn')).toBeVisible({ timeout: 10_000 });
          await page.getByTestId('gateway-subpage-back-btn').click();

          // Confirm zero spin loop (assigns increased by at most 1 attempt)
          await expect.poll(() => stack.getStats().assigns, { timeout: 5_000 }).toBe(assignsBefore + 1);
          await page.waitForTimeout(1500);
          expect(stack.getStats().assigns).toBe(assignsBefore + 1);

          // Click Re-authorize -> rotates key while keeping stored gateway password -> E2EE chat recovers (old key stays blocked)
          await page.getByTestId('relay-reauthorize-device-btn').first().click();
          await expect(page.getByTestId('relay-reauthorize-device-btn')).toHaveCount(0, { timeout: 15_000 });
        },
      );

      await expect(page.getByTestId(`gateway-active-route-${gatewayId}`)).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press('Escape');
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await input.fill('Recovered After UNAUTHORIZED_CLIENT');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText(
        'L3 Echo [RelayE2E]: Recovered After UNAUTHORIZED_CLIENT',
        { timeout: 15_000 },
      );

      const postDevs = stack.getStats().authorizedDevices;
      const rotatedDev = postDevs.find((d) => d.clientPubKeyHex !== initialDev.clientPubKeyHex);
      expect(rotatedDev).toBeTruthy();
      expect(rotatedDev.deviceId).not.toBe(initialDev.deviceId);

      // Isolated Mobile (390x844) context: verify 44px touch target and recovery
      liveMobile = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
      const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
      const mobilePage = await mobileCtx.newPage();
      const mobileGuard = attachPageErrorGuard(mobilePage);
      try {
        await mobilePage.goto(`${liveMobile.baseUrl}/?shell=mobile&reset=1`);
        await expect(mobilePage.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
        await mobilePage.getByTestId('onboard-cloud-entry-btn').click();
        await mobilePage.getByTestId('onboard-toggle-auth-mode').click();
        await mobilePage.getByTestId('onboard-cloud-email-input').fill(stack.email);
        await mobilePage.getByTestId('onboard-cloud-password-input').fill(stack.password);
        await mobileGuard.allowExpectedHttpErrors(
          { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401] },
          async () => {
            await mobilePage.getByTestId('onboard-cloud-login-btn').click();
            await expect(mobilePage.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
          },
        );

        await mobilePage.getByTestId('mobile-settings-trigger').click();
        await mobilePage.getByTestId('mobile-settings-row-gateway').click();
        await expect(mobilePage.getByTestId('mobile-settings-gateway')).toBeVisible({ timeout: 10_000 });
        const mobReauthCredBtn = mobilePage.getByTestId(`gateway-reauth-btn-${gatewayId}`);
        await expect(mobReauthCredBtn).toBeVisible({ timeout: 15_000 });
        await mobReauthCredBtn.click();
        await mobilePage.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(stack.gatewayUsername);
        await mobilePage.getByTestId(`gateway-reauth-password-${gatewayId}`).fill(stack.gatewayPassword);
        await mobilePage.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
        await expect(mobilePage.getByTestId(`gateway-active-route-${gatewayId}`)).toBeVisible({ timeout: 15_000 });

        const mobDev = stack
          .getStats()
          .authorizedDevices.find((d) => d.deviceId !== initialDev.deviceId && d.deviceId !== rotatedDev.deviceId);
        expect(mobDev).toBeTruthy();

        const mobSwitch = mobilePage.getByTestId(`gateway-enable-switch-${gatewayId}`);
        await mobSwitch.click();
        await expect(mobSwitch).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 });
        stack.seedUnauthorizedClientPubKey(mobDev.clientPubKeyHex);

        await mobileGuard.allowExpectedHttpErrors(
          { urlPattern: /\/(?:__gw\/auth|__relay\/)/, statuses: [401, 403] },
          async () => {
            await mobSwitch.click();
            const mobBtn = mobilePage.getByTestId('relay-reauthorize-device-btn').first();
            await expect(mobBtn).toBeVisible({ timeout: 15_000 });
            const metrics = await mobBtn.evaluate((el) => {
              const rect = el.getBoundingClientRect();
              const after = getComputedStyle(el, '::after');
              const top = Number.parseFloat(after.top) || 0;
              const bottom = Number.parseFloat(after.bottom) || 0;
              const hitHeight = after.content !== 'none' ? rect.height - top - bottom : rect.height;
              return { visualHeight: rect.height, hitHeight };
            });
            expect(metrics.visualHeight).toBeGreaterThanOrEqual(28);
            expect(metrics.hitHeight).toBeGreaterThanOrEqual(44);

            await mobBtn.click();
            await expect(mobBtn).toHaveCount(0, { timeout: 15_000 });
          },
        );
        await expect(mobilePage.getByTestId(`gateway-active-route-${gatewayId}`)).toBeVisible({ timeout: 15_000 });
        mobileGuard.assertClean();
      } finally {
        mobileGuard.dispose();
        await mobileCtx.close();
      }

      guard.assertClean();
    } finally {
      guard.dispose();
      await liveMobile?.close();
      await live.close();
      await stack.close();
    }
  });

  test('TC-RLY-L3-02: Preserves non-revoked identity across logout/relogin, and auto-rotates revoked identity in instances[*].devices', async ({
    page,
  }) => {
    const stack = await startRelayE2EStack();
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);
    try {
      const gatewayId = await loginCloudAndGateway({ page, liveBaseUrl: live.baseUrl, stack, guard });
      const d1 = stack.getStats().authorizedDevices[0];
      expect(d1?.deviceId).toMatch(/^[0-9a-f]{24}$/i);

      // Negative control: logout WITHOUT revoking d1 -> relogin via Settings Cloud card preserves exact d1
      await page.getByTestId('cloud-logout-btn').click();
      await page.getByTestId('gateway-logout-confirm-btn').click();
      await expect(page.getByTestId('gateway-cloud-pitch-card')).toBeVisible({ timeout: 15_000 });

      const authBeforeControl = stack.getStats().deviceAuthCalls;
      await page.getByTestId('gateway-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-auth-subpage')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
      await page.getByTestId('onboard-cloud-password-input').fill(stack.password);
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-cloud-login-btn').click();
          await expect(page.getByTestId('gateway-cloud-signedin-card')).toBeVisible({ timeout: 15_000 });
        },
      );
      await expect.poll(() => stack.getStats().deviceAuthCalls, { timeout: 15_000 }).toBeGreaterThan(authBeforeControl);
      const controlDevices = stack.getStats().authorizedDevices;
      expect(controlDevices.some((d) => d.deviceId === d1.deviceId)).toBe(true);
      expect(controlDevices.every((d) => d.deviceId === d1.deviceId)).toBe(true);

      // Positive path: logout, revoke d1 (only in instances[*].devices + reject d1 pubkey in POP), then relogin
      await page.getByTestId('cloud-logout-btn').click();
      await page.getByTestId('gateway-logout-confirm-btn').click();
      await expect(page.getByTestId('gateway-cloud-pitch-card')).toBeVisible({ timeout: 15_000 });

      stack.seedRevokedDevice(d1.deviceId, d1.clientPubKeyHex);
      stack.seedUnauthorizedClientPubKey(d1.clientPubKeyHex);
      const authBeforeRotated = stack.getStats().deviceAuthCalls;

      await page.getByTestId('gateway-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-auth-subpage')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
      await page.getByTestId('onboard-cloud-password-input').fill(stack.password);
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-cloud-login-btn').click();
          await expect(page.getByTestId('gateway-cloud-signedin-card')).toBeVisible({ timeout: 15_000 });
        },
      );
      await expect.poll(() => stack.getStats().deviceAuthCalls, { timeout: 15_000 }).toBeGreaterThan(authBeforeRotated);

      await expect(page.getByTestId('relay-reauthorize-device-btn')).toHaveCount(0);
      await expect(page.getByTestId('gateway-settings-panel')).not.toContainText('UNAUTHORIZED_CLIENT');

      const d2 = stack.getStats().authorizedDevices.find((d) => d.deviceId !== d1.deviceId);
      expect(d2).toBeTruthy();

      await page.getByTestId(`gateway-reauth-btn-${gatewayId}`).click();
      await page.getByTestId(`gateway-reauth-username-${gatewayId}`).fill(stack.gatewayUsername);
      await page.getByTestId(`gateway-reauth-password-${gatewayId}`).fill(stack.gatewayPassword);
      await page.getByTestId(`gateway-reauth-submit-${gatewayId}`).click();
      await expect(page.getByTestId(`gateway-active-route-${gatewayId}`)).toBeVisible({ timeout: 15_000 });

      await page.keyboard.press('Escape');
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await input.fill('Auto Rotated Relogin Chat');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText(
        'L3 Echo [RelayE2E]: Auto Rotated Relogin Chat',
        { timeout: 15_000 },
      );

      guard.assertClean();
    } finally {
      guard.dispose();
      await live.close();
      await stack.close();
    }
  });

  test('TC-RLY-L3-03: Strict session binding 403 SESSION_DEVICE_MISMATCH signs out cleanly and preserves rotated D2 across relogin', async ({
    page,
  }) => {
    const stack = await startRelayE2EStack({ strictSessionBinding: true });
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: stack.controlPlaneUrl });
    const guard = attachPageErrorGuard(page);
    try {
      const gatewayId = await loginCloudAndGateway({ page, liveBaseUrl: live.baseUrl, stack, guard });
      const d1 = stack.getStats().authorizedDevices[0];
      expect(d1?.deviceId).toMatch(/^[0-9a-f]{24}$/i);

      // Trigger UNAUTHORIZED_CLIENT while session is strictly bound to d1
      const enableSwitch = page.getByTestId(`gateway-enable-switch-${gatewayId}`);
      await enableSwitch.click();
      await expect(enableSwitch).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 });
      stack.seedUnauthorizedClientPubKey(d1.clientPubKeyHex);

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/)/, statuses: [401, 403] },
        async () => {
          await enableSwitch.click();
          const reauthBtn = page.getByTestId('relay-reauthorize-device-btn').first();
          await expect(reauthBtn).toBeVisible({ timeout: 15_000 });

          // Clicking Re-authorize sends rotated D2 -> strict CP returns 403 SESSION_DEVICE_MISMATCH
          await reauthBtn.click();
          await expect(page.getByTestId('gateway-cloud-pitch-card')).toBeVisible({ timeout: 15_000 });
          await expect(page.getByTestId('gateway-cloud-auth-error')).toContainText('SESSION_DEVICE_MISMATCH');
        },
      );

      const rejectedIds = stack.getStats().sessionMismatchDeviceIds;
      expect(rejectedIds.length).toBeGreaterThanOrEqual(1);
      const expectedD2 = rejectedIds[0];
      expect(expectedD2).not.toBe(d1.deviceId);

      // Re-login via card CTA -> must reuse exact expectedD2 without regenerating D3 (d1 stays blocked in POP)
      await page.getByTestId('gateway-cloud-login-btn').click();
      await expect(page.getByTestId('gateway-cloud-auth-subpage')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(stack.email);
      await page.getByTestId('onboard-cloud-password-input').fill(stack.password);
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/)/, statuses: [401, 403] },
        async () => {
          await page.getByTestId('onboard-cloud-login-btn').click();
          await expect(page.getByTestId('gateway-cloud-signedin-card')).toBeVisible({ timeout: 15_000 });
        },
      );

      await expect(page.getByTestId(`gateway-active-route-${gatewayId}`)).toBeVisible({ timeout: 15_000 });
      const activeDevs = stack.getStats().authorizedDevices;
      expect(activeDevs.some((d) => d.deviceId === expectedD2)).toBe(true);
      expect(activeDevs.some((d) => d.deviceId !== d1.deviceId && d.deviceId !== expectedD2)).toBe(false);

      await page.keyboard.press('Escape');
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await input.fill('Strict Session Mismatch Recovered');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText(
        'L3 Echo [RelayE2E]: Strict Session Mismatch Recovered',
        { timeout: 15_000 },
      );

      guard.assertClean();
    } finally {
      guard.dispose();
      await live.close();
      await stack.close();
    }
  });
});

test.describe('L3 09D · Zero-Modal Gateway Limit (max_gateways=2): Offline Creds, Swap & Real E2EE Handover', () => {
  test('desktop zero-modal login, offline credential save, settings relay swap -> live chat echo, and mobile swap', async ({
    page,
    browser,
  }) => {
    const multi = await startMultiRelayE2EStack({
      maxGateways: 2,
      instances: [
        {
          instanceId: 'inst_cap_a',
          displayName: 'AlphaGW',
          hostname: 'alpha-cap.local',
          gatewayTag: 'AlphaGW',
          installId: 'install_cap_a',
          gatewayUsername: 'admin',
          gatewayPassword: 'cap-a-password',
          routePolicy: 'relay-only',
          endpoints: [],
          relayEnabled: true,
        },
        {
          instanceId: 'inst_cap_b',
          displayName: 'BetaGW',
          hostname: 'beta-cap.local',
          gatewayTag: 'BetaGW',
          installId: 'install_cap_b',
          gatewayUsername: 'admin',
          gatewayPassword: 'cap-b-password',
          routePolicy: 'relay-only',
          endpoints: [],
          relayEnabled: true,
        },
        {
          instanceId: 'inst_cap_c',
          displayName: 'GammaGW',
          hostname: 'gamma-cap.local',
          gatewayTag: 'GammaGW',
          installId: 'install_cap_c',
          gatewayUsername: 'admin',
          gatewayPassword: 'cap-c-password',
          routePolicy: 'relay-only',
          endpoints: [],
          relayEnabled: false,
        },
      ],
    });
    const live = await startEphemeralBrowserLive({ controlPlaneUrl: multi.controlPlaneUrl });
    let liveMobile = null;
    const guard = attachPageErrorGuard(page);

    try {
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('onboard-cloud-entry-btn').click();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill(multi.email);
      await page.getByTestId('onboard-cloud-password-input').fill(multi.password);

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401, 403] },
        async () => {
          await page.getByTestId('onboard-cloud-login-btn').click();
          await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
        },
      );

      // Zero-modal workspace invariant: no blocking modal or client-limit popup on over-quota login
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expect(page.getByTestId('relay-client-limit-modal')).toHaveCount(0);

      // Open Settings -> Gateways: account card shows 2/2, GammaGW paused with switch CTA
      await openDesktopGatewaySettings(page);
      const openAccessBtn = page.getByTestId('gateway-open-relay-access-btn');
      await expect(openAccessBtn).toBeVisible({ timeout: 15_000 });
      await expect(openAccessBtn).toContainText('2/2');

      // Authenticate AlphaGW -> live Relay E2EE connection
      await page.getByTestId('gateway-reauth-btn-relay_inst_cap_a').click();
      await page.getByTestId('gateway-reauth-username-relay_inst_cap_a').fill('admin');
      await page.getByTestId('gateway-reauth-password-relay_inst_cap_a').fill('cap-a-password');
      await page.getByTestId('gateway-reauth-submit-relay_inst_cap_a').click();
      await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('gateway-active-route-relay_inst_cap_a')).toBeVisible({ timeout: 15_000 });

      // Save GammaGW credentials offline via its Manage subpage while paused (no Noise handshake yet)
      await expect(page.getByTestId('gateway-switch-relay-btn-relay_inst_cap_c')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('gateway-row-body-relay_inst_cap_c').click();
      await page.getByTestId('gateway-manage-credentials-btn').click();
      await expect(page.getByTestId('gateway-reauth-paused-hint')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('gateway-reauth-username-relay_inst_cap_c').fill('admin');
      await page.getByTestId('gateway-reauth-password-relay_inst_cap_c').fill('cap-c-password');
      await page.getByTestId('gateway-reauth-submit-relay_inst_cap_c').click();
      await expect(page.getByTestId('gateway-reauth-dialog')).toHaveCount(0, { timeout: 15_000 });
      expect(multi.getStats().byInstance.inst_cap_c.noiseHandshakes).toBe(0);
      await page.getByTestId('gateway-subpage-back-btn').click();

      // Click switch CTA on GammaGW -> Relay Access subpage with swap banner & locked Gamma switch
      await page.getByTestId('gateway-switch-relay-btn-relay_inst_cap_c').click();
      await expect(page.getByTestId('gateway-relay-access-subpage')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-relay-access-swap-banner')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('gateway-relay-access-quota-badge')).toContainText('2 / 2');
      const gammaSwitch = page.getByTestId('gateway-relay-access-switch-inst_cap_c');
      const betaSwitch = page.getByTestId('gateway-relay-access-switch-inst_cap_b');
      await expect(gammaSwitch).toBeDisabled();

      // Swap BetaGW OFF -> GammaGW ON -> Save & Apply
      await betaSwitch.click();
      await expect(page.getByTestId('gateway-relay-access-quota-badge')).toContainText('1 / 2');
      await expect(gammaSwitch).toBeEnabled();
      await gammaSwitch.click();
      await expect(page.getByTestId('gateway-relay-access-quota-badge')).toContainText('2 / 2');

      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|__relay\/)/, statuses: [401, 403] },
        async () => {
          await page.getByTestId('gateway-relay-access-save-btn').click();
          await expect(page.getByTestId('gateway-relay-access-subpage')).toHaveCount(0, { timeout: 15_000 });
        },
      );

      await expect
        .poll(() => multi.getStats().relayAccessUpdates.at(-1)?.slice().sort(), { timeout: 10_000 })
        .toEqual(['inst_cap_a', 'inst_cap_c']);

      // GammaGW connects automatically using offline-saved credentials (zero password re-prompt!)
      await expect(page.getByTestId('gateway-active-route-relay_inst_cap_c')).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(() => multi.getStats().byInstance.inst_cap_c.noiseHandshakes, { timeout: 20_000 })
        .toBeGreaterThanOrEqual(1);

      // Switch workspace to GammaGW session and verify real encrypted chat reply
      await page.keyboard.press('Escape');
      const gammaSession = page.getByTestId('react-left-rail').locator('.session-item', { hasText: 'GammaGW' }).first();
      await expect(gammaSession).toBeVisible({ timeout: 15_000 });
      await gammaSession.click();
      const input = page.locator('#dock-prompt-input');
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await input.fill('Gamma Live After Relay Swap');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText(
        'L3 Echo [GammaGW]: Gamma Live After Relay Swap',
        { timeout: 15_000 },
      );

      // Isolated Mobile (390x844) flow: verify no horizontal overflow and swap GammaGW -> BetaGW
      liveMobile = await startEphemeralBrowserLive({ controlPlaneUrl: multi.controlPlaneUrl });
      const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
      const mobilePage = await mobileCtx.newPage();
      const mobileGuard = attachPageErrorGuard(mobilePage);
      try {
        await mobilePage.goto(`${liveMobile.baseUrl}/?shell=mobile&reset=1`);
        await expect(mobilePage.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 15_000 });
        await mobilePage.getByTestId('onboard-cloud-entry-btn').click();
        await mobilePage.getByTestId('onboard-toggle-auth-mode').click();
        await mobilePage.getByTestId('onboard-cloud-email-input').fill(multi.email);
        await mobilePage.getByTestId('onboard-cloud-password-input').fill(multi.password);
        await mobileGuard.allowExpectedHttpErrors(
          { urlPattern: /\/(?:__gw\/auth|__relay\/|auth\/password-login)/, statuses: [401, 403] },
          async () => {
            await mobilePage.getByTestId('onboard-cloud-login-btn').click();
            await expect(mobilePage.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
          },
        );
        await mobilePage.getByTestId('mobile-settings-trigger').click();
        await mobilePage.getByTestId('mobile-settings-row-gateway').click();
        await mobilePage.getByTestId('gateway-open-relay-access-btn').click();
        await expect(mobilePage.getByTestId('gateway-relay-access-subpage')).toBeVisible({ timeout: 10_000 });
        await assertNoHorizontalOverflow(mobilePage, 'mobile relay access subpage');

        await mobilePage.getByTestId('gateway-relay-access-switch-inst_cap_c').click();
        await expect(mobilePage.getByTestId('gateway-relay-access-quota-badge')).toContainText('1 / 2');
        await mobilePage.getByTestId('gateway-relay-access-switch-inst_cap_b').click();
        await expect(mobilePage.getByTestId('gateway-relay-access-quota-badge')).toContainText('2 / 2');

        await mobileGuard.allowExpectedHttpErrors(
          { urlPattern: /\/(?:__gw\/auth|__relay\/)/, statuses: [401, 403] },
          async () => {
            await mobilePage.getByTestId('gateway-relay-access-save-btn').click();
            await expect(mobilePage.getByTestId('gateway-relay-access-subpage')).toHaveCount(0, { timeout: 15_000 });
          },
        );
        await expect
          .poll(() => multi.getStats().relayAccessUpdates.at(-1)?.slice().sort(), { timeout: 10_000 })
          .toEqual(['inst_cap_a', 'inst_cap_b']);
        mobileGuard.assertClean();
      } finally {
        mobileGuard.dispose();
        await mobileCtx.close();
      }

      guard.assertClean();
    } finally {
      guard.dispose();
      await liveMobile?.close();
      await live.close();
      await multi.close();
    }
  });
});
