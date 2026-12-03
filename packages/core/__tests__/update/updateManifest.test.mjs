import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_UPDATE_ORIGIN,
  UPDATE_MANIFEST_SCHEMA_VERSION,
  UPDATE_PLATFORM_KEYS,
  collectPendingReleases,
  compareSemver,
  computeAndroidVersionCode,
  evaluateUpdateManifest,
  formatCombinedReleaseNotes,
  isTrustedDownloadUrl,
  isValidSemver,
  parseBilingualReleaseNotes,
  parseSemver,
  parseUpdateManifest,
  selectReleaseNotes,
} from '../../dist/index.js';

const VALID_SHA = 'a'.repeat(64);
const GH_WIN_URL =
  'https://github.com/heyhongbro/hermes-flux/releases/download/v0.2.0/Hermes-Flux-0.2.0-win-x64-setup.exe';
const GH_APK_URL =
  'https://github.com/heyhongbro/hermes-flux/releases/download/v0.2.0/Hermes-Flux-0.2.0-release.apk';

test('parseSemver & isValidSemver handle valid, prerelease, build metadata and invalid inputs', () => {
  assert.deepEqual(parseSemver('v1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [] });
  assert.deepEqual(parseSemver('0.2.0-beta.1+build.9'), {
    major: 0,
    minor: 2,
    patch: 0,
    prerelease: ['beta', 1],
  });
  assert.equal(isValidSemver('0.1.0'), true);
  assert.equal(DEFAULT_UPDATE_ORIGIN, 'https://www.hermesflux.com');
  assert.equal(parseSemver('01.2.3'), null);
  assert.equal(parseSemver('1.2'), null);
  assert.equal(parseSemver(''), null);
  assert.equal(isValidSemver('not-a-version'), false);
});

test('compareSemver follows SemVer 2.0 precedence rules', () => {
  assert.equal(compareSemver('0.2.0', '0.1.0'), 1);
  assert.equal(compareSemver('0.1.0', '0.2.0'), -1);
  assert.equal(compareSemver('v0.2.0', '0.2.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.0-alpha.1'), 1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10'), -1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareSemver('invalid', 'invalid'), 0);
  assert.equal(compareSemver('invalid', '0.1.0'), -1);
  assert.equal(compareSemver('0.1.0', 'invalid'), 1);
});

test('computeAndroidVersionCode produces monotonic codes and rejects out-of-range versions', () => {
  assert.equal(computeAndroidVersionCode('0.1.0'), 100);
  assert.equal(computeAndroidVersionCode('v0.2.5'), 205);
  assert.equal(computeAndroidVersionCode('1.2.3'), 10203);
  assert.equal(computeAndroidVersionCode('0.0.0'), null);
  assert.equal(computeAndroidVersionCode('1.100.0'), null);
  assert.equal(computeAndroidVersionCode('1.0.100'), null);
  assert.equal(computeAndroidVersionCode('bad'), null);
});

test('isTrustedDownloadUrl enforces HTTPS, no credentials, and trusted hosts', () => {
  assert.equal(isTrustedDownloadUrl(GH_WIN_URL), true);
  assert.equal(
    isTrustedDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/foo.exe'),
    true,
  );
  assert.equal(
    isTrustedDownloadUrl('https://release-assets.githubusercontent.com/assets/foo.zip'),
    true,
  );
  assert.equal(
    isTrustedDownloadUrl('https://flux.example.com/updates/stable/manifest.json', [
      'https://flux.example.com',
      'http://insecure.example.com',
      'not-a-url',
    ]),
    true,
  );

  assert.equal(isTrustedDownloadUrl('http://github.com/heyhongbro/hermes-flux/releases/latest'), false);
  assert.equal(isTrustedDownloadUrl('https://user:pass@github.com/heyhongbro/hermes-flux/releases/x'), false);
  assert.equal(isTrustedDownloadUrl('https://github.com/evil/repo/releases/download/v1.0.0/a.exe'), false);
  assert.equal(isTrustedDownloadUrl('https://evil.example.com/a.exe', ['https://flux.example.com']), false);
  assert.equal(isTrustedDownloadUrl('not-a-url'), false);
});

test('parseBilingualReleaseNotes & selectReleaseNotes handle bilingual and monolingual markdown', () => {
  const bilingual = parseBilingualReleaseNotes(
    '## 中文\n- 新增自动更新\n\n## English\n- Added auto update',
  );
  assert.deepEqual(bilingual, {
    zh: '- 新增自动更新',
    en: '- Added auto update',
  });
  assert.equal(selectReleaseNotes(bilingual, 'zh'), '- 新增自动更新');
  assert.equal(selectReleaseNotes(bilingual, 'en'), '- Added auto update');

  const mono = parseBilingualReleaseNotes('- Bug fixes');
  assert.deepEqual(mono, { zh: '- Bug fixes', en: '- Bug fixes' });

  assert.equal(selectReleaseNotes({ zh: '仅中文' }, 'en'), '仅中文');
  assert.equal(selectReleaseNotes({}, 'zh'), '');
  assert.deepEqual(parseBilingualReleaseNotes('   '), {});
});

test('parseUpdateManifest validates structure and drops untrusted or malformed platform entries', () => {
  const raw = {
    schemaVersion: UPDATE_MANIFEST_SCHEMA_VERSION,
    channel: 'stable',
    latestVersion: 'v0.3.0',
    minSupportedVersion: '0.1.0',
    publishedAt: '2026-12-03T08:00:00Z',
    platforms: {
      'win-x64-nsis': {
        file: 'Hermes-Flux-0.3.0-win-x64-setup.exe',
        url: GH_WIN_URL,
        sha256: VALID_SHA.toUpperCase(),
        size: 102400,
        mirrors: ['https://flux.example.com/dl/a.exe', 'https://evil.example.com/a.exe'],
      },
      'android-apk': {
        file: '../escape.apk',
        url: GH_APK_URL,
        sha256: VALID_SHA,
        size: 50000,
      },
      'mac-arm64-dmg': {
        file: 'Hermes-Flux-0.3.0-mac-arm64.dmg',
        url: 'https://evil.example.com/bad.dmg',
        sha256: VALID_SHA,
        size: 50000,
      },
      'unknown-platform': {
        file: 'foo.bin',
        url: GH_WIN_URL,
        sha256: VALID_SHA,
        size: 100,
      },
    },
    releases: [
      { version: '0.2.0', date: '2026-11-20', notes: { zh: '修复问题', en: 'Fixed bugs' } },
      { version: '0.3.0', date: '2026-12-03', notes: { zh: '自动更新', en: 'Auto update' } },
      { version: '0.1.0', date: '2026-11-01', notes: { zh: '首个版本', en: 'Initial release' } },
      { version: 'bad', date: '2026-01-01', notes: { zh: 'bad' } },
    ],
  };

  const parsed = parseUpdateManifest(raw, ['https://flux.example.com']);
  assert.ok(parsed);
  assert.equal(parsed.latestVersion, '0.3.0');
  assert.equal(parsed.platforms['win-x64-nsis']?.sha256, VALID_SHA);
  assert.deepEqual(parsed.platforms['win-x64-nsis']?.mirrors, ['https://flux.example.com/dl/a.exe']);
  assert.equal(parsed.platforms['android-apk'], undefined);
  assert.equal(parsed.platforms['mac-arm64-dmg'], undefined);
  assert.equal(parsed.releases.length, 3);

  assert.equal(parseUpdateManifest(null), null);
  assert.equal(parseUpdateManifest({ ...raw, schemaVersion: 99 }), null);
  assert.equal(parseUpdateManifest({ ...raw, channel: 'nightly' }), null);
  assert.equal(parseUpdateManifest({ ...raw, latestVersion: 'invalid' }), null);
  assert.equal(UPDATE_PLATFORM_KEYS.length, 10);
});

test('evaluateUpdateManifest aggregates multi-version changelog, forceUpdate, and Android versionCode', () => {
  const manifest = parseUpdateManifest({
    schemaVersion: 1,
    channel: 'stable',
    latestVersion: '0.3.0',
    minSupportedVersion: '0.2.0',
    publishedAt: '2026-12-03T08:00:00Z',
    platforms: {
      'win-x64-nsis': {
        file: 'Hermes-Flux-0.3.0-win-x64-setup.exe',
        url: GH_WIN_URL,
        sha256: VALID_SHA,
        size: 102400,
      },
      'android-apk': {
        file: 'Hermes-Flux-0.3.0-release.apk',
        url: GH_APK_URL,
        sha256: VALID_SHA,
        size: 50000,
        versionCode: 300,
      },
    },
    releases: [
      { version: '0.2.0', date: '2026-11-20', notes: { zh: '修复 A', en: 'Fix A' } },
      { version: '0.3.0', date: '2026-12-03', notes: { zh: '特性 B', en: 'Feature B' } },
      { version: '0.1.0', date: '2026-11-01', notes: { zh: '初版', en: 'Init' } },
    ],
  });
  assert.ok(manifest);

  const pending = collectPendingReleases(manifest, '0.1.0');
  assert.deepEqual(
    pending.map((r) => r.version),
    ['0.3.0', '0.2.0'],
  );

  const evalOld = evaluateUpdateManifest({
    manifest,
    currentVersion: '0.1.0',
    platform: 'win-x64-nsis',
    locale: 'zh',
  });
  assert.equal(evalOld.hasUpdate, true);
  assert.equal(evalOld.forceUpdate, true);
  assert.equal(evalOld.pendingReleases.length, 2);
  assert.match(evalOld.combinedNotesMarkdown, /## v0\.3\.0 \(2026-12-03\)/);
  assert.match(evalOld.combinedNotesMarkdown, /特性 B/);
  assert.match(evalOld.combinedNotesMarkdown, /## v0\.2\.0 \(2026-11-20\)/);
  assert.match(evalOld.combinedNotesMarkdown, /修复 A/);

  const evalCurrent = evaluateUpdateManifest({
    manifest,
    currentVersion: '0.3.0',
    platform: 'win-x64-nsis',
    locale: 'en',
  });
  assert.equal(evalCurrent.hasUpdate, false);
  assert.equal(evalCurrent.forceUpdate, false);
  assert.equal(evalCurrent.combinedNotesMarkdown, '');

  const evalAndroidCodeBump = evaluateUpdateManifest({
    manifest,
    currentVersion: '0.3.0',
    currentVersionCode: 299,
    platform: 'android-apk',
    locale: 'en',
  });
  assert.equal(evalAndroidCodeBump.hasUpdate, true);
  assert.equal(formatCombinedReleaseNotes([], 'en'), '');
});

test('branch coverage: edge cases for semver, URLs, bilingual notes, and manifest sanitization', () => {
  // parseSemver / compareSemver extra branches
  assert.equal(parseSemver(null), null);
  assert.equal(parseSemver('99999999999999999.0.0'), null);
  assert.equal(compareSemver('1.1.0', '1.2.0'), -1);
  assert.equal(compareSemver('1.2.0', '1.1.0'), 1);
  assert.equal(compareSemver('1.0.1', '1.0.2'), -1);
  assert.equal(compareSemver('1.0.2', '1.0.1'), 1);
  assert.equal(compareSemver('1.0.0-alpha.beta', '1.0.0-alpha.1'), 1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha'), 1);
  assert.equal(compareSemver('1.0.0-beta', '1.0.0-alpha'), 1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.1'), 0);
  assert.equal(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.1'), 1);

  // isTrustedDownloadUrl extra branches
  assert.equal(isTrustedDownloadUrl(''), false);
  assert.equal(isTrustedDownloadUrl(null), false);
  assert.equal(isTrustedDownloadUrl('https://user@github.com/heyhongbro/hermes-flux/releases/a'), false);
  assert.equal(
    isTrustedDownloadUrl('https://flux.example.com/a.exe', ['', '  ', 'https://flux.example.com']),
    true,
  );

  // parseBilingualReleaseNotes & selectReleaseNotes extra branches
  assert.deepEqual(parseBilingualReleaseNotes(null), {});
  assert.deepEqual(parseBilingualReleaseNotes('## 简体中文\n中文内容\n## Other\n子段落'), {
    zh: '中文内容\n## Other\n子段落',
  });
  assert.deepEqual(parseBilingualReleaseNotes('## en\nOnly English'), { en: 'Only English' });
  assert.deepEqual(parseBilingualReleaseNotes('## Chinese\n中文'), { zh: '中文' });
  assert.equal(selectReleaseNotes({ en: 'English only' }, 'zh'), 'English only');

  // parseUpdateManifest invalid top-level & nested edge cases
  const base = {
    schemaVersion: 1,
    channel: 'beta',
    latestVersion: '0.2.0',
    minSupportedVersion: '0.1.0',
    publishedAt: '2026-12-03T00:00:00Z',
    platforms: {},
    releases: [],
  };
  assert.equal(parseUpdateManifest({ ...base, minSupportedVersion: 123 }), null);
  assert.equal(parseUpdateManifest({ ...base, minSupportedVersion: 'bad' }), null);
  assert.equal(parseUpdateManifest({ ...base, publishedAt: 123 }), null);
  assert.equal(parseUpdateManifest({ ...base, publishedAt: '  ' }), null);
  assert.equal(parseUpdateManifest({ ...base, platforms: [] }), null);

  const sanitized = parseUpdateManifest(
    {
      ...base,
      platforms: {
        'win-x64-nsis': null,
        'win-x64-portable': { file: 123, url: GH_WIN_URL, sha256: VALID_SHA, size: 10 },
        'mac-arm64-dmg': { file: '   ', url: GH_WIN_URL, sha256: VALID_SHA, size: 10 },
        'mac-arm64-zip': { file: 'a/b.zip', url: GH_WIN_URL, sha256: VALID_SHA, size: 10 },
        'mac-x64-dmg': { file: 'a\\b.dmg', url: GH_WIN_URL, sha256: VALID_SHA, size: 10 },
        'mac-x64-zip': { file: 'a..b.zip', url: 123, sha256: VALID_SHA, size: 10 },
        'linux-x64-tar-gz': { file: 'a.tar.gz', url: GH_WIN_URL, sha256: 123, size: Infinity },
        'android-apk': { file: 'a.apk', url: GH_WIN_URL, sha256: VALID_SHA, size: '10' },
        'linux-x64-appimage': {
          file: 'app.AppImage',
          url: GH_WIN_URL,
          sha256: VALID_SHA,
          size: 100.7,
          versionCode: -1,
          buildNumber: 123,
          altStoreSourceUrl: 'https://evil.example.com/alt.json',
          mirrors: ['https://evil.example.com/m.AppImage'],
        },
        'ios-ipa': {
          file: 'app.ipa',
          url: GH_WIN_URL,
          sha256: VALID_SHA,
          size: 200,
          buildNumber: '200',
          altStoreSourceUrl: 'https://flux.example.com/updates/stable/altstore-source.json',
        },
      },
      releases: [
        null,
        { version: 123, date: '2026-12-03', notes: { zh: 'x' } },
        { version: '0.2.0', date: 123, notes: { zh: 'x' } },
        { version: '0.2.0', date: ' ', notes: { zh: 'x' } },
        { version: '0.2.0', date: '2026-12-03', notes: null },
        { version: '0.2.0', date: '2026-12-03', notes: { zh: 123, en: 456 } },
        { version: '0.2.0', date: '2026-12-03', notes: { zh: ' ', en: ' ' } },
        { version: '0.2.0', date: '2026-12-03', notes: { zh: '仅中文' } },
        { version: '0.2.1', date: '2026-12-04', notes: { en: 'English only' } },
      ],
    },
    ['https://flux.example.com'],
  );
  assert.ok(sanitized);
  assert.equal(sanitized.platforms['linux-x64-appimage']?.size, 100);
  assert.equal(sanitized.platforms['linux-x64-appimage']?.mirrors, undefined);
  assert.equal(sanitized.platforms['ios-ipa']?.buildNumber, '200');
  assert.equal(
    sanitized.platforms['ios-ipa']?.altStoreSourceUrl,
    'https://flux.example.com/updates/stable/altstore-source.json',
  );
  assert.equal(sanitized.releases.length, 2);

  const nonArrayReleases = parseUpdateManifest({ ...base, releases: 'not-array' });
  assert.ok(nonArrayReleases);
  assert.equal(nonArrayReleases.releases.length, 0);

  // formatCombinedReleaseNotes header-only fallback & selectReleaseNotes empty fallback
  assert.equal(
    formatCombinedReleaseNotes([{ version: '0.2.0', date: '2026-12-03', notes: {} }], 'zh'),
    '## v0.2.0 (2026-12-03)',
  );
  assert.equal(selectReleaseNotes({ zh: ' ', en: ' ' }, 'en'), '');
  assert.equal(
    evaluateUpdateManifest({
      manifest: nonArrayReleases,
      currentVersion: '0.2.0',
      platform: 'android-apk',
      locale: 'en',
    }).hasUpdate,
    false,
  );
});
