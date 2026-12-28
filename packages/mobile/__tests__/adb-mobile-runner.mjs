#!/usr/bin/env node
/**
 * Hermes Flux Cross-Platform Android Emulator Automated Runner & Relay E2E Verifier.
 *
 * Modes:
 *   Default: wait for booted emulator, install debug APK, launch MainActivity, verify alive + screencap.
 *   --relay-e2e (or RELAY_E2E=1): additionally runs full end-to-end OS-locale, UI-driven OTP,
 *     Mobile Settings language persistence, and real Android WebView UI Relay E2EE chat streaming
 *     verification via ADB reverse + DevTools CDP (with Log.enable & Runtime.exceptionThrown guard).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const appVersion = String(rootPkg.version || '0.1.4').trim();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveAdbBinary() {
  const exeName = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const sdkCandidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : '',
    process.env.HOME ? path.join(process.env.HOME, 'Android', 'Sdk') : '',
    process.env.HOME ? path.join(process.env.HOME, 'Library', 'Android', 'sdk') : '',
  ].filter(Boolean);

  for (const sdk of sdkCandidates) {
    const candidate = path.join(sdk, 'platform-tools', exeName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return exeName;
}

function resolveDebugApk() {
  if (process.env.E2E_APK_PATH) return process.env.E2E_APK_PATH;
  const candidates = [
    path.join(REPO_ROOT, `packages/mobile/release/Hermes-Flux-${appVersion}-debug.apk`),
    path.join(REPO_ROOT, 'packages/mobile/android/app/build/outputs/apk/debug/app-debug.apk'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

const adbBin = resolveAdbBinary();
const apkPath = resolveDebugApk();
const screencapPath = path.join(REPO_ROOT, 'packages/mobile/release/mobile-emulator-screen.png');
const enableRelayE2E = process.argv.includes('--relay-e2e') || process.env.RELAY_E2E === '1';
const isRealDevice = process.argv.includes('--real-device') || process.env.E2E_REAL_DEVICE === '1';

function runAdb(args, { deviceId = '', encoding = 'utf8', timeout = 30_000 } = {}) {
  const fullArgs = deviceId ? ['-s', deviceId, ...args] : args;
  return execFileSync(adbBin, fullArgs, { encoding, maxBuffer: 32 * 1024 * 1024, timeout });
}

async function waitForEmulatorDevice() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const out = runAdb(['devices']);
      const lines = out.split(/\r?\n/).filter((l) => l.includes('\tdevice'));
      if (lines.length > 0) {
        return lines[0].split('\t')[0].trim();
      }
    } catch {
      // ignore transient adb daemon startup
    }
    await sleep(2000);
  }
  throw new Error('Timeout waiting for Android emulator device to appear in adb devices');
}

async function waitForBootCompleted(deviceId) {
  for (let i = 0; i < 90; i += 1) {
    try {
      const status = runAdb(['shell', 'getprop', 'sys.boot_completed'], { deviceId }).trim();
      if (status === '1') return;
    } catch {
      // still booting
    }
    await sleep(2000);
  }
  throw new Error('Timeout waiting for Android sys.boot_completed = 1');
}

async function waitForWebViewDevtoolsSocket(deviceId) {
  for (let i = 0; i < 30; i += 1) {
    try {
      const unix = runAdb(['shell', 'cat /proc/net/unix'], { deviceId });
      const match = /@(webview_devtools_remote_\d+)/.exec(unix);
      if (match) return match[1];
    } catch {
      // retry
    }
    await sleep(1000);
  }
  throw new Error('Timeout waiting for @webview_devtools_remote_<pid> socket on Android');
}

async function connectCdpPage(cdpPort) {
  let page = null;
  for (let i = 0; i < 20; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const pages = await res.json();
      page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) break;
    } catch {
      // wait for port forward readiness
    }
    await sleep(500);
  }
  if (!page) throw new Error(`No inspectable WebView page found on 127.0.0.1:${cdpPort}`);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      ws.removeEventListener('open', onOpen);
      ws.removeEventListener('error', onError);
      try { ws.close(); } catch {}
      reject(new Error(`CDP WebSocket open timed out after 15000ms (${page.webSocketDebuggerUrl})`));
    }, 15_000);
    const onOpen = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.removeEventListener('error', onError);
      resolve();
    };
    const onError = (ev) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.removeEventListener('open', onOpen);
      reject(new Error(`CDP WebSocket failed to open: ${ev?.message || 'error'}`));
    };
    ws.addEventListener('open', onOpen, { once: true });
    ws.addEventListener('error', onError, { once: true });
  });

  let seq = 1;
  const pending = new Map();
  const uncaughtExceptions = [];
  const logErrors = [];
  const rejectAllPending = (reason) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new Error(reason));
    }
  };

  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.id == null) {
      if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        const text = details?.exception?.description || details?.text || JSON.stringify(details || {});
        uncaughtExceptions.push(text);
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        logErrors.push(`${msg.params.entry.source || 'log'}: ${msg.params.entry.text || ''}`);
      }
      return;
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else entry.resolve(msg.result);
  });
  ws.addEventListener('close', (ev) => {
    rejectAllPending(`CDP WebSocket closed before response (code=${ev?.code ?? 'unknown'})`);
  });
  ws.addEventListener('error', (ev) => {
    rejectAllPending(`CDP WebSocket errored before response (${ev?.message || 'error'})`);
  });

  const cdp = (method, params = {}, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`CDP WebSocket not open when calling ${method} (readyState=${ws.readyState})`));
        return;
      }
      const id = seq++;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });

  const evalExpr = async (expression, timeoutMs = 20_000) => {
    const r = await cdp(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      timeoutMs,
    );
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'CDP eval failed');
    }
    return r.result?.value;
  };

  await cdp('Runtime.enable');
  await cdp('Log.enable');
  return {
    ws,
    evalExpr,
    getExceptions: () => [...uncaughtExceptions],
    getLogErrors: () => [...logErrors],
    assertCleanExceptions: (context = 'WebView') => {
      assert.deepEqual(
        uncaughtExceptions,
        [],
        `Unhandled Runtime.exceptionThrown during ${context}:\n${uncaughtExceptions.join('\n')}`,
      );
    },
  };
}

async function waitForCondition(cdpClient, expr, desc, timeoutMs = 20_000) {
  if (timeoutMs === 0) {
    const ok = await cdpClient.evalExpr(`Boolean(${expr})`);
    if (ok) return;
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${desc}`);
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await cdpClient.evalExpr(`Boolean(${expr})`);
    if (ok) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(250, remaining));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${desc}`);
}

async function clickSelector(cdpClient, selector, timeoutMs = 15_000) {
  await waitForCondition(
    cdpClient,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el && !el.disabled && el.offsetParent !== null; })()`,
    `clickable ${selector}`,
    timeoutMs,
  );
  await cdpClient.evalExpr(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    el.click();
  })()`);
}

export const CLOUD_ENTRY_SELECTOR = '[data-testid="onboard-cloud-entry-btn"]';
export const CLOUD_PASSWORD_MODE_SELECTOR =
  '[data-testid="onboard-toggle-auth-mode"], [data-testid="onboard-switch-pass-btn"]';
export const CLOUD_OTP_SWITCH_PASS_SELECTOR = '[data-testid="onboard-switch-pass-btn"]';

export async function openCloudPasswordLoginStep(
  cdpClient,
  { useRealBackend = false, timeoutMs = 15_000 } = {},
) {
  if (useRealBackend) {
    await clickSelector(cdpClient, CLOUD_ENTRY_SELECTOR, timeoutMs);
    await clickSelector(cdpClient, CLOUD_PASSWORD_MODE_SELECTOR, timeoutMs);
    return;
  }
  await clickSelector(cdpClient, CLOUD_OTP_SWITCH_PASS_SELECTOR, timeoutMs);
}

async function fillInputSelector(cdpClient, selector, value, isTextarea = false) {
  await waitForCondition(
    cdpClient,
    `Boolean(document.querySelector(${JSON.stringify(selector)}))`,
    `input ${selector}`,
    15_000,
  );
  await cdpClient.evalExpr(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el.focus();
    const proto = ${isTextarea ? 'HTMLTextAreaElement.prototype' : 'HTMLInputElement.prototype'};
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
  })()`);
}

async function installControlPlaneRewriteHook(cdpClient, localControlPlaneUrl) {
  await cdpClient.evalExpr(`(() => {
    const bridge = window.hermesDesktop;
    if (!bridge || bridge.__cpRewriteInstalled) return;
    const cpUrl = ${JSON.stringify(localControlPlaneUrl)};
    const rewriteInput = (input) => {
      if (!input || typeof input !== 'object') return input;
      if (!input.controlPlaneUrl || input.controlPlaneUrl === 'https://cloud.hermesflux.com' || input.controlPlaneUrl === 'https://broker.hermesflux.com') {
        return { ...input, controlPlaneUrl: cpUrl };
      }
      return input;
    };
    for (const fnName of ['relayRequestOtp', 'relayLogin', 'relayVerifyOtp', 'relayCreatePreAuthKey']) {
      if (typeof bridge[fnName] === 'function') {
        const orig = bridge[fnName].bind(bridge);
        bridge[fnName] = (input) => orig(rewriteInput(input));
      }
    }
    bridge.__cpRewriteInstalled = true;
  })()`);
}

function assertVisibleMobileLocaleCopy(info, expectedDocLang, expectedDir = expectedDocLang === 'ar-SA' ? 'rtl' : 'ltr') {
  assert.equal(info.docLang, expectedDocLang, `Expected docLang=${expectedDocLang}, got ${JSON.stringify(info)}`);
  assert.equal(info.docDir, expectedDir, `Expected docDir=${expectedDir}, got ${JSON.stringify(info)}`);
  if (expectedDocLang === 'zh-CN') {
    assert.match(info.ctaText, /^通过 Flux Cloud 连接/, `Expected Chinese CTA text, got: ${JSON.stringify(info)}`);
  } else if (expectedDocLang === 'zh-TW') {
    assert.match(info.ctaText, /^透過 Flux Cloud 連線/, `Expected Traditional Chinese CTA text, got: ${JSON.stringify(info)}`);
  } else if (expectedDocLang === 'ja-JP') {
    assert.match(info.ctaText, /Flux Cloud 経由で接続/, `Expected Japanese CTA text, got: ${JSON.stringify(info)}`);
  } else if (expectedDocLang === 'ko-KR') {
    assert.match(info.ctaText, /Flux Cloud로 연결/, `Expected Korean CTA text, got: ${JSON.stringify(info)}`);
  } else if (expectedDocLang === 'ar-SA') {
    assert.match(info.ctaText, /الاتصال عبر Flux Cloud/, `Expected Arabic CTA text, got: ${JSON.stringify(info)}`);
  } else if (expectedDocLang === 'en-US') {
    assert.match(info.ctaText, /^Connect via Flux Cloud/, `Expected English CTA text, got: ${JSON.stringify(info)}`);
  } else {
    assert.ok(info.ctaText.trim().length > 0, `Expected non-empty CTA text for ${expectedDocLang}`);
    assert.doesNotMatch(info.ctaText, /^Connect via Flux Cloud/, `Expected localized CTA for ${expectedDocLang}, not English fallback`);
  }
}

async function runRelayWebViewE2E(deviceId) {
  const realControlPlaneUrl = (process.env.E2E_REAL_CONTROL_PLANE_URL || '').trim().replace(/\/+$/, '');
  const useRealBackend = Boolean(realControlPlaneUrl);
  const wanMbps = Number(process.env.E2E_WAN_MBPS || 0);
  const wanRttMs = Number(process.env.E2E_WAN_RTT_MS || 0);
  console.log(
    `8. Running Android WebView Real-UI Relay E2EE CDP E2E (mode=${useRealBackend ? 'real-5party' : 'local-stack'}, realDevice=${isRealDevice}, wanMbps=${wanMbps || 'unlimited'}, wanRttMs=${wanRttMs || 0})...`,
  );

  let stack;
  const reversedPorts = [];
  if (useRealBackend) {
    const cpUrlObj = new URL(realControlPlaneUrl);
    const cpPort = Number(cpUrlObj.port || (cpUrlObj.protocol === 'https:' ? 443 : 80));
    const popPorts = (process.env.E2E_REAL_POP_PORTS || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    stack = {
      controlPlaneUrl: realControlPlaneUrl,
      controlPlanePort: cpPort,
      popPorts,
      popPort: popPorts[0] || 0,
      email: process.env.E2E_REAL_EMAIL || '',
      password: process.env.E2E_REAL_PASSWORD || '',
      instanceId: process.env.E2E_REAL_INSTANCE_ID || '',
      displayName: process.env.E2E_REAL_INSTANCE_ID || 'RelayE2E',
      gatewayUsername: process.env.E2E_REAL_GW_USER || 'admin',
      gatewayPassword: process.env.E2E_REAL_GW_PASSWORD || '',
      mockOpenAiUrl: (process.env.E2E_MOCK_OPENAI_URL || '').trim().replace(/\/+$/, ''),
      deliverablePath: (process.env.E2E_DELIVERABLE_PATH || '/opt/data/deliverables/e2e-deliverable-512k.png').trim(),
      getStats: () => null,
      close: async () => {},
    };
    if (!stack.email || !stack.password || !stack.instanceId) {
      throw new Error('E2E_REAL_EMAIL, E2E_REAL_PASSWORD, and E2E_REAL_INSTANCE_ID are required with E2E_REAL_CONTROL_PLANE_URL');
    }
  } else {
    const { startRelayE2EStack } = await import('../../../e2e/l3/harness/relay-e2e-stack.mjs');
    stack = await startRelayE2EStack({
      instanceId: `inst_relay_e2e_${Date.now().toString(36)}`,
      ...(wanMbps > 0 ? { wanMbps } : {}),
      ...(wanRttMs > 0 ? { wanRttMs } : {}),
    });
    stack.popPorts = [stack.popPort];
  }
  const cdpPort = 9229;
  let socketName = '';
  let cdpClient = null;

  try {
    if (!isRealDevice) {
      const portsToReverse = new Set([stack.controlPlanePort, ...(stack.popPorts || [])].filter((p) => p > 0));
      for (const p of portsToReverse) {
        runAdb(['reverse', `tcp:${p}`, `tcp:${p}`], { deviceId });
        reversedPorts.push(p);
      }
    }

    const triggerOtpViaMobileUi = async (email, expectedDocLang) => {
      await clickSelector(cdpClient, '[data-testid="onboard-cloud-entry-btn"]');
      await fillInputSelector(cdpClient, '[data-testid="onboard-cloud-email-input"]', email);
      await clickSelector(cdpClient, '[data-testid="onboard-send-otp-btn"]');
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="onboard-cloud-otp-verify"]'))`,
        'onboard-cloud-otp-verify',
        15_000,
      );
      const otpText = await cdpClient.evalExpr(
        `document.querySelector('[data-testid="onboard-cloud-otp-verify"]')?.innerText || ''`,
      );
      if (expectedDocLang === 'zh-CN') {
        assert.match(otpText, /输入 6 位验证码/, `Expected Chinese OTP verification text, got: ${otpText}`);
      } else if (expectedDocLang === 'en-US') {
        assert.match(otpText, /Enter 6-digit verification code/, `Expected English OTP verification text, got: ${otpText}`);
      } else {
        assert.match(otpText, /6/, `Expected localized OTP verification text for ${expectedDocLang}, got: ${otpText}`);
      }
      cdpClient.assertCleanExceptions(`OTP UI (${expectedDocLang})`);
    };

    const inspectBootLocale = async ({ localeCmd, email }) => {
      const tag = localeCmd ?? 'cold-start';
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          try { cdpClient?.ws?.close(); } catch {}
          cdpClient = null;
          try { runAdb(['forward', '--remove', `tcp:${cdpPort}`], { deviceId }); } catch {}
          if (localeCmd !== null) {
            runAdb(['shell', 'cmd', 'locale', 'set-app-locales', 'com.hermesflux.app', '--user', 'current', '--locales', localeCmd], { deviceId });
            runAdb(['shell', 'am', 'force-stop', 'com.hermesflux.app'], { deviceId });
          }
          runAdb(['shell', 'am', 'start', '-n', 'com.hermesflux.app/.MainActivity'], { deviceId });
          socketName = await waitForWebViewDevtoolsSocket(deviceId);
          console.log(`  [${tag} attempt ${attempt}] DevTools socket ready: @${socketName}`);
          runAdb(['forward', `tcp:${cdpPort}`, `localabstract:${socketName}`], { deviceId });
          cdpClient = await connectCdpPage(cdpPort);

          await waitForCondition(
            cdpClient,
            "Boolean(window.hermesDesktop?.relayLogin && window.hermesDesktop?.relayRequestOtp && document.readyState === 'complete' && document.documentElement?.dataset?.appHidden !== undefined && document.getElementById('flux-app-root') && !document.querySelector('[data-boot-splash=\"true\"]') && document.querySelector('[data-testid=\"onboard-cloud-entry-btn\"]'))",
            `WebView DOM & onboarding readiness (${tag})`,
            30_000,
          );
          await installControlPlaneRewriteHook(cdpClient, stack.controlPlaneUrl);
          console.log(`  [${tag} attempt ${attempt}] WebView DOM ready, inspecting locale & sending OTP via UI...`);

          const info = await cdpClient.evalExpr(`(() => ({
            docLang: document.documentElement.lang,
            docDir: document.documentElement.dir,
            ua: navigator.userAgent || '',
            navLang: navigator.language || '',
            languages: Array.isArray(navigator.languages) ? navigator.languages : [],
            hasSplash: Boolean(document.querySelector('[data-boot-splash="true"]')),
            storedLang: localStorage.getItem('hermes_flux_lang'),
            ctaText: (document.querySelector('[data-testid="onboard-cloud-entry-btn"]')?.innerText || '').trim(),
          }))()`);
          assert.match(info.ua, /HermesLocales\/[^\s]+/, `Expected MainActivity.java HermesLocales/<tags> in WebView UA, got: ${info.ua}`);

          const mapNav = (raw) => {
            for (const part of String(raw || '').split(',')) {
              const t = part.trim();
              if (!t) continue;
              if (/^zh-(?:hant|tw|hk|mo)/i.test(t)) return 'zh-TW';
              if (/^zh(?:$|[-_])/i.test(t)) return 'zh-CN';
              if (/^ja(?:$|[-_])/i.test(t)) return 'ja-JP';
              if (/^ko(?:$|[-_])/i.test(t)) return 'ko-KR';
              if (/^ar(?:$|[-_])/i.test(t)) return 'ar-SA';
              if (/^fr(?:$|[-_])/i.test(t)) return 'fr-FR';
              if (/^en(?:$|[-_])/i.test(t)) return 'en-US';
            }
            return 'en-US';
          };
          const expectedDoc = localeCmd === null
            ? mapNav(info.navLang)
            : (info.storedLang === 'zh' ? 'zh-CN' : mapNav(localeCmd));
          assertVisibleMobileLocaleCopy(info, expectedDoc, expectedDoc === 'ar-SA' ? 'rtl' : 'ltr');

          if (email) {
            await triggerOtpViaMobileUi(email, info.docLang);
          }
          cdpClient.assertCleanExceptions(tag);
          console.log(`  [${tag} attempt ${attempt}] Result: nav=${info.navLang} doc=${info.docLang} dir=${info.docDir} stored=${info.storedLang} cta="${info.ctaText}"`);
          return info;
        } catch (err) {
          const msg = err?.message || String(err);
          try { cdpClient?.ws?.close(); } catch {}
          cdpClient = null;
          try { runAdb(['forward', '--remove', `tcp:${cdpPort}`], { deviceId }); } catch {}
          const isTransientCdp = /CDP|WebSocket|inspectable WebView|timed out|Execution context was destroyed/i.test(msg);
          if (attempt < 2 && isTransientCdp) {
            console.warn(`  [${tag} attempt ${attempt}] Transient CDP error (${msg}), retrying once...`);
            await sleep(1000);
            continue;
          }
          throw err;
        }
      }
    };

    // 0a. Clear app data for clean cold-start Android OS-locale auto-detection + UI check
    const androidOsLocale =
      runAdb(['shell', 'getprop', 'persist.sys.locale'], { deviceId }).trim() ||
      runAdb(['shell', 'getprop', 'ro.product.locale'], { deviceId }).trim();
    console.log(`  [0a] Android OS system locale prop: ${androidOsLocale || '(empty)'}`);
    runAdb(['shell', 'pm', 'clear', 'com.hermesflux.app'], { deviceId });
    const osLocaleBoot = await inspectBootLocale({
      localeCmd: null,
      email: useRealBackend ? '' : 'android-en@example.com',
    });
    const expectedAndroidDefault = /^zh-(?:hant|tw|hk|mo)/i.test(osLocaleBoot.navLang)
      ? 'zh-TW'
      : /^zh(?:$|[-_])/i.test(osLocaleBoot.navLang)
        ? 'zh-CN'
        : /^ja(?:$|[-_])/i.test(osLocaleBoot.navLang)
          ? 'ja-JP'
          : 'en-US';
    assert.equal(osLocaleBoot.docLang, expectedAndroidDefault);
    assert.equal(osLocaleBoot.storedLang, null, 'Android cold start must not persist hermes_flux_lang');

    if (!useRealBackend) {
      // 0a2. Switch Android OS/app locale to zh-CN & reopen WITHOUT pm clear
      const zhSwitchBoot = await inspectBootLocale({ localeCmd: 'zh-CN', email: 'android-os-zh@example.com' });
      assert.match(zhSwitchBoot.navLang, /^zh(?:$|[-_])/i, `Expected Android WebView navigator.language zh*, got ${zhSwitchBoot.navLang}`);
      assert.equal(zhSwitchBoot.docLang, 'zh-CN');
      assert.equal(zhSwitchBoot.storedLang, null);

      // 0a2b. Additional OS LocaleList checks (no extra OTP requests so otpStats stays 5)
      const zhTwBoot = await inspectBootLocale({ localeCmd: 'zh-TW', email: '' });
      assert.equal(zhTwBoot.docLang, 'zh-TW');
      assert.equal(zhTwBoot.docDir, 'ltr');
      assert.equal(zhTwBoot.storedLang, null);

      const arSwitchBoot = await inspectBootLocale({ localeCmd: 'ar-SA', email: '' });
      assert.equal(arSwitchBoot.docLang, 'ar-SA');
      assert.equal(arSwitchBoot.docDir, 'rtl');
      assert.equal(arSwitchBoot.storedLang, null);

      const thKoBoot = await inspectBootLocale({ localeCmd: 'th-TH,ko-KR', email: '' });
      assert.equal(thKoBoot.docLang, 'ko-KR');
      assert.equal(thKoBoot.docDir, 'ltr');
      assert.equal(thKoBoot.storedLang, null);

      // 0a3. Switch Android OS/app locale to supported ja-JP & reopen WITHOUT pm clear -> Japanese UI
      const jaSwitchBoot = await inspectBootLocale({ localeCmd: 'ja-JP', email: 'android-os-ja@example.com' });
      assert.match(jaSwitchBoot.navLang, /^ja(?:$|[-_])/i, `Expected Android WebView navigator.language ja*, got ${jaSwitchBoot.navLang}`);
      assert.equal(jaSwitchBoot.docLang, 'ja-JP');
      assert.equal(jaSwitchBoot.storedLang, null);

      // 0a4. Switch Android OS/app locale to unsupported th-TH & reopen WITHOUT pm clear -> English fallback
      const thSwitchBoot = await inspectBootLocale({ localeCmd: 'th-TH', email: 'android-os-th@example.com' });
      assert.match(thSwitchBoot.navLang, /^th(?:$|[-_])/i, `Expected Android WebView navigator.language th*, got ${thSwitchBoot.navLang}`);
      assert.equal(thSwitchBoot.docLang, 'en-US');
      assert.equal(thSwitchBoot.storedLang, null);

      // 0b. Switch language manually via Mobile Settings UI -> General -> Language sheet & persist across Activity restart under en-US
      await clickSelector(cdpClient, '[data-testid="mobile-onboarding-settings-btn"]');
      await waitForCondition(
        cdpClient,
        `document.querySelector('.m-settings-page')?.getAttribute('data-open') === 'true'`,
        'mobile settings open',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="mobile-settings-row-general"]');
      const langTrigger = '[data-general-settings="mobile"] [data-testid="settings-language-select"]';
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('${langTrigger}')) && /English/.test(document.querySelector('${langTrigger}')?.textContent || '')`,
        'mobile language dropdown with English fallback',
        10_000,
      );
      await clickSelector(cdpClient, langTrigger);
      await waitForCondition(
        cdpClient,
        `[...document.querySelectorAll('[role="dialog"] [data-card-option="true"]')].some(el => el.textContent?.includes('简体中文'))`,
        'mobile language bottom sheet',
        10_000,
      );
      await cdpClient.evalExpr(`(() => {
        const opt = [...document.querySelectorAll('[role="dialog"] [data-card-option="true"]')].find(el => el.textContent?.includes('简体中文'));
        opt?.click();
      })()`);
      await waitForCondition(
        cdpClient,
        `document.documentElement.lang === 'zh-CN' && /语言/.test(document.querySelector('.m-settings-page')?.innerText || '')`,
        'mobile settings Chinese copy after UI switch',
        10_000,
      );
      cdpClient.assertCleanExceptions('mobile settings language switch');

      runAdb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'], { deviceId });
      await sleep(1500);
      const zhOverrideCheck = await inspectBootLocale({ localeCmd: 'en-US', email: 'android-zh@example.com' });
      assert.equal(zhOverrideCheck.docLang, 'zh-CN', 'Android WebView manual UI zh preference must persist over OS locale');
      assert.equal(zhOverrideCheck.storedLang, 'zh');

      const otpStats = stack.getStats().otpRequests;
      assert.equal(otpStats.length, 5, `Expected 5 Android UI OTP requests, got ${otpStats.length}`);
      assert.deepEqual(
        otpStats.map((r) => ({ locale: r.locale, acceptLanguage: r.acceptLanguage, resolvedLocale: r.resolvedLocale })),
        [
          { locale: expectedAndroidDefault, acceptLanguage: expectedAndroidDefault, resolvedLocale: expectedAndroidDefault === 'zh-CN' ? 'zh-CN' : 'en-US' },
          { locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
          { locale: 'ja-JP', acceptLanguage: 'ja-JP', resolvedLocale: 'en-US' },
          { locale: 'en-US', acceptLanguage: 'en-US', resolvedLocale: 'en-US' },
          { locale: 'zh-CN', acceptLanguage: 'zh-CN', resolvedLocale: 'zh-CN' },
        ],
      );
      console.log('  ✔ Android WebView OS-locale switch & real-UI OTP localization E2E PASSED:', {
        coldStart: `${osLocaleBoot.navLang}->${osLocaleBoot.docLang}`,
        zhSwitch: `${zhSwitchBoot.navLang}->${zhSwitchBoot.docLang}`,
        jaSwitch: `${jaSwitchBoot.navLang}->${jaSwitchBoot.docLang}`,
        thSwitch: `${thSwitchBoot.navLang}->${thSwitchBoot.docLang}`,
        override: `${zhOverrideCheck.navLang}->${zhOverrideCheck.docLang}`,
      });
    }

    // 1. Verify synthetic relay WS URLs bypass GatewayWsProxyServer rewrite
    const proxiedSynthetic = await cdpClient.evalExpr(
      'window.hermesDesktop.proxyWebSocketUrl("wss://inst_test.relay.hermes.internal/api/ws?ticket=abc")',
    );
    assert.equal(
      proxiedSynthetic,
      'wss://inst_test.relay.hermes.internal/api/ws?ticket=abc',
      'Android Capacitor bridge must not rewrite synthetic relay WS URLs to local WS proxy',
    );

    // 2. Full real Android WebView UI Relay-Only E2E: Cloud login -> Gateway credential auth -> Send message -> Stream echo
    await openCloudPasswordLoginStep(cdpClient, { useRealBackend });
    await fillInputSelector(cdpClient, '[data-testid="onboard-cloud-email-input"]', stack.email);
    await fillInputSelector(cdpClient, '[data-testid="onboard-cloud-password-input"]', stack.password);
    await clickSelector(cdpClient, '[data-testid="onboard-cloud-login-btn"]');

    await waitForCondition(
      cdpClient,
      `Boolean(document.querySelector('[data-testid="onboard-gateway-login"]')) || !document.querySelector('[data-testid="mobile-onboarding-page"]')`,
      'onboard-gateway-login or mobile onboarding dismissal after Cloud login',
      25_000,
    );

    const hasOnboardGatewayLogin = await cdpClient.evalExpr(
      `Boolean(document.querySelector('[data-testid="onboard-gateway-login"]'))`,
    );
    if (hasOnboardGatewayLogin) {
      await fillInputSelector(cdpClient, '[data-testid="onboard-gw-user-input"]', stack.gatewayUsername);
      await fillInputSelector(cdpClient, '[data-testid="onboard-gw-pass-input"]', stack.gatewayPassword);
      await clickSelector(cdpClient, '[data-testid="onboard-gw-submit-btn"]');

      await waitForCondition(
        cdpClient,
        `!document.querySelector('[data-testid="mobile-onboarding-page"]')`,
        'mobile onboarding dismissal after gateway auth',
        25_000,
      );
    } else {

      const gatewayId = `relay_${stack.instanceId}`;
      await clickSelector(cdpClient, '[data-testid="mobile-settings-trigger"]');
      await waitForCondition(
        cdpClient,
        `document.querySelector('.m-settings-page')?.getAttribute('data-open') === 'true'`,
        'mobile settings open from home',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="mobile-settings-row-gateway"]');
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="mobile-settings-gateway"]'))`,
        'mobile gateway settings subpage',
        10_000,
      );

      await waitForCondition(
        cdpClient,
        `(() => {
          const reauth = document.querySelector('[data-testid="gateway-reauth-btn-${gatewayId}"]');
          if (reauth) return true;
          const conn = document.querySelector('[data-testid="gateway-connect-btn-${gatewayId}"]');
          if (conn) conn.click();
          return false;
        })()`,
        `gateway reauth button (${gatewayId})`,
        25_000,
      );
      await clickSelector(cdpClient, `[data-testid="gateway-reauth-btn-${gatewayId}"]`);
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="gateway-reauth-dialog"]'))`,
        'gateway reauth dialog',
        10_000,
      );
      await fillInputSelector(cdpClient, `[data-testid="gateway-reauth-username-${gatewayId}"]`, stack.gatewayUsername);
      await fillInputSelector(cdpClient, `[data-testid="gateway-reauth-password-${gatewayId}"]`, stack.gatewayPassword);
      await clickSelector(cdpClient, `[data-testid="gateway-reauth-submit-${gatewayId}"]`);
      await waitForCondition(
        cdpClient,
        `!document.querySelector('[data-testid="gateway-reauth-dialog"]')`,
        'gateway reauth dialog close',
        20_000,
      );

      await waitForCondition(
        cdpClient,
        `/中继|Relay/i.test(document.querySelector('[data-testid="gateway-active-route-${gatewayId}"]')?.innerText || '')`,
        `gateway active route badge (${gatewayId})`,
        20_000,
      );

      await clickSelector(cdpClient, '[data-testid="mobile-settings-back"]');
      await waitForCondition(
        cdpClient,
        `document.querySelector('.m-settings-page')?.getAttribute('data-subpage') === 'root'`,
        'mobile settings back to root',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="mobile-settings-back"]');
      await waitForCondition(
        cdpClient,
        `document.querySelector('.m-settings-page')?.getAttribute('data-open') === 'false'`,
        'mobile settings close back to home',
        10_000,
      );
    }

    // Wait for real session/bot rows or new-chat trigger on Mobile Home (proving initial Noise_IK tunnel + RPC connected)
    await waitForCondition(
      cdpClient,
      `Boolean(document.querySelector('button.m-entity-row[data-kind="session"], button.m-entity-row[data-kind="bot"], [data-testid="mobile-new-chat-trigger"]'))`,
      'mobile home session/bot row or new-chat trigger',
      25_000,
    );
    if (!useRealBackend) {
      // 2.5 Verify MainActivity.java HermesDevice/<name>/<release> UA & initial control-plane Android device metadata
      const ua = await cdpClient.evalExpr('navigator.userAgent');
      const uaMatch = /HermesDevice\/([^/\s]+)\/([^/\s]+)/.exec(String(ua || ''));
      assert.ok(uaMatch, `Expected MainActivity.java HermesDevice/<name>/<release> in Android WebView UA, got: ${ua}`);
      const decodedDeviceName = decodeURIComponent(uaMatch[1]);
      const decodedAndroidRelease = decodeURIComponent(uaMatch[2]);
      assert.ok(decodedDeviceName.length > 0 && decodedDeviceName !== 'hermes-android', `Expected real Android device name, got: ${decodedDeviceName}`);
      const expectedLabel = `${decodedDeviceName} (Android ${decodedAndroidRelease})`;
      const expectedOsMajor = `Android ${decodedAndroidRelease}`;

      const initialStats = stack.getStats();
      assert.ok(initialStats.noiseHandshakes >= 1, `Expected >=1 initial Noise_IK handshake, got ${initialStats.noiseHandshakes}`);
      const initialDevices = initialStats.authorizedDevices;
      assert.ok(initialDevices.length >= 1, 'Expected >=1 authorized Android device recorded by control plane');
      const androidDev = initialDevices.find((d) => d.instanceId === stack.instanceId) ?? initialDevices[0];
      const oldDeviceId = androidDev.deviceId;
      assert.match(oldDeviceId, /^[0-9a-f]{24}$/i, `Expected 24-hex per-userId deviceId, got ${oldDeviceId}`);
      assert.equal(androidDev.label, expectedLabel, `Expected Android label "${expectedLabel}", got "${androidDev.label}"`);
      assert.notEqual(androidDev.label, 'hermes-android');
      assert.equal(androidDev.platform, 'android');
      assert.equal(androidDev.osMajor, expectedOsMajor);
      console.log('  ✔ Android Step 2.5 (MainActivity UA & device metadata) PASSED:', { oldDeviceId, label: expectedLabel });

      // 2.6 Verify Mobile Settings -> Grouped Devices UI & 409 DEVICE_ID_CONFLICT -> reauthorizeThisDevice rotation from Home
      const gatewayId = `relay_${stack.instanceId}`;
      console.log('  [2.6a] opening settings -> gateway -> grouped devices subpage...');
      await clickSelector(cdpClient, '[data-testid="mobile-settings-trigger"]');
      await waitForCondition(
        cdpClient,
        `document.querySelector('.m-settings-page')?.getAttribute('data-open') === 'true'`,
        'mobile settings open for devices check',
        10_000,
      );
      await sleep(300);
      await clickSelector(cdpClient, '[data-testid="mobile-settings-row-gateway"]');
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="gateway-open-devices-btn"]'))`,
        'gateway open devices button',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="gateway-open-devices-btn"]');
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="gateway-devices-subpage"]')) && Boolean(document.querySelector('[data-testid="cloud-device-group-${oldDeviceId}"]'))`,
        `grouped device row (${oldDeviceId})`,
        10_000,
      );
      const groupText = await cdpClient.evalExpr(
        `document.querySelector('[data-testid="cloud-device-group-${oldDeviceId}"]')?.innerText || ''`,
      );
      assert.ok(groupText.includes(expectedLabel), `Expected Android device group "${expectedLabel}", got: ${groupText}`);
      assert.ok(groupText.includes(stack.displayName), `Expected instance name "${stack.displayName}" in device group, got: ${groupText}`);

      await clickSelector(cdpClient, '[data-testid="mobile-settings-back"]');
      await waitForCondition(
        cdpClient,
        `!document.querySelector('[data-testid="gateway-devices-subpage"]') && Boolean(document.querySelector('[data-testid="gateway-manage-btn-${gatewayId}"]'))`,
        'return to mobile gateway list from devices subpage',
        10_000,
      );

      console.log('  [2.6b] disconnecting & triggering 409 DEVICE_ID_CONFLICT re-authorization...');
      stack.seedDeviceIdConflict(oldDeviceId);
      const authBeforeConflict = stack.getStats().deviceAuthCalls;
      await clickSelector(cdpClient, `[data-testid="gateway-manage-btn-${gatewayId}"]`);
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="gateway-mobile-service-row"]'))`,
        'gateway mobile service row',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="gateway-mobile-service-row"]');
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="gateway-mobile-service-sheet"]')) && Boolean(document.querySelector('[data-testid="gateway-manage-disconnect-btn"]'))`,
        'gateway manage disconnect button',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="gateway-manage-disconnect-btn"]');
      await waitForCondition(
        cdpClient,
        `!document.querySelector('[data-testid="gateway-manage-disconnect-btn"]')`,
        'gateway manage disconnect button cleared after disconnect',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="gateway-mobile-service-close-btn"]');
      await waitForCondition(
        cdpClient,
        `!document.querySelector('[data-testid="gateway-mobile-service-sheet"]')`,
        'gateway mobile service sheet closed after disconnect',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="mobile-settings-back"]');
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="gateway-connect-btn-${gatewayId}"]'))`,
        `gateway connect button (${gatewayId})`,
        15_000,
      );
      await clickSelector(cdpClient, `[data-testid="gateway-connect-btn-${gatewayId}"]`);
      await waitForCondition(
        cdpClient,
        `Boolean(document.querySelector('[data-testid="relay-reauthorize-device-btn"]'))`,
        'relay reauthorize device button after 409 conflict',
        15_000,
      );
      const hasPwModal = await cdpClient.evalExpr(`Boolean(document.querySelector('[data-testid="gateway-reauth-dialog"]'))`);
      assert.equal(hasPwModal, false, '409 DEVICE_ID_CONFLICT must not open gateway password modal');
      await sleep(1500);
      assert.equal(
        stack.getStats().deviceAuthCalls,
        authBeforeConflict + 1,
        'Android 409 DEVICE_ID_CONFLICT must stop retry loop after 1 attempt',
      );

      console.log('  [2.6c] clicking re-authorize & verifying rotated deviceId + active relay...');
      await clickSelector(cdpClient, '[data-testid="relay-reauthorize-device-btn"]');
      await waitForCondition(
        cdpClient,
        `!document.querySelector('[data-testid="relay-reauthorize-device-btn"]') && /中继|Relay/i.test(document.querySelector('[data-testid="gateway-active-route-${gatewayId}"]')?.innerText || '')`,
        'gateway active relay route after Android 409 device re-authorization',
        20_000,
      );
      const postReauthDevs = stack.getStats().authorizedDevices;
      const rotatedDev = postReauthDevs.find((d) => d.instanceId === stack.instanceId && d.deviceId !== oldDeviceId);
      assert.ok(rotatedDev, 'Expected rotated Android deviceId recorded after 409 re-authorization');
      assert.match(rotatedDev.deviceId, /^[0-9a-f]{24}$/i);
      assert.equal(rotatedDev.label, expectedLabel);
      assert.equal(rotatedDev.platform, 'android');
      assert.equal(rotatedDev.osMajor, expectedOsMajor);

      console.log('  [2.6d] closing settings back to mobile home...');
      await clickSelector(cdpClient, '[data-testid="mobile-settings-back"]');
      await waitForCondition(
        cdpClient,
        `document.querySelector('.m-settings-page')?.getAttribute('data-subpage') === 'root'`,
        'mobile settings back to root after reauth',
        10_000,
      );
      await clickSelector(cdpClient, '[data-testid="mobile-settings-back"]');
      await waitForCondition(
        cdpClient,
        `document.querySelector('.m-settings-page')?.getAttribute('data-open') === 'false'`,
        'mobile settings closed after reauth',
        10_000,
      );
    }

    // 2.7 Enter Conversation Stage ONCE: verify top-right inspector button geometry & open/back
    console.log('  [2.7] entering conversation stage & verifying top-right inspector geometry...');
    await waitForCondition(
      cdpClient,
      `Boolean(document.querySelector('button.m-entity-row[data-kind="session"], button.m-entity-row[data-kind="bot"], [data-testid="mobile-new-chat-trigger"]'))`,
      'mobile home row after 409 reauth',
      15_000,
    );
    const hasEntityRow = await cdpClient.evalExpr(
      `Boolean(document.querySelector('button.m-entity-row[data-kind="session"], button.m-entity-row[data-kind="bot"]'))`,
    );
    if (hasEntityRow) {
      await clickSelector(cdpClient, 'button.m-entity-row[data-kind="session"], button.m-entity-row[data-kind="bot"]');
    } else {
      await clickSelector(cdpClient, '[data-testid="mobile-new-chat-trigger"]');
    }

    await waitForCondition(
      cdpClient,
      `(() => {
        const shell = document.querySelector('[data-testid="mobile-workspace-shell"]');
        const btn = document.querySelector('[data-testid="mobile-stage-open-inspector"]');
        const scrim = document.querySelector('.m-stage__presence-scrim');
        const input = document.querySelector('#mobile-stage-prompt-input');
        if (shell?.getAttribute('data-active-pane') !== 'stage' || !btn || !scrim || !input || input.disabled) return false;
        return Math.abs(scrim.getBoundingClientRect().right - window.innerWidth) <= 2;
      })()`,
      'mobile conversation stage settled & enabled prompt input',
      20_000,
    );
    const stageGeom = await cdpClient.evalExpr(`(() => {
      const btn = document.querySelector('[data-testid="mobile-stage-open-inspector"]');
      const scrim = document.querySelector('.m-stage__presence-scrim');
      const presence = document.querySelector('#react-conv-presence-host');
      const connPill = document.querySelector('.m-stage__presence-scrim .conn-pill--stage');
      if (!btn || !scrim) return null;
      const cs = window.getComputedStyle(btn);
      const btnRect = btn.getBoundingClientRect();
      const scrimRect = scrim.getBoundingClientRect();
      const headerEl =
        presence?.getAttribute('data-replaced') === 'true'
          ? connPill
          : presence;
      const headerVisible =
        headerEl &&
        window.getComputedStyle(headerEl).display !== 'none' &&
        window.getComputedStyle(headerEl).visibility !== 'hidden';
      const headerRect = headerVisible ? headerEl.getBoundingClientRect() : null;
      return {
        position: cs.position,
        btnRect: { left: btnRect.left, right: btnRect.right, top: btnRect.top, width: btnRect.width, height: btnRect.height },
        scrimRect: { top: scrimRect.top, right: scrimRect.right },
        headerRect: headerRect ? { top: headerRect.top, right: headerRect.right, width: headerRect.width } : null,
      };
    })()`);
    assert.ok(stageGeom, 'Expected inspector button & presence scrim geometry in Android WebView');
    assert.equal(stageGeom.position, 'absolute', `Expected .m-stage__inspector-btn position absolute, got ${stageGeom.position}`);
    assert.ok(stageGeom.btnRect.width >= 32 && stageGeom.btnRect.height >= 32, 'Inspector button must meet >=32px dimensions');
    assert.ok(Math.abs((stageGeom.scrimRect.right - stageGeom.btnRect.right) - 14) <= 6, `Inspector button right offset drifted: ${JSON.stringify(stageGeom)}`);
    assert.ok(
      stageGeom.btnRect.top >= stageGeom.scrimRect.top - 1,
      `Inspector button above scrim top: ${JSON.stringify(stageGeom)}`,
    );
    if (stageGeom.headerRect && stageGeom.headerRect.width > 0) {
      assert.ok(
        stageGeom.btnRect.top <= stageGeom.headerRect.top + 12,
        `Inspector button dropped below header top band: ${JSON.stringify(stageGeom)}`,
      );
      assert.ok(stageGeom.btnRect.left >= stageGeom.headerRect.right - 2, `Inspector button overlaps visible header pill: ${JSON.stringify(stageGeom)}`);
    }

    await clickSelector(cdpClient, '[data-testid="mobile-stage-open-inspector"]');
    await waitForCondition(
      cdpClient,
      `document.querySelector('[data-testid="mobile-workspace-shell"]')?.getAttribute('data-active-pane') === 'inspector' && Boolean(document.querySelector('[data-testid="mobile-inspector-pane"]'))`,
      'mobile inspector pane open',
      10_000,
    );
    await waitForCondition(
      cdpClient,
      `document.querySelector('[data-testid="mobile-inspector-back-stage"]') === null && window.dispatchEvent(new CustomEvent('hermes-mobile-back', { cancelable: true })) !== undefined`,
      'mobile inspector back-stage removed and back event dispatched',
      10_000,
    );
    await waitForCondition(
      cdpClient,
      `document.querySelector('[data-testid="mobile-workspace-shell"]')?.getAttribute('data-active-pane') === 'stage' && Boolean(document.querySelector('[data-testid="mobile-stage-open-inspector"]'))`,
      'mobile stage restored after inspector back',
      10_000,
    );

    // 2.8 Concurrent Deliverable PNG (>=500 KiB) + File Tree (/api/fs/list) + Live Chat under WAN Relay
    console.log('  [2.8a] sending chat prompt over Noise_IK tunnel...');
    const probePrompt = useRealBackend
      ? 'Ping Android Real Fullstack Relay E2E'
      : 'Ping Android WebView Relay UI E2E';
    const expectedReply = useRealBackend
      ? (stack.mockOpenAiUrl ? 'REAL_GW_E2E_OK' : '')
      : `L3 Echo [RelayE2E]: ${probePrompt}`;

    await fillInputSelector(cdpClient, '#mobile-stage-prompt-input', probePrompt, true);
    await clickSelector(cdpClient, '.m-composer__send-btn[data-ready="true"]', 10_000);

    console.log('  [2.8b] downloading >=500KiB deliverable PNG + listing files while waiting for streaming reply...');
    const relayBaseUrl = `https://${stack.instanceId}.relay.hermes.internal`;
    const candidateDeliverables = useRealBackend
      ? [
          stack.deliverablePath,
          '/opt/data/deliverables/e2e-deliverable-512k.png',
          '/opt/data/workspace/deliverables/e2e-deliverable-512k.png',
        ].filter(Boolean)
      : [stack.deliverablePath].filter(Boolean);

    let mediaRes;
    try {
      mediaRes = await cdpClient.evalExpr(`(async () => {
        const api = window.hermesDesktop;
        const baseUrl = ${JSON.stringify(relayBaseUrl)};
        const expected = ${JSON.stringify(expectedReply)};

        const runMediaAndTree = async () => {
          const t0 = Date.now();
          window.__step28Stage = 'default-cwd';
          let cwd = '/opt/data';
          try {
            const dc = await api.httpProxy({ baseUrl, path: '/api/fs/default-cwd' });
            if (dc && typeof dc.cwd === 'string' && dc.cwd.trim()) cwd = dc.cwd.trim();
          // gate-degrade: fallback to default deliverables dir if gateway omits default-cwd
          } catch {}

          window.__step28Stage = 'file-tree';
          let tree = null;
          for (const treePath of ['/api/files', '/api/fs/list']) {
            try {
              const res = await api.httpProxy({ baseUrl, path: treePath, params: { path: cwd } });
              if (res && Array.isArray(res.entries)) { tree = res; break; }
            // gate-degrade: try alternate file list route supported by gateway version
            } catch {}
          }

          window.__step28Stage = 'download';
          const candidates = [
            ...new Set([
              ...${JSON.stringify(candidateDeliverables)},
              ...(cwd ? [cwd.replace(/\\/+$/, '') + '/deliverables/e2e-deliverable-512k.png'] : []),
            ]),
          ];
          let dataUrl = '';
          let usedPath = '';
          const errors = [];
          for (const p of candidates) {
            try {
              const out = await api.httpProxy({ baseUrl, path: '/api/fs/download', params: { path: p } });
              if (typeof out === 'string' && out.startsWith('data:image/png;base64,')) {
                dataUrl = out;
                usedPath = p;
                break;
              }
              errors.push(p + ' -> unexpected payload type ' + typeof out);
            } catch (err) {
              const msg = err && err.message ? err.message : String(err);
              errors.push(p + ' -> ' + msg);
            }
          }
          if (!dataUrl) {
            throw new Error('Deliverable PNG download failed across candidates: ' + errors.join(' | '));
          }

          window.__step28Stage = 'img-decode';
          const imgDims = await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
            img.onerror = () => reject(new Error('WebView <img> decode failed for deliverable PNG'));
            img.src = dataUrl;
          });
          window.__step28Stage = 'done';

          const b64Len = dataUrl.split(',')[1]?.length || 0;
          const approxBytes = Math.floor((b64Len * 3) / 4);
          return {
            cwd,
            treeCount: tree ? tree.entries.length : -1,
            usedPath,
            approxBytes,
            imgDims,
            mediaMs: Date.now() - t0,
          };
        };

        const waitChatReply = async () => {
          const t0 = Date.now();
          if (!expected) {
            await new Promise((r) => setTimeout(r, 1000));
            return Date.now() - t0;
          }
          const deadline = Date.now() + 40_000;
          while (Date.now() < deadline) {
            const txt = String(document.querySelector('#conversation-stream')?.innerText || '');
            if (txt.includes(expected)) return Date.now() - t0;
            await new Promise((r) => setTimeout(r, 200));
          }
          throw new Error('Timed out inside WebView waiting for streaming reply: ' + expected);
        };

        const [mediaOut, chatMs] = await Promise.all([runMediaAndTree(), waitChatReply()]);
        return { ...mediaOut, chatMs };
      })()`, 50_000);
      console.log('  [2.8c] WebView concurrent deliverable+tree+chat result:', mediaRes);
    } catch (err) {
      if (!useRealBackend) {
        console.error('  [2.8-diag] stack.getStats():', stack.getStats());
      }
      try {
        console.error('  [2.8-diag] adb devices:', runAdb(['devices'], {}));
      // gate-degrade: best-effort adb device state diagnostic
      } catch {}
      throw err;
    }
    assert.ok(mediaRes.treeCount >= 0, `Expected valid file tree response from /api/files or /api/fs/list, got ${JSON.stringify(mediaRes)}`);
    assert.ok(mediaRes.approxBytes >= 500_000, `Expected >= 500KB PNG deliverable, got ${mediaRes.approxBytes}B`);
    assert.ok(mediaRes.imgDims.w > 0 && mediaRes.imgDims.h > 0, `Expected decoded PNG dimensions > 0, got ${JSON.stringify(mediaRes.imgDims)}`);
    await waitForCondition(
      cdpClient,
      `!/正在同步中|\\bSyncing\\b/i.test(document.querySelector('.m-stage__presence-scrim')?.innerText || '')`,
      'Android UI not stuck on syncing indicator after transfer',
      15_000,
    );
    cdpClient.assertCleanExceptions('Android WebView Relay UI chat + deliverable E2E');
    console.log('  ✔ Android WebView Concurrent 512KiB Deliverable PNG + File Tree + Chat PASSED:', mediaRes);

    if (useRealBackend) {
      return;
    }

    const stats = stack.getStats();
    assert.ok(stats.logins >= 1, `Expected >=1 Cloud login, got ${stats.logins}`);
    assert.ok(stats.assigns >= 2, `Expected >=2 scheduler assigns (initial + post-409 rotation), got ${stats.assigns}`);
    assert.ok(stats.noiseHandshakes >= 2, `Expected >=2 Noise_IK handshakes on POP (initial + post-409 rotation), got ${stats.noiseHandshakes}`);
    assert.ok(stats.httpRequests >= 2, `Expected >=2 tunneled HTTP requests, got ${stats.httpRequests}`);
    assert.ok(stats.wsOpens >= 1, `Expected >=1 tunneled WS open, got ${stats.wsOpens}`);
    assert.ok(stats.wsMessages >= 1, `Expected >=1 tunneled WS message, got ${stats.wsMessages}`);
    console.log('  ✔ Android WebView Real Device Meta + Grouped Devices + 409 Re-auth + Top-Right Inspector + Rotated Relay Chat PASSED:', stats);
  } finally {
    try { cdpClient?.ws?.close(); } catch {}
    // Stop app before resetting app locales so WebView/SwiftShader doesn't restart mid-handover to next test.
    try {
      runAdb(['shell', 'am', 'force-stop', 'com.hermesflux.app'], { deviceId });
    // gate-degrade: best-effort cleanup before handing emulator to next test
    } catch {}
    try { runAdb(['shell', 'cmd', 'locale', 'set-app-locales', 'com.hermesflux.app', '--user', 'current', '--locales', ''], { deviceId }); } catch {}
    try { runAdb(['forward', '--remove', `tcp:${cdpPort}`], { deviceId }); } catch {}
    for (const p of reversedPorts) {
      // gate-degrade: best-effort reverse port cleanup on exit
      try { runAdb(['reverse', '--remove', `tcp:${p}`], { deviceId }); } catch {}
    }
    await stack.close();
  }
}

async function main() {
  console.log('[Hermes Flux Emulator ADB Automated Verifier]');
  console.log(`  ADB: ${adbBin}`);
  console.log(`  APK: ${apkPath}`);
  console.log(`  Relay E2E: ${enableRelayE2E ? 'enabled' : 'disabled'}`);

  if (!fs.existsSync(apkPath)) {
    throw new Error(`Debug APK not found: ${apkPath}. Run Android build first.`);
  }

  console.log('1. Waiting for Android emulator to appear in ADB...');
  const deviceId = await waitForEmulatorDevice();
  console.log(`  ✔ Device connected: ${deviceId}`);

  console.log('2. Waiting for Android OS boot to complete (sys.boot_completed = 1)...');
  await waitForBootCompleted(deviceId);
  console.log('  ✔ Android OS boot completed successfully.');
  try {
    runAdb(['shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '0'], { deviceId });
  // gate-degrade: best-effort disable soft IME popup in headless emulator to prevent WebView resize churn
  } catch {}

  console.log(`3. Installing ${path.basename(apkPath)} into emulator...`);
  const installOut = runAdb(['install', '-r', apkPath], { deviceId, timeout: 120_000 });
  console.log(`  ✔ APK install result: ${installOut.trim()}`);
  if (!installOut.includes('Success')) {
    throw new Error('APK installation failed');
  }

  console.log('4. Launching com.hermesflux.app/.MainActivity...');
  try { runAdb(['logcat', '-c'], { deviceId }); } catch {}
  const startOut = runAdb(['shell', 'am', 'start', '-n', 'com.hermesflux.app/.MainActivity'], { deviceId });
  console.log(`  ✔ Activity launch result: ${startOut.trim()}`);

  console.log('5. Verifying App process is alive...');
  let pid = '';
  const pidDeadline = Date.now() + 8_000;
  while (Date.now() < pidDeadline && !pid) {
    try {
      pid = runAdb(['shell', 'pidof', 'com.hermesflux.app'], { deviceId }).trim();
    // gate-degrade: process may still be spawning during initial poll
    } catch {}
    if (!pid) await sleep(250);
  }
  if (pid) {
    await sleep(500);
    try {
      pid = runAdb(['shell', 'pidof', 'com.hermesflux.app'], { deviceId }).trim();
    // gate-degrade: re-verify process survived initial frame
    } catch {
      pid = '';
    }
  }
  if (!pid) {
    const crash = runAdb(['logcat', '-d', '-b', 'crash'], { deviceId });
    throw new Error(`App process died immediately after launch:\n${crash}`);
  }
  console.log(`  ✔ App process running with PID: ${pid}`);

  console.log('6. Capturing emulator screen to PNG...');
  try {
    fs.mkdirSync(path.dirname(screencapPath), { recursive: true });
    const pngBuf = runAdb(['exec-out', 'screencap', '-p'], { deviceId, encoding: 'buffer' });
    fs.writeFileSync(screencapPath, pngBuf);
    console.log(`  ✔ Physical screencap saved: ${screencapPath} (${(pngBuf.length / 1024).toFixed(1)} KB)`);
  } catch (e) {
    console.warn('Screenshot capture notice:', e.message);
  }

  if (enableRelayE2E) {
    await runRelayWebViewE2E(deviceId);
  }

  console.log('\n======================================================');
  console.log('✔ Android Emulator Live Verification PASSED!');
  console.log('======================================================\n');
}

function resolveIsMainEntry() {
  if (typeof import.meta.main === 'boolean') return import.meta.main;
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    // gate-degrade: fallback to lexical URL comparison when realpath cannot resolve argv[1]
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

if (resolveIsMainEntry()) {
  main().catch((err) => {
    console.error('✖ Android Emulator Verification failed:', err);
    process.exit(1);
  });
}
