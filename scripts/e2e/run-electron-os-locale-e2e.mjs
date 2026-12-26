#!/usr/bin/env node
/**
 * Real Electron Multi-OS Locale Auto-Detection & OTP Locale Propagation E2E.
 * Runs cleanly on Windows, macOS, and Linux (`ubuntu-latest` under xvfb).
 *
 * Verifies genuine OS-level language acquisition (NO `--lang` CLI bypass in OS cases):
 *   - Linux: POSIX environment variables (`LC_ALL`, `LANGUAGE`, `LANG`) stripped & switched.
 *   - macOS: Global OS `AppleLanguages` (`defaults write -g` on CI, `-AppleLanguages` locally).
 *   - Windows: Real Windows `Get-WinUserLanguageList` / `Set-WinUserLanguageList` (on CI).
 *     Locally on dev machines (non-CI), verifies untouched zero-flag OS cold start first,
 *     then exercises the multi-locale UI/OTP matrix via `--lang=` without mutating host settings.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
const IS_CI = process.env.CI === 'true';

const EXPECTED_COPY = {
  'en-US': { heading: 'Connect your Hermes agent', cloud: 'Connect via Flux Cloud', otp: /Enter 6-digit verification code/ },
  'zh-CN': { heading: '连接你的 Hermes agent', cloud: '通过 Flux Cloud 连接', otp: /输入 6 位验证码/ },
  'zh-TW': { heading: '連線你的 Hermes agent', cloud: '透過 Flux Cloud 連線', otp: /6/ },
  'ja-JP': { heading: 'Hermes エージェントを接続', cloud: 'Flux Cloud 経由で接続', otp: /6/ },
  'ko-KR': { heading: 'Hermes 에이전트 연결', cloud: 'Flux Cloud로 연결', otp: /6/ },
  'ar-SA': { heading: 'وصّل Hermes Agent الخاص بك', cloud: 'الاتصال عبر Flux Cloud', otp: /6/ },
  'fr-FR': { heading: 'Connectez votre Hermes Agent', cloud: 'Se connecter via Flux Cloud', otp: /6/ },
};

function mapTagToExpectedDocLang(tags) {
  for (const raw of tags) {
    const t = String(raw || '').trim().replace(/_/g, '-').toLowerCase();
    if (!t || t === 'c' || t === 'posix') continue;
    const base = t.split('.')[0].split('@')[0];
    if (base.startsWith('zh-hant') || base.startsWith('zh-tw') || base.startsWith('zh-hk') || base.startsWith('zh-mo')) return 'zh-TW';
    if (base.startsWith('zh')) return 'zh-CN';
    if (base.startsWith('ja')) return 'ja-JP';
    if (base.startsWith('ko')) return 'ko-KR';
    if (base.startsWith('ar')) return 'ar-SA';
    if (base.startsWith('fr')) return 'fr-FR';
    if (base.startsWith('en')) return 'en-US';
  }
  return 'en-US';
}

function readWindowsOsLanguages() {
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-WinUserLanguageList | ForEach-Object { $_.LanguageTag }) -join ","'],
    { encoding: 'utf8' },
  ).trim();
  return out.split(',').map((s) => s.trim()).filter(Boolean);
}

function setWindowsOsLanguages(tags) {
  const clean = tags.map((t) => String(t).replace(/[^A-Za-z0-9-]/g, '')).filter(Boolean);
  assert.ok(clean.length > 0, 'Windows language list must be non-empty');
  const script = [
    `$l = New-WinUserLanguageList '${clean[0]}'`,
    ...clean.slice(1).map((t) => `$l.Add('${t}')`),
    'Set-WinUserLanguageList -LanguageList $l -Force',
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
}

function readMacGlobalAppleLanguages() {
  try {
    const out = execFileSync('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const items = [];
    for (const m of out.matchAll(/"([^"]+)"|\b([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)\b/g)) {
      const val = (m[1] || m[2] || '').trim();
      if (val) items.push(val);
    }
    return { exists: true, languages: items };
  // gate-degrade: AppleLanguages may not exist explicitly on a fresh macOS runner
  } catch {
    return { exists: false, languages: [] };
  }
}

function writeMacGlobalAppleLanguages(tags) {
  execFileSync('/usr/bin/defaults', ['write', '-g', 'AppleLanguages', '-array', ...tags], { encoding: 'utf8' });
}

function restoreMacGlobalAppleLanguages(saved) {
  try {
    if (saved.exists && saved.languages.length > 0) {
      writeMacGlobalAppleLanguages(saved.languages);
    } else {
      execFileSync('/usr/bin/defaults', ['delete', '-g', 'AppleLanguages'], { encoding: 'utf8', stdio: 'ignore' });
    }
  // gate-degrade: best-effort restore of macOS runner global language preference
  } catch {}
}

async function assertVisibleOnboardingLocale(page, expectedDocLang, expectedDir = expectedDocLang === 'ar-SA' ? 'rtl' : 'ltr') {
  const docState = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
  }));
  assert.equal(docState.lang, expectedDocLang, `Expected <html lang="${expectedDocLang}">, got ${docState.lang}`);
  assert.equal(docState.dir, expectedDir, `Expected <html dir="${expectedDir}">, got ${docState.dir}`);
  const flow = page.getByTestId('gateway-onboarding-flow');
  const cloudBtn = page.getByTestId('onboard-cloud-entry-btn');
  await expect(flow).toBeVisible({ timeout: 20_000 });
  await expect(cloudBtn).toBeVisible({ timeout: 20_000 });
  const copy = EXPECTED_COPY[expectedDocLang];
  if (copy) {
    await expect(flow.getByRole('heading', { level: 1 })).toHaveText(copy.heading);
    await expect(cloudBtn).toContainText(copy.cloud);
  } else {
    const headingText = (await flow.getByRole('heading', { level: 1 }).textContent())?.trim() || '';
    assert.ok(headingText.length > 0, `Expected non-empty onboarding heading for ${expectedDocLang}`);
    assert.notEqual(headingText, EXPECTED_COPY['en-US'].heading);
  }
}

async function assertNativeOsLocaleInfo(page, expectedExplicitArg) {
  const sysInfo = await page.evaluate(() => window.hermesDesktop.getSystemLocaleInfo());
  assert.equal(
    sysInfo.explicitArg,
    expectedExplicitArg,
    `Expected sysInfo.explicitArg=${expectedExplicitArg}, got ${JSON.stringify(sysInfo)}`,
  );
  assert.ok(
    Array.isArray(sysInfo.locales) && sysInfo.locales.length > 0,
    `Expected non-empty sysInfo.locales, got ${JSON.stringify(sysInfo)}`,
  );
  return sysInfo;
}

async function triggerOtpViaRealUi(page, email, expectedDocLang) {
  await page.getByTestId('onboard-cloud-entry-btn').click();
  const emailInput = page.getByTestId('onboard-cloud-email-input');
  await expect(emailInput).toBeVisible({ timeout: 10_000 });
  await emailInput.fill(email);
  await page.getByTestId('onboard-send-otp-btn').click();
  const otpVerify = page.getByTestId('onboard-cloud-otp-verify');
  await expect(otpVerify).toBeVisible({ timeout: 15_000 });
  const copy = EXPECTED_COPY[expectedDocLang];
  await expect(otpVerify).toContainText(copy ? copy.otp : /6/);
}

async function launchElectronLocaleCase(opts) {
  let app = null;
  try {
    const launchEnv = {
      ...process.env,
      FLUX_USER_DATA_DIR: opts.userDataDir,
      FLUX_RELAY_CONTROL_PLANE_URL: opts.controlPlaneUrl,
      FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      APPDATA: opts.userDataDir,
      XDG_CONFIG_HOME: opts.userDataDir,
      XDG_DATA_HOME: opts.userDataDir,
    };
    if (process.platform === 'linux') {
      delete launchEnv.LC_ALL;
      delete launchEnv.LC_MESSAGES;
      delete launchEnv.LANGUAGE;
      delete launchEnv.LANG;
      delete launchEnv.LC_CTYPE;
      if (opts.posixEnv) Object.assign(launchEnv, opts.posixEnv);
    }

    const launchArgs = [
      MAIN_ENTRY,
      `--user-data-dir=${opts.userDataDir}`,
      ...(opts.cliLang ? [`--lang=${opts.cliLang}`] : []),
      ...(opts.appleLanguagesArg ? ['-AppleLanguages', opts.appleLanguagesArg] : []),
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

async function runMatrix({ sharedUserData, controlPlaneUrl, applyLocale, expectExplicitArg }) {
  const cases = [
    { label: 'zh-CN', tags: ['zh-Hans-CN'], winTags: ['zh-CN'], posixEnv: { LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' }, cliLang: 'zh-CN', docLang: 'zh-CN', dir: 'ltr', email: 'os-zh-1@example.com' },
    { label: 'zh-TW', tags: ['zh-Hant-TW'], winTags: ['zh-TW'], posixEnv: { LANG: 'zh_TW.UTF-8', LC_ALL: 'zh_TW.UTF-8' }, cliLang: 'zh-TW', docLang: 'zh-TW', dir: 'ltr', email: null },
    { label: 'ja-JP', tags: ['ja-JP'], winTags: ['ja-JP'], posixEnv: { LANG: 'ja_JP.UTF-8', LC_ALL: 'ja_JP.UTF-8' }, cliLang: 'ja-JP', docLang: 'ja-JP', dir: 'ltr', email: 'os-ja@example.com' },
    { label: 'ar-SA', tags: ['ar-SA'], winTags: ['ar-SA'], posixEnv: { LANG: 'ar_SA.UTF-8', LC_ALL: 'ar_SA.UTF-8' }, cliLang: 'ar-SA', docLang: 'ar-SA', dir: 'rtl', email: null },
    { label: 'th+ko', tags: ['th-TH', 'ko-KR'], winTags: ['th-TH', 'ko-KR'], posixEnv: { LANG: 'C.UTF-8', LANGUAGE: 'th_TH:ko_KR:en_US' }, cliLang: 'ko-KR', docLang: 'ko-KR', dir: 'ltr', email: null },
    { label: 'th-fallback', tags: ['th-TH'], winTags: ['th-TH'], posixEnv: { LANG: 'th_TH.UTF-8', LC_ALL: 'th_TH.UTF-8' }, cliLang: 'th-TH', docLang: 'en-US', dir: 'ltr', email: 'os-th@example.com' },
  ];

  for (const c of cases) {
    const launchOpts = await applyLocale(c);
    await launchElectronLocaleCase({
      userDataDir: sharedUserData,
      controlPlaneUrl,
      ...launchOpts,
      verify: async (page) => {
        const sysInfo = await assertNativeOsLocaleInfo(page, expectExplicitArg);
        await assertVisibleOnboardingLocale(page, c.docLang, c.dir);
        const storedLang = await page.evaluate(() => localStorage.getItem('hermes_flux_lang'));
        assert.equal(storedLang, null, `Auto-detected ${c.label} must not persist hermes_flux_lang`);
        if (c.email) await triggerOtpViaRealUi(page, c.email, c.docLang);
        console.log(`  ✔ [${process.platform}] ${c.label} -> ${c.docLang} (dir=${c.dir}, explicitArg=${sysInfo.explicitArg}, locales=${JSON.stringify(sysInfo.locales)})`);
      },
    });
  }

  // Manual UI preference switch via Settings -> General -> Language Select dropdown persists across OS en-US reopen
  const enLaunchOpts = await applyLocale({ label: 'en-US', tags: ['en-US'], winTags: ['en-US'], posixEnv: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' }, cliLang: 'en-US' });
  await launchElectronLocaleCase({
    userDataDir: sharedUserData,
    controlPlaneUrl,
    ...enLaunchOpts,
    verify: async (page) => {
      await assertNativeOsLocaleInfo(page, expectExplicitArg);
      await assertVisibleOnboardingLocale(page, 'en-US', 'ltr');
      await page.getByTestId('desktop-onboarding-settings-btn').click();
      const dialog = page.getByTestId('settings-dialog');
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await dialog.locator('[data-settings-section="general"]').click();
      const langSelect = dialog.getByTestId('settings-language-select');
      await expect(langSelect).toBeVisible({ timeout: 5_000 });
      await langSelect.click();
      const langDialog = page.getByTestId('language-picker-dialog');
      await expect(langDialog).toBeVisible({ timeout: 5_000 });
      const zhOption = langDialog.getByRole('button', { name: /简体中文/ });
      await expect(zhOption).toBeVisible({ timeout: 5_000 });
      await zhOption.click();
      await expect(dialog).toContainText(/界面语言/);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0, { timeout: 10_000 });
      await assertVisibleOnboardingLocale(page, 'zh-CN', 'ltr');
    },
  });

  await launchElectronLocaleCase({
    userDataDir: sharedUserData,
    controlPlaneUrl,
    ...enLaunchOpts,
    verify: async (page) => {
      await assertNativeOsLocaleInfo(page, expectExplicitArg);
      await assertVisibleOnboardingLocale(page, 'zh-CN', 'ltr');
      const storedLang = await page.evaluate(() => localStorage.getItem('hermes_flux_lang'));
      assert.equal(storedLang, 'zh', 'Manual UI switch must persist hermes_flux_lang=zh');
      await triggerOtpViaRealUi(page, 'os-manual-zh@example.com', 'zh-CN');
      console.log(`  ✔ [${process.platform}] manual Select override persisted zh-CN over OS en-US`);
    },
  });
}

async function main() {
  if (!fs.existsSync(MAIN_ENTRY)) {
    throw new Error(`Built Electron main entry not found: ${MAIN_ENTRY}. Run "npm run build" first.`);
  }

  const stack = await startRelayE2EStack();
  const sharedUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-flux-locale-e2e-'));
  const coldStartDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-flux-locale-cold-'));

  let savedWinLangs = null;
  let savedMacLangs = null;
  try {
    if (process.platform === 'linux') {
      await runMatrix({
        sharedUserData,
        controlPlaneUrl: stack.controlPlaneUrl,
        expectExplicitArg: false,
        applyLocale: async (c) => ({ posixEnv: c.posixEnv }),
      });
    } else if (process.platform === 'darwin') {
      savedMacLangs = readMacGlobalAppleLanguages();
      // Step 0: untouched real macOS runner OS language with zero locale CLI flags
      await launchElectronLocaleCase({
        userDataDir: coldStartDir,
        controlPlaneUrl: stack.controlPlaneUrl,
        verify: async (page) => {
          const sysInfo = await assertNativeOsLocaleInfo(page, false);
          const expectedDoc = savedMacLangs.languages.length > 0 ? mapTagToExpectedDocLang(savedMacLangs.languages) : mapTagToExpectedDocLang(sysInfo.locales);
          await assertVisibleOnboardingLocale(page, expectedDoc);
          console.log(`  ✔ [darwin] Step 0 untouched OS cold start -> ${expectedDoc} (locales=${JSON.stringify(sysInfo.locales)})`);
        },
      });

      if (IS_CI) {
        await runMatrix({
          sharedUserData,
          controlPlaneUrl: stack.controlPlaneUrl,
          expectExplicitArg: false,
          applyLocale: async (c) => {
            writeMacGlobalAppleLanguages(c.tags);
            return {};
          },
        });
      } else {
        await runMatrix({
          sharedUserData,
          controlPlaneUrl: stack.controlPlaneUrl,
          expectExplicitArg: false,
          applyLocale: async (c) => ({ appleLanguagesArg: `(${c.tags.join(', ')})` }),
        });
      }
    } else if (process.platform === 'win32') {
      savedWinLangs = readWindowsOsLanguages();
      // Step 0: untouched real Windows OS language list with zero locale CLI flags
      await launchElectronLocaleCase({
        userDataDir: coldStartDir,
        controlPlaneUrl: stack.controlPlaneUrl,
        verify: async (page) => {
          const sysInfo = await assertNativeOsLocaleInfo(page, false);
          const expectedDoc = mapTagToExpectedDocLang(savedWinLangs);
          await assertVisibleOnboardingLocale(page, expectedDoc);
          console.log(`  ✔ [win32] Step 0 untouched OS cold start -> ${expectedDoc} (winTags=${JSON.stringify(savedWinLangs)}, sysLocales=${JSON.stringify(sysInfo.locales)})`);
        },
      });

      if (IS_CI) {
        await runMatrix({
          sharedUserData,
          controlPlaneUrl: stack.controlPlaneUrl,
          expectExplicitArg: false,
          applyLocale: async (c) => {
            setWindowsOsLanguages(c.winTags);
            return {};
          },
        });
      } else {
        console.log('  ℹ [win32] Non-CI local host: skipping Set-WinUserLanguageList mutation, verifying matrix via --lang=');
        await runMatrix({
          sharedUserData,
          controlPlaneUrl: stack.controlPlaneUrl,
          expectExplicitArg: true,
          applyLocale: async (c) => ({ cliLang: c.cliLang }),
        });
      }
    } else {
      throw new Error(`Unsupported platform for Electron OS-locale E2E: ${process.platform}`);
    }

    const otpReqs = stack.getStats().otpRequests;
    assert.equal(otpReqs.length, 4, `Expected 4 OTP requests captured via real UI, got ${otpReqs.length}`);
    assert.deepEqual(
      otpReqs.map((r) => ({ email: r.email, locale: r.locale, acceptLanguage: r.acceptLanguage, resolvedLocale: r.resolvedLocale })),
      [
        { email: 'os-zh-1@example.com', locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
        { email: 'os-ja@example.com', locale: 'ja-JP', acceptLanguage: 'ja-JP', resolvedLocale: 'en-US' },
        { email: 'os-th@example.com', locale: 'en-US', acceptLanguage: 'en-US', resolvedLocale: 'en-US' },
        { email: 'os-manual-zh@example.com', locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
      ],
    );
    console.log(`✔ Electron (${process.platform}, CI=${IS_CI}) OS-locale auto-detection & real-UI OTP localization E2E PASSED.`);
  } finally {
    if (savedWinLangs && IS_CI && process.platform === 'win32') {
      try {
        setWindowsOsLanguages(savedWinLangs);
      // gate-degrade: best-effort restore of Windows runner language list
      } catch {}
    }
    if (savedMacLangs && IS_CI && process.platform === 'darwin') {
      restoreMacGlobalAppleLanguages(savedMacLangs);
    }
    fs.rmSync(coldStartDir, { recursive: true, force: true });
    fs.rmSync(sharedUserData, { recursive: true, force: true });
    await stack.close();
  }
}

main().catch((err) => {
  console.error('✖ Electron OS-locale E2E failed:', err);
  process.exit(1);
});
