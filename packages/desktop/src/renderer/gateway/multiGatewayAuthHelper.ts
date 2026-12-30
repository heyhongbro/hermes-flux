/**
 * Multi-Gateway Auth Mapping & Production WS Handshake Rejection Helpers
 * (packages/desktop/src/renderer/gateway/multiGatewayAuthHelper.ts)
 *
 * 【设计意图 (Why)】
 *   1. 将单候选、多候选优胜者与多候选降级路由的 `GatewayAuthAttemptResult` 映射统一收敛至
 *      单一函数，确保 `authRequired`、`rawVersion`（严格区分显式 `null` 与缺省）、
 *      `versionSource`、`installId`、`statusVerified`、`statusMetadata`、`statusExtras`
 *      在 Desktop IPC 与 Mobile Capacitor 全路径零丢失；
 *   2. 提供生产环境直连/回环 WS 握手拒连探针 (`inspectHandshakeRejection`) 与单次
 *      `/api/auth/ws-ticket` 票据刷新 (`refreshWsTicket`)，避免误落入全量密码重登循环，
 *      同时维持 `multiGatewayRuntime.ts` 严格在 1500 行上限以内。
 */

import {
  isClientOriginMismatched,
  isCredibleGatewayStatusPayload,
  isOriginRejectionHttpError,
  normalizeGatewayOriginUrl,
  parseGatewayStatusSnapshot,
  resolveObservableClientOrigin,
  type GatewayAuthAttemptResult,
  type GatewayAuthResult,
  type GatewayInstanceConfig,
  type GatewayRouteKind,
  type RpcSocketCloseInfo,
  type WsHandshakeStatusProbe,
  type WsHandshakeTicketProbeOutcome,
} from '@hermes-flux/core';
import type { HermesDesktopBridge } from '../../preload/index.js';

function hasOwn(obj: unknown, key: string): boolean {
  return Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
}

function resolveRawVersion(
  fullRes: GatewayAuthResult,
  probeRes: GatewayAuthResult | undefined,
  discoveredVersion: string | undefined,
): string | null {
  if (hasOwn(fullRes, 'rawVersion') && fullRes.rawVersion !== undefined) {
    return fullRes.rawVersion;
  }
  if (hasOwn(probeRes, 'rawVersion') && probeRes?.rawVersion !== undefined) {
    return probeRes.rawVersion;
  }
  return discoveredVersion ?? null;
}

/**
 * 统一构造 `GatewayAuthAttemptResult`，供单候选、多候选优胜与降级路径复用，
 * 严禁任何路径丢失 `authRequired`/`rawVersion`/`statusVerified`/`statusMetadata`/`statusExtras`。
 */
export function buildGatewayAuthAttemptResult(input: {
  readonly fullRes: GatewayAuthResult;
  readonly probeRes?: GatewayAuthResult;
  readonly routeKind: GatewayRouteKind;
  readonly targetUrl: string;
  readonly fallbackLatency?: number;
  readonly authError: boolean;
}): GatewayAuthAttemptResult {
  const { fullRes, probeRes, routeKind, targetUrl, fallbackLatency, authError } = input;
  const discoveredInstallId = fullRes.installId ?? probeRes?.installId;
  const discoveredVersion = fullRes.version ?? probeRes?.version;
  const finalLatency =
    typeof fullRes.latency === 'number' ? fullRes.latency : fallbackLatency;

  return {
    ok: fullRes.ok,
    ticket: fullRes.ticket,
    latency: finalLatency,
    message: fullRes.message,
    version: discoveredVersion,
    rawVersion: resolveRawVersion(fullRes, probeRes, discoveredVersion),
    versionSource: fullRes.versionSource ?? probeRes?.versionSource,
    installId: discoveredInstallId,
    authRequired: fullRes.authRequired ?? probeRes?.authRequired,
    statusVerified: fullRes.statusVerified ?? probeRes?.statusVerified,
    statusMetadata: fullRes.statusMetadata ?? probeRes?.statusMetadata,
    statusExtras: fullRes.statusExtras ?? probeRes?.statusExtras,
    activeRouteKind: routeKind,
    activeEndpointUrl: targetUrl,
    authError,
    ...(fullRes.originRejected ? { originRejected: true } : {}),
  };
}

function extractHttpStatusFromError(err: unknown): number | undefined {
  const rec = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  if (typeof rec?.status === 'number' && Number.isFinite(rec.status)) return rec.status;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const m = /\b([45]\d{2})\b/.exec(msg);
  return m ? Number.parseInt(m[1]!, 10) : undefined;
}

/**
 * 生产环境 WS 握手拒连 `/api/status` 探针：
 * 优先走 `httpProxy(GET /api/status)` 核验实时 `auth_required`/`private_launch`/Origin 拒连，
 * 在无 `httpProxy` 时回退 `authenticateGateway({ probeOnly: true })`。
 */
export function createProductionHandshakeInspector(deps: {
  readonly getDesktopApi: () => HermesDesktopBridge | undefined;
  readonly resolveEffectiveBaseUrl: (config: GatewayInstanceConfig, activeEndpointUrl?: string) => string;
  readonly wsOrigin?: string | (() => string | undefined | null);
}): (
  config: GatewayInstanceConfig,
  closeInfo?: RpcSocketCloseInfo,
  context?: { activeEndpointUrl?: string; activeRouteKind?: GatewayRouteKind; priorRetryCount?: number },
) => Promise<WsHandshakeStatusProbe | null> {
  return async (config, _closeInfo, context) => {
    const desktopApi = deps.getDesktopApi();
    const baseUrl = deps.resolveEffectiveBaseUrl(config, context?.activeEndpointUrl);
    if (!baseUrl) return null;

    const explicitOrigin = typeof deps.wsOrigin === 'function' ? deps.wsOrigin() : deps.wsOrigin;
    const clientOrigin = resolveObservableClientOrigin(explicitOrigin);
    const gatewayOrigin = normalizeGatewayOriginUrl(baseUrl);
    const hasDistinctClientOrigin = Boolean(
      clientOrigin && gatewayOrigin && clientOrigin !== gatewayOrigin,
    );

    if (desktopApi?.httpProxy) {
      try {
        const raw = await desktopApi.httpProxy({
          baseUrl,
          path: '/api/status',
          method: 'GET',
          noRetry: true,
          ...(hasDistinctClientOrigin && clientOrigin ? { headers: { Origin: clientOrigin } } : {}),
        });
        const parsedObj = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
        if (!isCredibleGatewayStatusPayload(parsedObj) && !(parsedObj && typeof parsedObj === 'object' && 'auth_required' in parsedObj)) {
          return null;
        }
        const statusRec = parsedObj && typeof parsedObj === 'object' ? (parsedObj as Record<string, unknown>) : {};
        const rawPublicUrl =
          typeof statusRec.public_url === 'string' && statusRec.public_url.trim()
            ? statusRec.public_url.trim()
            : typeof statusRec.webapp_public_url === 'string' && statusRec.webapp_public_url.trim()
              ? statusRec.webapp_public_url.trim()
              : undefined;
        const snap = parseGatewayStatusSnapshot(parsedObj);
        const credible = isCredibleGatewayStatusPayload(parsedObj);
        const originMismatchedByPublicUrl = isClientOriginMismatched(
          clientOrigin,
          baseUrl,
          rawPublicUrl,
        );
        let prefetchedTicket: string | undefined;
        let ticketProbeOutcome: WsHandshakeTicketProbeOutcome | undefined;
        const canRunDistinctOriginTicketProbe =
          !originMismatchedByPublicUrl &&
          hasDistinctClientOrigin &&
          Boolean(clientOrigin) &&
          snap.authRequired === true &&
          (context?.priorRetryCount ?? 0) === 0;
        if (canRunDistinctOriginTicketProbe && clientOrigin) {
          try {
            const probeTicketRaw = await desktopApi.httpProxy({
              baseUrl,
              path: '/api/auth/ws-ticket',
              method: 'POST',
              noRetry: true,
              headers: { Origin: clientOrigin },
            });
            const probeTicketParsed =
              typeof probeTicketRaw === 'string'
                ? (JSON.parse(probeTicketRaw) as Record<string, unknown>)
                : probeTicketRaw && typeof probeTicketRaw === 'object'
                  ? (probeTicketRaw as Record<string, unknown>)
                  : {};
            if (typeof probeTicketParsed.ticket === 'string' && probeTicketParsed.ticket.trim()) {
              prefetchedTicket = probeTicketParsed.ticket.trim();
              ticketProbeOutcome = { kind: 'ticket', status: 200, ticket: prefetchedTicket };
            } else {
              ticketProbeOutcome = {
                kind: 'auth-rejected',
                status: 401,
                detail: 'Missing ws-ticket in probe response',
              };
            }
          } catch (probeErr) {
            const probeStatus = extractHttpStatusFromError(probeErr);
            const probeMsg = probeErr instanceof Error ? probeErr.message : String(probeErr ?? '');
            if (isOriginRejectionHttpError(probeStatus, probeMsg)) {
              return {
                ok: false,
                status: 403,
                authRequired: true,
                originRejected: true,
                errorMessage: probeMsg,
                ticketProbeOutcome: { kind: 'origin-rejected', status: 403, detail: probeMsg },
              };
            }
            if (probeStatus === 401 || probeStatus === 403) {
              ticketProbeOutcome = {
                kind: 'auth-rejected',
                status: probeStatus,
                detail: probeMsg,
              };
            } else {
              ticketProbeOutcome = {
                kind: 'failed',
                ...(probeStatus !== undefined ? { status: probeStatus } : {}),
                detail: probeMsg,
              };
            }
          }
        }
        return {
          ok: true,
          status: 200,
          authRequired: snap.authRequired,
          privateLaunch: snap.statusExtras?.privateLaunch,
          launchLink: snap.statusExtras?.launchLink,
          boundHost: snap.statusExtras?.boundHost,
          ...(rawPublicUrl ? { publicUrl: rawPublicUrl } : {}),
          ...(originMismatchedByPublicUrl ? { originRejected: true } : {}),
          ...(prefetchedTicket ? { prefetchedTicket } : {}),
          ...(ticketProbeOutcome ? { ticketProbeOutcome } : {}),
          ...(snap.versionExplicitlyCleared ? { versionExplicitlyCleared: true } : {}),
          ...(credible
            ? {
                statusSnapshot: {
                  rawVersion: snap.rawVersion,
                  versionSource: snap.versionSource,
                  installId: snap.installId ?? null,
                  authRequired: snap.authRequired,
                  verified: true,
                  fsRename: snap.statusMetadata?.fsRename,
                  fsRenamePending: snap.statusMetadata?.fsRenamePending,
                  configUnset: snap.statusMetadata?.configUnset,
                  profileImport: snap.statusExtras?.profileImport,
                  privateLaunch: snap.statusExtras?.privateLaunch,
                  launchLink: snap.statusExtras?.launchLink,
                  authProviders: snap.statusExtras?.authProviders,
                  authFlows: snap.statusExtras?.authFlows,
                },
              }
            : {}),
        };
      } catch (err) {
        const status = extractHttpStatusFromError(err);
        const msg = err instanceof Error ? err.message : String(err ?? '');
        const originRejected = isOriginRejectionHttpError(status, msg);
        return {
          ok: false,
          ...(status !== undefined ? { status } : {}),
          ...(originRejected ? { originRejected: true } : {}),
          errorMessage: msg,
        };
      }
    }

    if (desktopApi?.authenticateGateway) {
      try {
        const probe = await desktopApi.authenticateGateway({
          url: baseUrl,
          probeOnly: true,
        });
        return {
          ok: probe.ok,
          authRequired: probe.authRequired,
          privateLaunch: probe.statusExtras?.privateLaunch,
          launchLink: probe.statusExtras?.launchLink,
          boundHost: probe.statusExtras?.boundHost,
          ...(probe.ok ? {} : { errorMessage: probe.message }),
        };
      // gate-degrade: 探针异常返回 null 交由连接池使用已缓存能力态继续分流
      } catch {
        return null;
      }
    }

    return null;
  };
}

/**
 * 生产环境门禁 WS 票据单次刷新器：
 * 直接复用已建好的会话 Cookie 调用 `POST /api/auth/ws-ticket`，严禁重复发送 `POST /auth/password-login`。
 */
export function createProductionWsTicketRefresher(deps: {
  readonly getDesktopApi: () => HermesDesktopBridge | undefined;
  readonly resolveEffectiveBaseUrl: (config: GatewayInstanceConfig, activeEndpointUrl?: string) => string;
}): (
  config: GatewayInstanceConfig,
  context?: { activeEndpointUrl?: string; activeRouteKind?: GatewayRouteKind },
) => Promise<{ ok: boolean; status?: number; ticket?: string; message?: string }> {
  return async (config, context) => {
    const desktopApi = deps.getDesktopApi();
    const baseUrl = deps.resolveEffectiveBaseUrl(config, context?.activeEndpointUrl);
    if (!desktopApi?.httpProxy || !baseUrl) {
      return { ok: false, status: 401, message: 'Ticket refresh bridge unavailable' };
    }
    try {
      const raw = await desktopApi.httpProxy({
        baseUrl,
        path: '/api/auth/ws-ticket',
        method: 'POST',
        noRetry: true,
      });
      const parsed =
        typeof raw === 'string'
          ? (JSON.parse(raw) as Record<string, unknown>)
          : raw && typeof raw === 'object'
            ? (raw as Record<string, unknown>)
            : {};
      const ticket = typeof parsed.ticket === 'string' && parsed.ticket.trim() ? parsed.ticket.trim() : undefined;
      if (!ticket) {
        return { ok: false, status: 401, message: 'Missing ws-ticket in refresh response' };
      }
      return { ok: true, status: 200, ticket };
    } catch (err) {
      const status = extractHttpStatusFromError(err) ?? 401;
      return {
        ok: false,
        status,
        message: err instanceof Error ? err.message : String(err ?? ''),
      };
    }
  };
}
