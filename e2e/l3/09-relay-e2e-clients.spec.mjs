import { test, expect } from './harness/pw.mjs';
import { startEphemeralBrowserLive } from './harness/ephemeral-gateway-harness.mjs';
import { startMultiRelayE2EStack, startRelayE2EStack } from './harness/relay-e2e-stack.mjs';
import { attachPageErrorGuard, openDesktopGatewaySettings } from './harness/ui-helpers.mjs';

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
      const relayOnlyBtn = page.locator('button:has-text("仅中继"), button:has-text("Relay Only")').first();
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
