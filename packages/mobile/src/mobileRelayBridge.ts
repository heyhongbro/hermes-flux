import {
  buildOtpChallengeUrl,
  isRelaySyntheticUrl,
  parseOtpChallengeCallbackUrl,
  RelayTunnelManager,
  type IRpcSocket,
  type RelayClientSessionConfig,
  type RelayTunnelClient,
} from '@hermes-flux/core';

export interface MobileDeepLinkResult {
  readonly code: string;
  readonly state: string;
  readonly source: 'custom_scheme' | 'universal_link';
}

export interface MobileOtpChallengeRequest {
  readonly controlPlaneUrl: string;
  readonly challengeUrl: string;
  readonly siteKey: string;
  readonly reason: string;
  readonly locale?: string;
}

export type MobileOtpChallengeSolver = (req: MobileOtpChallengeRequest) => Promise<string | null>;

export interface MobileListenerHandleLike {
  remove(): Promise<void> | void;
}

export interface MobileChallengeBrowserLike {
  open(options: { url: string }): Promise<void>;
  close?: () => Promise<void>;
  addListener(
    eventName: 'browserFinished',
    listenerFunc: () => void,
  ): Promise<MobileListenerHandleLike>;
}

export interface MobileChallengeAppLike {
  addListener(
    eventName: 'appUrlOpen',
    listenerFunc: (event: { url: string }) => void,
  ): Promise<MobileListenerHandleLike>;
}

export interface MobileRelayBridge {
  readonly manager: RelayTunnelManager;
  readonly fetchImpl: typeof fetch;
  registerSession(config: RelayClientSessionConfig): RelayTunnelClient;
  openRpcSocket(wsUrl: string): IRpcSocket;
  isRelayUrl(rawUrl?: string): boolean;
  handleAppResume(): Promise<void>;
  disposeAll(): void;
}

export function parseDeepLinkCallback(rawUrl: string): MobileDeepLinkResult | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    const code = u.searchParams.get('code')?.trim() || '';
    const state = u.searchParams.get('state')?.trim() || '';
    if (!code) return null;
    if (u.protocol === 'hermesflux:' && u.hostname === 'auth' && u.pathname.startsWith('/callback')) {
      return { code, state, source: 'custom_scheme' };
    }
    if (
      u.protocol === 'https:' &&
      (u.hostname.toLowerCase() === 'broker.hermesflux.com' ||
        u.hostname.toLowerCase() === 'cloud.hermesflux.com' ||
        u.hostname.toLowerCase() === 'accounts.hermesflux.com') &&
      u.pathname.startsWith('/app-callback')
    ) {
      return { code, state, source: 'universal_link' };
    }
    return null;
  // gate-degrade: 非法或非回调 Deep Link URL 安全忽略
  } catch {
    return null;
  }
}

export function parseChallengeDeepLink(rawUrl: string): string | null {
  return parseOtpChallengeCallbackUrl(rawUrl, 'mobile');
}

export function createMobileOtpChallengeSolver(deps: {
  browser: MobileChallengeBrowserLike;
  app: MobileChallengeAppLike;
  cancelGraceMs?: number;
  timeoutMs?: number;
  scheduleTimeout?: (cb: () => void, ms: number) => unknown;
  clearScheduledTimeout?: (handle: unknown) => void;
}): MobileOtpChallengeSolver {
  const cancelGraceMs = deps.cancelGraceMs ?? 300;
  const timeoutMs = deps.timeoutMs ?? 120_000;
  const scheduleTimeout =
    deps.scheduleTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearScheduledTimeout =
    deps.clearScheduledTimeout ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  return async (req: MobileOtpChallengeRequest): Promise<string | null> => {
    const targetUrl = buildOtpChallengeUrl(req.controlPlaneUrl, req.challengeUrl, 'mobile', req.locale);

    return await new Promise<string | null>((resolve) => {
      let settled = false;
      let cancelTimer: unknown = null;
      let overallTimer: unknown = null;
      let urlHandle: MobileListenerHandleLike | null = null;
      let finishedHandle: MobileListenerHandleLike | null = null;

      const cleanupListeners = (): void => {
        if (cancelTimer !== null) {
          clearScheduledTimeout(cancelTimer);
          cancelTimer = null;
        }
        if (overallTimer !== null) {
          clearScheduledTimeout(overallTimer);
          overallTimer = null;
        }
        if (urlHandle) {
          void Promise.resolve(urlHandle.remove()).catch(() => undefined);
          urlHandle = null;
        }
        if (finishedHandle) {
          void Promise.resolve(finishedHandle.remove()).catch(() => undefined);
          finishedHandle = null;
        }
      };

      const finish = (token: string | null): void => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        resolve(token);
      };

      const start = async (): Promise<void> => {
        try {
          urlHandle = await deps.app.addListener('appUrlOpen', (ev) => {
            const token = parseChallengeDeepLink(ev.url);
            if (!token) return;
            if (deps.browser.close) {
              try {
                void Promise.resolve(deps.browser.close()).catch(() => undefined);
              // gate-degrade: 关闭系统浏览器失败不影响已捕获的验证令牌
              } catch {
                // ignore close failure
              }
            }
            finish(token);
          });
          if (settled) {
            cleanupListeners();
            return;
          }

          finishedHandle = await deps.browser.addListener('browserFinished', () => {
            if (settled) return;
            if (cancelGraceMs <= 0) {
              finish(null);
              return;
            }
            if (cancelTimer === null) {
              cancelTimer = scheduleTimeout(() => finish(null), cancelGraceMs);
            }
          });
          if (settled) {
            cleanupListeners();
            return;
          }

          if (timeoutMs > 0) {
            overallTimer = scheduleTimeout(() => finish(null), timeoutMs);
          }

          await deps.browser.open({ url: targetUrl });
        // gate-degrade: 系统浏览器唤起失败或取消时按验证中断安全结束
        } catch {
          finish(null);
        }
      };

      void start();
    });
  };
}

export function createMobileRelayBridge(opts?: {
  fallbackFetch?: typeof fetch;
  onResumeReconnect?: () => Promise<void> | void;
}): MobileRelayBridge {
  const manager = new RelayTunnelManager();
  const fallback: typeof fetch =
    opts?.fallbackFetch ?? ((input, init) => globalThis.fetch(input, init));
  const fetchImpl = manager.createFetchAdapter(fallback);

  return {
    manager,
    fetchImpl,
    registerSession: (config) => manager.registerSession(config),
    openRpcSocket: (wsUrl) => manager.openRpcSocketForUrl(wsUrl),
    isRelayUrl: (rawUrl) => isRelaySyntheticUrl(rawUrl),
    async handleAppResume(): Promise<void> {
      await opts?.onResumeReconnect?.();
    },
    disposeAll: () => manager.disposeAll(),
  };
}
