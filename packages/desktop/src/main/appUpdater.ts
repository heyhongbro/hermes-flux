/**
 * 桌面端主进程自动更新协调器（packages/desktop/src/main/appUpdater.ts）
 *
 * 【设计意图 (Why)】
 *   1. 在主进程统一拉取 `manifest.json`（官网主源 + GitHub Releases 兜底），彻底规避 `file://` 渲染层 CORS；
 *   2. 自动聚合高于当前版本的多版本双语更新日志（`combinedNotesMarkdown`），让用户在下载前就能预览全部变更；
 *   3. 严格区分支持静默/差量自更新的运行形态（Windows NSIS / macOS / Linux AppImage）与仅提示跳转下载的形态
 *      （Windows Portable / Linux tar.gz），并在 `quitAndInstall()` 前销毁托盘防止进程锁死安装包。
 */

import {
  DEFAULT_TRUSTED_RELEASE_REPO,
  evaluateUpdateManifest,
  isTrustedDownloadUrl,
  parseUpdateManifest,
  type UpdateChannel,
  type UpdateLocale,
  type UpdatePlatformKey,
} from '@hermes-flux/core';

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface AppUpdateState {
  readonly status: DesktopUpdateStatus;
  readonly currentVersion: string;
  readonly platformKey: UpdatePlatformKey;
  readonly canAutoInstall: boolean;
  readonly latestVersion?: string;
  readonly minSupportedVersion?: string;
  readonly forceUpdate?: boolean;
  readonly downloadPercent?: number;
  readonly combinedNotesMarkdown?: string;
  readonly downloadUrl?: string;
  readonly altStoreSourceUrl?: string;
  readonly checkedAt?: string;
  readonly errorMessage?: string;
}

export interface ElectronAutoUpdaterLike {
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export interface AppUpdaterDeps {
  readonly currentVersion: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly env?: Record<string, string | undefined>;
  readonly channel?: UpdateChannel;
  readonly updateOrigin?: string;
  readonly defaultLocale?: UpdateLocale;
  readonly fetchImpl?: typeof fetch;
  readonly openExternal?: (url: string) => Promise<void> | void;
  readonly autoUpdater?: ElectronAutoUpdaterLike | null;
  readonly prepareForQuit?: () => void;
  readonly onStateChange?: (state: AppUpdateState) => void;
  readonly now?: () => string;
}

export interface AppUpdaterController {
  getState(): AppUpdateState;
  checkForUpdates(options?: { locale?: UpdateLocale }): Promise<AppUpdateState>;
  downloadUpdate(): Promise<AppUpdateState>;
  quitAndInstall(): boolean;
}

/** 根据宿主机平台、架构与环境变量识别更新资产键与是否支持 `electron-updater` 原生自更新。 */
export function detectDesktopPlatformKey(options?: {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: Record<string, string | undefined>;
}): { platformKey: UpdatePlatformKey; canAutoInstall: boolean } {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const env = options?.env ?? process.env;

  if (platform === 'win32') {
    if (env?.PORTABLE_EXECUTABLE_DIR) {
      return { platformKey: 'win-x64-portable', canAutoInstall: false };
    }
    return { platformKey: 'win-x64-nsis', canAutoInstall: true };
  }

  if (platform === 'darwin') {
    return arch === 'arm64'
      ? { platformKey: 'mac-arm64-zip', canAutoInstall: true }
      : { platformKey: 'mac-x64-zip', canAutoInstall: true };
  }

  if (env?.APPIMAGE) {
    return { platformKey: 'linux-x64-appimage', canAutoInstall: true };
  }
  return { platformKey: 'linux-x64-tar-gz', canAutoInstall: false };
}

/** 构造更新清单查询地址列表：官网主源优先（需 HTTPS），GitHub Releases 兜底。 */
export function buildManifestUrls(
  updateOrigin?: string,
  channel: UpdateChannel = 'stable',
): string[] {
  const fallback = `https://github.com/${DEFAULT_TRUSTED_RELEASE_REPO}/releases/latest/download/manifest.json`;
  const trimmed = typeof updateOrigin === 'string' ? updateOrigin.trim() : '';
  if (!trimmed) return [fallback];

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return [`${parsed.origin}/updates/${channel}/manifest.json`, fallback];
    }
    // gate-degrade: 非法或非 HTTPS 的更新源配置直接忽略，回落 GitHub Releases
  } catch {
    return [fallback];
  }
  return [fallback];
}

function normalizeOriginAllowlist(updateOrigin?: string): string[] {
  const trimmed = typeof updateOrigin === 'string' ? updateOrigin.trim() : '';
  if (!trimmed) return [];
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return [parsed.origin];
    }
    // gate-degrade: 非法自定义更新源不加入可信白名单
  } catch {
    return [];
  }
  return [];
}

/** 创建桌面端主进程自动更新控制器。 */
export function createAppUpdater(deps: AppUpdaterDeps): AppUpdaterController {
  const channel: UpdateChannel = deps.channel ?? 'stable';
  const defaultLocale: UpdateLocale = deps.defaultLocale ?? 'zh';
  const fetchFn = deps.fetchImpl ?? fetch;
  const nowFn = deps.now ?? (() => new Date().toISOString());
  const allowedOrigins = normalizeOriginAllowlist(deps.updateOrigin);
  const { platformKey, canAutoInstall } = detectDesktopPlatformKey({
    platform: deps.platform,
    arch: deps.arch,
    env: deps.env,
  });

  let state: AppUpdateState = {
    status: 'idle',
    currentVersion: deps.currentVersion,
    platformKey,
    canAutoInstall,
  };

  const setState = (patch: Partial<AppUpdateState>): AppUpdateState => {
    state = { ...state, ...patch };
    deps.onStateChange?.(state);
    return state;
  };

  if (deps.autoUpdater) {
    deps.autoUpdater.on('download-progress', (info: unknown) => {
      if (info && typeof info === 'object' && 'percent' in info) {
        const pct = Number((info as { percent?: unknown }).percent);
        if (Number.isFinite(pct)) {
          setState({
            status: 'downloading',
            downloadPercent: Math.max(0, Math.min(100, Math.round(pct))),
          });
        }
      }
    });
    deps.autoUpdater.on('update-downloaded', () => {
      setState({ status: 'downloaded', downloadPercent: 100 });
    });
    deps.autoUpdater.on('error', (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err || 'Update error');
      setState({ status: 'error', errorMessage: msg });
    });
  }

  return {
    getState(): AppUpdateState {
      return state;
    },

    async checkForUpdates(options?: { locale?: UpdateLocale }): Promise<AppUpdateState> {
      const locale = options?.locale ?? defaultLocale;
      setState({ status: 'checking', errorMessage: undefined });

      const urls = buildManifestUrls(deps.updateOrigin, channel);
      let lastError = 'Unable to fetch update manifest';

      for (const url of urls) {
        try {
          const res = await fetchFn(url, {
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) {
            lastError = `HTTP ${res.status}`;
            continue;
          }
          const raw: unknown = await res.json();
          const manifest = parseUpdateManifest(raw, allowedOrigins);
          if (!manifest) {
            lastError = 'Invalid update manifest';
            continue;
          }

          const evaluation = evaluateUpdateManifest({
            manifest,
            currentVersion: deps.currentVersion,
            platform: platformKey,
            locale,
          });

          return setState({
            status: evaluation.hasUpdate ? 'available' : 'up-to-date',
            latestVersion: evaluation.latestVersion,
            minSupportedVersion: evaluation.minSupportedVersion,
            forceUpdate: evaluation.forceUpdate,
            combinedNotesMarkdown: evaluation.combinedNotesMarkdown,
            downloadUrl: evaluation.artifact?.url,
            checkedAt: nowFn(),
            errorMessage: undefined,
          });
          // gate-degrade: 主更新源异常时自动尝试下一兜底源
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }

      return setState({
        status: 'error',
        checkedAt: nowFn(),
        errorMessage: lastError,
      });
    },

    async downloadUpdate(): Promise<AppUpdateState> {
      if (canAutoInstall && deps.autoUpdater) {
        setState({ status: 'downloading', downloadPercent: 0, errorMessage: undefined });
        try {
          await deps.autoUpdater.checkForUpdates();
          await deps.autoUpdater.downloadUpdate();
          return setState({ status: 'downloaded', downloadPercent: 100 });
          // gate-degrade: 原生下载器失败时转为错误态并保留手动下载链接
        } catch (err) {
          return setState({
            status: 'error',
            errorMessage: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (state.downloadUrl && isTrustedDownloadUrl(state.downloadUrl, allowedOrigins)) {
        await deps.openExternal?.(state.downloadUrl);
      }
      return state;
    },

    quitAndInstall(): boolean {
      if (state.status !== 'downloaded' || !deps.autoUpdater) {
        return false;
      }
      deps.prepareForQuit?.();
      deps.autoUpdater.quitAndInstall(false, true);
      return true;
    },
  };
}
