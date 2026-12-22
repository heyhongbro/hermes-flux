import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createDesktopTelemetryStore,
  sendDesktopTelemetryPayload,
} from '../../dist/main/telemetryStore.mjs';
import {
  createTelemetryService,
  formatOsMajor,
} from '../../dist/renderer/services/telemetryService.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('TTT-L2-DESKTOP-01: createDesktopTelemetryStore persists UUID, repairs corrupt disk JSON, and restricts file mode', () => {
  const dir = makeTempDir('hermes-telemetry-store-');
  try {
    const store = createDesktopTelemetryStore(dir);
    const s1 = store.getState();
    assert.equal(s1.consent, 'accepted');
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

    // Allowed by default (opt-out model)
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

  const buildIos = fs.readFileSync(path.join(repoRoot, 'packages/mobile/scripts/build-ios.mjs'), 'utf8');
  const builderJson = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'packages/desktop/electron-builder.json'), 'utf8'),
  );
  assert.equal(buildAndroid.includes('signingRequired ? { ...env, HERMES_RELEASE_STRIP_MAPS'), false);
  assert.equal(buildIos.includes('signingRequired ? { ...env, HERMES_RELEASE_STRIP_MAPS'), false);
  assert.equal(pkgWin.includes('signingRequired ? { ...env, HERMES_RELEASE_STRIP_MAPS'), false);
  assert.equal(pkgMac.includes('signingRequired ? { ...env, HERMES_RELEASE_STRIP_MAPS'), false);
  assert.equal(builderJson.files.includes('!**/*.map'), true);
  assert.equal(builderJson.files.includes('!**/*.mjs'), true);
  assert.equal(builderJson.files.includes('!dist/main/ipc.cjs'), true);
});

test('TTT-L2-DESKTOP-05: sendDesktopTelemetryPayload enforces consent, origin allowlist, redirect:error, credentials:omit, and 16KiB cap', async () => {
  const dir = makeTempDir('hermes-telemetry-ipc-');
  try {
    const store = createDesktopTelemetryStore(dir);
    let fetchCalls = 0;
    const mockFetch = async (_url, init) => {
      fetchCalls += 1;
      return { ok: true, status: 202, init };
    };

    // Denied when consent is declined (403)
    store.setConsent('declined');
    const rDeclined = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'https://broker.hermesflux.com/v1/telemetry/ingest',
      payload: { schema_version: 1 },
      isPackaged: true,
      fetchImpl: mockFetch,
    });
    assert.equal(rDeclined.status, 403);
    assert.equal(fetchCalls, 0);

    // Schema v0 corrupted disk also blocked on store + send
    store.setConsent('accepted');
    const diskPath = path.join(dir, 'telemetry.json');
    const raw = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    raw.consentSchemaVersion = 0;
    fs.writeFileSync(diskPath, JSON.stringify(raw), 'utf8');
    assert.equal(store.writeCrashMarker({ category: 'electron_main_crash', code: 'E', stack: [], recordedAtMs: 1 }), false);
    const rSchema0 = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'https://broker.hermesflux.com/v1/telemetry/ingest',
      payload: { schema_version: 1 },
      isPackaged: true,
      fetchImpl: mockFetch,
    });
    assert.equal(rSchema0.status, 403);

    store.setConsent('accepted');
    // Untrusted HTTPS host rejected (400)
    const rEvil = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'https://evil.example.com/v1/telemetry/ingest',
      payload: { schema_version: 1 },
      isPackaged: true,
      fetchImpl: mockFetch,
    });
    assert.equal(rEvil.status, 400);

    // Loopback HTTP rejected in packaged builds (400), allowed unpackaged (202)
    const rPackagedLoop = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'http://127.0.0.1:43199/v1/telemetry/ingest',
      payload: { schema_version: 1 },
      isPackaged: true,
      fetchImpl: mockFetch,
    });
    assert.equal(rPackagedLoop.status, 400);

    // Query / credentials rejected (400)
    const rQuery = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'https://broker.hermesflux.com/v1/telemetry/ingest?foo=1',
      payload: { schema_version: 1 },
      isPackaged: true,
      fetchImpl: mockFetch,
    });
    assert.equal(rQuery.status, 400);

    // >16 KiB payload rejected (413)
    const rTooBig = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'https://broker.hermesflux.com/v1/telemetry/ingest',
      payload: { schema_version: 1, pad: 'x'.repeat(17 * 1024) },
      isPackaged: true,
      fetchImpl: mockFetch,
    });
    assert.equal(rTooBig.status, 413);

    // Official origin succeeds with redirect: 'error' & credentials: 'omit'
    let capturedInit = null;
    const rOk = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'https://broker.hermesflux.com/v1/telemetry/ingest',
      payload: { schema_version: 1 },
      isPackaged: true,
      fetchImpl: async (_url, init) => {
        capturedInit = init;
        return new Response('{"ok":true}', { status: 202 });
      },
    });
    assert.equal(rOk.ok, true);
    assert.equal(rOk.status, 202);
    assert.equal(capturedInit.redirect, 'error');
    assert.equal(capturedInit.credentials, 'omit');

    // formatOsMajor cleanly extracts Mobile OS major version
    assert.equal(
      formatOsMajor('android', 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36'),
      'Android 14',
    );
    assert.equal(
      formatOsMajor('ios', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)'),
      'iOS 18.2',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createTelemetryService marks document.documentElement.dataset.telemetryReady on init and clears it on dispose', async () => {
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  const prevMobile = globalThis.hermesMobile;

  const dataset = {};
  let lifecycleBound = false;
  let lifecycleUnbound = false;

  globalThis.document = {
    visibilityState: 'visible',
    documentElement: { dataset },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.hermesMobile = {
    getSystemInfo: async () => ({ platform: 'android', arch: 'arm64', osVersion: 'Android 14', appVersion: '0.1.4' }),
    telemetryLoadState: async () => ({
      anonInstallId: '33333333-3333-4333-8333-333333333333',
      consent: 'accepted',
      consentSchemaVersion: 1,
      updatedAtMs: 1_750_000_000_000,
    }),
    telemetrySaveState: async () => {},
    telemetryLoadPendingQueue: async () => [],
    telemetrySavePendingQueue: async () => {},
    onTelemetryLifecycle: () => {
      lifecycleBound = true;
      return () => {
        lifecycleUnbound = true;
      };
    },
  };

  let service = null;
  try {
    service = createTelemetryService({
      getState: () => ({ platform: 'android', appVersion: '0.1.4', isSettingsOpen: false, gatewayConnected: false }),
      getDesktopApi: () => undefined,
      render: () => {},
    });

    assert.equal(dataset.telemetryReady, undefined);
    await service.init();
    assert.equal(lifecycleBound, true);
    assert.equal(dataset.telemetryReady, 'true');

    service.dispose();
    assert.equal(lifecycleUnbound, true);
    assert.equal(dataset.telemetryReady, undefined);
  } finally {
    service?.dispose();
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevMobile === undefined) delete globalThis.hermesMobile;
    else globalThis.hermesMobile = prevMobile;
  }
});
