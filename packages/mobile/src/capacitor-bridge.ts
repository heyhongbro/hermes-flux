/**
 * Hermes Flux Mobile Capacitor PlatformBridge Implementation
 * 
 * 【设计意图 (Why)】
 * 移动端（Android & iOS）由 Capacitor 8 容器托管，底层 WebView 缺乏桌面端 Electron 的 Node.js 主进程能力。
 * 本模块使用 Capacitor 官方插件体系（Filesystem、Clipboard、Browser、Share、App、Keyboard 等）
 * 完整实现与桌面端 `HermesDesktopBridge`（IPlatformBridge）同构的平台抽象桥，
 * 使得渲染层可以无感知跨端复用，无需重写上层业务逻辑。
 * 
 * 【防范的历史坑 (Pitfall)】
 * 1. 移动端 WebView 的 fetch 受到跨源 CORS 限制（Origin: https://localhost）。
 *    必须依赖 CapacitorHttp 原生接管全局网络栈，自动维护原生 CookieJar，严禁在 JS 层裸写 Node.js 原生 http 请求。
 * 2. 移动端无桌面"另存为"系统对话框（SaveFileDialog）。
 *    文件保存必须先写入 Documents 目录，再调起系统原生分享面板（Share.share），让用户自由选择微信/邮件/文件管理器导出。
 * 3. 移动端无独立窗口控制（最小化/最大化/关闭三键）。
 *    窗口控制方法必须平滑降级为 no-op 或 App.minimizeApp()，严禁抛出未捕获异常导致渲染层生命周期中断。
 * 4. 移动端复用 Desktop 渲染层产物时，desktop/src/renderer/index.ts 第 126 行直接读取了 `window.hermesDesktop`。
 *    为了不污染正在被其他 Agent 编辑的 renderer 源码，本模块同时挂载 `window.hermesMobile` 与 `window.hermesDesktop`，
 *    实现物理零侵入无缝对接！
 * 
 * 【约束与规则 (Rules)】
 * 1. 接口签名 100% 对齐 IPlatformBridge 与 HermesDesktopBridge。
 * 2. 严禁在此处引入 UI 状态或 AppState 业务状态机（严格遵守 Thin-Shell 薄壳不变量）。
 * 3. 所有异步原生调用必须用 try/catch 包含并输出明确错误或安全降级，严禁未处理 Promise 拒绝。
 */

import { Capacitor, CapacitorCookies, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { createBridgeOriginCookieGuard, createMobileOriginCookieGuard, executeDirectGatewayLogin, executeRelayGatewayLogin, fetchTrackedDirectStatus, mergeAbortSignals, normalizeCookieOrigin, refreshTrackedDirectStatus, TAINTED_ORIGINS_STORAGE_KEY, type CookieGuardStorageLike, type MobileOriginAuthLockContext } from './mobileOriginCookieGuard.js';
export { createMobileOriginCookieGuard, mergeAbortSignals, normalizeCookieOrigin, TAINTED_ORIGINS_STORAGE_KEY };
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Clipboard } from '@capacitor/clipboard';
import { Browser } from '@capacitor/browser';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import { Keyboard } from '@capacitor/keyboard';
import {
  createMobileOtpChallengeSolver,
  createMobileRelayBridge,
} from './mobileRelayBridge';
export {
  createMobileOtpChallengeSolver,
  createMobileRelayBridge,
  parseChallengeDeepLink,
  parseDeepLinkCallback,
} from './mobileRelayBridge';
import { createMobileTelemetryStorage } from './telemetryStorage';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Haptics } from '@capacitor/haptics';
import { Network } from '@capacitor/network';
import {
  applyAllowedProxyHeaders,
  classifyConnectionError,
  classifyRecoverableRelayTransportError,
  coreT,
  detectMediaMimeFromRequestPath,
  detectPreviewBinaryMimeFromRequestPath,
  formatGatewayAuthSuccessMessage,
  parseGatewayStatusSnapshot,
  toGatewayAuthStatusFields,
  type BinaryWsTransportFactory,
  type GatewayAuthResult,
  type RelayAccountClient,
  type SaveFileItemOptions,
  type SaveFilesBatchResult,
  type ShareFilesResult,
} from '@hermes-flux/core';
export type { GatewayAuthResult };
import {
  assertNonReservedRelaySecretKey,
  createMobileRelayRuntime,
  isReservedRelaySecretKey,
  type MobileRelayAccountService,
  type MobileRelayRuntime,
  type NativeSecureStoragePlugin,
  type RelayAccountStatusView,
  type RelayConnectResult,
  type RelayRpcEventPayload,
} from './mobileRelayAccountService';
export {
  createMobileRelayAccountService,
  createMobileRelayRuntime,
  type MobileRelayAccountService,
  type MobileRelayRuntime,
  type NativeSecureStoragePlugin,
  type RelayAccountStatusView,
  type RelayConnectResult,
  type RelayRpcEventPayload,
} from './mobileRelayAccountService';
import {
  createMobileUpdater,
  DEFAULT_FALLBACK_VERSION as BUILD_FALLBACK_APP_VERSION,
  type MobileUpdateState,
} from './mobileUpdater.js';
export { createMobileUpdater, type MobileUpdateState } from './mobileUpdater.js';
import {
  dedupeBatchFileNames,
  describeError,
  readJsonObject,
  readOptionalString,
  resolveCssKeyboardHeight,
  resolveMobileFileWriteDataHelper,
  resolveVisualViewportKeyboardHeight,
  sanitizeSaveFileName,
  type KeyboardInsetResolutionInput,
} from './mobileBridgeHelpers.js';
export {
  dedupeBatchFileNames,
  resolveCssKeyboardHeight,
  resolveVisualViewportKeyboardHeight,
  sanitizeSaveFileName,
  type KeyboardInsetResolutionInput,
} from './mobileBridgeHelpers.js';

export type PlatformType = 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'web';

export interface SystemInfo {
  platform: PlatformType;
  arch: string;
  osVersion: string;
  appVersion: string;
  isDesktop: boolean;
  isMobile: boolean;
  isWeb: boolean;
}

export interface WindowControlState {
  isMaximized: boolean;
  isMinimized?: boolean;
  isFullScreen?: boolean;
  isFocused?: boolean;
}

/**
 * 网关 /api/status 的响应最小面。
 *
 * 【设计意图 (Why)】只说清移动端真正读取的字段，其余一律忽略。
 * 用具体形状而非 `any`，是为了在网关字段改名时由类型系统先报错，
 * 而不是在运行时静默拿到 undefined 再显示成"版本 0.22.5"的假数据。
 */
interface GatewayStatusPayload {
  auth_required?: boolean;
  version?: string;
  install_id?: string;
}

/** 网关 /api/auth/ws-ticket 的响应最小面 */
interface GatewayTicketPayload {
  ticket?: string;
}

/**
 * 移动端在 window 上挂载的运行时入口与剪贴板内存回退。
 *
 * 【设计意图 (Why)】显式声明比 `as any` / `as unknown as` 更好：
 * 类型断言会把拼写错误一并放过（`hermesMobil` 也能通过编译），
 * 而全局声明让所有读写点都受同一份类型约束。
 *
 * 【约束与规则 (Rules)】只允许声明移动端真正使用的键；不得把整个 window 声明成 any。
 */
declare global {
  interface Window {
    hermesMobile?: HermesMobileBridge;
    /**
     * 移动端同时以桌面入口名暴露自己。
     *
     * 【设计意图 (Why)】桌面渲染层固定读取 `window.hermesDesktop`，移动端复用同一份
     *   渲染产物时必须提供同名入口。这里如实声明它就是移动端桥，而不是断言成
     *   桌面桥类型——两者接口同构但能力不同，谎报类型会让缺能力的方法在编译期隐身。
     */
    hermesDesktop?: HermesMobileBridge;
    __hermes_clipboard_mem?: string;
  }
}

export interface HermesMobileBridge extends Partial<MobileRelayRuntime['bridgeMethods']> {
  getSystemInfo(): Promise<SystemInfo>;
  minimize(): Promise<void>;
  maximize(): Promise<boolean | void>;
  unmaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onWindowStateChange(callback: (state: WindowControlState) => void): () => void;
  activateWindow?(): Promise<void>;
  getDefaultGatewayConfig(): Promise<{ url: string; key: string; profile: string }>;
  authenticateGateway(options: {
    url: string;
    username?: string;
    password?: string;
    probeOnly?: boolean;
    timeoutMs?: number;
  }): Promise<GatewayAuthResult>;
  httpProxy(options: {
    baseUrl: string;
    path: string;
    method?: string;
    token?: string;
    ticket?: string;
    body?: unknown;
    params?: unknown;
    headers?: Readonly<Record<string, string>>;
    maxInlineBytes?: number;
    noRetry?: boolean;
  }): Promise<unknown>;
  proxyWebSocketUrl?(wsUrl: string): string;
  openExternal(url: string, content?: string): Promise<void>;
  openFileDialog(): Promise<string[] | null>;
  readFile(filePath: string): Promise<string | null>;
  saveFile(options: SaveFileItemOptions): Promise<{ success: boolean; canceled?: boolean; filePath?: string; error?: string }>;
  saveFilesBatch?(options: { items: SaveFileItemOptions[]; title?: string }): Promise<SaveFilesBatchResult>;
  shareFiles?(options: { items: SaveFileItemOptions[]; title?: string; dialogTitle?: string }): Promise<ShareFilesResult>;
  clipboardWrite(text: string): Promise<boolean>;
  clipboardRead(): Promise<string>;
  syncStatusBarAppearance?(appearance: 'dark' | 'light'): Promise<void>;
  hapticSelection?(): Promise<void>;
  getNetworkStatus?(): Promise<{ connected: boolean; connectionType: string }>;
  setGatewaySecret?(key: string, value: string): Promise<boolean>;
  getGatewaySecret?(key: string): Promise<string | null>;
  deleteGatewaySecret?(key: string): Promise<boolean>;
  hasGatewaySecret?(key: string): Promise<boolean>;
  listGatewaySecretKeys?(): Promise<string[]>;
  getUpdateState?(): Promise<MobileUpdateState>;
  checkForUpdates?(options?: { locale?: 'zh' | 'en' | string }): Promise<MobileUpdateState>;
  downloadUpdate?(): Promise<MobileUpdateState>;
  installUpdate?(): Promise<MobileUpdateState>;
  openUpdateUrl?(url: string): Promise<boolean>;
  onUpdateStateChange?(listener: (state: MobileUpdateState) => void): () => void;
  telemetryLoadState?(): Promise<import('@hermes-flux/core').TelemetryConsentState | null>;
  telemetrySaveState?(state: import('@hermes-flux/core').TelemetryConsentState): Promise<void>;
  telemetryLoadPendingQueue?(): Promise<import('@hermes-flux/core').TelemetryQueuedBatch[]>;
  telemetrySavePendingQueue?(items: import('@hermes-flux/core').TelemetryQueuedBatch[]): Promise<void>;
  onTelemetryLifecycle?(handlers: { onPause?: () => void | Promise<void>; onResume?: () => void | Promise<void> }): () => void;
}

export interface ApkUpdaterPluginInterface {
  downloadAndInstall(options: {
    url: string;
    sha256: string;
    fileName: string;
    version?: string;
  }): Promise<{ status: string }>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (event: { percent?: number }) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeApkUpdater = registerPlugin<ApkUpdaterPluginInterface>('ApkUpdater');

export interface CapacitorBridgePluginOverrides {
  platform?: string;
  userAgent?: string;
  isPluginAvailable?: (name: string) => boolean;
  app?: Pick<typeof App, 'getInfo' | 'minimizeApp' | 'addListener'>;
  browser?: Pick<typeof Browser, 'open' | 'addListener'> & { close?: () => Promise<void> };
  keyboard?: Pick<typeof Keyboard, 'addListener'>;
  statusBar?: Pick<typeof StatusBar, 'setStyle'>;
  haptics?: Pick<typeof Haptics, 'selectionChanged'>;
  network?: Pick<typeof Network, 'getStatus' | 'addListener'>;
  filesystem?: Pick<typeof Filesystem, 'readFile' | 'writeFile'>;
  share?: Pick<typeof Share, 'share'>;
  cookies?: Pick<typeof CapacitorCookies, 'clearCookies'>;
  cookieGuardStorage?: CookieGuardStorageLike | null;
  hasNativeCookieCleaner?: boolean;
  apkUpdater?: ApkUpdaterPluginInterface;
  authTimeoutMs?: number;
  httpProxyTimeoutMs?: number;
  relayAccountClient?: RelayAccountClient;
  relayTransportFactory?: BinaryWsTransportFactory;
  relayNativeSecureStorage?: NativeSecureStoragePlugin;
}

import { resolveMobileDeviceMeta } from './mobileDeviceMeta.js';
export { resolveMobileDeviceMeta };

export function createCapacitorPlatformBridge(overrides?: CapacitorBridgePluginOverrides): HermesMobileBridge {
  const capApp = overrides?.app ?? App;
  const capBrowser = overrides?.browser ?? Browser;
  const capKeyboard = overrides?.keyboard ?? Keyboard;
  const capStatusBar = overrides?.statusBar ?? StatusBar;
  const capHaptics = overrides?.haptics ?? Haptics;
  const capNetwork = overrides?.network ?? Network;
  const authTimeoutMs = overrides?.authTimeoutMs ?? 8000;
  const httpProxyTimeoutMs = overrides?.httpProxyTimeoutMs ?? 30_000;
  const filesystemApi = overrides?.filesystem ?? Filesystem;
  const shareApi = overrides?.share ?? Share;
  const checkPlugin = overrides?.isPluginAvailable ?? ((name: string) => Capacitor.isPluginAvailable(name));
  const currentPlatform = overrides?.platform ?? Capacitor.getPlatform(); // 'android' | 'ios' | 'web'
  const rawUa = overrides?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const ua = rawUa.toLowerCase();
  const isAndroid = currentPlatform === 'android' || (currentPlatform === 'web' && ua.includes('android'));
  const isIos = currentPlatform === 'ios' || (currentPlatform === 'web' && /iphone|ipad|ipod/.test(ua));
  const deviceMeta = resolveMobileDeviceMeta({ currentPlatform, rawUserAgent: rawUa });
  const wsProxyMatch = /hermeswsproxy\/(\d+)(?:\/([a-f0-9]+))?/i.exec(ua);
  const wsProxyPort = wsProxyMatch ? Number(wsProxyMatch[1]) : 0;
  const wsProxyNonce = wsProxyMatch?.[2] || '';
  const relayRuntime = createMobileRelayRuntime({
    filesystemApi,
    deviceLabel: deviceMeta.deviceLabel,
    platform: isAndroid ? 'android' : isIos ? 'ios' : 'web',
    appVersion: BUILD_FALLBACK_APP_VERSION,
    ...(deviceMeta.osMajor ? { osMajor: deviceMeta.osMajor } : {}),
    solveOtpChallenge: createMobileOtpChallengeSolver({
      browser: capBrowser,
      app: capApp,
    }),
    accountClient: overrides?.relayAccountClient,
    transportFactory: overrides?.relayTransportFactory,
    nativeSecureStorage: overrides?.relayNativeSecureStorage,
  });
  const mobileRelayBridge = relayRuntime.mobileRelayBridge;
  const originCookieGuard = createBridgeOriginCookieGuard(
    overrides,
    checkPlugin,
    Capacitor,
    CapacitorCookies,
    authTimeoutMs,
  );

  const fetchWithTimeout = async (url: string, init: RequestInit, timeoutMs = authTimeoutMs): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (relayRuntime.isRelayUrl(url)) return await relayRuntime.fetchRelay(url, init, controller.signal);
      return await fetch(url, originCookieGuard.prepareNonLoginFetch(url, { ...init, signal: controller.signal }));
    } finally {
      clearTimeout(timer);
    }
  };

  const SECRET_STORE_PATH = 'gateway-secrets.json';
  const secretMemoryCache = new Map<string, string>();
  let secretWriteQueue: Promise<unknown> = Promise.resolve();
  const enqueueSecretWrite = <T>(task: () => Promise<T>): Promise<T> => {
    const next = secretWriteQueue.then(task, task);
    secretWriteQueue = next.catch(() => undefined);
    return next;
  };

  const readSecretStoreFile = async (): Promise<Record<string, string>> => {
    try {
      const res = await filesystemApi.readFile({
        path: SECRET_STORE_PATH,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      if (typeof res.data !== 'string' || !res.data.trim()) return {};
      const parsed: unknown = JSON.parse(res.data);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    // gate-degrade: 首次运行或文件不存在时直接返回空映射
    } catch {
      return {};
    }
  };

  const writeSecretStoreFile = async (data: Record<string, string>): Promise<void> => {
    await filesystemApi.writeFile({
      path: SECRET_STORE_PATH,
      data: JSON.stringify(data, null, 2),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  };

  const resolveMobileFileWriteData = (
    options: SaveFileItemOptions,
    allowExternalFallback: boolean,
  ): Promise<{ writeData: string; isRawBase64: boolean; externalRedirect?: string; error?: string }> =>
    resolveMobileFileWriteDataHelper(options, allowExternalFallback, {
      isRelayUrl: (rawUrl) => mobileRelayBridge.isRelayUrl(rawUrl),
      ensureRelayConnected: (urlOrOrigin) => relayRuntime.ensureRelayConnected(urlOrOrigin),
      fetchWithTimeout,
      readLocalFileBase64: async (path) => String((await filesystemApi.readFile({ path })).data),
      openExternal: (url) => bridge.openExternal(url),
      describeError,
    });

  const telemetryLifecycleHandlers = new Set<{
    onPause?: () => void | Promise<void>;
    onResume?: () => void | Promise<void>;
  }>();

  const bridge: HermesMobileBridge = {
    // 1. 系统与平台信息
    async getSystemInfo(): Promise<SystemInfo> {
      let appVersion = BUILD_FALLBACK_APP_VERSION;
      try {
        const info = await capApp.getInfo();
        appVersion = info.version || BUILD_FALLBACK_APP_VERSION;
      } catch (err) {
        // gate-degrade: 版本号只用于显示；原生插件不可用（如浏览器直开）时回落默认值并留痕
        console.warn('[Mobile PAL] App.getInfo 不可用，版本号回落默认值:', describeError(err, 'unknown'));
      }

      return {
        platform: isAndroid ? 'android' : isIos ? 'ios' : 'web',
        arch: 'arm64',
        osVersion: typeof navigator !== 'undefined' ? navigator.userAgent : 'mobile',
        appVersion,
        isDesktop: false,
        isMobile: true,
        isWeb: false,
      };
    },

    // 2. 窗口控制 (移动端全部平滑降级为 no-op，关闭则最小化到后台)
    async minimize(): Promise<void> {
      try {
        await capApp.minimizeApp();
      } catch (err) {
        // gate-degrade: 移动端无独立窗口；最小化在 iOS 上不可用属预期能力差异，不得中断渲染层
        console.warn('[Mobile PAL] minimizeApp 不可用（该平台无窗口控制）:', describeError(err, 'unknown'));
      }
    },

    async maximize(): Promise<boolean> {
      return false;
    },

    async unmaximize(): Promise<void> {},

    async close(): Promise<void> {
      try {
        await capApp.minimizeApp();
      } catch (err) {
        // gate-degrade: 移动端"关闭"语义是退到后台；插件缺失时无替代路径，只记录不抛
        console.warn('[Mobile PAL] close 降级为无操作（该平台无最小化能力）:', describeError(err, 'unknown'));
      }
    },

    async isMaximized(): Promise<boolean> {
      return false;
    },

    async activateWindow(): Promise<void> {},

    onWindowStateChange(_callback: (state: WindowControlState) => void): () => void {
      return () => {};
    },

    // 3. Gateway 默认配置探测
    async getDefaultGatewayConfig(): Promise<{ url: string; key: string; profile: string }> {
      let savedUrl = '';
      let savedProfile = '';
      if (typeof window !== 'undefined' && window.localStorage) {
        const ls = window.localStorage;
        const rawReg = ls.getItem('hermes_flux_gateways_v1');
        if (rawReg !== null) {
          try {
            const list = JSON.parse(rawReg) as Array<{ url?: string; enabled?: boolean }>;
            const first = Array.isArray(list) ? list.find((g) => g && g.enabled !== false && g.url?.trim()) : null;
            savedUrl = first?.url?.trim() || '';
          // gate-degrade: 注册表 JSON 损坏时按未配置处理，严禁回退复活旧单机存储键
          } catch { savedUrl = ''; }
        } else {
          savedUrl = ls.getItem('hermes_flux_gateway_url') || ls.getItem('hermes_aura_gateway_url') || '';
        }
        savedProfile = ls.getItem('hermes_flux_profile') || ls.getItem('hermes_aura_profile') || '';
      }
      return { url: savedUrl, key: '', profile: savedProfile || 'default' };
    },

    // 4. 网关鉴权探测 (利用 CapacitorHttp 拦截原生 fetch 跨源调用)
    async authenticateGateway(options: {
      url: string;
      username?: string;
      password?: string;
      probeOnly?: boolean;
      timeoutMs?: number;
      failFastOnMissingCredentials?: boolean;
    }): Promise<GatewayAuthResult> {
      let baseUrl = (options.url || '').trim();
      if (!baseUrl) {
        return { ok: false, authError: true, message: coreT('gateway.urlRequired'), latency: 0 };
      }
      if (baseUrl.startsWith('ws://')) baseUrl = baseUrl.replace('ws://', 'http://');
      if (baseUrl.startsWith('wss://')) baseUrl = baseUrl.replace('wss://', 'https://');
      if (!baseUrl.startsWith('http://') && !baseUrl.startsWith('https://')) baseUrl = `https://${baseUrl}`;
      baseUrl = baseUrl.replace(/\/+$/, '');

      const effectiveTimeoutMs = options.timeoutMs ?? (options.probeOnly ? 1_200 : authTimeoutMs);
      const relayCheck = await relayRuntime.ensureRelayConnected(baseUrl);
      if (!relayCheck.ok) {
        const errMsg = relayCheck.error || coreT('gateway.relayTunnelFailed');
        return {
          ok: false,
          ...(classifyConnectionError(errMsg) === 'auth' ? { authError: true } : {}),
          message: errMsg,
          latency: 0,
        };
      }
      const start = Date.now();
      const isRelayTarget = relayRuntime.isRelayUrl(baseUrl);
      const authDeadlineAt = start + effectiveTimeoutMs;
      const remainingAuthMs = () => Math.max(1, authDeadlineAt - Date.now());
      const runAuthenticateFlow = async (authCtx?: MobileOriginAuthLockContext): Promise<GatewayAuthResult> => {
        const purgedFailure = (): GatewayAuthResult => ({ ok: false, message: coreT('gateway.networkFailed', { error: 'Gateway session cookies cleared' }), latency: Date.now() - start });
        try {
          if (authCtx?.isPurged()) return purgedFailure();
          // 第一跳：探测 /api/status（直连追踪原生在途请求并受 purge 信号中止）
          const statusRes = authCtx
            ? await fetchTrackedDirectStatus(originCookieGuard, baseUrl, authCtx, remainingAuthMs())
            : await fetchWithTimeout(`${baseUrl}/api/status`, { headers: { Accept: 'application/json' } }, remainingAuthMs());
          if (authCtx?.isPurged()) return purgedFailure();
          const latency = Date.now() - start;
          if (!statusRes.ok) {
            await (statusRes as { body?: { cancel?: () => Promise<unknown> } }).body?.cancel?.().catch((e) => console.debug(e));
            const isAuthStatus = statusRes.status === 401 || statusRes.status === 403;
            return {
              ok: false,
              ...(isAuthStatus ? { authError: true } : {}),
              message: coreT('gateway.httpError', { status: statusRes.status }),
              latency,
            };
          }

          const statusData = readJsonObject(await statusRes.json().catch(() => ({})) as unknown);
          if (authCtx?.isPurged()) return purgedFailure();
          const preLoginStatus = parseGatewayStatusSnapshot(statusData);
          const { authRequired } = preLoginStatus;

          if (options.probeOnly) {
            if (options.failFastOnMissingCredentials && authRequired) {
              return {
                ok: false,
                authError: true,
                authRequired: true,
                hasReusableSession: false,
                message: coreT('gateway.authRequired'),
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
            return {
              ok: true,
              message: coreT('gateway.directReady', { latency }),
              latency,
              ...toGatewayAuthStatusFields(preLoginStatus),
            };
          }

          if (!options.username || !options.password) {
            return {
              ok: false,
              authError: true,
              message: coreT('gateway.authRequired'),
              latency,
            };
          }

          const fetchAuth = (url: string, init: RequestInit, signal: AbortSignal): Promise<Response> =>
            relayRuntime.isRelayUrl(url)
              ? relayRuntime.fetchRelay(url, init, signal)
              : fetch(url, originCookieGuard.prepareNonLoginFetch(url, { ...init, signal }));

          // 第二/三跳：密码登录 + WS Ticket（直连经由 originCookieGuard 限时/代际围栏与清理）
          const ticketOutcome = isRelayTarget
            ? await executeRelayGatewayLogin({
                baseUrl,
                username: options.username,
                password: options.password,
                latency,
                timeoutMs: effectiveTimeoutMs,
                fetchRelay: relayRuntime.fetchRelay,
                commitRelayResponseCookies: relayRuntime.commitRelayResponseCookies,
                clearRelayCookie: relayRuntime.bridgeMethods.clearGatewayCookie,
              })
            : await executeDirectGatewayLogin({
                guard: originCookieGuard,
                authCtx,
                baseUrl,
                username: options.username,
                password: options.password,
                latency,
                remainingAuthMs,
                fetchAuth,
              });
          if (authCtx?.isPurged()) return purgedFailure();
          if (!ticketOutcome.ok) return ticketOutcome.result;
          const ticket = ticketOutcome.ticket;
          const finalStatus = await refreshTrackedDirectStatus({
            guard: originCookieGuard,
            baseUrl,
            preLogin: preLoginStatus,
            timeoutMs: effectiveTimeoutMs,
            authCtx,
            fetchAuth,
          });
          if (authCtx?.isPurged()) return purgedFailure();
          return {
            ok: true,
            ticket,
            message: formatGatewayAuthSuccessMessage(latency, finalStatus),
            latency,
            ...toGatewayAuthStatusFields(finalStatus),
          };
        } catch (err: unknown) {
          return {
            ok: false,
            message: coreT('gateway.networkFailed', { error: describeError(err, coreT('gateway.unreachable')) }),
            latency: Date.now() - start,
          };
        }
      };
      if (!options.probeOnly && !isRelayTarget) {
        return await originCookieGuard.withOriginAuthLock(
          baseUrl,
          remainingAuthMs(),
          async (authCtx) => {
            if (originCookieGuard.hasNativeCookieCleaner && !(await originCookieGuard.prepareRetryOrigin(baseUrl, remainingAuthMs()))) {
              return { ok: false, message: coreT('gateway.networkFailed', { error: 'Failed to clear rejected session cookie' }), latency: Date.now() - start };
            }
            return await runAuthenticateFlow(authCtx);
          },
          (reason) => ({ ok: false, message: coreT('gateway.networkFailed', { error: reason }), latency: Date.now() - start }),
        );
      }
      return await runAuthenticateFlow();
    },

    // 5. REST 代理请求
    async httpProxy(options: {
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
    }): Promise<unknown> {
      let base = (options.baseUrl || '').trim();
      if (!base) throw new Error(coreT('gateway.notConfigured'));
      if (base.startsWith('ws://')) base = base.replace('ws://', 'http://');
      if (base.startsWith('wss://')) base = base.replace('wss://', 'https://');
      if (!base.startsWith('http://') && !base.startsWith('https://')) base = `https://${base}`;
      base = base.replace(/\/+$/, '');

      const relayCheck = await relayRuntime.ensureRelayConnected(base);
      if (!relayCheck.ok) {
        throw new Error(relayCheck.error || 'Relay tunnel connect failed');
      }

      let fullUrl = `${base}${options.path.startsWith('/') ? '' : '/'}${options.path}`;
      if (options.params && typeof options.params === 'object') {
        const q = new URLSearchParams();
        for (const [k, v] of Object.entries(options.params)) {
          if (typeof v !== 'undefined' && v !== null) q.append(k, String(v));
        }
        const qs = q.toString();
        if (qs) fullUrl += (fullUrl.includes('?') ? '&' : '?') + qs;
      }
      const headers: Record<string, string> = {
        Accept: 'application/json',
        Origin: base,
      };
      if (options.token) {
        headers['Authorization'] = `Bearer ${options.token}`;
      }
      if (options.ticket) {
        headers['X-WS-Ticket'] = options.ticket;
      }
      applyAllowedProxyHeaders(headers, options.path, options.headers);

      const httpMethod = (options.method || 'GET').trim().toUpperCase();
      const isIdempotentMethod = httpMethod === 'GET' || httpMethod === 'HEAD' || httpMethod === 'OPTIONS';
      const allowRelayAutoRetry = !options.noRetry && isIdempotentMethod;

      const fetchOptions: RequestInit = {
        method: httpMethod,
        headers,
      };
      if (options.body && httpMethod !== 'GET') {
        headers['Content-Type'] = 'application/json';
        fetchOptions.body = JSON.stringify(options.body);
      }

      const requestedMediaMime =
        detectMediaMimeFromRequestPath(fullUrl) ?? detectMediaMimeFromRequestPath(options.path);
      const clampedTimeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) ? Math.min(120_000, Math.max(5_000, Math.floor(options.timeoutMs))) : undefined;
      const effectiveTimeoutMs =
        overrides?.httpProxyTimeoutMs ??
        clampedTimeoutMs ??
        (requestedMediaMime?.startsWith('video/') ? 120_000 : httpProxyTimeoutMs);
      let res: Response;
      try {
        res = await fetchWithTimeout(fullUrl, fetchOptions, effectiveTimeoutMs);
      } catch (fetchErr) {
        const { recoverable, forceRefreshPop } = classifyRecoverableRelayTransportError(fetchErr);
        if (!allowRelayAutoRetry || !relayRuntime.isRelayUrl(fullUrl) || !recoverable) {
          throw fetchErr;
        }
        const recheck = await relayRuntime.ensureRelayConnected(base, { forceRefreshPop });
        if (!recheck.ok) {
          throw new Error(recheck.error || 'Relay tunnel connect failed');
        }
        res = await fetchWithTimeout(fullUrl, fetchOptions, effectiveTimeoutMs);
      }
      if (!res.ok) {
        let detail = '';
        try {
          const parsed = JSON.parse(await res.text().catch(() => '')) as { detail?: unknown; error?: unknown };
          detail = typeof parsed?.detail === 'string' ? parsed.detail : typeof parsed?.error === 'string' ? parsed.error : '';
        // gate-degrade: 非 JSON 响应体没有 detail/error 字段，回退保留 HTTP 状态文本
        } catch {}
        throw new Error(`HTTP ${res.status}: ${detail || res.statusText}`);
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json')) {
        return (await res.json()) as unknown;
      }

      // 图像与可内联音视频/字体/WASM 二进制安全转 Base64 Data URL（上限 50MB，排除 HTML SPA fallback）
      const rawMime = contentType.split(';')[0].trim();
      const isMediaType =
        rawMime.startsWith('image/') ||
        rawMime.startsWith('video/') ||
        rawMime.startsWith('audio/') ||
        rawMime.startsWith('font/') ||
        rawMime.startsWith('application/font-') ||
        rawMime === 'application/vnd.ms-fontobject' ||
        rawMime === 'application/wasm';
      const detectedExtMime = detectPreviewBinaryMimeFromRequestPath(options.path);
      if (isMediaType || (detectedExtMime !== null && !rawMime.includes('text/html'))) {
        const maxInlineLimit =
          typeof options.maxInlineBytes === 'number' &&
          Number.isFinite(options.maxInlineBytes) &&
          options.maxInlineBytes > 0
            ? Math.min(options.maxInlineBytes, 50 * 1024 * 1024)
            : 50 * 1024 * 1024;
        const limitLabel =
          maxInlineLimit >= 1024 * 1024
            ? `${Number((maxInlineLimit / (1024 * 1024)).toFixed(2))}MB`
            : `${Math.max(1, Math.round(maxInlineLimit / 1024))}KB`;
        const contentLengthHeader = res.headers.get('content-length');
        const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
        if (Number.isFinite(declaredLength) && declaredLength > maxInlineLimit) {
          await (res as { body?: { cancel?: () => Promise<unknown> } }).body?.cancel?.().catch(() => {});
          throw new Error(`HTTP 413: Media file exceeds maximum ${limitLabel} inline preview limit`);
        }
        const blob = await res.blob();
        if (blob.size > maxInlineLimit) {
          throw new Error(`HTTP 413: Media file exceeds maximum ${limitLabel} inline preview limit`);
        }
        const resolvedMime = isMediaType ? rawMime : detectedExtMime!;
        const blobType = (blob.type || '').toLowerCase();
        const typedBlob =
          blobType.startsWith('image/') ||
          blobType.startsWith('video/') ||
          blobType.startsWith('audio/') ||
          blobType.startsWith('font/') ||
          blobType.startsWith('application/font-')
            ? blob
            : blob.slice(0, blob.size, resolvedMime);
        // Why: >2MB 的视频若转 Base64 Data URL 会膨胀 ~33% 并长时间阻塞 JS 主线程，优先创建零拷贝 blob: URL 供 <video> 流式播放。
        if (
          resolvedMime.startsWith('video/') &&
          typedBlob.size > 2 * 1024 * 1024 &&
          typeof URL !== 'undefined' &&
          typeof URL.createObjectURL === 'function'
        ) {
          return URL.createObjectURL(typedBlob);
        }
        return await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(typedBlob);
        });
      }

      return await res.text();
    },

    // 6. 外部链接调用 (Browser 插件在系统 Chrome Custom Tabs 或 SFSafariViewController 内安全展示)
    async openExternal(url: string, content?: string): Promise<void> {
      if (!url || typeof url !== 'string') return;
      if (url.startsWith('altstore://') || url.startsWith('sidestore://')) {
        if (typeof window !== 'undefined') {
          window.location.href = url;
        }
        return;
      }
      if (url.startsWith('http://') || url.startsWith('https://')) {
        try {
          await capBrowser.open({ url });
        } catch {
          if (typeof window !== 'undefined') window.open(url, '_blank');
        }
        return;
      }

      // 文本快照临时落地分享
      if (typeof content === 'string' && content.length > 0) {
        try {
          const rawBase = url.split(/[/\\]/).pop() || 'preview.txt';
          const safeName = rawBase.replace(/[^a-zA-Z0-9._-]/g, '_');
          const saved = await Filesystem.writeFile({
            path: `temp/${safeName}`,
            data: content,
            directory: Directory.Cache,
            encoding: Encoding.UTF8,
            recursive: true,
          });
          await Share.share({
            title: safeName,
            url: saved.uri,
          });
        } catch (err) {
          console.warn('[Mobile PAL] openExternal file share failed:', err);
        }
      }
    },

    // 7. 打开文件对话框 (移动端 DOM input[type=file] 触发展开相机/相册/文件选择器)
    async openFileDialog(): Promise<string[] | null> {
      if (typeof document === 'undefined') return null;
      return new Promise<string[] | null>((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.style.position = 'fixed';
        input.style.opacity = '0';
        input.style.pointerEvents = 'none';

        input.onchange = () => {
          const files = input.files;
          if (!files || files.length === 0) {
            resolve(null);
          } else {
            const names = Array.from(files).map((f) => f.name);
            resolve(names);
          }
          if (input.parentNode) input.parentNode.removeChild(input);
        };

        input.oncancel = () => {
          resolve(null);
          if (input.parentNode) input.parentNode.removeChild(input);
        };

        document.body.appendChild(input);
        input.click();
      });
    },

    // 8. 本地文件读取
    async readFile(filePath: string): Promise<string | null> {
      try {
        const res = await Filesystem.readFile({
          path: filePath,
          directory: Directory.Documents,
          encoding: Encoding.UTF8,
        });
        return typeof res.data === 'string' ? res.data : null;
      } catch (err) {
        // gate-degrade: 文件不存在 / 权限被拒都应当表现为"读不到"，返回 null 由调用方显示空态
        console.warn('[Mobile PAL] readFile 失败，按不可读处理:', describeError(err, 'unknown'));
        return null;
      }
    },

    // 9. 文件下载保存 (仅写入本地 Documents/HermesFlux/，不再误弹系统分享面板)
    async saveFile(
      options: SaveFileItemOptions,
    ): Promise<{ success: boolean; canceled?: boolean; filePath?: string; error?: string }> {
      try {
        const safeName = sanitizeSaveFileName(options.fileName);
        const resolved = await resolveMobileFileWriteData(options, true);
        if (resolved.externalRedirect) {
          return { success: true, filePath: resolved.externalRedirect };
        }
        if (resolved.error !== undefined) {
          return { success: false, error: resolved.error };
        }

        const saved = await filesystemApi.writeFile({
          path: `HermesFlux/${safeName}`,
          data: resolved.writeData,
          directory: Directory.Documents,
          encoding: resolved.isRawBase64 ? undefined : Encoding.UTF8,
          recursive: true,
        });

        return { success: true, filePath: saved.uri };
      } catch (err) {
        return { success: false, error: describeError(err, coreT('file.saveFailed')) };
      }
    },

    // 9b. 批量下载保存到 Documents/HermesFlux/
    async saveFilesBatch(options: { items: SaveFileItemOptions[]; title?: string }): Promise<SaveFilesBatchResult> {
      const items = Array.isArray(options?.items) ? options.items : [];
      if (items.length === 0) {
        return { success: false, savedCount: 0, failedCount: 0, error: 'No files to save' };
      }
      const uniqueNames = dedupeBatchFileNames(items.map((it) => it.fileName));
      const filePaths: string[] = [];
      const errors: string[] = [];

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const targetName = uniqueNames[i];
        try {
          const resolved = await resolveMobileFileWriteData(item, false);
          if (resolved.error !== undefined) {
            errors.push(`${targetName}: ${resolved.error}`);
            continue;
          }
          const saved = await filesystemApi.writeFile({
            path: `HermesFlux/${targetName}`,
            data: resolved.writeData,
            directory: Directory.Documents,
            encoding: resolved.isRawBase64 ? undefined : Encoding.UTF8,
            recursive: true,
          });
          filePaths.push(saved.uri);
        } catch (err) {
          errors.push(`${targetName}: ${describeError(err, coreT('file.saveFailed'))}`);
        }
      }

      return {
        success: filePaths.length > 0,
        savedCount: filePaths.length,
        failedCount: errors.length,
        directory: 'Documents/HermesFlux',
        filePaths,
        ...(errors.length > 0 ? { errors, error: errors[0] } : {}),
      };
    },

    // 9c. 原生单文件与多文件批量分享（先写入 Cache 再调用 Share.share({ files })）
    async shareFiles(options: {
      items: SaveFileItemOptions[];
      title?: string;
      dialogTitle?: string;
    }): Promise<ShareFilesResult> {
      const items = Array.isArray(options?.items) ? options.items : [];
      if (items.length === 0) {
        return { success: false, error: 'No files to share' };
      }
      const uniqueNames = dedupeBatchFileNames(items.map((it) => it.fileName));
      const batchDir = `share/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const uris: string[] = [];
      const errors: string[] = [];

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const targetName = uniqueNames[i];
        try {
          const resolved = await resolveMobileFileWriteData(item, false);
          if (resolved.error !== undefined) {
            errors.push(`${targetName}: ${resolved.error}`);
            continue;
          }
          const staged = await filesystemApi.writeFile({
            path: `${batchDir}/${targetName}`,
            data: resolved.writeData,
            directory: Directory.Cache,
            encoding: resolved.isRawBase64 ? undefined : Encoding.UTF8,
            recursive: true,
          });
          uris.push(staged.uri);
        } catch (err) {
          errors.push(`${targetName}: ${describeError(err, coreT('file.sharePrepareFailed'))}`);
        }
      }

      if (uris.length === 0) {
        return { success: false, error: errors[0] || 'No files available to share' };
      }

      try {
        await shareApi.share({
          title: options.title || uniqueNames[0],
          files: uris,
          ...(options.dialogTitle ? { dialogTitle: options.dialogTitle } : {}),
        });
        return { success: true, sharedCount: uris.length };
      } catch (err) {
        const msg = describeError(err, 'Share failed');
        if (/cancel|abort|dismiss/i.test(msg)) {
          return { success: false, canceled: true };
        }
        return { success: false, error: msg };
      }
    },

    // 10. 原生剪贴板双向读写 (附带 DOM 三级降级保底与内存回退)
    async clipboardWrite(text: string): Promise<boolean> {
      const content = typeof text === 'string' ? text : String(text || '');
      if (typeof window !== 'undefined') {
        window.__hermes_clipboard_mem = content;
      }
      try {
        await Clipboard.write({ string: content });
        return true;
      } catch (err) {
        console.warn('[Mobile PAL] 原生剪贴板写入失败，降级 DOM 路径:', describeError(err, 'unknown'));
        // Fallback 1: navigator.clipboard
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          try {
            await navigator.clipboard.writeText(content);
            return true;
          } catch (err2) {
            console.warn('[Mobile PAL] navigator.clipboard 写入失败:', describeError(err2, 'unknown'));
          }
        }
        // Fallback 2: textarea execCommand
        if (typeof document !== 'undefined') {
          try {
            const ta = document.createElement('textarea');
            ta.value = content;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            if (ok) return true;
          } catch (err3) {
            console.warn('[Mobile PAL] execCommand copy 失败:', describeError(err3, 'unknown'));
          }
        }
        // Fallback 3: 内存兜底成功
        return true;
      }
    },

    async clipboardRead(): Promise<string> {
      try {
        const res = await Clipboard.read();
        if (res.value) return res.value;
      } catch (err) {
        console.warn('[Mobile PAL] 原生剪贴板读取失败，降级 DOM 路径:', describeError(err, 'unknown'));
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        try {
          const val = await navigator.clipboard.readText();
          if (val) return val;
        } catch (err2) {
          console.warn('[Mobile PAL] navigator.clipboard 读取失败:', describeError(err2, 'unknown'));
        }
      }
      const mem = typeof window !== 'undefined' ? window.__hermes_clipboard_mem : undefined;
      return typeof mem === 'string' ? mem : '';
    },

    ...(wsProxyPort > 0
      ? {
          proxyWebSocketUrl(wsUrl: string): string {
            if (relayRuntime.isRelayUrl(wsUrl)) {
              return wsUrl;
            }
            const tokenSuffix = wsProxyNonce ? `&token=${encodeURIComponent(wsProxyNonce)}` : '';
            return `ws://127.0.0.1:${wsProxyPort}/__gw/ws?target=${encodeURIComponent(wsUrl)}${tokenSuffix}`;
          },
        }
      : {}),

    // 11. Android / iOS 双皮肤状态栏前景色同步
    async syncStatusBarAppearance(appearance: 'dark' | 'light'): Promise<void> {
      if (!checkPlugin('StatusBar')) return;
      try {
        await capStatusBar.setStyle({
          style: appearance === 'dark' ? Style.Dark : Style.Light,
        });
      } catch (err) {
        // gate-degrade: Web 或旧系统不支持状态栏变色时安全忽略
        console.warn('[Mobile PAL] StatusBar.setStyle failed:', describeError(err, 'unknown'));
      }
    },

    // 12. 细腻触觉反馈（Bot 轮播划过中心等微交互）
    async hapticSelection(): Promise<void> {
      if (!checkPlugin('Haptics')) return;
      try {
        await capHaptics.selectionChanged();
      } catch (err) {
        // gate-degrade: Web 或无震动马达设备平滑降级为静默无操作
        console.warn('[Mobile PAL] Haptics.selectionChanged failed:', describeError(err, 'unknown'));
      }
    },

    // 13. 原生网络连通状态即时读取 (iOS NWPathMonitor / Android ConnectivityManager)
    async getNetworkStatus(): Promise<{ connected: boolean; connectionType: string }> {
      try {
        const status = await capNetwork.getStatus();
        return {
          connected: Boolean(status.connected),
          connectionType: status.connectionType || 'unknown',
        };
      } catch (err) {
        // gate-degrade: 原生 Network 插件不可用时回退 navigator.onLine
        console.warn('[Mobile PAL] Network.getStatus failed:', describeError(err, 'unknown'));
        const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
        return { connected: online, connectionType: online ? 'unknown' : 'none' };
      }
    },

    // 14. 移动端安全密钥库 (App 沙箱隔离持久化存储，串行写队列防止并发读改写覆盖)
    async setGatewaySecret(key: string, value: string): Promise<boolean> {
      assertNonReservedRelaySecretKey(key);
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      secretMemoryCache.set(normalizedKey, value);
      return enqueueSecretWrite(async () => {
        try {
          const existing = await readSecretStoreFile();
          existing[normalizedKey] = value;
          await writeSecretStoreFile(existing);
          return true;
        // gate-degrade: 持久化写入失败时保留当前会话内存并明确返回 false，禁止误判成功删明文
        } catch (err) {
          console.warn('[Mobile PAL] setGatewaySecret 持久化失败:', describeError(err, 'unknown'));
          return false;
        }
      });
    },

    async getGatewaySecret(key: string): Promise<string | null> {
      assertNonReservedRelaySecretKey(key);
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return null;
      const memVal = secretMemoryCache.get(normalizedKey);
      if (typeof memVal === 'string') return memVal;
      try {
        const stored = await readSecretStoreFile();
        const diskVal = stored[normalizedKey];
        if (typeof diskVal === 'string') {
          secretMemoryCache.set(normalizedKey, diskVal);
          return diskVal;
        }
        return null;
      // gate-degrade: 移动端沙箱文件读取异常视为未保存，不阻断初始化
      } catch (err) {
        console.warn('[Mobile PAL] getGatewaySecret 读取失败:', describeError(err, 'unknown'));
        return null;
      }
    },

    async deleteGatewaySecret(key: string): Promise<boolean> {
      assertNonReservedRelaySecretKey(key);
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      return enqueueSecretWrite(async () => {
        const memRemoved = secretMemoryCache.delete(normalizedKey);
        try {
          const existing = await readSecretStoreFile();
          if (!(normalizedKey in existing)) {
            return memRemoved;
          }
          delete existing[normalizedKey];
          await writeSecretStoreFile(existing);
          return true;
        // gate-degrade: 移动端沙箱文件删除失败仅保留内存删除
        } catch (err) {
          console.warn('[Mobile PAL] deleteGatewaySecret 删除失败:', describeError(err, 'unknown'));
          return memRemoved;
        }
      });
    },

    async hasGatewaySecret(key: string): Promise<boolean> {
      assertNonReservedRelaySecretKey(key);
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      if (secretMemoryCache.has(normalizedKey)) return true;
      const stored = await readSecretStoreFile();
      return Object.prototype.hasOwnProperty.call(stored, normalizedKey);
    },

    async listGatewaySecretKeys(): Promise<string[]> {
      const stored = await readSecretStoreFile();
      return Array.from(new Set([...Object.keys(stored), ...secretMemoryCache.keys()])).filter(
        (k) => !isReservedRelaySecretKey(k),
      );
    },

    ...relayRuntime.bridgeMethods,
    clearGatewayCookie: (originOrUrl: string) =>
      relayRuntime.isRelayUrl(originOrUrl)
        ? relayRuntime.bridgeMethods.clearGatewayCookie(originOrUrl)
        : originCookieGuard.clearOrigin(originOrUrl),

    // 15. 移动端软件更新检查（官网主源 + GitHub Releases 兜底）
    async getUpdateState(): Promise<MobileUpdateState> {
      return mobileUpdater.getUpdateState();
    },

    async checkForUpdates(options?: { locale?: 'zh' | 'en' | string }): Promise<MobileUpdateState> {
      return mobileUpdater.checkForUpdates(options);
    },

    async downloadUpdate(): Promise<MobileUpdateState> {
      return mobileUpdater.downloadUpdate();
    },

    async installUpdate(): Promise<MobileUpdateState> {
      return mobileUpdater.installUpdate();
    },

    async openUpdateUrl(url: string): Promise<boolean> {
      return mobileUpdater.openUpdateUrl(url);
    },

    onUpdateStateChange(listener: (state: MobileUpdateState) => void): () => void {
      return mobileUpdater.onUpdateStateChange(listener);
    },

    ...createMobileTelemetryStorage(filesystemApi, Directory.Data, Encoding.UTF8, (err) => logBridgeDegrade(err)),

    onTelemetryLifecycle(handlers: {
      onPause?: () => void | Promise<void>;
      onResume?: () => void | Promise<void>;
    }): () => void {
      telemetryLifecycleHandlers.add(handlers);
      return () => telemetryLifecycleHandlers.delete(handlers);
    },
  };

  const apkUpdaterPlugin =
    overrides?.apkUpdater ??
    (currentPlatform === 'android' && checkPlugin('ApkUpdater') ? NativeApkUpdater : undefined);

  const mobileUpdater = createMobileUpdater({
    platform: currentPlatform,
    getAppVersion: async () => {
      try {
        const info = await capApp.getInfo();
        return info.version || BUILD_FALLBACK_APP_VERSION;
      } catch (err) {
        // gate-degrade: 原生版本插件不可用时安全回落默认版本号
        console.warn('[Mobile PAL] App.getInfo unavailable for updater:', describeError(err, 'unknown'));
        return BUILD_FALLBACK_APP_VERSION;
      }
    },
    fetchImpl: (...args: Parameters<typeof fetch>) => fetchWithTimeout(String(args[0]), args[1] ?? {}, 12000),
    openExternal: (url: string) => bridge.openExternal(url),
    downloadAndInstallApk: apkUpdaterPlugin
      ? async (req, onProgress) => {
          let handle: PluginListenerHandle | undefined;
          try {
            handle = await apkUpdaterPlugin.addListener('downloadProgress', (ev) => {
              if (typeof ev?.percent === 'number') {
                onProgress(ev.percent);
              }
            });
            return await apkUpdaterPlugin.downloadAndInstall(req);
          } finally {
            // gate-degrade: 监听句柄释放失败时仅记录警告，不影响更新结果返回
            await handle?.remove().catch((err) => {
              console.warn('[Mobile PAL] ApkUpdater removeListener degraded:', describeError(err, 'unknown'));
            });
          }
        }
      : undefined,
  });

  const logBridgeDegrade = (err: unknown): void => {
    // gate-degrade: Web 或宿主不支持原生生命周期/键盘/返回键监听时安全降级
    console.warn('[Mobile PAL] native hook degraded:', describeError(err, 'unknown'));
  };

  const isNativeAndroid = currentPlatform === 'android';

  const setKeyboardHeightCss = (px: number): void => {
    if (typeof document !== 'undefined') {
      document.documentElement.style.setProperty('--keyboard-height', `${px}px`);
    }
  };

  const readCurrentViewportWidth = (): number =>
    typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0
      ? window.innerWidth
      : 0;

  const readCurrentViewportHeight = (): number =>
    typeof window !== 'undefined' && typeof window.innerHeight === 'number' && window.innerHeight > 0
      ? window.innerHeight
      : 0;

  let lastViewportWidth = readCurrentViewportWidth();
  let baselineViewportHeight = readCurrentViewportHeight();

  // 同宽下仅允许向上校准基线高度（防 resize 早于 keyboardWillShow 到达时污染基准高度）
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      const w = readCurrentViewportWidth();
      const h = readCurrentViewportHeight();
      if (w > 0 && h > 0) {
        if (w !== lastViewportWidth) {
          lastViewportWidth = w;
          baselineViewportHeight = h;
        } else if (h > baselineViewportHeight) {
          baselineViewportHeight = h;
        }
      }
    });
  }

  // 软键盘动态避让监听 (安全检查与异步未捕获异常防御)
  if (checkPlugin('Keyboard')) {
    const handleKeyboardShow = (phase: 'willShow' | 'didShow', info?: { keyboardHeight?: number }): void => {
      const cssHeight = resolveCssKeyboardHeight({
        isNativeAndroid,
        reportedKeyboardHeight: info?.keyboardHeight ?? 0,
        baselineViewportHeight,
        currentViewportHeight: readCurrentViewportHeight(),
        phase,
      });
      setKeyboardHeightCss(cssHeight);
    };

    const handleKeyboardHide = (isDidHide: boolean): void => {
      setKeyboardHeightCss(0);
      if (isDidHide) {
        const currentHeight = readCurrentViewportHeight();
        if (currentHeight > baselineViewportHeight) {
          baselineViewportHeight = currentHeight;
        }
      }
    };

    capKeyboard.addListener('keyboardWillShow', (info) => {
      handleKeyboardShow('willShow', info);
    }).catch(logBridgeDegrade);
    capKeyboard.addListener('keyboardDidShow', (info) => {
      handleKeyboardShow('didShow', info);
    }).catch(logBridgeDegrade);
    capKeyboard.addListener('keyboardWillHide', () => {
      handleKeyboardHide(false);
    }).catch(logBridgeDegrade);
    capKeyboard.addListener('keyboardDidHide', () => {
      handleKeyboardHide(true);
    }).catch(logBridgeDegrade);
  } else if (typeof window !== 'undefined' && window.visualViewport) {
    const vv = window.visualViewport;
    const syncVisualViewport = (): void => {
      const cssHeight = resolveVisualViewportKeyboardHeight(
        readCurrentViewportHeight(),
        vv.height,
        vv.offsetTop,
      );
      setKeyboardHeightCss(cssHeight);
    };
    vv.addEventListener('resize', syncVisualViewport);
    vv.addEventListener('scroll', syncVisualViewport);
  }

  // 前后台生命周期与 Android 物理返回键监听 (安全检查与异步未捕获异常防御)
  if (checkPlugin('App')) {
    let lastAppActiveState: boolean | null = null;
    capApp.addListener('appStateChange', (state) => {
      if (lastAppActiveState === state.isActive) {
        return;
      }
      lastAppActiveState = state.isActive;
      if (state.isActive) {
        void mobileRelayBridge.handleAppResume().catch(logBridgeDegrade);
        for (const h of telemetryLifecycleHandlers) {
          void Promise.resolve(h.onResume?.()).catch(logBridgeDegrade);
        }
      } else {
        for (const h of telemetryLifecycleHandlers) {
          void Promise.resolve(h.onPause?.()).catch(logBridgeDegrade);
        }
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(state.isActive ? 'hermes-mobile-resume' : 'hermes-mobile-pause'));
      }
    }).catch(logBridgeDegrade);

    capApp.addListener('backButton', () => {
      if (typeof window === 'undefined') return;
      const ev = new CustomEvent('hermes-mobile-back', { cancelable: true });
      const notConsumed = window.dispatchEvent(ev);
      if (notConsumed) {
        void capApp.minimizeApp().catch(logBridgeDegrade);
      }
    }).catch(logBridgeDegrade);
  }

  // 系统外链 OAuth 浏览器关停事件转发：驱动 connectors.operation.wake 自动探测授权终态
  if (checkPlugin('Browser')) {
    capBrowser.addListener('browserFinished', () => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('hermes-mobile-browser-finished'));
      }
    }).catch(logBridgeDegrade);
  }

  // 原生网络接口变化监听：精确捕捉 Wi-Fi <-> 5G / VPN 静默切换与断开恢复（严格过滤同状态能力抖动）
  if (checkPlugin('Network') || overrides?.network) {
    let previousConnected: boolean | null = null;
    let previousType = 'unknown';
    let observedChangeEvent = false;
    void capNetwork.getStatus().then((initial) => {
      if (!observedChangeEvent) {
        previousConnected = Boolean(initial.connected);
        previousType = initial.connectionType || 'unknown';
      }
    }).catch(logBridgeDegrade);

    capNetwork.addListener('networkStatusChange', (status) => {
      observedChangeEvent = true;
      const nextConnected = Boolean(status.connected);
      const nextType = status.connectionType || 'unknown';
      const prevConn = previousConnected;
      const prevType = previousType;
      previousConnected = nextConnected;
      previousType = nextType;
      if (prevConn !== null && prevConn === nextConnected && prevType === nextType) return;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('hermes-mobile-network-change', {
          detail: { connected: nextConnected, connectionType: nextType, previousType: prevType },
        }));
      }
    }).catch(logBridgeDegrade);
  }

  return bridge;
}

/**
 * 冷启动阶段立即按移动端持久化偏好（默认跟随系统）推导双皮肤与状态栏极性，避免深浅闪烁。
 */
export function resolveInitialMobileAppearance(): {
  skin: 'obsidian-gold' | 'jade-white';
  appearance: 'dark' | 'light';
} {
  let savedPref: string | null = null;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      savedPref = window.localStorage.getItem('hermes_flux_mobile_appearance');
    }
  // gate-degrade: 隐私模式或测试桩禁用 localStorage 时回落系统深浅色判定
  } catch {}
  let appearance: 'dark' | 'light';
  if (savedPref === 'light') {
    appearance = 'light';
  } else if (savedPref === 'dark') {
    appearance = 'dark';
  } else {
    const prefersDark =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : true;
    appearance = prefersDark ? 'dark' : 'light';
  }
  return {
    skin: appearance === 'light' ? 'jade-white' : 'obsidian-gold',
    appearance,
  };
}

function applyInitialMobileDocumentAppearance(bridge?: HermesMobileBridge): void {
  const { skin, appearance } = resolveInitialMobileAppearance();
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute?.('data-theme', skin);
    document.documentElement.setAttribute?.('data-appearance', appearance);
  }
  if (bridge?.syncStatusBarAppearance) {
    void bridge.syncStatusBarAppearance(appearance);
  }
}

// 自动向全局注入（同时注入 hermesMobile 与 hermesDesktop，彻底消灭未适配代码的报错与冲突）
if (typeof window !== 'undefined') {
  const mobileBridge = createCapacitorPlatformBridge();
  window.hermesMobile = mobileBridge;
  if (!window.hermesDesktop) {
    window.hermesDesktop = mobileBridge;
  }
  applyInitialMobileDocumentAppearance(mobileBridge);
}
