import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  attachPageErrorGuard,
  connectFirstDirectGateway,
} from './harness/ui-helpers.mjs';

test.describe('L3 04 · Chat Streaming, Empty Model Clearing & Single-Use Ticket Reconnect Recovery', () => {
  let gw;
  let live;

  test.beforeAll(async () => {
    gw = await createEphemeralGateway({ tag: 'StreamGW', initialModel: 'gpt-4o-mini' });
    live = await startEphemeralBrowserLive();
  });

  test.afterAll(async () => {
    await live?.close();
    await gw?.close();
  });

  test('streams prompt reply, clears stale model on empty catalog, interrupts slow turn, and recovers from WS drop with fresh ticket', async ({ page }) => {
    const guard = attachPageErrorGuard(page);
    try {
      await connectFirstDirectGateway(page, live.baseUrl, gw);

      // 1. Open active session and verify model selector shows real gateway model
      const leftRail = page.getByTestId('react-left-rail');
      const sessItem = leftRail.locator('.session-item', { hasText: 'StreamGW Active Session' }).first();
      await expect(sessItem).toBeVisible({ timeout: 15_000 });
      await sessItem.click();
      await expect(page.locator('#conversation-stream')).toContainText('Initial reply from StreamGW', {
        timeout: 15_000,
      });
      await expect(page.locator('#dock-model-selector-btn')).toContainText('GPT-4o Mini', {
        timeout: 10_000,
      });

      // 2. Submit a real streaming prompt and assert reply completes
      const input = page.locator('#dock-prompt-input');
      await input.fill('Ping L3 Stream');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#conversation-stream')).toContainText('L3 Echo [StreamGW]: Ping L3 Stream', {
        timeout: 15_000,
      });

      // 3. Submit a slow streaming turn and interrupt via stop button -> verify session.interrupt RPC hits gateway
      await input.fill('[SLOW] Cancel Me');
      await page.locator('#dock-send-btn').click();
      await expect(page.locator('#dock-stop-btn')).toBeVisible({ timeout: 10_000 });
      await page.locator('#dock-stop-btn').click();
      await expect(page.locator('#dock-send-btn')).toBeVisible({ timeout: 10_000 });
      await expect
        .poll(() => gw.getRequestCounts().rpcCalls.includes('session.interrupt'), { timeout: 5_000 })
        .toBe(true);

      // 4. Simulate WS drop -> stage stays preserved (no onboarding flash), mints fresh WS ticket, and auto-recovers
      const before = gw.getRequestCounts();
      gw.dropAllSockets();
      await expect
        .poll(() => gw.getRequestCounts().wsConnect, { timeout: 15_000 })
        .toBeGreaterThan(before.wsConnect);
      expect(gw.getRequestCounts().wsTicket).toBeGreaterThan(before.wsTicket);
      expect(gw.getRequestCounts().reusedTicketRejects).toBe(0);
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0);
      await expect(page.locator('#dock-prompt-input')).toBeEnabled({ timeout: 15_000 });

      // 5. Switch gateway to empty model catalog -> refreshing models via real popover button clears stale model label
      gw.setEmptyModels(true);
      await page.locator('#dock-model-selector-btn').click();
      const refreshBtn = page.locator('#btn-refresh-models');
      await expect(refreshBtn).toBeVisible({ timeout: 10_000 });
      await refreshBtn.click();
      await expect(page.locator('#dock-model-selector-btn')).not.toContainText('GPT-4o Mini', {
        timeout: 15_000,
      });

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
