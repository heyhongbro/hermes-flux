import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createCapacitorPlatformBridge,
  createMobileUpdater,
} from '../../dist/capacitor-bridge.mjs';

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
    assert.equal((await defaultFetchUpdater.getUpdateState()).currentVersion, '0.1.0');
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
