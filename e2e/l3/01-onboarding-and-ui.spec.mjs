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

test.describe('L3 01 · Onboarding & Headless UI Geometry (Desktop + Mobile)', () => {
  let gw;
  let cloud;
  let live;

  test.beforeAll(async () => {
    gw = await createEphemeralGateway({ tag: 'Onboard' });
    cloud = await createEphemeralCloudPlane();
    live = await startEphemeralBrowserLive({ controlPlaneUrl: cloud.baseUrl });
  });

  test.afterAll(async () => {
    await live?.close();
    await gw?.close();
    await cloud?.close();
  });

  test('Desktop (1280x800): onboarding geometry, invalid credentials rejection, direct connect, and Cloud password login', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'desktop viewport test');
    const guard = attachPageErrorGuard(page);
    try {
      await page.goto(`${live.baseUrl}/?reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Verify both primary CTA buttons fit inside viewport
      for (const id of ['onboard-connect-btn', 'onboard-cloud-entry-btn']) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box).toBeTruthy();
        expect(box.x + box.width).toBeLessThanOrEqual(1280);
      }

      // Invalid password keeps user on onboarding with explicit feedback
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl.replace(/^https?:\/\//, ''));
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill('wrong-password');
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|auth\/password-login)/, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-connect-btn').click();
          await expect(page.getByTestId('onboard-direct-feedback')).toBeVisible({ timeout: 10_000 });
        },
      );
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();

      // Cloud password login against local ephemeral Cloud Plane works cleanly
      await page.getByTestId('onboard-cloud-entry-btn').click();
      await expect(page.getByTestId('onboard-cloud-auth')).toBeVisible();
      await page.getByTestId('onboard-toggle-auth-mode').click();
      await page.getByTestId('onboard-cloud-email-input').fill('l3-desktop@example.com');
      await page.getByTestId('onboard-cloud-password-input').fill(cloud.password);
      await page.getByTestId('onboard-cloud-login-btn').click();
      await expect(page.getByTestId('onboard-plugin-wizard')).toBeVisible({ timeout: 10_000 });

      // Valid direct connect enters Desktop workspace cleanly
      await page.goto(`${live.baseUrl}/?reset=1`);
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl.replace(/^https?:\/\//, ''));
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
      await assertNoHorizontalOverflow(page);
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });

  test('Mobile (390x844 ?shell=mobile): tabbed onboarding, invalid credentials rejection, direct connect, and session entry without overflow', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'mobile viewport test');
    const guard = attachPageErrorGuard(page);
    try {
      await page.goto(`${live.baseUrl}/?shell=mobile&reset=1`);
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
      await expect(page.getByTestId('onboard-mobile-mode-tabs')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Switch between Cloud tab and Direct Connect tab on mobile
      await expect(page.getByTestId('onboard-mobile-cloud-panel')).toBeVisible();
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      await page.getByTestId('onboard-mobile-tab-cloud').click();
      await expect(page.getByTestId('onboard-mobile-cloud-panel')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Invalid direct credentials are rejected cleanly on mobile
      await page.getByTestId('onboard-mobile-tab-direct').click();
      await expect(page.getByTestId('onboard-mobile-direct-screen')).toBeVisible();
      await page.getByTestId('onboard-direct-host').fill(gw.baseUrl.replace(/^https?:\/\//, ''));
      await page.getByTestId('onboard-direct-user').fill(gw.username);
      await page.getByTestId('onboard-direct-pass').fill('wrong-mobile-pass');
      await guard.allowExpectedHttpErrors(
        { urlPattern: /\/(?:__gw\/auth|auth\/password-login)/, statuses: [401] },
        async () => {
          await page.getByTestId('onboard-connect-btn').click();
          await expect(page.getByTestId('onboard-direct-feedback')).toBeVisible({ timeout: 10_000 });
        },
      );
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();

      // Valid direct login on mobile enters Home and opens active session chat
      await page.getByTestId('onboard-direct-pass').fill(gw.password);
      await page.getByTestId('onboard-connect-btn').click();
      await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('mobile-settings-trigger')).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);

      const sessionRow = page.locator('[data-section="sessions"] .m-entity-row', {
        hasText: 'Onboard Active Session',
      }).first();
      await expect(sessionRow).toBeVisible({ timeout: 15_000 });
      await sessionRow.click();
      await expect(page.locator('#conversation-stream')).toContainText('Initial reply from Onboard', {
        timeout: 15_000,
      });
      await expect(page.locator('textarea.m-composer__textarea')).toBeEnabled({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);

      guard.assertClean();
    } finally {
      guard.dispose();
    }
  });
});
