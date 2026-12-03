/**
 * 跨端更新清单契约与版本比对类型定义（packages/core/src/update/types.ts）
 *
 * 【设计意图 (Why)】
 *   统一桌面端（Windows / macOS / Linux）与移动端（Android / iOS）的更新检查、
 *   跨版本更新日志聚合与信任下载源校验契约。纯平台无关类型，供 core/ui/壳层共享。
 */

export type UpdateChannel = 'stable' | 'beta';

export type UpdateLocale = 'zh' | 'en';

export type UpdatePlatformKey =
  | 'win-x64-nsis'
  | 'win-x64-portable'
  | 'mac-arm64-dmg'
  | 'mac-arm64-zip'
  | 'mac-x64-dmg'
  | 'mac-x64-zip'
  | 'linux-x64-appimage'
  | 'linux-x64-tar-gz'
  | 'android-apk'
  | 'ios-ipa';

export interface SemverParts {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
}

export interface UpdateArtifactEntry {
  readonly file: string;
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
  readonly versionCode?: number;
  readonly buildNumber?: string;
  readonly altStoreSourceUrl?: string;
  readonly mirrors?: readonly string[];
}

export interface ReleaseNotesLocalized {
  readonly zh?: string;
  readonly en?: string;
}

export interface ReleaseHistoryEntry {
  readonly version: string;
  readonly date: string;
  readonly notes: ReleaseNotesLocalized;
}

export interface UpdateManifest {
  readonly schemaVersion: 1;
  readonly channel: UpdateChannel;
  readonly latestVersion: string;
  readonly minSupportedVersion: string;
  readonly publishedAt: string;
  readonly platforms: Partial<Record<UpdatePlatformKey, UpdateArtifactEntry>>;
  readonly releases: readonly ReleaseHistoryEntry[];
}

export interface UpdateEvaluationResult {
  readonly hasUpdate: boolean;
  readonly forceUpdate: boolean;
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly minSupportedVersion: string;
  readonly artifact: UpdateArtifactEntry | null;
  readonly pendingReleases: readonly ReleaseHistoryEntry[];
  readonly combinedNotesMarkdown: string;
}
