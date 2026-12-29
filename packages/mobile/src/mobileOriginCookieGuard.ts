/**
 * Mobile Direct Origin Cookie Containment Guard & Per-Origin Auth Mutex
 * (packages/mobile/src/mobileOriginCookieGuard.ts)
 *
 * 【设计意图 (Why)】
 * 移动端直连（WebView / Chromium / CapacitorHttp）共享同一源的底层 `HttpOnly` Cookie Jar：
 * 1. `withOriginAuthLock` 对同源完整 `authenticateGateway`（从 pre-login `/api/status` 到
 *    `POST /auth/password-login`、响应校验与 `POST /api/auth/ws-ticket`）实施严格 FIFO 串行互斥
 *    并尊重每个调用方自身 deadline，杜绝并发 Alice/Bob 拿到同一人票据（R20-P1-1）及交错合法登录
 *    在 `/api/status` 阶段被误杀（R20-P2-3），同时保持无关并发 `httpProxy` 严格隔离；
 * 2. 区分真实原生 `CapacitorCookies`（仅 `Capacitor.isNativePlatform() === true` 或显式测试覆盖）与
 *    `@capacitor/core` Web `document.cookie` 假实现（R20-P2-2），区分硬污染 `cookieJarDirty` 与
 *    干净无 Cookie `401/403` 的软抑制 `proxySuppressed`；
 * 3. 追踪未结束的原生 `POST /auth/password-login`（Android `native-bridge.js:515-521` 忽略 `AbortSignal`），
 *    在 purge/超时后保持源阻塞直至全部在途原生写排空并执行最终 post-drain `clearCookies`（R20-P2-4）；
 * 4. 以 `inFlightNativeClear` 单飞协调器统筹所有原生 `clearCookies`，绝不并发叠加或放行新登录，
 *    彻底杜绝超时清理的延迟删除误伤后续新会话（R20-P2-5）。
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
  cleanupFailedLogin(remainingMs: number, opts?: { softProxySuppressOnly?: boolean }): Promise<boolean>;
}

export interface MobileOriginCookieGuard {
  readonly hasNativeCookieCleaner: boolean;
  clearOrigin(urlOrOrigin: string, options?: { timeoutMs?: number }): Promise<boolean>;
  isTainted(urlOrOrigin: string): boolean;
  isPending(urlOrOrigin: string): boolean;
  isBlocked(urlOrOrigin: string): boolean;
  prepareNonLoginFetch(url: string, init: RequestInit): RequestInit;
  prepareRetryOrigin(urlOrOrigin: string, timeoutMs: number): Promise<boolean>;
  trackNativeLoginWrite(urlOrOrigin: string, fetchPromise: Promise<unknown>): void;
  withOriginAuthLock<T>(
    urlOrOrigin: string,
    timeoutMs: number,
    executor: () => Promise<T>,
    onTimeout: (reason: string) => T,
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
  if (signal.aborted) {
    void promise.then(() => undefined, () => undefined);
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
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

function hasExplicitSetCookieHeader(res: Response): boolean {
  const maybeHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof maybeHeaders?.getSetCookie === 'function') {
    const list = maybeHeaders.getSetCookie();
    if (Array.isArray(list) && list.length > 0) return true;
  }
  const single = res.headers?.get?.('set-cookie');
  return typeof single === 'string' && single.trim().length > 0;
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
  const proxySuppressed = new Set<string>();
  const needsPostDrainClear = new Set<string>();
  const pendingCounts = new Map<string, number>();
  const inFlightNativeWrites = new Map<string, Set<Promise<unknown>>>();
  const nativeWriteDrainWaiters = new Map<string, Set<() => void>>();
  const inFlightNativeClear = new Map<string, { promise: Promise<boolean>; epoch: number }>();
  const rejectionEpochs = new Map<string, number>();
  const activeControllers = new Map<string, Set<AbortController>>();
  const authMutexHeld = new Set<string>();
  const authMutexQueues = new Map<string, Array<{ wake: () => void; cancelled: boolean }>>();

  const addOriginsFromArray = (target: Set<string>, entries: unknown): void => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (typeof entry !== 'string') continue;
      const origin = normalizeCookieOrigin(entry);
      if (origin) target.add(origin);
    }
  };

  const hydrateState = (): void => {
    if (!storage) return;
    try {
      const raw = storage.getItem(TAINTED_ORIGINS_STORAGE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        addOriginsFromArray(cookieJarDirty, parsed);
        return;
      }
      if (parsed && typeof parsed === 'object') {
        const record = parsed as { dirty?: unknown; suppressed?: unknown };
        addOriginsFromArray(cookieJarDirty, record.dirty);
        addOriginsFromArray(proxySuppressed, record.suppressed);
      }
    // gate-degrade: 持久化污染表损坏或不可读时降级为当前会话内存态
    } catch {
      return;
    }
  };

  const persistState = (): void => {
    if (!storage) return;
    try {
      const payload = JSON.stringify({
        dirty: Array.from(cookieJarDirty),
        suppressed: Array.from(proxySuppressed),
      });
      storage.setItem(TAINTED_ORIGINS_STORAGE_KEY, payload);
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
  const hasOutstandingNativeWrites = (origin: string): boolean => (inFlightNativeWrites.get(origin)?.size ?? 0) > 0;
  const markHardDirty = (origin: string): void => {
    cookieJarDirty.add(origin);
    proxySuppressed.delete(origin);
    persistState();
  };
  const markSoftSuppressed = (origin: string): void => {
    if (!cookieJarDirty.has(origin)) {
      proxySuppressed.add(origin);
      persistState();
    }
  };
  const clearAllDirtyFlags = (origin: string): void => {
    const changed = cookieJarDirty.delete(origin) || proxySuppressed.delete(origin);
    needsPostDrainClear.delete(origin);
    if (changed) persistState();
  };
  const abortOriginControllers = (origin: string, reason: Error): void => {
    const set = activeControllers.get(origin);
    if (!set) return;
    activeControllers.delete(origin);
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

    // Step 1: Never overlap with an already in-flight native clearCookies (R20-P2-5)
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
      // Prior clear finished (either failed or older epoch); check remaining budget before fresh clear
      if (deadlineAt - Date.now() <= 0) {
        return false;
      }
    }

    // Step 2: Spawn ONE single-flight native clearCookies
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
  };

  const trackNativeLoginWrite = (urlOrOrigin: string, fetchPromise: Promise<unknown>): void => {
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
    return (
      origin !== null &&
      (cookieJarDirty.has(origin) || proxySuppressed.has(origin) || needsPostDrainClear.has(origin))
    );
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

    async clearOrigin(urlOrOrigin: string, clearOpts?: { timeoutMs?: number }): Promise<boolean> {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (!origin) return false;
      const nextEpoch = bumpRejectionEpoch(origin);
      abortOriginControllers(origin, new Error('Gateway session cookies cleared'));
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
    trackNativeLoginWrite,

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
      executor: () => Promise<T>,
      onTimeout: (reason: string) => T,
    ): Promise<T> {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (!origin) return await executor();

      if (authMutexHeld.has(origin)) {
        const boundedMs = Math.max(1, Math.floor(timeoutMs));
        const acquired = await new Promise<boolean>((resolve) => {
          let settled = false;
          const waiter = {
            cancelled: false,
            wake: () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              resolve(true);
            },
          };
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            waiter.cancelled = true;
            resolve(false);
          }, boundedMs);
          let queue = authMutexQueues.get(origin);
          if (!queue) {
            queue = [];
            authMutexQueues.set(origin, queue);
          }
          queue.push(waiter);
        });
        if (!acquired) {
          return onTimeout('Authentication timed out waiting for prior login');
        }
      } else {
        authMutexHeld.add(origin);
      }

      try {
        return await executor();
      } finally {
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
          if (proxySuppressed.delete(origin)) {
            persistState();
          }
          releasePending();
          return true;
        },
        async cleanupFailedLogin(cleanupMs: number, opts?: { softProxySuppressOnly?: boolean }): Promise<boolean> {
          cleanupHandled = true;
          releasePending();
          if (hasNativeCookieCleaner && hasOutstandingNativeWrites(origin)) {
            needsPostDrainClear.add(origin);
          }
          if (getRejectionEpoch(origin) !== startRejectionEpoch || controller.signal.aborted) {
            return false;
          }
          const failEpoch = bumpRejectionEpoch(origin);
          abortOriginControllers(origin, new Error('Concurrent gateway login rejected'));
          if (!hasNativeCookieCleaner && opts?.softProxySuppressOnly && !cookieJarDirty.has(origin)) {
            markSoftSuppressed(origin);
            return true;
          }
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
      let loginFailed: GatewayAuthResult | null = null;
      let softProxySuppressOnly = false;
      try {
        loginFailed = await runWithDeadline(remainingAuthMs(), async (deadlineSignal) => {
          const merged = mergeAbortSignals(deadlineSignal, guardCtx.signal);
          try {
            const rawFetchPromise = fetch(loginUrl, { ...loginInit, signal: merged.signal });
            guard.trackNativeLoginWrite(baseUrl, rawFetchPromise);
            const loginRes = await raceWithAbortSignal(rawFetchPromise, merged.signal);
            if (!loginRes.ok) {
              softProxySuppressOnly =
                !hasExplicitSetCookieHeader(loginRes) && (loginRes.status === 401 || loginRes.status === 403);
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
        await guardCtx.cleanupFailedLogin(remainingAuthMs(), { softProxySuppressOnly });
        return { ok: false as const, result: loginFailed };
      }
      const minted = await runWithDeadline(remainingAuthMs(), async (deadlineSignal) => {
        const merged = mergeAbortSignals(deadlineSignal, guardCtx.signal);
        try {
          const ticketRes = await raceWithAbortSignal(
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
