/**
 * Mobile Direct Origin Cookie Containment Guard & Per-Origin Auth Mutex
 * (packages/mobile/src/mobileOriginCookieGuard.ts)
 *
 * 【设计意图 (Why)】
 * 移动端直连（WebView / Chromium / CapacitorHttp）共享同一源的底层 `HttpOnly` Cookie Jar：
 * 1. `withOriginAuthLock` 对同源完整 `authenticateGateway`（从 pre-login `/api/status` 到
 *    `POST /auth/password-login`、`POST /api/auth/ws-ticket` 与 post-login `/api/status`）实施严格 FIFO 串行互斥，
 *    通过 `purgeEpoch` + 全阶段 `authController` 令 `clearGatewayCookie` 立即中止在途及排队登录（R20-P1-1 / R20-P2-3 / R21-Gap-4）；
 * 2. 区分真实原生 `CapacitorCookies`（仅 `Capacitor.isNativePlatform() === true` 或显式测试覆盖）与
 *    `@capacitor/core` Web `document.cookie` 假实现（R20-P2-2）；由于浏览器 Fetch 隐藏 `Set-Cookie`，
 *    无原生清理器时任何失败登录（含 `401`/`403`）均按硬污染 `cookieJarDirty` 持久化 fail-closed（R21-Gap-1）；
 * 3. `trackNativeOriginFetch` 追踪认证链路全部 4 跳原生请求（pre-login `/api/status`、`password-login`、
 *    `ws-ticket`、post-login `/api/status`），任何超时/中止后仍在途的原生写均自动触发 `needsPostDrainClear`
 *    并在排空后执行单飞 post-drain `clearCookies`（R20-P2-4 / R21-Gap-2）；
 * 4. 以 `while (true)` + `inFlightNativeClear` 单飞协调器统筹所有原生 `clearCookies`，多个唤醒调用方
 *    绝不并发叠加删除或放行新登录，彻底消除超时清理的延迟删除误伤新会话（R20-P2-5 / R21-Gap-3）。
 */

import {
  buildGatewayAuthHttpFailureResult,
  coreT,
  DEFAULT_STATUS_BODY_MAX_BYTES,
  parseWsTicketAuthResponse,
  readBoundedResponseJson,
  refreshAuthenticatedGatewayStatus,
  runWithDeadline,
  verifyCompletedLoginResponse,
  type GatewayAuthResult,
  type ParsedGatewayStatus,
} from '@hermes-flux/core';

export const TAINTED_ORIGINS_STORAGE_KEY = 'hermes_mobile_tainted_cookie_origins_v1';

export type CookieGuardStorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface MobileOriginAuthLockContext {
  readonly signal: AbortSignal;
  isPurged(): boolean;
}

export interface MobileDirectLoginContext {
  readonly signal: AbortSignal;
  isCurrentEpoch(): boolean;
  commitLogin(): boolean;
  cleanupFailedLogin(remainingMs: number): Promise<boolean>;
}

export interface MobileOriginCookieGuard {
  readonly hasNativeCookieCleaner: boolean;
  capturePurgeEpoch(urlOrOrigin: string): number;
  clearOrigin(urlOrOrigin: string, options?: { timeoutMs?: number }): Promise<boolean>;
  isTainted(urlOrOrigin: string): boolean;
  isPending(urlOrOrigin: string): boolean;
  isBlocked(urlOrOrigin: string): boolean;
  prepareNonLoginFetch(url: string, init: RequestInit): RequestInit;
  prepareRetryOrigin(urlOrOrigin: string, timeoutMs: number): Promise<boolean>;
  trackNativeOriginFetch<T>(urlOrOrigin: string, fetchPromise: Promise<T>, signal?: AbortSignal): Promise<T>;
  withOriginAuthLock<T>(
    urlOrOrigin: string,
    timeoutMs: number,
    executor: (authCtx: MobileOriginAuthLockContext) => Promise<T>,
    onAbortedOrTimeout: (reason: string) => T,
    initialPurgeEpoch?: number,
  ): Promise<T>;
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

function raceWithAbortSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const rejectAborted = () => {
      queueMicrotask(() => {
        if (settled) return;
        settled = true;
        reject(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'));
      });
    };
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', rejectAborted);
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', rejectAborted);
        reject(err);
      },
    );
    if (signal.aborted) {
      rejectAborted();
    } else {
      signal.addEventListener('abort', rejectAborted, { once: true });
    }
  });
}

function raceBooleanWithTimeout(
  promise: Promise<boolean>,
  timeoutMs: number,
): Promise<{ timedOut: true } | { timedOut: false; value: boolean }> {
  const boundedMs = Math.max(1, Math.floor(timeoutMs));
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timedOut: true });
    }, boundedMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value });
      },
      // gate-degrade: 清理 Promise 异常按未清理成功(false)收口
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value: false });
      },
    );
  });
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

  const cookieJarDirty = new Set<string>();
  const needsPostDrainClear = new Set<string>();
  const pendingCounts = new Map<string, number>();
  const inFlightNativeWrites = new Map<string, Set<Promise<unknown>>>();
  const nativeWriteDrainWaiters = new Map<string, Set<() => void>>();
  const inFlightNativeClear = new Map<string, { promise: Promise<boolean>; epoch: number }>();
  const rejectionEpochs = new Map<string, number>();
  const purgeEpochs = new Map<string, number>();
  const activeControllers = new Map<string, Set<AbortController>>();
  const activeAuthControllers = new Map<string, Set<AbortController>>();
  const authMutexHeld = new Set<string>();
  const authMutexQueues = new Map<string, Array<{ wake: () => void; cancelled: boolean }>>();

  const addOriginsFromArray = (entries: unknown): void => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (typeof entry !== 'string') continue;
      const origin = normalizeCookieOrigin(entry);
      if (origin) cookieJarDirty.add(origin);
    }
  };

  const hydrateState = (): void => {
    if (!storage) return;
    try {
      const raw = storage.getItem(TAINTED_ORIGINS_STORAGE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        addOriginsFromArray(parsed);
        return;
      }
      if (parsed && typeof parsed === 'object') {
        const record = parsed as { dirty?: unknown; suppressed?: unknown };
        addOriginsFromArray(record.dirty);
        addOriginsFromArray(record.suppressed);
      }
    // gate-degrade: 持久化污染表损坏或不可读时降级为当前会话内存态
    } catch {
      return;
    }
  };

  const persistState = (): void => {
    if (!storage) return;
    try {
      storage.setItem(TAINTED_ORIGINS_STORAGE_KEY, JSON.stringify(Array.from(cookieJarDirty)));
    // gate-degrade: 持久化写入失败时保留内存污染态不中断主链路
    } catch {
      return;
    }
  };

  hydrateState();

  const getRejectionEpoch = (origin: string): number => rejectionEpochs.get(origin) ?? 0;
  const bumpRejectionEpoch = (origin: string): number => {
    const next = getRejectionEpoch(origin) + 1;
    rejectionEpochs.set(origin, next);
    return next;
  };
  const getPurgeEpoch = (origin: string): number => purgeEpochs.get(origin) ?? 0;
  const bumpPurgeEpoch = (origin: string): number => {
    const next = getPurgeEpoch(origin) + 1;
    purgeEpochs.set(origin, next);
    return next;
  };
  const hasOutstandingNativeWrites = (origin: string): boolean => (inFlightNativeWrites.get(origin)?.size ?? 0) > 0;
  const markHardDirty = (origin: string): void => {
    cookieJarDirty.add(origin);
    persistState();
  };
  const clearAllDirtyFlags = (origin: string): void => {
    const changed = cookieJarDirty.delete(origin);
    needsPostDrainClear.delete(origin);
    if (changed) persistState();
  };
  const abortControllerMap = (map: Map<string, Set<AbortController>>, origin: string, reason: Error): void => {
    const set = map.get(origin);
    if (!set) return;
    map.delete(origin);
    for (const ctrl of set) ctrl.abort(reason);
  };
  const notifyNativeWritesDrained = (origin: string): void => {
    if (hasOutstandingNativeWrites(origin)) return;
    const waiters = nativeWriteDrainWaiters.get(origin);
    if (!waiters) return;
    nativeWriteDrainWaiters.delete(origin);
    for (const wake of waiters) wake();
  };

  const waitForNativeWritesDrain = async (origin: string, timeoutMs: number): Promise<boolean> => {
    if (!hasOutstandingNativeWrites(origin)) return true;
    const boundedMs = Math.max(1, Math.floor(timeoutMs));
    await new Promise<void>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        nativeWriteDrainWaiters.get(origin)?.delete(finish);
        resolve();
      };
      let set = nativeWriteDrainWaiters.get(origin);
      if (!set) {
        set = new Set();
        nativeWriteDrainWaiters.set(origin, set);
      }
      set.add(finish);
      timer = setTimeout(finish, boundedMs);
    });
    return !hasOutstandingNativeWrites(origin);
  };

  /**
   * Single-flight native clear coordinator (`while (true)` loop ensures two callers waking
   * from a failing/older clear NEVER spawn overlapping `clearCookies` invocations).
   */
  const runSingleFlightNativeClear = async (
    origin: string,
    timeoutMs: number,
    fenceEpoch: number,
    allowClearingPostDrain = false,
  ): Promise<boolean> => {
    markHardDirty(origin);
    if (!hasNativeCookieCleaner || !clearNativeCookies) {
      return true;
    }
    const deadlineAt = Date.now() + Math.max(1, Math.floor(timeoutMs));
    const remainingMs = () => Math.max(1, deadlineAt - Date.now());

    while (true) {
      const existing = inFlightNativeClear.get(origin);
      if (existing) {
        const waited = await raceBooleanWithTimeout(existing.promise, remainingMs());
        if (waited.timedOut) {
          return false;
        }
        const postDrainSatisfied = allowClearingPostDrain || !needsPostDrainClear.has(origin);
        if (
          waited.value &&
          existing.epoch === fenceEpoch &&
          !hasOutstandingNativeWrites(origin) &&
          postDrainSatisfied &&
          getRejectionEpoch(origin) === fenceEpoch
        ) {
          clearAllDirtyFlags(origin);
          return true;
        }
        if (deadlineAt - Date.now() <= 0) {
          return false;
        }
        continue;
      }

      // Synchronously register single-flight clear BEFORE any await; only deleted in `.finally()`
      const rawClear = Promise.resolve()
        .then(() => clearNativeCookies(origin))
        .then(
          () => true,
          // gate-degrade: 原生 CapacitorCookies.clearCookies 异常时保持 dirty 状态并返回 false
          () => false,
        );
      const entry = { promise: rawClear, epoch: fenceEpoch };
      inFlightNativeClear.set(origin, entry);
      void rawClear.finally(() => {
        if (inFlightNativeClear.get(origin) === entry) {
          inFlightNativeClear.delete(origin);
        }
      });

      const outcome = await raceBooleanWithTimeout(rawClear, remainingMs());
      const postDrainSatisfied = allowClearingPostDrain || !needsPostDrainClear.has(origin);
      if (
        !outcome.timedOut &&
        outcome.value &&
        !hasOutstandingNativeWrites(origin) &&
        postDrainSatisfied &&
        getRejectionEpoch(origin) === fenceEpoch
      ) {
        clearAllDirtyFlags(origin);
        return true;
      }
      return false;
    }
  };

  const trackNativeWritePromise = (urlOrOrigin: string, fetchPromise: Promise<unknown>): void => {
    if (!hasNativeCookieCleaner) return;
    const origin = normalizeCookieOrigin(urlOrOrigin);
    if (!origin) return;
    const tracked = fetchPromise.then(() => undefined, () => undefined);
    let set = inFlightNativeWrites.get(origin);
    if (!set) {
      set = new Set();
      inFlightNativeWrites.set(origin, set);
    }
    set.add(tracked);
    void tracked.finally(() => {
      const current = inFlightNativeWrites.get(origin);
      if (current) {
        current.delete(tracked);
        if (current.size === 0) inFlightNativeWrites.delete(origin);
      }
      notifyNativeWritesDrained(origin);
      if (!hasOutstandingNativeWrites(origin) && needsPostDrainClear.has(origin)) {
        const postEpoch = bumpRejectionEpoch(origin);
        void runSingleFlightNativeClear(origin, defaultClearTimeoutMs, postEpoch, true);
      }
    });
  };

  const releaseAuthLock = (origin: string): void => {
    const queue = authMutexQueues.get(origin);
    while (queue && queue.length > 0) {
      const next = queue.shift()!;
      if (!next.cancelled) {
        if (queue.length === 0) authMutexQueues.delete(origin);
        next.wake();
        return;
      }
    }
    authMutexQueues.delete(origin);
    authMutexHeld.delete(origin);
  };

  const isTainted = (urlOrOrigin: string): boolean => {
    const origin = normalizeCookieOrigin(urlOrOrigin);
    return origin !== null && (cookieJarDirty.has(origin) || needsPostDrainClear.has(origin));
  };

  const isPending = (urlOrOrigin: string): boolean => {
    const origin = normalizeCookieOrigin(urlOrOrigin);
    return (
      origin !== null &&
      ((pendingCounts.get(origin) ?? 0) > 0 ||
        hasOutstandingNativeWrites(origin) ||
        inFlightNativeClear.has(origin))
    );
  };

  const isBlocked = (urlOrOrigin: string): boolean => isTainted(urlOrOrigin) || isPending(urlOrOrigin);

  const prepareOriginForLogin = async (origin: string, timeoutMs: number): Promise<boolean> => {
    const deadlineAt = Date.now() + Math.max(1, Math.floor(timeoutMs));
    const remainingMs = () => Math.max(1, deadlineAt - Date.now());
    if (hasOutstandingNativeWrites(origin)) {
      const drained = await waitForNativeWritesDrain(origin, remainingMs());
      if (!drained) return false;
    }
    const requiresHardClean =
      cookieJarDirty.has(origin) || needsPostDrainClear.has(origin) || inFlightNativeClear.has(origin);
    if (!requiresHardClean) return true;
    if (!hasNativeCookieCleaner) return false;
    const clearEpoch = bumpRejectionEpoch(origin);
    return await runSingleFlightNativeClear(origin, remainingMs(), clearEpoch, true);
  };

  return {
    hasNativeCookieCleaner,

    capturePurgeEpoch(urlOrOrigin: string): number {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      return origin ? getPurgeEpoch(origin) : 0;
    },

    async clearOrigin(urlOrOrigin: string, clearOpts?: { timeoutMs?: number }): Promise<boolean> {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (!origin) return false;
      bumpPurgeEpoch(origin);
      const nextEpoch = bumpRejectionEpoch(origin);
      const purgeErr = new Error('Gateway session cookies cleared');
      abortControllerMap(activeAuthControllers, origin, purgeErr);
      abortControllerMap(activeControllers, origin, purgeErr);
      if (hasNativeCookieCleaner && hasOutstandingNativeWrites(origin)) {
        needsPostDrainClear.add(origin);
      }
      const timeoutMs =
        typeof clearOpts?.timeoutMs === 'number' && Number.isFinite(clearOpts.timeoutMs) && clearOpts.timeoutMs > 0
          ? clearOpts.timeoutMs
          : defaultClearTimeoutMs;
      return await runSingleFlightNativeClear(origin, timeoutMs, nextEpoch, false);
    },

    isTainted,
    isPending,
    isBlocked,

    trackNativeOriginFetch<T>(urlOrOrigin: string, fetchPromise: Promise<T>, signal?: AbortSignal): Promise<T> {
      trackNativeWritePromise(urlOrOrigin, fetchPromise);
      return signal ? raceWithAbortSignal(fetchPromise, signal) : fetchPromise;
    },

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
      return await prepareOriginForLogin(origin, timeoutMs);
    },

    async withOriginAuthLock<T>(
      urlOrOrigin: string,
      timeoutMs: number,
      executor: (authCtx: MobileOriginAuthLockContext) => Promise<T>,
      onAbortedOrTimeout: (reason: string) => T,
      initialPurgeEpoch?: number,
    ): Promise<T> {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (!origin) {
        const fallbackCtrl = new AbortController();
        return await executor({ signal: fallbackCtrl.signal, isPurged: () => false });
      }

      const startPurgeEpoch =
        typeof initialPurgeEpoch === 'number' ? initialPurgeEpoch : getPurgeEpoch(origin);
      if (getPurgeEpoch(origin) !== startPurgeEpoch) {
        return onAbortedOrTimeout('Gateway session cookies cleared');
      }
      const authController = new AbortController();
      let authSet = activeAuthControllers.get(origin);
      if (!authSet) {
        authSet = new Set();
        activeAuthControllers.set(origin, authSet);
      }
      authSet.add(authController);
      const isPurged = () => getPurgeEpoch(origin) !== startPurgeEpoch || authController.signal.aborted;

      const unregisterAuthController = () => {
        const set = activeAuthControllers.get(origin);
        if (set) {
          set.delete(authController);
          if (set.size === 0) activeAuthControllers.delete(origin);
        }
      };

      if (authMutexHeld.has(origin)) {
        const boundedMs = Math.max(1, Math.floor(timeoutMs));
        const waitOutcome = await new Promise<'acquired' | 'purged' | 'timeout'>((resolve) => {
          let settled = false;
          const finish = (outcome: 'acquired' | 'purged' | 'timeout') => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            authController.signal.removeEventListener('abort', onPurgeAbort);
            resolve(outcome);
          };
          const waiter = {
            cancelled: false,
            wake: () => finish('acquired'),
          };
          const onPurgeAbort = () => {
            waiter.cancelled = true;
            finish('purged');
          };
          const timer = setTimeout(() => {
            waiter.cancelled = true;
            finish('timeout');
          }, boundedMs);
          authController.signal.addEventListener('abort', onPurgeAbort, { once: true });
          let queue = authMutexQueues.get(origin);
          if (!queue) {
            queue = [];
            authMutexQueues.set(origin, queue);
          }
          queue.push(waiter);
        });
        if (waitOutcome === 'purged' || (waitOutcome === 'acquired' && isPurged())) {
          unregisterAuthController();
          if (waitOutcome === 'acquired') releaseAuthLock(origin);
          return onAbortedOrTimeout('Gateway session cookies cleared');
        }
        if (waitOutcome === 'timeout') {
          unregisterAuthController();
          return onAbortedOrTimeout('Authentication timed out waiting for prior login');
        }
      } else {
        authMutexHeld.add(origin);
      }

      try {
        if (isPurged()) {
          return onAbortedOrTimeout('Gateway session cookies cleared');
        }
        return await executor({ signal: authController.signal, isPurged });
      } finally {
        unregisterAuthController();
        // If any tracked native auth hop (pre-login status, login, ws-ticket, or post-login status)
        // is still unsettled on exit (e.g. timed out or aborted on Android), keep the origin blocked
        // until it drains and completes post-drain clear before handing off the mutex!
        if (hasNativeCookieCleaner && hasOutstandingNativeWrites(origin)) {
          needsPostDrainClear.add(origin);
          markHardDirty(origin);
          bumpRejectionEpoch(origin);
        }
        releaseAuthLock(origin);
      }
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
      const ready = await prepareOriginForLogin(origin, timeoutMs);
      if (!ready) {
        return onBlocked(
          hasNativeCookieCleaner
            ? 'Failed to clear rejected native session cookie before login retry'
            : 'Rejected session cookie cannot be cleared without native cookie isolation',
        );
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
      };
      const isCurrentEpoch = () =>
        getRejectionEpoch(origin) === startRejectionEpoch &&
        !controller.signal.aborted &&
        !cookieJarDirty.has(origin) &&
        !needsPostDrainClear.has(origin);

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
        async cleanupFailedLogin(cleanupMs: number): Promise<boolean> {
          cleanupHandled = true;
          releasePending();
          if (hasNativeCookieCleaner && hasOutstandingNativeWrites(origin)) {
            needsPostDrainClear.add(origin);
          }
          if (getRejectionEpoch(origin) !== startRejectionEpoch || controller.signal.aborted) {
            return false;
          }
          const failEpoch = bumpRejectionEpoch(origin);
          abortControllerMap(activeControllers, origin, new Error('Concurrent gateway login rejected'));
          return await runSingleFlightNativeClear(origin, cleanupMs, failEpoch, false);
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
        if (
          !committed &&
          !cleanupHandled &&
          getRejectionEpoch(origin) === startRejectionEpoch &&
          !cookieJarDirty.has(origin)
        ) {
          bumpRejectionEpoch(origin);
          markHardDirty(origin);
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
        hasNativeCookieCleaner?: boolean;
      }
    | undefined,
  checkPlugin: (name: string) => boolean,
  capacitorRuntime: { isNativePlatform?: () => boolean },
  defaultNativeCookies: { clearCookies(options?: { url?: string }): Promise<void> },
  authTimeoutMs: number,
): MobileOriginCookieGuard {
  const explicitlyDisabled = overrides?.hasNativeCookieCleaner === false;
  const overrideCleaner =
    !explicitlyDisabled && overrides?.cookies && typeof overrides.cookies.clearCookies === 'function'
      ? overrides.cookies
      : undefined;
  const isNativePlatform =
    typeof capacitorRuntime?.isNativePlatform === 'function' && capacitorRuntime.isNativePlatform() === true;
  const runtimeCleaner =
    !explicitlyDisabled &&
    isNativePlatform &&
    checkPlugin('CapacitorCookies') &&
    typeof defaultNativeCookies?.clearCookies === 'function'
      ? defaultNativeCookies
      : undefined;
  const nativeCleaner = overrideCleaner ?? runtimeCleaner;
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

export async function fetchTrackedDirectStatus(params: {
  guard: MobileOriginCookieGuard;
  baseUrl: string;
  authCtx?: MobileOriginAuthLockContext;
  start: number;
  remainingAuthMs: () => number;
  fetchAuth: (url: string, init: RequestInit, signal: AbortSignal) => Promise<Response>;
}): Promise<{ ok: true; data: Record<string, unknown>; latency: number } | { ok: false; result: GatewayAuthResult }> {
  const { guard, baseUrl, authCtx, start, remainingAuthMs, fetchAuth } = params;
  const url = `${baseUrl}/api/status`;
  const purgedFailure = (): { ok: false; result: GatewayAuthResult } => ({
    ok: false,
    result: {
      ok: false,
      message: coreT('gateway.networkFailed', { error: 'Gateway session cookies cleared' }),
      latency: Date.now() - start,
    },
  });
  if (authCtx?.isPurged()) return purgedFailure();

  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(new Error('Status request timed out')), Math.max(1, remainingAuthMs()));
  const merged = authCtx
    ? mergeAbortSignals(timeoutCtrl.signal, authCtx.signal)
    : { signal: timeoutCtrl.signal, cleanup: () => {} };
  try {
    const reqInit: RequestInit = { headers: { Accept: 'application/json' } };
    const rawFetch = fetchAuth(url, reqInit, merged.signal);
    const statusRes = authCtx
      ? await guard.trackNativeOriginFetch(baseUrl, rawFetch, merged.signal)
      : await rawFetch;
    if (authCtx?.isPurged()) {
      await (statusRes as { body?: { cancel?: () => Promise<unknown> } }).body?.cancel?.().catch(() => undefined);
      return purgedFailure();
    }
    const latency = Date.now() - start;
    if (!statusRes.ok) {
      await (statusRes as { body?: { cancel?: () => Promise<unknown> } }).body?.cancel?.().catch(() => undefined);
      const isAuthStatus = statusRes.status === 401 || statusRes.status === 403;
      return {
        ok: false,
        result: {
          ok: false,
          ...(isAuthStatus ? { authError: true } : {}),
          message: coreT('gateway.httpError', { status: statusRes.status }),
          latency,
        },
      };
    }
    const parsed = await readBoundedResponseJson(statusRes, {
      signal: merged.signal,
      timeoutMs: remainingAuthMs(),
      maxBytes: DEFAULT_STATUS_BODY_MAX_BYTES,
    });
    if (authCtx?.isPurged()) return purgedFailure();
    if (!parsed.ok) {
      if (
        parsed.aborted ||
        parsed.reason === 'truncated' ||
        parsed.reason === 'read-error' ||
        timeoutCtrl.signal.aborted ||
        merged.signal.aborted
      ) {
        return {
          ok: false,
          result: {
            ok: false,
            message: coreT('gateway.networkFailed', { error: parsed.errorMessage || 'Status request aborted' }),
            latency: Date.now() - start,
          },
        };
      }
      return { ok: true, data: {}, latency };
    }
    return { ok: true, data: parsed.data, latency };
  } finally {
    clearTimeout(timer);
    merged.cleanup();
  }
}

export async function refreshTrackedDirectStatus(params: {
  guard: MobileOriginCookieGuard;
  baseUrl: string;
  preLogin: ParsedGatewayStatus;
  timeoutMs: number;
  authCtx?: MobileOriginAuthLockContext;
  fetchAuth: (url: string, init: RequestInit, signal: AbortSignal) => Promise<Response>;
}): Promise<ParsedGatewayStatus> {
  const cleanups: Array<() => void> = [];
  let activeRes: Response | undefined;
  const authSignal = params.authCtx?.signal;
  const work = refreshAuthenticatedGatewayStatus({
    baseUrl: params.baseUrl,
    preLogin: params.preLogin,
    timeoutMs: params.timeoutMs,
    fetchStatus: async (url, headers, signal) => {
      if (!params.authCtx) {
        const res = await params.fetchAuth(url, { headers }, signal);
        activeRes = res;
        return res;
      }
      const merged = mergeAbortSignals(signal, params.authCtx.signal);
      cleanups.push(merged.cleanup);
      const res = await params.guard.trackNativeOriginFetch(
        params.baseUrl,
        params.fetchAuth(url, { headers }, merged.signal),
        merged.signal,
      );
      activeRes = res;
      return res;
    },
  });
  try {
    if (!authSignal) return await work;
    const cancelOnPurge = new Promise<ParsedGatewayStatus>((resolve) => {
      const onPurge = () => {
        void (activeRes as { body?: { cancel?: () => Promise<unknown> } } | undefined)?.body
          ?.cancel?.()
          .catch(() => undefined);
        resolve(params.preLogin);
      };
      if (authSignal.aborted) {
        onPurge();
      } else {
        authSignal.addEventListener('abort', onPurge, { once: true });
        cleanups.push(() => authSignal.removeEventListener('abort', onPurge));
      }
    });
    return await Promise.race([work, cancelOnPurge]);
  } finally {
    for (const fn of cleanups) fn();
    void work.then(() => undefined, () => undefined);
  }
}

export async function executeDirectGatewayLogin(params: {
  guard: MobileOriginCookieGuard;
  authCtx?: MobileOriginAuthLockContext;
  baseUrl: string;
  username: string;
  password: string;
  latency: number;
  remainingAuthMs: () => number;
  fetchAuth: (url: string, init: RequestInit, signal: AbortSignal) => Promise<Response>;
}): Promise<{ ok: true; ticket: string } | { ok: false; result: GatewayAuthResult }> {
  const { guard, authCtx, baseUrl, username, password, latency, remainingAuthMs, fetchAuth } = params;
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
      if (authCtx?.isPurged()) {
        return {
          ok: false as const,
          result: { ok: false, message: coreT('gateway.networkFailed', { error: 'Gateway session cookies cleared' }), latency },
        };
      }
      let loginFailed: GatewayAuthResult | null = null;
      try {
        loginFailed = await runWithDeadline(remainingAuthMs(), async (deadlineSignal) => {
          const merged = mergeAbortSignals(deadlineSignal, guardCtx.signal);
          try {
            const loginRes = await guard.trackNativeOriginFetch(
              baseUrl,
              fetch(loginUrl, { ...loginInit, signal: merged.signal }),
              merged.signal,
            );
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
            if (!guardCtx.commitLogin() || authCtx?.isPurged()) {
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
      const minted = await runWithDeadline(remainingAuthMs(), async (deadlineSignal) => {
        const merged = mergeAbortSignals(deadlineSignal, guardCtx.signal);
        try {
          const ticketRes = await guard.trackNativeOriginFetch(
            baseUrl,
            fetchAuth(
              `${baseUrl}/api/auth/ws-ticket`,
              { method: 'POST', headers: { Accept: 'application/json', Origin: baseUrl } },
              merged.signal,
            ),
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
      if (!guardCtx.isCurrentEpoch() || authCtx?.isPurged()) {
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
