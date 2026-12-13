#!/usr/bin/env node
/**
 * Hermes Flux 发布清单、electron-updater yml 链接重写与 AltStore 源生成器。
 *
 * 【设计意图 (Why)】
 *   1. 在发布阶段一次性产出 `manifest.json`、`altstore-source.json`、`SHA256SUMS.txt`；
 *   2. 将 `electron-builder` 生成的 `latest*.yml` 中的相对文件名重写为带具体版本号的
 *      GitHub Releases 绝对 HTTPS 链接，避免双跳 302 导致 Range 差量更新失败或旧版 404；
 *   3. 在 CI 最初阶段校验 Git Tag 与根/各子包 `package.json` 版本号严格一致。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '../..');
export const DEFAULT_RELEASE_REPO = 'heyhongbro/hermes-flux';

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const PRERELEASE_TAG_RE = /^v\d+\.\d+\.\d+-(pre|rc|alpha|beta)\.[0-9A-Za-z.-]+$/i;

/** 判断 Git Tag 是否为测试预发布通道（-pre.* / -rc.* / -alpha.* / -beta.*）。 */
export function isPrereleaseTag(tag) {
  return PRERELEASE_TAG_RE.test(String(tag || '').trim());
}

/** 校验发布 tag 与 monorepo 各 package.json 版本号严格一致。 */
export function assertReleaseVersionAlignment({
  tag,
  rootVersion,
  workspaceVersions = {},
}) {
  const cleanRoot = String(rootVersion || '').trim().replace(/^v/, '');
  if (!SEMVER_RE.test(cleanRoot)) {
    throw new Error(`根 package.json 版本号非法: "${rootVersion}"`);
  }

  let resolvedTag = `v${cleanRoot}`;
  if (tag !== undefined && tag !== null && String(tag).trim() !== '') {
    const cleanTag = String(tag).trim();
    const expectedTag = `v${cleanRoot}`;
    const matchesPreTag = isPrereleaseTag(cleanTag) && cleanTag.startsWith(`${expectedTag}-`);
    if (cleanTag !== expectedTag && !matchesPreTag) {
      throw new Error(`发布 Tag (${cleanTag}) 与根 package.json 版本 (${expectedTag}) 不一致`);
    }
    resolvedTag = cleanTag;
  }

  for (const [pkgName, pkgVersion] of Object.entries(workspaceVersions)) {
    const cleanPkg = String(pkgVersion || '').trim().replace(/^v/, '');
    if (cleanPkg !== cleanRoot) {
      throw new Error(`工作区包 ${pkgName} 版本 (${cleanPkg}) 与根版本 (${cleanRoot}) 不一致`);
    }
  }

  return { ok: true, version: cleanRoot, tag: resolvedTag };
}

/** 校验 Android build.gradle 能从 rootProject（packages/mobile/android）真实解析到根版本号。 */
export function verifyAndroidGradleVersionResolution({ repoRoot = REPO_ROOT, expectedVersion }) {
  const androidRoot = path.join(repoRoot, 'packages/mobile/android');
  const gradlePath = path.join(androidRoot, 'app/build.gradle');
  if (!fs.existsSync(gradlePath)) return;

  const content = fs.readFileSync(gradlePath, 'utf8');
  const fnMatch = /def\s+resolveMonorepoAppVersion\s*\(\s*\)\s*\{([\s\S]*?)\n\}/.exec(content);
  if (!fnMatch) {
    throw new Error('packages/mobile/android/app/build.gradle 缺少 resolveMonorepoAppVersion()');
  }

  const fnBody = fnMatch[1];
  const fileRefs = [...fnBody.matchAll(/rootProject\.file\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  if (fileRefs.length === 0) {
    throw new Error('packages/mobile/android/app/build.gradle 未声明 rootProject.file(...) 版本源');
  }

  const resolvedPkg = fileRefs
    .map((rel) => path.resolve(androidRoot, rel))
    .find((candidate) => fs.existsSync(candidate));
  if (!resolvedPkg) {
    throw new Error(
      `Android build.gradle 版本路径解析失败（rootProject=${androidRoot}，尝试路径: ${fileRefs.join(', ')}）`,
    );
  }

  const parsed = JSON.parse(fs.readFileSync(resolvedPkg, 'utf8'));
  const resolvedVersion = String(parsed?.version || '').trim().replace(/^v/, '');
  if (resolvedVersion !== expectedVersion) {
    throw new Error(
      `Android build.gradle 解析到的版本 (${resolvedVersion}) 与根版本 (${expectedVersion}) 不一致`,
    );
  }
}

/** 校验 iOS Xcode 工程文件中的 MARKETING_VERSION 与 CURRENT_PROJECT_VERSION 对齐。 */
export function verifyIosProjectVersionAlignment({ repoRoot = REPO_ROOT, expectedVersion }) {
  const pbxprojPath = path.join(repoRoot, 'packages/mobile/ios/App/App.xcodeproj/project.pbxproj');
  if (!fs.existsSync(pbxprojPath)) return;

  const content = fs.readFileSync(pbxprojPath, 'utf8');
  const marketingMatches = [...content.matchAll(/MARKETING_VERSION\s*=\s*([^;]+);/g)].map((m) => m[1].trim());
  const buildMatches = [...content.matchAll(/CURRENT_PROJECT_VERSION\s*=\s*([^;]+);/g)].map((m) => m[1].trim());

  if (marketingMatches.length === 0 || buildMatches.length === 0) {
    throw new Error('iOS project.pbxproj 缺少 MARKETING_VERSION 或 CURRENT_PROJECT_VERSION');
  }

  for (const mv of marketingMatches) {
    if (mv !== expectedVersion) {
      throw new Error(`iOS project.pbxproj MARKETING_VERSION (${mv}) 与根版本 (${expectedVersion}) 不一致`);
    }
  }

  const expectedBuildCode = String(computeNumericBuildCode(expectedVersion));
  for (const bv of buildMatches) {
    if (bv !== expectedBuildCode) {
      throw new Error(
        `iOS project.pbxproj CURRENT_PROJECT_VERSION (${bv}) 与期望构建号 (${expectedBuildCode}) 不一致`,
      );
    }
  }
}

/** 从仓库读取根与所有 workspace package.json 并执行版本一致性校验。 */
export function verifyRepoVersionAlignment({ repoRoot = REPO_ROOT, tag = '' } = {}) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const workspacePackages = ['core', 'ui', 'desktop', 'mobile'];
  const workspaceVersions = {};
  for (const pkg of workspacePackages) {
    const pkgPath = path.join(repoRoot, 'packages', pkg, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      workspaceVersions[parsed.name || pkg] = parsed.version;
    }
  }
  const result = assertReleaseVersionAlignment({
    tag,
    rootVersion: rootPkg.version,
    workspaceVersions,
  });
  verifyAndroidGradleVersionResolution({ repoRoot, expectedVersion: result.version });
  verifyIosProjectVersionAlignment({ repoRoot, expectedVersion: result.version });
  return result;
}

/** 计算 SemVer 对应的单调 Android/iOS 数字构建号。 */
export function computeNumericBuildCode(version) {
  const clean = String(version || '').trim().replace(/^v/, '');
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(clean);
  if (!m) return 1;
  const major = Number.parseInt(m[1], 10);
  const minor = Number.parseInt(m[2], 10);
  const patch = Number.parseInt(m[3], 10);
  return Math.max(1, major * 10000 + minor * 100 + patch);
}

/** 将产物文件名映射到统一 `UpdatePlatformKey`（不匹配则返回 null，如 .blockmap / latest*.yml）。 */
export function detectArtifactPlatformKey(filename) {
  const name = path.basename(String(filename || '').trim());
  const lower = name.toLowerCase();
  if (!name || lower.endsWith('.blockmap') || lower.endsWith('.yml') || lower.endsWith('.yaml')) {
    return null;
  }
  if (lower.endsWith('-win-x64-setup.exe')) return 'win-x64-nsis';
  if (lower.endsWith('-win-x64-portable.exe')) return 'win-x64-portable';
  if (lower.endsWith('-mac-arm64.dmg')) return 'mac-arm64-dmg';
  if (lower.endsWith('-mac-arm64.zip')) return 'mac-arm64-zip';
  if (lower.endsWith('-mac-x64.dmg')) return 'mac-x64-dmg';
  if (lower.endsWith('-mac-x64.zip')) return 'mac-x64-zip';
  if (lower.endsWith('.appimage') && lower.includes('linux')) return 'linux-x64-appimage';
  if (lower.endsWith('.tar.gz') && lower.includes('linux')) return 'linux-x64-tar-gz';
  if (lower.endsWith('-release.apk') || lower.endsWith('-android.apk')) return 'android-apk';
  if (lower.endsWith('.ipa')) return 'ios-ipa';
  return null;
}

/**
 * 将 `latest*.yml` 中的相对 `url:` / `path:` 重写为带具体版本号的 GitHub Releases 绝对 HTTPS 链接。
 */
export function rewriteElectronUpdaterYml(ymlContent, githubDownloadBaseUrl) {
  const base = String(githubDownloadBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base || typeof ymlContent !== 'string') return String(ymlContent || '');

  return ymlContent
    .split(/\r?\n/)
    .map((line) => {
      const m = /^(\s*(?:-\s*)?(?:url|path)\s*:\s*)(.+?)\s*$/.exec(line);
      if (!m) return line;
      const prefix = m[1];
      const rawValue = m[2].trim();
      const unquoted = rawValue.replace(/^['"]|['"]$/g, '');
      if (!unquoted || /^https?:\/\//i.test(unquoted)) {
        return line;
      }
      const cleanFile = path.posix.basename(unquoted).replace(/\s+/g, '.');
      return `${prefix}${base}/${cleanFile}`;
    })
    .join('\n');
}

/** 解析双语 Release Notes Markdown（支持 `## 中文` / `## English` 分段）。 */
export function parseBilingualNotes(markdown) {
  if (typeof markdown !== 'string') return {};
  const trimmed = markdown.trim();
  if (!trimmed) return {};

  const zhLines = [];
  const enLines = [];
  let active = null;
  let foundHeading = false;

  for (const line of trimmed.split(/\r?\n/)) {
    const m = /^##\s+(.+?)\s*$/i.exec(line);
    if (m) {
      const heading = m[1].trim().toLowerCase();
      if (heading === '中文' || heading === 'zh' || heading === '简体中文' || heading === 'chinese') {
        active = 'zh';
        foundHeading = true;
        continue;
      }
      if (heading === 'english' || heading === 'en') {
        active = 'en';
        foundHeading = true;
        continue;
      }
    }
    if (active === 'zh') zhLines.push(line);
    else if (active === 'en') enLines.push(line);
  }

  if (!foundHeading) return { zh: trimmed, en: trimmed };
  const zh = zhLines.join('\n').trim();
  const en = enLines.join('\n').trim();
  return {
    ...(zh ? { zh } : {}),
    ...(en ? { en } : {}),
  };
}

function compareDescSemver(a, b) {
  const pa = SEMVER_RE.exec(String(a || '').replace(/^v/, ''));
  const pb = SEMVER_RE.exec(String(b || '').replace(/^v/, ''));
  if (!pa || !pb) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const na = Number.parseInt(pa[i], 10);
    const nb = Number.parseInt(pb[i], 10);
    if (na !== nb) return nb - na;
  }
  return 0;
}

/** 构造统一跨端 `manifest.json`（保留并合并历史版本日志，供客户端跨版本拼接）。 */
export function buildReleaseManifest({
  version,
  publishedAt = new Date().toISOString(),
  channel = 'stable',
  minSupportedVersion = '0.1.0',
  repo = DEFAULT_RELEASE_REPO,
  updateOrigin = '',
  artifacts = [],
  notesMarkdown = '',
  previousManifest = null,
  maxHistory = 15,
}) {
  const cleanVersion = String(version || '').trim().replace(/^v/, '');
  const tag = `v${cleanVersion}`;
  const downloadBase = `https://github.com/${repo}/releases/download/${tag}`;
  const cleanOrigin = String(updateOrigin || '').trim().replace(/\/+$/, '');
  const altStoreSourceUrl = cleanOrigin
    ? `${cleanOrigin}/updates/${channel}/altstore-source.json`
    : `${downloadBase}/altstore-source.json`;

  const platforms = {};
  for (const item of artifacts) {
    const key = detectArtifactPlatformKey(item.file);
    if (!key) continue;
    const entry = {
      file: item.file,
      url: `${downloadBase}/${item.file}`,
      sha256: String(item.sha256).toLowerCase(),
      size: item.size,
    };
    if (key === 'android-apk') {
      entry.versionCode = computeNumericBuildCode(cleanVersion);
    } else if (key === 'ios-ipa') {
      entry.buildNumber = String(computeNumericBuildCode(cleanVersion));
      entry.altStoreSourceUrl = altStoreSourceUrl;
    }
    platforms[key] = entry;
  }

  const parsedNotes = parseBilingualNotes(notesMarkdown);
  const currentReleaseEntry = {
    version: cleanVersion,
    date: publishedAt.slice(0, 10),
    notes:
      parsedNotes.zh || parsedNotes.en
        ? parsedNotes
        : { zh: `发布 v${cleanVersion}`, en: `Release v${cleanVersion}` },
  };

  const mergedByVersion = new Map();
  if (Array.isArray(previousManifest?.releases)) {
    for (const prev of previousManifest.releases) {
      if (prev && typeof prev.version === 'string' && SEMVER_RE.test(prev.version)) {
        mergedByVersion.set(prev.version.replace(/^v/, ''), prev);
      }
    }
  }
  mergedByVersion.set(cleanVersion, currentReleaseEntry);

  const releases = Array.from(mergedByVersion.values())
    .sort((a, b) => compareDescSemver(a.version, b.version))
    .slice(0, maxHistory);

  return {
    schemaVersion: 1,
    channel,
    latestVersion: cleanVersion,
    minSupportedVersion: String(minSupportedVersion || '0.1.0').trim().replace(/^v/, ''),
    publishedAt,
    platforms,
    releases,
  };
}

/** 构造 AltStore / SideStore Source v2 JSON。 */
export function buildAltStoreSource({
  version,
  publishedAt = new Date().toISOString(),
  versionDescription = '',
  downloadURL,
  size,
  bundleIdentifier = 'com.hermesflux.app',
  minOSVersion = '15.0',
  iconURL = '',
  previousSource = null,
  maxHistory = 15,
}) {
  const cleanVersion = String(version || '').trim().replace(/^v/, '');
  const buildVersion = String(computeNumericBuildCode(cleanVersion));
  const currentEntry = {
    version: cleanVersion,
    buildVersion,
    date: publishedAt,
    localizedDescription: versionDescription || `Hermes Flux v${cleanVersion}`,
    downloadURL,
    size,
    minOSVersion,
  };

  const previousVersions = Array.isArray(previousSource?.apps?.[0]?.versions)
    ? previousSource.apps[0].versions
    : [];
  const byVersion = new Map();
  for (const v of previousVersions) {
    if (v && typeof v.version === 'string') {
      byVersion.set(v.version, v);
    }
  }
  byVersion.set(cleanVersion, currentEntry);
  const versions = Array.from(byVersion.values())
    .sort((a, b) => compareDescSemver(a.version, b.version))
    .slice(0, maxHistory);

  return {
    name: 'Hermes Flux',
    identifier: `${bundleIdentifier}.source`,
    apps: [
      {
        name: 'Hermes Flux',
        bundleIdentifier,
        developerName: 'heyhongbro',
        subtitle: 'The Elegant Universal Workspace for Hermes Agent',
        localizedDescription:
          'Hermes Flux is a native-feeling universal workspace for Hermes Agent across Desktop and Mobile.',
        ...(iconURL ? { iconURL } : {}),
        tintColor: '#6366F1',
        category: 'developer',
        versions,
      },
    ],
  };
}

/** 生成标准 SHA256SUMS.txt 文本。 */
export function buildSha256Sums(artifacts) {
  return [...artifacts]
    .sort((a, b) => a.file.localeCompare(b.file))
    .map((item) => `${String(item.sha256).toLowerCase()}  ${item.file}`)
    .join('\n')
    .concat(artifacts.length > 0 ? '\n' : '');
}

/** 递归扫描暂存目录产物，兼容 upload-artifact@v4 保留的 app-win/ 等子目录。 */
export function collectStagingFiles(rootDir) {
  if (!fs.existsSync(rootDir)) return [];
  const results = [];
  const walk = (dir) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        results.push({ name: entry.name, filePath: fullPath });
      }
    }
  };
  walk(rootDir);
  return results;
}

/** 扫描暂存目录产物并写出完整发布元数据（manifest.json、altstore-source.json、SHA256SUMS.txt 与重写后的 latest*.yml）。 */
export function generateReleaseOutputs({
  stagingDir,
  outDir,
  version,
  repo = DEFAULT_RELEASE_REPO,
  channel = 'stable',
  minSupportedVersion = '0.1.0',
  updateOrigin = '',
  notesMarkdown = '',
  previousManifest = null,
  previousAltStoreSource = null,
  publishedAt = new Date().toISOString(),
}) {
  const cleanVersion = String(version || '').trim().replace(/^v/, '');
  const tag = `v${cleanVersion}`;
  const downloadBase = `https://github.com/${repo}/releases/download/${tag}`;

  fs.mkdirSync(outDir, { recursive: true });
  const entries = collectStagingFiles(stagingDir);

  const artifacts = [];
  const rewrittenYmlFiles = [];

  for (const entry of entries) {
    const srcPath = entry.filePath;
    if (/^latest.*\.yml$/i.test(entry.name)) {
      const rawYml = fs.readFileSync(srcPath, 'utf8');
      const rewritten = rewriteElectronUpdaterYml(rawYml, downloadBase);
      fs.writeFileSync(path.join(outDir, entry.name), rewritten, 'utf8');
      rewrittenYmlFiles.push(entry.name);
      continue;
    }

    const buf = fs.readFileSync(srcPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    artifacts.push({
      file: entry.name,
      sha256,
      size: buf.length,
    });
  }

  const manifest = buildReleaseManifest({
    version: cleanVersion,
    publishedAt,
    channel,
    minSupportedVersion,
    repo,
    updateOrigin,
    artifacts,
    notesMarkdown,
    previousManifest,
  });

  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const shaSumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(shaSumsPath, buildSha256Sums(artifacts), 'utf8');

  let altStorePath = '';
  const iosArtifact = manifest.platforms['ios-ipa'];
  if (iosArtifact) {
    const cleanOrigin = String(updateOrigin || '').trim().replace(/\/+$/, '');
    const latestNotes = manifest.releases[0]?.notes;
    const altStore = buildAltStoreSource({
      version: cleanVersion,
      publishedAt,
      versionDescription: latestNotes?.en || latestNotes?.zh || `Hermes Flux v${cleanVersion}`,
      downloadURL: iosArtifact.url,
      size: iosArtifact.size,
      iconURL: cleanOrigin ? `${cleanOrigin}/favicon.png` : '',
      previousSource: previousAltStoreSource,
    });
    altStorePath = path.join(outDir, 'altstore-source.json');
    fs.writeFileSync(altStorePath, `${JSON.stringify(altStore, null, 2)}\n`, 'utf8');
  }

  return {
    manifest,
    manifestPath,
    shaSumsPath,
    altStorePath,
    rewrittenYmlFiles,
    artifactCount: artifacts.length,
  };
}

function readOptionalJson(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    // gate-degrade: 历史清单文件损坏或不可读时回落为无历史记录
  } catch {
    return null;
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (const arg of argv) {
    if (arg === '--verify-version-only') {
      opts.verifyOnly = true;
    } else if (arg.startsWith('--tag=')) {
      opts.tag = arg.slice('--tag='.length).trim();
    } else if (arg.startsWith('--staging-dir=')) {
      opts.stagingDir = arg.slice('--staging-dir='.length).trim();
    } else if (arg.startsWith('--out-dir=')) {
      opts.outDir = arg.slice('--out-dir='.length).trim();
    } else if (arg.startsWith('--repo=')) {
      opts.repo = arg.slice('--repo='.length).trim();
    } else if (arg.startsWith('--update-origin=')) {
      opts.updateOrigin = arg.slice('--update-origin='.length).trim();
    } else if (arg.startsWith('--min-supported=')) {
      opts.minSupportedVersion = arg.slice('--min-supported='.length).trim();
    } else if (arg.startsWith('--notes-file=')) {
      opts.notesFile = arg.slice('--notes-file='.length).trim();
    } else if (arg.startsWith('--previous-manifest=')) {
      opts.previousManifest = arg.slice('--previous-manifest='.length).trim();
    } else if (arg.startsWith('--previous-altstore=')) {
      opts.previousAltstore = arg.slice('--previous-altstore='.length).trim();
    }
  }
  return opts;
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  if (!fs.existsSync(entry)) return false;
  return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
}

if (isMainEntry()) {
  const opts = parseCliArgs(process.argv.slice(2));
  const aligned = verifyRepoVersionAlignment({ repoRoot: REPO_ROOT, tag: opts.tag || '' });
  if (opts.verifyOnly) {
    console.log(`✔ Version alignment verified: ${aligned.tag}`);
    process.exit(0);
  }
  if (!opts.stagingDir || !opts.outDir) {
    console.error('✖ Missing required --staging-dir or --out-dir');
    process.exit(1);
  }
  const notesMarkdown =
    opts.notesFile && fs.existsSync(opts.notesFile) ? fs.readFileSync(opts.notesFile, 'utf8') : '';
  const result = generateReleaseOutputs({
    stagingDir: path.resolve(opts.stagingDir),
    outDir: path.resolve(opts.outDir),
    version: aligned.version,
    repo: opts.repo || DEFAULT_RELEASE_REPO,
    minSupportedVersion: opts.minSupportedVersion || '0.1.0',
    updateOrigin: opts.updateOrigin || '',
    notesMarkdown,
    previousManifest: readOptionalJson(opts.previousManifest),
    previousAltStoreSource: readOptionalJson(opts.previousAltstore),
  });
  console.log(
    `✔ Generated release manifests (${result.artifactCount} artifacts, ${result.rewrittenYmlFiles.length} yml rewritten) -> ${opts.outDir}`,
  );
}
