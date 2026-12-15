import { test, expect } from './harness/pw.mjs';
import { startEphemeralBrowserLive } from './harness/ephemeral-gateway-harness.mjs';
import { startRelayE2EStack } from './harness/relay-e2e-stack.mjs';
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
