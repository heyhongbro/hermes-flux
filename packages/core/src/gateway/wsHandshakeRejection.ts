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

export type WsHandshakeTicketProbeOutcome =
  | { readonly kind: 'ticket'; readonly status: 200; readonly ticket: string }
  | { readonly kind: 'origin-rejected'; readonly status: 403; readonly detail?: string }
  | { readonly kind: 'auth-rejected'; readonly status: 401 | 403; readonly detail?: string }
  | { readonly kind: 'failed'; readonly status?: number; readonly detail?: string };

export interface WsHandshakeStatusProbe {
  readonly ok: boolean;
  readonly status?: number;
  readonly httpStatus?: number;
  readonly authRequired?: boolean;
  readonly privateLaunch?: boolean;
  readonly launchLink?: boolean;
  readonly boundHost?: string;
  readonly publicUrl?: string;
  readonly originRejected?: boolean;
  readonly prefetchedTicket?: string;
  readonly ticketProbeOutcome?: WsHandshakeTicketProbeOutcome;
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
  /\b(?:403|4401|4403)\b|unexpected server response:\s*403|forbidden|invalid_host/i;

const EXPLICIT_AUTH_OR_EXPIRY_REASON_RE =
  /\b(?:4401|4001|401|unauth(?:orized|enticated)?|expired|invalid\s+ticket|ticket\s+expired|ws\s+ticket\s+expired|token\s+expired|session\s+expired|auth\s+expired|ticket)\b/i;

const ORIGIN_SIGNATURE_RE =
  /\b(?:own\s+origin|webapp\.public_url|public_url|invalid_host|origin_not_allowed|origin_mismatch|disallowed_origin|forbidden_origin|missing_origin|invalid_origin|origin_rejected|origin_denied|origin_validation_failed|cross[-_\s]?origin)\b/i;

const CSRF_FAILURE_RE =
  /\bcsrf_(?:failed|error|invalid|mismatch|missing|rejected)\b|\b(?:invalid|missing|failed|bad|mismatched|rejected|expired)\s+csrf(?:\s+(?:token|header|cookie))?\b|\bcsrf(?:\s+(?:token|header|cookie|check|validation|verification|protection)){0,2}(?:\s+(?:is|was|has))?\s+(?:fail(?:ed|ure)?|invalid|mismatch(?:ed)?|missing|reject(?:ed)?|forbid(?:den)?|denied|blocked|violation|error)\b/i;

const ORIGIN_REJECT_BEFORE_RE =
  /\b(?:invalid|mismatched|disallowed|untrusted|forbidden|blocked|rejected|denied|wrong|bad|unexpected|missing|unrecognized|unauthorized|illegal|cross[-_\s]?site)\s+(?:(?:request|client|ws|websocket|http|source)\s+)?(?:origin|host)\b/i;

const ORIGIN_REJECT_AFTER_RE =
  /\b(?:origin|host)\s+(?:(?:header|value)\s+)?(?:(?:"[^"\r\n]{0,200}"|'[^'\r\n]{0,200}'|`[^`\r\n]{0,200}`)\s+)?(?:(?:check|validation|verification|policy)\s+)?(?:(?:is|was)\s+)?(?:not\s+allowed|not\s+permitted|not\s+trusted|not\s+recognized|not\s+valid|not\s+authorized|not\s+matched|mismatch(?:ed)?|reject(?:ed)?|deni(?:ed|es)|forbid(?:den)?|invalid|blocked|disallowed|untrusted|unauthorized|failed|missing|must\s+(?:match|come\s+from)|does\s+not\s+match|differs?\s+from|cannot\s+connect)\b/i;

const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001f\u007f]/;
const HTTP_ORIGIN_PRECHECK_RE = /^(https?):\/\/([^/?#\\]+)(?:[/?#].*)?$/i;
const CUSTOM_ORIGIN_PRECHECK_RE = /^(capacitor|app):\/\/([^/?#\\]+)(?:[/?#].*)?$/i;
const VALID_UNBRACKETED_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

function normalizeReasonTokens(reason: string): string {
  return reason.replace(/[_-]+/g, ' ');
}

function splitCustomAuthority(
  rawAuthority: string,
): { readonly rawHost: string; readonly rawPort?: string } | null {
  if (!rawAuthority || rawAuthority.includes('@')) return null;
  if (rawAuthority.startsWith('[')) {
    const closeBracket = rawAuthority.indexOf(']');
    if (closeBracket <= 1) return null;
    const rawHost = rawAuthority.slice(0, closeBracket + 1);
    const rest = rawAuthority.slice(closeBracket + 1);
    if (rest === '') return { rawHost };
    const portMatch = /^:(\d{1,5})$/.exec(rest);
    if (!portMatch) return null;
    return { rawHost, rawPort: portMatch[1] };
  }
  if (rawAuthority.includes('[') || rawAuthority.includes(']')) return null;
  const firstColon = rawAuthority.indexOf(':');
  if (firstColon === -1) return { rawHost: rawAuthority };
  if (rawAuthority.indexOf(':', firstColon + 1) !== -1) return null;
  const rawHost = rawAuthority.slice(0, firstColon);
  const portCandidate = rawAuthority.slice(firstColon + 1);
  if (!rawHost || !/^\d{1,5}$/.test(portCandidate)) return null;
  return { rawHost, rawPort: portCandidate };
}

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
 * 判定文案是否包含肯定性的 Origin / Host / `webapp.public_url` / CSRF 拒绝语义，
 * 严禁把 "Invalid credentials. Origin verified." 或 "Origin check passed; user disabled." 等中性文案误判为 Origin 拒连。
 */
export function isOriginRejectionDetailText(detail: string | undefined | null): boolean {
  if (typeof detail !== 'string' || !detail.trim()) return false;
  return (
    ORIGIN_SIGNATURE_RE.test(detail) ||
    CSRF_FAILURE_RE.test(detail) ||
    ORIGIN_REJECT_BEFORE_RE.test(detail) ||
    ORIGIN_REJECT_AFTER_RE.test(detail)
  );
}

/**
 * 判断 HTTP 403 响应是否属于上游 Hermes Webapp 的 Origin / `webapp.public_url` / CSRF 拒连。
 */
export function isOriginRejectionHttpError(
  status: number | undefined | null,
  detail: string | undefined | null,
): boolean {
  return status === 403 && isOriginRejectionDetailText(detail);
}

function parseAuthorityPort(portText: string | undefined): number | null {
  if (portText === undefined) return null;
  const port = Number.parseInt(portText, 10);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : -1;
}

/**
 * 解析并校验 `/api/status` 上报的 `public_url` / `webapp_public_url` 为可比较的标准 `http(s)` Origin；
 * 预检强制要求显式 `http(s)://` + 非空无 `@` authority（拦截 `https:bogus`、`https:///other.example`、`http://@other.example`），
 * 缺省或畸形值一律视为不可用 (`null`)，绝不误锁。
 */
export function resolveValidAdvertisedOrigin(rawUrl?: string | null): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_OR_SPACE_RE.test(trimmed)) return null;
  const pre = HTTP_ORIGIN_PRECHECK_RE.exec(trimmed);
  if (!pre) return null;
  const rawAuthority = pre[2]!;
  if (rawAuthority.includes('@')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    const origin = parsed.origin.toLowerCase();
    return origin && origin !== 'null' ? origin : null;
  // gate-degrade: 畸形 public_url 按缺省处理，交由常规鉴权流裁决
  } catch {
    return null;
  }
}

/**
 * 解析当前可观测的客户端 Origin（优先显式 `wsOrigin`，否则回退 `globalThis.location.origin`）：
 * - `http:` / `https:` 走严格预检 + 标准 `URL.origin` 归一化；
 * - `capacitor://host[:port]` 与 `app://host[:port]` 拆分 host/port 后交由 WHATWG `URL` 校验 RFC IPv6/host，
 *   显式序列化 `${scheme}://${hostname}[:port]`（保留显式 `:80`），拒绝 `[dead]`、`[1:2:3]`、`[:::]` 与含 `@`/空白的非法值。
 */
export function resolveObservableClientOrigin(explicitOrigin?: string | null): string | null {
  const globalLoc = (globalThis as { location?: { origin?: unknown } }).location;
  const candidate =
    typeof explicitOrigin === 'string' && explicitOrigin.trim()
      ? explicitOrigin.trim()
      : typeof globalLoc?.origin === 'string' && globalLoc.origin.trim()
        ? globalLoc.origin.trim()
        : '';
  if (!candidate || candidate === 'null' || CONTROL_OR_SPACE_RE.test(candidate)) return null;

  const customMatch = CUSTOM_ORIGIN_PRECHECK_RE.exec(candidate);
  if (customMatch) {
    const scheme = customMatch[1]!.toLowerCase();
    const parts = splitCustomAuthority(customMatch[2]!);
    if (!parts) return null;
    const parsedPort = parseAuthorityPort(parts.rawPort);
    if (parsedPort === -1) return null;
    try {
      const probe = new URL(`http://${parts.rawHost}`);
      if (
        probe.pathname !== '/' ||
        probe.search ||
        probe.hash ||
        probe.username ||
        probe.password ||
        probe.port ||
        !probe.hostname
      ) {
        return null;
      }
      if (parts.rawHost.startsWith('[')) {
        if (!probe.hostname.startsWith('[') || !probe.hostname.endsWith(']')) return null;
      } else if (!VALID_UNBRACKETED_HOST_RE.test(probe.hostname)) {
        return null;
      }
      return `${scheme}://${probe.hostname.toLowerCase()}${parsedPort !== null ? `:${parsedPort}` : ''}`;
    // gate-degrade: 非法自定义协议 host（含非法 IPv6 字面量）直接丢弃不转发
    } catch {
      return null;
    }
  }

  return resolveValidAdvertisedOrigin(candidate);
}

/**
 * 当 `/api/status` 上报了合法的 `public_url` / `webapp_public_url` 且客户端 Origin 可观测时，
 * 仅将客户端 Origin 与通告的公网 Origin 比较（不拿内部回环传输端点误杀合法反向代理）；
 * `public_url` 缺省或畸形时返回 `false`。
 */
export function isClientOriginMismatched(
  clientOrigin: string | null | undefined,
  _gatewayUrl: string | null | undefined,
  publicUrl?: string | null,
): boolean {
  const normalizedClient = resolveObservableClientOrigin(clientOrigin);
  if (!normalizedClient) return false;
  const normalizedPublic = resolveValidAdvertisedOrigin(publicUrl);
  if (!normalizedPublic) return false;
  return normalizedClient !== normalizedPublic;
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
  return Boolean(
    ctx.reason &&
      (HANDSHAKE_REJECT_REASON_RE.test(ctx.reason) || isOriginRejectionDetailText(ctx.reason)),
  );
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
    /\b4403\b/.test(reasonText) ||
    statusProbe?.originRejected === true ||
    isOriginRejectionDetailText(reasonText) ||
    isOriginRejectionDetailText(probeErrorText) ||
    isOriginRejectionHttpError(ticketRefreshStatus, ticketRefreshDetail);
  if (isOriginRejected) {
    return WS_ORIGIN_REJECTED_DECISION;
  }

  // 2. 门禁网关票据过期：最多刷新一次 /api/auth/ws-ticket，刷新返回 401/403 或已重试过则停连并提示重登；
  //    仅当全新 HTTP 200 票据拨号仍遭遇模糊的预接受 CloseEvent 1006（无显式鉴权/过期关闭码或文案）
  //    且 /api/status 保持 200 时，才归因 WS Origin/代理拒连
  if (statusProbe?.authRequired === true) {
    const refreshRejected = ticketRefreshStatus === 401 || ticketRefreshStatus === 403;
    const probeHttpStatus = statusProbe.httpStatus ?? statusProbe.status;
    const hasExplicitAuthStatus = close.httpStatus === 401 || probeHttpStatus === 401;
    const hasExplicitAuthReason = EXPLICIT_AUTH_OR_EXPIRY_REASON_RE.test(
      normalizeReasonTokens(reasonText),
    );
    const statusHealthy =
      statusProbe.ok === true &&
      (probeHttpStatus === undefined || probeHttpStatus === 200);
    const isAmbiguousPreOpen1006 =
      close.code === 1006 && !hasExplicitAuthStatus && !hasExplicitAuthReason;
    if (
      freshTicketRejected === true &&
      priorRetryCount >= 1 &&
      !refreshRejected &&
      statusHealthy &&
      isAmbiguousPreOpen1006
    ) {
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
