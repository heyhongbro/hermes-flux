import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDesktopTelemetryStore } from '../../dist/main/telemetryStore.mjs';
import { createTelemetryService } from '../../dist/renderer/services/telemetryService.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('TTT-L2-DESKTOP-01: createDesktopTelemetryStore persists UUID, repairs corrupt disk JSON, and restricts file mode', () => {
  const dir = makeTempDir('hermes-telemetry-store-');
  try {
    const store = createDesktopTelemetryStore(dir);
    const s1 = store.getState();
    assert.equal(s1.consent, 'unset');
    assert.match(s1.anonInstallId, /^[0-9a-f-]{36}$/i);

    const diskPath = path.join(dir, 'telemetry.json');
    assert.equal(fs.existsSync(diskPath), true);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(diskPath).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    // Corrupt disk file -> auto-repaired and persisted deterministically
    fs.writeFileSync(diskPath, '{corrupted_json', 'utf8');
    const repaired1 = store.getState();
    const repaired2 = store.getState();
    assert.notEqual(repaired1.anonInstallId, s1.anonInstallId);
    assert.equal(repaired1.anonInstallId, repaired2.anonInstallId);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(diskPath, 'utf8')));

    // Resetting anon id changes UUID and persists
    const rotated = store.resetAnonId();
    assert.notEqual(rotated.anonInstallId, repaired1.anonInstallId);
    assert.equal(store.getState().anonInstallId, rotated.anonInstallId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TTT-L2-DESKTOP-02: Crash marker consent gate, >2048B truncation, consume-once, and decline wipe', () => {
  const dir = makeTempDir('hermes-telemetry-crash-');
  try {
    const store = createDesktopTelemetryStore(dir);
    const bigStack = Array.from({ length: 40 }, (_, i) => ({
      file: `very/long/bundle/module/path/segment_${i}/tunnelManager.js`,
      line: 100 + i,
      col: 12,
      fn: `connectHandlerFrame_${i}`,
    }));

    // Denied while unset
    assert.equal(
      store.writeCrashMarker({
        category: 'electron_main_crash',
        code: 'E_UNSET',
        stack: bigStack,
        recordedAtMs: 1000,
      }),
      false,
    );

    store.setConsent('accepted');
    const ok = store.writeCrashMarker({
      category: 'electron_main_crash',
      code: 'UNCAUGHT_EXCEPTION',
      stack: bigStack,
      recordedAtMs: 2000,
    });
    assert.equal(ok, true);

    const rawDisk = JSON.parse(fs.readFileSync(path.join(dir, 'telemetry.json'), 'utf8'));
    assert.ok(Buffer.byteLength(JSON.stringify(rawDisk.pendingCrashMarker), 'utf8') <= 2048);
    assert.ok(rawDisk.pendingCrashMarker.stack.length < bigStack.length);

    const consumed = store.consumeCrashMarker();
    assert.equal(consumed?.code, 'UNCAUGHT_EXCEPTION');
    assert.equal(store.consumeCrashMarker(), null);

    // Re-seed marker + queue, then decline -> wipes both
    store.writeCrashMarker({
      category: 'electron_main_crash',
      code: 'WIPE_ME',
      stack: [{ file: 'main/index.js', line: 1, col: 1 }],
      recordedAtMs: 3000,
    });
    store.savePendingQueue([{ queuedAtMs: 3000, payload: { schema_version: 1 } }]);
    assert.equal(store.loadPendingQueue().length, 1);

    store.setConsent('declined');
    assert.equal(store.loadPendingQueue().length, 0);
    assert.equal(store.consumeCrashMarker(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TTT-L2-DESKTOP-03: createTelemetryService routes IPC telemetrySend, captures window errors, and exports sanitized bundle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_750_000_000_000 });
  const listeners = new Map();
  const prevWindow = globalThis.window;
  const prevEndpoint = globalThis.__HERMES_TELEMETRY_ENDPOINT__;

  const sentPayloads = [];
  const savedFiles = [];
  let state = {
    anonInstallId: '11111111-1111-4111-8111-111111111111',
    consent: 'accepted',
    consentSchemaVersion: 1,
    updatedAtMs: 1_750_000_000_000,
  };
  let queue = [];

  globalThis.__HERMES_TELEMETRY_ENDPOINT__ = 'http://127.0.0.1:43199';
  globalThis.window = {
    addEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeEventListener: (name, fn) => {
      const list = (listeners.get(name) ?? []).filter((f) => f !== fn);
      listeners.set(name, list);
    },
  };

  try {
    const desktopApi = {
      getSystemInfo: async () => ({ platform: 'win32', arch: 'x64', osVersion: '11.0', appVersion: '0.1.4' }),
      telemetryGetState: async () => ({ ...state }),
      telemetrySetConsent: async (choice) => {
        state = { ...state, consent: choice, consentSchemaVersion: 1, updatedAtMs: Date.now() };
        return { ...state };
      },
      telemetryResetAnonId: async () => {
        state = { ...state, anonInstallId: '22222222-2222-4222-8222-222222222222', updatedAtMs: Date.now() };
        return { ...state };
      },
      telemetryLoadQueue: async () => [...queue],
      telemetrySaveQueue: async (items) => {
        queue = [...items];
      },
      telemetryConsumeCrashMarker: async () => null,
      telemetrySend: async (endpointUrl, payload) => {
        sentPayloads.push({ endpointUrl, payload });
        return { ok: true, status: 202 };
      },
      saveFile: async (opts) => {
        savedFiles.push(opts);
        return { success: true };
      },
    };

    const service = createTelemetryService({
      getState: () => ({ platform: 'windows', appVersion: '0.1.4', isSettingsOpen: false, gatewayConnected: true }),
      getDesktopApi: () => desktopApi,
      render: () => {},
      now: () => Date.now(),
    });

    await service.init();

    // Startup ping fires after 20s delay via desktop IPC
    t.mock.timers.tick(20_005);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].endpointUrl, 'http://127.0.0.1:43199/v1/telemetry/ingest');
    assert.equal(sentPayloads[0].payload.schema_version, 1);

    // Simulated window error -> debounced 30s error ping with no message field
    const errListeners = listeners.get('error') ?? [];
    assert.equal(errListeners.length, 1);
    const errObj = Object.assign(
      new Error('Failed for C:\\Users\\Alice\\secret.json https://private.host/key'),
      { code: 'E_TEST_FAIL' },
    );
    errObj.stack = 'Error: leak\n    at connect (file:///C:/Users/Alice/app/tunnel.js:12:4)';
    errListeners[0]({ error: errObj, message: errObj.message });

    t.mock.timers.tick(30_005);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    assert.equal(sentPayloads.length, 2);
    assert.equal(sentPayloads[1].payload.errors[0].code, 'E_TEST_FAIL');
    assert.equal('message' in sentPayloads[1].payload.errors[0], false);

    // Export sanitized diagnostic bundle calls saveFile({ fileName, content })
    const exported = await service.exportDiagnostics();
    assert.equal(exported, true);
    assert.equal(savedFiles.length, 1);
    assert.equal(savedFiles[0].fileName, 'hermes-diagnostics.json');
    assert.equal(savedFiles[0].content.includes('Alice'), false);
    assert.equal(savedFiles[0].content.includes('private.host'), false);

    service.dispose();
  } finally {
    t.mock.timers.reset();
    globalThis.window = prevWindow;
    globalThis.__HERMES_TELEMETRY_ENDPOINT__ = prevEndpoint;
  }
});

test('TTT-L2-DESKTOP-04: Release build & packaging scripts enforce sourcemap stripping and asset hygiene', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../../../');
  const buildScript = fs.readFileSync(path.join(repoRoot, 'packages/desktop/scripts/build.mjs'), 'utf8');
  const pkgWin = fs.readFileSync(path.join(repoRoot, 'packages/desktop/scripts/package-win.mjs'), 'utf8');
  const pkgMac = fs.readFileSync(path.join(repoRoot, 'packages/desktop/scripts/package-mac.mjs'), 'utf8');
  const prepMobile = fs.readFileSync(path.join(repoRoot, 'packages/mobile/scripts/prepare-assets.mjs'), 'utf8');
  const buildAndroid = fs.readFileSync(path.join(repoRoot, 'packages/mobile/scripts/build-android.mjs'), 'utf8');

  assert.match(buildScript, /HERMES_RELEASE_STRIP_MAPS/);
  assert.match(buildScript, /dist-sourcemaps/);
  assert.match(pkgWin, /HERMES_RELEASE_STRIP_MAPS/);
  assert.match(pkgMac, /HERMES_RELEASE_STRIP_MAPS/);
  assert.match(prepMobile, /HERMES_RELEASE_STRIP_MAPS/);
  assert.match(buildAndroid, /HERMES_RELEASE_STRIP_MAPS/);
});
