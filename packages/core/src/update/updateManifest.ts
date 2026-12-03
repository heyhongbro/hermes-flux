/**
 * 跨端更新清单解析、SemVer 比对、信任域名校验与跨版本更新日志聚合。
 *
 * 【约束与规则 (Rules)】
 *   - 纯函数，零 DOM / Node fs / 网络依赖；
 *   - 严禁使用 `any`，所有外部输入必须经严格校验后方可信任；
 *   - 下载链接仅允许 HTTPS 且命中官方/GitHub Releases 白名单。
 */

import type {
  ReleaseHistoryEntry,
  ReleaseNotesLocalized,
  SemverParts,
  UpdateArtifactEntry,
  UpdateChannel,
  UpdateEvaluationResult,
  UpdateLocale,
  UpdateManifest,
  UpdatePlatformKey,
} from './types.js';

export const UPDATE_MANIFEST_SCHEMA_VERSION = 1;
export const DEFAULT_TRUSTED_RELEASE_REPO = 'heyhongbro/hermes-flux';
export const DEFAULT_UPDATE_ORIGIN = 'https://www.hermesflux.com';
export const DEFAULT_GITHUB_DOWNLOAD_PREFIX = `https://github.com/${DEFAULT_TRUSTED_RELEASE_REPO}/releases/`;
export const TRUSTED_GITHUB_ASSET_HOSTS = [
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
] as const;

export const UPDATE_PLATFORM_KEYS: readonly UpdatePlatformKey[] = [
  'win-x64-nsis',
  'win-x64-portable',
  'mac-arm64-dmg',
  'mac-arm64-zip',
  'mac-x64-dmg',
  'mac-x64-zip',
  'linux-x64-appimage',
  'linux-x64-tar-gz',
  'android-apk',
  'ios-ipa',
] as const;

const PLATFORM_KEY_SET = new Set<string>(UPDATE_PLATFORM_KEYS);
const CHANNEL_SET = new Set<string>(['stable', 'beta']);
const SHA256_RE = /^[a-f0-9]{64}$/i;
const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const PRERELEASE_NUM_RE = /^(0|[1-9]\d*)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 解析标准 SemVer 2.0 字符串（允许可选 `v` 前缀）。 */
export function parseSemver(raw: string): SemverParts | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;

  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const rawPre = match[4];
  const prerelease: (string | number)[] = [];
  if (rawPre) {
    for (const part of rawPre.split('.')) {
      if (PRERELEASE_NUM_RE.test(part)) {
        prerelease.push(Number.parseInt(part, 10));
      } else {
        prerelease.push(part);
      }
    }
  }

  return { major, minor, patch, prerelease };
}

/** 判定字符串是否为合法 SemVer。 */
export function isValidSemver(raw: string): boolean {
  return parseSemver(raw) !== null;
}

/** 按 SemVer 2.0 规则比较两个版本号：返回 -1 / 0 / 1。 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;

    const aIsNum = typeof ai === 'number';
    const bIsNum = typeof bi === 'number';
    if (aIsNum && bIsNum) return ai < bi ? -1 : 1;
    if (aIsNum) return -1;
    if (bIsNum) return 1;
    return ai < bi ? -1 : 1;
  }

  return 0;
}

/** 将 SemVer 映射为单调递增的 Android versionCode（major * 10000 + minor * 100 + patch）。 */
export function computeAndroidVersionCode(version: string): number | null {
  const parsed = parseSemver(version);
  if (!parsed) return null;
  if (parsed.major < 0 || parsed.minor >= 100 || parsed.patch >= 100) {
    return null;
  }
  const code = parsed.major * 10000 + parsed.minor * 100 + parsed.patch;
  return Number.isSafeInteger(code) && code > 0 ? code : null;
}

function normalizeAllowedOrigins(allowedOrigins?: readonly string[]): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(allowedOrigins)) return out;
  for (const item of allowedOrigins) {
    if (typeof item !== 'string' || !item.trim()) continue;
    try {
      const parsed = new URL(item.trim());
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
        out.add(parsed.origin.toLowerCase());
      }
      // gate-degrade: 非法或非 HTTPS 的允许源配置项将被忽略
    } catch {
      continue;
    }
  }
  return out;
}

/** 校验下载或清单 URL 是否为可信 HTTPS 源（防清单篡改劫持）。 */
export function isTrustedDownloadUrl(rawUrl: string, allowedOrigins?: readonly string[]): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
    // gate-degrade: 非法 URL 格式一律视为不可信下载源
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase();
  if (host === 'github.com' && parsed.pathname.startsWith(`/${DEFAULT_TRUSTED_RELEASE_REPO}/releases/`)) {
    return true;
  }
  if ((TRUSTED_GITHUB_ASSET_HOSTS as readonly string[]).includes(host)) {
    return true;
  }

  const normalizedOrigins = normalizeAllowedOrigins(allowedOrigins);
  return normalizedOrigins.has(parsed.origin.toLowerCase());
}

/** 从双语 Release Notes Markdown 中提取中英文段落。 */
export function parseBilingualReleaseNotes(markdown: string): ReleaseNotesLocalized {
  if (typeof markdown !== 'string') return {};
  const trimmed = markdown.trim();
  if (!trimmed) return {};

  const lines = trimmed.split(/\r?\n/);
  const zhLines: string[] = [];
  const enLines: string[] = [];
  let activeLang: UpdateLocale | null = null;
  let foundLanguageHeading = false;

  for (const line of lines) {
    const headingMatch = /^##\s+(.+?)\s*$/i.exec(line);
    if (headingMatch) {
      const title = headingMatch[1].trim().toLowerCase();
      if (title === '中文' || title === 'zh' || title === '简体中文' || title === 'chinese') {
        activeLang = 'zh';
        foundLanguageHeading = true;
        continue;
      }
      if (title === 'english' || title === 'en') {
        activeLang = 'en';
        foundLanguageHeading = true;
        continue;
      }
    }

    if (activeLang === 'zh') {
      zhLines.push(line);
    } else if (activeLang === 'en') {
      enLines.push(line);
    }
  }

  if (!foundLanguageHeading) {
    return { zh: trimmed, en: trimmed };
  }

  const zh = zhLines.join('\n').trim();
  const en = enLines.join('\n').trim();
  return {
    ...(zh ? { zh } : {}),
    ...(en ? { en } : {}),
  };
}

/** 按指定语言选择更新日志正文，缺失时自动回退另一种语言。 */
export function selectReleaseNotes(notes: ReleaseNotesLocalized, locale: UpdateLocale): string {
  const primary = locale === 'zh' ? notes.zh : notes.en;
  if (typeof primary === 'string' && primary.trim()) return primary.trim();
  const fallback = locale === 'zh' ? notes.en : notes.zh;
  if (typeof fallback === 'string' && fallback.trim()) return fallback.trim();
  return '';
}

function isSafeArtifactFileName(file: unknown): file is string {
  if (typeof file !== 'string') return false;
  const trimmed = file.trim();
  if (!trimmed) return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) return false;
  return true;
}

function sanitizeArtifactEntry(
  raw: unknown,
  allowedOrigins?: readonly string[],
): UpdateArtifactEntry | null {
  if (!isRecord(raw)) return null;
  if (!isSafeArtifactFileName(raw.file)) return null;
  if (typeof raw.url !== 'string' || !isTrustedDownloadUrl(raw.url, allowedOrigins)) return null;
  if (typeof raw.sha256 !== 'string' || !SHA256_RE.test(raw.sha256.trim())) return null;
  if (typeof raw.size !== 'number' || !Number.isFinite(raw.size) || raw.size <= 0) return null;

  const versionCode =
    typeof raw.versionCode === 'number' && Number.isInteger(raw.versionCode) && raw.versionCode > 0
      ? raw.versionCode
      : undefined;
  const buildNumber =
    typeof raw.buildNumber === 'string' && raw.buildNumber.trim() ? raw.buildNumber.trim() : undefined;
  const altStoreSourceUrl =
    typeof raw.altStoreSourceUrl === 'string' && isTrustedDownloadUrl(raw.altStoreSourceUrl, allowedOrigins)
      ? raw.altStoreSourceUrl.trim()
      : undefined;

  let mirrors: string[] | undefined;
  if (Array.isArray(raw.mirrors)) {
    const validMirrors = raw.mirrors.filter(
      (m): m is string => typeof m === 'string' && isTrustedDownloadUrl(m, allowedOrigins),
    );
    if (validMirrors.length > 0) mirrors = validMirrors;
  }

  return {
    file: raw.file.trim(),
    url: raw.url.trim(),
    sha256: raw.sha256.trim().toLowerCase(),
    size: Math.floor(raw.size),
    ...(versionCode !== undefined ? { versionCode } : {}),
    ...(buildNumber !== undefined ? { buildNumber } : {}),
    ...(altStoreSourceUrl !== undefined ? { altStoreSourceUrl } : {}),
    ...(mirrors !== undefined ? { mirrors } : {}),
  };
}

function sanitizeReleaseHistoryEntry(raw: unknown): ReleaseHistoryEntry | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.version !== 'string' || !isValidSemver(raw.version)) return null;
  if (typeof raw.date !== 'string' || !raw.date.trim()) return null;
  if (!isRecord(raw.notes)) return null;

  const zh = typeof raw.notes.zh === 'string' && raw.notes.zh.trim() ? raw.notes.zh.trim() : undefined;
  const en = typeof raw.notes.en === 'string' && raw.notes.en.trim() ? raw.notes.en.trim() : undefined;
  if (!zh && !en) return null;

  return {
    version: raw.version.trim().replace(/^v/, ''),
    date: raw.date.trim(),
    notes: {
      ...(zh ? { zh } : {}),
      ...(en ? { en } : {}),
    },
  };
}

/** 解析并严格校验来自官网或 GitHub Releases 的 `manifest.json`。 */
export function parseUpdateManifest(
  raw: unknown,
  allowedOrigins?: readonly string[],
): UpdateManifest | null {
  if (!isRecord(raw)) return null;
  if (raw.schemaVersion !== UPDATE_MANIFEST_SCHEMA_VERSION) return null;
  if (typeof raw.channel !== 'string' || !CHANNEL_SET.has(raw.channel)) return null;
  if (typeof raw.latestVersion !== 'string' || !isValidSemver(raw.latestVersion)) return null;
  if (typeof raw.minSupportedVersion !== 'string' || !isValidSemver(raw.minSupportedVersion)) return null;
  if (typeof raw.publishedAt !== 'string' || !raw.publishedAt.trim()) return null;
  if (!isRecord(raw.platforms)) return null;

  const platforms: Partial<Record<UpdatePlatformKey, UpdateArtifactEntry>> = {};
  for (const [key, value] of Object.entries(raw.platforms)) {
    if (!PLATFORM_KEY_SET.has(key)) continue;
    const entry = sanitizeArtifactEntry(value, allowedOrigins);
    if (entry) {
      platforms[key as UpdatePlatformKey] = entry;
    }
  }

  const releases: ReleaseHistoryEntry[] = [];
  if (Array.isArray(raw.releases)) {
    for (const item of raw.releases) {
      const entry = sanitizeReleaseHistoryEntry(item);
      if (entry) releases.push(entry);
    }
  }

  return {
    schemaVersion: UPDATE_MANIFEST_SCHEMA_VERSION,
    channel: raw.channel as UpdateChannel,
    latestVersion: raw.latestVersion.trim().replace(/^v/, ''),
    minSupportedVersion: raw.minSupportedVersion.trim().replace(/^v/, ''),
    publishedAt: raw.publishedAt.trim(),
    platforms,
    releases,
  };
}

/** 筛选并按版本号倒序排列所有高于当前版本的更新记录。 */
export function collectPendingReleases(
  manifest: UpdateManifest,
  currentVersion: string,
): ReleaseHistoryEntry[] {
  return manifest.releases
    .filter((entry) => compareSemver(entry.version, currentVersion) > 0)
    .sort((a, b) => compareSemver(b.version, a.version));
}

/** 将多个版本的更新记录拼接成可直接渲染的 Markdown 更新内容。 */
export function formatCombinedReleaseNotes(
  releases: readonly ReleaseHistoryEntry[],
  locale: UpdateLocale,
): string {
  if (releases.length === 0) return '';
  const blocks: string[] = [];
  for (const release of releases) {
    const body = selectReleaseNotes(release.notes, locale);
    const header = `## v${release.version} (${release.date})`;
    blocks.push(body ? `${header}\n\n${body}` : header);
  }
  return blocks.join('\n\n---\n\n');
}

/** 综合评估当前版本是否需要更新、是否强制更新，并生成合并后的更新日志。 */
export function evaluateUpdateManifest(options: {
  manifest: UpdateManifest;
  currentVersion: string;
  platform: UpdatePlatformKey;
  locale: UpdateLocale;
  currentVersionCode?: number;
}): UpdateEvaluationResult {
  const { manifest, currentVersion, platform, locale, currentVersionCode } = options;
  const artifact = manifest.platforms[platform] ?? null;

  const semverHasUpdate = compareSemver(manifest.latestVersion, currentVersion) > 0;
  const androidCodeHasUpdate =
    platform === 'android-apk' &&
    typeof currentVersionCode === 'number' &&
    typeof artifact?.versionCode === 'number' &&
    artifact.versionCode > currentVersionCode;

  const hasUpdate = semverHasUpdate || androidCodeHasUpdate;
  const forceUpdate = compareSemver(currentVersion, manifest.minSupportedVersion) < 0;
  const pendingReleases = hasUpdate ? collectPendingReleases(manifest, currentVersion) : [];
  const combinedNotesMarkdown = formatCombinedReleaseNotes(pendingReleases, locale);

  return {
    hasUpdate,
    forceUpdate,
    currentVersion,
    latestVersion: manifest.latestVersion,
    minSupportedVersion: manifest.minSupportedVersion,
    artifact,
    pendingReleases,
    combinedNotesMarkdown,
  };
}
