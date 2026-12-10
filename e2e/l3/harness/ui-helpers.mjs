import { expect } from './pw.mjs';

export function attachPageErrorGuard(page) {
  const errors = [];
  const onPageError = (err) => errors.push(`pageerror: ${err?.message || String(err)}`);
  const onConsoleError = (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      // Ignore expected failed network probe logs when testing wrong credentials
      if (!text.includes('401') && !text.includes('Failed to load resource')) {
        errors.push(`console.error: ${text}`);
      }
    }
  };
  page.on('pageerror', onPageError);
  page.on('console', onConsoleError);
  return {
    assertClean: () => expect(errors, `Unexpected runtime errors: ${errors.join(' | ')}`).toEqual([]),
    dispose: () => {
      page.off('pageerror', onPageError);
      page.off('console', onConsoleError);
    },
  };
}

export async function assertNoHorizontalOverflow(page) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`,
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

export async function connectFirstDirectGateway(page, baseUrl, gw) {
  await page.goto(`${baseUrl}/?reset=1`);
  await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible();
  const hostInput = page.getByTestId('onboard-direct-host');
  await hostInput.fill(gw.baseUrl.replace(/^https?:\/\//, ''));
  await page.getByTestId('onboard-direct-user').fill(gw.username);
  await page.getByTestId('onboard-direct-pass').fill(gw.password);
  await page.getByTestId('onboard-connect-btn').click();
  await expect(page.getByTestId('gateway-onboarding-flow')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('#rail-gateway-health-btn')).toBeVisible();
}

export async function openDesktopGatewaySettings(page) {
  await page.locator('#rail-open-settings-btn').click();
  const dialog = page.getByTestId('settings-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-settings-section="gateway"]').click();
  await expect(page.getByTestId('gateway-settings-panel')).toBeVisible();
}

export async function closeSettingsDialog(page) {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
}

export async function addLocalGatewayInSettings(page, gw, displayName) {
  await page.getByTestId('gateway-add-btn').click();
  const choice = page.getByTestId('gateway-add-choice-dialog');
  const direct = page.getByTestId('gateway-direct-subpage');
  await expect(choice.or(direct)).toBeVisible();
  if (await choice.isVisible()) {
    await page.getByTestId('gateway-choice-local-btn').click();
    await expect(direct).toBeVisible();
  }
  if (displayName) {
    await page.getByTestId('gateway-form-name').fill(displayName);
  }
  await page.getByTestId('gateway-form-url').fill(gw.baseUrl);
  await page.getByTestId('gateway-form-username').fill(gw.username);
  await page.getByTestId('gateway-form-password').fill(gw.password);
  await page.getByTestId('gateway-form-save').click();
  await expect(page.getByTestId('gateway-direct-subpage')).toHaveCount(0, { timeout: 15_000 });
}
