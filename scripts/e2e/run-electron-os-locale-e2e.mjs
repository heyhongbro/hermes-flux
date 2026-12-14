#!/usr/bin/env node
/**
 * Real Electron Multi-OS Locale Auto-Detection & OTP Locale Propagation E2E.
 * Runs cleanly on Windows, macOS, and Linux (`ubuntu-latest` under xvfb).
 *
 * Verifies against real Electron renderer + IPC + Control Plane stack:
 *   1. Chinese OS locale -> auto-detects `zh-CN` and sends `locale: 'zh-CN'` + `accept-language: zh-CN`.
 *   2. Non-Chinese OS locale (`ja-JP`) -> falls back to `en-US` and sends `locale: 'en-US'` + `accept-language: en-US`.
 *   3. Manual user preference (`localStorage['hermes_flux_lang'] = 'zh'`) overrides OS `en-US` across reload.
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

async function launchElectronLocaleCase(opts) {
  let app = null;
  try {
    const posixLang = opts.chromiumLang.replace('-', '_') + '.UTF-8';
    const launchEnv = {
      ...process.env,
      FLUX_USER_DATA_DIR: opts.userDataDir,
      FLUX_RELAY_CONTROL_PLANE_URL: opts.controlPlaneUrl,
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
      await app.close().catch(() => {});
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
    // 1. Cold start under zh-CN -> auto zh-CN + OTP request carries zh-CN
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'zh-CN',
      verify: async (page) => {
        const info = await page.evaluate(() => ({
          docLang: document.documentElement.lang,
          storedLang: localStorage.getItem('hermes_flux_lang'),
        }));
        assert.equal(info.docLang, 'zh-CN', `Expected zh-CN under Chinese OS locale, got ${info.docLang}`);
        assert.equal(info.storedLang, null, 'Auto-detected cold start must not persist hermes_flux_lang');
        const res = await page.evaluate(
          ({ cpUrl, locale }) => window.hermesDesktop.relayRequestOtp({ controlPlaneUrl: cpUrl, email: 'os-zh-1@example.com', locale }),
          { cpUrl: stack.controlPlaneUrl, locale: info.docLang },
        );
        assert.equal(res.ok, true);
      },
    });

    // 2. Reopen SAME userData switched to unsupported ja-JP -> English fallback (en-US) + OTP carries en-US
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'ja-JP',
      verify: async (page) => {
        const info = await page.evaluate(() => ({
          docLang: document.documentElement.lang,
          navLang: navigator.language,
          storedLang: localStorage.getItem('hermes_flux_lang'),
        }));
        assert.equal(info.docLang, 'en-US', `Expected en-US fallback under ja-JP (nav=${info.navLang}), got ${info.docLang}`);
        assert.equal(info.storedLang, null);
        const res = await page.evaluate(
          ({ cpUrl, locale }) => window.hermesDesktop.relayRequestOtp({ controlPlaneUrl: cpUrl, email: 'os-ja@example.com', locale }),
          { cpUrl: stack.controlPlaneUrl, locale: info.docLang },
        );
        assert.equal(res.ok, true);
      },
    });

    // 3. Reopen SAME userData switched to unsupported fr-FR -> English fallback (en-US)
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'fr-FR',
      verify: async (page) => {
        const info = await page.evaluate(() => ({
          docLang: document.documentElement.lang,
          navLang: navigator.language,
          storedLang: localStorage.getItem('hermes_flux_lang'),
        }));
        assert.equal(info.docLang, 'en-US', `Expected en-US fallback under fr-FR (nav=${info.navLang}), got ${info.docLang}`);
        assert.equal(info.storedLang, null);
      },
    });

    // 4. Reopen SAME userData switched back to zh-CN -> switches back to zh-CN + OTP carries zh-CN
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'zh-CN',
      verify: async (page) => {
        const info = await page.evaluate(() => ({
          docLang: document.documentElement.lang,
          storedLang: localStorage.getItem('hermes_flux_lang'),
        }));
        assert.equal(info.docLang, 'zh-CN', `Expected zh-CN after switching back to zh-CN, got ${info.docLang}`);
        assert.equal(info.storedLang, null);
        const res = await page.evaluate(
          ({ cpUrl, locale }) => window.hermesDesktop.relayRequestOtp({ controlPlaneUrl: cpUrl, email: 'os-zh-2@example.com', locale }),
          { cpUrl: stack.controlPlaneUrl, locale: info.docLang },
        );
        assert.equal(res.ok, true);
      },
    });

    // 5. Explicit manual preference ('zh') persisted in SAME userData overrides subsequent OS en-US reopen
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'en-US',
      verify: async (page) => {
        assert.equal(await page.evaluate(() => document.documentElement.lang), 'en-US');
        await page.evaluate(() => localStorage.setItem('hermes_flux_lang', 'zh'));
      },
    });
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl: stack.controlPlaneUrl,
      chromiumLang: 'en-US',
      verify: async (page) => {
        assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN');
      },
    });

    const otpReqs = stack.getStats().otpRequests;
    assert.equal(otpReqs.length, 3, `Expected 3 OTP requests captured, got ${otpReqs.length}`);
    assert.deepEqual(
      otpReqs.map((r) => ({ email: r.email, locale: r.locale, acceptLanguage: r.acceptLanguage, resolvedLocale: r.resolvedLocale })),
      [
        { email: 'os-zh-1@example.com', locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
        { email: 'os-ja@example.com', locale: 'en-US', acceptLanguage: 'en-US', resolvedLocale: 'en-US' },
        { email: 'os-zh-2@example.com', locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
      ],
    );
    console.log(`✔ Electron (${process.platform}) OS-locale switch & OTP localization E2E PASSED.`);
  } finally {
    fs.rmSync(sharedUserData, { recursive: true, force: true });
    await stack.close();
  }
}

main().catch((err) => {
  console.error('✖ Electron OS-locale E2E failed:', err);
  process.exit(1);
});
