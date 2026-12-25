#!/usr/bin/env node
/**
 * Real iOS Simulator Build & OS-Locale Auto-Detection E2E Runner (macos-latest).
 * Builds App.app for iphonesimulator, boots an available iPhone simulator, and verifies:
 *   1. Untouched simulator OS default language with ZERO app CLI launch args.
 *   2. Real iOS OS `AppleLanguages` (`NSUserDefaults` -> `Locale.preferredLanguages` ->
 *      `window.__hermesNativeSystemLocales`) with ZERO app CLI args across:
 *      zh-Hans-CN -> zh-CN, zh-Hant-TW -> zh-TW, ja-JP -> ja-JP,
 *      ar-SA -> ar-SA (dir=rtl), [th-TH, ko-KR] -> ko-KR, th-TH -> en-US.
 *   3. Manual WKWebView Mobile Language Select dropdown override persisting `zh-CN`
 *      across relaunch under `en-US` OS locale with ZERO app CLI args.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const IOS_APP_DIR = path.join(REPO_ROOT, 'packages/mobile/ios/App');
const APP_BUNDLE = path.join(
  IOS_APP_DIR,
  'build/DerivedData/Build/Products/Debug-iphonesimulator/App.app',
);
const BUNDLE_ID = 'com.hermesflux.app';
const DOM_READY_RE = /\[flux-dom-ready\]\s*(\{[^\r\n]*\})/;
const LAUNCH_TIMEOUT_MS = 75_000;
const TERMINATE_SETTLE_MS = 500;
const SIM_READY_TIMEOUT_MS = 180_000;
const SPRINGBOARD_RETRY_WINDOW_MS = 120_000;
const SPRINGBOARD_TRANSIENT_RE =
  /FBSOpenApplicationServiceErrorDomain|Unable to launch|not ready|Busy|timed out waiting for SpringBoard/i;

const t0 = Date.now();
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1);
const logPhase = (msg) => console.log(`[iOS E2E +${elapsed()}s] ${msg}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(cmd, args, cwd = REPO_ROOT) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function findAvailableIphoneUdid() {
  const out = run('xcrun', ['simctl', 'list', 'devices', 'available', '-j']);
  const data = JSON.parse(out);
  for (const list of Object.values(data.devices || {})) {
    for (const dev of list) {
      if (dev.isAvailable && String(dev.name || '').includes('iPhone')) {
        return dev.udid;
      }
    }
  }
  throw new Error('No available iPhone simulator device found');
}

function parseDomReadyPayload(logs) {
  const match = DOM_READY_RE.exec(logs);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function setSimulatorLanguages(udid, langs, appleLocale) {
  run('xcrun', ['simctl', 'spawn', udid, 'defaults', 'write', 'Apple Global Domain', 'AppleLanguages', '-array', ...langs], IOS_APP_DIR);
  run('xcrun', ['simctl', 'spawn', udid, 'defaults', 'write', BUNDLE_ID, 'AppleLanguages', '-array', ...langs], IOS_APP_DIR);
  if (appleLocale) {
    run('xcrun', ['simctl', 'spawn', udid, 'defaults', 'write', 'Apple Global Domain', 'AppleLocale', '-string', appleLocale], IOS_APP_DIR);
  }
}

function clearAppLanguageOverride(udid) {
  try {
    run('xcrun', ['simctl', 'spawn', udid, 'defaults', 'delete', BUNDLE_ID, 'AppleLanguages'], IOS_APP_DIR);
  // gate-degrade: app domain AppleLanguages may not exist yet
  } catch {}
}

function readSimGlobalLanguages(udid) {
  try {
    return run('xcrun', ['simctl', 'spawn', udid, 'defaults', 'read', 'Apple Global Domain', 'AppleLanguages'], IOS_APP_DIR).trim();
  // gate-degrade: simulator global domain may use default en-US without explicit plist entry
  } catch {
    return '';
  }
}

async function waitForSimulatorInstallReady(udid) {
  const bootDeadline = Date.now() + SIM_READY_TIMEOUT_MS;
  let lastState = 'unknown';
  while (Date.now() < bootDeadline) {
    try {
      const out = run('xcrun', ['simctl', 'list', 'devices', '-j']);
      const data = JSON.parse(out);
      for (const list of Object.values(data.devices || {})) {
        const match = list.find((d) => d.udid === udid);
        if (match) {
          lastState = String(match.state || 'unknown');
          break;
        }
      }
      if (lastState === 'Booted') break;
      if (lastState === 'Shutdown') {
        try {
          run('xcrun', ['simctl', 'boot', udid], IOS_APP_DIR);
        // gate-degrade: simulator may already be transitioning out of Shutdown
        } catch {}
      }
    // gate-degrade: CoreSimulator device list may settle transiently during boot
    } catch {}
    await sleep(2000);
  }
  if (lastState !== 'Booted') {
    throw new Error(`Simulator ${udid} did not reach Booted state within ${SIM_READY_TIMEOUT_MS}ms (last state=${lastState})`);
  }
  logPhase(`Simulator ${udid} reached Booted state; waiting for installd...`);

  const installdDeadline = Date.now() + SIM_READY_TIMEOUT_MS;
  let installdReady = false;
  while (Date.now() < installdDeadline) {
    try {
      run('xcrun', ['simctl', 'listapps', udid], IOS_APP_DIR);
      installdReady = true;
      break;
    // gate-degrade: installd starts asynchronously after simulator reaches Booted
    } catch {}
    await sleep(2000);
  }
  if (!installdReady) {
    throw new Error(`Simulator ${udid} installd did not become ready within ${SIM_READY_TIMEOUT_MS}ms`);
  }
  logPhase(`Simulator ${udid} installd is ready.`);
}

async function launchAndAwaitDomReady(udid, label, extraEnv = {}) {
  let lastErr = null;
  let appAttempt = 0;
  const springboardDeadline = Date.now() + SPRINGBOARD_RETRY_WINDOW_MS;

  while (appAttempt < 2) {
    appAttempt += 1;
    try {
      run('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], IOS_APP_DIR);
    // gate-degrade: app may not be running prior to launch
    } catch {}
    await sleep(TERMINATE_SETTLE_MS);

    const launchStartedAt = Date.now();
    try {
      const result = await new Promise((resolve, reject) => {
        const child = spawn(
          'xcrun',
          ['simctl', 'launch', '--terminate-running-process', '--console-pty', udid, BUNDLE_ID],
          {
            cwd: IOS_APP_DIR,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, SIMCTL_CHILD_NSUnbufferedIO: 'YES', ...extraEnv },
          },
        );
        let output = '';
        let settled = false;
        const finish = (err, payload) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            child.kill('SIGTERM');
          // gate-degrade: simctl child may have already exited
          } catch {}
          if (err) reject(err);
          else resolve({ output, payload });
        };
        const onChunk = (chunk) => {
          output += chunk.toString('utf8');
          const payload = parseDomReadyPayload(output);
          if (payload) finish(null, payload);
        };
        child.stdout.on('data', onChunk);
        child.stderr.on('data', onChunk);
        child.on('error', (err) => finish(err));
        child.on('exit', (code) => {
          if (!settled) {
            finish(new Error(`simctl launch exited early (code=${code}) before [flux-dom-ready] for ${label}:\n${output}`));
          }
        });
        const timer = setTimeout(() => {
          finish(new Error(`Timed out after ${LAUNCH_TIMEOUT_MS}ms waiting for [flux-dom-ready] (${label}). Captured:\n${output}`));
        }, LAUNCH_TIMEOUT_MS);
      });
      return result;
    } catch (err) {
      lastErr = err;
      const launchElapsedMs = Date.now() - launchStartedAt;
      const isSpringBoardWarmup =
        launchElapsedMs < 15_000 &&
        SPRINGBOARD_TRANSIENT_RE.test(err.message) &&
        Date.now() < springboardDeadline;
      if (isSpringBoardWarmup) {
        appAttempt -= 1;
        logPhase(`[iOS ${label}] SpringBoard still warming up, retrying in 3s...`);
        await sleep(3000);
        continue;
      }
      if (appAttempt >= 2) {
        try {
          const osLog = run(
            'xcrun',
            ['simctl', 'spawn', udid, 'log', 'show', '--last', '2m', '--style', 'compact', '--predicate', 'process == "App" OR subsystem CONTAINS "WebKit"'],
            IOS_APP_DIR,
          );
          console.error(`  [iOS ${label}] Diagnostic simctl log show tail:\n${osLog.slice(-3000)}`);
        // gate-degrade: best-effort simulator diagnostic log capture on failure
        } catch {}
      }
    }
  }
  throw lastErr;
}

async function runLocaleCase(udid, label, langs, appleLocale, expectedDocLang, expectedShortLang, expectedDir = 'ltr') {
  setSimulatorLanguages(udid, langs, appleLocale);
  const { output, payload } = await launchAndAwaitDomReady(udid, label);
  assert.ok(payload, `Missing [flux-dom-ready] JSON in iOS log for ${label}:\n${output}`);
  assert.equal(payload.mounted, true, `Expected mounted=true in [flux-dom-ready], got ${JSON.stringify(payload)}`);
  assert.equal(payload.docLang, expectedDocLang, `Expected docLang=${expectedDocLang} for ${label}, got ${JSON.stringify(payload)}`);
  assert.equal(payload.lang, expectedShortLang, `Expected lang=${expectedShortLang} for ${label}, got ${JSON.stringify(payload)}`);
  assert.equal(payload.docDir, expectedDir, `Expected docDir=${expectedDir} for ${label}, got ${JSON.stringify(payload)}`);
  assert.ok(Array.isArray(payload.nativeLocales) && payload.nativeLocales.length > 0, `Expected nativeLocales in [flux-dom-ready], got ${JSON.stringify(payload)}`);
  const uiSample = String(payload.uiSample || '').trim();
  assert.ok(uiSample.length > 0, `Expected non-empty visible uiSample for ${label}`);

  if (expectedDocLang === 'zh-CN') {
    assert.match(uiSample, /通过|连接/, `Expected Simplified Chinese copy for ${label}, got: "${uiSample}"`);
  } else if (expectedDocLang === 'zh-TW') {
    assert.match(uiSample, /透過|連線/, `Expected Traditional Chinese copy for ${label}, got: "${uiSample}"`);
  } else if (expectedDocLang === 'en-US') {
    assert.match(uiSample, /Connect/i, `Expected English copy for ${label}, got: "${uiSample}"`);
  } else if (expectedDocLang === 'ja-JP') {
    assert.match(uiSample, /[\u3040-\u30ff]/, `Expected Japanese copy for ${label}, got: "${uiSample}"`);
  } else if (expectedDocLang === 'ko-KR') {
    assert.match(uiSample, /[\uac00-\ud7af]/, `Expected Korean copy for ${label}, got: "${uiSample}"`);
  } else if (expectedDocLang === 'ar-SA') {
    assert.match(uiSample, /[\u0600-\u06ff]/, `Expected Arabic copy for ${label}, got: "${uiSample}"`);
  }
  console.log(`✔ iOS Simulator OS-locale PASSED: ${label} -> ${expectedDocLang} (dir=${expectedDir}, nativeLocales=${JSON.stringify(payload.nativeLocales)}, sample="${uiSample}")`);
}

async function startEvalBridgeServer() {
  const queue = [];
  const pending = new Map();
  let seq = 1;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/next') {
      if (queue.length === 0) { res.writeHead(204); res.end(); return; }
      const payload = Buffer.from(JSON.stringify(queue.shift()), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': payload.length });
      res.end(payload);
      return;
    }
    if (req.method === 'POST' && u.pathname === '/result') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const w = pending.get(msg.id);
          if (w) { pending.delete(msg.id); w(msg); }
        // gate-degrade: ignore malformed test bridge POST body
        } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  return {
    baseUrl,
    async evalExpr(expr, timeoutMs = 20_000) {
      const id = `cmd_${seq++}`;
      const script = `const __v = await (${expr}); return __v === undefined ? 'null' : JSON.stringify(__v);`;
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`iOS eval timeout: ${expr.slice(0, 100)}`)); }, timeoutMs);
        pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
        queue.push({ id, script });
      });
      if (!result.ok) throw new Error(result.error || 'iOS eval error');
      return JSON.parse(result.rawJson || 'null');
    },
    async close() {
      for (const [, fn] of pending) fn({ ok: false, error: 'closed' });
      pending.clear();
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(() => resolve(undefined)));
    },
  };
}

async function waitForEval(bridge, expr, desc, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await bridge.evalExpr(`Boolean(${expr})`, 8_000)) return;
    // gate-degrade: poll WKWebView condition until ready
    } catch {}
    await sleep(250);
  }
  throw new Error(`Timed out waiting for iOS WKWebView: ${desc}`);
}

async function main() {
  const udid = process.env.IOS_SIMULATOR_UDID?.trim() || findAvailableIphoneUdid();
  logPhase(`Using iPhone simulator UDID: ${udid}`);
  try {
    spawn('xcrun', ['simctl', 'boot', udid], { cwd: IOS_APP_DIR, detached: true, stdio: 'ignore' }).unref();
  // gate-degrade: simulator may already be booting or booted
  } catch {}

  const hostArch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  logPhase(`Building Debug iOS Simulator App (arch=${hostArch})...`);
  execFileSync(
    'xcodebuild',
    [
      '-project', 'App.xcodeproj',
      '-scheme', 'App',
      '-configuration', 'Debug',
      '-sdk', 'iphonesimulator',
      '-destination', `platform=iOS Simulator,id=${udid}`,
      '-derivedDataPath', 'build/DerivedData',
      'CODE_SIGNING_ALLOWED=NO',
      'ONLY_ACTIVE_ARCH=YES',
      `ARCHS=${hostArch}`,
      'COMPILER_INDEX_STORE_ENABLE=NO',
      'ENABLE_PREVIEWS=NO',
      'build',
    ],
    { cwd: IOS_APP_DIR, stdio: 'inherit' },
  );
  logPhase('xcodebuild succeeded.');

  await waitForSimulatorInstallReady(udid);

  try {
    run('xcrun', ['simctl', 'uninstall', udid, BUNDLE_ID], IOS_APP_DIR);
  // gate-degrade: clean install before locale checks
  } catch {}
  let installed = false;
  let lastInstallErr = null;
  for (let i = 1; i <= 3 && !installed; i += 1) {
    try {
      run('xcrun', ['simctl', 'install', udid, APP_BUNDLE], IOS_APP_DIR);
      installed = true;
    } catch (err) {
      lastInstallErr = err;
      logPhase(`simctl install attempt ${i}/3 failed (${err.message}), retrying in 3s...`);
      await sleep(3000);
    }
  }
  if (!installed) throw lastInstallErr;

  try {
    // Step 1: untouched simulator OS default language with zero CLI args
    clearAppLanguageOverride(udid);
    const simDefaultRaw = readSimGlobalLanguages(udid);
    logPhase(`Simulator global AppleLanguages default: ${simDefaultRaw || '(default en-US)'}`);
    const defaultRun = await launchAndAwaitDomReady(udid, 'untouched-default');
    assert.equal(defaultRun.payload.mounted, true);
    assert.ok(Array.isArray(defaultRun.payload.nativeLocales) && defaultRun.payload.nativeLocales.length > 0);
    logPhase(`✔ Step 1 untouched simulator cold start: docLang=${defaultRun.payload.docLang} docDir=${defaultRun.payload.docDir} nativeLocales=${JSON.stringify(defaultRun.payload.nativeLocales)}`);

    // Step 2: real OS-level AppleLanguages matrix with zero app CLI args
    await runLocaleCase(udid, 'zh-Hans-CN', ['zh-Hans-CN'], 'zh_CN', 'zh-CN', 'zh', 'ltr');
    await runLocaleCase(udid, 'zh-Hant-TW', ['zh-Hant-TW'], 'zh_TW', 'zh-TW', 'zh-hant', 'ltr');
    await runLocaleCase(udid, 'ja-JP', ['ja-JP'], 'ja_JP', 'ja-JP', 'ja', 'ltr');
    await runLocaleCase(udid, 'ar-SA', ['ar-SA'], 'ar_SA', 'ar-SA', 'ar', 'rtl');
    await runLocaleCase(udid, 'th-TH,ko-KR', ['th-TH', 'ko-KR'], 'th_TH', 'ko-KR', 'ko', 'ltr');
    await runLocaleCase(udid, 'th-TH', ['th-TH'], 'th_TH', 'en-US', 'en', 'ltr');

    // Step 3: manual WKWebView Select dropdown switch persists zh-CN over OS en-US relaunch
    setSimulatorLanguages(udid, ['en-US'], 'en_US');
    const bridge = await startEvalBridgeServer();
    let appProc = null;
    try {
      appProc = spawn(
        'xcrun',
        ['simctl', 'launch', '--terminate-running-process', '--console-pty', udid, BUNDLE_ID],
        {
          cwd: IOS_APP_DIR,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            SIMCTL_CHILD_NSUnbufferedIO: 'YES',
            SIMCTL_CHILD_FLUX_IOS_E2E_BRIDGE_URL: bridge.baseUrl,
          },
        },
      );
      await waitForEval(bridge, `Boolean(document.querySelector('[data-testid="mobile-onboarding-language"]'))`, 'mobile onboarding language Select', 35_000);
      const initial = await bridge.evalExpr(`({ docLang: document.documentElement.lang, stored: localStorage.getItem('hermes_flux_lang') })`);
      assert.equal(initial.docLang, 'en-US');
      assert.equal(initial.stored, null, 'Auto-detected iOS cold start must not persist hermes_flux_lang');
      await bridge.evalExpr(`document.querySelector('[data-testid="mobile-onboarding-language"]').click()`);
      await waitForEval(
        bridge,
        `[...document.querySelectorAll('[role="dialog"] [data-card-option="true"]')].some(el => el.textContent?.includes('简体中文'))`,
        'iOS language bottom sheet option 简体中文',
        10_000,
      );
      await bridge.evalExpr(`(() => { const o = [...document.querySelectorAll('[role="dialog"] [data-card-option="true"]')].find(el => el.textContent?.includes('简体中文')); o?.click(); })()`);
      await waitForEval(
        bridge,
        `document.documentElement.lang === 'zh-CN' && localStorage.getItem('hermes_flux_lang') === 'zh'`,
        'iOS manual switch persisted zh-CN',
        10_000,
      );
      console.log('✔ iOS Simulator manual Select dropdown switch -> zh-CN (stored=zh)');
    } finally {
      try { appProc?.kill('SIGTERM'); } catch {}
      await bridge.close();
    }

    const persistRun = await launchAndAwaitDomReady(udid, 'persist-zh-over-en');
    assert.equal(persistRun.payload.docLang, 'zh-CN', `Expected persisted zh-CN over OS en-US, got ${JSON.stringify(persistRun.payload)}`);
    assert.equal(persistRun.payload.lang, 'zh');
    assert.equal(persistRun.payload.docDir, 'ltr');
    console.log('✔ iOS Simulator manual override persisted zh-CN across zero-arg relaunch under OS en-US');
  } finally {
    try {
      setSimulatorLanguages(udid, ['en-US'], 'en_US');
      clearAppLanguageOverride(udid);
      run('xcrun', ['simctl', 'terminate', udid, BUNDLE_ID], IOS_APP_DIR);
    // gate-degrade: best-effort simulator language reset & app terminate
    } catch {}
  }

  logPhase('✔ iOS Simulator native OS-locale E2E suite PASSED.');
}

main().catch((err) => {
  console.error('✖ iOS Simulator locale E2E failed:', err);
  process.exit(1);
});
