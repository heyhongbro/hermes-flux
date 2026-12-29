import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildManifestUrls,
  createAppUpdater,
  createDesktopInstallerLauncher,
  detectDesktopPlatformKey,
} from '../../dist/main/appUpdater.mjs';

const VALID_SHA = 'b'.repeat(64);
const GH_WIN_URL =
  'https://github.com/heyhongbro/hermes-flux/releases/download/v0.2.0/Hermes-Flux-0.2.0-win-x64-setup.exe';
const GH_PORTABLE_URL =
  'https://github.com/heyhongbro/hermes-flux/releases/download/v0.2.0/Hermes-Flux-0.2.0-win-x64-portable.exe';

function makeValidManifest(latestVersion = '0.2.0') {
  return {
    schemaVersion: 1,
    channel: 'stable',
    latestVersion,
    minSupportedVersion: '0.1.0',
    publishedAt: '2026-12-03T12:00:00Z',
    platforms: {
      'win-x64-nsis': {
        file: 'Hermes-Flux-0.2.0-win-x64-setup.exe',
        url: GH_WIN_URL,
        sha256: VALID_SHA,
        size: 90000000,
      },
      'win-x64-portable': {
        file: 'Hermes-Flux-0.2.0-win-x64-portable.exe',
        url: GH_PORTABLE_URL,
        sha256: VALID_SHA,
        size: 88000000,
      },
    },
    releases: [
      {
        version: '0.2.0',
        date: '2026-12-03',
        notes: { zh: '- 新增自动更新', en: '- Added auto update' },
      },
      {
        version: '0.1.0',
        date: '2026-11-01',
        notes: { zh: '- 首个版本', en: '- Initial release' },
      },
    ],
  };
}

test('detectDesktopPlatformKey & buildManifestUrls cover all desktop variants', () => {
  assert.deepEqual(detectDesktopPlatformKey({ platform: 'win32', arch: 'x64', env: {} }), {
    platformKey: 'win-x64-nsis',
    canAutoInstall: true,
  });
  assert.deepEqual(
    detectDesktopPlatformKey({ platform: 'win32', arch: 'x64', env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' } }),
    { platformKey: 'win-x64-portable', canAutoInstall: false },
  );
  assert.deepEqual(detectDesktopPlatformKey({ platform: 'darwin', arch: 'arm64', env: {} }), {
    platformKey: 'mac-arm64-zip',
    canAutoInstall: true,
  });
  assert.deepEqual(detectDesktopPlatformKey({ platform: 'darwin', arch: 'x64', env: {} }), {
    platformKey: 'mac-x64-zip',
    canAutoInstall: true,
  });
  assert.deepEqual(
    detectDesktopPlatformKey({ platform: 'linux', arch: 'x64', env: { APPIMAGE: '/tmp/Hermes.AppImage' } }),
    { platformKey: 'linux-x64-appimage', canAutoInstall: true },
  );
  assert.deepEqual(detectDesktopPlatformKey({ platform: 'linux', arch: 'x64', env: {} }), {
    platformKey: 'linux-x64-tar-gz',
    canAutoInstall: false,
  });

  assert.deepEqual(buildManifestUrls('https://flux.example.com/custom', 'stable'), [
    'https://flux.example.com/updates/stable/manifest.json',
    'https://github.com/heyhongbro/hermes-flux/releases/latest/download/manifest.json',
  ]);
  assert.deepEqual(buildManifestUrls('http://insecure.example.com'), [
    'https://github.com/heyhongbro/hermes-flux/releases/latest/download/manifest.json',
  ]);
  assert.deepEqual(buildManifestUrls('not-a-url'), [
    'https://github.com/heyhongbro/hermes-flux/releases/latest/download/manifest.json',
  ]);
});

test('createAppUpdater checks primary + GitHub fallback, loads notes, downloads, and prepares quit before install', async () => {
  const states = [];
  const listeners = new Map();
  let checkCount = 0;
  let downloadCount = 0;
  let quitPrepared = false;
  let quitInstalled = false;

  const fakeUpdater = {
    on(evt, fn) {
      listeners.set(evt, fn);
    },
    async checkForUpdates() {
      checkCount += 1;
    },
    async downloadUpdate() {
      downloadCount += 1;
      listeners.get('download-progress')?.({ percent: 42.4 });
      listeners.get('update-downloaded')?.();
    },
    quitAndInstall() {
      quitInstalled = true;
    },
  };

  let fetchCalls = 0;
  const updater = createAppUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    arch: 'x64',
    env: {},
    updateOrigin: 'https://flux.example.com',
    autoUpdater: fakeUpdater,
    prepareForQuit: () => {
      quitPrepared = true;
    },
    onStateChange: (s) => states.push(s.status),
    now: () => '2026-12-03T12:00:00Z',
    fetchImpl: async (url) => {
      fetchCalls += 1;
      if (String(url).includes('flux.example.com')) {
        return { ok: false, status: 503 };
      }
      return {
        ok: true,
        status: 200,
        json: async () => makeValidManifest('0.2.0'),
      };
    },
  });

  assert.equal(updater.getState().status, 'idle');
  assert.equal(updater.quitAndInstall(), false);

  const checked = await updater.checkForUpdates({ locale: 'zh' });
  assert.equal(fetchCalls, 2);
  assert.equal(checked.status, 'available');
  assert.equal(checked.latestVersion, '0.2.0');
  assert.match(checked.combinedNotesMarkdown || '', /新增自动更新/);
  assert.equal(checked.downloadUrl, GH_WIN_URL);

  const downloaded = await updater.downloadUpdate();
  assert.equal(checkCount, 1);
  assert.equal(downloadCount, 1);
  assert.equal(downloaded.status, 'downloaded');
  assert.equal(downloaded.downloadPercent, 100);

  assert.equal(updater.quitAndInstall(), true);
  assert.equal(quitPrepared, true);
  assert.equal(quitInstalled, true);
  assert.ok(states.includes('checking'));
  assert.ok(states.includes('downloading'));

  // 触发 error 事件监听器
  listeners.get('error')?.(new Error('network reset'));
  assert.equal(updater.getState().status, 'error');
});

test('createAppUpdater handles up-to-date, portable external download, invalid manifest, and native download errors', async () => {
  let openedUrl = '';
  const portableUpdater = createAppUpdater({
    currentVersion: '0.2.0',
    platform: 'win32',
    arch: 'x64',
    env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Portable' },
    openExternal: async (url) => {
      openedUrl = url;
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => makeValidManifest('0.2.0'),
    }),
  });

  const upToDate = await portableUpdater.checkForUpdates({ locale: 'en' });
  assert.equal(upToDate.status, 'up-to-date');

  // 便携版直接外链下载测试
  const portableUpdateAvail = createAppUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    arch: 'x64',
    env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Portable' },
    openExternal: async (url) => {
      openedUrl = url;
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => makeValidManifest('0.2.0'),
    }),
  });
  await portableUpdateAvail.checkForUpdates();
  await portableUpdateAvail.downloadUpdate();
  assert.equal(openedUrl, GH_PORTABLE_URL);

  // 清单校验失败与 fetch 抛错均安全转为 error
  const brokenUpdater = createAppUpdater({
    currentVersion: '0.1.0',
    platform: 'linux',
    arch: 'x64',
    env: {},
    updateOrigin: 'invalid-origin',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ bad: true }),
    }),
  });
  const badRes = await brokenUpdater.checkForUpdates();
  assert.equal(badRes.status, 'error');
  assert.equal(badRes.errorMessage, 'Invalid update manifest');

  const failingNative = createAppUpdater({
    currentVersion: '0.1.0',
    platform: 'win32',
    arch: 'x64',
    env: {},
    autoUpdater: {
      on() {},
      async checkForUpdates() {
        throw new Error('download blocked');
      },
      async downloadUpdate() {},
      quitAndInstall() {},
    },
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assert.equal((await failingNative.checkForUpdates()).status, 'error');
  assert.equal((await failingNative.downloadUpdate()).status, 'error');
});

test('Desktop updater skips re-download when cached, supports direct client download, and auto-installs on quit', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-desk-upd-'));
  try {
    const payload = Buffer.from('portable-binary-content');
    const payloadSha = crypto.createHash('sha256').update(payload).digest('hex');
    const manifest = makeValidManifest('0.2.0');
    manifest.platforms['win-x64-portable'].sha256 = payloadSha;

    let fetchCount = 0;
    const launched = [];
    let quitPrepared = 0;

    const directUpdater = createAppUpdater({
      currentVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
      updatesDir: tmpDir,
      prepareForQuit: () => {
        quitPrepared += 1;
      },
      launchInstaller: (filePath) => {
        launched.push(filePath);
      },
      fetchImpl: async (url) => {
        if (String(url).endsWith('manifest.json')) {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        fetchCount += 1;
        return new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.length) },
        });
      },
    });

    const avail = await directUpdater.checkForUpdates();
    assert.equal(avail.status, 'available');
    assert.equal(avail.canAutoInstall, true);

    const downloaded = await directUpdater.downloadUpdate();
    assert.equal(downloaded.status, 'downloaded');
    assert.equal(downloaded.downloadPercent, 100);
    assert.equal(fetchCount, 1);

    // Second downloadUpdate() and checkForUpdates() must reuse cached file without re-downloading
    const secondDownload = await directUpdater.downloadUpdate();
    assert.equal(secondDownload.status, 'downloaded');
    assert.equal(fetchCount, 1);
    const rechecked = await directUpdater.checkForUpdates();
    assert.equal(rechecked.status, 'downloaded');
    assert.equal(fetchCount, 1);

    // Fresh updater instance detects verified cached file on disk during checkForUpdates()
    const freshUpdater = createAppUpdater({
      currentVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
      updatesDir: tmpDir,
      prepareForQuit: () => {
        quitPrepared += 1;
      },
      launchInstaller: (filePath) => {
        launched.push(filePath);
      },
      fetchImpl: async () => new Response(JSON.stringify(manifest), { status: 200 }),
    });
    const freshCheck = await freshUpdater.checkForUpdates();
    assert.equal(freshCheck.status, 'downloaded');
    assert.equal(freshCheck.downloadPercent, 100);

    // Closing app without clicking Restart triggers auto-install once
    assert.equal(freshUpdater.installOnQuitIfNeeded(), true);
    assert.equal(freshUpdater.installOnQuitIfNeeded(), false);
    assert.equal(quitPrepared, 1);
    assert.equal(launched.length, 1);
    assert.ok(launched[0].endsWith('Hermes-Flux-0.2.0-win-x64-portable.exe'));

    // Capability matrix: canAutoInstall requires both updatesDir+launchInstaller or native autoUpdater on non-portable win32/darwin
    assert.equal(
      createAppUpdater({ currentVersion: '0.1.0', platform: 'win32', arch: 'x64', env: {} }).getState().canAutoInstall,
      false,
    );
    assert.equal(
      createAppUpdater({
        currentVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
        updatesDir: tmpDir,
      }).getState().canAutoInstall,
      false,
    );
    assert.equal(
      createAppUpdater({
        currentVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
        launchInstaller: () => {},
      }).getState().canAutoInstall,
      false,
    );

    // Native autoUpdater skips duplicate downloads and sets autoInstallOnAppQuit
    let nativeDownloads = 0;
    const quitAndInstallArgs = [];
    let nativePrepareQuit = 0;
    const nativeListeners = {};
    const fakeAutoUpdater = {
      autoDownload: true,
      autoInstallOnAppQuit: false,
      on(event, cb) {
        nativeListeners[event] = cb;
      },
      async checkForUpdates() {},
      async downloadUpdate() {
        nativeDownloads += 1;
      },
      quitAndInstall(silent, forceRun) {
        quitAndInstallArgs.push([silent, forceRun]);
      },
    };
    const nativeUpdater = createAppUpdater({
      currentVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      env: {},
      autoUpdater: fakeAutoUpdater,
      prepareForQuit: () => {
        nativePrepareQuit += 1;
      },
      fetchImpl: async () => new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 }),
    });
    assert.equal(nativeUpdater.getState().canAutoInstall, true);
    assert.equal(fakeAutoUpdater.autoDownload, false);
    assert.equal(fakeAutoUpdater.autoInstallOnAppQuit, true);
    assert.equal(nativeUpdater.installOnQuitIfNeeded(), false);
    assert.equal(nativeUpdater.quitAndInstall(), false);
    await nativeUpdater.checkForUpdates();
    await nativeUpdater.downloadUpdate();
    await nativeUpdater.downloadUpdate();
    assert.equal(nativeDownloads, 1);
    assert.equal((await nativeUpdater.checkForUpdates()).status, 'downloaded');
    assert.equal(nativeUpdater.installOnQuitIfNeeded(), true);
    assert.equal(nativePrepareQuit, 1);
    assert.equal(quitAndInstallArgs.length, 0);
    assert.equal(nativeUpdater.quitAndInstall(), true);
    assert.deepEqual(quitAndInstallArgs, [[false, true]]);

    // Native 'update-downloaded' event sets downloadedVersion and quitAndInstall() suppresses subsequent installOnQuitIfNeeded()
    const eventListeners = {};
    const eventQuitArgs = [];
    const eventUpdater = createAppUpdater({
      currentVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      env: {},
      autoUpdater: {
        autoDownload: true,
        autoInstallOnAppQuit: false,
        on(event, cb) {
          eventListeners[event] = cb;
        },
        async checkForUpdates() {},
        async downloadUpdate() {},
        quitAndInstall(silent, forceRun) {
          eventQuitArgs.push([silent, forceRun]);
        },
      },
      fetchImpl: async () => new Response(JSON.stringify(makeValidManifest('0.2.0')), { status: 200 }),
    });
    await eventUpdater.checkForUpdates();
    eventListeners['update-downloaded']();
    assert.equal(eventUpdater.getState().status, 'downloaded');
    assert.equal((await eventUpdater.checkForUpdates()).status, 'downloaded');
    assert.equal(eventUpdater.quitAndInstall(), true);
    assert.deepEqual(eventQuitArgs, [[false, true]]);
    assert.equal(eventUpdater.installOnQuitIfNeeded(), false);

    // Direct download error cases: HTTP error, SHA-256 mismatch, and multi-chunk progress + quitAndInstall
    const errTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-desk-err-'));
    try {
      const httpErrUpdater = createAppUpdater({
        currentVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
        updatesDir: errTmp,
        launchInstaller: () => {},
        fetchImpl: async (url) =>
          String(url).endsWith('manifest.json')
            ? new Response(JSON.stringify(manifest), { status: 200 })
            : new Response('fail', { status: 502 }),
      });
      await httpErrUpdater.checkForUpdates();
      const httpFail = await httpErrUpdater.downloadUpdate();
      assert.equal(httpFail.status, 'error');
      assert.equal(httpFail.errorMessage, 'HTTP 502');

      const badShaUpdater = createAppUpdater({
        currentVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
        updatesDir: errTmp,
        launchInstaller: () => {},
        fetchImpl: async (url) =>
          String(url).endsWith('manifest.json')
            ? new Response(JSON.stringify(manifest), { status: 200 })
            : new Response(Buffer.from('wrong-bytes'), {
                status: 200,
                headers: { 'content-length': '11' },
              }),
      });
      await badShaUpdater.checkForUpdates();
      const shaFail = await badShaUpdater.downloadUpdate();
      assert.equal(shaFail.status, 'error');
      assert.match(shaFail.errorMessage || '', /SHA-256/);
      assert.equal(fs.existsSync(path.join(errTmp, 'Hermes-Flux-0.2.0-win-x64-portable.exe')), false);

      // Corrupt cached file is ignored and overwritten by valid multi-chunk download
      const corruptTarget = path.join(errTmp, 'Hermes-Flux-0.2.0-win-x64-portable.exe');
      fs.writeFileSync(corruptTarget, 'corrupt');
      const chunkedStates = [];
      const launchedDirect = [];
      let directPrepareQuit = 0;
      const chunkedUpdater = createAppUpdater({
        currentVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
        updatesDir: errTmp,
        prepareForQuit: () => {
          directPrepareQuit += 1;
        },
        launchInstaller: (p) => launchedDirect.push(p),
        onStateChange: (s) => {
          if (s.status === 'downloading') chunkedStates.push(s.downloadPercent);
        },
        fetchImpl: async (url) => {
          if (String(url).endsWith('manifest.json')) {
            return new Response(JSON.stringify(manifest), { status: 200 });
          }
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(payload.subarray(0, 1));
              controller.enqueue(new Uint8Array(0));
              controller.enqueue(payload.subarray(1));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'content-length': String(payload.length) },
          });
        },
      });
      await chunkedUpdater.checkForUpdates();
      const pA = chunkedUpdater.downloadUpdate();
      const pB = chunkedUpdater.downloadUpdate();
      const [resA, resB] = await Promise.all([pA, pB]);
      assert.equal(resA.status, 'downloaded');
      assert.equal(resA.downloadPercent, 100);
      assert.deepEqual(resA, resB);
      assert.deepEqual(chunkedStates, [0, 4, 100]);
      assert.deepEqual(fs.readFileSync(corruptTarget), payload);
      assert.equal(chunkedUpdater.quitAndInstall(), true);
      assert.equal(directPrepareQuit, 1);
      assert.equal(launchedDirect.length, 1);
      assert.equal(chunkedUpdater.installOnQuitIfNeeded(), false);

      // Deleted cached file causes quitAndInstall() to return false
      fs.rmSync(corruptTarget, { force: true });
      assert.equal(chunkedUpdater.quitAndInstall(), false);

      // Response without content-length still completes, verifies uppercase SHA-256, and auto-installs on quit
      const upperManifest = makeValidManifest('0.2.0');
      upperManifest.platforms['win-x64-portable'].sha256 = payloadSha.toUpperCase();
      const noLengthPcts = [];
      const noLengthLaunched = [];
      let noLengthPrepared = 0;
      const noLengthUpdater = createAppUpdater({
        currentVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
        updatesDir: errTmp,
        prepareForQuit: () => {
          noLengthPrepared += 1;
        },
        launchInstaller: (p) => noLengthLaunched.push(p),
        onStateChange: (s) => {
          if (s.status === 'downloading') noLengthPcts.push(s.downloadPercent);
        },
        fetchImpl: async (url) =>
          String(url).endsWith('manifest.json')
            ? new Response(JSON.stringify(upperManifest), { status: 200 })
            : new Response(payload, { status: 200 }),
      });
      await noLengthUpdater.checkForUpdates();
      assert.equal((await noLengthUpdater.downloadUpdate()).status, 'downloaded');
      assert.deepEqual(noLengthPcts, [0]);
      assert.equal(noLengthUpdater.installOnQuitIfNeeded(), true);
      assert.equal(noLengthUpdater.installOnQuitIfNeeded(), false);
      assert.equal(noLengthPrepared, 1);
      assert.equal(noLengthLaunched.length, 1);

      // Invalid sha256 in manifest skips cache hit
      const invalidShaManifest = makeValidManifest('0.2.0');
      invalidShaManifest.platforms['win-x64-portable'].sha256 = 'not-a-sha';
      const invalidShaUpdater = createAppUpdater({
        currentVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
        updatesDir: errTmp,
        launchInstaller: () => {},
        fetchImpl: async () => new Response(JSON.stringify(invalidShaManifest), { status: 200 }),
      });
      assert.equal((await invalidShaUpdater.checkForUpdates()).status, 'available');

      // Missing response body fails cleanly
      fs.rmSync(corruptTarget, { force: true });
      const noBodyUpdater = createAppUpdater({
        currentVersion: '0.1.0',
        platform: 'win32',
        arch: 'x64',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps' },
        updatesDir: errTmp,
        launchInstaller: () => {},
        fetchImpl: async (url) =>
          String(url).endsWith('manifest.json')
            ? new Response(JSON.stringify(manifest), { status: 200 })
            : { ok: true, status: 200, body: null },
      });
      await noBodyUpdater.checkForUpdates();
      assert.equal((await noBodyUpdater.downloadUpdate()).status, 'error');
    } finally {
      fs.rmSync(errTmp, { recursive: true, force: true });
    }

    // createDesktopInstallerLauncher handles win32 .exe and non-win32 paths
    const spawned = [];
    const opened = [];
    let quitCalls = 0;
    const winLauncher = createDesktopInstallerLauncher({
      platform: 'win32',
      spawnExe: (p) => spawned.push(p),
      openPath: async (p) => {
        opened.push(p);
        return '';
      },
      quitApp: () => {
        quitCalls += 1;
      },
    });
    await winLauncher('C:\\updates\\setup.exe');
    assert.deepEqual(spawned, ['C:\\updates\\setup.exe']);
    assert.equal(quitCalls, 1);
    await winLauncher('C:\\updates\\archive.zip');
    assert.deepEqual(opened, ['C:\\updates\\archive.zip']);
    assert.equal(quitCalls, 2);

    const macLauncher = createDesktopInstallerLauncher({
      platform: 'darwin',
      spawnExe: (p) => spawned.push(p),
      openPath: async (p) => {
        opened.push(p);
        return '';
      },
      quitApp: () => {
        quitCalls += 1;
      },
    });
    await macLauncher('/tmp/update.zip');
    assert.deepEqual(opened, ['C:\\updates\\archive.zip', '/tmp/update.zip']);
    assert.equal(quitCalls, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
