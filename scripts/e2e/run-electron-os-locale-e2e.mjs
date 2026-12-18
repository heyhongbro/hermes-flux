#!/usr/bin/env node
/**
 * Real Electron Multi-OS Locale Auto-Detection & OTP Locale Propagation E2E.
 * Runs cleanly on Windows, macOS, and Linux (`ubuntu-latest` under xvfb).
 *
 * Verifies against real Electron renderer + UI interactions + IPC + Control Plane stack:
 *   1. Chinese OS locale -> auto-detects `zh-CN`, renders Chinese UI copy, and clicking
 *      onboarding Cloud OTP flow sends `locale: 'zh-CN'` + `accept-language: zh-CN`.
 *   2. Non-Chinese OS locale (`ja-JP`, `fr-FR`) -> falls back to `en-US`, renders English
 *      UI copy, and clicking onboarding Cloud OTP flow sends `locale: 'en-US'` + `accept-language: en-US`.
 *   3. Switching back to `zh-CN` OS locale restores Chinese UI + OTP locale `zh-CN`.
 *   4. Switching language manually via real Settings UI -> General -> Language persists
 *      across Electron reopen under `en-US` OS locale and propagates `zh-CN` OTP locale.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect } from '@playwright/test';
import { startRelayE2EStack } from '../../e2e/l3/harness/relay-e2e-stack.mjs';
import { attachPageErrorGuard } from '../../e2e/l3/harness/ui-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const MAIN_ENTRY = path.join(REPO_ROOT, 'packages/desktop/dist/main/index.js');

async function assertVisibleOnboardingLocale(page, expectedDocLang) {
  const docLang = await page.evaluate(() => document.documentElement.lang);
  assert.equal(docLang, expectedDocLang, `Expected <html lang="${expectedDocLang}">, got ${docLang}`);
  const flow = page.getByTestId('gateway-onboarding-flow');
  const cloudBtn = page.getByTestId('onboard-cloud-entry-btn');
  await expect(flow).toBeVisible({ timeout: 20_000 });
  await expect(cloudBtn).toBeVisible({ timeout: 20_000 });
  if (expectedDocLang === 'zh-CN') {
    await expect(flow).toContainText(/连接到 Hermes Gateway/);
    await expect(cloudBtn).toContainText(/登录 \/ 注册 Hermes Flux Cloud/);
  } else {
    await expect(flow).toContainText(/Connect to Hermes Gateway/);
    await expect(cloudBtn).toContainText(/Sign in or Register — Flux Cloud/);
  }
}

async function triggerOtpViaRealUi(page, email, expectedDocLang) {
  await page.getByTestId('onboard-cloud-entry-btn').click();
  const emailInput = page.getByTestId('onboard-cloud-email-input');
  await expect(emailInput).toBeVisible({ timeout: 10_000 });
  await emailInput.fill(email);
  await page.getByTestId('onboard-send-otp-btn').click();
  const otpVerify = page.getByTestId('onboard-cloud-otp-verify');
  await expect(otpVerify).toBeVisible({ timeout: 15_000 });
  if (expectedDocLang === 'zh-CN') {
    await expect(otpVerify).toContainText(/输入 6 位验证码/);
  } else {
    await expect(otpVerify).toContainText(/Enter 6-digit verification code/);
  }
}

async function launchElectronLocaleCase(opts) {
  let app = null;
  try {
    const posixLang = opts.chromiumLang.replace('-', '_') + '.UTF-8';
    const launchEnv = {
      ...process.env,
      FLUX_USER_DATA_DIR: opts.userDataDir,
      FLUX_RELAY_CONTROL_PLANE_URL: opts.controlPlaneUrl,
      FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      APPDATA: opts.userDataDir,
      XDG_CONFIG_HOME: opts.userDataDir,
      XDG_DATA_HOME: opts.userDataDir,
      ...(process.platform === 'darwin' ? { HOME: opts.userDataDir } : {}),
      ...(process.platform !== 'win32' ? { LANG: posixLang, LC_ALL: posixLang } : {}),
    };
    const appleLangArg = opts.chromiumLang.startsWith('zh') ? '(zh-Hans)' : `(${opts.chromiumLang.split('-')[0]})`;
    const launchArgs = [
      MAIN_ENTRY,
      `--user-data-dir=${opts.userDataDir}`,
      `--lang=${opts.chromiumLang}`,
      ...(process.platform === 'darwin' ? ['-AppleLanguages', appleLangArg] : []),
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    ];
    app = await electron.launch({
      args: launchArgs,
      cwd: REPO_ROOT,
      env: launchEnv,
      timeout: 30_000,
    });

    const page = await app.firstWindow();
    const guard = attachPageErrorGuard(page);
    try {
      await page.waitForLoadState('domcontentloaded');
      await expect(page.getByTestId('gateway-onboarding-flow')).toBeVisible({ timeout: 20_000 });
      await opts.verify(page);
      guard.assertClean();
    } finally {
      guard.dispose();
    }
  } finally {
    if (app) {
      await Promise.race([
        app.close().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
      try { app.process()?.kill('SIGKILL'); } catch {}
    }
  }
}

async function main() {
  if (!fs.existsSync(MAIN_ENTRY)) {
    throw new Error(`Built Electron main entry not found: ${MAIN_ENTRY}. Run "npm run build" first.`);
  }

  const stack = await startRelayE2EStack();
  const sharedUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-flux-locale-e2e-'));
  try {
    // 1. Cold start under zh-CN -> auto zh-CN + visible Chinese UI + real UI OTP request carries zh-CN
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'zh-CN',
      verify: async (page) => {
        await assertVisibleOnboardingLocale(page, 'zh-CN');
        const storedLang = await page.evaluate(() => localStorage.getItem('hermes_flux_lang'));
        assert.equal(storedLang, null, 'Auto-detected cold start must not persist hermes_flux_lang');
        await triggerOtpViaRealUi(page, 'os-zh-1@example.com', 'zh-CN');
      },
    });

    // 2. Reopen SAME userData switched to unsupported ja-JP -> English fallback + visible English UI + real UI OTP en-US
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'ja-JP',
      verify: async (page) => {
        await assertVisibleOnboardingLocale(page, 'en-US');
        const storedLang = await page.evaluate(() => localStorage.getItem('hermes_flux_lang'));
        assert.equal(storedLang, null);
        await triggerOtpViaRealUi(page, 'os-ja@example.com', 'en-US');
      },
    });

    // 3. Reopen SAME userData switched to unsupported fr-FR -> English fallback + visible English UI
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'fr-FR',
      verify: async (page) => {
        await assertVisibleOnboardingLocale(page, 'en-US');
        const storedLang = await page.evaluate(() => localStorage.getItem('hermes_flux_lang'));
        assert.equal(storedLang, null);
      },
    });

    // 4. Reopen SAME userData switched back to zh-CN -> Chinese UI + real UI OTP zh-CN
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'zh-CN',
      verify: async (page) => {
        await assertVisibleOnboardingLocale(page, 'zh-CN');
        const storedLang = await page.evaluate(() => localStorage.getItem('hermes_flux_lang'));
        assert.equal(storedLang, null);
        await triggerOtpViaRealUi(page, 'os-zh-2@example.com', 'zh-CN');
      },
    });

    // 5. Explicit manual preference via real Settings UI -> General -> Language persists over OS en-US reopen
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'en-US',
      verify: async (page) => {
        await assertVisibleOnboardingLocale(page, 'en-US');
        await page.getByTestId('desktop-onboarding-settings-btn').click();
        const dialog = page.getByTestId('settings-dialog');
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await dialog.locator('[data-settings-section="general"]').click();
        const zhBtn = dialog.locator('[data-settings-anchor="language"] [data-segmented-value="zh"]');
        await expect(zhBtn).toBeVisible({ timeout: 5_000 });
        await zhBtn.click();
        await expect(dialog).toContainText(/界面语言/);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0, { timeout: 10_000 });
        await assertVisibleOnboardingLocale(page, 'zh-CN');
      },
    });

    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'en-US',
      verify: async (page) => {
        await assertVisibleOnboardingLocale(page, 'zh-CN');
        const storedLang = await page.evaluate(() => localStorage.getItem('hermes_flux_lang'));
        assert.equal(storedLang, 'zh', 'Manual UI switch must persist hermes_flux_lang=zh');
        await triggerOtpViaRealUi(page, 'os-manual-zh@example.com', 'zh-CN');
      },
    });

    const otpReqs = stack.getStats().otpRequests;
    assert.equal(otpReqs.length, 4, `Expected 4 OTP requests captured via real UI, got ${otpReqs.length}`);
    assert.deepEqual(
      otpReqs.map((r) => ({ email: r.email, locale: r.locale, acceptLanguage: r.acceptLanguage, resolvedLocale: r.resolvedLocale })),
      [
        { email: 'os-zh-1@example.com', locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
        { email: 'os-ja@example.com', locale: 'en-US', acceptLanguage: 'en-US', resolvedLocale: 'en-US' },
        { email: 'os-zh-2@example.com', locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
        { email: 'os-manual-zh@example.com', locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
      ],
    );
    console.log(`✔ Electron (${process.platform}) OS-locale switch & real-UI OTP localization E2E PASSED.`);
  } finally {
    fs.rmSync(sharedUserData, { recursive: true, force: true });
    await stack.close();
  }
}

main().catch((err) => {
  console.error('✖ Electron OS-locale E2E failed:', err);
  process.exit(1);
});
