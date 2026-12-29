/**
 * Hermes Flux Desktop IPC Handler Registration
 */

import { ipcMain, BrowserWindow, shell, dialog, app, clipboard, protocol, safeStorage, net } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendExternalLogRecord, getLogDir } from './logFile';
import { resolveTitlebarMaximized, resolveWindowToggle } from './windowControl';
import { getDesktopActiveLang, getDesktopNativeStrings, resolveDesktopSystemLocales, setDesktopActiveLang } from './systemLocale';
import { extractCookieHeader } from './cookieHeader';
import {
  assertNoProxyRedirect,
  GatewayCookiePool,
  normalizeGatewayBaseUrl,
  validateGatewayProxyTarget,
} from './gatewayCookiePool';
import { createLocalFileCipher, createSecretStore, shouldUseMacKeychain } from './secretStore';
import { createStateBackupStore, type BackupSnapshotInput } from './stateBackupStore';
import {
  createAppUpdater,
  createDesktopInstallerLauncher,
  type AppUpdateState,
  type ElectronAutoUpdaterLike,
} from './appUpdater';
import {
  coreT,
  DEFAULT_UPDATE_ORIGIN,
  formatGatewayAuthSuccessMessage,
  isTrustedDownloadUrl,
  parseGatewayStatusSnapshot,
  parseRelaySyntheticOrigin,
  refreshAuthenticatedGatewayStatus,
  toGatewayAuthStatusFields,
  type UpdateLocale,
} from '@hermes-flux/core';
import {
  createWorkspaceDirectory,
  listWorkspaceDirectory,
  renameWorkspaceDirectory,
  resolveSafeLocalSourceFile,
} from './workspaceFs';
import {
  createMediaStreamController,
  HERMES_MEDIA_SCHEME,
  type MediaStreamController,
} from './mediaStreamProtocol';
import {
  createPreviewProtocolController,
  HERMES_PREVIEW_SCHEME,
  type PreviewProtocolController,
} from './previewProtocol';
import { createDesktopRelayHostBridge, type DesktopRelayHostBridge } from './relayHostBridge';
import { createElectronOtpChallengeSolver } from './otpChallengeWindow';
import {
  createDesktopTelemetryStore,
  sendDesktopTelemetryPayload,
  type DesktopTelemetryStore,
} from './telemetryStore';
import { createControlPlaneFetch } from './controlPlaneFetch';
import { createDesktopRelayAccountService, type DesktopRelayAccountService } from './relayAccountService';
import {
  classifyConnectionError,
  classifyRecoverableRelayTransportError,
  detectMediaMimeFromRequestPath,
  detectPreviewBinaryMimeFromRequestPath,
  type LogRecord,
  type RegisterPreviewSessionOptions,
  type SaveFileItemOptions,
  type SaveFilesBatchResult,
} from '@hermes-flux/core';

/**
 * 读取标题栏应呈现的"还原"语义位。
 * 约束：窗口已销毁时主进程不得再触碰原生句柄（多窗口重建期间会抛异常），
 * 直接按"非最大化"降级，由后续新窗口的广播重新对齐。
 */
function readTitlebarMaximized(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false;
  return resolveTitlebarMaximized({
    isFullScreen: win.isFullScreen(),
    isMaximized: win.isMaximized(),
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * 带确定性 AbortController 超时回收的认证请求包装器。
 *
 * 【设计意图 (Why)】
 *   防止冷启动/弱网恢复期 `gateway:authenticate` 的 HTTP 往返在底层 socket 半开时无限挂起，
 *   卡住冷启动退避调度。
 *
 * 【约束与规则 (Rules)】
 *   - 显式 `AbortController + setTimeout`，`finally` 必清定时器，杜绝定时器泄漏。
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function cancelResponseBody(res: Response): Promise<void> {
  const body = (res as { body?: { cancel?: () => Promise<unknown> } | null }).body;
  if (body && typeof body.cancel === 'function') {
    await body.cancel().catch(() => {});
  }
}

interface MediaControllerSlot {
  controller: MediaStreamController;
}

interface PreviewControllerSlot {
  controller: PreviewProtocolController;
}

let activeMediaSlot: MediaControllerSlot | undefined;
let activePreviewSlot: PreviewControllerSlot | undefined;

export interface RegisterIpcOptions {
  onPrepareForQuit?: () => void;
  telemetryStore?: DesktopTelemetryStore;
  relayBridge?: DesktopRelayHostBridge;
  relayAccountService?: DesktopRelayAccountService;
}

export function registerIpcHandlers(
  mainWindow: BrowserWindow,
  options?: RegisterIpcOptions,
): { installOnQuitIfNeeded: () => boolean } {
  const cookiePool = new GatewayCookiePool();
  const relayBridge = options?.relayBridge ?? createDesktopRelayHostBridge();
  const telemetryStore = options?.telemetryStore ?? createDesktopTelemetryStore(app.getPath('userData'));

  let lazySecretStore: ReturnType<typeof createSecretStore> | null = null;
  const getSecretStore = () => {
    if (!lazySecretStore) {
      const userDataDir = app.getPath('userData');
      let codesignOutput = '';
      if (process.platform === 'darwin' && app.isPackaged) {
        const appBundlePath = path.resolve(app.getAppPath(), '../..');
        const cs = spawnSync('codesign', ['-dvv', appBundlePath], { encoding: 'utf8' });
        codesignOutput = `${cs.stdout ?? ''}\n${cs.stderr ?? ''}`;
      }
      const useKeychain = shouldUseMacKeychain({
        platform: process.platform,
        isPackaged: app.isPackaged,
        codesignOutput,
        env: process.env,
      });
      const cipher = useKeychain
        ? {
            isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
            encryptString: (plainText: string) => safeStorage.encryptString(plainText),
            decryptString: (encrypted: Buffer) => safeStorage.decryptString(encrypted),
          }
        : createLocalFileCipher({
            keyFilePath: path.join(userDataDir, '.local-secret.key'),
          });
      lazySecretStore = createSecretStore({
        filePath: path.join(userDataDir, 'gateway-secrets.json'),
        ...cipher,
      });
    }
    return lazySecretStore;
  };

  const isReservedMainSecretKey = (key: string): boolean =>
    typeof key === 'string' && key.trim().toLowerCase().startsWith('relay:');

  ipcMain.removeHandler('secret:set');
  ipcMain.handle('secret:set', (_event, key: string, value: string) => {
    if (isReservedMainSecretKey(key)) {
      throw new Error('Access denied to reserved main-process secret key');
    }
    return getSecretStore().setSecret(key, value);
  });
  ipcMain.removeHandler('secret:get');
  ipcMain.handle('secret:get', (_event, key: string) => {
    if (isReservedMainSecretKey(key)) {
      throw new Error('Access denied to reserved main-process secret key');
    }
    return getSecretStore().getSecret(key);
  });
  ipcMain.removeHandler('secret:get-status');
  ipcMain.handle('secret:get-status', (_event, key: string) => {
    if (isReservedMainSecretKey(key)) {
      throw new Error('Access denied to reserved main-process secret key');
    }
    return getSecretStore().getSecretWithStatus(key);
  });
  ipcMain.removeHandler('secret:delete');
  ipcMain.handle('secret:delete', (_event, key: string) => {
    if (isReservedMainSecretKey(key)) {
      throw new Error('Access denied to reserved main-process secret key');
    }
    return getSecretStore().deleteSecret(key);
  });
  ipcMain.removeHandler('secret:has');
  ipcMain.handle('secret:has', (_event, key: string) => {
    if (isReservedMainSecretKey(key)) {
      throw new Error('Access denied to reserved main-process secret key');
    }
    return getSecretStore().hasSecret(key);
  });
  ipcMain.removeHandler('secret:list');
  ipcMain.handle('secret:list', async () =>
    (await getSecretStore().listSecretKeys()).filter((k) => !isReservedMainSecretKey(k)),
  );

  const relayAccountService =
    options?.relayAccountService ??
    createDesktopRelayAccountService({
    relayBridge,
    getSecretStore,
    controlPlaneFetch: createControlPlaneFetch({
      electronNetFetch:
        typeof net?.fetch === 'function'
          ? (input, init) =>
              net.fetch(input as string, { ...(init ?? {}), bypassCustomProtocolHandlers: true })
          : undefined,
    }),
    appVersion: typeof app?.getVersion === 'function' ? app.getVersion() : undefined,
    solveOtpChallenge: createElectronOtpChallengeSolver({
      getParentWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      createWindow: (parent) =>
        new BrowserWindow({
          width: 420,
          height: 360,
          parent: parent ?? undefined,
          modal: Boolean(parent),
          show: true,
          resizable: false,
          minimizable: false,
          maximizable: false,
          autoHideMenuBar: true,
          title: getDesktopNativeStrings().securityVerifyTitle,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
          },
        }),
    }),
    });
  ipcMain.removeHandler('relay:account-cached-status');
  ipcMain.handle('relay:account-cached-status', () => relayAccountService.getCachedStatus());
  ipcMain.removeHandler('relay:account-status');
  ipcMain.handle('relay:account-status', () => relayAccountService.getStatus());
  ipcMain.removeHandler('relay:account-login');
  ipcMain.handle(
    'relay:account-login',
    (_event, input: { controlPlaneUrl?: string; email: string; password: string }) =>
      relayAccountService.login(input),
  );
  ipcMain.removeHandler('relay:request-otp');
  ipcMain.handle(
    'relay:request-otp',
    (_event, input: { controlPlaneUrl?: string; email: string }) =>
      relayAccountService.requestOtp(input),
  );
  ipcMain.removeHandler('relay:verify-otp');
  ipcMain.handle(
    'relay:verify-otp',
    (_event, input: { controlPlaneUrl?: string; email: string; code: string }) =>
      relayAccountService.verifyOtp(input),
  );
  ipcMain.removeHandler('relay:create-pre-auth-key');
  ipcMain.handle(
    'relay:create-pre-auth-key',
    (_event, input?: { ttlSec?: number; expectedInstallId?: string }) =>
      relayAccountService.createPreAuthKey(input),
  );
  ipcMain.removeHandler('relay:rename-instance');
  ipcMain.handle(
    'relay:rename-instance',
    (_event, input: { instanceId: string; displayName: string | null }) =>
      relayAccountService.renameInstance(input),
  );
  ipcMain.removeHandler('relay:update-instance-routes');
  ipcMain.handle(
    'relay:update-instance-routes',
    (_event, input: { instanceId: string; endpoints: readonly Record<string, unknown>[]; routePolicy?: string }) =>
      relayAccountService.updateInstanceRoutes(input as Parameters<typeof relayAccountService.updateInstanceRoutes>[0]),
  );
  ipcMain.removeHandler('relay:upsert-direct-instance');
  ipcMain.handle(
    'relay:upsert-direct-instance',
    (
      _event,
      input: {
        installId: string;
        hostname?: string;
        displayName?: string | null;
        endpoints: readonly Record<string, unknown>[];
        routePolicy?: string;
      },
    ) =>
      relayAccountService.upsertDirectInstance(input as Parameters<typeof relayAccountService.upsertDirectInstance>[0]),
  );
  ipcMain.removeHandler('relay:unbind-instance');
  ipcMain.handle(
    'relay:unbind-instance',
    (_event, input: { instanceId: string }) =>
      relayAccountService.unbindInstance(input),
  );
  ipcMain.removeHandler('relay:revoke-device');
  ipcMain.handle(
    'relay:revoke-device',
    (_event, input: { deviceId: string }) =>
      relayAccountService.revokeDevice(input),
  );
  ipcMain.removeHandler('relay:disconnect-session');
  ipcMain.handle(
    'relay:disconnect-session',
    (_event, input: { deviceId: string }) =>
      relayAccountService.disconnectSession(input),
  );
  ipcMain.removeHandler('relay:update-gateway-access');
  ipcMain.handle(
    'relay:update-gateway-access',
    (_event, input: { admittedInstanceIds: readonly string[] }) =>
      relayAccountService.updateGatewayAccess(input),
  );
  ipcMain.removeHandler('relay:reauthorize-device');
  ipcMain.handle('relay:reauthorize-device', () => relayAccountService.reauthorizeThisDevice());
  ipcMain.removeHandler('relay:account-logout');
  ipcMain.handle('relay:account-logout', () => relayAccountService.logout());
  ipcMain.removeHandler('relay:refresh-instances');
  ipcMain.handle('relay:refresh-instances', () => relayAccountService.refreshInstances());
  ipcMain.removeHandler('relay:connect-instance');
  ipcMain.handle(
    'relay:connect-instance',
    (_event, input: { instanceId: string; gwPubKeyHex?: string; keyEpoch?: number; label?: string; forceRefreshPop?: boolean; allowDisplacedReclaim?: boolean }) =>
      relayAccountService.connectInstance(input),
  );
  ipcMain.removeHandler('relay:disconnect-instance');
  ipcMain.handle('relay:disconnect-instance', (_event, instanceId: string) =>
    relayAccountService.disconnectInstance(instanceId),
  );
  ipcMain.removeHandler('relay:is-tunnel-connected');
  ipcMain.handle('relay:is-tunnel-connected', (_event, instanceId: string) =>
    relayAccountService.isTunnelConnected(instanceId),
  );
  ipcMain.removeHandler('relay:ping-tunnel');
  ipcMain.handle('relay:ping-tunnel', (_event, instanceId: string, timeoutMs?: number) =>
    relayAccountService.pingTunnel(instanceId, timeoutMs),
  );
  ipcMain.removeHandler('relay:rpc-open');
  ipcMain.handle('relay:rpc-open', (_event, wsUrl: string) =>
    relayAccountService.openRpcSocket(wsUrl, (ev) => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.send('relay:rpc-event', ev);
      }
    }),
  );
  ipcMain.removeHandler('relay:rpc-send');
  ipcMain.handle('relay:rpc-send', (_event, socketId: number, data: string) =>
    relayAccountService.sendRpcSocket(socketId, data),
  );
  ipcMain.removeHandler('relay:rpc-close');
  ipcMain.handle('relay:rpc-close', (_event, socketId: number, code?: number, reason?: string) =>
    relayAccountService.closeRpcSocket(socketId, code, reason),
  );
  let lazyStateBackupStore: ReturnType<typeof createStateBackupStore> | null = null;
  const getStateBackupStore = () => {
    if (!lazyStateBackupStore) {
      lazyStateBackupStore = createStateBackupStore({
        backupDir: path.join(app.getPath('userData'), 'backups'),
      });
    }
    return lazyStateBackupStore;
  };
  ipcMain.removeHandler('state:backup-snapshot');
  ipcMain.handle('state:backup-snapshot', (_event, snapshot: BackupSnapshotInput) =>
    getStateBackupStore().saveSnapshot(snapshot),
  );

  let lazyUpdater: ReturnType<typeof createAppUpdater> | null = null;
  const getUpdater = () => {
    if (!lazyUpdater) {
      let nativeAutoUpdater: ElectronAutoUpdaterLike | null = null;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod = require('electron-updater') as { autoUpdater?: ElectronAutoUpdaterLike };
        nativeAutoUpdater = mod?.autoUpdater ?? null;
        // gate-degrade: 未安装或开发环境缺失 electron-updater 时降级为清单检查 + 官网外链下载
      } catch {
        nativeAutoUpdater = null;
      }
      lazyUpdater = createAppUpdater({
        currentVersion: app.getVersion(),
        updateOrigin: process.env.FLUX_UPDATE_ORIGIN || DEFAULT_UPDATE_ORIGIN,
        autoUpdater: nativeAutoUpdater,
        updatesDir: path.join(app.getPath('userData'), 'updates'),
        launchInstaller: createDesktopInstallerLauncher({
          platform: process.platform,
          spawnExe: (filePath) => {
            spawn(filePath, [], { detached: true, stdio: 'ignore' }).unref();
          },
          openPath: (filePath) => shell.openPath(filePath),
          quitApp: () => {
            setImmediate(() => {
              app.quit();
            });
          },
        }),
        openExternal: (url) => shell.openExternal(url),
        prepareForQuit: options?.onPrepareForQuit,
        onStateChange: (nextState: AppUpdateState) => {
          if (!mainWindow.isDestroyed()) {
            mainWindow.webContents.send('update:state-changed', nextState);
          }
        },
      });
    }
    return lazyUpdater;
  };
  ipcMain.removeHandler('update:get-state');
  ipcMain.handle('update:get-state', () => getUpdater().getState());
  ipcMain.removeHandler('update:check');
  ipcMain.handle('update:check', (_event, opts?: { locale?: UpdateLocale }) =>
    getUpdater().checkForUpdates(opts),
  );
  ipcMain.removeHandler('update:download');
  ipcMain.handle('update:download', () => getUpdater().downloadUpdate());
  ipcMain.removeHandler('update:install');
  ipcMain.handle('update:install', () => getUpdater().quitAndInstall());
  ipcMain.removeHandler('update:open-url');
  ipcMain.handle('update:open-url', (_event, url: string) => {
    const allowedOrigin = [process.env.FLUX_UPDATE_ORIGIN || DEFAULT_UPDATE_ORIGIN];
    if (typeof url === 'string' && isTrustedDownloadUrl(url, allowedOrigin)) {
      return shell.openExternal(url);
    }
    return false;
  });
  ipcMain.removeHandler('gateway:clear-cookie');
  ipcMain.handle('gateway:clear-cookie', (_event, originOrUrl: string) => {
    const normalized = normalizeGatewayBaseUrl(typeof originOrUrl === 'string' ? originOrUrl : '');
    if (!normalized) return false;
    cookiePool.clear(normalized);
    return true;
  });

  const mediaStreamController = createMediaStreamController({
    getGatewayAuth: (targetOrigin?: string) => cookiePool.getSnapshot(targetOrigin),
    getFallbackCwd: () => process.cwd(),
    fetchImpl: relayBridge.fetchImpl,
  });
  if (activeMediaSlot) {
    activeMediaSlot.controller = mediaStreamController;
  } else {
    const slot: MediaControllerSlot = { controller: mediaStreamController };
    activeMediaSlot = slot;
    if (typeof protocol?.handle === 'function') {
      protocol.handle(HERMES_MEDIA_SCHEME, (request) =>
        slot.controller.handleProtocolRequest(request),
      );
    }
  }

  const previewProtocolController = createPreviewProtocolController({
    getGatewayAuth: (targetOrigin?: string) => cookiePool.getSnapshot(targetOrigin),
    getFallbackCwd: () => process.cwd(),
    fetchImpl: relayBridge.fetchImpl,
  });
  if (activePreviewSlot) {
    activePreviewSlot.controller = previewProtocolController;
  } else {
    const previewSlot: PreviewControllerSlot = { controller: previewProtocolController };
    activePreviewSlot = previewSlot;
    if (typeof protocol?.handle === 'function') {
      protocol.handle(HERMES_PREVIEW_SCHEME, (request) =>
        previewSlot.controller.handleProtocolRequest(request),
      );
    }
  }

  ipcMain.removeHandler('media:resolve-stream-url');
  ipcMain.handle('media:resolve-stream-url', (_event, options: {
    filePath: string;
    gatewayUrl?: string;
    profile?: string;
    sessionId?: string;
  }) => {
    return mediaStreamController.buildStreamUrl(options);
  });

  ipcMain.removeHandler('preview:register-session');
  ipcMain.handle('preview:register-session', (_event, options: RegisterPreviewSessionOptions) => {
    return previewProtocolController.registerSession(options);
  });

  ipcMain.removeHandler('preview:revoke-session');
  ipcMain.handle('preview:revoke-session', (_event, token: string) => {
    previewProtocolController.revokeSession(token);
  });
  /**
   * 渲染进程日志转发。
   *
   * 设计意图 (Why):
   *   渲染层跑在独立进程里，它看到的 RPC 错误、解析异常与状态迁移
   *   只有主进程能写进同一个日志文件。用 send（单向）而不是 invoke，
   *   避免每次打日志都产生一次 IPC 往返。
   *
   * 约束 (Rules):
   *   必须校验形状后再落盘，防止渲染层被注入后写入任意内容。
   */
  ipcMain.on('log:append', (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const rec = payload as Partial<LogRecord>;
    if (typeof rec.message !== 'string' || typeof rec.scope !== 'string') return;
    const level = rec.level;
    if (level !== 'error' && level !== 'warn' && level !== 'info' && level !== 'debug' && level !== 'trace') return;
    appendExternalLogRecord({
      ts: typeof rec.ts === 'number' ? rec.ts : Date.now(),
      iso: typeof rec.iso === 'string' ? rec.iso : new Date().toISOString(),
      level,
      scope: rec.scope,
      message: rec.message,
      data: rec.data,
    });
  });

  ipcMain.handle('log:get-dir', () => getLogDir());

  // Window management IPC
  ipcMain.handle('window:minimize', () => {
    mainWindow.minimize();
  });

  /**
   * 设计意图 (Why)：全屏（macOS 绿点 / F11 / setFullScreen）与最大化在标题栏共用同一个
   *   "最大化/还原"按钮。全屏态下该按钮必须是退出全屏的唯一显式出口，否则按钮完全失活。
   * 防范的历史坑 (Pitfall)：历史实现只判断 isMaximized()，全屏窗口下两个分支都不命中
   *   —— unmaximize() 对全屏无效、maximize() 被系统忽略，用户点按钮毫无反应。
   * 约束与规则 (Rules)：三向决策由 windowControl.resolveWindowToggle 统一裁定（可单测）；
   *   本函数只执行副作用。返回值必须回读窗口真值，禁止硬编码，否则图标与窗口态撕裂。
   */
  ipcMain.handle('window:maximize', () => {
    const decision = resolveWindowToggle({
      isFullScreen: mainWindow.isFullScreen(),
      isMaximized: mainWindow.isMaximized(),
    });
    if (decision === 'exit-full-screen') {
      mainWindow.setFullScreen(false);
    } else if (decision === 'unmaximize') {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
    // 退出全屏是异步过渡，此处读到的可能是过渡中的旧值；leave-full-screen 事件会广播
    // 过渡完成后的真值，因此这里只保证"不会永久停在与窗口态相反的一侧"。
    return readTitlebarMaximized(mainWindow);
  });

  ipcMain.handle('window:unmaximize', () => {
    mainWindow.unmaximize();
  });

  ipcMain.handle('window:close', () => {
    mainWindow.close();
  });

  ipcMain.handle('window:is-maximized', () => {
    // 全屏与最大化共享标题栏"还原"图标语义，只报 isMaximized() 会让启动/重同步
    // 把全屏窗口的图标打回"最大化"，与窗口实际状态不符。
    return readTitlebarMaximized(mainWindow);
  });

  ipcMain.handle('window:is-fullscreen', () => {
    return mainWindow.isDestroyed() ? false : mainWindow.isFullScreen();
  });

  ipcMain.handle('window:activate', () => {
    if (!mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      mainWindow.webContents.focus();
    }
  });

  // System & Platform Info
  const getSystemLocales = () => resolveDesktopSystemLocales({ getPreferredSystemLanguages: () => app.getPreferredSystemLanguages?.() ?? [], getLocale: () => app.getLocale?.() ?? '' });
  ipcMain.on('system:get-locales-sync', (event) => { event.returnValue = getSystemLocales(); });
  ipcMain.on('system:set-locale', (_event, lang: unknown) => { if (typeof lang === 'string') setDesktopActiveLang(lang); });
  ipcMain.handle('system:get-info', () => ({ platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux', arch: process.arch, osVersion: process.getSystemVersion?.() || 'unknown', appVersion: app.getVersion(), isDesktop: true, isMobile: false, isWeb: false, systemLocales: getSystemLocales().locales }));

  // Desktop Native Clipboard Bridge (100% reliable copy without focus restriction)
  ipcMain.handle('clipboard:write-text', (_event, text: string) => {
    try {
      clipboard.writeText(typeof text === 'string' ? text : String(text || ''));
      return true;
    } catch (err) {
      console.error('[Hermes Flux] clipboard.writeText failed:', err);
      return false;
    }
  });

  ipcMain.handle('clipboard:read-text', () => {
    try {
      return clipboard.readText();
    } catch {
      return '';
    }
  });

  ipcMain.handle('gateway:get-default-config', () => {
    return {
      // 开源项目不内置默认网关地址：只能来自用户在连接面板或网关配置中的显式输入
      url: '',
      key: '',
      profile: process.env.HERMES_PROFILE || 'default',
    };
  });

  ipcMain.handle(
    'gateway:authenticate',
    async (_event, options: { url: string; username?: string; password?: string; probeOnly?: boolean; timeoutMs?: number; failFastOnMissingCredentials?: boolean }) => {
      const baseUrl = normalizeGatewayBaseUrl(options.url);
      if (!baseUrl) {
        return { ok: false, authError: true, message: coreT('gateway.urlRequired', undefined, getDesktopActiveLang()), latency: 0 };
      }

      const effectiveTimeoutMs = options.timeoutMs ?? (options.probeOnly ? 1_200 : 10_000);
      const parsedRelay = parseRelaySyntheticOrigin(baseUrl);
      const hasEnsureConnected = typeof relayAccountService.ensureConnected === 'function';
      if (parsedRelay && (hasEnsureConnected || !relayBridge.manager.getClient(parsedRelay.instanceId)?.isConnected())) {
        const relayConnectTimeoutMs = Math.max(effectiveTimeoutMs, 10_000);
        let connectTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          const relayRes = await Promise.race([
            hasEnsureConnected
              ? relayAccountService.ensureConnected(baseUrl)
              : relayAccountService.connectInstance({
                  instanceId: parsedRelay.instanceId,
                  allowDisplacedReclaim: false,
                }),
            new Promise<{ ok: false; error: string }>((resolve) => {
              connectTimer = setTimeout(() => {
                resolve({ ok: false, error: `Relay connect timed out after ${relayConnectTimeoutMs}ms` });
              }, relayConnectTimeoutMs);
            }),
          ]);
          if (!relayRes.ok) {
            const errMsg = relayRes.error || coreT('gateway.relayTunnelFailed', undefined, getDesktopActiveLang());
            return {
              ok: false,
              ...(classifyConnectionError(errMsg) === 'auth' ? { authError: true } : {}),
              message: errMsg,
              latency: relayConnectTimeoutMs,
            };
          }
        } finally {
          if (connectTimer) clearTimeout(connectTimer);
        }
      }
      const start = Date.now();
      const remainingFetchMs = Math.max(1, effectiveTimeoutMs);
      try {
        // Dashboard flow: GET /api/status (keep fetch + body read under same deadline)
        const statusAc = new AbortController();
        const statusTimer = setTimeout(() => statusAc.abort(), remainingFetchMs);
        let statusRes: Response;
        let latency: number;
        let statusData: Record<string, unknown>;
        try {
          statusRes = await relayBridge.fetchImpl(`${baseUrl}/api/status`, {
            headers: { Accept: 'application/json' },
            signal: statusAc.signal,
          });
          latency = Date.now() - start;
          if (!statusRes.ok) {
            await cancelResponseBody(statusRes);
            const isAuthStatus = statusRes.status === 401 || statusRes.status === 403;
            return {
              ok: false,
              ...(isAuthStatus ? { authError: true } : {}),
              message: coreT('gateway.httpError', { status: statusRes.status }, getDesktopActiveLang()),
              latency,
            };
          }
          // gate-degrade: 路径越界判定失败一律按不安全处理（返回 false），这是安全默认值
          statusData = asRecord(await statusRes.json().catch(() => ({})));
        } finally {
          clearTimeout(statusTimer);
        }
        const preLoginStatus = parseGatewayStatusSnapshot(statusData);
        const { authRequired } = preLoginStatus;

        if (options.probeOnly) {
          if (options.failFastOnMissingCredentials && authRequired) {
            return {
              ok: false,
              authError: true,
              authRequired: true,
              hasReusableSession: false,
              message: coreT('gateway.authRequired', undefined, getDesktopActiveLang()),
              latency,
              ...toGatewayAuthStatusFields(preLoginStatus),
            };
          }
          return {
            ok: true,
            message: `Probe ok (${latency}ms)`,
            latency,
            ...toGatewayAuthStatusFields(preLoginStatus),
            authRequired,
            hasReusableSession: false,
          };
        }

        if (!authRequired) {
          cookiePool.clear(baseUrl);
          return {
            ok: true,
            message: coreT('gateway.directReady', { latency }, getDesktopActiveLang()),
            latency,
            ...toGatewayAuthStatusFields(preLoginStatus),
          };
        }

        if (!options.username || !options.password) {
          return {
            ok: false,
            authError: true,
            message: coreT('gateway.authRequired', undefined, getDesktopActiveLang()),
            latency,
          };
        }

        // Password login in Node environment
        const loginRes = await fetchWithTimeout(
          `${baseUrl}/auth/password-login`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              Origin: baseUrl,
            },
            body: JSON.stringify({
              username: options.username,
              password: options.password,
              provider: 'basic',
            }),
          },
          10_000,
          relayBridge.fetchImpl,
        );

        if (loginRes.status === 401 || loginRes.status === 403) {
          await cancelResponseBody(loginRes);
          cookiePool.clear(baseUrl);
          return { ok: false, authError: true, message: coreT('gateway.authFailed', { status: loginRes.status }, getDesktopActiveLang()), latency };
        }
        if (!loginRes.ok) {
          await cancelResponseBody(loginRes);
          cookiePool.clear(baseUrl);
          return { ok: false, message: coreT('gateway.loginError', { status: loginRes.status }, getDesktopActiveLang()), latency };
        }

        // 仅保留 name=value 段，避免把 Path/HttpOnly/SameSite 属性带入后续 Cookie 请求头
        const cookies = extractCookieHeader(loginRes.headers);
        await cancelResponseBody(loginRes);
        cookiePool.set(baseUrl, cookies);

        // Mint WS Ticket
        const ticketRes = await fetchWithTimeout(
          `${baseUrl}/api/auth/ws-ticket`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              Cookie: cookies,
              Origin: baseUrl,
            },
          },
          10_000,
          relayBridge.fetchImpl,
        );

        if (!ticketRes.ok) {
          await cancelResponseBody(ticketRes);
          return {
            ok: false,
            ...(ticketRes.status === 401 || ticketRes.status === 403 ? { authError: true } : {}),
            message: coreT('gateway.ticketFailed', { status: ticketRes.status }, getDesktopActiveLang()),
            latency,
          };
        }

        // gate-degrade: 文件预览读取失败时由调用方渲染"无法预览"错误态
        const ticketData = asRecord(await ticketRes.json().catch(() => ({})));
        const ticket = typeof ticketData.ticket === 'string' ? ticketData.ticket : undefined;
        const finalStatus = await refreshAuthenticatedGatewayStatus({
          baseUrl,
          preLogin: preLoginStatus,
          cookies,
          timeoutMs: 5_000,
          fetchStatus: (url, headers, signal) => relayBridge.fetchImpl(url, { headers, signal }),
        });
        return {
          ok: true,
          ticket,
          message: formatGatewayAuthSuccessMessage(latency, finalStatus, getDesktopActiveLang()),
          latency,
          ...toGatewayAuthStatusFields(finalStatus),
        };
      } catch (err: unknown) {
        const errMessage = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          message: coreT('gateway.networkFailed', { error: errMessage || coreT('gateway.unreachable', undefined, getDesktopActiveLang()) }, getDesktopActiveLang()),
          latency: Date.now() - start,
        };
      }
    }
  );

  // HTTP REST Proxy (bypasses browser CORS / cookie constraints in desktop)
  // 【设计意图 (Why)】
  // Electron 渲染层运行在 file:// 协议沙箱中，直接 fetch 跨域调用网关会被浏览器剥离 Cookie。
  // 主进程作为受信任的 Node.js 宿主，不受浏览器 Cookie 策略约束。
  // 【防范的陷阱 (Pitfall)】
  // 必须把登录提取的 activeGatewayCookies 持久化并自动注入请求头，否则网关会返回 401 Unauthorized (reason: no_cookie)。
  const ensureRelayConnectedForUrl = async (
    rawUrl: string,
    opts?: { forceRefreshPop?: boolean },
  ): Promise<void> => {
    const res = await relayAccountService.ensureConnected(rawUrl, opts);
    if (!res.ok) {
      throw new Error(res.error || 'Relay tunnel connect failed');
    }
  };

  const isRecoverableRelayTransportError = classifyRecoverableRelayTransportError;

  ipcMain.handle('gateway:http-proxy', async (_event, options: {
    baseUrl: string;
    path: string;
    method?: string;
    token?: string;
    ticket?: string;
    body?: unknown;
    params?: unknown;
    headers?: Readonly<Record<string, string>>;
    maxInlineBytes?: number;
    timeoutMs?: number;
    noRetry?: boolean;
  }) => {
    const { baseUrl: base, fullUrl } = validateGatewayProxyTarget({
      baseUrl: options.baseUrl,
      path: options.path,
      params: options.params,
    });

    await ensureRelayConnectedForUrl(fullUrl);

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Origin: base,
    };
    const scopedCookies = cookiePool.getForUrl(fullUrl);
    if (scopedCookies) {
      headers['Cookie'] = scopedCookies;
    }
    if (options.token) {
      headers['Authorization'] = `Bearer ${options.token}`;
    }
    if (options.ticket) {
      headers['X-WS-Ticket'] = options.ticket;
    }
    if (options.headers && typeof options.headers === 'object') {
      for (const [k, v] of Object.entries(options.headers)) {
        if (k.toLowerCase() === 'x-hermes-flux-enroll' && typeof v === 'string' && v.trim() === '1') {
          headers['X-Hermes-Flux-Enroll'] = '1';
        }
      }
    }

    const httpMethod = (options.method || 'GET').trim().toUpperCase();
    const isIdempotentMethod = httpMethod === 'GET' || httpMethod === 'HEAD' || httpMethod === 'OPTIONS';
    const allowRelayAutoRetry = !options.noRetry && isIdempotentMethod;

    const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) ? Math.min(120_000, Math.max(5_000, Math.floor(options.timeoutMs))) : 30_000;
    const fetchOptions: RequestInit = {
      method: httpMethod,
      headers,
      redirect: 'manual',
      // 【规则】必须带超时：REST 代理无超时会让调用方的在途锁（如提供商绑定合流）永久占用，
      //   界面从此点不动，只能重启。超时统一按一次网关往返的上限处理。
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (options.body && httpMethod !== 'GET') {
      headers['Content-Type'] = 'application/json';
      fetchOptions.body = JSON.stringify(options.body);
    }

    let res: Response;
    try {
      res = await relayBridge.fetchImpl(fullUrl, fetchOptions);
    } catch (fetchErr) {
      const recovery = parseRelaySyntheticOrigin(fullUrl)
        ? isRecoverableRelayTransportError(fetchErr)
        : { recoverable: false, forceRefreshPop: false };
      if (!allowRelayAutoRetry || !recovery.recoverable) {
        throw fetchErr;
      }
      await ensureRelayConnectedForUrl(fullUrl, { forceRefreshPop: recovery.forceRefreshPop });
      res = await relayBridge.fetchImpl(fullUrl, {
        ...fetchOptions,
        signal: AbortSignal.timeout(timeoutMs),
      });
    }
    if (res.status >= 300 && res.status < 400) {
      await cancelResponseBody(res);
      assertNoProxyRedirect(fullUrl, res);
    }
    if (!res.ok) {
      // 网关的错误语义全在 JSON 的 detail 里（"base_url must include scheme and host"、
      // "The endpoint rejected the API key."）。只抛状态码会让用户看到 400 却不知道为什么。
      const raw = await res.text().catch(() => '');
      let detail = '';
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const obj = parsed as { detail?: unknown; error?: unknown };
          if (typeof obj.detail === 'string') {
            detail = obj.detail;
          } else if (typeof obj.error === 'string') {
            detail = obj.error;
          }
        }
      // gate-degrade: 非 JSON 的错误页（反向代理 502 等）没有 detail，保留状态码即可
      } catch {
        // 非 JSON 的错误页没有 detail，保留状态码即可。
      }
      throw new Error(`HTTP ${res.status}: ${detail || res.statusText}`);
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      return await res.json();
    }
    // 图像与可内联音视频/字体/WASM 二进制自动转换为 Base64 Data URL（排除 text/html SPA fallback 页误判，上限 50MB）
    const rawMime = contentType.split(';')[0].trim();
    const isMediaContentType =
      rawMime.startsWith('image/') ||
      rawMime.startsWith('video/') ||
      rawMime.startsWith('audio/') ||
      rawMime.startsWith('font/') ||
      rawMime.startsWith('application/font-') ||
      rawMime === 'application/vnd.ms-fontobject' ||
      rawMime === 'application/wasm';
    const detectedExtMime =
      detectPreviewBinaryMimeFromRequestPath(options.path) ??
      detectMediaMimeFromRequestPath(options.path);
    if (isMediaContentType || (detectedExtMime !== null && !rawMime.includes('text/html'))) {
      const maxInlineLimit =
        typeof options.maxInlineBytes === 'number' &&
        Number.isFinite(options.maxInlineBytes) &&
        options.maxInlineBytes > 0
          ? Math.min(options.maxInlineBytes, 50 * 1024 * 1024)
          : 50 * 1024 * 1024;
      const contentLengthHeader = res.headers.get('content-length');
      const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
      if (Number.isFinite(declaredLength) && declaredLength > maxInlineLimit) {
        await cancelResponseBody(res);
        throw new Error('HTTP 413: Media file exceeds maximum 50MB inline preview limit');
      }
      const arrayBuffer = await res.arrayBuffer();
      if (arrayBuffer.byteLength > maxInlineLimit) {
        throw new Error('HTTP 413: Media file exceeds maximum 50MB inline preview limit');
      }
      const base64 = Buffer.from(arrayBuffer).toString('base64');
      const mime = isMediaContentType ? rawMime : detectedExtMime!;
      return `data:${mime};base64,${base64}`;
    }
    return await res.text();
  });

  // Shell & Dialogs
  ipcMain.handle('shell:open-external', async (_event, target: string, content?: string) => {
    if (!target || typeof target !== 'string') return;
    if (target.startsWith('http://') || target.startsWith('https://')) {
      await shell.openExternal(target);
      return;
    }

    try {
      // 1. Direct local physical file check
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        await shell.openPath(path.resolve(target));
        return;
      }
      // 2. Relative to process cwd
      const relPath = path.resolve(process.cwd(), target);
      if (fs.existsSync(relPath) && fs.statSync(relPath).isFile()) {
        await shell.openPath(relPath);
        return;
      }
      // 3. Project prefix stripped (e.g. /opt/data/projects/hermes-flux/...)
      const normalized = target.replace(/\\/g, '/');
      const matchProject = normalized.match(/hermes-flux\/(.+)$/);
      if (matchProject) {
        const subPath = path.resolve(process.cwd(), matchProject[1]);
        if (fs.existsSync(subPath) && fs.statSync(subPath).isFile()) {
          await shell.openPath(subPath);
          return;
        }
      }

      // 4. Remote workspace file fallback: hash-isolated read-only snapshot in temp directory
      if (typeof content === 'string' && content.length > 0) {
        const contentBuffer = Buffer.from(content, 'utf-8');
        // Protection: 20MB upper limit
        if (contentBuffer.length > 20 * 1024 * 1024) {
          throw new Error('File exceeds maximum preview limit (20MB)');
        }

        // Safe filename stripping path traversal
        const rawBase = path.basename(target.replace(/\\/g, '/')) || 'preview.txt';
        const safeBaseName = rawBase.replace(/[^a-zA-Z0-9._-]/g, '_');
        const ext = path.extname(safeBaseName).toLowerCase();

        // Security rule: Prohibit directly launching executable scripts
        if (['.exe', '.bat', '.cmd', '.sh', '.ps1', '.vbs', '.msi'].includes(ext)) {
          throw new Error('Opening executable scripts externally is prohibited for security');
        }

        // Hash isolation to prevent collision & Windows EBUSY locks
        const pathHash = crypto.createHash('md5').update(target).digest('hex').slice(0, 8);
        const tempDir = path.join(app.getPath('temp'), 'hermes-preview', pathHash);
        fs.mkdirSync(tempDir, { recursive: true });

        const tempFilePath = path.join(tempDir, safeBaseName);
        // Write as read-only snapshot
        fs.writeFileSync(tempFilePath, contentBuffer);
        await shell.openPath(tempFilePath);
        return;
      }
    } catch (err) {
      console.warn('[IPC shell:open-external] Failed to open path:', err);
    }
  });

  ipcMain.handle('dialog:open-file', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'],
    });
    return result.filePaths;
  });

  // Helper: Read physical file with image binary Base64 Data URL detection & memory size protection
  // 【设计意图 (Why)】
  // 如果读取的是 PNG/JPG/SVG 等图片，直接用 utf8 读取会导致乱码甚至字节损坏；
  // 必须将其转为 data:image/...;base64,... Data URL 形式，以便前端 <img> 标签直接渲染并安全下载。
  // 【防范的陷阱 (Pitfall)】
  // 严禁将图片二进制作为 utf8 字符串返回，否则在写入或渲染时会导致二进制签名丢失。
  // 必须对读取文件的大小进行严格限制（50MB），严禁直接读入超大文件导致 Node.js / V8 进程 OOM 崩溃。
  // 必须进行物理路径安全校验，防止恶意通过 ../ 路径遍历读取系统密码等敏感目录。
  // 【约束与规则 (Rules)】
  // 限制单文件读取上限为 50MB，超出上限返回 null。
  const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50MB

  const hasEnvSecretSegment = (raw: string): boolean =>
    raw
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
      .some((seg) => {
        const lower = seg.trim().toLowerCase();
        return lower === '.env' || (lower.startsWith('.env.') && lower !== '.env.example');
      });

  const isSafeReadablePath = (targetFile: string): boolean => {
    try {
      if (!targetFile || targetFile.includes('\0') || hasEnvSecretSegment(targetFile)) {
        return false;
      }
      const resolved = path.resolve(targetFile);
      if (hasEnvSecretSegment(resolved)) {
        return false;
      }
      const real = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
      if (hasEnvSecretSegment(real)) {
        return false;
      }
      const cwd = process.cwd();
      const tempDir = app.getPath('temp');
      const userDataDir = app.getPath('userData');

      // 允许当前工作区目录及其子目录、应用临时目录、应用数据目录
      const isInside = (parent: string, child: string) => {
        const rel = path.relative(parent, child);
        return !rel.startsWith('..') && !path.isAbsolute(rel);
      };

      if (isInside(cwd, real) || isInside(tempDir, real) || isInside(userDataDir, real)) {
        return true;
      }
      return false;
    // gate-degrade: 目录列举失败时返回空清单由 UI 提示，异常细节已在上层日志记录
    } catch {
      return false;
    }
  };

  const readPhysicalFileSafely = (absoluteFilePath: string): string | null => {
    try {
      if (!fs.existsSync(absoluteFilePath)) return null;
      const stat = fs.statSync(absoluteFilePath);
      if (!stat.isFile() || stat.size > MAX_FILE_SIZE_BYTES) {
        return null;
      }

      const binaryMime = detectPreviewBinaryMimeFromRequestPath(absoluteFilePath);
      if (binaryMime) {
        const buffer = fs.readFileSync(absoluteFilePath);
        return `data:${binaryMime};base64,${buffer.toString('base64')}`;
      }

      return fs.readFileSync(absoluteFilePath, 'utf8');
    } catch (err) {
      // gate-degrade: 文件预览读取失败由调用方渲染"无法预览"错误态
      console.warn('[Hermes Flux] read-file failed:', absoluteFilePath, err);
      return null;
    }
  };

  // Local File System Read for Inspection Pod
  ipcMain.handle('fs:read-file', async (_event, targetPath: string) => {
    if (!targetPath || typeof targetPath !== 'string' || targetPath.includes('\0') || hasEnvSecretSegment(targetPath)) {
      return null;
    }
    try {
      const cwd = process.cwd();

      // 1. Direct path check (with safe path boundary validation)
      if (isSafeReadablePath(targetPath)) {
        const directResult = readPhysicalFileSafely(path.resolve(targetPath));
        if (directResult !== null) return directResult;
      }

      // 2. Normalize separators
      const normalized = targetPath.replace(/\\/g, '/');
      if (isSafeReadablePath(normalized)) {
        const normResult = readPhysicalFileSafely(path.resolve(normalized));
        if (normResult !== null) return normResult;
      }

      // 3. Search relative to current working directory or known workspace root
      const relPath = path.resolve(cwd, targetPath);
      if (isSafeReadablePath(relPath)) {
        const relResult = readPhysicalFileSafely(relPath);
        if (relResult !== null) return relResult;
      }

      // 4. Relative to targetPath stripped of remote prefixes (e.g. /path/to/hermes-flux/ or hermes-aura/)
      const matchProject = normalized.match(/(?:hermes-flux|hermes-aura)\/(.+)$/);
      if (matchProject) {
        const subPath = path.resolve(cwd, matchProject[1]);
        if (isSafeReadablePath(subPath)) {
          const subResult = readPhysicalFileSafely(subPath);
          if (subResult !== null) return subResult;
        }
      }

      // 5. Look for matching file basename across typical project directories (docs, packages, etc.)
      const baseName = path.basename(normalized);
      if (baseName && baseName.length > 2) {
        const candidateDirs = [
          path.join(cwd, 'docs'),
          path.join(cwd, 'packages', 'desktop', 'src', 'renderer'),
          path.join(cwd, 'release'),
        ];
        for (const dir of candidateDirs) {
          const candidatePath = path.join(dir, baseName);
          if (isSafeReadablePath(candidatePath)) {
            const candResult = readPhysicalFileSafely(candidatePath);
            if (candResult !== null) return candResult;
          }
        }
      }

      // 6. Fallback to arbitrary safe user workspace files outside process.cwd()
      const safeWorkspaceFile = resolveSafeLocalSourceFile(targetPath, cwd);
      if (safeWorkspaceFile) {
        const safeResult = readPhysicalFileSafely(safeWorkspaceFile);
        if (safeResult !== null) return safeResult;
      }

      return null;
    } catch (err) {
      // gate-degrade: 目录列举失败时返回空清单由 UI 提示，异常细节在此记录
      console.warn('[Hermes Flux] list-directory failed:', err);
      return null;
    }
  });

  // Local File System Save / Download for Inspection Pod
  // 【设计意图 (Why)】
  // 用户在右侧检查舱点击下载时，调出系统原生保存文件对话框，允许用户自由挑选保存位置。
  // 【防范的陷阱 (Pitfall)】
  // 对于 Base64 Data URL（如图片），必须将其正确解码为 Buffer 真实二进制写入，严禁写成纯文本。
  // 【约束与规则 (Rules)】
  // 支持 canceled 状态回传，避免取消保存被误判为报错。
  const writeSaveItemToPath = async (
    options: SaveFileItemOptions,
    targetFilePath: string,
  ): Promise<{ success: boolean; filePath?: string; error?: string }> => {
    const remoteTarget =
      options.remoteUrl ||
      (options.content.startsWith('http://') || options.content.startsWith('https://')
        ? options.content
        : '');

    if (options.sourcePath) {
      const safeWsFile = resolveSafeLocalSourceFile(options.sourcePath, process.cwd());
      const absSource =
        safeWsFile ||
        (isSafeReadablePath(options.sourcePath) ? path.resolve(options.sourcePath) : null);
      if (absSource && fs.existsSync(absSource) && fs.statSync(absSource).isFile()) {
        fs.copyFileSync(absSource, targetFilePath);
        return { success: true, filePath: targetFilePath };
      }
      if (!remoteTarget && !options.content) {
        return { success: false, error: coreT('file.cannotReadSource', undefined, getDesktopActiveLang()) };
      }
    }

    if (remoteTarget) {
      let parsedRemote: URL;
      try {
        parsedRemote = new URL(remoteTarget);
      // gate-degrade: 非法远程 URL 直接返回错误
      } catch {
        return { success: false, error: coreT('file.invalidRemoteUrl', undefined, getDesktopActiveLang()) };
      }
      if (parsedRemote.protocol !== 'http:' && parsedRemote.protocol !== 'https:') {
        return { success: false, error: coreT('file.invalidRemoteUrl', undefined, getDesktopActiveLang()) };
      }
      const fetchHeaders: Record<string, string> = {
        Origin: parsedRemote.origin,
      };
      const scopedSaveCookies = cookiePool.getForUrl(remoteTarget);
      if (scopedSaveCookies) {
        fetchHeaders['Cookie'] = scopedSaveCookies;
      }
      const fetchSaveTarget = async (url: string): Promise<Response> => {
        await ensureRelayConnectedForUrl(url);
        let resp: Response;
        try {
          resp = await relayBridge.fetchImpl(url, {
            headers: fetchHeaders,
            redirect: 'manual',
            signal: AbortSignal.timeout(60_000),
          });
        } catch (fetchErr) {
          const recovery = parseRelaySyntheticOrigin(url)
            ? isRecoverableRelayTransportError(fetchErr)
            : { recoverable: false, forceRefreshPop: false };
          if (!recovery.recoverable) {
            throw fetchErr;
          }
          await ensureRelayConnectedForUrl(url, { forceRefreshPop: recovery.forceRefreshPop });
          resp = await relayBridge.fetchImpl(url, {
            headers: fetchHeaders,
            redirect: 'manual',
            signal: AbortSignal.timeout(60_000),
          });
        }
        if (resp.status >= 300 && resp.status < 400) {
          await cancelResponseBody(resp);
          assertNoProxyRedirect(url, resp);
        }
        return resp;
      };
      let dlRes = await fetchSaveTarget(remoteTarget);
      if (dlRes.status === 404 && parsedRemote.pathname.endsWith('/api/fs/download')) {
        await cancelResponseBody(dlRes);
        const pathParam = parsedRemote.searchParams.get('path') || '';
        const fallbackUrl = `${parsedRemote.origin}/api/files/download?path=${encodeURIComponent(pathParam)}`;
        dlRes = await fetchSaveTarget(fallbackUrl);
      }
      if (!dlRes.ok) {
        await cancelResponseBody(dlRes);
        return { success: false, error: coreT('file.downloadFailed', { status: dlRes.status }, getDesktopActiveLang()) };
      }
      const arrayBuffer = await dlRes.arrayBuffer();
      fs.writeFileSync(targetFilePath, Buffer.from(arrayBuffer));
      return { success: true, filePath: targetFilePath };
    }

    let dataToWrite: Buffer | string;
    if (options.content.startsWith('data:')) {
      const commaIdx = options.content.indexOf(',');
      const b64 = commaIdx >= 0 ? options.content.slice(commaIdx + 1) : options.content;
      dataToWrite = Buffer.from(b64, 'base64');
    } else if (options.isBase64) {
      dataToWrite = Buffer.from(options.content, 'base64');
    } else {
      dataToWrite = options.content;
    }

    fs.writeFileSync(targetFilePath, dataToWrite);
    return { success: true, filePath: targetFilePath };
  };

  const resolveCollisionFreePath = (dir: string, rawFileName: string, usedNames: Set<string>): string => {
    const base = path.basename(rawFileName || 'download').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'download';
    const parsed = path.parse(base);
    let candidate = base;
    let seq = 1;
    while (
      usedNames.has(candidate.toLowerCase()) ||
      fs.existsSync(path.join(dir, candidate))
    ) {
      candidate = `${parsed.name} (${seq})${parsed.ext}`;
      seq += 1;
    }
    usedNames.add(candidate.toLowerCase());
    return path.join(dir, candidate);
  };

  ipcMain.handle(
    'fs:save-file',
    async (
      _event,
      options: SaveFileItemOptions,
    ) => {
      try {
        const defaultName = path.basename(options.fileName) || 'download';
        const ext = path.extname(defaultName).toLowerCase().replace('.', '');
        const filters: Array<{ name: string; extensions: string[] }> = [];

        if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp'].includes(ext)) {
          filters.push({ name: 'Images', extensions: [ext, 'png', 'jpg', 'jpeg', 'webp'] });
        } else if (['html', 'htm'].includes(ext)) {
          filters.push({ name: 'HTML Document', extensions: ['html', 'htm'] });
        } else if (['json'].includes(ext)) {
          filters.push({ name: 'JSON Document', extensions: ['json'] });
        } else if (['md', 'markdown'].includes(ext)) {
          filters.push({ name: 'Markdown Document', extensions: ['md', 'markdown'] });
        }
        filters.push({ name: 'All Files', extensions: ['*'] });

        const result = await dialog.showSaveDialog(mainWindow, {
          title: getDesktopNativeStrings().saveFileTitle,
          defaultPath: path.join(app.getPath('downloads'), defaultName),
          filters,
        });
        if (result.canceled || !result.filePath) {
          return { success: false, canceled: true };
        }

        return await writeSaveItemToPath(options, result.filePath);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return { success: false, error: message || coreT('file.saveFailed', undefined, getDesktopActiveLang()) };
      }
    }
  );

  ipcMain.handle(
    'fs:save-files-batch',
    async (
      _event,
      options: { items: SaveFileItemOptions[]; title?: string },
    ): Promise<SaveFilesBatchResult> => {
      try {
        const items = Array.isArray(options?.items) ? options.items : [];
        if (items.length === 0) {
          return { success: false, savedCount: 0, failedCount: 0, error: coreT('file.noFilesToDownload', undefined, getDesktopActiveLang()) };
        }
        const dirRes = await dialog.showOpenDialog(mainWindow, {
          title: options.title || getDesktopNativeStrings().selectSaveDirTitle,
          defaultPath: app.getPath('downloads'),
          properties: ['openDirectory', 'createDirectory'],
        });
        if (dirRes.canceled || dirRes.filePaths.length === 0) {
          return { success: false, canceled: true, savedCount: 0, failedCount: 0 };
        }
        const targetDir = dirRes.filePaths[0];
        const usedNames = new Set<string>();
        const filePaths: string[] = [];
        const errors: string[] = [];

        for (const item of items) {
          const targetPath = resolveCollisionFreePath(targetDir, item.fileName, usedNames);
          try {
            const res = await writeSaveItemToPath(item, targetPath);
            if (res.success && res.filePath) {
              filePaths.push(res.filePath);
            } else {
              errors.push(`${path.basename(targetPath)}: ${res.error || coreT('file.saveFailed', undefined, getDesktopActiveLang())}`);
            }
          } catch (itemErr: unknown) {
            const msg = itemErr instanceof Error ? itemErr.message : String(itemErr);
            errors.push(`${path.basename(targetPath)}: ${msg || coreT('file.saveFailed', undefined, getDesktopActiveLang())}`);
          }
        }

        return {
          success: filePaths.length > 0,
          savedCount: filePaths.length,
          failedCount: errors.length,
          directory: targetDir,
          filePaths,
          ...(errors.length > 0 ? { errors, error: errors[0] } : {}),
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return { success: false, savedCount: 0, failedCount: options?.items?.length || 0, error: message || coreT('file.batchSaveFailed', undefined, getDesktopActiveLang()) };
      }
    },
  );

  // Local Workspace Directory Listing & Management for File Tree / Project Picker
  ipcMain.handle('fs:list-directory', (_event, dirPath?: string) => {
    return listWorkspaceDirectory(dirPath, { cwd: process.cwd() });
  });
  ipcMain.handle('fs:create-directory', (_event, parentDir: string, folderName: string) => {
    return createWorkspaceDirectory(parentDir, folderName, { cwd: process.cwd() });
  });
  ipcMain.handle('fs:rename-directory', (_event, dirPath: string, newName: string) => {
    return renameWorkspaceDirectory(dirPath, newName, { cwd: process.cwd() });
  });

  // Anonymous Opt-in Telemetry authoritative userData store
  ipcMain.removeHandler('telemetry:get-state');
  ipcMain.handle('telemetry:get-state', () => telemetryStore.getState());
  ipcMain.removeHandler('telemetry:set-consent');
  ipcMain.handle('telemetry:set-consent', (_event, choice: 'accepted' | 'declined') =>
    telemetryStore.setConsent(choice),
  );
  ipcMain.removeHandler('telemetry:reset-anon-id');
  ipcMain.handle('telemetry:reset-anon-id', () => telemetryStore.resetAnonId());
  ipcMain.removeHandler('telemetry:consume-crash-marker');
  ipcMain.handle('telemetry:consume-crash-marker', () => telemetryStore.consumeCrashMarker());
  ipcMain.removeHandler('telemetry:load-queue');
  ipcMain.handle('telemetry:load-queue', () => telemetryStore.loadPendingQueue());
  ipcMain.removeHandler('telemetry:save-queue');
  ipcMain.handle(
    'telemetry:save-queue',
    (_event, items: import('@hermes-flux/core').TelemetryQueuedBatch[]) => {
      telemetryStore.savePendingQueue(Array.isArray(items) ? items : []);
      return true;
    },
  );
  ipcMain.removeHandler('telemetry:send');
  ipcMain.handle(
    'telemetry:send',
    async (
      _event,
      endpointUrl: string,
      payload: unknown,
    ): Promise<{ ok: boolean; status: number; errorCategory?: string }> =>
      sendDesktopTelemetryPayload({
        store: telemetryStore,
        endpointUrl,
        payload,
        isPackaged: app.isPackaged,
      }),
  );

  return {
    installOnQuitIfNeeded: () => lazyUpdater?.installOnQuitIfNeeded() ?? false,
  };
}
