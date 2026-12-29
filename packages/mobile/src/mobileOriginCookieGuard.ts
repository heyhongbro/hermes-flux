/**
 * Mobile Direct Origin Cookie Containment Guard
 * (packages/mobile/src/mobileOriginCookieGuard.ts)
 *
 * 【设计意图 (Why)】
 * 移动端直连（WebView / Chromium / CapacitorHttp）在 `POST /auth/password-login`
 * 收到响应头时，底层 Cookie Jar 可能已写入 `HttpOnly` 会话 Cookie；若响应体截断、
 * 超时、损坏、被并发覆盖或返回非 2xx，JS 无法通过 `document.cookie` 擦除 `HttpOnly` Cookie。
 * 本模块统一维护源级污染集合（持久化至 localStorage）、在途登录态（pending）、
 * 单调代际栅栏（epoch）与限时原生清理：
 * - 统一归一化 `http://`、`https://`、`ws://`、`wss://` 源，消除 WS 清理盲区（R19-P2-5）；
 * - 持久化受污染源并在刷新/重建桥后立即生效；无原生清理插件时对受污染源重试快速失败（R19-P2-1）；
 * - 登录派发前即置 pending 隔离并发请求，并发/重叠登录通过递增 epoch 与中止旧请求阻断陈旧提交（R19-P2-2）；
 * - 原生 Android/iOS 下 `CapacitorCookies.clearCookies` 失败或超时时准确返回 `false`，并对后续
 *   非登录请求与重试 fail-closed（绝不调用原生 fetch 防止 `CapacitorCookieManager` 附带脏 Cookie，R19-P2-3）；
 * - 原生清理严格受限于登录剩余截止时间，超时即返回且陈旧清理迟到结果被 epoch/settled 栅栏丢弃（R19-P2-4）。
 */

import {
  buildGatewayAuthHttpFailureResult,
  coreT,
  parseWsTicketAuthResponse,
  runWithDeadline,
  verifyCompletedLoginResponse,
  type GatewayAuthResult,
} from '@hermes-flux/core';

export const TAINTED_ORIGINS_STORAGE_KEY = 'hermes_mobile_tainted_cookie_origins_v1';

export type CookieGuardStorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface MobileDirectLoginContext {
  readonly signal: AbortSignal;
  isCurrentEpoch(): boolean;
  commitLogin(): boolean;
  waitForNoPendingLogins(remainingMs: number): Promise<boolean>;
  cleanupFailedLogin(remainingMs: number): Promise<boolean>;
}

export interface MobileOriginCookieGuard {
  readonly hasNativeCookieCleaner: boolean;
  clearOrigin(urlOrOrigin: string, options?: { timeoutMs?: number }): Promise<boolean>;
  isTainted(urlOrOrigin: string): boolean;
  isPending(urlOrOrigin: string): boolean;
  isBlocked(urlOrOrigin: string): boolean;
  prepareNonLoginFetch(url: string, init: RequestInit): RequestInit;
  prepareRetryOrigin(urlOrOrigin: string, timeoutMs: number): Promise<boolean>;
  runLoginAttempt<T>(
    urlOrOrigin: string,
    timeoutMs: number,
    executor: (ctx: MobileDirectLoginContext) => Promise<T>,
    onBlocked: (reason: string) => T,
  ): Promise<T>;
}

export function normalizeCookieOrigin(urlOrOrigin: string): string | null {
  const trimmed = (urlOrOrigin || '').trim();
  if (!trimmed) return null;
  let normalized = trimmed;
  if (/^ws:\/\//i.test(normalized)) {
    normalized = `http://${normalized.slice(5)}`;
  } else if (/^wss:\/\//i.test(normalized)) {
    normalized = `https://${normalized.slice(6)}`;
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin.toLowerCase();
  // gate-degrade: 非法 URL 或非 HTTP/WS 协议不纳入同源 Cookie 隔离
  } catch {
    return null;
  }
}

export function mergeAbortSignals(
  a: AbortSignal,
  b: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const forward = (src: AbortSignal) => {
    if (!controller.signal.aborted) controller.abort(src.reason);
  };
  if (a.aborted) {
    forward(a);
    return { signal: controller.signal, cleanup: () => {} };
  }
  if (b.aborted) {
    forward(b);
    return { signal: controller.signal, cleanup: () => {} };
  }
  const onA = () => forward(a);
  const onB = () => forward(b);
  a.addEventListener('abort', onA, { once: true });
  b.addEventListener('abort', onB, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      a.removeEventListener('abort', onA);
      b.removeEventListener('abort', onB);
    },
  };
}

function resolveDefaultStorage(): CookieGuardStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  // gate-degrade: 受限沙箱或无 localStorage 环境仅使用内存态隔离
  } catch {
    return null;
  }
  return null;
}

export function createMobileOriginCookieGuard(options?: {
  hasNativeCookieCleaner?: boolean;
  clearNativeCookies?: (origin: string) => Promise<void>;
  storage?: CookieGuardStorageLike | null;
  defaultClearTimeoutMs?: number;
}): MobileOriginCookieGuard {
  const clearNativeCookies = options?.clearNativeCookies;
  const hasNativeCookieCleaner = Boolean(options?.hasNativeCookieCleaner && clearNativeCookies);
  const storage = options?.storage !== undefined ? options.storage : resolveDefaultStorage();
  const defaultClearTimeoutMs =
    typeof options?.defaultClearTimeoutMs === 'number' &&
    Number.isFinite(options.defaultClearTimeoutMs) &&
    options.defaultClearTimeoutMs > 0
      ? options.defaultClearTimeoutMs
      : 3_000;

  const taintedOrigins = new Set<string>();
  const pendingCounts = new Map<string, number>();
  const pendingWaiters = new Map<string, Set<() => void>>();
  const rejectionEpochs = new Map<string, number>();
  const activeControllers = new Map<string, Set<AbortController>>();

  const hydrateTainted = (): void => {
    if (!storage) return;
    try {
      const raw = storage.getItem(TAINTED_ORIGINS_STORAGE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const entry of parsed) {
        if (typeof entry !== 'string') continue;
        const origin = normalizeCookieOrigin(entry);
        if (origin) taintedOrigins.add(origin);
      }
    // gate-degrade: 持久化污染表损坏或不可读时降级为当前会话内存态
    } catch {
      return;
    }
  };

  const persistTainted = (): void => {
    if (!storage) return;
    try {
      storage.setItem(TAINTED_ORIGINS_STORAGE_KEY, JSON.stringify(Array.from(taintedOrigins)));
    // gate-degrade: 持久化写入失败时保留内存污染态不中断主链路
    } catch {
      return;
    }
  };

  hydrateTainted();

  const getRejectionEpoch = (origin: string): number => rejectionEpochs.get(origin) ?? 0;
  const bumpRejectionEpoch = (origin: string): number => {
    const next = getRejectionEpoch(origin) + 1;
    rejectionEpochs.set(origin, next);
    return next;
  };
  const notifyNoPendingIfEmpty = (origin: string): void => {
    if ((pendingCounts.get(origin) ?? 0) > 0) return;
    const waiters = pendingWaiters.get(origin);
    if (!waiters) return;
    pendingWaiters.delete(origin);
    for (const wake of waiters) wake();
  };
  const abortOriginControllers = (origin: string, reason: Error): void => {
    const set = activeControllers.get(origin);
    if (!set) return;
    activeControllers.delete(origin);
    for (const ctrl of set) ctrl.abort(reason);
  };
  const markTainted = (origin: string): void => {
    taintedOrigins.add(origin);
    persistTainted();
  };
  const clearTainted = (origin: string): void => {
    if (taintedOrigins.delete(origin)) {
      persistTainted();
    }
  };

  const clearOriginInternal = async (
    origin: string,
    timeoutMs: number,
    fenceEpoch: number,
  ): Promise<boolean> => {
    markTainted(origin);
    if (!hasNativeCookieCleaner || !clearNativeCookies) {
      return true;
    }
    const boundedMs = Math.max(1, Math.floor(timeoutMs));
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (cleared: boolean) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        resolve(cleared);
      };
      timer = setTimeout(() => {
        finish(false);
      }, boundedMs);
      Promise.resolve()
        .then(() => clearNativeCookies(origin))
        .then(
          () => {
            if (!settled && getRejectionEpoch(origin) === fenceEpoch) {
              clearTainted(origin);
              finish(true);
            } else {
              finish(false);
            }
          },
          // gate-degrade: 原生 CapacitorCookies.clearCookies 异常时保持 tainted 状态并返回 false
          () => {
            finish(false);
          },
        );
    });
  };

  const isTainted = (urlOrOrigin: string): boolean => {
    const origin = normalizeCookieOrigin(urlOrOrigin);
    return origin !== null && taintedOrigins.has(origin);
  };

  const isPending = (urlOrOrigin: string): boolean => {
    const origin = normalizeCookieOrigin(urlOrOrigin);
    return origin !== null && (pendingCounts.get(origin) ?? 0) > 0;
  };

  const isBlocked = (urlOrOrigin: string): boolean => isTainted(urlOrOrigin) || isPending(urlOrOrigin);

  return {
    hasNativeCookieCleaner,

    async clearOrigin(urlOrOrigin: string, clearOpts?: { timeoutMs?: number }): Promise<boolean> {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (!origin) return false;
      const nextEpoch = bumpRejectionEpoch(origin);
      abortOriginControllers(origin, new Error('Gateway session cookies cleared'));
      const timeoutMs =
        typeof clearOpts?.timeoutMs === 'number' && Number.isFinite(clearOpts.timeoutMs) && clearOpts.timeoutMs > 0
          ? clearOpts.timeoutMs
          : defaultClearTimeoutMs;
      return await clearOriginInternal(origin, timeoutMs, nextEpoch);
    },

    isTainted,
    isPending,
    isBlocked,

    prepareNonLoginFetch(url: string, init: RequestInit): RequestInit {
      if (!isBlocked(url)) return init;
      if (hasNativeCookieCleaner) {
        throw new Error('Gateway session cookie cleanup is pending or unconfirmed');
      }
      return { ...init, credentials: 'omit' };
    },

    async prepareRetryOrigin(urlOrOrigin: string, timeoutMs: number): Promise<boolean> {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (!origin) return false;
      if (!taintedOrigins.has(origin)) return true;
      if (!hasNativeCookieCleaner) return false;
      const nextEpoch = bumpRejectionEpoch(origin);
      return await clearOriginInternal(origin, timeoutMs, nextEpoch);
    },

    async runLoginAttempt<T>(
      urlOrOrigin: string,
      timeoutMs: number,
      executor: (ctx: MobileDirectLoginContext) => Promise<T>,
      onBlocked: (reason: string) => T,
    ): Promise<T> {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (!origin) {
        return onBlocked('Invalid gateway origin');
      }
      const deadlineAt = Date.now() + Math.max(1, timeoutMs);
      const remainingMs = () => Math.max(1, deadlineAt - Date.now());
      if (taintedOrigins.has(origin)) {
        if (!hasNativeCookieCleaner) {
          return onBlocked('Rejected session cookie cannot be cleared without native cookie isolation');
        }
        const clearEpoch = bumpRejectionEpoch(origin);
        const cleared = await clearOriginInternal(origin, remainingMs(), clearEpoch);
        if (!cleared) {
          return onBlocked('Failed to clear rejected native session cookie before login retry');
        }
      }

      const startRejectionEpoch = getRejectionEpoch(origin);
      const controller = new AbortController();
      let ctrlSet = activeControllers.get(origin);
      if (!ctrlSet) {
        ctrlSet = new Set();
        activeControllers.set(origin, ctrlSet);
      }
      ctrlSet.add(controller);
      pendingCounts.set(origin, (pendingCounts.get(origin) ?? 0) + 1);

      let committed = false;
      let cleanupHandled = false;
      let pendingReleased = false;
      const releasePending = () => {
        if (pendingReleased) return;
        pendingReleased = true;
        const next = (pendingCounts.get(origin) ?? 1) - 1;
        if (next <= 0) pendingCounts.delete(origin);
        else pendingCounts.set(origin, next);
        notifyNoPendingIfEmpty(origin);
      };
      const isCurrentEpoch = () =>
        getRejectionEpoch(origin) === startRejectionEpoch && !controller.signal.aborted && !taintedOrigins.has(origin);

      const ctx: MobileDirectLoginContext = {
        signal: controller.signal,
        isCurrentEpoch,
        commitLogin() {
          if (!isCurrentEpoch()) {
            return false;
          }
          committed = true;
          releasePending();
          return true;
        },
        async waitForNoPendingLogins(waitMs: number): Promise<boolean> {
          if ((pendingCounts.get(origin) ?? 0) === 0) return isCurrentEpoch();
          const boundedWait = Math.max(1, Math.floor(waitMs));
          await new Promise<void>((resolve) => {
            let done = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const finish = () => {
              if (done) return;
              done = true;
              if (timer !== undefined) clearTimeout(timer);
              pendingWaiters.get(origin)?.delete(finish);
              controller.signal.removeEventListener('abort', finish);
              resolve();
            };
            let set = pendingWaiters.get(origin);
            if (!set) {
              set = new Set();
              pendingWaiters.set(origin, set);
            }
            set.add(finish);
            controller.signal.addEventListener('abort', finish, { once: true });
            timer = setTimeout(finish, boundedWait);
          });
          return (pendingCounts.get(origin) ?? 0) === 0 && isCurrentEpoch();
        },
        async cleanupFailedLogin(cleanupMs: number): Promise<boolean> {
          cleanupHandled = true;
          releasePending();
          if (getRejectionEpoch(origin) !== startRejectionEpoch || controller.signal.aborted) {
            return false;
          }
          const failEpoch = bumpRejectionEpoch(origin);
          abortOriginControllers(origin, new Error('Concurrent gateway login rejected'));
          return await clearOriginInternal(origin, cleanupMs, failEpoch);
        },
      };

      try {
        return await executor(ctx);
      } finally {
        releasePending();
        const set = activeControllers.get(origin);
        if (set) {
          set.delete(controller);
          if (set.size === 0) activeControllers.delete(origin);
        }
        if (!committed && !cleanupHandled && getRejectionEpoch(origin) === startRejectionEpoch && !taintedOrigins.has(origin)) {
          bumpRejectionEpoch(origin);
          markTainted(origin);
        }
      }
    },
  };
}

export function createBridgeOriginCookieGuard(
  overrides:
    | {
        cookies?: { clearCookies(options?: { url?: string }): Promise<void> };
        cookieGuardStorage?: CookieGuardStorageLike | null;
      }
    | undefined,
  hasNativePlugin: boolean,
  defaultNativeCookies: { clearCookies(options?: { url?: string }): Promise<void> },
  authTimeoutMs: number,
): MobileOriginCookieGuard {
  const nativeCleaner = overrides?.cookies ?? (hasNativePlugin ? defaultNativeCookies : undefined);
  return createMobileOriginCookieGuard({
    hasNativeCookieCleaner: Boolean(nativeCleaner),
    storage: overrides?.cookieGuardStorage,
    defaultClearTimeoutMs: Math.min(authTimeoutMs, 3_000),
    clearNativeCookies: nativeCleaner
      ? async (origin) => {
          await nativeCleaner.clearCookies({ url: origin });
        }
      : undefined,
  });
}

export async function executeRelayGatewayLogin(params: {
  baseUrl: string;
  username: string;
  password: string;
  latency: number;
  timeoutMs: number;
  fetchRelay: (url: string, init: RequestInit, signal: AbortSignal, opts?: { deferCookieCapture?: boolean }) => Promise<Response>;
  commitRelayResponseCookies: (url: string, res: Response) => void;
  clearRelayCookie: (baseUrl: string) => Promise<boolean>;
}): Promise<{ ok: true; ticket: string } | { ok: false; result: GatewayAuthResult }> {
  const { baseUrl, username, password, latency, timeoutMs, fetchRelay, commitRelayResponseCookies, clearRelayCookie } = params;
  const loginUrl = `${baseUrl}/auth/password-login`;
  const loginInit: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: baseUrl },
    body: JSON.stringify({ username, password, provider: 'basic' }),
  };
  let loginCommitted = false;
  const loginFailed = await runWithDeadline(timeoutMs, async (signal) => {
    const loginRes = await fetchRelay(loginUrl, loginInit, signal, { deferCookieCapture: true });
    if (!loginRes.ok) {
      return await buildGatewayAuthHttpFailureResult(loginRes, 'login', latency, undefined, { signal, timeoutMs });
    }
    const completed = await verifyCompletedLoginResponse(loginRes, latency, undefined, { signal, timeoutMs });
    if (!completed.ok) return completed.result;
    commitRelayResponseCookies(loginUrl, loginRes);
    loginCommitted = true;
    return null;
  }).finally(async () => {
    if (!loginCommitted) await clearRelayCookie(baseUrl);
  });
  if (loginFailed) return { ok: false, result: loginFailed };
  return await runWithDeadline(timeoutMs, async (signal) => {
    const ticketRes = await fetchRelay(
      `${baseUrl}/api/auth/ws-ticket`,
      { method: 'POST', headers: { Accept: 'application/json', Origin: baseUrl } },
      signal,
    );
    return parseWsTicketAuthResponse(ticketRes, latency, undefined, { signal, timeoutMs });
  });
}

export async function executeDirectGatewayLogin(params: {
  guard: MobileOriginCookieGuard;
  baseUrl: string;
  username: string;
  password: string;
  latency: number;
  remainingAuthMs: () => number;
  fetchAuth: (url: string, init: RequestInit, signal: AbortSignal) => Promise<Response>;
}): Promise<{ ok: true; ticket: string } | { ok: false; result: GatewayAuthResult }> {
  const { guard, baseUrl, username, password, latency, remainingAuthMs, fetchAuth } = params;
  const loginUrl = `${baseUrl}/auth/password-login`;
  const loginInit: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: baseUrl },
    body: JSON.stringify({ username, password, provider: 'basic' }),
  };
  return await guard.runLoginAttempt(
    baseUrl,
    remainingAuthMs(),
    async (guardCtx) => {
      let loginFailed: GatewayAuthResult | null;
      try {
        loginFailed = await runWithDeadline(remainingAuthMs(), async (deadlineSignal) => {
          const merged = mergeAbortSignals(deadlineSignal, guardCtx.signal);
          try {
            const loginRes = await fetch(loginUrl, { ...loginInit, signal: merged.signal });
            if (!loginRes.ok) {
              return await buildGatewayAuthHttpFailureResult(loginRes, 'login', latency, undefined, {
                signal: merged.signal,
                timeoutMs: remainingAuthMs(),
              });
            }
            const completed = await verifyCompletedLoginResponse(loginRes, latency, undefined, {
              signal: merged.signal,
              timeoutMs: remainingAuthMs(),
            });
            if (!completed.ok) return completed.result;
            if (!guardCtx.commitLogin()) {
              return { ok: false, message: coreT('gateway.networkFailed', { error: 'Login attempt superseded' }), latency };
            }
            return null;
          } finally {
            merged.cleanup();
          }
        });
      } catch (err) {
        await guardCtx.cleanupFailedLogin(remainingAuthMs());
        throw err;
      }
      if (loginFailed) {
        await guardCtx.cleanupFailedLogin(remainingAuthMs());
        return { ok: false as const, result: loginFailed };
      }
      if (!(await guardCtx.waitForNoPendingLogins(remainingAuthMs()))) {
        return {
          ok: false as const,
          result: { ok: false, message: coreT('gateway.networkFailed', { error: 'Login attempt superseded' }), latency },
        };
      }
      const minted = await runWithDeadline(remainingAuthMs(), async (deadlineSignal) => {
        const merged = mergeAbortSignals(deadlineSignal, guardCtx.signal);
        try {
          const ticketRes = await fetchAuth(
            `${baseUrl}/api/auth/ws-ticket`,
            { method: 'POST', headers: { Accept: 'application/json', Origin: baseUrl } },
            merged.signal,
          );
          return parseWsTicketAuthResponse(ticketRes, latency, undefined, {
            signal: merged.signal,
            timeoutMs: remainingAuthMs(),
          });
        } finally {
          merged.cleanup();
        }
      });
      if (!guardCtx.isCurrentEpoch()) {
        return {
          ok: false as const,
          result: { ok: false, message: coreT('gateway.networkFailed', { error: 'Login attempt superseded' }), latency },
        };
      }
      return minted;
    },
    (reason) => ({
      ok: false as const,
      result: { ok: false, authError: true, message: coreT('gateway.networkFailed', { error: reason }), latency },
    }),
  );
}
