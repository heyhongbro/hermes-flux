import assert from 'node:assert/strict';
import test from 'node:test';

import { buildRelaySyntheticOrigin } from '@hermes-flux/core';
import {
  createCapacitorPlatformBridge,
  createMobileUpdater,
} from '../../dist/capacitor-bridge.mjs';

test('telemetryStorage handles non-string readFile data, non-array queue JSON, and writeFile errors', async () => {
  const degraded = [];
  const warnOrig = console.warn;
  console.warn = (...args) => degraded.push(args.join(' '));

  let throwStateWrite = false;
  let throwQueueWrite = false;
  let stateReadData = { notAString: true };
  let queueReadData = { notAString: true };

  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    isPluginAvailable: () => false,
    filesystem: {
      async readFile({ path: filePath }) {
        if (filePath === 'telemetry-state.json') return { data: stateReadData };
        if (filePath === 'telemetry-queue.json') return { data: queueReadData };
        throw new Error(`ENOENT: ${filePath}`);
      },
      async writeFile({ path: filePath }) {
        if (filePath === 'telemetry-state.json' && throwStateWrite) {
          throw new Error('state write failed');
        }
        if (filePath === 'telemetry-queue.json' && throwQueueWrite) {
          throw new Error('queue write failed');
        }
        return { uri: `file://${filePath}` };
      },
    },
  });

  try {
    // Non-string readFile data -> telemetryLoadState returns null, telemetryLoadPendingQueue returns []
    assert.equal(await bridge.telemetryLoadState(), null);
    assert.deepEqual(await bridge.telemetryLoadPendingQueue(), []);

    // Non-array JSON in telemetry-queue.json -> returns []
    queueReadData = JSON.stringify({ unexpected: true });
    assert.deepEqual(await bridge.telemetryLoadPendingQueue(), []);

    // writeFile errors -> logBridgeDegrade invoked without throwing
    throwStateWrite = true;
    throwQueueWrite = true;
    await bridge.telemetrySaveState({ enabled: true, decidedAtMs: 1 });
    await bridge.telemetrySavePendingQueue([{ batchId: 'b1', events: [] }]);
    assert.equal(degraded.length >= 2, true);
  } finally {
    console.warn = warnOrig;
  }
});

test('mobileUpdater covers downloaded re-entry via status=downloaded and via error state with matching downloadedVersion', async () => {
  const manifest = {
    schemaVersion: 1,
    channel: 'stable',
    latestVersion: '2.0.0',
    minSupportedVersion: '1.0.0',
    publishedAt: '2026-12-01T00:00:00Z',
    platforms: {
      'android-apk': {
        file: 'hermes-2.0.0.apk',
        url: 'https://updates.hermesflux.com/hermes-2.0.0.apk',
        sha256: 'a'.repeat(64),
        size: 1000,
        versionCode: 200,
      },
    },
    releases: [
      {
        version: '2.0.0',
        date: '2026-12-01',
        notes: { zh: '更新', en: 'Update' },
      },
    ],
  };

  let installShouldFail = false;
  let apkCalls = 0;
  const updater = createMobileUpdater({
    platform: 'android',
    getAppVersion: async () => '1.0.0',
    updateOrigin: 'https://updates.hermesflux.com',
    fetchImpl: async () => new Response(JSON.stringify(manifest), { status: 200 }),
    openExternal: async () => {},
    downloadAndInstallApk: async () => {
      apkCalls += 1;
      if (installShouldFail) {
        throw new Error('install rejected');
      }
      return { status: 'started' };
    },
  });

  const avail = await updater.checkForUpdates({ locale: 'en' });
  assert.equal(avail.status, 'available');

  // First download succeeds -> status = 'downloaded', downloadedVersion = '2.0.0'
  const dl1 = await updater.downloadUpdate();
  assert.equal(dl1.status, 'downloaded');
  assert.equal(apkCalls, 1);

  // Second downloadUpdate while status === 'downloaded' delegates to installUpdate()
  const dl2 = await updater.downloadUpdate();
  assert.equal(dl2.status, 'downloaded');
  assert.equal(apkCalls, 2);

  // Fail installUpdate() -> status = 'error' while downloadedVersion remains '2.0.0' == state.latestVersion
  installShouldFail = true;
  const errState = await updater.installUpdate();
  assert.equal(errState.status, 'error');
  assert.equal(apkCalls, 3);

  // Calling downloadUpdate() from error state hits (downloadedVersion && downloadedVersion === state.latestVersion)
  installShouldFail = false;
  const dlAfterErr = await updater.downloadUpdate();
  assert.equal(dlAfterErr.status, 'downloaded');
  assert.equal(apkCalls, 4);
});

test('capacitor-bridge covers relay remoteUrl download and relayCheck failure in authenticateGateway & httpProxy', async () => {
  const relayOrigin = buildRelaySyntheticOrigin('inst_unconnected');
  const fsFiles = new Map();
  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    isPluginAvailable: () => false,
    filesystem: {
      async readFile({ path: filePath }) {
        if (!fsFiles.has(filePath)) throw new Error('ENOENT');
        return { data: fsFiles.get(filePath) };
      },
      async writeFile({ path: filePath, data }) {
        fsFiles.set(filePath, String(data));
        return { uri: `file://${filePath}` };
      },
    },
  });

  // authenticateGateway & httpProxy fail cleanly when relay instance is not logged in / unconnected
  const authRes = await bridge.authenticateGateway({ url: relayOrigin });
  assert.equal(authRes.ok, false);
  assert.match(authRes.message, /not logged in|Relay/i);

  await assert.rejects(
    () => bridge.httpProxy({ baseUrl: relayOrigin, path: '/api/status' }),
    /not logged in|Relay/i,
  );

  // saveFile with relay remoteUrl hits mobileRelayBridge.isRelayUrl(targetUrl) -> fetchWithTimeout branch
  const saveRes = await bridge.saveFile({
    fileName: 'report.txt',
    remoteUrl: `${relayOrigin}/api/fs/download?path=report.txt`,
  });
  assert.equal(saveRes.success, true);
  assert.equal(saveRes.filePath, `${relayOrigin}/api/fs/download?path=report.txt`);
});
