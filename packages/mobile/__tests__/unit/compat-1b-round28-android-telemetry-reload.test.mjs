/**
 * Stage 1B Round 28 — Android Emulator Telemetry Endpoint Override Reload Recovery Regression Test
 * (packages/mobile/__tests__/unit/compat-1b-round28-android-telemetry-reload.test.mjs)
 *
 * Self-contained RED->GREEN regressions reproducing the exact PR #119 Android Emulator CI
 * failure on 214d9a3b (jobs 163006958824 & 163016221469):
 *   1. When Android WebView kills the app process during `location.reload()` (`pid=relaunch`)
 *      before Chromium flushes `localStorage` to LevelDB on disk, the reapply path must NOT
 *      immediately `am force-stop` (SIGKILL) after `localStorage.setItem` and lose the override
 *      a second time; it must recover via in-process reload, verify `storedOverride === url`,
 *      and flush the queued batch to the local collector on foreground resume.
 *   2. When repeated in-process `location.reload()` attempts both kill the WebView process,
 *      the final cold-relaunch fallback must gracefully pause (`KEYCODE_HOME`) to flush
 *      `localStorage` to disk, stop the app, clear any pre-override `telemetry-queue.json`
 *      while stopped, cold-relaunch, and complete all TTT-EMU-ANDROID-01/02/03/04 stages with
 *      zero premature pre-HOME packets.
 *   3. If the endpoint override fails to persist across all reload/relaunch attempts,
 *      `adb-telemetry-verifier.mjs` must fail fast during endpoint override verification rather
 *      than silently proceeding and failing 15s+ later with a misleading foreground-flush error.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const verifierPath = path.join(repoRoot, 'packages/mobile/__tests__/adb-telemetry-verifier.mjs');

const HARNESS_SCRIPT = String.raw`
import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import moduleApi from 'node:module';
import { pathToFileURL } from 'node:url';

const mode = process.env.R28_SCENARIO;
const targetFile = process.env.R28_TARGET_FILE;
const APP_ID = 'com.hermesflux.app';
const TEST_UUID = '11111111-2222-4333-8444-555555555555';
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Accelerate polling/deadline timers inside this isolated harness child so
// adb-telemetry-verifier's real main() finishes all 4 E2E stages deterministically in <1s.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realDateNow = Date.now.bind(Date);
let virtualShiftMs = 0;
Date.now = () => realDateNow() + virtualShiftMs;
globalThis.setTimeout = (fn, delay = 0, ...args) => {
  const numDelay = Number(delay) || 0;
  const scaled = numDelay <= 0 ? 0 : Math.max(2, Math.min(25, Math.ceil(numDelay / 40)));
  return realSetTimeout(() => {
    if (numDelay > scaled) {
      virtualShiftMs += numDelay - scaled;
    }
    fn(...args);
  }, scaled);
};

// Mock APK existence only so main() never depends on Gradle APK output in unit tests.
const origExistsSync = fs.existsSync.bind(fs);
fs.existsSync = (p) => {
  const s = String(p || '');
  if (s.endsWith('app-debug.apk') || s.endsWith('-debug.apk')) return true;
  return origExistsSync(p);
};

// Simulated Android device + Chromium WebView LevelDB vs in-memory localStorage state
let nextPid = 4100;
let livePid = '';
let reloadCount = 0;
let onboarded = false;
let settingsOpen = false;
let generalOpen = false;
let reloadPending = '';
let telemetryReady = false;
let activeEndpoint = 'https://default-control-plane.invalid';
const diskStorage = new Map();
const memStorage = new Map();
const sandboxFiles = new Map();
const adbLog = [];
const cdpServers = new Map();
const activeCdpSockets = new Set();

function encodeWsText(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    hdr = Buffer.from([0x81, 126, (len >> 8) & 0xff, len & 0xff]);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x81;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, payload]);
}

function dropAllCdpSockets() {
  for (const sock of activeCdpSockets) {
    try {
      sock.destroy();
    // gate-degrade: best-effort simulated WebView process crash socket close
    } catch {}
  }
  activeCdpSockets.clear();
}

function closeAllCdpServers() {
  dropAllCdpSockets();
  for (const srv of cdpServers.values()) {
    try {
      srv.closeAllConnections?.();
      srv.close();
    // gate-degrade: best-effort simulated adb forward teardown
    } catch {}
  }
  cdpServers.clear();
}

function getConsent() {
  const raw = sandboxFiles.get('files/telemetry-state.json');
  if (!raw) return 'accepted';
  try {
    return JSON.parse(raw).consent || 'accepted';
  // gate-degrade: fallback default consent if mock file is empty
  } catch {
    return 'accepted';
  }
}

function flushQueueToEndpoint() {
  if (getConsent() !== 'accepted') return;
  const rawQueue = sandboxFiles.get('files/telemetry-queue.json');
  if (!rawQueue) return;
  let items = [];
  try {
    items = JSON.parse(rawQueue);
  // gate-degrade: fallback empty queue if mock file is malformed
  } catch {
    return;
  }
  if (!Array.isArray(items) || items.length === 0) return;

  const endpoint = activeEndpoint;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) {
    // Default production URL cannot reach local verifier collector.
    return;
  }
  void (async () => {
    try {
      const res = await fetch(endpoint + '/v1/telemetry/ingest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(items[0].payload),
      });
      if (res.ok || res.status === 202) {
        sandboxFiles.set('files/telemetry-queue.json', '[]');
      }
    // gate-degrade: simulated telemetry network failure leaves queue intact
    } catch {}
  })();
}

function initWebViewApp({ fromDisk }) {
  if (fromDisk) {
    memStorage.clear();
    for (const [k, v] of diskStorage.entries()) {
      memStorage.set(k, v);
    }
  }
  if (mode === 'override-never-persists') {
    memStorage.delete('hermes_flux_telemetry_endpoint_override');
    diskStorage.delete('hermes_flux_telemetry_endpoint_override');
  }
  reloadPending = '';
  settingsOpen = false;
  generalOpen = false;
  const override = memStorage.get('hermes_flux_telemetry_endpoint_override') || '';
  activeEndpoint = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}$/.test(override)
    ? override
    : 'https://default-control-plane.invalid';
  telemetryReady = true;
  if (!sandboxFiles.has('files/telemetry-state.json')) {
    sandboxFiles.set(
      'files/telemetry-state.json',
      JSON.stringify({
        anonInstallId: TEST_UUID,
        consent: 'accepted',
        consentSchemaVersion: 1,
        updatedAtMs: Date.now(),
      }),
    );
  }
  flushQueueToEndpoint();
}

function killAppProcess() {
  livePid = '';
  telemetryReady = false;
  // Real Android Chromium WebView SIGKILL / crash loses unflushed in-memory localStorage!
  memStorage.clear();
  dropAllCdpSockets();
}

function evalSimulatedExpression(expr) {
  const s = String(expr || '');
  if (s.includes('window.hermesMobile && window.hermesMobile.telemetrySaveState') && s.includes('__hfReloadPending')) {
    return reloadPending !== '1' && telemetryReady;
  }
  if (s === 'Boolean(window.hermesMobile && window.hermesMobile.telemetrySaveState)') {
    return Boolean(livePid);
  }
  if (s === 'document.documentElement?.dataset?.telemetryReady === "true"') {
    return telemetryReady;
  }
  if (s.includes("localStorage.setItem('hermes_flux_telemetry_endpoint_override'")) {
    if (s.includes("window.__hfReloadPending = '1'")) {
      reloadPending = '1';
    }
    const m = s.match(/localStorage\.setItem\('hermes_flux_telemetry_endpoint_override',\s*("[^"]*")\)/);
    if (m && mode !== 'override-never-persists') {
      memStorage.set('hermes_flux_telemetry_endpoint_override', JSON.parse(m[1]));
    }
    return true;
  }
  if (s.includes('location.reload()')) {
    reloadCount += 1;
    const shouldCrash =
      (mode === 'crash-first-reload' && reloadCount === 1) ||
      (mode === 'crash-two-reloads-graceful-flush' && reloadCount <= 2);
    realSetTimeout(() => {
      if (shouldCrash) {
        killAppProcess();
      } else {
        initWebViewApp({ fromDisk: false });
      }
    }, 5);
    return true;
  }
  if (s.includes("localStorage.getItem('hermes_flux_telemetry_endpoint_override')")) {
    return memStorage.get('hermes_flux_telemetry_endpoint_override') || '';
  }
  if (s.includes('[data-testid="onboard-mobile-tab-direct"]') && s.includes('.click()')) {
    return true;
  }
  if (s.includes('[data-testid="onboard-mobile-tab-direct"]')) {
    return !onboarded;
  }
  if (s.includes('onboard-direct-host')) {
    return true;
  }
  if (s.includes('[data-testid="onboard-connect-btn"]') && s.includes('.click()')) {
    onboarded = true;
    return true;
  }
  if (s.includes('[data-testid="mobile-onboarding-page"]')) {
    return onboarded;
  }
  if (s.includes('telemetry-consent-modal')) {
    return false;
  }
  if (s.includes('[data-testid="mobile-settings-trigger"]') && s.includes('.click()')) {
    settingsOpen = true;
    return true;
  }
  if (s.includes('[data-testid="mobile-settings-trigger"]')) {
    return onboarded;
  }
  if (s.includes('[data-testid="mobile-settings-row-general"]') && s.includes('.click()')) {
    generalOpen = true;
    return true;
  }
  if (s.includes('[data-testid="mobile-settings-row-general"]')) {
    return settingsOpen;
  }
  if (s.includes('[data-testid="mobile-telemetry-opt-in-switch"]') && s.includes('.click()')) {
    const cur = JSON.parse(sandboxFiles.get('files/telemetry-state.json'));
    cur.consent = 'declined';
    sandboxFiles.set('files/telemetry-state.json', JSON.stringify(cur));
    sandboxFiles.set('files/telemetry-queue.json', '[]');
    return true;
  }
  if (s.includes('[data-testid="mobile-telemetry-opt-in-switch"]') && s.includes('aria-checked')) {
    return getConsent() === 'accepted' ? 'true' : 'false';
  }
  if (s.includes('[data-testid="mobile-telemetry-opt-in-switch"]')) {
    return generalOpen;
  }
  if (s.includes('visibilityState')) {
    return JSON.stringify({ ready: telemetryReady ? 'true' : '', vis: 'visible' });
  }
  return true;
}

function startMockCdpServer(port, pidForServer) {
  if (cdpServers.has(port)) return;
  const srv = http.createServer((req, res) => {
    if (req.url === '/json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            type: 'page',
            webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/devtools/page/' + pidForServer,
          },
        ]),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  srv.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + WS_MAGIC).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n',
    );
    activeCdpSockets.add(socket);
    socket.on('close', () => activeCdpSockets.delete(socket));
    socket.on('error', () => activeCdpSockets.delete(socket));

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < off + maskLen + len) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
        if (mask) {
          for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];
        }
        buf = buf.subarray(off + maskLen + len);
        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode === 0x1) {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.method === 'Runtime.enable' || msg.method === 'Log.enable') {
            socket.write(encodeWsText(JSON.stringify({ id: msg.id, result: {} })));
          } else if (msg.method === 'Runtime.evaluate') {
            if (!livePid || livePid !== pidForServer) {
              socket.destroy();
              return;
            }
            const value = evalSimulatedExpression(msg.params?.expression || '');
            socket.write(
              encodeWsText(JSON.stringify({ id: msg.id, result: { result: { value } } })),
            );
          }
        }
      }
    });
  });
  srv.listen(port, '127.0.0.1');
  srv.unref();
  cdpServers.set(port, srv);
}

const origExecSync = childProcess.execSync;
childProcess.execSync = function wrappedExecSync(cmd, opts) {
  const s = String(cmd || '');
  if (!/\badb(\.exe)?"?\s/.test(s)) {
    return origExecSync(cmd, opts);
  }
  adbLog.push(s);

  if (/\bdevices\b/.test(s)) {
    return 'List of devices attached\nemulator-5554\tdevice\n';
  }
  if (s.includes('getprop sys.boot_completed')) {
    return '1\n';
  }
  if (s.includes('pm path android')) {
    return 'package:/system/framework/framework-res.apk\n';
  }
  if (s.includes('pm path ' + APP_ID)) {
    return 'package:/data/app/base.apk\n';
  }
  if (s.includes('reverse ')) {
    return '';
  }
  if (s.includes('forward --remove-all')) {
    closeAllCdpServers();
    return '';
  }
  const fwdMatch = s.match(/forward tcp:(\d+) localabstract:webview_devtools_remote_(\d+)/);
  if (fwdMatch) {
    startMockCdpServer(Number(fwdMatch[1]), fwdMatch[2]);
    return '';
  }
  if (s.includes('cat /proc/net/unix')) {
    return livePid ? '00000000: 00000002 00000000 00010000 0001 01 1234 @webview_devtools_remote_' + livePid + '\n' : '';
  }
  if (s.includes('am force-stop ' + APP_ID)) {
    killAppProcess();
    return '';
  }
  if (s.includes('pm clear ' + APP_ID)) {
    killAppProcess();
    diskStorage.clear();
    sandboxFiles.clear();
    onboarded = false;
    return 'Success\n';
  }
  if (s.includes('logcat -c') || s.includes('logcat -d -b crash')) {
    return '';
  }
  if (s.includes('am start -W -S -n ' + APP_ID + '/.MainActivity')) {
    nextPid += 1;
    livePid = String(nextPid);
    initWebViewApp({ fromDisk: true });
    return 'Status: ok\n';
  }
  if (s.includes('am start -n ' + APP_ID + '/.MainActivity')) {
    // Foreground resume triggers Capacitor appStateChange(true) -> flushOnResume()
    flushQueueToEndpoint();
    return 'Starting: Intent\n';
  }
  if (s.includes('pidof ' + APP_ID)) {
    return livePid ? livePid + '\n' : '';
  }
  if (s.includes('input keyevent KEYCODE_HOME')) {
    // Graceful Android Activity.onPause -> WebView.onPause flushes localStorage LevelDB to disk!
    if (mode !== 'override-never-persists') {
      for (const [k, v] of memStorage.entries()) {
        diskStorage.set(k, v);
      }
    }
    if (getConsent() === 'accepted') {
      sandboxFiles.set(
        'files/telemetry-queue.json',
        JSON.stringify([
          {
            queuedAtMs: Date.now(),
            kind: 'startup',
            payload: {
              schema_version: 1,
              platform: 'android',
              anon_id: TEST_UUID,
              startup: { cold_start_ms: 120, first_render_ms: 120 },
            },
          },
        ]),
      );
    }
    return '';
  }
  const rmMatch = s.match(/run-as\s+\S+\s+rm\s+-f\s+(\S+)/);
  if (rmMatch) {
    sandboxFiles.delete(rmMatch[1]);
    return '';
  }
  const catMatch = s.match(/run-as\s+\S+\s+cat\s+(\S+)/);
  if (catMatch) {
    if (!sandboxFiles.has(catMatch[1])) {
      throw new Error('No such file: ' + catMatch[1]);
    }
    return sandboxFiles.get(catMatch[1]);
  }
  return '';
};

moduleApi.syncBuiltinESMExports();

let passed = false;
let errorMessage = '';
try {
  process.argv[1] = targetFile;
  await import(pathToFileURL(targetFile).href);
  passed = true;
} catch (err) {
  errorMessage = String(err?.message || err);
} finally {
  closeAllCdpServers();
}

process.stdout.write(
  'R28_RESULT_JSON=' +
    JSON.stringify({
      mode,
      passed,
      errorMessage,
      reloadCount,
      onboarded,
      activeEndpoint,
      diskOverride: diskStorage.get('hermes_flux_telemetry_endpoint_override') || '',
      adbCommands: adbLog.length,
    }) +
    '\n',
);
`;

function runVerifierScenario(mode) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r28-android-reload-'));
  try {
    const harnessPath = path.join(workDir, 'run-r28-harness.mjs');
    fs.writeFileSync(harnessPath, HARNESS_SCRIPT, 'utf8');

    const env = { ...process.env };
    delete env.ANDROID_HOME;
    delete env.ANDROID_SDK_ROOT;
    env.FLUX_ANDROID_SKIP_REINSTALL = '1';
    env.R28_SCENARIO = mode;
    env.R28_TARGET_FILE = verifierPath;

    const result = spawnSync(process.execPath, [harnessPath], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 20_000,
      env,
    });

    assert.equal(
      result.status,
      0,
      `Harness child exited with status=${result.status} signal=${result.signal}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
    );

    const marker = result.stdout
      .split(/\r?\n/)
      .find((line) => line.startsWith('R28_RESULT_JSON='));
    assert.ok(
      marker,
      `Missing R28_RESULT_JSON output.\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
    );
    return JSON.parse(marker.slice('R28_RESULT_JSON='.length));
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

test('R28-1: single crash-on-reload (pid=relaunch) recovers endpoint override via in-process reload instead of SIGKILL before LevelDB flush and completes foreground flush', () => {
  const res = runVerifierScenario('crash-first-reload');
  assert.equal(
    res.passed,
    true,
    `Verifier must pass after pid=relaunch during reload-ready-check; failed with: ${res.errorMessage}`,
  );
  assert.match(
    res.activeEndpoint,
    /^http:\/\/127\.0\.0\.1:\d+$/,
    `Active telemetry endpoint must point to local collector, got: ${res.activeEndpoint}`,
  );
  assert.equal(res.reloadCount >= 2, true, `Expected in-process reload retry after first crash, got reloadCount=${res.reloadCount}`);
});

test('R28-2: repeated reload crashes fall back to graceful KEYCODE_HOME disk flush + stopped queue cleanup + cold relaunch and complete all 4 E2E stages', () => {
  const res = runVerifierScenario('crash-two-reloads-graceful-flush');
  assert.equal(
    res.passed,
    true,
    `Verifier must pass after 2 reload crashes via graceful disk-flush relaunch; failed with: ${res.errorMessage}`,
  );
  assert.match(
    res.activeEndpoint,
    /^http:\/\/127\.0\.0\.1:\d+$/,
    `Active telemetry endpoint must point to local collector after graceful flush relaunch, got: ${res.activeEndpoint}`,
  );
  assert.equal(
    res.diskOverride,
    res.activeEndpoint,
    'Graceful KEYCODE_HOME pause must have flushed endpoint override to LevelDB disk storage before force-stop',
  );
});

test('R28-3: persistent endpoint override storage failure fails fast inside reloadWithEndpointOverride instead of running onboarding and failing late on foreground flush', () => {
  const res = runVerifierScenario('override-never-persists');
  assert.equal(res.passed, false, 'Verifier must fail when endpoint override cannot persist');
  assert.equal(
    res.onboarded,
    false,
    `Verifier must fail fast BEFORE onboarding when endpoint override fails to persist (error was: ${res.errorMessage})`,
  );
  assert.match(
    res.errorMessage,
    /endpoint override must persist/i,
    `Error must explicitly diagnose endpoint override persistence failure, got: ${res.errorMessage}`,
  );
});
