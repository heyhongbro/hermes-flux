/**
 * Mobile Direct Origin Cookie Containment Guard
 * (packages/mobile/src/mobileOriginCookieGuard.ts)
 *
 * 【设计意图 (Why)】
 * 移动端直连（WebView / Chromium / CapacitorHttp）在 `POST /auth/password-login`
 * 收到响应头时，底层 Cookie Jar 可能已写入 `HttpOnly` 会话 Cookie；若响应体截断、
 * 超时、损坏或返回非 2xx，JS 无法直接通过 `document.cookie` 擦除 `HttpOnly` Cookie。
 * 本模块维护失败源的污染集合并尽力调用原生 `CapacitorCookies.clearCookies`：
 * - 原生 Android/iOS：主动清除原生 `CookieManager` / `WKHTTPCookieStore` 中该源 Cookie；
 * - 同源 WebView / Chromium：对受污染源的后续非登录请求自动附加 `credentials: 'omit'`，
 *   阻止未验证或过期的 `HttpOnly` 会话 Cookie 泄露到 `httpProxy` / `/api/status`；
 * - 下次合法登录通过 `verifyCompletedLoginResponse` 后解除污染标记恢复正常会话。
 */

export interface MobileOriginCookieGuard {
  clearOrigin(urlOrOrigin: string): Promise<boolean>;
  markClean(urlOrOrigin: string): void;
  isTainted(urlOrOrigin: string): boolean;
  applyFetchInit(url: string, init: RequestInit): RequestInit;
}

export function normalizeCookieOrigin(urlOrOrigin: string): string | null {
  try {
    const parsed = new URL(urlOrOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin.toLowerCase();
  // gate-degrade: 非法 URL 或非 HTTP(S) 协议不纳入同源 Cookie 隔离
  } catch {
    return null;
  }
}

export function createMobileOriginCookieGuard(options?: {
  clearNativeCookies?: (origin: string) => Promise<void>;
}): MobileOriginCookieGuard {
  const taintedOrigins = new Set<string>();

  const isTainted = (urlOrOrigin: string): boolean => {
    const origin = normalizeCookieOrigin(urlOrOrigin);
    return origin !== null && taintedOrigins.has(origin);
  };

  return {
    async clearOrigin(urlOrOrigin: string): Promise<boolean> {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (!origin) return false;
      taintedOrigins.add(origin);
      try {
        await options?.clearNativeCookies?.(origin);
      // gate-degrade: 原生 CapacitorCookies 插件不可用或清理失败时保留 taintedOrigins 隔离
      } catch {
        // taintedOrigins already blocks cookie forwarding on subsequent fetches
      }
      return true;
    },

    markClean(urlOrOrigin: string): void {
      const origin = normalizeCookieOrigin(urlOrOrigin);
      if (origin) taintedOrigins.delete(origin);
    },

    isTainted,

    applyFetchInit(url: string, init: RequestInit): RequestInit {
      if (!isTainted(url)) return init;
      return { ...init, credentials: 'omit' };
    },
  };
}
