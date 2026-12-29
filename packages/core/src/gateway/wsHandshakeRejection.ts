/**
 * Loopback / Direct WebSocket Handshake Rejection (HTTP 403 / CloseEvent 1006 / 4401 / 4403)
 * 3-Way Classifier & Router (packages/core/src/gateway/wsHandshakeRejection.ts)
 *
 * 【设计意图 (Why)】
 *   上游 Hermes Agent 在 WS ASGI `accept()` 之前执行 `close(4401)`，在网络层表现为 HTTP 403、
 *   浏览器/WebView 侧常表现为 `CloseEvent 1006`。客户端不可仅靠 `code === 4401` 判定，
 *   亦不可将全部拒连误判为“缺 token”或进入裸 `/api/ws` 无限重连循环。
 *   本模块按 `/api/status` 与拒连上下文确定性分流至三类根因：
 *     1. 门禁模式票据失效 (`auth_required === true`) -> 至多刷新一次 ws-ticket，失败停连并提示重登；
 *     2. Origin 被拒 (`4403` / Origin/CSRF 异常) -> 立即停连并提示 Origin/代理诊断；
 *     3. 无门禁 Loopback 缺少启动凭证 (`auth_required === false` + `private_launch`) -> 停裸连且不发密码登录，引导 Launch Link / Session Token。
 */

import type { GatewayStatusCapabilityInput } from './capabilities.js';

export type WsHandshakeRejectionCause =
  | 'gated-ticket-expired'
  | 'origin-rejected'
  | 'loopback-launch-credential-missing'
  | 'none';

export type WsHandshakeDiagnosticCode =
  | 'WS_TICKET_EXPIRED_RETRY'
  | 'WS_TICKET_REFRESH_REJECTED'
  | 'WS_ORIGIN_REJECTED'
  | 'WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED'
  | 'NONE';

export interface WsHandshakeCloseContext {
  readonly code?: number;
  readonly reason?: string;
  readonly httpStatus?: number;
  readonly wasConnected: boolean;
  readonly isRelayRoute: boolean;
  readonly isLoopbackRoute: boolean;
  readonly manualDisconnected?: boolean;
}

export interface WsHandshakeStatusProbe {
  readonly ok: boolean;
  readonly status?: number;
  readonly authRequired?: boolean;
  readonly privateLaunch?: boolean;
  readonly launchLink?: boolean;
  readonly boundHost?: string;
  readonly originRejected?: boolean;
  readonly versionExplicitlyCleared?: boolean;
  readonly errorMessage?: string;
  readonly statusSnapshot?: GatewayStatusCapabilityInput;
}

export interface WsHandshakeRejectionDecision {
  readonly isHandshakeRejection: boolean;
  readonly cause: WsHandshakeRejectionCause;
  readonly shouldRetryOnce: boolean;
  readonly shouldRefreshWsTicket: boolean;
  readonly shouldStopAutoReconnect: boolean;
  readonly shouldPromptReLogin: boolean;
  readonly shouldPromptLaunchToken: boolean;
  readonly shouldNotSendPasswordLogin: boolean;
  readonly preserveDrafts: boolean;
  readonly diagnosticCode: WsHandshakeDiagnosticCode;
}

export interface ClassifyWsHandshakeRejectionInput {
  readonly close: WsHandshakeCloseContext;
  readonly statusProbe?: WsHandshakeStatusProbe | null;
  readonly priorRetryCount: number;
  readonly ticketRefreshStatus?: number | null;
}

const HANDSHAKE_REJECT_REASON_RE =
  /\b(?:403|4401|4403)\b|unexpected server response:\s*403|forbidden|origin|invalid_host/i;

const ORIGIN_REJECT_RE = /\b4403\b|origin|invalid_host|csrf/i;

const NO_REJECTION: WsHandshakeRejectionDecision = Object.freeze({
  isHandshakeRejection: false,
  cause: 'none',
  shouldRetryOnce: false,
  shouldRefreshWsTicket: false,
  shouldStopAutoReconnect: false,
  shouldPromptReLogin: false,
  shouldPromptLaunchToken: false,
  shouldNotSendPasswordLogin: false,
  preserveDrafts: true,
  diagnosticCode: 'NONE',
});

/**
 * 判断一次尚未进入 `CONNECTED` 的 WS 关闭是否属于握手拒绝候选（HTTP 403 / CloseEvent 1006 / 4401 / 4403）。
 * 中继通道与已连上后的中途断网不进入此分流。
 */
export function isPotentialWsHandshakeRejection(ctx: WsHandshakeCloseContext): boolean {
  if (ctx.manualDisconnected || ctx.isRelayRoute || ctx.wasConnected) {
    return false;
  }
  if (
    ctx.code === 4401 ||
    ctx.code === 4403 ||
    ctx.code === 1006 ||
    ctx.httpStatus === 403
  ) {
    return true;
  }
  return Boolean(ctx.reason && HANDSHAKE_REJECT_REASON_RE.test(ctx.reason));
}

/**
 * 将直连/回环 WS 握手拒绝确定性分流至三类根因，并严格将门禁票据自动重试次数封顶在 `<= 1`。
 */
export function classifyWsHandshakeRejection(
  input: ClassifyWsHandshakeRejectionInput,
): WsHandshakeRejectionDecision {
  const { close, statusProbe, priorRetryCount, ticketRefreshStatus } = input;
  if (!isPotentialWsHandshakeRejection(close)) {
    return NO_REJECTION;
  }

  const reasonText = close.reason ?? '';
  const probeErrorText = statusProbe?.errorMessage ?? '';

  // 1. Origin / Host 拒绝优先识别，立即停止重连且绝不误导用户输入 token
  const isOriginRejected =
    close.code === 4403 ||
    statusProbe?.originRejected === true ||
    ORIGIN_REJECT_RE.test(reasonText) ||
    ORIGIN_REJECT_RE.test(probeErrorText);
  if (isOriginRejected) {
    return {
      isHandshakeRejection: true,
      cause: 'origin-rejected',
      shouldRetryOnce: false,
      shouldRefreshWsTicket: false,
      shouldStopAutoReconnect: true,
      shouldPromptReLogin: false,
      shouldPromptLaunchToken: false,
      shouldNotSendPasswordLogin: true,
      preserveDrafts: true,
      diagnosticCode: 'WS_ORIGIN_REJECTED',
    };
  }

  // 2. 门禁网关票据过期：最多刷新一次 /api/auth/ws-ticket，刷新返回 401/403 或已重试过则停连并提示重登
  if (statusProbe?.authRequired === true) {
    const refreshRejected = ticketRefreshStatus === 401 || ticketRefreshStatus === 403;
    const exhausted = priorRetryCount >= 1 || refreshRejected;
    if (exhausted) {
      return {
        isHandshakeRejection: true,
        cause: 'gated-ticket-expired',
        shouldRetryOnce: false,
        shouldRefreshWsTicket: false,
        shouldStopAutoReconnect: true,
        shouldPromptReLogin: true,
        shouldPromptLaunchToken: false,
        shouldNotSendPasswordLogin: false,
        preserveDrafts: true,
        diagnosticCode: 'WS_TICKET_REFRESH_REJECTED',
      };
    }
    return {
      isHandshakeRejection: true,
      cause: 'gated-ticket-expired',
      shouldRetryOnce: true,
      shouldRefreshWsTicket: true,
      shouldStopAutoReconnect: false,
      shouldPromptReLogin: false,
      shouldPromptLaunchToken: false,
      shouldNotSendPasswordLogin: false,
      preserveDrafts: true,
      diagnosticCode: 'WS_TICKET_EXPIRED_RETRY',
    };
  }

  // 3. 无门禁 Loopback 缺少 Launch Link / Session Token：立即停裸连，禁止发 POST /auth/password-login
  const isUngatedLoopback =
    statusProbe?.authRequired === false &&
    (close.isLoopbackRoute || statusProbe.privateLaunch === true || statusProbe.launchLink === true);
  if (isUngatedLoopback) {
    return {
      isHandshakeRejection: true,
      cause: 'loopback-launch-credential-missing',
      shouldRetryOnce: false,
      shouldRefreshWsTicket: false,
      shouldStopAutoReconnect: true,
      shouldPromptReLogin: false,
      shouldPromptLaunchToken: true,
      shouldNotSendPasswordLogin: true,
      preserveDrafts: true,
      diagnosticCode: 'WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED',
    };
  }

  return NO_REJECTION;
}
