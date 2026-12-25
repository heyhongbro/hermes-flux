import type { BrowserWindow } from 'electron';
import {
  buildOtpChallengeUrl,
  parseOtpChallengeCallbackUrl,
} from '@hermes-flux/core';

export interface OtpChallengeRequest {
  readonly controlPlaneUrl: string;
  readonly challengeUrl: string;
  readonly siteKey: string;
  readonly reason: string;
  readonly locale?: string;
}

export type OtpChallengeSolver = (req: OtpChallengeRequest) => Promise<string | null>;

export interface OtpChallengeNavigationEvent {
  preventDefault(): void;
}

export interface OtpChallengeWebContentsLike {
  on(
    event: 'will-redirect' | 'will-navigate',
    listener: (ev: OtpChallengeNavigationEvent, url: string) => void,
  ): void;
}

export interface OtpChallengeWindowLike {
  readonly webContents: OtpChallengeWebContentsLike;
  loadURL(url: string): Promise<void> | void;
  close(): void;
  isDestroyed(): boolean;
  on(event: 'closed', listener: () => void): void;
}

export interface ElectronOtpChallengeSolverDeps {
  getParentWindow?: () => BrowserWindow | null;
  createWindow: (parent: BrowserWindow | null) => OtpChallengeWindowLike;
  timeoutMs?: number;
  scheduleTimeout?: (cb: () => void, ms: number) => unknown;
  clearScheduledTimeout?: (handle: unknown) => void;
}

function isAllowedWebNavigation(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'about:';
  // gate-degrade: 非法跳转 URL 默认拦截
  } catch {
    return false;
  }
}

export function createElectronOtpChallengeSolver(
  deps: ElectronOtpChallengeSolverDeps,
): OtpChallengeSolver {
  const createWindow = deps.createWindow;
  const timeoutMs = deps.timeoutMs ?? 120_000;
  const scheduleTimeout =
    deps.scheduleTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const clearScheduledTimeout =
    deps.clearScheduledTimeout ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let activeWindow: OtpChallengeWindowLike | null = null;

  return async (req: OtpChallengeRequest): Promise<string | null> => {
    const targetUrl = buildOtpChallengeUrl(req.controlPlaneUrl, req.challengeUrl, 'desktop', req.locale);

    if (activeWindow && !activeWindow.isDestroyed()) {
      try {
        activeWindow.close();
      // gate-degrade: 关闭残留挑战窗口失败不阻断新挑战创建
      } catch {
        // ignore close error
      }
    }

    const parent = deps.getParentWindow?.() ?? null;
    const win = createWindow(parent);
    activeWindow = win;

    return await new Promise<string | null>((resolve) => {
      let settled = false;
      let timerHandle: unknown = null;

      const finish = (token: string | null, shouldCloseWindow: boolean): void => {
        if (settled) return;
        settled = true;
        if (timerHandle !== null) {
          clearScheduledTimeout(timerHandle);
          timerHandle = null;
        }
        if (activeWindow === win) {
          activeWindow = null;
        }
        if (shouldCloseWindow && !win.isDestroyed()) {
          try {
            win.close();
          // gate-degrade: 关窗异常不影响验证结果回传
          } catch {
            // ignore close error
          }
        }
        resolve(token);
      };

      const handleNavigation = (ev: OtpChallengeNavigationEvent, url: string): void => {
        const token = parseOtpChallengeCallbackUrl(url, 'desktop');
        if (token) {
          ev.preventDefault();
          finish(token, true);
          return;
        }
        if (!isAllowedWebNavigation(url)) {
          ev.preventDefault();
        }
      };

      win.webContents.on('will-redirect', handleNavigation);
      win.webContents.on('will-navigate', handleNavigation);
      win.on('closed', () => finish(null, false));

      if (timeoutMs > 0) {
        timerHandle = scheduleTimeout(() => finish(null, true), timeoutMs);
      }

      try {
        void Promise.resolve(win.loadURL(targetUrl)).catch(() => {
          finish(null, true);
        });
      // gate-degrade: 同步加载异常时关闭窗口并按取消处理
      } catch {
        finish(null, true);
      }
    });
  };
}
