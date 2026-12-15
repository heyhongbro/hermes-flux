import { test, expect } from './harness/pw.mjs';
import {
  createEphemeralCloudPlane,
  createEphemeralGateway,
  startEphemeralBrowserLive,
} from './harness/ephemeral-gateway-harness.mjs';
import {
  assertNoHorizontalOverflow,
  attachPageErrorGuard,
} from './harness/ui-helpers.mjs';

test.describe('L3 08 · Opt-in Telemetry & Privacy Controls (Desktop + Mobile)', () => {
  let gw;
  let cloud;
  let live;

  test.beforeAll(async () => {
    gw = await createEphemeralGateway({ tag: 'Tele' });
    cloud = await createEphemeralCloudPlane();
    live = await startEphemeralBrowserLive({
      controlPlaneUrl: cloud.baseUrl,
      suppressTelemetryPrompt: false,
    });
  });

  test.afterAll(async () => {
    await live?.close();
    await gw?.close();
    await cloud?.close();
  });

  test('TTT-L3-DESKTOP-01/02: Default opt-out telemetry delivery (no modal), Settings toggle, reset persistence & opt-out timer cancellation', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'desktop viewport test');
    test.setTimeout(60_000);
    cloud.clearTelemetryRequests();
    const guard = attachPageErrorGuard(page);

    try {
      // Install Playwright clock (unpaused) so we can deterministically fast-forward past the 20s startup delay window
      await page.clock.install();

      // 1. Onboarding visible -> telemetry consent modal MUST NOT appear
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
      await expect(page.getByTestId('telemetry-consent-modal')).toHaveCount(0);

      // Connect direct gateway -> onboarding closes -> still NO consent modal; default-on startup ping delivers after 20s
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl.replace(/^https?:\/\//, ''));
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('telemetry-consent-modal')).toHaveCount(0);

      await page.clock.fastForward(22_000);
      await expect
        .poll(() => cloud.getTelemetryRequests().length, { timeout: 10_000 })
        .toBeGreaterThanOrEqual(1);

      const firstReq = cloud.getTelemetryRequests()[0];
      expect(firstReq.headers.cookie).toBeUndefined();
      expect(firstReq.headers.authorization).toBeUndefined();
      expect(firstReq.body.schema_version).toBe(1);
      expect(firstReq.body.anon_id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(JSON.stringify(firstReq.body).includes('"message"')).toBe(false);

      // 2. Verify Settings shows switch ON by default and diagnostic buttons are hidden
      await page.locator('#rail-open-settings-btn').click();
      await expect(page.getByTestId('settings-dialog')).toBeVisible();
      const optSwitch = page.getByTestId('telemetry-opt-in-switch');
      await expect(optSwitch).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId('telemetry-recent-btn')).toHaveCount(0);
      await expect(page.getByTestId('telemetry-reset-id-btn')).toHaveCount(0);
      await expect(page.getByTestId('telemetry-export-btn')).toHaveCount(0);
      await page.keyboard.press('Escape');

      // 3. Reload while opted-in (arms pending 20s startupTimer), immediately toggle OFF before 20s elapses,
      //    then fast-forward past the 20s window to prove the pending timer was cancelled and zero packets ever send
      cloud.clearTelemetryRequests();
      await page.reload();
      await expect(page.locator('#rail-open-settings-btn')).toBeVisible({ timeout: 15_000 });
      await page.locator('#rail-open-settings-btn').click();
      await expect(page.getByTestId('telemetry-opt-in-switch')).toHaveAttribute('aria-checked', 'true');
      await page.getByTestId('telemetry-opt-in-switch').click();
      await expect(page.getByTestId('telemetry-opt-in-switch')).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('Escape');

      await page.clock.fastForward(25_000);
      await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
      expect(cloud.getTelemetryRequests().length).toBe(0);

      // Reload while opted-out and fast-forward past 20s window -> still 0 packets
      await page.reload();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
      await page.clock.fastForward(25_000);
      await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
      expect(cloud.getTelemetryRequests().length).toBe(0);

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  // Note: Mobile L3 tests validate the Web Shell + Mock hermesMobile Bridge contract.
  // Real Android/Capacitor native storage & lifecycle behavior is covered by packages/mobile/__tests__/adb-telemetry-verifier.mjs.
  test('TTT-L3-MOBILE-CONTRACT-DECLINE: Mobile (390x844) Web Shell + Mock Bridge decline zero-packet guarantee', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'mobile viewport test');
    test.setTimeout(60_000);
    cloud.clearTelemetryRequests();
    const guard = attachPageErrorGuard(page);

    try {
      await page.addInitScript(() => {
        const STATE_KEY = '__cap_telemetry_state';
        const QUEUE_KEY = '__cap_telemetry_queue';
        const handlers = new Set();
        window.hermesMobile = {
          telemetryLoadState: async () => {
            const raw = localStorage.getItem(STATE_KEY);
            return raw ? JSON.parse(raw) : null;
          },
          telemetrySaveState: async (state) => {
            localStorage.setItem(STATE_KEY, JSON.stringify(state));
          },
          telemetryLoadPendingQueue: async () => {
            const raw = localStorage.getItem(QUEUE_KEY);
            return raw ? JSON.parse(raw) : [];
          },
          telemetrySavePendingQueue: async (items) => {
            localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
          },
          onTelemetryLifecycle: (h) => {
            handlers.add(h);
            return () => handlers.delete(h);
          },
        };
        window.__triggerMobileTelemetryPause = async () => {
          for (const h of handlers) await h.onPause?.();
        };
        window.__triggerMobileTelemetryResume = async () => {
          for (const h of handlers) await h.onResume?.();
        };
      });

      await page.goto(`${live.baseUrl}/?shell=mobile&reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl.replace(/^https?:\/\//, ''));
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });

      await expect(page.getByTestId('telemetry-consent-modal')).toHaveCount(0);
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-general').click();
      await expect(page.getByTestId('mobile-telemetry-opt-in-switch')).toHaveAttribute('aria-checked', 'true');
      await page.getByTestId('mobile-telemetry-opt-in-switch').click();
      await expect(page.getByTestId('mobile-telemetry-opt-in-switch')).toHaveAttribute('aria-checked', 'false');
      cloud.clearTelemetryRequests();

      await page.evaluate(() => window.__triggerMobileTelemetryPause());
      await page.evaluate(() => window.__triggerMobileTelemetryResume());
      expect(cloud.getTelemetryRequests().length).toBe(0);

      await page.reload();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('telemetry-consent-modal')).toHaveCount(0);
      expect(cloud.getTelemetryRequests().length).toBe(0);

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('TTT-L3-MOBILE-CONTRACT-01/02: Mobile (390x844) Web Shell + Mock Bridge telemetry storage, pause/resume queue flush, and MobileSettingsPage parity', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'mobile viewport test');
    test.setTimeout(60_000);
    cloud.clearTelemetryRequests();
    const guard = attachPageErrorGuard(page);

    try {
      // Inject Capacitor-compatible mock hermesMobile telemetry bridge before app boot
      await page.addInitScript(() => {
        const STATE_KEY = '__cap_telemetry_state';
        const QUEUE_KEY = '__cap_telemetry_queue';
        const handlers = new Set();
        window.hermesMobile = {
          telemetryLoadState: async () => {
            const raw = localStorage.getItem(STATE_KEY);
            return raw ? JSON.parse(raw) : null;
          },
          telemetrySaveState: async (state) => {
            localStorage.setItem(STATE_KEY, JSON.stringify(state));
          },
          telemetryLoadPendingQueue: async () => {
            const raw = localStorage.getItem(QUEUE_KEY);
            return raw ? JSON.parse(raw) : [];
          },
          telemetrySavePendingQueue: async (items) => {
            localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
          },
          onTelemetryLifecycle: (h) => {
            handlers.add(h);
            return () => handlers.delete(h);
          },
        };
        window.__triggerMobileTelemetryPause = async () => {
          for (const h of handlers) await h.onPause?.();
        };
        window.__triggerMobileTelemetryResume = async () => {
          for (const h of handlers) await h.onResume?.();
        };
      });

      await page.goto(`${live.baseUrl}/?shell=mobile&reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl.replace(/^https?:\/\//, ''));
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });

      // No consent modal shown; telemetry is enabled by default
      await expect(page.getByTestId('telemetry-consent-modal')).toHaveCount(0);

      // Pause persists armed startup payload into Capacitor queue with 0 network packets; Resume flushes immediately
      await page.evaluate(() => window.__triggerMobileTelemetryPause());
      expect(cloud.getTelemetryRequests().length).toBe(0);
      const queuedCount = await page.evaluate(() => JSON.parse(localStorage.getItem('__cap_telemetry_queue') || '[]').length);
      expect(queuedCount).toBeGreaterThanOrEqual(1);

      await page.evaluate(() => window.__triggerMobileTelemetryResume());
      await expect
        .poll(() => cloud.getTelemetryRequests().length, { timeout: 10_000 })
        .toBe(queuedCount);
      const flushed = cloud.getTelemetryRequests();
      const startupReq = flushed.find((r) => Boolean(r.body?.startup)) ?? flushed[0];
      expect(startupReq.body.schema_version).toBe(1);
      expect(startupReq.headers.cookie).toBeUndefined();
      expect(JSON.stringify(startupReq.body).includes('"message"')).toBe(false);

      // Open Mobile Settings -> General -> verify privacy controls parity & zero horizontal overflow
      await page.getByTestId('mobile-settings-trigger').click();
      await page.getByTestId('mobile-settings-row-general').click();
      await expect(page.getByTestId('mobile-telemetry-opt-in-switch')).toHaveAttribute('aria-checked', 'true');
      await assertNoHorizontalOverflow(page);

      await expect(page.getByTestId('mobile-telemetry-recent-btn')).toHaveCount(0);
      await expect(page.getByTestId('mobile-telemetry-reset-id-btn')).toHaveCount(0);
      await expect(page.getByTestId('mobile-telemetry-export-btn')).toHaveCount(0);

      await page.getByTestId('mobile-telemetry-opt-in-switch').click();
      await expect(page.getByTestId('mobile-telemetry-opt-in-switch')).toHaveAttribute('aria-checked', 'false');

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
