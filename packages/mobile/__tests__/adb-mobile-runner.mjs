#!/usr/bin/env node
/**
 * Hermes Flux Cross-Platform Android Emulator Automated Runner & Relay E2E Verifier.
 *
 * Modes:
 *   Default: wait for booted emulator, install debug APK, launch MainActivity, verify alive + screencap.
 *   --relay-e2e (or RELAY_E2E=1): additionally runs full end-to-end Relay-Only E2EE verification
 *     inside the real Android WebView via ADB reverse + DevTools CDP (X25519 keygen, Noise_IK tunnel,
 *     httpProxy /api/status, authenticateGateway Cookie/ws-ticket, and relayRpcOpen JSON-RPC ping/pong).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
    if (msg.id == null) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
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
  return { ws, evalExpr };
}

async function runRelayWebViewE2E(deviceId) {
  console.log('8. Running Android WebView Relay-Only E2EE CDP E2E...');
  const { startRelayE2EStack } = await import('../../../e2e/l3/harness/relay-e2e-stack.mjs');
  const stack = await startRelayE2EStack({
    instanceId: `inst_relay_e2e_${Date.now().toString(36)}`,
  });
  const cdpPort = 9229;
  let socketName = '';
  let cdpClient = null;

  try {
    runAdb(['reverse', `tcp:${stack.controlPlanePort}`, `tcp:${stack.controlPlanePort}`], { deviceId });
    runAdb(['reverse', `tcp:${stack.popPort}`, `tcp:${stack.popPort}`], { deviceId });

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

          let ready = false;
          for (let i = 0; i < 60; i += 1) {
            ready = Boolean(
              await cdpClient.evalExpr(
                "Boolean(window.hermesDesktop?.relayLogin && window.hermesDesktop?.relayRequestOtp && document.readyState === 'complete' && document.documentElement?.dataset?.appHidden !== undefined && document.getElementById('flux-app-root') && !document.querySelector('[data-boot-splash=\"true\"]'))",
              ),
            );
            if (ready) break;
            await sleep(500);
          }
          if (!ready) {
            throw new Error(`Timed out after 30000ms waiting for WebView DOM & appBootstrap readiness (${tag})`);
          }
          console.log(`  [${tag} attempt ${attempt}] WebView DOM ready, inspecting locale & requesting OTP...`);

          const info = await cdpClient.evalExpr(`(async () => {
        const docLang = document.documentElement.lang;
        const navLang = navigator.language || '';
        const languages = Array.isArray(navigator.languages) ? navigator.languages : [];
        const hasSplash = Boolean(document.querySelector('[data-boot-splash="true"]'));
        const storedLang = localStorage.getItem('hermes_flux_lang');
        const otpRes = await window.hermesDesktop.relayRequestOtp({
          email: ${JSON.stringify(email)},
          controlPlaneUrl: ${JSON.stringify(stack.controlPlaneUrl)},
          locale: docLang,
        });
        return { docLang, navLang, languages, hasSplash, storedLang, otpRes };
      })()`);
          console.log(`  [${tag} attempt ${attempt}] Result: nav=${info?.navLang} doc=${info?.docLang} stored=${info?.storedLang} otpOk=${info?.otpRes?.ok}`);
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

    // 0a. Clear app data for clean cold-start Android OS-locale auto-detection check
    runAdb(['shell', 'pm', 'clear', 'com.hermesflux.app'], { deviceId });
    const osLocaleBoot = await inspectBootLocale({ localeCmd: null, email: 'android-en@example.com' });
    const expectedAndroidDefault = /^zh(?:$|[-_])/i.test(osLocaleBoot.navLang) ? 'zh-CN' : 'en-US';
    assert.equal(
      osLocaleBoot.docLang,
      expectedAndroidDefault,
      `Android WebView cold start must follow OS locale with en-US fallback (${JSON.stringify({ docLang: osLocaleBoot.docLang, navLang: osLocaleBoot.navLang, languages: osLocaleBoot.languages, hasSplash: osLocaleBoot.hasSplash, storedLang: osLocaleBoot.storedLang })})`,
    );
    assert.equal(osLocaleBoot.storedLang, null, 'Android cold start must not persist hermes_flux_lang');
    assert.equal(osLocaleBoot.otpRes?.ok, true, 'Android cold-start relayRequestOtp failed');

    // 0a2. Switch Android OS/app locale to zh-CN & reopen WITHOUT pm clear
    const zhSwitchBoot = await inspectBootLocale({ localeCmd: 'zh-CN', email: 'android-os-zh@example.com' });
    assert.match(zhSwitchBoot.navLang, /^zh(?:$|[-_])/i, `Expected Android WebView navigator.language zh*, got ${zhSwitchBoot.navLang}`);
    assert.equal(
      zhSwitchBoot.docLang,
      'zh-CN',
      `Android WebView must switch to zh-CN after OS locale change (${JSON.stringify(zhSwitchBoot)})`,
    );
    assert.equal(zhSwitchBoot.storedLang, null);
    assert.equal(zhSwitchBoot.otpRes?.ok, true, 'Android OS-zh relayRequestOtp failed');

    // 0a3. Switch Android OS/app locale to unsupported ja-JP & reopen WITHOUT pm clear -> English fallback
    const jaSwitchBoot = await inspectBootLocale({ localeCmd: 'ja-JP', email: 'android-os-ja@example.com' });
    assert.match(jaSwitchBoot.navLang, /^ja(?:$|[-_])/i, `Expected Android WebView navigator.language ja*, got ${jaSwitchBoot.navLang}`);
    assert.equal(
      jaSwitchBoot.docLang,
      'en-US',
      `Android WebView must fall back to en-US for unsupported ja-JP (${JSON.stringify(jaSwitchBoot)})`,
    );
    assert.equal(jaSwitchBoot.storedLang, null);
    assert.equal(jaSwitchBoot.otpRes?.ok, true, 'Android OS-ja relayRequestOtp failed');

    // 0b. Persist manual zh override across full Android Activity restart under en-US locale
    await cdpClient.evalExpr("localStorage.setItem('hermes_flux_lang', 'zh');");
    runAdb(['shell', 'input', 'keyevent', 'KEYCODE_HOME'], { deviceId });
    await sleep(1500);
    const zhOverrideCheck = await inspectBootLocale({ localeCmd: 'en-US', email: 'android-zh@example.com' });
    assert.equal(zhOverrideCheck.docLang, 'zh-CN', 'Android WebView manual zh preference must persist over OS locale');
    assert.equal(zhOverrideCheck.otpRes?.ok, true, 'Android zh relayRequestOtp failed');
    const otpStats = stack.getStats().otpRequests;
    assert.equal(otpStats.length, 4, `Expected 4 Android OTP requests, got ${otpStats.length}`);
    assert.deepEqual(
      otpStats.map((r) => r.resolvedLocale),
      [expectedAndroidDefault, 'zh-CN', 'en-US', 'zh-CN'],
    );
    console.log('  ✔ Android WebView OS-locale switch & OTP localization E2E PASSED:', {
      coldStart: `${osLocaleBoot.navLang}->${osLocaleBoot.docLang}`,
      zhSwitch: `${zhSwitchBoot.navLang}->${zhSwitchBoot.docLang}`,
      jaSwitch: `${jaSwitchBoot.navLang}->${jaSwitchBoot.docLang}`,
      override: `${zhOverrideCheck.navLang}->${zhOverrideCheck.docLang}`,
    });

    // 1. Verify synthetic relay WS URLs bypass GatewayWsProxyServer rewrite
    const proxiedSynthetic = await cdpClient.evalExpr(
      'window.hermesDesktop.proxyWebSocketUrl("wss://inst_test.relay.hermes.internal/api/ws?ticket=abc")',
    );
    assert.equal(
      proxiedSynthetic,
      'wss://inst_test.relay.hermes.internal/api/ws?ticket=abc',
      'Android Capacitor bridge must not rewrite synthetic relay WS URLs to local WS proxy',
    );

    // 2. Authenticate + connect E2EE tunnel + verify HTTP status & JSON-RPC ping/pong
    const result = await cdpClient.evalExpr(`(async () => {
      await window.hermesDesktop.relayLogout().catch(() => {});
      const login = await window.hermesDesktop.relayLogin({
        email: ${JSON.stringify(stack.email)},
        password: ${JSON.stringify(stack.password)},
        controlPlaneUrl: ${JSON.stringify(stack.controlPlaneUrl)},
      });
      if (!login?.ok) throw new Error('relayLogin failed: ' + JSON.stringify(login));

      const conn = await window.hermesDesktop.relayConnectInstance({
        instanceId: ${JSON.stringify(stack.instanceId)},
      });
      if (!conn?.ok) throw new Error('relayConnectInstance failed: ' + JSON.stringify(conn));

      const origin = conn.gatewayUrl;
      const status = await window.hermesDesktop.httpProxy({
        baseUrl: origin,
        path: '/api/status',
        method: 'GET',
      });

      const auth = await window.hermesDesktop.authenticateGateway({
        url: origin,
        username: ${JSON.stringify(stack.gatewayUsername)},
        password: ${JSON.stringify(stack.gatewayPassword)},
      });
      if (!auth?.ok || !auth?.ticket) {
        throw new Error('authenticateGateway failed: ' + JSON.stringify(auth));
      }

      const rawWsUrl = origin.replace(/^https:/, 'wss:') + '/api/ws?ticket=' + encodeURIComponent(auth.ticket);
      const effectiveWsUrl = window.hermesDesktop.proxyWebSocketUrl(rawWsUrl);
      if (effectiveWsUrl !== rawWsUrl) {
        throw new Error('Expected synthetic WS URL unchanged, got: ' + effectiveWsUrl);
      }

      const rpc = await new Promise((resolve) => {
        let done = false;
        let targetId = null;
        const earlyBySocket = new Map();
        const trace = [];
        const finish = (out) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          try { off?.(); } catch {}
          resolve({ ...out, trace });
        };
        const timer = setTimeout(() => finish({ ok: false, error: 'RPC timeout' }), 15000);
        const handleEv = (ev) => {
          trace.push({ socketId: ev.socketId, kind: ev.kind, message: ev.message, data: ev.data ? String(ev.data).slice(0, 160) : undefined });
          if (ev.kind === 'open') {
            window.hermesDesktop.relayRpcSend(
              ev.socketId,
              JSON.stringify({ jsonrpc: '2.0', id: 'adb-ping-1', method: 'ping' }),
            );
          } else if (ev.kind === 'message') {
            let parsed = null;
            try { parsed = JSON.parse(ev.data); } catch {}
            if (parsed && parsed.id === 'adb-ping-1') {
              finish({ ok: true, parsed });
              try { window.hermesDesktop.relayRpcClose(ev.socketId); } catch {}
            }
          } else if (ev.kind === 'error' || ev.kind === 'close') {
            finish({ ok: false, stage: ev.kind, message: ev.message });
          }
        };
        const off = window.hermesDesktop.onRelayRpcEvent((ev) => {
          if (targetId === null) {
            const list = earlyBySocket.get(ev.socketId) || [];
            list.push(ev);
            earlyBySocket.set(ev.socketId, list);
            return;
          }
          if (ev.socketId !== targetId) return;
          handleEv(ev);
        });
        window.hermesDesktop.relayRpcOpen(effectiveWsUrl).then((sid) => {
          targetId = sid;
          const queued = earlyBySocket.get(sid) || [];
          earlyBySocket.clear();
          for (const ev of queued) handleEv(ev);
        }).catch((err) => {
          finish({ ok: false, stage: 'relayRpcOpen', error: err?.message || String(err) });
        });
      });

      await window.hermesDesktop.relayLogout().catch(() => {});
      return { status, authOk: auth.ok, rpc };
    })()`, 45_000);

    assert.equal(result.status?.overall, 'ok', 'httpProxy(/api/status) over Android Relay tunnel failed');
    assert.equal(result.authOk, true, 'authenticateGateway over Android Relay tunnel failed');
    assert.equal(result.rpc?.ok, true, `Android relayRpcOpen JSON-RPC failed: ${JSON.stringify(result.rpc)}`);
    assert.deepEqual(result.rpc?.parsed?.result, { pong: true });

    const stats = stack.getStats();
    assert.equal(stats.noiseHandshakes, 1, 'Expected 1 Noise_IK handshake on POP');
    assert.ok(stats.httpRequests >= 3, `Expected >=3 tunneled HTTP requests, got ${stats.httpRequests}`);
    assert.ok(stats.wsOpens >= 1, `Expected >=1 tunneled WS open, got ${stats.wsOpens}`);
    console.log('  ✔ Android WebView Relay-Only E2EE CDP check PASSED:', stats);
  } finally {
    try { cdpClient?.ws?.close(); } catch {}
    try { runAdb(['shell', 'cmd', 'locale', 'set-app-locales', 'com.hermesflux.app', '--user', 'current', '--locales', ''], { deviceId }); } catch {}
    try { runAdb(['forward', '--remove', `tcp:${cdpPort}`], { deviceId }); } catch {}
    try { runAdb(['reverse', '--remove', `tcp:${stack.controlPlanePort}`], { deviceId }); } catch {}
    try { runAdb(['reverse', '--remove', `tcp:${stack.popPort}`], { deviceId }); } catch {}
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
  await sleep(4000);

  console.log('5. Verifying App process is alive...');
  let pid = '';
  try {
    pid = runAdb(['shell', 'pidof', 'com.hermesflux.app'], { deviceId }).trim();
  } catch {}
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

main().catch((err) => {
  console.error('✖ Android Emulator Verification failed:', err);
  process.exit(1);
});
