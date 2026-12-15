import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createEphemeralGateway } from '../../../../e2e/l3/harness/ephemeral-gateway-harness.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../');
const MAIN_ENTRY = path.join(REPO_ROOT, 'packages/desktop/dist/main/index.js');

function resolveElectronBinary() {
  const candidates = process.platform === 'win32'
    ? [
        path.join(REPO_ROOT, 'node_modules/electron/dist/electron.exe'),
        path.join(REPO_ROOT, 'packages/desktop/node_modules/electron/dist/electron.exe'),
        path.join(REPO_ROOT, 'node_modules/.bin/electron.cmd'),
      ]
    : [
        path.join(REPO_ROOT, 'node_modules/.bin/electron'),
        path.join(REPO_ROOT, 'packages/desktop/node_modules/.bin/electron'),
      ];
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) {
    throw new Error(`Electron binary not found. Checked: ${candidates.join(', ')}`);
  }
  return hit;
}

async function getFreePort() {
  const srv = http.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

async function connectCdp(cdpPort) {
  let wsUrl = '';
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && !wsUrl) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) wsUrl = page.webSocketDebuggerUrl;
      }
    // gate-degrade: Electron CDP port may still be starting during poll window
    } catch {
      // retry
    }
    if (!wsUrl) await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(wsUrl, `Timed out waiting for Electron CDP target on port ${cdpPort}`);

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const uncaughtExceptions = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(JSON.stringify(msg.params.args || []));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params?.exceptionDetails;
      uncaughtExceptions.push(d?.exception?.description || d?.text || JSON.stringify(d || {}));
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error('CDP WebSocket is not open'));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  ws.addEventListener('close', () => {
    for (const p of pending.values()) {
      p.reject(new Error('CDP WebSocket closed'));
    }
    pending.clear();
  });

  await send('Runtime.enable');

  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(`CDP eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res?.result?.value;
  };

  return {
    send,
    evalJs,
    getConsoleErrors: () => [...consoleErrors],
    assertCleanRuntime: (ctx = 'Electron') => {
      assert.deepEqual(
        uncaughtExceptions,
        [],
        `Unhandled Runtime.exceptionThrown during ${ctx}:\n${uncaughtExceptions.join('\n')}`,
      );
      assert.deepEqual(
        consoleErrors,
        [],
        `Unexpected console.error during ${ctx}:\n${consoleErrors.join('\n')}`,
      );
    },
    close: async () => {
      try {
        await Promise.race([
          send('Browser.close'),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ]);
      // gate-degrade: CDP socket may already close while terminating Electron
      } catch {
        // ignore close race
      }
      try {
        ws.close();
      // gate-degrade: WebSocket close failure on shutdown is non-fatal
      } catch {
        // ignore
      }
    },
  };
}

async function launchElectronInstance({ electronBin, userDataDir, cdpPort }) {
  const proc = spawn(
    electronBin,
    [
      MAIN_ENTRY,
      `--user-data-dir=${userDataDir}`,
      '--no-sandbox',
      ...(process.platform === 'linux' ? ['--disable-dev-shm-usage'] : []),
    ],
    {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
        HERMES_FLUX_REMOTE_DEBUG_PORT: String(cdpPort),
      },
    },
  );
  let stderr = '';
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  return {
    proc,
    getStderr: () => stderr,
    waitExit: (timeoutMs = 5000) =>
      new Promise((resolve) => {
        if (proc.exitCode !== null) {
          resolve(true);
          return;
        }
        const timer = setTimeout(() => resolve(false), timeoutMs);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve(true);
        });
      }),
    terminate: async () => {
      if (proc.exitCode !== null) return;
      proc.kill();
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 4000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

async function main() {
  const electronBin = resolveElectronBinary();
  assert.equal(fs.existsSync(MAIN_ENTRY), true, `Missing desktop main build: ${MAIN_ENTRY}`);

  const received = [];
  const collector = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (req.method === 'POST' && req.url === '/v1/telemetry/ingest') {
        received.push({ headers: req.headers, body: JSON.parse(raw || '{}') });
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
  });
  collector.on('connection', (sock) => {
    sock.on('error', () => {});
  });
  collector.on('clientError', (_err, sock) => {
    sock.destroy();
  });
  await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve));
  const collectorPort = collector.address().port;
  const collectorUrl = `http://127.0.0.1:${collectorPort}`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-electron-tele-'));

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const pollDiskState = async (diskPath, predicate, label, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fs.existsSync(diskPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
          if (predicate(parsed)) return parsed;
        // gate-degrade: telemetry.json may briefly be mid-write during atomic rename/write
        } catch {}
      }
      await sleep(150);
    }
    const rawNow = fs.existsSync(diskPath) ? fs.readFileSync(diskPath, 'utf8') : '<missing>';
    throw new Error(`Timed out waiting for ${label} in telemetry.json (${rawNow})`);
  };

  const waitSelector = async (cdp, selector, label, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = Boolean(await cdp.evalJs(`Boolean(document.querySelector(${JSON.stringify(selector)}))`));
      if (ok) return;
      await sleep(200);
    }
    throw new Error(`Timed out waiting for selector ${selector} (${label})`);
  };

  let instance1 = null;
  let instance2 = null;
  let instance3 = null;
  let cdp1 = null;
  let cdp2 = null;
  let cdp3 = null;
  let gw = null;
  try {
    gw = await createEphemeralGateway({ tag: 'ElectronTele' });
    const gwPort = Number(new URL(gw.baseUrl).port);

    // --- Boot 1: real UI onboarding -> TelemetryConsentModal Accept -> Settings reset anonId ---
    const cdpPort1 = await getFreePort();
    instance1 = await launchElectronInstance({ electronBin, userDataDir, cdpPort: cdpPort1 });
    cdp1 = await connectCdp(cdpPort1);

    // Wait for hermesDesktop preload bridge to be exposed on file:// renderer
    const deadline1 = Date.now() + 15_000;
    let bridgeReady = false;
    while (Date.now() < deadline1 && !bridgeReady) {
      bridgeReady = Boolean(await cdp1.evalJs('Boolean(window.hermesDesktop && window.hermesDesktop.telemetrySend)'));
      if (!bridgeReady) await sleep(100);
    }
    assert.equal(bridgeReady, true, 'window.hermesDesktop.telemetrySend must be exposed');

    const protocol = await cdp1.evalJs('location.protocol');
    assert.equal(protocol, 'file:', `Expected file: origin in packaged Electron, got ${protocol}`);
    assert.equal(received.length, 0, 'Must emit 0 telemetry packets before consent');

    const diskPath = path.join(userDataDir, 'telemetry.json');
    await pollDiskState(diskPath, (s) => Boolean(s && typeof s === 'object'), 'initial telemetry.json', 8_000);

    // Point telemetry endpoint override at loopback collector and reload so renderer TelemetryClient reads it
    await cdp1.evalJs(`localStorage.setItem('hermes_flux_telemetry_endpoint_override', ${JSON.stringify(collectorUrl)})`);
    assert.equal(
      await cdp1.evalJs(`localStorage.getItem('hermes_flux_telemetry_endpoint_override')`),
      collectorUrl,
    );
    await cdp1.evalJs('setTimeout(() => location.reload(), 20); true');
    await sleep(1500);
    try {
      await waitSelector(cdp1, '[data-testid="onboard-direct-host"]', 'onboard direct host', 10_000);
    // gate-degrade: CDP socket may reset during reload; reconnect cleanly
    } catch {
      await cdp1.close();
      cdp1 = await connectCdp(cdpPort1);
      await waitSelector(cdp1, '[data-testid="onboard-direct-host"]', 'onboard direct host after reload');
    }

    // Complete Desktop direct onboarding via real UI inputs & Connect click
    await cdp1.evalJs(`(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal('[data-testid="onboard-direct-host"]', ${JSON.stringify(`127.0.0.1:${gwPort}`)});
      setVal('[data-testid="onboard-direct-user"]', ${JSON.stringify(gw.username)});
      setVal('[data-testid="onboard-direct-pass"]', ${JSON.stringify(gw.password)});
    })()`);
    await sleep(100);
    await cdp1.evalJs(`document.querySelector('[data-testid="onboard-connect-btn"]').click()`);

    // Wait for real TelemetryConsentModal -> verify 0 pre-consent packets -> click Accept
    await waitSelector(cdp1, '[data-testid="telemetry-consent-accept"]', 'TelemetryConsentModal Accept button');
    assert.equal(received.length, 0, 'Must emit 0 telemetry packets before clicking Accept');
    await cdp1.evalJs(`document.querySelector('[data-testid="telemetry-consent-accept"]').click()`);

    const acceptedState = await pollDiskState(
      diskPath,
      (s) => s.consent === 'accepted' && /^[0-9a-f-]{36}$/i.test(String(s.anonInstallId || '')),
      'accepted consent & valid anonInstallId',
    );

    // Open real Settings UI -> click telemetry-reset-id-btn -> verify UUID rotation persists to disk
    await waitSelector(cdp1, '#rail-open-settings-btn', 'Settings button on main shell');
    await cdp1.evalJs(`document.querySelector('#rail-open-settings-btn').click()`);
    await waitSelector(cdp1, '[data-testid="telemetry-reset-id-btn"]', 'Telemetry Reset ID button in Settings');
    await cdp1.evalJs(`document.querySelector('[data-testid="telemetry-reset-id-btn"]').click()`);

    const rotatedState = await pollDiskState(
      diskPath,
      (s) => Boolean(s.anonInstallId && s.anonInstallId !== acceptedState.anonInstallId),
      'rotated anonInstallId after UI click',
    );
    const rotatedAnonId = rotatedState.anonInstallId;
    cdp1.assertCleanRuntime('Boot 1: real UI onboarding, accept, and reset anonId');

    // Close Electron gracefully so Chromium flushes LevelDB localStorage cleanly before Boot 2
    await sleep(300);
    await cdp1.close();
    cdp1 = null;
    await instance1.waitExit(5000);
    await instance1.terminate();
    instance1 = null;

    // --- Boot 2: seed crash marker into userData/telemetry.json, relaunch Electron -> real TelemetryClient.init() flushes ---
    const beforeCrashBoot = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    beforeCrashBoot.pendingCrashMarker = {
      category: 'electron_main_crash',
      code: 'SMOKE_CRASH_TEST',
      stack: [{ file: 'main/index.js', line: 99, col: 1 }],
      recordedAtMs: Date.now(),
    };
    fs.writeFileSync(diskPath, JSON.stringify(beforeCrashBoot, null, 2), 'utf8');

    const countBeforeBoot2 = received.length;
    const cdpPort2 = await getFreePort();
    instance2 = await launchElectronInstance({ electronBin, userDataDir, cdpPort: cdpPort2 });
    cdp2 = await connectCdp(cdpPort2);

    // Wait up to 15s for Electron renderer TelemetryClient init() to consume & deliver crash marker
    const deadline2 = Date.now() + 15_000;
    let crashHit = null;
    while (Date.now() < deadline2 && !crashHit) {
      crashHit = received
        .slice(countBeforeBoot2)
        .find((r) => Array.isArray(r.body?.errors) && r.body.errors.some((e) => e.code === 'SMOKE_CRASH_TEST'));
      if (!crashHit) await sleep(150);
    }
    if (!crashHit) {
      const overrideOnBoot2 = await cdp2.evalJs(`localStorage.getItem('hermes_flux_telemetry_endpoint_override')`).catch(() => null);
      const diskNow = fs.readFileSync(diskPath, 'utf8');
      throw new Error(
        `Boot 2 did not deliver crash marker. overrideOnBoot2=${String(overrideOnBoot2)}, receivedCount=${received.length}, diskNow=${diskNow}`,
      );
    }
    assert.equal(crashHit.body.anon_id, rotatedAnonId);
    assert.equal(JSON.stringify(crashHit.body).includes('"message"'), false);

    await pollDiskState(
      diskPath,
      (s) => s.pendingCrashMarker === null,
      'pendingCrashMarker cleared after flush',
    );

    // Toggle Opt-Out in real Settings UI -> must persist consent='declined'
    await waitSelector(cdp2, '#rail-open-settings-btn', 'Settings button on Boot 2');
    await cdp2.evalJs(`document.querySelector('#rail-open-settings-btn').click()`);
    await waitSelector(cdp2, '[data-testid="telemetry-opt-in-switch"]', 'Telemetry opt-in switch in Settings');
    const checkedBefore = await cdp2.evalJs(
      `document.querySelector('[data-testid="telemetry-opt-in-switch"]').getAttribute('aria-checked')`,
    );
    assert.equal(checkedBefore, 'true', 'Telemetry opt-in switch must initially be checked on Boot 2');
    await cdp2.evalJs(`document.querySelector('[data-testid="telemetry-opt-in-switch"]').click()`);
    await pollDiskState(
      diskPath,
      (s) => s.consent === 'declined',
      'consent=declined persisted after UI opt-out toggle',
    );
    cdp2.assertCleanRuntime('Boot 2: crash-marker flush + real UI opt-out');

    await cdp2.close();
    cdp2 = null;
    await instance2.waitExit(5000);
    await instance2.terminate();
    instance2 = null;

    // Boot 3 with consent='declined' + seeded crash marker -> must emit ZERO telemetry packets
    const beforeOptOutBoot = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    beforeOptOutBoot.pendingCrashMarker = {
      category: 'electron_main_crash',
      code: 'SMOKE_DECLINED_NO_SEND',
      stack: [{ file: 'main/index.js', line: 100, col: 1 }],
      recordedAtMs: Date.now(),
    };
    fs.writeFileSync(diskPath, JSON.stringify(beforeOptOutBoot, null, 2), 'utf8');

    const countBeforeOptOut = received.length;
    const cdpPort3 = await getFreePort();
    instance3 = await launchElectronInstance({ electronBin, userDataDir, cdpPort: cdpPort3 });
    cdp3 = await connectCdp(cdpPort3);
    const deadline3 = Date.now() + 15_000;
    let bridgeReady3 = false;
    while (Date.now() < deadline3 && !bridgeReady3) {
      bridgeReady3 = Boolean(await cdp3.evalJs('Boolean(window.hermesDesktop && window.hermesDesktop.telemetryGetState)'));
      if (!bridgeReady3) await sleep(100);
    }
    assert.equal(bridgeReady3, true);
    await sleep(2_500);
    assert.equal(received.length, countBeforeOptOut, 'Declined/opt-out state must emit ZERO telemetry packets');
    cdp3.assertCleanRuntime('Boot 3: opted-out zero-packet restart');

    console.log('[TTT-L3-ELECTRON-01] PASS: Real Electron UI onboarding, consent modal, Settings UUID rotation, crash-marker flush, UI opt-out zero-packet, and clean runtime verified.');
  } finally {
    await cdp1?.close();
    await cdp2?.close();
    await cdp3?.close();
    await instance1?.terminate();
    await instance2?.terminate();
    await instance3?.terminate();
    await gw?.close();
    collector.closeAllConnections?.();
    await new Promise((resolve) => collector.close(resolve));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    // gate-degrade: Windows Chromium child handles can briefly hold temp userDataDir after exit
    } catch {
      // temp cleanup best-effort on Windows
    }
  }
}

await main();
