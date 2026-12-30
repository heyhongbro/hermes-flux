import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEphemeralGateway } from '../../../e2e/l3/harness/ephemeral-gateway-harness.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const appVersion = String(rootPkg.version || '0.1.4').trim();
const EXE_EXT = process.platform === 'win32' ? '.exe' : '';
const SDK_ROOT =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || '', 'Android/Sdk')
    : path.join(process.env.HOME || '', 'Android/Sdk'));
const ADB_PATH = fs.existsSync(path.join(SDK_ROOT, `platform-tools/adb${EXE_EXT}`))
  ? path.join(SDK_ROOT, `platform-tools/adb${EXE_EXT}`)
  : `adb${EXE_EXT}`;
const EMULATOR_PATH = path.join(SDK_ROOT, `emulator/emulator${EXE_EXT}`);
const APK_CANDIDATES = [
  path.join(REPO_ROOT, `packages/mobile/release/Hermes-Flux-${appVersion}-debug.apk`),
  path.join(REPO_ROOT, 'packages/mobile/android/app/build/outputs/apk/debug/app-debug.apk'),
];
const APK_PATH = APK_CANDIDATES.find((p) => fs.existsSync(p)) || APK_CANDIDATES[1];
const APP_ID = 'com.hermesflux.app';
const AVD_NAME = process.env.HERMES_ANDROID_AVD || 'test';
const EMULATOR_LAUNCH_ARGS = [
  '-avd',
  AVD_NAME,
  '-no-window',
  '-no-audio',
  '-no-boot-anim',
  '-no-snapshot',
  '-no-metrics',
  '-gpu',
  'swiftshader_indirect',
  '-camera-back',
  'none',
  '-camera-front',
  'none',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TRANSIENT_CDP_ERROR_RE =
  /WebView CDP WebSocket (closed|not open)|Execution context was destroyed|Cannot find context with specified id|Inspected target navigated or closed|Target closed/i;

export const TELEMETRY_RELOAD_READY_EXPR =
  'window.__hfReloadPending !== "1" && document.documentElement?.dataset?.telemetryReady === "true" && Boolean(window.hermesMobile && window.hermesMobile.telemetrySaveState)';

export function isTransientWebViewCdpError(err) {
  const msg = String(err?.message || err || '');
  if (!msg || msg.startsWith('WebView CDP eval error:')) return false;
  return TRANSIENT_CDP_ERROR_RE.test(msg);
}

export async function evalJsWithCdpRecovery({
  getCdp,
  setCdp,
  reconnect,
  recordExceptions,
  expression,
  maxAttempts = 2,
}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const current = getCdp();
    try {
      if (!current) {
        throw new Error('WebView CDP WebSocket not open');
      }
      return await current.evalJs(expression);
    // gate-degrade: WebView CDP socket or execution context may reset transiently during navigation or process recycle; drain exceptions and reconnect
    } catch (err) {
      if (attempt >= maxAttempts || !isTransientWebViewCdpError(err)) {
        throw err;
      }
      const drained = current?.drainExceptions?.() || current?.getUncaughtExceptions?.() || [];
      if (drained.length > 0) {
        recordExceptions?.(drained);
      }
      try {
        current?.close?.();
      // gate-degrade: closing an already-closed CDP handle during reconnect is safe
      } catch {}
      const next = await reconnect(attempt, err);
      setCdp(next);
    }
  }
}

export async function ensureTelemetryEndpointOverrideReload({
  url,
  evalJs,
  sleepFn = sleep,
  coldRelaunchWithDiskFlush = null,
  maxAttempts = 3,
  reloadWaitMs = 20_000,
  postTriggerDelayMs = 500,
  pollIntervalMs = 250,
  settleBeforeFirstReloadMs = 5_000,
  readinessExpr = TELEMETRY_RELOAD_READY_EXPR,
}) {
  // Let initial cold-boot telemetry init settle before firing location.reload()
  // to avoid tearing down Android WebView mid-bootstrap.
  const settleDeadline = Date.now() + settleBeforeFirstReloadMs;
  while (Date.now() < settleDeadline) {
    const initialReady = Boolean(
      await evalJs(
        'document.documentElement?.dataset?.telemetryReady === "true"',
        'reload-initial-settle',
      ),
    );
    if (initialReady) break;
    await sleepFn(pollIntervalMs);
  }

  let lastReady = false;
  let lastStored = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await evalJs(
      `window.__hfReloadPending = '1'; localStorage.setItem('hermes_flux_telemetry_endpoint_override', ${JSON.stringify(url)}); true`,
      `reload-endpoint-override-set-${attempt}`,
    );

    if (attempt < maxAttempts || !coldRelaunchWithDiskFlush) {
      // Prefer in-process location.reload() so Chromium retains in-memory localStorage
      // without racing an am force-stop SIGKILL before async LevelDB flush.
      try {
        await evalJs('setTimeout(() => location.reload(), 20); true', `reload-trigger-${attempt}`, 1);
      // gate-degrade: WebView CDP socket may close immediately when location.reload() starts
      } catch (err) {
        if (!isTransientWebViewCdpError(err)) throw err;
      }
      await sleepFn(postTriggerDelayMs);
    } else {
      // Final fallback after repeated reload crashes: gracefully pause to flush
      // localStorage to disk, stop app, clear pre-override queue, and cold-relaunch.
      await coldRelaunchWithDiskFlush(`reload-endpoint-override-reapply-${attempt}`);
    }

    let reloadedReady = false;
    const reloadDeadline = Date.now() + reloadWaitMs;
    while (Date.now() < reloadDeadline && !reloadedReady) {
      reloadedReady = Boolean(await evalJs(readinessExpr, `reload-ready-check-${attempt}`));
      if (!reloadedReady) await sleepFn(pollIntervalMs);
    }
    lastReady = reloadedReady;

    const storedOverride = String(
      (await evalJs(
        `localStorage.getItem('hermes_flux_telemetry_endpoint_override') || ''`,
        `reload-endpoint-override-verify-${attempt}`,
      )) || '',
    );
    lastStored = storedOverride;

    if (reloadedReady && storedOverride === url) {
      return { attempts: attempt, storedOverride };
    }
    console.warn(
      `[TTT-EMU-ANDROID] Endpoint override verification incomplete on attempt ${attempt}/${maxAttempts} (ready=${reloadedReady}, stored=${JSON.stringify(storedOverride)}, expected=${JSON.stringify(url)}); retrying...`,
    );
  }

  assert.equal(
    lastReady,
    true,
    `WebView must finish reloading with telemetry bridge ready after endpoint override (attempts=${maxAttempts}, storedOverride=${JSON.stringify(lastStored)})`,
  );
  assert.equal(
    lastStored,
    url,
    `Telemetry endpoint override must persist across reload/relaunch (attempts=${maxAttempts})`,
  );
}

function adbExec(args, serial = '') {
  const prefix = serial ? `"${ADB_PATH}" -s ${serial}` : `"${ADB_PATH}"`;
  return execSync(`${prefix} ${args}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function getFreePort() {
  const srv = http.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

function listOnlineDevices() {
  try {
    const out = adbExec('devices');
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('List of devices') && l.endsWith('\tdevice'))
      .map((l) => l.split('\t')[0]);
  // gate-degrade: adb server cold-start may return non-zero during initial poll
  } catch {
    return [];
  }
}

async function spawnAvdHeadless() {
  assert.equal(fs.existsSync(EMULATOR_PATH), true, `Missing Android emulator binary: ${EMULATOR_PATH}`);
  console.log(`[TTT-EMU-ANDROID] Launching ${AVD_NAME} headless...`);
  const emuProc = spawn(EMULATOR_PATH, EMULATOR_LAUNCH_ARGS, {
    detached: true,
    stdio: 'ignore',
  });
  emuProc.unref();

  let devices = [];
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    devices = listOnlineDevices();
    if (devices.length > 0) break;
    await sleep(1000);
  }
  assert.ok(devices.length > 0, 'Timed out waiting for Android emulator device');
  return devices[0];
}

async function waitForEmulatorBoot(serial) {
  const bootDeadline = Date.now() + 120_000;
  let lastErr = '';
  while (Date.now() < bootDeadline) {
    try {
      const bootProp = adbExec('shell getprop sys.boot_completed', serial).trim();
      if (bootProp === '1') {
        adbExec('shell pm path android', serial);
        return { booted: true, offline: false, lastErr: '' };
      }
      lastErr = `sys.boot_completed=${bootProp || '<empty>'}`;
    } catch (err) {
      lastErr = String(err?.message || err);
      const online = listOnlineDevices();
      if (!online.includes(serial)) {
        return { booted: false, offline: true, lastErr };
      }
    }
    await sleep(1000);
  }
  return { booted: false, offline: false, lastErr };
}

async function ensureEmulatorReady() {
  const devices = listOnlineDevices();
  let spawnedEmulator = false;
  let serial = '';

  if (devices.length === 0) {
    serial = await spawnAvdHeadless();
    spawnedEmulator = true;
  } else {
    serial = devices[0];
  }

  let status = await waitForEmulatorBoot(serial);
  if (!status.booted && status.offline && !spawnedEmulator && fs.existsSync(EMULATOR_PATH)) {
    console.warn(`[TTT-EMU-ANDROID] Emulator ${serial} went offline (${status.lastErr}); attempting single clean AVD restart...`);
    serial = await spawnAvdHeadless();
    spawnedEmulator = true;
    status = await waitForEmulatorBoot(serial);
  }

  assert.equal(
    status.booted,
    true,
    `Android emulator ${serial} failed to complete boot${status.lastErr ? ` (${status.lastErr})` : ''}`,
  );
  return { serial, spawnedEmulator };
}

async function connectWebViewCdp(serial, pid, sockTimeoutMs = 20_000) {
  let socketName = '';
  const sockDeadline = Date.now() + sockTimeoutMs;
  while (Date.now() < sockDeadline && !socketName) {
    try {
      const unixOut = adbExec('shell cat /proc/net/unix', serial);
      const exact = `webview_devtools_remote_${pid}`;
      if (unixOut.includes(exact)) {
        socketName = exact;
        break;
      }
      const match = unixOut.match(/@?(webview_devtools_remote_\d+)/);
      if (match) {
        socketName = match[1];
        break;
      }
    // gate-degrade: WebView DevTools unix socket initializes asynchronously after Activity launch
    } catch {
      // retry
    }
    await sleep(300);
  }
  assert.ok(socketName, `WebView DevTools socket not found for PID ${pid}`);

  const localCdpPort = await getFreePort();
  adbExec(`forward tcp:${localCdpPort} localabstract:${socketName}`, serial);

  let wsUrl = '';
  const targetDeadline = Date.now() + 15_000;
  while (Date.now() < targetDeadline && !wsUrl) {
    try {
      const res = await fetch(`http://127.0.0.1:${localCdpPort}/json`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) ?? targets[0];
        if (page?.webSocketDebuggerUrl) {
          const parsed = new URL(page.webSocketDebuggerUrl);
          parsed.hostname = '127.0.0.1';
          parsed.port = String(localCdpPort);
          wsUrl = parsed.toString();
        }
      }
    // gate-degrade: CDP JSON endpoint may take a moment after adb forward setup
    } catch {
      // retry
    }
    if (!wsUrl) await sleep(250);
  }
  assert.ok(wsUrl, `Failed to resolve WebView CDP WebSocket on port ${localCdpPort}`);

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const uncaughtExceptions = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params?.exceptionDetails;
      uncaughtExceptions.push(d?.exception?.description || d?.text || JSON.stringify(d || {}));
    }
  });
  ws.addEventListener('close', () => {
    for (const p of pending.values()) {
      p.reject(new Error(`WebView CDP WebSocket closed (pending ${p.label})`));
    }
    pending.clear();
  });

  const send = (method, params = {}, label = method) =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`WebView CDP WebSocket not open (before ${label})`));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject, label });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Runtime.enable');
  await send('Log.enable');

  const evalJs = async (expression) => {
    const preview = String(expression || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const label = preview ? `Runtime.evaluate: ${preview}` : 'Runtime.evaluate';
    const res = await send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      label,
    );
    if (res?.exceptionDetails) {
      throw new Error(`WebView CDP eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res?.result?.value;
  };

  return {
    evalJs,
    drainExceptions: () => uncaughtExceptions.splice(0),
    assertCleanExceptions: (ctx = 'WebView') => {
      assert.deepEqual(
        uncaughtExceptions,
        [],
        `Unhandled Runtime.exceptionThrown during ${ctx}:\n${uncaughtExceptions.join('\n')}`,
      );
    },
    close: () => {
      try {
        ws.close();
      // gate-degrade: WebSocket shutdown close race is harmless
      } catch {
        // ignore
      }
    },
  };
}

function readSandboxJson(serial, relPath) {
  try {
    const raw = adbExec(`shell run-as ${APP_ID} cat ${relPath}`, serial).trim();
    return raw ? JSON.parse(raw) : null;
  // gate-degrade: app sandbox file may not exist yet prior to consent or queue flush
  } catch {
    return null;
  }
}

async function main() {
  if (ADB_PATH.includes(path.sep)) {
    assert.equal(fs.existsSync(ADB_PATH), true, `Missing adb binary at ${ADB_PATH}`);
  }
  assert.equal(fs.existsSync(APK_PATH), true, `Missing debug APK at ${APK_PATH}`);

  const collected = [];
  let collector = null;
  let gw = null;
  let serial = '';
  let spawnedEmulator = false;
  let cdp = null;
  const recordedExceptions = [];
  const recordExceptions = (items) => {
    if (Array.isArray(items) && items.length > 0) {
      recordedExceptions.push(...items);
    }
  };
  const assertAllCleanExceptions = (ctx = 'WebView') => {
    recordExceptions(cdp?.drainExceptions?.() || []);
    assert.deepEqual(
      recordedExceptions,
      [],
      `Unhandled Runtime.exceptionThrown during ${ctx}:\n${recordedExceptions.join('\n')}`,
    );
  };

  const launchActivityAndWaitPid = async ({ clearFirst = false, clearLogcat = false, context = 'launch' } = {}) => {
    try {
      adbExec(`shell am force-stop ${APP_ID}`, serial);
    // gate-degrade: app may not be running prior to launch
    } catch {}
    await sleep(500);

    if (clearFirst) {
      adbExec(`shell pm clear ${APP_ID}`, serial);
      await sleep(1200);
    }
    if (clearLogcat) {
      adbExec('logcat -c', serial);
    }

    let verifiedPid = '';
    for (let attempt = 1; attempt <= 3 && !verifiedPid; attempt += 1) {
      try {
        adbExec(`shell am start -W -S -n ${APP_ID}/.MainActivity`, serial);
      // gate-degrade: am start -W -S may throw transiently while ActivityManager settles after pm clear
      } catch (err) {
        console.warn(`[TTT-EMU-ANDROID] Attempt ${attempt}/3 (${context}) am start warning: ${err?.message || err}`);
      }

      let candidatePid = '';
      const pidDeadline = Date.now() + 12_000;
      while (Date.now() < pidDeadline && !candidatePid) {
        try {
          candidatePid = adbExec(`shell pidof ${APP_ID}`, serial).trim().split(/\s+/)[0] || '';
        // gate-degrade: app process may still be spawning during initial poll
        } catch {
          // retry
        }
        if (!candidatePid) await sleep(400);
      }

      if (candidatePid) {
        await sleep(600);
        try {
          const confirmedPid = adbExec(`shell pidof ${APP_ID}`, serial).trim().split(/\s+/)[0] || '';
          if (confirmedPid) {
            verifiedPid = confirmedPid;
            break;
          }
        // gate-degrade: process may exit right after launch if pm clear teardown overlapped
        } catch {}
      }

      console.warn(`[TTT-EMU-ANDROID] Attempt ${attempt}/3 (${context}): ${APP_ID} process not alive; retrying...`);
      await sleep(1000);
    }

    if (!verifiedPid) {
      let crashOut = '';
      let actOut = '';
      try {
        crashOut = adbExec('logcat -d -b crash', serial).slice(-750);
      // gate-degrade: best-effort diagnostic capture on launch failure
      } catch {}
      try {
        actOut = adbExec('shell dumpsys activity activities', serial).slice(-750);
      // gate-degrade: best-effort diagnostic capture on launch failure
      } catch {}
      const diag = `--- logcat crash ---\n${crashOut}\n--- activities ---\n${actOut}`;
      assert.ok(verifiedPid, `Android MainActivity process must be alive (${context})\n${diag}`);
    }
    return verifiedPid;
  };

  const connectReadyWebView = async (pid) => {
    let activePid = pid;
    let client = null;
    const bridgeDeadline = Date.now() + 25_000;
    let mobileReady = false;
    let lastErr = '';
    while (Date.now() < bridgeDeadline && !mobileReady) {
      try {
        if (!client) {
          client = await connectWebViewCdp(serial, activePid, 8_000);
        }
        mobileReady = Boolean(
          await client.evalJs('Boolean(window.hermesMobile && window.hermesMobile.telemetrySaveState)'),
        );
      // gate-degrade: WebView CDP socket or renderer may reset during navigation/reload; verify PID and reconnect
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        client?.close();
        client = null;
        let currentPid = '';
        try {
          currentPid = adbExec(`shell pidof ${APP_ID}`, serial).trim().split(/\s+/)[0] || '';
        // gate-degrade: best-effort live PID check before CDP retry
        } catch {}
        if (!currentPid) {
          currentPid = await launchActivityAndWaitPid({ clearFirst: false, context: 'cdp-reconnect-recovery' });
        }
        activePid = currentPid;
      }
      if (!mobileReady) await sleep(200);
    }
    if (!mobileReady) {
      let livePid = '';
      let crashTail = '';
      try {
        livePid = adbExec(`shell pidof ${APP_ID}`, serial).trim();
      // gate-degrade: best-effort live PID diagnostic on CDP readiness failure
      } catch {}
      try {
        crashTail = adbExec('logcat -d -b crash', serial).slice(-400);
      // gate-degrade: best-effort crash log tail on CDP readiness failure
      } catch {}
      assert.equal(
        mobileReady,
        true,
        `window.hermesMobile telemetry bridge must be present in APK WebView${lastErr ? ` (lastErr: ${lastErr})` : ''} [livePid=${livePid || 'none'}]${crashTail ? `\n--- crash ---\n${crashTail}` : ''}`,
      );
    }
    return client;
  };

  const reconnectLiveWebView = async (context = 'cdp-reconnect') => {
    let targetPid = '';
    try {
      targetPid = adbExec(`shell pidof ${APP_ID}`, serial).trim().split(/\s+/)[0] || '';
    // gate-degrade: app process may exit transiently when WebView renderer restarts or reloads
    } catch {}
    console.warn(`[TTT-EMU-ANDROID] Recovering WebView CDP (${context}), pid=${targetPid || 'relaunch'}`);
    if (!targetPid) {
      targetPid = await launchActivityAndWaitPid({ clearFirst: false, context });
    }
    return connectReadyWebView(targetPid);
  };

  const evalJsSafe = (expression, context = 'cdp-eval', maxAttempts = 3) =>
    evalJsWithCdpRecovery({
      getCdp: () => cdp,
      setCdp: (next) => {
        cdp = next;
      },
      reconnect: () => reconnectLiveWebView(context),
      recordExceptions,
      expression,
      maxAttempts,
    });

  const reloadWithEndpointOverride = async (_pid, url) => {
    await ensureTelemetryEndpointOverrideReload({
      url,
      evalJs: evalJsSafe,
      coldRelaunchWithDiskFlush: async (context) => {
        adbExec('shell input keyevent KEYCODE_HOME', serial);
        await sleep(1500);
        recordExceptions(cdp?.drainExceptions?.() || []);
        cdp?.close();
        cdp = null;
        try {
          adbExec(`shell am force-stop ${APP_ID}`, serial);
        // gate-degrade: app may already have exited prior to cold relaunch
        } catch {}
        try {
          adbExec(`shell run-as ${APP_ID} rm -f files/telemetry-queue.json`, serial);
        // gate-degrade: pre-override telemetry queue file may not exist prior to relaunch
        } catch {}
        const relaunchPid = await launchActivityAndWaitPid({ clearFirst: false, context });
        cdp = await connectReadyWebView(relaunchPid);
      },
    });
  };

  try {
    collector = http.createServer((req, res) => {
      if (req.method === 'OPTIONS' && req.url === '/v1/telemetry/ingest') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'content-type',
        });
        res.end();
        return;
      }
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (req.method === 'POST' && req.url === '/v1/telemetry/ingest') {
          collected.push({ headers: { ...req.headers }, body: JSON.parse(raw || '{}'), ts: Date.now() });
          res.writeHead(202, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          });
          res.end('{"ok":true}');
          return;
        }
        res.writeHead(404);
        res.end('not found');
      });
    });

    await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve));
    const collectorPort = collector.address().port;
    const collectorUrl = `http://127.0.0.1:${collectorPort}`;
    gw = await createEphemeralGateway({ tag: 'AndroidEmu' });
    const gwPort = Number(new URL(gw.baseUrl).port);

    const emu = await ensureEmulatorReady();
    serial = emu.serial;
    spawnedEmulator = emu.spawnedEmulator;
    adbExec(`reverse tcp:${collectorPort} tcp:${collectorPort}`, serial);
    adbExec(`reverse tcp:${gwPort} tcp:${gwPort}`, serial);

    try {
      adbExec(`shell am force-stop ${APP_ID}`, serial);
    // gate-degrade: app may not be running before telemetry verifier install check
    } catch {}

    let skipInstall = false;
    if (process.env.FLUX_ANDROID_SKIP_REINSTALL === '1') {
      try {
        const pmOut = adbExec(`shell pm path ${APP_ID}`, serial);
        if (pmOut.includes('package:')) {
          skipInstall = true;
          console.log(`[TTT-EMU-ANDROID] Reusing already-installed ${APP_ID} on ${serial} (FLUX_ANDROID_SKIP_REINSTALL=1).`);
        }
      // gate-degrade: fallback to fresh install when pm path check fails
      } catch {}
    }

    if (!skipInstall) {
      console.log(`[TTT-EMU-ANDROID] Installing debug APK on ${serial}...`);
      let installOut = '';
      try {
        installOut = adbExec(`install -r "${APK_PATH}"`, serial);
      } catch (installErr) {
        const msg = String(installErr?.message || installErr);
        if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|INSTALL_FAILED_VERSION_DOWNGRADE/i.test(msg)) {
          try { adbExec(`uninstall ${APP_ID}`, serial); } catch {}
          installOut = adbExec(`install "${APK_PATH}"`, serial);
        } else {
          throw installErr;
        }
      }
      assert.equal(installOut.includes('Success'), true, `APK install failed: ${installOut}`);
    }

    const pid = await launchActivityAndWaitPid({ clearFirst: true, clearLogcat: true, context: 'initial-cold-launch' });
    cdp = await connectReadyWebView(pid);

    const crashLog = adbExec('logcat -d -b crash', serial);
    assert.equal(crashLog.includes('FATAL EXCEPTION'), false, `Unexpected Android crash: ${crashLog}`);
    assert.equal(collected.length, 0, 'Must emit 0 telemetry packets during initial cold launch before endpoint override');

    await reloadWithEndpointOverride(pid, collectorUrl);

    // Wait for mobile direct connect tab and connect to ephemeral gateway via adb reverse
    const uiDeadline = Date.now() + 15_000;
    let tabReady = false;
    while (Date.now() < uiDeadline && !tabReady) {
      tabReady = Boolean(
        await evalJsSafe(
          `Boolean(document.querySelector('[data-testid="onboard-mobile-tab-direct"]'))`,
          'wait-onboard-direct-tab',
        ),
      );
      if (!tabReady) await sleep(250);
    }
    assert.equal(tabReady, true, 'Mobile onboarding screen must render in APK WebView');

    await evalJsSafe(
      `document.querySelector('[data-testid="onboard-mobile-tab-direct"]').click()`,
      'click-onboard-direct-tab',
    );
    await sleep(200);

    // Fill React controlled inputs safely via native value setter and connect
    await evalJsSafe(
      `(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal('[data-testid="onboard-direct-host"]', ${JSON.stringify(`http://127.0.0.1:${gwPort}`)});
      setVal('[data-testid="onboard-direct-user"]', ${JSON.stringify(gw.username)});
      setVal('[data-testid="onboard-direct-pass"]', ${JSON.stringify(gw.password)});
    })()`,
      'fill-onboard-direct-form',
    );
    await sleep(150);
    await evalJsSafe(
      `document.querySelector('[data-testid="onboard-connect-btn"]').click()`,
      'click-onboard-connect',
    );

    // TTT-EMU-ANDROID-01: Onboarding closes directly into home without TelemetryConsentModal; opt-out default accepted state persists
    const homeDeadline = Date.now() + 15_000;
    let homeReady = false;
    while (Date.now() < homeDeadline && !homeReady) {
      homeReady = Boolean(
        await evalJsSafe(
          `Boolean(!document.querySelector('[data-testid="mobile-onboarding-page"]') && document.querySelector('[data-testid="mobile-settings-trigger"]'))`,
          'wait-mobile-home',
        ),
      );
      if (!homeReady) await sleep(250);
    }
    assert.equal(homeReady, true, 'Mobile home settings trigger must become visible after onboarding');

    const hasModal = Boolean(
      await evalJsSafe(
        `Boolean(document.querySelector('[data-testid="telemetry-consent-modal"], [data-testid="telemetry-consent-accept"]'))`,
        'assert-no-consent-modal',
      ),
    );
    assert.equal(hasModal, false, 'TelemetryConsentModal must NOT appear under default opt-out mode');

    let stateJson = null;
    const stateDeadline = Date.now() + 8000;
    while (Date.now() < stateDeadline && !stateJson) {
      stateJson = readSandboxJson(serial, 'files/telemetry-state.json');
      if (stateJson?.consent !== 'accepted') {
        stateJson = null;
        await sleep(250);
      }
    }
    assert.equal(stateJson?.consent, 'accepted', 'Default opt-out mode must persist consent=accepted in sandbox');
    assert.match(String(stateJson?.anonInstallId || ''), /^[0-9a-f-]{36}$/i);

    // TTT-EMU-ANDROID-02: Press HOME immediately (before 20s startup delay) -> 0 packets emitted, queue written to sandbox
    const telemetryReadyDeadline = Date.now() + 5_000;
    let telemetryReady = false;
    while (Date.now() < telemetryReadyDeadline && !telemetryReady) {
      telemetryReady = Boolean(
        await evalJsSafe(
          'document.documentElement?.dataset?.telemetryReady === "true"',
          'wait-telemetry-ready-before-home',
        ),
      );
      if (!telemetryReady) await sleep(200);
    }
    assert.equal(telemetryReady, true, 'telemetryService.init() must finish before KEYCODE_HOME');

    const countBeforeHome = collected.length;
    assert.equal(countBeforeHome, 0, 'Startup delay must hold initial telemetry before KEYCODE_HOME');
    adbExec('shell input keyevent KEYCODE_HOME', serial);
    await sleep(1200);
    assert.equal(collected.length, 0, 'Background pause (KEYCODE_HOME) must emit ZERO network telemetry');

    let queueJson = null;
    const queueDeadline = Date.now() + 8000;
    while (Date.now() < queueDeadline && !(Array.isArray(queueJson) && queueJson.length > 0)) {
      queueJson = readSandboxJson(serial, 'files/telemetry-queue.json');
      await sleep(250);
    }
    if (!(Array.isArray(queueJson) && queueJson.length >= 1)) {
      let livePid = '';
      let diagReady = '';
      try {
        livePid = adbExec(`shell pidof ${APP_ID}`, serial).trim();
      // gate-degrade: best-effort live PID diagnostic when queue persistence fails
      } catch {}
      try {
        diagReady = String(
          await evalJsSafe(
            'JSON.stringify({ ready: document.documentElement?.dataset?.telemetryReady || "", vis: document.visibilityState })',
            'diag-queue-fail',
          ),
        );
      // gate-degrade: best-effort WebView telemetry state diagnostic when queue persistence fails
      } catch {}
      assert.ok(
        false,
        `Android background pause must persist pending queue [livePid=${livePid || 'none'}, collected=${collected.length}, state=${JSON.stringify(stateJson)}, queue=${JSON.stringify(queueJson)}, web=${diagReady}]`,
      );
    }

    // Resume Activity -> Capacitor appStateChange(true) flushes queued telemetry batch over adb reverse
    adbExec(`shell am start -n ${APP_ID}/.MainActivity`, serial);
    const flushDeadline = Date.now() + 15_000;
    while (Date.now() < flushDeadline && collected.length === 0) {
      await sleep(250);
    }
    if (collected.length < 1) {
      let livePid = '';
      let storedOverride = '';
      let webDiag = '';
      const queueAfterResume = readSandboxJson(serial, 'files/telemetry-queue.json');
      try {
        livePid = adbExec(`shell pidof ${APP_ID}`, serial).trim();
      // gate-degrade: best-effort live PID diagnostic when foreground flush fails
      } catch {}
      try {
        storedOverride = String(
          (await evalJsSafe(
            `localStorage.getItem('hermes_flux_telemetry_endpoint_override') || ''`,
            'diag-flush-override',
          )) || '',
        );
      // gate-degrade: best-effort override diagnostic when foreground flush fails
      } catch {}
      try {
        webDiag = String(
          await evalJsSafe(
            'JSON.stringify({ ready: document.documentElement?.dataset?.telemetryReady || "", vis: document.visibilityState })',
            'diag-flush-web',
          ),
        );
      // gate-degrade: best-effort WebView diagnostic when foreground flush fails
      } catch {}
      assert.ok(
        false,
        `Returning to foreground must flush queued telemetry batch [livePid=${livePid || 'none'}, expectedUrl=${collectorUrl}, storedOverride=${JSON.stringify(storedOverride)}, queueAfterResume=${JSON.stringify(queueAfterResume)}, state=${JSON.stringify(stateJson)}, web=${webDiag}]`,
      );
    }
    const firstPayload = collected[0].body;
    assert.equal(firstPayload.schema_version, 1);
    assert.equal(firstPayload.platform, 'android');
    assert.equal(firstPayload.anon_id, stateJson.anonInstallId);
    assert.equal(JSON.stringify(firstPayload).includes('"message"'), false);

    // Verify queue drains after flush
    const drainDeadline = Date.now() + 6000;
    let drainedQueue = queueJson;
    while (Date.now() < drainDeadline && Array.isArray(drainedQueue) && drainedQueue.length > 0) {
      drainedQueue = readSandboxJson(serial, 'files/telemetry-queue.json');
      await sleep(250);
    }
    assert.deepEqual(drainedQueue, []);

    // Verify persistence across force-stop & cold relaunch
    assertAllCleanExceptions('default accepted + pause/resume flush');
    cdp.close();
    cdp = null;
    const pidAfterRestart = await launchActivityAndWaitPid({ clearFirst: false, context: 'force-stop-relaunch' });
    cdp = await connectReadyWebView(pidAfterRestart);

    const stateAfterRestart = readSandboxJson(serial, 'files/telemetry-state.json');
    assert.equal(stateAfterRestart?.consent, 'accepted');
    assert.equal(stateAfterRestart?.anonInstallId, stateJson.anonInstallId);

    // TTT-EMU-ANDROID-03: Opt-out via Mobile Settings switch -> zero packets across pause/resume
    const settingsBtnReadyDeadline = Date.now() + 15_000;
    let settingsReady = false;
    while (Date.now() < settingsBtnReadyDeadline && !settingsReady) {
      settingsReady = Boolean(
        await evalJsSafe(
          `Boolean(document.querySelector('[data-testid="mobile-settings-trigger"]'))`,
          'wait-settings-trigger-after-restart',
        ),
      );
      if (!settingsReady) await sleep(250);
    }
    assert.equal(settingsReady, true, 'Mobile home settings trigger must be visible after restart');
    await evalJsSafe(
      `document.querySelector('[data-testid="mobile-settings-trigger"]').click()`,
      'open-mobile-settings',
    );
    const generalRowDeadline = Date.now() + 8_000;
    let generalRowReady = false;
    while (Date.now() < generalRowDeadline && !generalRowReady) {
      generalRowReady = Boolean(
        await evalJsSafe(
          `Boolean(document.querySelector('[data-testid="mobile-settings-row-general"]'))`,
          'wait-general-row',
        ),
      );
      if (!generalRowReady) await sleep(200);
    }
    assert.equal(generalRowReady, true, 'Mobile settings General row must render');
    await evalJsSafe(
      `document.querySelector('[data-testid="mobile-settings-row-general"]').click()`,
      'open-general-settings',
    );

    const switchDeadline = Date.now() + 8_000;
    let switchReady = false;
    while (Date.now() < switchDeadline && !switchReady) {
      switchReady = Boolean(
        await evalJsSafe(
          `Boolean(document.querySelector('[data-testid="mobile-telemetry-opt-in-switch"]'))`,
          'wait-telemetry-switch',
        ),
      );
      if (!switchReady) await sleep(200);
    }
    assert.equal(switchReady, true, 'Mobile telemetry opt-in switch must render in General settings');
    const acceptedDeadline = Date.now() + 8_000;
    let checkedBefore = '';
    while (Date.now() < acceptedDeadline) {
      checkedBefore = String(
        await evalJsSafe(
          `document.querySelector('[data-testid="mobile-telemetry-opt-in-switch"]')?.getAttribute('aria-checked') || ''`,
          'read-telemetry-switch-before',
        ),
      );
      if (checkedBefore === 'true') break;
      await sleep(150);
    }
    assert.equal(checkedBefore, 'true', 'Opt-in switch must start checked by default');
    await evalJsSafe(
      `document.querySelector('[data-testid="mobile-telemetry-opt-in-switch"]').click()`,
      'click-telemetry-switch',
    );

    const checkedAfterDeadline = Date.now() + 5_000;
    let checkedAfter = 'true';
    while (Date.now() < checkedAfterDeadline && checkedAfter !== 'false') {
      checkedAfter = String(
        await evalJsSafe(
          `document.querySelector('[data-testid="mobile-telemetry-opt-in-switch"]')?.getAttribute('aria-checked') || ''`,
          'read-telemetry-switch-after',
        ),
      );
      if (checkedAfter !== 'false') await sleep(150);
    }
    assert.equal(checkedAfter, 'false', 'Clicking opt-in switch must update aria-checked to false');

    let declinedState = null;
    const declineDeadline = Date.now() + 8_000;
    while (Date.now() < declineDeadline && !declinedState) {
      declinedState = readSandboxJson(serial, 'files/telemetry-state.json');
      if (declinedState?.consent !== 'declined') {
        declinedState = null;
        await sleep(250);
      }
    }
    assert.equal(declinedState?.consent, 'declined', 'Toggling opt-out switch must persist consent=declined');
    const queueAfterDecline = readSandboxJson(serial, 'files/telemetry-queue.json');
    assert.equal(Array.isArray(queueAfterDecline) ? queueAfterDecline.length : 0, 0, 'Opt-out must clear pending telemetry queue');

    const countBeforeOptOut = collected.length;
    adbExec('shell input keyevent KEYCODE_HOME', serial);
    await sleep(1000);
    adbExec(`shell am start -n ${APP_ID}/.MainActivity`, serial);
    await sleep(1500);
    assert.equal(collected.length, countBeforeOptOut, 'Opted-out state must emit ZERO packets on pause/resume');
    assertAllCleanExceptions('opt-out switch');
    cdp.close();
    cdp = null;

    // TTT-EMU-ANDROID-04: Opt-out persistence across force-stop & cold restart -> switch stays off and 0 packets emitted
    const pidDeclined = await launchActivityAndWaitPid({ clearFirst: false, context: 'declined-cold-relaunch' });
    cdp = await connectReadyWebView(pidDeclined);

    const stateAfterDeclinedRestart = readSandboxJson(serial, 'files/telemetry-state.json');
    assert.equal(stateAfterDeclinedRestart?.consent, 'declined', 'consent=declined must persist across force-stop restart');
    assert.equal(stateAfterDeclinedRestart?.anonInstallId, stateJson.anonInstallId);

    let restartSettingsReady = false;
    const restartSettingsDeadline = Date.now() + 15_000;
    while (Date.now() < restartSettingsDeadline && !restartSettingsReady) {
      restartSettingsReady = Boolean(
        await evalJsSafe(
          `Boolean(document.querySelector('[data-testid="mobile-settings-trigger"]'))`,
          'wait-settings-trigger-declined-restart',
        ),
      );
      if (!restartSettingsReady) await sleep(250);
    }
    assert.equal(restartSettingsReady, true, 'Mobile settings trigger must be visible after declined restart');
    await evalJsSafe(
      `document.querySelector('[data-testid="mobile-settings-trigger"]').click()`,
      'open-settings-declined-restart',
    );
    const restartGeneralDeadline = Date.now() + 8_000;
    while (Date.now() < restartGeneralDeadline) {
      const ready = Boolean(
        await evalJsSafe(
          `Boolean(document.querySelector('[data-testid="mobile-settings-row-general"]'))`,
          'wait-general-row-declined-restart',
        ),
      );
      if (ready) break;
      await sleep(200);
    }
    await evalJsSafe(
      `document.querySelector('[data-testid="mobile-settings-row-general"]').click()`,
      'open-general-declined-restart',
    );
    const restartSwitchDeadline = Date.now() + 8_000;
    let persistedChecked = '';
    while (Date.now() < restartSwitchDeadline) {
      persistedChecked = String(
        await evalJsSafe(
          `document.querySelector('[data-testid="mobile-telemetry-opt-in-switch"]')?.getAttribute('aria-checked') || ''`,
          'read-telemetry-switch-declined-restart',
        ),
      );
      if (persistedChecked) break;
      await sleep(200);
    }
    assert.equal(persistedChecked, 'false', 'Opt-in switch must remain unchecked after force-stop cold restart');
    await sleep(800);
    const settledChecked = String(
      await evalJsSafe(
        `document.querySelector('[data-testid="mobile-telemetry-opt-in-switch"]')?.getAttribute('aria-checked') || ''`,
        'read-telemetry-switch-declined-settled',
      ),
    );
    assert.equal(settledChecked, 'false', 'Opt-in switch must remain unchecked after async telemetry init settles');

    const countAfterRestart = collected.length;
    adbExec('shell input keyevent KEYCODE_HOME', serial);
    await sleep(1000);
    adbExec(`shell am start -n ${APP_ID}/.MainActivity`, serial);
    await sleep(1500);
    assert.equal(collected.length, countAfterRestart, 'Declined state after restart must emit ZERO telemetry packets');
    assertAllCleanExceptions('declined restart persistence');

    const finalCrashLog = adbExec('logcat -d -b crash', serial);
    assert.equal(finalCrashLog.includes('FATAL EXCEPTION'), false, `Android crash after restart: ${finalCrashLog}`);

    console.log('[TTT-EMU-ANDROID-01/02/03/04] PASS: Real Android APK sandbox state, modal-free opt-out default, HOME pause queue, foreground resume flush, force-stop persistence, and opt-out switch + restart zero-packet branches verified.');
  } finally {
    cdp?.close();
    if (serial) {
      try { adbExec('reverse --remove-all', serial); } catch {}
      try { adbExec('forward --remove-all', serial); } catch {}
      if (spawnedEmulator) {
        try { adbExec('emu kill', serial); } catch {}
      }
    }
    if (collector) {
      collector.closeAllConnections?.();
      await new Promise((resolve) => collector.close(resolve));
    }
    await gw?.close();
  }
}

const isMainEntry =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMainEntry) {
  await main();
}
