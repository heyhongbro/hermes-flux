import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createCapacitorPlatformBridge,
  createMobileUpdater,
} from '../../dist/capacitor-bridge.mjs';

const TEST_ROOT_PKG = JSON.parse(
  fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../package.json'), 'utf8'),
);
const EXPECTED_BUILD_VERSION = String(TEST_ROOT_PKG.version || '0.1.0').trim().replace(/^v/, '');

function makeValidManifest(latestVersion = '0.2.0') {
  return {
    schemaVersion: 1,
    channel: 'stable',
    latestVersion,
    minSupportedVersion: '0.1.0',
    publishedAt: '2026-12-07T12:00:00.000Z',
    platforms: {
      'android-apk': {
        file: `Hermes-Flux-${latestVersion}-release.apk`,
        url: `https://github.com/heyhongbro/hermes-flux/releases/download/v${latestVersion}/Hermes-Flux-${latestVersion}-release.apk`,
        sha256: 'a'.repeat(64),
        size: 15000000,
        versionCode: 200,
      },
      'ios-ipa': {
        file: `Hermes-Flux-${latestVersion}-ios-unsigned.ipa`,
        url: `https://github.com/heyhongbro/hermes-flux/releases/download/v${latestVersion}/Hermes-Flux-${latestVersion}-ios-unsigned.ipa`,
        sha256: 'b'.repeat(64),
        size: 12000000,
        buildNumber: '200',
        altStoreSourceUrl: 'https://www.hermesflux.com/updates/stable/altstore-source.json',
      },
    },
    releases: [
      {
        version: latestVersion,
        date: '2026-12-07',
        notes: {
          zh: '- 修复移动端检查更新',
          en: '- Fix mobile update check',
        },
      },
    ],
  };
}

test('createMobileUpdater handles checking -> up-to-date and available transitions for Android & iOS', async () => {
  const events = [];
  const opened = [];

  const androidUpdater = createMobileUpdater({
    platform: 'android',
    getAppVersion: async () => '0.1.0',
    fetchImpl: async () =>
      new Response(JSON.stringify(makeValidManifest('0.2.0')), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    openExternal: async (url) => {
      opened.push(url);
    },
  });

  const unsub = androidUpdater.onUpdateStateChange((next) => events.push(next.status));
  const initial = await androidUpdater.getUpdateState();
  assert.equal(initial.status, 'idle');
  assert.equal(initial.platformKey, 'android-apk');

  // Coalesce concurrent checkForUpdates calls
  const [available, concurrent] = await Promise.all([
    androidUpdater.checkForUpdates({ locale: 'zh' }),
    androidUpdater.checkForUpdates({ locale: 'zh' }),
  ]);
  assert.deepEqual(events, ['checking', 'available']);
  assert.equal(concurrent.latestVersion, '0.2.0');
  assert.equal(available.latestVersion, '0.2.0');
  assert.equal(available.canAutoInstall, false);
  assert.match(available.downloadUrl || '', /Hermes-Flux-0\.2\.0-release\.apk/);
  assert.match(available.combinedNotesMarkdown || '', /修复移动端检查更新/);

  const okOpen = await androidUpdater.openUpdateUrl(available.downloadUrl);
  assert.equal(okOpen, true);
  assert.equal(opened.length, 1);

  assert.equal(await androidUpdater.openUpdateUrl(''), false);
  assert.equal(await androidUpdater.openUpdateUrl('https://evil.example.com/payload.apk'), false);
  assert.equal(opened.length, 1);
  unsub();

  // iOS primary-to-GitHub fallback + up-to-date + altstore/sidestore schemes
  let callIdx = 0;
  const iosUpdater = createMobileUpdater({
    platform: 'ios',
    getAppVersion: async () => '0.2.0',
    fetchImpl: async (url) => {
      callIdx += 1;
      if (String(url).includes('hermesflux.com')) {
        return new Response('unavailable', { status: 503 });
      }
      return new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 });
    },
    openExternal: async (url) => {
      opened.push(url);
    },
  });
  const upToDate = await iosUpdater.checkForUpdates({ locale: 'en' });
  assert.equal(callIdx, 2);
  assert.equal(upToDate.status, 'up-to-date');
  assert.equal(upToDate.platformKey, 'ios-ipa');

  assert.equal(
    await iosUpdater.openUpdateUrl(
      'altstore://source?url=https%3A%2F%2Fwww.hermesflux.com%2Fupdates%2Fstable%2Faltstore-source.json',
    ),
    true,
  );
  assert.equal(
    await iosUpdater.openUpdateUrl(
      'sidestore://source?url=https%3A%2F%2Fwww.hermesflux.com%2Fupdates%2Fstable%2Faltstore-source.json',
    ),
    true,
  );
  assert.equal(opened.length, 3);
});

test('createMobileUpdater handles invalid manifest, non-Error throw, and global fetch fallback', async () => {
  const invalidUpdater = createMobileUpdater({
    platform: 'android',
    getAppVersion: async () => {
      throw new Error('no version');
    },
    fetchImpl: async () => new Response(JSON.stringify({ invalid: true }), { status: 200 }),
    openExternal: async () => {},
  });
  const invalidState = await invalidUpdater.checkForUpdates({ locale: 'zh' });
  assert.equal(invalidState.status, 'error');
  assert.match(invalidState.errorMessage || '', /Invalid update manifest/);

  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw 'string-failure';
  };
  try {
    const defaultFetchUpdater = createMobileUpdater({
      platform: 'android',
      getAppVersion: async () => '',
      openExternal: async () => {},
    });
    assert.equal((await defaultFetchUpdater.getUpdateState()).currentVersion, EXPECTED_BUILD_VERSION);
    const failed = await defaultFetchUpdater.checkForUpdates();
    assert.equal(failed.status, 'error');
    assert.equal(failed.errorMessage, 'string-failure');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Capacitor bridge exposes getUpdateState, checkForUpdates, openUpdateUrl, and onUpdateStateChange', async () => {
  const openedUrls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 });

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      app: {
        getInfo: async () => ({
          name: 'Hermes Flux',
          id: 'com.hermesflux.app',
          build: '100',
          version: '0.1.0',
        }),
        minimizeApp: async () => {},
        addListener: async () => ({ remove: async () => {} }),
      },
      browser: {
        open: async ({ url }) => {
          openedUrls.push(url);
        },
        addListener: async () => ({ remove: async () => {} }),
      },
    });

    const statuses = [];
    const unsub = bridge.onUpdateStateChange?.((s) => statuses.push(s.status));
    const initial = await bridge.getUpdateState?.();
    assert.equal(initial?.currentVersion, '0.1.0');

    const res = await bridge.checkForUpdates?.({ locale: 'zh' });
    assert.equal(res?.status, 'available');
    assert.deepEqual(statuses, ['checking', 'available']);

    const opened = await bridge.openUpdateUrl?.(res?.downloadUrl || '');
    assert.equal(opened, true);
    assert.equal(openedUrls.length, 1);
    unsub?.();
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Android ApkUpdater native downloader enables canAutoInstall, reports progress, and falls back on error', async () => {
  let progressCb;
  const requests = [];
  const updater = createMobileUpdater({
    platform: 'android',
    getAppVersion: async () => '0.1.0',
    fetchImpl: async () =>
      new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 }),
    openExternal: async () => {},
    downloadAndInstallApk: async (req, onProgress) => {
      requests.push(req);
      progressCb = onProgress;
      onProgress(42);
      onProgress(42);
      onProgress(100);
      return { status: 'installer-launched' };
    },
  });

  const avail = await updater.checkForUpdates({ locale: 'zh' });
  assert.equal(avail.status, 'available');
  assert.equal(avail.canAutoInstall, true);

  const states = [];
  updater.onUpdateStateChange((s) => states.push({ status: s.status, pct: s.downloadPercent }));
  const done = await updater.downloadUpdate();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].sha256, 'a'.repeat(64));
  assert.equal(typeof progressCb, 'function');
  assert.ok(states.some((s) => s.status === 'downloading' && s.pct === 42));
  assert.equal(done.status, 'downloaded');
  assert.equal(done.downloadPercent, 100);

  // Calling downloadUpdate() again or checkForUpdates() after download reuses cached state
  const cachedInstall = await updater.downloadUpdate();
  assert.equal(cachedInstall.status, 'downloaded');
  assert.equal(requests.length, 2);
  const rechecked = await updater.checkForUpdates({ locale: 'zh' });
  assert.equal(rechecked.status, 'downloaded');
  assert.equal(rechecked.downloadPercent, 100);
  const explicitInstall = await updater.installUpdate();
  assert.equal(explicitInstall.status, 'downloaded');
  assert.equal(requests.length, 3);

  const failingUpdater = createMobileUpdater({
    platform: 'android',
    getAppVersion: async () => '0.1.0',
    fetchImpl: async () =>
      new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 }),
    openExternal: async () => {},
    downloadAndInstallApk: async () => {
      throw new Error('DownloadManager failed');
    },
  });
  await failingUpdater.checkForUpdates({ locale: 'zh' });
  const errState = await failingUpdater.downloadUpdate();
  assert.equal(errState.status, 'error');
  assert.equal(errState.errorMessage, 'DownloadManager failed');
  assert.ok(errState.downloadUrl);

  const noopUpdater = createMobileUpdater({
    platform: 'android',
    getAppVersion: async () => '0.1.0',
    fetchImpl: async () => new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 }),
    openExternal: async () => {},
  });
  assert.equal((await noopUpdater.downloadUpdate()).status, 'idle');
  assert.equal((await noopUpdater.installUpdate()).status, 'idle');

  let shouldFailInstall = false;
  const installErrUpdater = createMobileUpdater({
    platform: 'android',
    getAppVersion: async () => '0.1.0',
    fetchImpl: async () => new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 }),
    openExternal: async () => {},
    downloadAndInstallApk: async () => {
      if (shouldFailInstall) throw new Error('install-relaunch-failed');
      return { status: 'permission-required' };
    },
  });
  await installErrUpdater.checkForUpdates();
  assert.equal((await installErrUpdater.downloadUpdate()).status, 'downloaded');
  shouldFailInstall = true;
  const installErrState = await installErrUpdater.installUpdate();
  assert.equal(installErrState.status, 'error');
  assert.equal(installErrState.errorMessage, 'install-relaunch-failed');

  let resolveSlowDownload;
  let slowCallCount = 0;
  const slowUpdater = createMobileUpdater({
    platform: 'android',
    getAppVersion: async () => '0.1.0',
    fetchImpl: async () => new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 }),
    openExternal: async () => {},
    downloadAndInstallApk: (req) => {
      slowCallCount += 1;
      assert.equal(req.fileName, 'Hermes-Flux-0.2.0-release.apk');
      return new Promise((resolve) => {
        resolveSlowDownload = resolve;
      });
    },
  });
  const slowAvail = await slowUpdater.checkForUpdates();
  assert.equal(slowAvail.canAutoInstall, true);
  const p1 = slowUpdater.downloadUpdate();
  const p2 = slowUpdater.downloadUpdate();
  assert.equal(slowCallCount, 1);
  resolveSlowDownload({ status: 'installer-launched' });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.downloadPercent, 100);
  assert.deepEqual(r1, r2);
});

test('Capacitor bridge wires apkUpdater plugin, progress listener, remove error degrade, and getInfo fallback', async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 });
  const listeners = new Set();
  const calls = [];
  let failGetInfo = false;
  let emptyVersion = false;

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => true,
      app: {
        getInfo: async () => {
          if (failGetInfo) throw new Error('info-failed');
          return { name: 'Hermes Flux', id: 'com.hermesflux.app', build: '100', version: emptyVersion ? '' : '0.1.0' };
        },
        minimizeApp: async () => {},
        addListener: async () => ({ remove: async () => {} }),
      },
      apkUpdater: {
        async downloadAndInstall(opts) {
          calls.push(opts);
          for (const fn of listeners) {
            fn({ percent: 35 });
            fn({});
          }
          return { status: 'installer-launched' };
        },
        async addListener(_eventName, fn) {
          listeners.add(fn);
          return {
            async remove() {
              listeners.delete(fn);
              throw new Error('remove-failed');
            },
          };
        },
      },
    });

    const pcts = [];
    const unsub = bridge.onUpdateStateChange?.((s) => {
      if (s.status === 'downloading') pcts.push(s.downloadPercent);
    });
    const avail = await bridge.checkForUpdates?.({ locale: 'zh' });
    assert.equal(avail?.canAutoInstall, true);
    const dl = await bridge.downloadUpdate?.();
    assert.equal(dl?.status, 'downloaded');
    assert.equal(dl?.downloadPercent, 100);
    const inst = await bridge.installUpdate?.();
    assert.equal(inst?.status, 'downloaded');
    assert.equal(calls.length, 2);
    assert.ok(pcts.includes(35));
    unsub?.();

    emptyVersion = true;
    const emptyCheck = await bridge.checkForUpdates?.();
    assert.equal(emptyCheck?.currentVersion, EXPECTED_BUILD_VERSION);

    failGetInfo = true;
    const errCheck = await bridge.checkForUpdates?.();
    assert.equal(errCheck?.currentVersion, EXPECTED_BUILD_VERSION);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
