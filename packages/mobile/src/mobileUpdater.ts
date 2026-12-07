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
  type UpdateLocale,
  type UpdatePlatformKey,
} from '@hermes-flux/core';

export type MobileUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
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
  readonly altStoreSourceUrl?: string;
  readonly checkedAt?: string;
  readonly errorMessage?: string;
}

export interface MobileUpdaterDeps {
  readonly platform: string;
  readonly getAppVersion: () => Promise<string>;
  readonly fetchImpl?: typeof fetch;
  readonly openExternal: (url: string) => Promise<void>;
  readonly updateOrigin?: string;
  readonly releaseRepo?: string;
}

export interface MobileUpdater {
  getUpdateState(): Promise<MobileUpdateState>;
  onUpdateStateChange(listener: (state: MobileUpdateState) => void): () => void;
  checkForUpdates(options?: { locale?: UpdateLocale }): Promise<MobileUpdateState>;
  openUpdateUrl(url: string): Promise<boolean>;
}

const DEFAULT_FALLBACK_VERSION = '0.1.0';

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

    async checkForUpdates(options?: { locale?: UpdateLocale }): Promise<MobileUpdateState> {
      if (inflightCheck) return inflightCheck;
      const locale: UpdateLocale = options?.locale === 'en' ? 'en' : 'zh';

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
            return setState({
              status: 'available',
              currentVersion,
              platformKey,
              canAutoInstall: false,
              latestVersion: evaluated.latestVersion,
              minSupportedVersion: evaluated.minSupportedVersion,
              forceUpdate: evaluated.forceUpdate,
              combinedNotesMarkdown: evaluated.combinedNotesMarkdown,
              downloadUrl: evaluated.artifact?.url,
              altStoreSourceUrl: evaluated.artifact?.altStoreSourceUrl,
              checkedAt,
            });
          }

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

    async openUpdateUrl(url: string): Promise<boolean> {
      if (!isAllowedUpdateUrl(url, [updateOrigin])) {
        return false;
      }
      await deps.openExternal(url.trim());
      return true;
    },
  };
}
