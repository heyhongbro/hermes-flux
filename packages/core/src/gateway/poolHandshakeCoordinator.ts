/**
 * GatewayConnectionPool Handshake Rejection & Snapshot Hydration Coordinator
 * (packages/core/src/gateway/poolHandshakeCoordinator.ts)
 *
 * 【设计意图 (Why)】
 *   将直连/回环 WS 握手拒连的同步 4403 锁存、异步探针/单次票据刷新串行化围栏以及
 *   与 `invalidationVersion` 绑定的已验证快照回填从 `GatewayConnectionPool.ts` 抽离，
 *   确保并发 `wakeSlot('online')` 与生命周期唤醒无法绕过在途探针或提前重开连接，
 *   同时防止重启/失效后的旧 `0.22.5 legacy` 快照在票据刷新时复活。
 */

import type { RpcSocketCloseInfo } from '../rpc/client.js';
import {
  resolveTransportKind,
  type GatewayCapabilityStore,
  type GatewayStatusCapabilityInput,
} from './capabilities.js';
import {
  classifyWsHandshakeRejection,
  isPotentialWsHandshakeRejection,
  type WsHandshakeCloseContext,
  type WsHandshakeRejectionDecision,
  type WsHandshakeStatusProbe,
} from './wsHandshakeRejection.js';
import type { GatewayInstanceConfig, GatewayRouteKind } from './types.js';

export interface CachedVerifiedStatusSnapshot {
  readonly snapshot: GatewayStatusCapabilityInput;
  readonly invalidationVersion: number;
}

export interface PendingHandshakeOperation {
  readonly clientInstanceId: string;
  readonly attemptId: number;
}

export interface HandshakeSlotState {
  handshakeRetryCount: number;
  handshakeAttemptSeq: number;
  handshakePending?: PendingHandshakeOperation;
  lastTicketRefreshSucceeded?: boolean;
  lastKnownAuthRequired?: boolean;
  lastKnownPrivateLaunch?: boolean;
  lastVerifiedStatusSnapshot?: CachedVerifiedStatusSnapshot;
}

export interface HandshakeRouteContext {
  readonly effectiveUrl: string;
  readonly effectiveRoute: GatewayRouteKind | undefined;
  readonly isRelayRoute: boolean;
  readonly isLoopbackRoute: boolean;
}

/**
 * 同步判定是否属于显式 Origin/4403 拒连：
 * 在 `onSocketClosed` 返回前立即锁存终态，彻底堵死并发 `wakeSlot('online')` 竞态窗口。
 */
export function resolveImmediateOriginRejection(
  closeCtx: WsHandshakeCloseContext,
  priorRetryCount: number,
): WsHandshakeRejectionDecision | null {
  if (!isPotentialWsHandshakeRejection(closeCtx)) return null;
  const immediate = classifyWsHandshakeRejection({
    close: closeCtx,
    statusProbe: null,
    priorRetryCount,
  });
  return immediate.isHandshakeRejection && immediate.cause === 'origin-rejected'
    ? immediate
    : null;
}

export interface RunHandshakeRejectionFlowArgs {
  readonly gatewayId: string;
  readonly config: GatewayInstanceConfig;
  readonly closeInfo?: RpcSocketCloseInfo;
  readonly closeCtx: WsHandshakeCloseContext;
  readonly routeCtx: HandshakeRouteContext;
  readonly state: HandshakeSlotState;
  readonly capabilityStore: GatewayCapabilityStore;
  readonly preCloseInvalidationVersion: number;
  readonly postCloseInvalidationVersion: number;
  readonly isStillCurrent: () => boolean;
  readonly inspectHandshakeRejection?: (
    config: GatewayInstanceConfig,
    closeInfo?: RpcSocketCloseInfo,
    context?: { activeEndpointUrl?: string; activeRouteKind?: GatewayRouteKind; priorRetryCount?: number },
  ) => Promise<WsHandshakeStatusProbe | null>;
  readonly refreshWsTicket?: (
    config: GatewayInstanceConfig,
    context?: { activeEndpointUrl?: string; activeRouteKind?: GatewayRouteKind },
  ) => Promise<{ ok: boolean; status?: number; ticket?: string; message?: string }>;
  readonly resumeReconnect: () => void;
  readonly onReconnectWithTicket: (
    nextTicket: string,
    hydrateSnapshot: GatewayStatusCapabilityInput | undefined,
    transportKind: ReturnType<typeof resolveTransportKind>,
  ) => boolean;
  readonly onStopOffline: (decision?: WsHandshakeRejectionDecision) => void;
}

/**
 * 执行带并发围栏的异步 WS 握手拒连分流与单次票据刷新：
 * - 若关闭前或探针期间发生外部失效（如 `recordGatewayRestartCompleted`），严格丢弃旧缓存快照；
 * - 任一异步恢复点校验 `isStillCurrent()`（epoch + clientInstanceId + attemptId + !manualDisconnected）。
 */
export async function runHandshakeRejectionFlow(
  args: RunHandshakeRejectionFlowArgs,
): Promise<void> {
  const {
    gatewayId,
    config,
    closeInfo,
    closeCtx,
    routeCtx,
    state,
    capabilityStore,
    preCloseInvalidationVersion,
    postCloseInvalidationVersion,
    isStillCurrent,
  } = args;

  if (state.handshakeRetryCount === 0) {
    state.lastTicketRefreshSucceeded = false;
  }

  // 若在断连前已发生外部失效（例如直接调用 capabilityStore.recordGatewayRestartCompleted），立刻作废旧快照
  let reusableCachedSnapshot: GatewayStatusCapabilityInput | undefined;
  if (state.lastVerifiedStatusSnapshot) {
    if (state.lastVerifiedStatusSnapshot.invalidationVersion === preCloseInvalidationVersion) {
      reusableCachedSnapshot = state.lastVerifiedStatusSnapshot.snapshot;
    } else {
      state.lastVerifiedStatusSnapshot = undefined;
    }
  }

  const inspectionStartInvVer = capabilityStore.getInvalidationVersion(gatewayId);
  let statusProbe: WsHandshakeStatusProbe | null = null;
  if (args.inspectHandshakeRejection) {
    try {
      statusProbe = await args.inspectHandshakeRejection(config, closeInfo, {
        activeEndpointUrl: routeCtx.effectiveUrl,
        activeRouteKind: routeCtx.effectiveRoute,
        priorRetryCount: state.handshakeRetryCount,
      });
    // gate-degrade: 握手拒连探针异常时回退使用已缓存能力态继续分流
    } catch {
      statusProbe = null;
    }
  }
  if (!isStillCurrent()) return;

  const currentAfterInspectInvVer = capabilityStore.getInvalidationVersion(gatewayId);
  const invalidatedBeforeOrDuringInspection =
    currentAfterInspectInvVer !== postCloseInvalidationVersion ||
    currentAfterInspectInvVer !== inspectionStartInvVer;

  if (invalidatedBeforeOrDuringInspection) {
    reusableCachedSnapshot = undefined;
    state.lastVerifiedStatusSnapshot = undefined;
  } else if (statusProbe?.versionExplicitlyCleared === true) {
    reusableCachedSnapshot = undefined;
    state.lastVerifiedStatusSnapshot = undefined;
    capabilityStore.applyStatusSnapshot(gatewayId, {
      rawVersion: null,
      verified: false,
      ...(statusProbe.authRequired !== undefined ? { authRequired: statusProbe.authRequired } : {}),
    });
  }
  const expectedInvVerBeforeTicket = capabilityStore.getInvalidationVersion(gatewayId);

  const inspectFailed = !statusProbe || (!statusProbe.ok && !statusProbe.originRejected);
  if (inspectFailed) {
    const cap = capabilityStore.getProfile(gatewayId);
    statusProbe = {
      ...(statusProbe ?? { ok: false }),
      authRequired:
        statusProbe?.authRequired ?? state.lastKnownAuthRequired ?? cap.auth.required,
      privateLaunch:
        statusProbe?.privateLaunch ??
        state.lastKnownPrivateLaunch ??
        cap.auth.supportsPrivateLaunchToken,
    };
  }

  let decision = classifyWsHandshakeRejection({
    close: closeCtx,
    statusProbe,
    priorRetryCount: state.handshakeRetryCount,
    freshTicketRejected: state.lastTicketRefreshSucceeded === true,
  });
  if (!decision.isHandshakeRejection) {
    if (inspectFailed && state.handshakeRetryCount >= 1) {
      args.onStopOffline(undefined);
      return;
    }
    if (inspectFailed) state.handshakeRetryCount += 1;
    args.resumeReconnect();
    return;
  }

  if (decision.shouldRetryOnce && decision.shouldRefreshWsTicket) {
    state.handshakeRetryCount += 1;
    let refreshStatus: number | null = null;
    let refreshDetail: string | undefined;
    let nextTicket: string | undefined;
    const probeOutcome = statusProbe?.ticketProbeOutcome;
    if (probeOutcome) {
      // 异源探针已消耗本次单次刷新预算：无论成功或失败（401/普通403/5xx）均绝不再发二次 POST
      if (probeOutcome.kind === 'ticket') {
        refreshStatus = 200;
        nextTicket = probeOutcome.ticket;
      } else {
        refreshStatus = probeOutcome.status ?? 401;
        refreshDetail = probeOutcome.detail;
      }
    } else if (statusProbe?.prefetchedTicket) {
      refreshStatus = 200;
      nextTicket = statusProbe.prefetchedTicket;
    } else if (args.refreshWsTicket) {
      try {
        const refreshed = await args.refreshWsTicket(config, {
          activeEndpointUrl: routeCtx.effectiveUrl,
          activeRouteKind: routeCtx.effectiveRoute,
        });
        refreshStatus = refreshed.ok ? 200 : (refreshed.status ?? 401);
        refreshDetail = refreshed.message;
        nextTicket = refreshed.ticket;
      // gate-degrade: 票据刷新抛错按 401 处理并停止自动重连
      } catch {
        refreshStatus = 401;
      }
    } else {
      refreshStatus = 401;
    }
    if (!isStillCurrent()) return;

    if (refreshStatus === 200 && nextTicket) {
      // 探针或票据刷新期间若发生外部失效（如重启），严格拒绝探针快照与旧缓存快照，绝不复活 legacy
      const noExternalInvalidation =
        !invalidatedBeforeOrDuringInspection &&
        capabilityStore.getInvalidationVersion(gatewayId) === expectedInvVerBeforeTicket;
      let hydrateSnapshot: GatewayStatusCapabilityInput | undefined;
      if (!noExternalInvalidation) {
        state.lastVerifiedStatusSnapshot = undefined;
        hydrateSnapshot = undefined;
      } else if (statusProbe?.statusSnapshot?.verified === true) {
        hydrateSnapshot = statusProbe.statusSnapshot;
      } else if (statusProbe?.versionExplicitlyCleared === true) {
        state.lastVerifiedStatusSnapshot = undefined;
        hydrateSnapshot = {
          rawVersion: null,
          verified: false,
          ...(statusProbe.authRequired !== undefined
            ? { authRequired: statusProbe.authRequired }
            : {}),
        };
      } else {
        hydrateSnapshot = reusableCachedSnapshot;
      }
      const transportKind = resolveTransportKind(routeCtx.effectiveUrl, routeCtx.effectiveRoute);
      state.lastTicketRefreshSucceeded = true;
      if (args.onReconnectWithTicket(nextTicket, hydrateSnapshot, transportKind)) {
        return;
      }
      state.lastTicketRefreshSucceeded = false;
    } else {
      state.lastTicketRefreshSucceeded = false;
    }

    decision = classifyWsHandshakeRejection({
      close: closeCtx,
      statusProbe,
      priorRetryCount: state.handshakeRetryCount,
      ticketRefreshStatus: refreshStatus ?? 401,
      ticketRefreshDetail: refreshDetail,
    });
  }

  if (decision.shouldStopAutoReconnect) {
    args.onStopOffline(decision);
  }
}
