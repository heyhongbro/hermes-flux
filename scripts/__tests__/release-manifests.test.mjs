import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertReleaseVersionAlignment,
  buildAltStoreSource,
  buildReleaseManifest,
  buildSha256Sums,
  detectArtifactPlatformKey,
  generateReleaseOutputs,
  isPrereleaseTag,
  rewriteElectronUpdaterYml,
  verifyAndroidGradleVersionResolution,
  verifyIosProjectVersionAlignment,
  verifyRepoVersionAlignment,
  REPO_ROOT,
} from '../release/release-manifests.mjs';
import { triggerCloudflareDeployHook } from '../release/trigger-site-deploy.mjs';

test('assertReleaseVersionAlignment verifies tag and workspace versions', () => {
  assert.deepEqual(
    assertReleaseVersionAlignment({
      tag: 'v0.2.0',
      rootVersion: '0.2.0',
      workspaceVersions: { '@hermes-flux/core': '0.2.0', '@hermes-flux/desktop': '0.2.0' },
    }),
    { ok: true, version: '0.2.0', tag: 'v0.2.0' },
  );

  assert.deepEqual(
    assertReleaseVersionAlignment({
      tag: 'v0.2.0-pre.1',
      rootVersion: '0.2.0',
      workspaceVersions: { '@hermes-flux/core': '0.2.0', '@hermes-flux/desktop': '0.2.0' },
    }),
    { ok: true, version: '0.2.0', tag: 'v0.2.0-pre.1' },
  );
  assert.equal(isPrereleaseTag('v0.2.0-pre.1'), true);
  assert.equal(isPrereleaseTag('v0.2.0-rc.2'), true);
  assert.equal(isPrereleaseTag('v0.2.0'), false);

  assert.throws(() => assertReleaseVersionAlignment({ tag: 'v0.2.1', rootVersion: '0.2.0' }), /不一致/);
  assert.throws(
    () =>
      assertReleaseVersionAlignment({
        tag: 'v0.2.0',
        rootVersion: '0.2.0',
        workspaceVersions: { '@hermes-flux/mobile': '0.1.0' },
      }),
    /工作区包/,
  );
  assert.throws(() => assertReleaseVersionAlignment({ rootVersion: 'bad' }), /非法/);
});

test('detectArtifactPlatformKey maps all supported platform packages and skips metadata files', () => {
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-win-x64-setup.exe'), 'win-x64-nsis');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-win-x64-portable.exe'), 'win-x64-portable');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-mac-arm64.dmg'), 'mac-arm64-dmg');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-mac-arm64.zip'), 'mac-arm64-zip');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-mac-x64.dmg'), 'mac-x64-dmg');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-mac-x64.zip'), 'mac-x64-zip');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-linux-x86_64.AppImage'), 'linux-x64-appimage');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-linux-x64.tar.gz'), 'linux-x64-tar-gz');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-release.apk'), 'android-apk');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-ios-unsigned.ipa'), 'ios-ipa');
  assert.equal(detectArtifactPlatformKey('Hermes-Flux-0.2.0-win-x64-setup.exe.blockmap'), null);
  assert.equal(detectArtifactPlatformKey('latest.yml'), null);
});

test('rewriteElectronUpdaterYml converts relative asset paths into absolute GitHub Releases URLs', () => {
  const raw = [
    'version: 0.2.0',
    'files:',
    '  - url: Hermes-Flux-0.2.0-mac-arm64.zip',
    '    sha512: abc',
    '    size: 100',
    '  - url: Hermes-Flux-0.2.0-mac-x64.zip',
    '    sha512: def',
    '    size: 101',
    'path: Hermes-Flux-0.2.0-mac-arm64.zip',
    'releaseDate: "2026-12-03T00:00:00.000Z"',
  ].join('\n');

  const base = 'https://github.com/heyhongbro/hermes-flux/releases/download/v0.2.0';
  const out = rewriteElectronUpdaterYml(raw, base);
  assert.match(out, /url: https:\/\/github\.com\/heyhongbro\/hermes-flux\/releases\/download\/v0\.2\.0\/Hermes-Flux-0\.2\.0-mac-arm64\.zip/);
  assert.match(out, /url: https:\/\/github\.com\/heyhongbro\/hermes-flux\/releases\/download\/v0\.2\.0\/Hermes-Flux-0\.2\.0-mac-x64\.zip/);
  assert.match(out, /path: https:\/\/github\.com\/heyhongbro\/hermes-flux\/releases\/download\/v0\.2\.0\/Hermes-Flux-0\.2\.0-mac-arm64\.zip/);
  assert.equal(rewriteElectronUpdaterYml('  - url: https://already.abs/a.zip', base), '  - url: https://already.abs/a.zip');
});

test('buildReleaseManifest, buildAltStoreSource, buildSha256Sums & generateReleaseOutputs produce valid outputs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-rel-test-'));
  try {
    const stagingDir = path.join(tmpDir, 'staging');
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(stagingDir, { recursive: true });

    fs.writeFileSync(path.join(stagingDir, 'Hermes-Flux-0.2.0-win-x64-setup.exe'), 'win-bin');
    fs.writeFileSync(path.join(stagingDir, 'Hermes-Flux-0.2.0-release.apk'), 'apk-bin');
    fs.writeFileSync(path.join(stagingDir, 'Hermes-Flux-0.2.0-ios-unsigned.ipa'), 'ipa-bin');
    fs.writeFileSync(
      path.join(stagingDir, 'latest.yml'),
      'version: 0.2.0\npath: Hermes-Flux-0.2.0-win-x64-setup.exe\nfiles:\n  - url: Hermes-Flux-0.2.0-win-x64-setup.exe\n',
    );

    const previousManifest = {
      releases: [{ version: '0.1.0', date: '2026-11-01', notes: { zh: '初版', en: 'Initial' } }],
    };
    const previousAltStore = {
      apps: [{ versions: [{ version: '0.1.0', buildVersion: '100', date: '2026-11-01', downloadURL: 'https://example.com/1.ipa', size: 1 }] }],
    };

    const res = generateReleaseOutputs({
      stagingDir,
      outDir,
      version: '0.2.0',
      updateOrigin: 'https://flux.example.com',
      notesMarkdown: '## 中文\n- 自动更新\n\n## English\n- Auto update',
      previousManifest,
      previousAltStoreSource: previousAltStore,
      publishedAt: '2026-12-03T10:00:00Z',
    });

    assert.equal(res.artifactCount, 3);
    assert.deepEqual(res.rewrittenYmlFiles, ['latest.yml']);
    assert.equal(res.manifest.latestVersion, '0.2.0');
    assert.equal(res.manifest.platforms['android-apk'].versionCode, 200);
    assert.equal(
      res.manifest.platforms['ios-ipa'].altStoreSourceUrl,
      'https://flux.example.com/updates/stable/altstore-source.json',
    );
    assert.deepEqual(
      res.manifest.releases.map((r) => r.version),
      ['0.2.0', '0.1.0'],
    );

    const altStore = JSON.parse(fs.readFileSync(res.altStorePath, 'utf8'));
    assert.equal(altStore.apps[0].versions.length, 2);
    assert.equal(altStore.apps[0].versions[0].version, '0.2.0');

    const shaText = fs.readFileSync(res.shaSumsPath, 'utf8');
    assert.match(shaText, /Hermes-Flux-0\.2\.0-win-x64-setup\.exe/);

    const directManifest = buildReleaseManifest({ version: '0.2.0', artifacts: [] });
    assert.equal(directManifest.releases[0].notes.en, 'Release v0.2.0');
    const directAlt = buildAltStoreSource({ version: '0.2.0', downloadURL: 'https://x/a.ipa', size: 10 });
    assert.equal(directAlt.apps[0].versions[0].buildVersion, '200');
    assert.equal(buildSha256Sums([]), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('triggerCloudflareDeployHook skips when unset, validates https, and retries transient errors', async () => {
  const skipped = await triggerCloudflareDeployHook({ hookUrl: '' });
  assert.equal(skipped.skipped, true);

  await assert.rejects(() => triggerCloudflareDeployHook({ hookUrl: 'http://insecure.example/hook' }), /https/);
  await assert.rejects(() => triggerCloudflareDeployHook({ hookUrl: 'bad-url' }), /valid URL/);

  let calls = 0;
  const ok = await triggerCloudflareDeployHook({
    hookUrl: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test',
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return { ok: false, status: 502 };
      return { ok: true, status: 200 };
    },
  });
  assert.equal(ok.triggered, true);
  assert.equal(ok.attempts, 2);
});

test('generateReleaseOutputs recursively collects nested Windows artifacts under app-win/ and app-win-portable/', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-release-nested-'));
  try {
    const stagingDir = path.join(tmpDir, 'staging');
    const outDir = path.join(tmpDir, 'meta');
    fs.mkdirSync(path.join(stagingDir, 'app-win'), { recursive: true });
    fs.mkdirSync(path.join(stagingDir, 'app-win-portable'), { recursive: true });

    fs.writeFileSync(path.join(stagingDir, 'app-win', 'Hermes-Flux-0.1.0-win-x64-setup.exe'), 'setup-exe');
    fs.writeFileSync(
      path.join(stagingDir, 'app-win', 'latest.yml'),
      'version: 0.1.0\nfiles:\n  - url: Hermes-Flux-0.1.0-win-x64-setup.exe\npath: Hermes-Flux-0.1.0-win-x64-setup.exe\n',
    );
    fs.writeFileSync(
      path.join(stagingDir, 'app-win-portable', 'Hermes-Flux-0.1.0-win-x64-portable.exe'),
      'portable-exe',
    );
    fs.writeFileSync(path.join(stagingDir, 'Hermes-Flux-0.1.0-release.apk'), 'apk');

    const result = generateReleaseOutputs({
      stagingDir,
      outDir,
      version: '0.1.0',
      repo: 'heyhongbro/hermes-flux',
      updateOrigin: 'https://www.hermesflux.com',
      publishedAt: '2026-12-07T12:00:00.000Z',
    });

    assert.equal(result.artifactCount, 3);
    assert.ok(result.manifest.platforms['win-x64-nsis']);
    assert.ok(result.manifest.platforms['win-x64-portable']);
    assert.ok(result.manifest.platforms['android-apk']);
    assert.ok(result.rewrittenYmlFiles.includes('latest.yml'));

    const latestYml = fs.readFileSync(path.join(outDir, 'latest.yml'), 'utf8');
    assert.match(latestYml, /https:\/\/github\.com\/heyhongbro\/hermes-flux\/releases\/download\/v0\.1\.0\/Hermes-Flux-0\.1\.0-win-x64-setup\.exe/);

    const shaSums = fs.readFileSync(result.shaSumsPath, 'utf8');
    assert.match(shaSums, /Hermes-Flux-0\.1\.0-win-x64-setup\.exe/);
    assert.match(shaSums, /Hermes-Flux-0\.1\.0-win-x64-portable\.exe/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('verifyRepoVersionAlignment checks Android build.gradle path and iOS project.pbxproj alignment', () => {
  const realRootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const realRes = verifyRepoVersionAlignment({ repoRoot: REPO_ROOT });
  assert.equal(realRes.version, realRootPkg.version);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-ver-align-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'packages/mobile/android/app'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'packages/mobile/ios/App/App.xcodeproj'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'package.json'), JSON.stringify({ version: '0.2.0' }));
    fs.writeFileSync(
      path.join(tmpRoot, 'packages/mobile/android/app/build.gradle'),
      "def resolveMonorepoAppVersion() {\n  def rootPkgFile = rootProject.file('../../../../package.json')\n}\n",
    );
    assert.throws(
      () => verifyAndroidGradleVersionResolution({ repoRoot: tmpRoot, expectedVersion: '0.2.0' }),
      /路径解析失败/,
    );

    fs.writeFileSync(
      path.join(tmpRoot, 'packages/mobile/android/app/build.gradle'),
      "def resolveMonorepoAppVersion() {\n  def rootPkgFile = rootProject.file('../../../package.json')\n}\n",
    );
    verifyAndroidGradleVersionResolution({ repoRoot: tmpRoot, expectedVersion: '0.2.0' });

    fs.writeFileSync(
      path.join(tmpRoot, 'packages/mobile/ios/App/App.xcodeproj/project.pbxproj'),
      'MARKETING_VERSION = 0.1.0;\nCURRENT_PROJECT_VERSION = 1;\n',
    );
    assert.throws(
      () => verifyIosProjectVersionAlignment({ repoRoot: tmpRoot, expectedVersion: '0.2.0' }),
      /MARKETING_VERSION/,
    );

    fs.writeFileSync(
      path.join(tmpRoot, 'packages/mobile/ios/App/App.xcodeproj/project.pbxproj'),
      'MARKETING_VERSION = 0.2.0;\nCURRENT_PROJECT_VERSION = 200;\n',
    );
    verifyIosProjectVersionAlignment({ repoRoot: tmpRoot, expectedVersion: '0.2.0' });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
