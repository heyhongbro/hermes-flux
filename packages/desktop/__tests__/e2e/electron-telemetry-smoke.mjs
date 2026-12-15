import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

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
      consoleErrors.push(JSON.stringify(msg.params?.exceptionDetails || {}));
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
  await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve));
  const collectorPort = collector.address().port;
  const collectorUrl = `http://127.0.0.1:${collectorPort}`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-electron-tele-'));

  let instance1 = null;
  let instance2 = null;
  let cdp1 = null;
  let cdp2 = null;
  try {
    // --- Boot 1: verify file:// origin, 0 pre-consent traffic, IPC telemetry:send, anonId rotation ---
    const cdpPort1 = await getFreePort();
    instance1 = await launchElectronInstance({ electronBin, userDataDir, cdpPort: cdpPort1 });
    cdp1 = await connectCdp(cdpPort1);

    // Wait for hermesDesktop preload bridge to be exposed on file:// renderer
    const deadline1 = Date.now() + 15_000;
    let bridgeReady = false;
    while (Date.now() < deadline1 && !bridgeReady) {
      bridgeReady = Boolean(await cdp1.evalJs('Boolean(window.hermesDesktop && window.hermesDesktop.telemetrySend)'));
      if (!bridgeReady) await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(bridgeReady, true, 'window.hermesDesktop.telemetrySend must be exposed');

    const protocol = await cdp1.evalJs('location.protocol');
    assert.equal(protocol, 'file:', `Expected file: origin in packaged Electron, got ${protocol}`);
    assert.equal(received.length, 0, 'Must emit 0 telemetry packets before consent');

    const diskPath = path.join(userDataDir, 'telemetry.json');
    const diskDeadline = Date.now() + 8_000;
    while (Date.now() < diskDeadline && !fs.existsSync(diskPath)) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(fs.existsSync(diskPath), true, 'userData/telemetry.json must be created on boot');

    // Configure loopback endpoint override for next boot & test telemetrySetConsent + telemetrySend IPC
    await cdp1.evalJs(`localStorage.setItem('hermes_flux_telemetry_endpoint_override', ${JSON.stringify(collectorUrl)})`);
    assert.equal(
      await cdp1.evalJs(`localStorage.getItem('hermes_flux_telemetry_endpoint_override')`),
      collectorUrl,
    );
    const acceptedState = await cdp1.evalJs(`window.hermesDesktop.telemetrySetConsent('accepted')`);
    assert.equal(acceptedState.consent, 'accepted');

    const sendRes = await cdp1.evalJs(`
      window.hermesDesktop.telemetrySend(${JSON.stringify(`${collectorUrl}/v1/telemetry/ingest`)}, {
        schema_version: 1,
        anon_id: ${JSON.stringify(acceptedState.anonInstallId)},
        entity_type: 'client',
        platform: 'desktop_win',
        arch: 'x86_64',
        os_major: 'Windows',
        app_version: '0.1.4',
        startup: { cold_start_ms: 123 }
      })
    `);
    assert.equal(sendRes.ok, true, `telemetrySend IPC failed: ${JSON.stringify(sendRes)}`);
    assert.equal(sendRes.status, 202);
    assert.equal(received.length, 1);
    assert.equal(received[0].body.startup.cold_start_ms, 123);

    // Rotate anonInstallId and verify disk persistence
    const rotated = await cdp1.evalJs('window.hermesDesktop.telemetryResetAnonId()');
    assert.notEqual(rotated.anonInstallId, acceptedState.anonInstallId);
    const diskAfterRotate = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    assert.equal(diskAfterRotate.anonInstallId, rotated.anonInstallId);

    const corsErrors = cdp1.getConsoleErrors().filter((e) => /cors|access-control/i.test(e));
    assert.deepEqual(corsErrors, []);

    // Gracefully close Electron so Chromium flushes LevelDB localStorage cleanly before Boot 2
    await cdp1.evalJs('location.reload()');
    await new Promise((r) => setTimeout(r, 500));
    await cdp1.close();
    cdp1 = null;
    await instance1.waitExit(5000);
    await instance1.terminate();
    instance1 = null;

    // --- Boot 2: seed crash marker into userData/telemetry.json, relaunch Electron -> consumes & flushes ---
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
      if (!crashHit) await new Promise((r) => setTimeout(r, 150));
    }
    if (!crashHit) {
      const overrideOnBoot2 = await cdp2.evalJs(`localStorage.getItem('hermes_flux_telemetry_endpoint_override')`).catch(() => null);
      const diskNow = fs.readFileSync(diskPath, 'utf8');
      throw new Error(
        `Boot 2 did not deliver crash marker. overrideOnBoot2=${String(overrideOnBoot2)}, receivedCount=${received.length}, diskNow=${diskNow}`,
      );
    }
    assert.equal(crashHit.body.anon_id, rotated.anonInstallId);

    const diskAfterCrashBoot = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    assert.equal(diskAfterCrashBoot.pendingCrashMarker, null, 'pendingCrashMarker must be cleared after flush');

    // --- Opt-out / Decline verification: must persist declined & emit ZERO packets ---
    const declinedState = await cdp2.evalJs(`window.hermesDesktop.telemetrySetConsent('declined')`);
    assert.equal(declinedState.consent, 'declined');
    const diskAfterDecline = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    assert.equal(diskAfterDecline.consent, 'declined');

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
    const instance3 = await launchElectronInstance({ electronBin, userDataDir, cdpPort: cdpPort3 });
    let cdp3 = null;
    try {
      cdp3 = await connectCdp(cdpPort3);
      const deadline3 = Date.now() + 15_000;
      let bridgeReady3 = false;
      while (Date.now() < deadline3 && !bridgeReady3) {
        bridgeReady3 = Boolean(await cdp3.evalJs('Boolean(window.hermesDesktop && window.hermesDesktop.telemetryGetState)'));
        if (!bridgeReady3) await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(bridgeReady3, true);
      await new Promise((r) => setTimeout(r, 2_500));
      assert.equal(received.length, countBeforeOptOut, 'Declined/opt-out state must emit ZERO telemetry packets');
      const corsErrors3 = cdp3.getConsoleErrors().filter((e) => /cors|access-control/i.test(e));
      assert.deepEqual(corsErrors3, []);
    } finally {
      await cdp3?.close();
      await instance3.terminate();
    }

    console.log('[TTT-L3-ELECTRON-01] PASS: Real Electron file:// IPC delivery, disk persistence, UUID rotation, crash-marker flush, and decline opt-out zero-packet verified.');
  } finally {
    await cdp1?.close();
    await cdp2?.close();
    await instance1?.terminate();
    await instance2?.terminate();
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
