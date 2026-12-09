/**
 * 桌面端主进程自动更新协调器（packages/desktop/src/main/appUpdater.ts）
 *
 * 【设计意图 (Why)】
 *   1. 在主进程统一拉取 `manifest.json`（官网主源 + GitHub Releases 兜底），彻底规避 `file://` 渲染层 CORS；
 *   2. 自动聚合高于当前版本的多版本双语更新日志（`combinedNotesMarkdown`），让用户在下载前就能预览全部变更；
 *   3. 严格区分支持静默/差量自更新的运行形态（Windows NSIS / macOS / Linux AppImage）与仅提示跳转下载的形态
 *      （Windows Portable / Linux tar.gz），并在 `quitAndInstall()` 前销毁托盘防止进程锁死安装包。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
  autoDownload?: boolean;
  autoInstallOnAppQuit?: boolean;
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
  readonly updatesDir?: string;
  readonly launchInstaller?: (filePath: string) => Promise<void> | void;
  readonly prepareForQuit?: () => void;
  readonly onStateChange?: (state: AppUpdateState) => void;
  readonly now?: () => string;
}

export interface AppUpdaterController {
  getState(): AppUpdateState;
  checkForUpdates(options?: { locale?: UpdateLocale }): Promise<AppUpdateState>;
  downloadUpdate(): Promise<AppUpdateState>;
  quitAndInstall(): boolean;
  installOnQuitIfNeeded(): boolean;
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

function sanitizeArtifactFileName(rawName: string): string {
  const base = path.basename(String(rawName || 'update.bin').trim());
  return base.replace(/[^a-zA-Z0-9._-]/g, '_') || 'update.bin';
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

async function isCachedArtifactValid(filePath: string, expectedSha256?: string): Promise<boolean> {
  if (!fs.existsSync(filePath)) return false;
  if (!expectedSha256 || !/^[a-f0-9]{64}$/i.test(expectedSha256)) return false;
  try {
    const actual = await computeFileSha256(filePath);
    return actual === expectedSha256.toLowerCase();
    // gate-degrade: 校验本地缓存文件失败时视为未命中缓存，回落重新下载
  } catch {
    return false;
  }
}

/** 创建桌面端主进程自动更新控制器。 */
export function createAppUpdater(deps: AppUpdaterDeps): AppUpdaterController {
  const channel: UpdateChannel = deps.channel ?? 'stable';
  const defaultLocale: UpdateLocale = deps.defaultLocale ?? 'zh';
  const fetchFn = deps.fetchImpl ?? fetch;
  const nowFn = deps.now ?? (() => new Date().toISOString());
  const allowedOrigins = normalizeOriginAllowlist(deps.updateOrigin);
  const { platformKey, canAutoInstall: nativePlatformSupportsAutoInstall } = detectDesktopPlatformKey({
    platform: deps.platform,
    arch: deps.arch,
    env: deps.env,
  });
  const canUseDirectDownload = Boolean(deps.updatesDir && deps.launchInstaller);
  const canAutoInstall =
    (nativePlatformSupportsAutoInstall && Boolean(deps.autoUpdater)) || canUseDirectDownload;

  let state: AppUpdateState = {
    status: 'idle',
    currentVersion: deps.currentVersion,
    platformKey,
    canAutoInstall,
  };
  let downloadedVersion: string | null = null;
  let pendingArtifact: { file: string; sha256: string } | null = null;
  let cachedDirectFile: string | null = null;
  let inflightDownload: Promise<AppUpdateState> | null = null;
  let quitInstallDispatched = false;

  const setState = (patch: Partial<AppUpdateState>): AppUpdateState => {
    state = { ...state, ...patch };
    deps.onStateChange?.(state);
    return state;
  };

  if (deps.autoUpdater) {
    deps.autoUpdater.autoDownload = false;
    deps.autoUpdater.autoInstallOnAppQuit = true;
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
      downloadedVersion = state.latestVersion ?? downloadedVersion;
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

          pendingArtifact = evaluation.artifact
            ? { file: evaluation.artifact.file, sha256: evaluation.artifact.sha256 }
            : null;
          let alreadyDownloaded = Boolean(
            evaluation.hasUpdate && downloadedVersion && downloadedVersion === evaluation.latestVersion,
          );
          if (!alreadyDownloaded && evaluation.hasUpdate && canUseDirectDownload && deps.updatesDir && pendingArtifact) {
            const candidate = path.join(deps.updatesDir, sanitizeArtifactFileName(pendingArtifact.file));
            if (await isCachedArtifactValid(candidate, pendingArtifact.sha256)) {
              cachedDirectFile = candidate;
              downloadedVersion = evaluation.latestVersion;
              alreadyDownloaded = true;
            }
          }

          return setState({
            status: evaluation.hasUpdate ? (alreadyDownloaded ? 'downloaded' : 'available') : 'up-to-date',
            latestVersion: evaluation.latestVersion,
            minSupportedVersion: evaluation.minSupportedVersion,
            forceUpdate: evaluation.forceUpdate,
            combinedNotesMarkdown: evaluation.combinedNotesMarkdown,
            downloadUrl: evaluation.artifact?.url,
            downloadPercent: alreadyDownloaded ? 100 : undefined,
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
      if (inflightDownload) return inflightDownload;
      if (state.status === 'downloaded' || (downloadedVersion && downloadedVersion === state.latestVersion)) {
        return setState({ status: 'downloaded', downloadPercent: 100 });
      }

      if (nativePlatformSupportsAutoInstall && deps.autoUpdater) {
        inflightDownload = (async () => {
          setState({ status: 'downloading', downloadPercent: 0, errorMessage: undefined });
          try {
            await deps.autoUpdater!.checkForUpdates();
            await deps.autoUpdater!.downloadUpdate();
            downloadedVersion = state.latestVersion ?? downloadedVersion;
            return setState({ status: 'downloaded', downloadPercent: 100 });
            // gate-degrade: 原生下载器失败时转为错误态并保留手动下载链接
          } catch (err) {
            return setState({
              status: 'error',
              errorMessage: err instanceof Error ? err.message : String(err),
            });
          } finally {
            inflightDownload = null;
          }
        })();
        return inflightDownload;
      }

      if (canUseDirectDownload && deps.updatesDir && state.downloadUrl && isTrustedDownloadUrl(state.downloadUrl, allowedOrigins)) {
        const updatesDir = deps.updatesDir;
        const downloadUrl = state.downloadUrl;
        const fileName = sanitizeArtifactFileName(pendingArtifact?.file || `Hermes-Flux-${state.latestVersion || 'update'}.exe`);
        const expectedSha256 = pendingArtifact?.sha256;
        const targetFile = path.join(updatesDir, fileName);

        inflightDownload = (async () => {
          setState({ status: 'downloading', downloadPercent: 0, errorMessage: undefined });
          try {
            if (await isCachedArtifactValid(targetFile, expectedSha256)) {
              cachedDirectFile = targetFile;
              downloadedVersion = state.latestVersion ?? downloadedVersion;
              return setState({ status: 'downloaded', downloadPercent: 100 });
            }

            fs.mkdirSync(updatesDir, { recursive: true });
            const tempFile = `${targetFile}.part`;
            const res = await fetchFn(downloadUrl);
            if (!res.ok || !res.body) {
              throw new Error(`HTTP ${res.status}`);
            }

            const totalBytes = Number(res.headers.get('content-length') || 0);
            let receivedBytes = 0;
            let lastPct = -1;
            const hash = crypto.createHash('sha256');
            const outStream = fs.createWriteStream(tempFile);
            const reader = res.body.getReader();

            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength > 0) {
                  hash.update(value);
                  await new Promise<void>((resolve, reject) => {
                    if (!outStream.write(value, (err) => (err ? reject(err) : resolve()))) {
                      outStream.once('drain', resolve);
                    }
                  });
                  receivedBytes += value.byteLength;
                  if (totalBytes > 0) {
                    const pct = Math.max(0, Math.min(100, Math.round((receivedBytes * 100) / totalBytes)));
                    if (pct !== lastPct) {
                      lastPct = pct;
                      setState({ status: 'downloading', downloadPercent: pct });
                    }
                  }
                }
              }
              await new Promise<void>((resolve, reject) => {
                outStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
              });
            } catch (streamErr) {
              outStream.destroy();
              if (fs.existsSync(tempFile)) fs.rmSync(tempFile, { force: true });
              throw streamErr;
            }

            if (expectedSha256 && /^[a-f0-9]{64}$/i.test(expectedSha256)) {
              const actualHex = hash.digest('hex').toLowerCase();
              if (actualHex !== expectedSha256.toLowerCase()) {
                fs.rmSync(tempFile, { force: true });
                throw new Error('Update package SHA-256 verification failed');
              }
            }

            fs.renameSync(tempFile, targetFile);
            cachedDirectFile = targetFile;
            downloadedVersion = state.latestVersion ?? downloadedVersion;
            return setState({ status: 'downloaded', downloadPercent: 100 });
            // gate-degrade: 直连下载失败时透出错误态并保留手动外链
          } catch (err) {
            return setState({
              status: 'error',
              errorMessage: err instanceof Error ? err.message : String(err),
            });
          } finally {
            inflightDownload = null;
          }
        })();
        return inflightDownload;
      }

      if (state.downloadUrl && isTrustedDownloadUrl(state.downloadUrl, allowedOrigins)) {
        await deps.openExternal?.(state.downloadUrl);
      }
      return state;
    },

    quitAndInstall(): boolean {
      if (state.status !== 'downloaded') {
        return false;
      }
      if (nativePlatformSupportsAutoInstall && deps.autoUpdater) {
        quitInstallDispatched = true;
        deps.prepareForQuit?.();
        deps.autoUpdater.quitAndInstall(false, true);
        return true;
      }
      if (cachedDirectFile && fs.existsSync(cachedDirectFile) && deps.launchInstaller) {
        quitInstallDispatched = true;
        deps.prepareForQuit?.();
        void deps.launchInstaller(cachedDirectFile);
        return true;
      }
      return false;
    },

    installOnQuitIfNeeded(): boolean {
      if (quitInstallDispatched || state.status !== 'downloaded') {
        return false;
      }
      if (nativePlatformSupportsAutoInstall && deps.autoUpdater) {
        quitInstallDispatched = true;
        deps.prepareForQuit?.();
        return true;
      }
      if (cachedDirectFile && fs.existsSync(cachedDirectFile) && deps.launchInstaller) {
        quitInstallDispatched = true;
        deps.prepareForQuit?.();
        void deps.launchInstaller(cachedDirectFile);
        return true;
      }
      return false;
    },
  };
}
