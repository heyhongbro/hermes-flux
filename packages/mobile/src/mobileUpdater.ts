/**
 * 移动端（Android / iOS）应用更新检查器（packages/mobile/src/mobileUpdater.ts）
 *
 * 【设计意图 (Why)】
 *   1. 与桌面端 `appUpdater.ts` 共用 `@hermes-flux/core` 的 `parseUpdateManifest` 与 `evaluateUpdateManifest`，
 *      确保 Android / iOS 也能点击「检查更新」拉取 `manifest.json`（官网主源 + GitHub Releases 兜底）；
 *   2. 严格校验下载链接与 AltStore 深链协议，通过宿主 `openExternal` 拉起系统浏览器或 AltStore 完成下载安装。
 */

import {
  DEFAULT_TRUSTED_RELEASE_REPO,
  DEFAULT_UPDATE_ORIGIN,
  evaluateUpdateManifest,
  isTrustedDownloadUrl,
  parseUpdateManifest,
  toUpdateLocale,
  type UpdateLocale,
  type UpdatePlatformKey,
} from '@hermes-flux/core';

export type MobileUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface MobileUpdateState {
  readonly status: MobileUpdateStatus;
  readonly currentVersion: string;
  readonly platformKey: UpdatePlatformKey;
  readonly canAutoInstall: boolean;
  readonly latestVersion?: string;
  readonly minSupportedVersion?: string;
  readonly forceUpdate?: boolean;
  readonly combinedNotesMarkdown?: string;
  readonly downloadUrl?: string;
  readonly downloadPercent?: number;
  readonly altStoreSourceUrl?: string;
  readonly checkedAt?: string;
  readonly errorMessage?: string;
}

export interface MobileNativeApkDownloadRequest {
  readonly url: string;
  readonly sha256: string;
  readonly fileName: string;
  readonly version?: string;
}

export interface MobileUpdaterDeps {
  readonly platform: string;
  readonly getAppVersion: () => Promise<string>;
  readonly fetchImpl?: typeof fetch;
  readonly openExternal: (url: string) => Promise<void>;
  readonly downloadAndInstallApk?: (
    req: MobileNativeApkDownloadRequest,
    onProgress: (percent: number) => void,
  ) => Promise<{ status: string }>;
  readonly updateOrigin?: string;
  readonly releaseRepo?: string;
}

export interface MobileUpdater {
  getUpdateState(): Promise<MobileUpdateState>;
  onUpdateStateChange(listener: (state: MobileUpdateState) => void): () => void;
  checkForUpdates(options?: { locale?: UpdateLocale | string }): Promise<MobileUpdateState>;
  downloadUpdate(): Promise<MobileUpdateState>;
  installUpdate(): Promise<MobileUpdateState>;
  openUpdateUrl(url: string): Promise<boolean>;
}

declare const __HERMES_APP_VERSION__: string | undefined;

export const DEFAULT_FALLBACK_VERSION =
  typeof __HERMES_APP_VERSION__ === 'string' && __HERMES_APP_VERSION__.trim()
    ? __HERMES_APP_VERSION__.trim()
    : '0.1.0';

function resolveMobilePlatformKey(platform: string): UpdatePlatformKey {
  return platform === 'ios' ? 'ios-ipa' : 'android-apk';
}

function isAllowedUpdateUrl(rawUrl: string, allowedOrigins: readonly string[]): boolean {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('altstore://') || trimmed.startsWith('sidestore://')) {
    return true;
  }
  return isTrustedDownloadUrl(trimmed, allowedOrigins);
}

/** 创建移动端更新检查器，挂载到 Capacitor 桥上供 UpdatePanel 消费。 */
export function createMobileUpdater(deps: MobileUpdaterDeps): MobileUpdater {
  const platformKey = resolveMobilePlatformKey(deps.platform);
  const updateOrigin = (deps.updateOrigin || DEFAULT_UPDATE_ORIGIN).replace(/\/+$/, '');
  const releaseRepo = (deps.releaseRepo || DEFAULT_TRUSTED_RELEASE_REPO).trim();
  const fetchFn = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  let state: MobileUpdateState = {
    status: 'idle',
    currentVersion: DEFAULT_FALLBACK_VERSION,
    platformKey,
    canAutoInstall: false,
  };

  const listeners = new Set<(next: MobileUpdateState) => void>();
  let inflightCheck: Promise<MobileUpdateState> | null = null;
  let inflightDownload: Promise<MobileUpdateState> | null = null;
  let pendingArtifactMeta: { fileName: string; sha256: string } | null = null;
  let downloadedVersion: string | null = null;

  const setState = (next: MobileUpdateState): MobileUpdateState => {
    state = next;
    for (const listener of listeners) {
      listener(state);
    }
    return state;
  };

  const fetchManifestJson = async (): Promise<unknown> => {
    const candidates = [
      `${updateOrigin}/updates/stable/manifest.json`,
      `https://github.com/${releaseRepo}/releases/latest/download/manifest.json`,
    ];
    let lastError = 'Manifest unavailable';
    for (const url of candidates) {
      try {
        const res = await fetchFn(url, { headers: { Accept: 'application/json' } });
        if (!res.ok) {
          lastError = `HTTP ${res.status}`;
          continue;
        }
        return await res.json();
      // gate-degrade: 主更新源不可达时自动回落至 GitHub Releases 兜底源
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    throw new Error(lastError);
  };

  return {
    async getUpdateState(): Promise<MobileUpdateState> {
      const version = (await deps.getAppVersion().catch(() => DEFAULT_FALLBACK_VERSION)) || DEFAULT_FALLBACK_VERSION;
      if (state.currentVersion !== version && state.status === 'idle') {
        state = { ...state, currentVersion: version };
      }
      return state;
    },

    onUpdateStateChange(listener: (next: MobileUpdateState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async checkForUpdates(options?: { locale?: UpdateLocale | string }): Promise<MobileUpdateState> {
      if (inflightCheck) return inflightCheck;
      const locale: UpdateLocale = toUpdateLocale(options?.locale ?? 'zh');

      inflightCheck = (async () => {
        const currentVersion =
          (await deps.getAppVersion().catch(() => DEFAULT_FALLBACK_VERSION)) || DEFAULT_FALLBACK_VERSION;

        setState({
          status: 'checking',
          currentVersion,
          platformKey,
          canAutoInstall: false,
        });

        try {
          const raw = await fetchManifestJson();
          const manifest = parseUpdateManifest(raw, [updateOrigin]);
          if (!manifest) {
            throw new Error('Invalid update manifest');
          }

          const evaluated = evaluateUpdateManifest({
            manifest,
            currentVersion,
            platform: platformKey,
            locale,
          });
          const checkedAt = new Date().toISOString();

          if (evaluated.hasUpdate) {
            const artifact = evaluated.artifact;
            const canNativeApkInstall = Boolean(
              platformKey === 'android-apk' &&
                deps.downloadAndInstallApk &&
                artifact?.url &&
                artifact?.sha256,
            );
            pendingArtifactMeta = canNativeApkInstall && artifact
              ? {
                  fileName: artifact.file,
                  sha256: artifact.sha256,
                }
              : null;
            const alreadyDownloaded = Boolean(
              canNativeApkInstall && downloadedVersion && downloadedVersion === evaluated.latestVersion,
            );
            return setState({
              status: alreadyDownloaded ? 'downloaded' : 'available',
              currentVersion,
              platformKey,
              canAutoInstall: canNativeApkInstall,
              latestVersion: evaluated.latestVersion,
              minSupportedVersion: evaluated.minSupportedVersion,
              forceUpdate: evaluated.forceUpdate,
              combinedNotesMarkdown: evaluated.combinedNotesMarkdown,
              downloadUrl: artifact?.url,
              downloadPercent: alreadyDownloaded ? 100 : undefined,
              altStoreSourceUrl: artifact?.altStoreSourceUrl,
              checkedAt,
            });
          }

          pendingArtifactMeta = null;
          return setState({
            status: 'up-to-date',
            currentVersion,
            platformKey,
            canAutoInstall: false,
            latestVersion: evaluated.latestVersion,
            minSupportedVersion: evaluated.minSupportedVersion,
            checkedAt,
          });
        // gate-degrade: 检查更新失败时向 UI 明确透出 error 状态，不抛未捕获异常
        } catch (err) {
          return setState({
            status: 'error',
            currentVersion,
            platformKey,
            canAutoInstall: false,
            checkedAt: new Date().toISOString(),
            errorMessage: err instanceof Error ? err.message : String(err),
          });
        } finally {
          inflightCheck = null;
        }
      })();

      return inflightCheck;
    },

    async downloadUpdate(): Promise<MobileUpdateState> {
      if (inflightDownload) return inflightDownload;
      if (
        !deps.downloadAndInstallApk ||
        state.platformKey !== 'android-apk' ||
        !state.downloadUrl ||
        !pendingArtifactMeta?.sha256
      ) {
        return state;
      }
      if (state.status === 'downloaded' || (downloadedVersion && downloadedVersion === state.latestVersion)) {
        return this.installUpdate();
      }
      const downloadFn = deps.downloadAndInstallApk;
      const snapshotBefore = state;
      const artifactMeta = pendingArtifactMeta;
      const downloadUrl = state.downloadUrl;

      inflightDownload = (async () => {
        setState({
          ...snapshotBefore,
          status: 'downloading',
          downloadPercent: 0,
          errorMessage: undefined,
        });
        try {
          await downloadFn(
            {
              url: downloadUrl,
              sha256: artifactMeta.sha256,
              fileName: artifactMeta.fileName,
              version: snapshotBefore.latestVersion,
            },
            (percent) => {
              const clamped = Math.max(0, Math.min(100, Math.round(percent)));
              if (state.status === 'downloading' && state.downloadPercent !== clamped) {
                setState({ ...state, downloadPercent: clamped });
              }
            },
          );
          downloadedVersion = snapshotBefore.latestVersion ?? null;
          return setState({
            ...snapshotBefore,
            status: 'downloaded',
            downloadPercent: 100,
          });
        // gate-degrade: 原生系统下载器失败时透出错误状态，同时保留 downloadUrl 兜底按钮
        } catch (err) {
          return setState({
            ...snapshotBefore,
            status: 'error',
            errorMessage: err instanceof Error ? err.message : String(err),
          });
        } finally {
          inflightDownload = null;
        }
      })();

      return inflightDownload;
    },

    async installUpdate(): Promise<MobileUpdateState> {
      if (
        !deps.downloadAndInstallApk ||
        state.platformKey !== 'android-apk' ||
        !state.downloadUrl ||
        !pendingArtifactMeta?.sha256
      ) {
        return state;
      }
      try {
        await deps.downloadAndInstallApk(
          {
            url: state.downloadUrl,
            sha256: pendingArtifactMeta.sha256,
            fileName: pendingArtifactMeta.fileName,
            version: state.latestVersion,
          },
          () => {},
        );
        return setState({
          ...state,
          status: 'downloaded',
          downloadPercent: 100,
          errorMessage: undefined,
        });
      // gate-degrade: 复装失败时转为错误状态并保留手动下载链接
      } catch (err) {
        return setState({
          ...state,
          status: 'error',
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    },

    async openUpdateUrl(url: string): Promise<boolean> {
      if (!isAllowedUpdateUrl(url, [updateOrigin])) {
        return false;
      }
      await deps.openExternal(url.trim());
      return true;
    },
  };
}
