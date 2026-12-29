/**
 * Hermes Flux Desktop Preload Script
 * Securely exposes the Platform Abstraction Layer (PAL) bridge into the renderer window.
 */

import { contextBridge, ipcRenderer } from 'electron';
import type {
  IPlatformBridge,
  SystemInfo,
  WindowControlState,
  GatewayAuthResult,
  WorkspaceDirEntry,
  SaveFileItemOptions,
  SaveFilesBatchResult,
  ShareFilesResult,
} from '@hermes-flux/core';

export type { SystemInfo, GatewayAuthResult };

export interface HermesDesktopBridge extends IPlatformBridge {
  getDefaultGatewayConfig: () => Promise<{ url: string; key: string; profile: string }>;
  authenticateGateway: (options: {
    url: string;
    username?: string;
    password?: string;
    probeOnly?: boolean;
    timeoutMs?: number;
    failFastOnMissingCredentials?: boolean;
  }) => Promise<GatewayAuthResult>;
  httpProxy: (options: {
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
  }) => Promise<unknown>;
  /**
   * 宿主提供的 WebSocket 地址重写钩子。
   * 浏览器直跑或测试宿主用它将跨源 WS 地址转为同源代理，规避跨源 Origin 被拒。
   */
  proxyWebSocketUrl?: (wsUrl: string) => string;
  openFileDialog: () => Promise<string[] | null>;
  listDirectory: (dirPath?: string) => Promise<WorkspaceDirEntry[] | null>;
  createDirectory: (
    parentDir: string,
    folderName: string,
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  renameDirectory: (
    dirPath: string,
    newName: string,
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  readFile: (path: string) => Promise<string | null>;
  registerPreviewSession?: (options: {
    entryPath: string;
    entryContent: string;
    workspaceRoot?: string;
    gatewayUrl?: string;
    profile?: string;
    sessionId?: string;
    source?: 'session_tool' | 'local_fs' | 'remote_http' | 'gateway_api' | 'fallback';
  }) => Promise<
    | { ok?: true; token: string; entryUrl: string }
    | { ok: false; reason: 'root-scope' | 'unavailable' }
    | null
  >;
  revokePreviewSession?: (token: string) => Promise<void>;
  resolveMediaStreamUrl?: (options: {
    filePath: string;
    gatewayUrl?: string;
    profile?: string;
    sessionId?: string;
  }) => Promise<string | null>;
  saveFile: (options: SaveFileItemOptions) => Promise<{ success: boolean; canceled?: boolean; filePath?: string; error?: string }>;
  saveFilesBatch?: (options: { items: SaveFileItemOptions[]; title?: string }) => Promise<SaveFilesBatchResult>;
  shareFiles?: (options: { items: SaveFileItemOptions[]; title?: string; dialogTitle?: string }) => Promise<ShareFilesResult>;
  clipboardWrite: (text: string) => Promise<boolean>;
  clipboardRead: () => Promise<string>;
  /**
   * 把渲染进程日志转发给主进程落盘。
   *
   * 设计意图 (Why):
   *   渲染层无法直接写文件；现场排障需要一份统一日志，
   *   因此用单向 IPC 把结构化记录交给主进程的落盘队列。
   *
   * 约束 (Rules):
   *   单向 send，不返回 Promise，避免每条日志一次往返开销。
   */
  appendLog: (record: {
    ts: number;
    iso: string;
    level: 'error' | 'warn' | 'info' | 'debug' | 'trace';
    scope: string;
    message: string;
    data?: unknown;
  }) => void;
  /** 日志目录绝对路径，用于「打开日志目录」入口 */
  getLogDir: () => Promise<string | null>;
  /** 物理激活宿主原生窗口，规避失焦与光标抑制 */
  activateWindow: () => Promise<void>;
  /** 监听系统休眠/唤醒/解锁电源事件（Desktop 主进程派发） */
  onPowerEvent?: (callback: (kind: 'suspend' | 'resume' | 'unlock') => void) => () => void;
  /** 移动端查询当前原生网络接口连通状态 */
  getNetworkStatus?: () => Promise<{ connected: boolean; connectionType: string }>;
  /** 桌面主进程原生系统首选语言列表（Windows / macOS / Linux POSIX） */
  getSystemLocaleInfo?: () => { explicitArg: boolean; locales: readonly string[] };
  /** 同步渲染层当前语言至桌面主进程（托盘、右键菜单与原生对话框） */
  setSystemLocale?: (lang: string) => void;
  /** 安全密钥库：按网关 origin 键加密写入口令 */
  setGatewaySecret: (key: string, value: string) => Promise<boolean>;
  /** 安全密钥库：按网关 origin 键解密读取口令 */
  getGatewaySecret: (key: string) => Promise<string | null>;
  /** 安全密钥库：读取口令并区分 missing / unavailable / decrypt-failed 状态 */
  getGatewaySecretStatus?: (
    key: string,
  ) => Promise<
    | { status: 'ok'; value: string }
    | { status: 'missing' | 'unavailable' | 'decrypt-failed' }
  >;
  /** 安全密钥库：按网关 origin 键删除口令 */
  deleteGatewaySecret: (key: string) => Promise<boolean>;
  /** 安全密钥库：检查指定键是否存在（不触发解密） */
  hasGatewaySecret?: (key: string) => Promise<boolean>;
  /** 安全密钥库：列举当前已存储的所有凭据键 */
  listGatewaySecretKeys?: () => Promise<string[]>;
  /** 迁移前用户状态原子备份 */
  backupStateSnapshot?: (snapshot: {
    schemaVersion: number;
    createdAt: string;
    entries: Record<string, string>;
  }) => Promise<boolean>;
  /** 桌面端应用更新状态与控制 */
  getUpdateState?: () => Promise<unknown>;
  checkForUpdates?: (opts?: { locale?: 'zh' | 'en' | string }) => Promise<unknown>;
  downloadUpdate?: () => Promise<unknown>;
  installUpdate?: () => Promise<boolean>;
  openUpdateUrl?: (url: string) => Promise<void | boolean>;
  onUpdateStateChange?: (listener: (state: unknown) => void) => () => void;
  /** 清理指定网关 origin 的主进程会话 Cookie */
  clearGatewayCookie?: (originOrUrl: string) => Promise<boolean>;
  /** 云端中继账号与 E2EE 隧道管理 */
  relayGetCachedAccountStatus?: () => Promise<import('../main/relayAccountService.js').RelayAccountStatusView>;
  relayGetAccountStatus?: () => Promise<import('../main/relayAccountService.js').RelayAccountStatusView>;
  relayLogin?: (input: {
    controlPlaneUrl?: string;
    email: string;
    password: string;
  }) => Promise<{ ok: boolean; status?: import('../main/relayAccountService.js').RelayAccountStatusView; error?: string }>;
  relayRequestOtp?: (input: {
    controlPlaneUrl?: string;
    email: string;
    locale?: string;
  }) => Promise<{
    ok: boolean;
    expiresInSec?: number;
    retryAfterSec?: number;
    requestTag?: string;
    error?: string;
  }>;
  relayVerifyOtp?: (input: {
    controlPlaneUrl?: string;
    email: string;
    code: string;
  }) => Promise<{ ok: boolean; status?: import('../main/relayAccountService.js').RelayAccountStatusView; error?: string }>;
  relayCreatePreAuthKey?: (input?: {
    ttlSec?: number;
    expectedInstallId?: string;
  }) => Promise<{ ok: boolean; preAuthKey?: string; expiresAtMs?: number; ttlSec?: number; error?: string }>;
  relayRenameInstance?: (input: {
    instanceId: string;
    displayName: string | null;
  }) => Promise<{ ok: boolean; status?: import('../main/relayAccountService.js').RelayAccountStatusView; error?: string }>;
  relayUpdateInstanceRoutes?: (input: {
    instanceId: string;
    endpoints: readonly Partial<import('@hermes-flux/core').GatewayEndpointConfig>[];
    routePolicy?: import('@hermes-flux/core').GatewayRoutePolicy;
  }) => Promise<{ ok: boolean; status?: import('../main/relayAccountService.js').RelayAccountStatusView; error?: string }>;
  relayUpsertDirectInstance?: (input: {
    installId: string;
    hostname?: string;
    displayName?: string | null;
    endpoints: readonly Partial<import('@hermes-flux/core').GatewayEndpointConfig>[];
    routePolicy?: import('@hermes-flux/core').GatewayRoutePolicy;
  }) => Promise<{
    ok: boolean;
    instanceId?: string;
    status?: import('../main/relayAccountService.js').RelayAccountStatusView;
    error?: string;
  }>;
  relayUnbindInstance?: (input: {
    instanceId: string;
  }) => Promise<{ ok: boolean; status?: import('../main/relayAccountService.js').RelayAccountStatusView; error?: string }>;
  relayRevokeDevice?: (input: {
    deviceId: string;
  }) => Promise<{ ok: boolean; status?: import('../main/relayAccountService.js').RelayAccountStatusView; error?: string }>;
  relayDisconnectSession?: (input: {
    deviceId: string;
  }) => Promise<import('../main/relayAccountService.js').RelayDisconnectSessionActionResult>;
  relayUpdateGatewayAccess?: (input: {
    admittedInstanceIds: readonly string[];
  }) => Promise<import('../main/relayAccountService.js').RelayUpdateGatewayAccessActionResult>;
  relayReauthorizeDevice?: () => Promise<{
    ok: boolean;
    status?: import('../main/relayAccountService.js').RelayAccountStatusView;
    error?: string;
  }>;
  relayLogout?: () => Promise<{ ok: boolean }>;
  relayRefreshInstances?: () => Promise<{
    ok: boolean;
    status?: import('../main/relayAccountService.js').RelayAccountStatusView;
    error?: string;
  }>;
  relayConnectInstance?: (input: {
    instanceId: string;
    gwPubKeyHex?: string;
    keyEpoch?: number;
    label?: string;
    forceRefreshPop?: boolean;
    allowDisplacedReclaim?: boolean;
  }) => Promise<import('../main/relayAccountService.js').RelayConnectResult>;
  relayDisconnectInstance?: (instanceId: string) => Promise<boolean>;
  relayIsTunnelConnected?: (instanceId: string) => Promise<boolean> | boolean;
  relayPingTunnel?: (
    instanceId: string,
    timeoutMs?: number,
  ) => Promise<{ ok: boolean; connected: boolean; rttMs?: number; lastInboundActivityAt?: number }>;
  relayRpcOpen?: (wsUrl: string) => Promise<number>;
  relayRpcSend?: (socketId: number, data: string) => Promise<boolean>;
  relayRpcClose?: (socketId: number, code?: number, reason?: string) => Promise<void>;
  onRelayRpcEvent?: (
    listener: (ev: import('../main/relayAccountService.js').RelayRpcEventPayload) => void,
  ) => () => void;
  telemetryGetState?: () => Promise<import('@hermes-flux/core').TelemetryConsentState>;
  telemetrySetConsent?: (choice: 'accepted' | 'declined') => Promise<import('@hermes-flux/core').TelemetryConsentState>;
  telemetryResetAnonId?: () => Promise<import('@hermes-flux/core').TelemetryConsentState>;
  telemetryConsumeCrashMarker?: () => Promise<{ category: string; code: string; stack: unknown[] } | null>;
  telemetryLoadQueue?: () => Promise<import('@hermes-flux/core').TelemetryQueuedBatch[]>;
  telemetrySaveQueue?: (items: import('@hermes-flux/core').TelemetryQueuedBatch[]) => Promise<boolean>;
  telemetrySend?: (
    endpointUrl: string,
    payload: unknown,
  ) => Promise<{ ok: boolean; status: number; errorCategory?: string }>;
}

const bridge: HermesDesktopBridge = {
  getSystemInfo: () => ipcRenderer.invoke('system:get-info'),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  unmaximize: () => ipcRenderer.invoke('window:unmaximize'),
  close: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  isFullScreen: () => ipcRenderer.invoke('window:is-fullscreen'),
  activateWindow: () => ipcRenderer.invoke('window:activate'),
  onWindowStateChange: (callback) => {
    const handler = (_event: unknown, state: WindowControlState) => callback(state);
    ipcRenderer.on('window:state-changed', handler);
    return () => {
      ipcRenderer.removeListener('window:state-changed', handler);
    };
  },
  onPowerEvent: (callback) => {
    const handler = (_event: unknown, kind: 'suspend' | 'resume' | 'unlock') => callback(kind);
    ipcRenderer.on('system:power-event', handler);
    return () => {
      ipcRenderer.removeListener('system:power-event', handler);
    };
  },
  getDefaultGatewayConfig: () => ipcRenderer.invoke('gateway:get-default-config'),
  authenticateGateway: (options) => ipcRenderer.invoke('gateway:authenticate', options),
  httpProxy: (options) => ipcRenderer.invoke('gateway:http-proxy', options),
  openExternal: (url: string, content?: string) => ipcRenderer.invoke('shell:open-external', url, content),
  openFileDialog: () => ipcRenderer.invoke('dialog:open-file'),
  listDirectory: (dirPath?: string) => ipcRenderer.invoke('fs:list-directory', dirPath),
  createDirectory: (parentDir: string, folderName: string) =>
    ipcRenderer.invoke('fs:create-directory', parentDir, folderName),
  renameDirectory: (dirPath: string, newName: string) =>
    ipcRenderer.invoke('fs:rename-directory', dirPath, newName),
  readFile: (filePath: string) => ipcRenderer.invoke('fs:read-file', filePath),
  registerPreviewSession: (options) => ipcRenderer.invoke('preview:register-session', options),
  revokePreviewSession: (token) => ipcRenderer.invoke('preview:revoke-session', token),
  resolveMediaStreamUrl: (options) => ipcRenderer.invoke('media:resolve-stream-url', options),
  saveFile: (options) => ipcRenderer.invoke('fs:save-file', options),
  saveFilesBatch: (options) => ipcRenderer.invoke('fs:save-files-batch', options),
  clipboardWrite: (text: string) => ipcRenderer.invoke('clipboard:write-text', text),
  clipboardRead: () => ipcRenderer.invoke('clipboard:read-text'),
  appendLog: (record) => {
    try {
      ipcRenderer.send('log:append', record);
    // gate-degrade: IPC 通道不可用时日志转发降级为静默，不能影响渲染层业务
    } catch {
      // 日志通道不可用时静默降级，绝不影响渲染层业务
    }
  },
  getLogDir: () => ipcRenderer.invoke('log:get-dir'),
  getSystemLocaleInfo: () => {
    try {
      const info = ipcRenderer.sendSync('system:get-locales-sync') as { explicitArg?: boolean; locales?: string[] } | undefined;
      return {
        explicitArg: Boolean(info?.explicitArg),
        locales: Array.isArray(info?.locales) ? info.locales : [],
      };
    // gate-degrade: IPC unavailable during isolated preload tests; fall back to navigator.languages
    } catch {
      return { explicitArg: false, locales: [] };
    }
  },
  setSystemLocale: (lang: string) => {
    try {
      ipcRenderer.send('system:set-locale', lang);
    // gate-degrade: IPC unavailable during isolated preload tests; renderer locale still updates
    } catch {}
  },
  setGatewaySecret: (key: string, value: string) => ipcRenderer.invoke('secret:set', key, value),
  getGatewaySecret: (key: string) => ipcRenderer.invoke('secret:get', key),
  getGatewaySecretStatus: (key: string) => ipcRenderer.invoke('secret:get-status', key),
  deleteGatewaySecret: (key: string) => ipcRenderer.invoke('secret:delete', key),
  hasGatewaySecret: (key: string) => ipcRenderer.invoke('secret:has', key),
  listGatewaySecretKeys: () => ipcRenderer.invoke('secret:list'),
  backupStateSnapshot: (snapshot) => ipcRenderer.invoke('state:backup-snapshot', snapshot),
  getUpdateState: () => ipcRenderer.invoke('update:get-state'),
  checkForUpdates: (opts) => ipcRenderer.invoke('update:check', opts),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  openUpdateUrl: (url) => ipcRenderer.invoke('update:open-url', url),
  onUpdateStateChange: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state);
    ipcRenderer.on('update:state-changed', handler);
    return () => ipcRenderer.removeListener('update:state-changed', handler);
  },
  clearGatewayCookie: (originOrUrl: string) => ipcRenderer.invoke('gateway:clear-cookie', originOrUrl),
  relayGetCachedAccountStatus: () => ipcRenderer.invoke('relay:account-cached-status'),
  relayGetAccountStatus: () => ipcRenderer.invoke('relay:account-status'),
  relayLogin: (input) => ipcRenderer.invoke('relay:account-login', input),
  relayRequestOtp: (input) => ipcRenderer.invoke('relay:request-otp', input),
  relayVerifyOtp: (input) => ipcRenderer.invoke('relay:verify-otp', input),
  relayCreatePreAuthKey: (input) => ipcRenderer.invoke('relay:create-pre-auth-key', input),
  relayRenameInstance: (input) => ipcRenderer.invoke('relay:rename-instance', input),
  relayUpdateInstanceRoutes: (input) => ipcRenderer.invoke('relay:update-instance-routes', input),
  relayUpsertDirectInstance: (input) => ipcRenderer.invoke('relay:upsert-direct-instance', input),
  relayUnbindInstance: (input) => ipcRenderer.invoke('relay:unbind-instance', input),
  relayRevokeDevice: (input) => ipcRenderer.invoke('relay:revoke-device', input),
  relayDisconnectSession: (input) => ipcRenderer.invoke('relay:disconnect-session', input),
  relayUpdateGatewayAccess: (input) => ipcRenderer.invoke('relay:update-gateway-access', input),
  relayReauthorizeDevice: () => ipcRenderer.invoke('relay:reauthorize-device'),
  relayLogout: () => ipcRenderer.invoke('relay:account-logout'),
  relayRefreshInstances: () => ipcRenderer.invoke('relay:refresh-instances'),
  relayConnectInstance: (input) => ipcRenderer.invoke('relay:connect-instance', input),
  relayDisconnectInstance: (instanceId: string) =>
    ipcRenderer.invoke('relay:disconnect-instance', instanceId),
  relayIsTunnelConnected: (instanceId: string) =>
    ipcRenderer.invoke('relay:is-tunnel-connected', instanceId),
  relayPingTunnel: (instanceId: string, timeoutMs?: number) =>
    ipcRenderer.invoke('relay:ping-tunnel', instanceId, timeoutMs),
  relayRpcOpen: (wsUrl: string) => ipcRenderer.invoke('relay:rpc-open', wsUrl),
  relayRpcSend: (socketId: number, data: string) =>
    ipcRenderer.invoke('relay:rpc-send', socketId, data),
  relayRpcClose: (socketId: number, code?: number, reason?: string) =>
    ipcRenderer.invoke('relay:rpc-close', socketId, code, reason),
  onRelayRpcEvent: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: import('../main/relayAccountService.js').RelayRpcEventPayload,
    ) => listener(payload);
    ipcRenderer.on('relay:rpc-event', handler);
    return () => ipcRenderer.removeListener('relay:rpc-event', handler);
  },
  telemetryGetState: () => ipcRenderer.invoke('telemetry:get-state'),
  telemetrySetConsent: (choice) => ipcRenderer.invoke('telemetry:set-consent', choice),
  telemetryResetAnonId: () => ipcRenderer.invoke('telemetry:reset-anon-id'),
  telemetryConsumeCrashMarker: () => ipcRenderer.invoke('telemetry:consume-crash-marker'),
  telemetryLoadQueue: () => ipcRenderer.invoke('telemetry:load-queue'),
  telemetrySaveQueue: (items) => ipcRenderer.invoke('telemetry:save-queue', items),
  telemetrySend: (endpointUrl, payload) => ipcRenderer.invoke('telemetry:send', endpointUrl, payload),
};

contextBridge.exposeInMainWorld('hermesDesktop', bridge);
