/**
 * Stage 1B Round 27 — Mobile CDP Early-Failure & Idempotent Teardown Regression Test
 * (scripts/__tests__/compat-1b-round27-cdp-teardown.test.mjs)
 *
 * Self-contained RED->GREEN regressions for R26-P2-1 in
 * `packages/mobile/__tests__/cdp-mobile-bridge.test.mjs`:
 * 1. Early `launchCdpBrowser` / CDP port allocation failure after all 3 HTTP servers start
 *    must still close every started HTTP server before the test finishes (zero leaked listeners,
 *    zero browser spawns, no teardown TypeError when browser was never created).
 * 2. Early server `listen()` failure on the 3rd HTTP server (`webServer`) must close the 2
 *    already-started HTTP servers (`gatewayServer`, `badAuthServer`) without attempting to close
 *    the unstarted server or an uncreated browser.
 * 3. Post-launch failure / normal teardown must close all 3 HTTP servers and the created browser
 *    idempotently (each listening server closed exactly once, never double-closed across `catch`
 *    and `t.after(cleanup)`).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const cdpTestPath = path.join(repoRoot, 'packages/mobile/__tests__/cdp-mobile-bridge.test.mjs');

const HARNESS_SCRIPT = String.raw`
import childProcess from 'node:child_process';
import http from 'node:http';
import moduleApi from 'node:module';
import net from 'node:net';
import { run } from 'node:test';

const mode = process.env.R27_SCENARIO;
const targetFile = process.env.R27_TARGET_FILE;
const trackedServers = [];
const spawnedProcs = [];
let spawnCount = 0;

const origCreateServer = http.createServer.bind(http);
http.createServer = function wrappedCreateServer(...args) {
  const srv = origCreateServer(...args);
  const rec = {
    index: trackedServers.length,
    server: srv,
    started: false,
    closeCalls: 0,
  };
  trackedServers.push(rec);
  srv.on('listening', () => {
    rec.started = true;
    srv.unref();
  });
  const origClose = srv.close.bind(srv);
  srv.close = function wrappedClose(...closeArgs) {
    rec.closeCalls += 1;
    return origClose(...closeArgs);
  };
  return srv;
};

let httpListenAttempts = 0;
const origNetListen = net.Server.prototype.listen;
net.Server.prototype.listen = function wrappedNetListen(...args) {
  const isHttpServer = this instanceof http.Server;
  if (isHttpServer) {
    httpListenAttempts += 1;
    if (mode === 'web-listen-fail' && httpListenAttempts === 3) {
      throw Object.assign(new Error('INJECTED_WEB_LISTEN_FAIL'), { code: 'EADDRINUSE' });
    }
    return origNetListen.apply(this, args);
  }
  if (mode === 'cdp-port-fail') {
    process.nextTick(() => {
      this.emit('error', new Error('INJECTED_CDP_PORT_ALLOC_FAIL'));
    });
    return this;
  }
  return origNetListen.apply(this, args);
};

const origSpawn = childProcess.spawn;
childProcess.spawn = function wrappedSpawn(cmd, args, options) {
  spawnCount += 1;
  const proc = origSpawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  });
  const rec = { proc, killCalls: 0 };
  const origKill = proc.kill.bind(proc);
  proc.kill = function wrappedKill(...killArgs) {
    rec.killCalls += 1;
    return origKill(...killArgs);
  };
  spawnedProcs.push(rec);
  return proc;
};

moduleApi.syncBuiltinESMExports();

if (mode === 'post-launch-cdp-fail') {
  globalThis.fetch = async (url) => {
    if (String(url).includes('/json/list')) {
      return {
        ok: true,
        async json() {
          return [{ type: 'page', webSocketDebuggerUrl: 'not-a-valid-ws-url' }];
        },
      };
    }
    throw new Error('Unexpected fetch URL in harness: ' + String(url));
  };
}

const failures = [];
const passes = [];
const stream = run({ files: [targetFile], isolation: 'none' });
for await (const event of stream) {
  if (event.type === 'test:fail') {
    const err = event.data?.details?.error;
    const cause = err?.cause;
    failures.push({
      name: event.data?.name || '',
      message: String(cause?.message || err?.message || err || ''),
      nameType: String(cause?.name || err?.name || ''),
    });
  } else if (event.type === 'test:pass') {
    passes.push(event.data?.name || '');
  }
}

const snapshot = {
  mode,
  createdCount: trackedServers.length,
  startedCount: trackedServers.filter((r) => r.started).length,
  stillListeningCount: trackedServers.filter((r) => r.server.listening).length,
  closeCalls: trackedServers.map((r) => r.closeCalls),
  spawnCount,
  browserKillCounts: spawnedProcs.map((p) => p.killCalls),
  browserStopped: spawnedProcs.every((p) => p.proc.killed || p.proc.exitCode !== null),
  failures,
  passes,
};

for (const rec of trackedServers) {
  try {
    rec.server.closeAllConnections?.();
    if (rec.server.listening) {
      await new Promise((resolve) => rec.server.close(() => resolve()));
    }
  // gate-degrade: harness cleanup of any leaked servers after recording snapshot
  } catch {}
}
for (const rec of spawnedProcs) {
  try {
    if (rec.proc.exitCode === null && !rec.proc.killed) {
      rec.proc.kill('SIGKILL');
    }
  // gate-degrade: harness cleanup of any stub browser process after recording snapshot
  } catch {}
}

process.stdout.write('R27_RESULT_JSON=' + JSON.stringify(snapshot) + '\n');
`;

function runTeardownScenario(mode) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r27-cdp-teardown-'));
  try {
    const mobileDistDir = path.join(workDir, 'packages', 'mobile', 'dist');
    fs.mkdirSync(mobileDistDir, { recursive: true });
    fs.writeFileSync(path.join(mobileDistDir, 'index.html'), '<!doctype html><html><body>ok</body></html>', 'utf8');

    const harnessPath = path.join(workDir, 'run-harness.mjs');
    fs.writeFileSync(harnessPath, HARNESS_SCRIPT, 'utf8');

    const result = spawnSync(process.execPath, [harnessPath], {
      cwd: workDir,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        CI: 'true',
        FLUX_CDP_BROWSER_BIN: process.execPath,
        R27_SCENARIO: mode,
        R27_TARGET_FILE: cdpTestPath,
      },
    });

    assert.equal(
      result.status,
      0,
      `Harness child exited with status=${result.status} signal=${result.signal}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
    );

    const markerLine = result.stdout
      .split(/\r?\n/)
      .find((line) => line.startsWith('R27_RESULT_JSON='));
    assert.ok(
      markerLine,
      `Missing R27_RESULT_JSON output.\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
    );
    return JSON.parse(markerLine.slice('R27_RESULT_JSON='.length));
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

test('R26-P2-1 early launchCdpBrowser / CDP port allocation failure closes all 3 started HTTP servers with zero browser spawns', () => {
  const res = runTeardownScenario('cdp-port-fail');
  assert.equal(res.startedCount, 3, 'All 3 mock HTTP servers (gateway, badAuth, web) must have started before launchCdpBrowser rejected');
  assert.equal(res.spawnCount, 0, 'No browser process should be spawned when CDP port allocation rejects');
  assert.equal(
    res.stillListeningCount,
    0,
    `All started HTTP servers must be closed after early launchCdpBrowser failure, got stillListeningCount=${res.stillListeningCount}`,
  );
  assert.deepEqual(
    res.closeCalls,
    [1, 1, 1],
    `Each started HTTP server must be closed exactly once, got closeCalls=${JSON.stringify(res.closeCalls)}`,
  );
  assert.ok(
    res.failures.some((f) => f.message.includes('INJECTED_CDP_PORT_ALLOC_FAIL')),
    `Failure must preserve original CDP port error without secondary teardown error, got: ${JSON.stringify(res.failures)}`,
  );
});

test('R26-P2-1 early server listen failure closes previously started HTTP servers without touching unstarted server or browser', () => {
  const res = runTeardownScenario('web-listen-fail');
  assert.equal(res.startedCount, 2, 'gatewayServer and badAuthServer must have started before webServer.listen failed');
  assert.equal(res.spawnCount, 0, 'No browser process should be spawned when webServer.listen fails');
  assert.equal(
    res.stillListeningCount,
    0,
    `Started HTTP servers must be closed after webServer.listen failure, got stillListeningCount=${res.stillListeningCount}`,
  );
  assert.deepEqual(
    res.closeCalls,
    [1, 1, 0],
    `Only the 2 listening servers should be closed once each (unstarted webServer=0), got closeCalls=${JSON.stringify(res.closeCalls)}`,
  );
  assert.ok(
    res.failures.some((f) => f.message.includes('INJECTED_WEB_LISTEN_FAIL')),
    `Failure must preserve original listen error without secondary teardown error, got: ${JSON.stringify(res.failures)}`,
  );
});

test('R26-P2-1 post-launch teardown closes created browser and all 3 HTTP servers idempotently (no double-close)', () => {
  const res = runTeardownScenario('post-launch-cdp-fail');
  assert.equal(res.startedCount, 3, 'All 3 mock HTTP servers must have started before post-launch failure');
  assert.equal(res.spawnCount, 1, 'Browser process must have been launched once');
  assert.equal(res.browserStopped, true, 'Created browser process must be stopped by teardown');
  assert.ok(
    res.browserKillCounts.length === 1 && res.browserKillCounts[0] >= 1,
    `Created browser process must be explicitly terminated by teardown, got killCounts=${JSON.stringify(res.browserKillCounts)}`,
  );
  assert.equal(
    res.stillListeningCount,
    0,
    `All 3 HTTP servers must be closed after post-launch failure, got stillListeningCount=${res.stillListeningCount}`,
  );
  assert.deepEqual(
    res.closeCalls,
    [1, 1, 1],
    `Teardown must be idempotent across try/catch and t.after (each server closed once, not twice), got closeCalls=${JSON.stringify(res.closeCalls)}`,
  );
});
