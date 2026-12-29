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
import { normalizeGatewayOriginUrl } from './types.js';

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
  readonly publicUrl?: string;
  readonly originRejected?: boolean;
  readonly prefetchedTicket?: string;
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
  readonly ticketRefreshDetail?: string | null;
  readonly freshTicketRejected?: boolean;
}

const HANDSHAKE_REJECT_REASON_RE =
  /\b(?:403|4401|4403)\b|unexpected server response:\s*403|forbidden|origin|invalid_host/i;

const ORIGIN_REJECT_RE = /\b4403\b|origin|invalid_host|csrf/i;

const HTTP_ORIGIN_REJECT_RE =
  /\b(?:own\s+origin|webapp\.public_url|public_url|origin|invalid_host|csrf)\b/i;

const ALLOWED_CLIENT_ORIGIN_PROTOCOLS = new Set(['http:', 'https:', 'capacitor:', 'app:']);

export const WS_ORIGIN_REJECTED_DECISION: WsHandshakeRejectionDecision = Object.freeze({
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
});

/**
 * 判断 HTTP 403 响应是否属于上游 Hermes Webapp 的 Origin / `webapp.public_url` / CSRF 拒连。
 */
export function isOriginRejectionHttpError(
  status: number | undefined | null,
  detail: string | undefined | null,
): boolean {
  return status === 403 && typeof detail === 'string' && HTTP_ORIGIN_REJECT_RE.test(detail);
}

/**
 * 解析当前可观测的客户端 Origin（优先显式 `wsOrigin`，否则回退 `globalThis.location.origin`），
 * 仅接受 `http:` / `https:` / `capacitor:` / `app:`，排除 `file:` 与 `'null'`。
 */
export function resolveObservableClientOrigin(explicitOrigin?: string | null): string | null {
  const globalLoc = (globalThis as { location?: { origin?: unknown } }).location;
  const candidate =
    typeof explicitOrigin === 'string' && explicitOrigin.trim()
      ? explicitOrigin.trim()
      : typeof globalLoc?.origin === 'string' && globalLoc.origin.trim()
        ? globalLoc.origin.trim()
        : '';
  if (!candidate || candidate === 'null') return null;
  try {
    const parsed = new URL(candidate);
    if (!ALLOWED_CLIENT_ORIGIN_PROTOCOLS.has(parsed.protocol)) return null;
    const origin = parsed.origin.toLowerCase();
    return origin && origin !== 'null' ? origin : null;
  // gate-degrade: 非法 Origin 字符串按不可观测处理
  } catch {
    return null;
  }
}

/**
 * 当 `/api/status` 显式上报 `public_url` / `webapp_public_url` 且客户端 Origin 可观测时，
 * 判定其是否与目标网关 Origin 或 `public_url` Origin 不一致。
 */
export function isClientOriginMismatched(
  clientOrigin: string | null | undefined,
  gatewayUrl: string | null | undefined,
  publicUrl?: string | null,
): boolean {
  const normalizedClient = resolveObservableClientOrigin(clientOrigin);
  if (!normalizedClient) return false;
  const normalizedPublic =
    typeof publicUrl === 'string' && publicUrl.trim()
      ? normalizeGatewayOriginUrl(publicUrl)
      : '';
  if (!normalizedPublic) return false;
  const normalizedGateway =
    typeof gatewayUrl === 'string' && gatewayUrl.trim()
      ? normalizeGatewayOriginUrl(gatewayUrl)
      : '';
  return (
    normalizedClient !== normalizedPublic ||
    (Boolean(normalizedGateway) && normalizedClient !== normalizedGateway)
  );
}

/**
 * 将经过严格白名单校验的代理扩展头写入请求头：
 * - `x-hermes-flux-enroll: 1` 全局放行；
 * - 合法 `Origin` 仅在 `/api/status` 与 `/api/auth/ws-ticket` 探针路径放行，用于真实 Origin 预检。
 */
export function applyAllowedProxyHeaders(
  headers: Record<string, string>,
  reqPath: string,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  if (!extraHeaders || typeof extraHeaders !== 'object') return;
  const allowOriginProbe = reqPath === '/api/status' || reqPath === '/api/auth/ws-ticket';
  for (const [k, v] of Object.entries(extraHeaders)) {
    const lower = k.toLowerCase();
    if (lower === 'x-hermes-flux-enroll' && typeof v === 'string' && v.trim() === '1') {
      headers['X-Hermes-Flux-Enroll'] = '1';
    } else if (allowOriginProbe && lower === 'origin' && typeof v === 'string') {
      const validOrigin = resolveObservableClientOrigin(v);
      if (validOrigin) headers['Origin'] = validOrigin;
    }
  }
}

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
  const {
    close,
    statusProbe,
    priorRetryCount,
    ticketRefreshStatus,
    ticketRefreshDetail,
    freshTicketRejected,
  } = input;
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
    ORIGIN_REJECT_RE.test(probeErrorText) ||
    isOriginRejectionHttpError(ticketRefreshStatus, ticketRefreshDetail);
  if (isOriginRejected) {
    return WS_ORIGIN_REJECTED_DECISION;
  }

  // 2. 门禁网关票据过期：最多刷新一次 /api/auth/ws-ticket，刷新返回 401/403 或已重试过则停连并提示重登；
  //    若刚拿到全新 HTTP 200 票据且 /api/status 仍为 200，立即重拨仍预接受 1006，则归因 WS Origin/代理拒连
  if (statusProbe?.authRequired === true) {
    const refreshRejected = ticketRefreshStatus === 401 || ticketRefreshStatus === 403;
    const statusHealthy =
      statusProbe.ok === true &&
      (statusProbe.status === undefined || statusProbe.status === 200);
    if (freshTicketRejected === true && priorRetryCount >= 1 && !refreshRejected && statusHealthy) {
      return WS_ORIGIN_REJECTED_DECISION;
    }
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
