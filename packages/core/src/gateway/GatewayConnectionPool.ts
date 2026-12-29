/**
 * 多网关并发连接池与隔离运行时槽位 (packages/core/src/gateway/GatewayConnectionPool.ts)
 *
 * 【设计意图 (Why)】
 *   在多网关工作台下，客户端需同时维持 N 条独立 WebSocket 长连接、REST 代理闭包、
 *   句柄注册表（storedId <-> liveId）、流式增量注册表与 `gateway.ready` 权威协商态。
 *   `GatewayConnectionPool` 为每个 `gatewayId` 分配严格正交的 `GatewayRuntimeSlot`，
 *   做到“一网关一实例”，单机断线/鉴权失效/重启只重置对应槽位，绝不波及其余在线网关。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 全局单例 Client + 全局 REST 代理会导致跨网关 Cookie/Ticket/Origin 串台；每个 Slot
 *      持有绑定自身 `gatewayId` 与 Origin 校验的 `restProxy` 闭包，跨域注入直接拒止；
 *   2. 两台网关的 `session_id`、`live_id`、Bot 名称（如均有 `default`）都会重名，
 *      因此 `sessionHandleRegistry`、`liveStreamRegistry`、`running*`/`unread*`、
 *      `turnOwner` 全部按 Slot 物理隔离，不得共享全局集合。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / React / Electron 依赖；
 *   - 显式失败（Failure Is Not Empty）：跨网关代理请求或鉴权失败必须显式记录与拒绝；
 *   - 支持注入 `socketFactory` 以支撑测试及后续 Stage 2 环回加密传输。
 */

import { GroupRoomStore } from '../group/groupService.js';
import type { GroupLogPollerManager } from '../group/groupLogPollerManager.js';
import { isLoopbackGatewayUrl } from '../fs/fileTreeService.js';
import { createLogger } from '../log/logger.js';
import type {
  GatewayStatusCapabilityExtras,
  GatewayVerifiedStatusMetadata,
  GatewayVersionSource,
} from '../pal/IPlatformBridge.js';
import { isRelaySyntheticUrl } from '../relay/origin.js';
import type {
  RelayClientQuotaLimitInfo,
  RelayGatewayQuotaLimitInfo,
} from '../relay/accountClient.js';
import {
  classifyConnectionError,
  computeColdStartRetryDelayMs,
  isRelayDeviceIdentityError,
  isRelayGatewayDisabledError,
  isRelayQuotaExceededError,
  isRelaySessionDisplacedError,
  resolveAggregateTitlebarStatus,
  resolveConnectionPhase,
  resolveTitlebarConnectionStatus,
  type GatewayConnectionPhase,
} from '../rpc/connectionPhase.js';
import {
  HermesGatewayClient,
  type ProbeOrWakeResult,
  type RestFallbackOptions,
  type RpcSocketCloseInfo,
  type TunnelActivityCheckResult,
} from '../rpc/client.js';
import type { ClientCapabilitiesParams } from '../rpc/contracts/gateway-contract.generated.js';
import { parseGatewayReadyParams, type IncomingServerRequest } from '../rpc/gatewayProtocol.js';
import type { ServerRequestFrame } from '../rpc/serverRequestRouter.js';
import type { RpcSocketFactory } from '../rpc/socket.js';
import { LiveStreamRegistry } from '../session/liveStreamSync.js';
import { SessionHandleRegistry } from '../session/sessionRegistry.js';
import {
  createGatewayCapabilityStore,
  resolveTransportKind,
  type GatewayCapabilityProfile,
  type GatewayCapabilityStore,
  type GatewayStatusCapabilityInput,
} from './capabilities.js';
import {
  resolveImmediateOriginRejection,
  runHandshakeRejectionFlow,
  type CachedVerifiedStatusSnapshot,
  type PendingHandshakeOperation,
} from './poolHandshakeCoordinator.js';
import {
  isPotentialWsHandshakeRejection,
  WS_ORIGIN_REJECTED_DECISION,
  type WsHandshakeRejectionDecision,
  type WsHandshakeStatusProbe,
} from './wsHandshakeRejection.js';
import {
  deriveGatewayShortLabel,
  normalizeGatewayOriginUrl,
  type AggregateGatewayHealth,
  type GatewayHealthStatus,
  type GatewayInstanceConfig,
  type GatewayInstanceId,
  type GatewayPoolHealthSummary,
  type GatewayRestProxy,
  type GatewayRestProxyRequest,
  type GatewayRouteKind,
  type GatewaySlotHealth,
} from './types.js';

export interface GatewayAuthAttemptResult {
  ok: boolean;
  ticket?: string;
  latency?: number;
  message?: string;
  version?: string;
  rawVersion?: string | null;
  versionSource?: GatewayVersionSource;
  installId?: string;
  authError?: boolean;
  originRejected?: boolean;
  authRequired?: boolean;
  statusVerified?: boolean;
  statusMetadata?: GatewayVerifiedStatusMetadata;
  statusExtras?: GatewayStatusCapabilityExtras;
  quotaLimit?: RelayClientQuotaLimitInfo;
  gatewayQuotaLimit?: RelayGatewayQuotaLimitInfo;
  activeRouteKind?: GatewayRouteKind;
  activeEndpointUrl?: string;
}

export interface GatewayRuntimeSlot {
  readonly gatewayId: GatewayInstanceId;
  config: GatewayInstanceConfig;
  client: HermesGatewayClient;
  readonly sessionHandleRegistry: SessionHandleRegistry;
  readonly liveStreamRegistry: LiveStreamRegistry;
  readonly groupRoomStore: GroupRoomStore;
  groupPollerManager?: GroupLogPollerManager;
  sessionAuthority: boolean;
  replayEpoch: string | null;
  version?: string;
  installId?: string;
  ticket?: string;
  latencyMs?: number;
  activeRouteKind?: GatewayRouteKind;
  activeEndpointUrl?: string;
  phase: GatewayConnectionPhase;
  connected: boolean;
  reconnectAttempt: number;
  authError: boolean;
  handshakeRejection?: WsHandshakeRejectionDecision;
  manualDisconnected: boolean;
  hasConnectedOnce: boolean;
  reason: string;
  quotaLimit?: RelayClientQuotaLimitInfo;
  gatewayQuotaLimit?: RelayGatewayQuotaLimitInfo;
  sessionDisplaced: boolean;
  readonly botForeverChatCache: Map<string, string>;
  readonly runningSessionIds: Set<string>;
  readonly unreadSessionIds: Set<string>;
  readonly runningBotNames: Set<string>;
  readonly unreadBotNames: Set<string>;
  readonly runningGroupRoomIds: Set<string>;
  readonly unreadGroupRoomIds: Set<string>;
  readonly sessionTurnOwner: Map<string, string>;
  readonly botTurnOwner: Map<string, string>;
  readonly activeGroupThreadByRoom: Map<string, { threadId: string; updatedAt: number }>;
  readonly restProxy: GatewayRestProxy;
  readonly capabilityStore?: GatewayCapabilityStore;
}

export interface GatewayConnectionPoolOptions {
  readonly socketFactory?: RpcSocketFactory;
  readonly resolveWsUrl?: (config: GatewayInstanceConfig, ticket?: string) => string;
  readonly authenticateGateway?: (
    config: GatewayInstanceConfig,
  ) => Promise<GatewayAuthAttemptResult>;
  readonly executeRestProxy?: (
    gatewayId: GatewayInstanceId,
    config: GatewayInstanceConfig,
    request: GatewayRestProxyRequest,
  ) => Promise<unknown>;
  readonly clientTimeoutMs?: number;
  readonly enableHeartbeat?: boolean;
  readonly enableLifecycleWake?: boolean;
  readonly enableColdStartRetry?: boolean;
  readonly clientCapabilities?: ClientCapabilitiesParams;
  readonly resolveSlotTimeouts?: (
    config: GatewayInstanceConfig,
    routeKind: GatewayRouteKind,
  ) => {
    timeoutMs?: number;
    heartbeatIntervalMs?: number;
    heartbeatTimeoutMs?: number;
    probeTimeoutMs?: number;
    staleConnectingMs?: number;
  };
  readonly onSlotPingSample?: (
    gatewayId: GatewayInstanceId,
    sample: { ok: boolean; latencyMs?: number; reason?: string },
  ) => void;
  readonly checkSlotTunnelActivity?: (
    gatewayId: GatewayInstanceId,
    config: GatewayInstanceConfig,
  ) => Promise<TunnelActivityCheckResult> | TunnelActivityCheckResult;
  readonly inspectHandshakeRejection?: (
    config: GatewayInstanceConfig,
    closeInfo?: RpcSocketCloseInfo,
    context?: { activeEndpointUrl?: string; activeRouteKind?: GatewayRouteKind; priorRetryCount?: number },
  ) => Promise<WsHandshakeStatusProbe | null>;
  readonly refreshWsTicket?: (
    config: GatewayInstanceConfig,
    context?: { activeEndpointUrl?: string; activeRouteKind?: GatewayRouteKind },
  ) => Promise<{ ok: boolean; status?: number; ticket?: string; message?: string }>;
}

export type PoolSlotEventListener = (gatewayId: GatewayInstanceId, params: unknown) => void;
export type PoolServerRequestListener = (
  gatewayId: GatewayInstanceId,
  request: IncomingServerRequest,
  client: HermesGatewayClient,
) => Promise<unknown> | unknown;
export type PoolInteractiveRequestListener = (
  gatewayId: GatewayInstanceId,
  frame: ServerRequestFrame,
  client: HermesGatewayClient,
) => boolean | void;
export type PoolSocketClosedListener = (
  gatewayId: GatewayInstanceId,
  closedGeneration: number,
  closeInfo?: RpcSocketCloseInfo,
) => void;
export type PoolHealthListener = (summary: GatewayPoolHealthSummary) => void;

interface SlotInternalRecord {
  slot: GatewayRuntimeSlot;
  epoch: number;
  clientInstanceId: string;
  handshakeRetryCount: number;
  handshakeAttemptSeq: number;
  handshakePending?: PendingHandshakeOperation;
  lastKnownAuthRequired?: boolean;
  lastKnownPrivateLaunch?: boolean;
  lastVerifiedStatusSnapshot?: CachedVerifiedStatusSnapshot;
  unbindClient: () => void;
  coldStartTimer: ReturnType<typeof setTimeout> | null;
  coldStartAttempt: number;
  inFlightAuthStartedAt: number;
}

function normalizeHttpSchemeIfBare(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed || /^(https?|wss?|relay):\/\//i.test(trimmed)) return trimmed;
  const hostPort = trimmed.split('/')[0] ?? '';
  const isLoopback = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(hostPort);
  return `${isLoopback ? 'http' : 'https'}://${trimmed}`;
}

export function buildSlotDefaultWsUrl(baseUrl: string, ticket?: string): string {
  const normalized = normalizeHttpSchemeIfBare(baseUrl);
  if (!normalized) return '';
  const wsBase = normalized.startsWith('ws://') || normalized.startsWith('wss://')
    ? normalized
    : normalized.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  const full = wsBase.endsWith('/api/ws') ? wsBase : `${wsBase}/api/ws`;
  return ticket ? `${full}?ticket=${encodeURIComponent(ticket)}` : full;
}

function mapSlotStatus(slot: GatewayRuntimeSlot): GatewayHealthStatus {
  return resolveTitlebarConnectionStatus(slot.phase, slot.connected);
}

const poolLog = createLogger('gateway');

/**
 * 多网关并发连接池：统一管理隔离 Slot 的建连、重连、事件分流与健康聚合。
 */
export class GatewayConnectionPool {
  private readonly options: GatewayConnectionPoolOptions;
  private readonly slots = new Map<GatewayInstanceId, SlotInternalRecord>();
  private readonly capabilityStore: GatewayCapabilityStore = createGatewayCapabilityStore();
  private clientInstanceSeq = 0;
  private readonly eventListeners = new Set<PoolSlotEventListener>();
  private readonly serverRequestListeners = new Set<PoolServerRequestListener>();
  private readonly interactiveListeners = new Set<PoolInteractiveRequestListener>();
  private readonly socketClosedListeners = new Set<PoolSocketClosedListener>();
  private readonly healthListeners = new Set<PoolHealthListener>();

  constructor(options: GatewayConnectionPoolOptions = {}) {
    this.options = options;
  }

  public addGateway(config: GatewayInstanceConfig): GatewayRuntimeSlot {
    const existing = this.slots.get(config.id);
    if (existing) {
      this.updateGatewayConfig(config.id, config);
      return existing.slot;
    }

    const slotRef: { current: GatewayRuntimeSlot | null } = { current: null };
    const restProxy: GatewayRestProxy = async (request) => {
      const targetSlot = slotRef.current!;
      const allowedOrigins = new Set<string>();
      const primaryOrigin = normalizeGatewayOriginUrl(targetSlot.config.url);
      if (primaryOrigin) allowedOrigins.add(primaryOrigin);
      const activeOrigin = normalizeGatewayOriginUrl(targetSlot.activeEndpointUrl || '');
      if (activeOrigin) allowedOrigins.add(activeOrigin);
      for (const ep of targetSlot.config.endpoints ?? []) {
        const epOrigin = normalizeGatewayOriginUrl(ep.url);
        if (epOrigin) allowedOrigins.add(epOrigin);
      }
      if (request.baseUrl) {
        const requestedOrigin = normalizeGatewayOriginUrl(request.baseUrl);
        if (requestedOrigin && allowedOrigins.size > 0 && !allowedOrigins.has(requestedOrigin)) {
          throw new Error(
            `Cross-gateway REST proxy rejected for slot "${targetSlot.gatewayId}": expected ${primaryOrigin}, got ${requestedOrigin}`,
          );
        }
      }
      if (!this.options.executeRestProxy) {
        throw new Error(`REST proxy is unavailable for gateway "${targetSlot.gatewayId}"`);
      }
      return this.options.executeRestProxy(targetSlot.gatewayId, targetSlot.config, {
        ...request,
        baseUrl: this.resolveAllowedRestBaseUrl(targetSlot),
        ticket: request.ticket ?? targetSlot.ticket,
      });
    };

    const placeholderClient = this.instantiateClient(config, buildSlotDefaultWsUrl(config.url), false, true);
    placeholderClient.disconnect();
    const slot: GatewayRuntimeSlot = {
      gatewayId: config.id,
      config: { ...config },
      client: placeholderClient,
      sessionHandleRegistry: new SessionHandleRegistry(),
      liveStreamRegistry: new LiveStreamRegistry(),
      groupRoomStore: new GroupRoomStore(),
      sessionAuthority: false,
      replayEpoch: null,
      installId: config.installId,
      phase: config.url.trim() ? 'offline' : 'unconfigured',
      connected: false,
      reconnectAttempt: 0,
      authError: false,
      manualDisconnected: false,
      hasConnectedOnce: false,
      reason: '',
      sessionDisplaced: false,
      botForeverChatCache: new Map(),
      runningSessionIds: new Set(),
      unreadSessionIds: new Set(),
      runningBotNames: new Set(),
      unreadBotNames: new Set(),
      runningGroupRoomIds: new Set(),
      unreadGroupRoomIds: new Set(),
      sessionTurnOwner: new Map(),
      botTurnOwner: new Map(),
      activeGroupThreadByRoom: new Map(),
      restProxy,
      capabilityStore: this.capabilityStore,
    };
    slotRef.current = slot;

    const record: SlotInternalRecord = {
      slot,
      epoch: 0,
      clientInstanceId: `cli-${++this.clientInstanceSeq}`,
      handshakeRetryCount: 0,
      handshakeAttemptSeq: 0,
      unbindClient: () => {},
      coldStartTimer: null,
      coldStartAttempt: 0,
      inFlightAuthStartedAt: 0,
    };
    this.slots.set(config.id, record);
    this.capabilityStore.invalidateGateway(config.id, 'manual', {
      clientInstanceId: record.clientInstanceId,
      socketGeneration: 0,
      transportKind: resolveTransportKind(config.url, config.routeKind),
      installId: config.installId ?? null,
    });
    this.bindClientToSlot(record, placeholderClient);
    this.emitHealth();
    return slot;
  }

  public updateGatewayConfig(
    gatewayId: GatewayInstanceId,
    patch: Partial<GatewayInstanceConfig>,
  ): boolean {
    const record = this.slots.get(gatewayId);
    if (!record) return false;
    const prevConfig = record.slot.config;
    const prevOrigin = normalizeGatewayOriginUrl(prevConfig.url);
    const prevPolicy = prevConfig.routePolicy ?? 'auto';
    const prevEndpointsJson = JSON.stringify(prevConfig.endpoints ?? []);
    const prevInstallId = record.slot.installId ?? prevConfig.installId;
    const wasEnabled = prevConfig.enabled !== false;
    record.slot.config = { ...prevConfig, ...patch };
    if (patch.installId !== undefined) {
      record.slot.installId = patch.installId;
    }
    const installIdChanged =
      patch.installId !== undefined &&
      Boolean(prevInstallId) &&
      patch.installId !== prevInstallId;
    const nextOrigin = normalizeGatewayOriginUrl(record.slot.config.url);
    const nextPolicy = record.slot.config.routePolicy ?? 'auto';
    const nextEndpointsJson = JSON.stringify(record.slot.config.endpoints ?? []);
    const urlChanged = patch.url !== undefined && nextOrigin !== prevOrigin;
    const routeChanged =
      (patch.routePolicy !== undefined && nextPolicy !== prevPolicy) ||
      (patch.endpoints !== undefined && nextEndpointsJson !== prevEndpointsJson);
    const disabledNow = patch.enabled === false && (wasEnabled || record.slot.connected || record.coldStartTimer !== null);
    if (urlChanged || routeChanged || disabledNow) {
      this.clearColdStartTimer(record);
      record.coldStartAttempt = 0;
      record.inFlightAuthStartedAt = 0;
      record.slot.ticket = undefined;
      if (urlChanged || routeChanged) {
        record.slot.activeRouteKind = undefined;
        record.slot.activeEndpointUrl = undefined;
      }
      record.epoch += 1;
      record.unbindClient();
      record.slot.client.disconnect();
      record.slot.connected = false;
      record.slot.reconnectAttempt = 0;
      record.slot.quotaLimit = undefined;
      record.slot.gatewayQuotaLimit = undefined;
      record.slot.sessionDisplaced = false;
      record.slot.phase = record.slot.config.url.trim() ? 'offline' : 'unconfigured';
      record.slot.handshakeRejection = undefined;
      record.handshakeRetryCount = 0;
      record.handshakePending = undefined;
      record.lastVerifiedStatusSnapshot = undefined;
      this.capabilityStore.invalidateGateway(gatewayId, 'transport-switch', {
        clientInstanceId: record.clientInstanceId,
        socketGeneration: 0,
        transportKind: resolveTransportKind(record.slot.config.url, record.slot.config.routeKind),
        installId: record.slot.installId ?? null,
      });
      this.clearSlotTransientState(record.slot);
    } else if (installIdChanged) {
      record.lastVerifiedStatusSnapshot = undefined;
      this.capabilityStore.invalidateGateway(gatewayId, 'install-id-change', {
        clientInstanceId: record.clientInstanceId,
        socketGeneration: record.slot.client.getSocketGeneration(),
        transportKind: resolveTransportKind(
          record.slot.activeEndpointUrl || record.slot.config.url,
          record.slot.activeRouteKind ?? record.slot.config.routeKind,
        ),
        installId: record.slot.installId ?? null,
      });
    } else {
      const usernameChanged =
        patch.username !== undefined && (patch.username ?? '') !== (prevConfig.username ?? '');
      const credentialRefChanged =
        patch.credentialRef !== undefined &&
        (patch.credentialRef ?? '') !== (prevConfig.credentialRef ?? '');
      const enabledChanged =
        patch.enabled !== undefined && (patch.enabled !== false) !== wasEnabled;
      const relayChanged =
        patch.relay !== undefined &&
        JSON.stringify(patch.relay ?? null) !== JSON.stringify(prevConfig.relay ?? null);
      if (usernameChanged || credentialRefChanged || enabledChanged || relayChanged) {
        record.slot.handshakeRejection = undefined;
        record.handshakeRetryCount = 0;
      }
    }
    this.emitHealth();
    return true;
  }

  public removeGateway(gatewayId: GatewayInstanceId): boolean {
    const record = this.slots.get(gatewayId);
    if (!record) return false;
    this.clearColdStartTimer(record);
    record.coldStartAttempt = 0;
    record.inFlightAuthStartedAt = 0;
    record.epoch += 1;
    record.unbindClient();
    record.slot.client.disconnect();
    this.clearSlotTransientState(record.slot);
    this.capabilityStore.removeGateway(gatewayId);
    this.slots.delete(gatewayId);
    this.emitHealth();
    return true;
  }

  public getCapabilityStore(): GatewayCapabilityStore {
    return this.capabilityStore;
  }

  public getCapabilityProfile(gatewayId: GatewayInstanceId): GatewayCapabilityProfile {
    return this.capabilityStore.getProfile(gatewayId);
  }

  public recordGatewayRestartCompleted(gatewayId: GatewayInstanceId): void {
    const rec = this.slots.get(gatewayId);
    if (rec) rec.lastVerifiedStatusSnapshot = undefined;
    this.capabilityStore.recordGatewayRestartCompleted(gatewayId);
  }

  public getSlot(gatewayId: GatewayInstanceId): GatewayRuntimeSlot | undefined {
    return this.slots.get(gatewayId)?.slot;
  }

  public getPrimarySlot(): GatewayRuntimeSlot | undefined {
    const slots = this.listSlots();
    return (
      slots.find((slot) => slot.config.enabled !== false && slot.connected) ??
      slots.find((slot) => slot.config.enabled !== false)
    );
  }

  public listSlots(): GatewayRuntimeSlot[] {
    return Array.from(this.slots.values(), (entry) => entry.slot);
  }

  public size(): number {
    return this.slots.size;
  }

  public async connectGateway(
    gatewayId: GatewayInstanceId,
    wsUrlOverride?: string,
  ): Promise<boolean> {
    const record = this.slots.get(gatewayId);
    if (!record) return false;
    const { slot } = record;
    if (slot.config.enabled === false) return false;
    this.clearColdStartTimer(record);
    const epoch = ++record.epoch;
    slot.manualDisconnected = false;
    slot.authError = false;
    slot.handshakeRejection = undefined;
    record.handshakeRetryCount = 0;
    record.handshakePending = undefined;
    slot.reason = '';
    slot.quotaLimit = undefined;
    slot.gatewayQuotaLimit = undefined;
    slot.sessionDisplaced = false;

    let wsUrl = wsUrlOverride || '';
    let authResult: GatewayAuthAttemptResult | undefined;
    if (!wsUrl) {
      if (this.options.authenticateGateway) {
        slot.ticket = undefined;
        slot.phase = record.coldStartAttempt > 0 ? 'reconnecting' : 'connecting';
        poolLog.info('gateway slot connecting', { gatewayId });
        this.emitHealth();
        let auth: GatewayAuthAttemptResult;
        record.inFlightAuthStartedAt = Date.now();
        try {
          auth = await this.options.authenticateGateway(slot.config);
        } catch (err) {
          if (epoch === record.epoch) {
            record.inFlightAuthStartedAt = 0;
          }
          if (epoch !== record.epoch) return false;
          const reasonMsg = err instanceof Error ? err.message : String(err);
          poolLog.warn('gateway slot authenticate threw', { gatewayId, reason: reasonMsg });
          this.handleColdStartAuthFailure(record, epoch, reasonMsg, undefined);
          return false;
        }
        if (epoch === record.epoch) {
          record.inFlightAuthStartedAt = 0;
        }
        if (epoch !== record.epoch) return false;
        if (!auth.ok) {
          const reasonMsg = auth.message || 'Authentication failed';
          this.handleColdStartAuthFailure(record, epoch, reasonMsg, auth);
          poolLog.warn('gateway slot auth rejected', {
            gatewayId,
            authError: slot.authError,
            reason: slot.reason,
          });
          return false;
        }
        authResult = auth;
        slot.reconnectAttempt = 0;
        slot.quotaLimit = undefined;
        slot.gatewayQuotaLimit = undefined;
        slot.sessionDisplaced = false;
        slot.ticket = auth.ticket;
        slot.latencyMs = auth.latency;
        if (auth.version) slot.version = auth.version;
        if (auth.installId) slot.installId = auth.installId;
        if (auth.activeRouteKind) slot.activeRouteKind = auth.activeRouteKind;
        if (auth.activeEndpointUrl !== undefined) slot.activeEndpointUrl = auth.activeEndpointUrl;
      }
      wsUrl = this.resolveSlotWsUrl(slot);
    }

    if (!wsUrl) {
      record.coldStartAttempt = 0;
      slot.phase = 'unconfigured';
      slot.connected = false;
      this.emitHealth();
      return false;
    }

    this.rebindSlotClient(record, wsUrl, Boolean(wsUrlOverride));
    if (authResult) {
      this.applyAuthCapabilities(record, authResult, slot.client.getSocketGeneration() + 1);
    }
    slot.client.connect();
    return true;
  }

  public async connectAll(): Promise<PromiseSettledResult<boolean>[]> {
    const targets = this.listSlots()
      .filter((slot) => slot.config.enabled !== false)
      .map((slot) => this.connectGateway(slot.gatewayId));
    return Promise.allSettled(targets);
  }

  public disconnectGateway(gatewayId: GatewayInstanceId, manual = true): boolean {
    const record = this.slots.get(gatewayId);
    if (!record) return false;
    const { slot } = record;
    this.clearColdStartTimer(record);
    record.coldStartAttempt = 0;
    record.inFlightAuthStartedAt = 0;
    record.epoch += 1;
    slot.manualDisconnected = manual;
    slot.connected = false;
    slot.phase = 'offline';
    slot.reconnectAttempt = 0;
    slot.quotaLimit = undefined;
    slot.gatewayQuotaLimit = undefined;
    slot.sessionDisplaced = false;
    slot.sessionAuthority = false;
    slot.replayEpoch = null;
    record.handshakePending = undefined;
    record.lastVerifiedStatusSnapshot = undefined;
    record.unbindClient();
    slot.client.disconnect();
    this.clearSlotTransientState(slot);
    this.emitHealth();
    return true;
  }

  public reconnectGateway(gatewayId: GatewayInstanceId): Promise<boolean> {
    return this.connectGateway(gatewayId);
  }

  /**
   * 唤醒或轻量探活单个网关槽位：
   * - `manual-retry` 允许清除手动断连与凭据错误标记后直接重连；
   * - 已在线/握手/重连中槽位复用底层 `probeOrWake()`，禁止在途握手被粗暴重建掐断；
   * - 仅当处于 `DISCONNECTED` 且非凭据错误时才重新发起 `connectGateway()`。
   */
  public async wakeSlot(
    gatewayId: GatewayInstanceId,
    reason = 'wake',
  ): Promise<ProbeOrWakeResult> {
    const record = this.slots.get(gatewayId);
    if (!record) return 'disconnected';
    const { slot } = record;
    if (reason === 'manual-retry') {
      if (slot.config.enabled === false) {
        return 'disconnected';
      }
      this.clearColdStartTimer(record);
      record.coldStartAttempt = 0;
      record.inFlightAuthStartedAt = 0;
      slot.manualDisconnected = false;
      slot.authError = false;
      slot.handshakeRejection = undefined;
      record.handshakeRetryCount = 0;
      record.handshakePending = undefined;
      slot.reason = '';
      slot.quotaLimit = undefined;
      slot.gatewayQuotaLimit = undefined;
      slot.sessionDisplaced = false;
      slot.reconnectAttempt = 0;
      await this.connectGateway(gatewayId);
      return slot.connected ? 'alive' : 'reconnecting';
    }
    if (
      slot.config.enabled === false ||
      slot.manualDisconnected ||
      slot.handshakeRejection?.shouldStopAutoReconnect
    ) {
      return 'disconnected';
    }
    if (record.handshakePending) {
      return 'reconnecting';
    }
    const fsmState = slot.client.getState();
    if (
      slot.connected ||
      fsmState === 'CONNECTED' ||
      fsmState === 'CONNECTING' ||
      fsmState === 'HANDSHAKING' ||
      fsmState === 'RECONNECTING'
    ) {
      poolLog.debug('wakeSlot delegating to client.probeOrWake', {
        gatewayId,
        reason,
        fsmState,
        connected: slot.connected,
      });
      const res = await slot.client.probeOrWake(reason);
      if (res === 'alive' && !slot.connected && slot.client.getState() === 'CONNECTED') {
        slot.connected = true;
        slot.reconnectAttempt = 0;
        slot.phase = resolveConnectionPhase({
          hasGatewayUrl: Boolean(slot.config.url.trim()),
          manualDisconnected: slot.manualDisconnected,
          authError: slot.authError,
          fsmState: 'CONNECTED',
          isSyncing: slot.phase === 'syncing',
          isSyncedFlash: slot.phase === 'synced',
          isColdStartRetrying: false,
          hasConnectedOnce: slot.hasConnectedOnce,
        });
        this.emitHealth();
      }
      return res;
    }
    if (slot.authError || slot.sessionDisplaced || slot.gatewayQuotaLimit) {
      poolLog.info('wakeSlot skipped due to authError, sessionDisplaced, or gatewayQuotaLimit', {
        gatewayId,
        reason,
        authError: slot.authError,
        sessionDisplaced: slot.sessionDisplaced,
        hasGatewayQuotaLimit: Boolean(slot.gatewayQuotaLimit),
      });
      return 'disconnected';
    }
    const isNetworkWake =
      reason === 'online' || reason === 'mobile-network-change' || reason === 'netinfo-change';
    if (
      !isNetworkWake &&
      record.inFlightAuthStartedAt > 0 &&
      Date.now() - record.inFlightAuthStartedAt < 8_000
    ) {
      return 'reconnecting';
    }
    poolLog.info('wakeSlot reconnecting disconnected slot', { gatewayId, reason });
    await this.connectGateway(gatewayId);
    return slot.connected ? 'alive' : 'reconnecting';
  }

  public markNetworkOffline(): void {
    let changed = false;
    for (const { slot } of this.slots.values()) {
      if (
        slot.config.enabled === false ||
        slot.manualDisconnected ||
        slot.authError ||
        slot.handshakeRejection?.shouldStopAutoReconnect ||
        slot.sessionDisplaced ||
        Boolean(slot.gatewayQuotaLimit) ||
        !slot.config.url.trim()
      ) {
        continue;
      }
      if (slot.connected || slot.phase !== 'reconnecting') {
        slot.connected = false;
        slot.phase = 'reconnecting';
        changed = true;
      }
    }
    if (changed) {
      this.emitHealth();
    }
  }

  public disconnectAll(manual = true): void {
    for (const id of this.slots.keys()) {
      this.disconnectGateway(id, manual);
    }
  }

  public getHealthSummary(): GatewayPoolHealthSummary {
    const slots: GatewaySlotHealth[] = this.listSlots().map((slot) => ({
      gatewayId: slot.gatewayId,
      name: slot.config.name,
      shortLabel: deriveGatewayShortLabel(slot.config.name, slot.config.url, slot.config.shortAlias),
      url: slot.config.url,
      status: mapSlotStatus(slot),
      phase: slot.phase,
      connected: slot.connected,
      latencyMs: slot.latencyMs,
      routeKind: (slot.activeRouteKind || slot.config.routeKind || 'direct') as GatewayRouteKind,
      activeRouteKind: slot.activeRouteKind,
      activeEndpointUrl: slot.activeEndpointUrl,
      reconnectAttempt: slot.reconnectAttempt,
      authError: slot.authError,
      reason: slot.reason || undefined,
      ...(slot.quotaLimit ? { quotaLimit: slot.quotaLimit } : {}),
      ...(slot.gatewayQuotaLimit ? { gatewayQuotaLimit: slot.gatewayQuotaLimit } : {}),
      sessionDisplaced: slot.sessionDisplaced,
      installId: slot.installId,
      version: slot.version,
      protocolMode: slot.connected ? (slot.sessionAuthority ? 'canonical' : 'classic') : undefined,
      ...(slot.handshakeRejection ? { handshakeRejection: slot.handshakeRejection } : {}),
    }));

    const onlineCount = slots.filter((s) => s.connected).length;
    const aggregateStatus = resolveAggregateTitlebarStatus(slots) as AggregateGatewayHealth;
    return {
      aggregateStatus,
      totalCount: slots.length,
      onlineCount,
      slots,
    };
  }

  public onSlotEvent(listener: PoolSlotEventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  public onSlotServerRequest(listener: PoolServerRequestListener): () => void {
    this.serverRequestListeners.add(listener);
    return () => {
      this.serverRequestListeners.delete(listener);
    };
  }

  public onSlotInteractiveRequest(listener: PoolInteractiveRequestListener): () => void {
    this.interactiveListeners.add(listener);
    return () => {
      this.interactiveListeners.delete(listener);
    };
  }

  public onSlotSocketClosed(listener: PoolSocketClosedListener): () => void {
    this.socketClosedListeners.add(listener);
    return () => {
      this.socketClosedListeners.delete(listener);
    };
  }

  public onHealthChange(listener: PoolHealthListener): () => void {
    this.healthListeners.add(listener);
    return () => {
      this.healthListeners.delete(listener);
    };
  }

  private clearSlotTransientState(slot: GatewayRuntimeSlot): void {
    slot.activeRouteKind = undefined;
    slot.activeEndpointUrl = undefined;
    slot.sessionHandleRegistry.clear();
    slot.liveStreamRegistry.clear();
    slot.runningSessionIds.clear();
    slot.unreadSessionIds.clear();
    slot.runningBotNames.clear();
    slot.unreadBotNames.clear();
    slot.runningGroupRoomIds.clear();
    slot.unreadGroupRoomIds.clear();
    slot.sessionTurnOwner.clear();
    slot.botTurnOwner.clear();
    slot.activeGroupThreadByRoom.clear();
    slot.groupPollerManager?.stopAll();
  }

  private clearColdStartTimer(record: SlotInternalRecord): void {
    if (record.coldStartTimer !== null) {
      clearTimeout(record.coldStartTimer);
      record.coldStartTimer = null;
    }
  }

  private handleColdStartAuthFailure(
    record: SlotInternalRecord,
    epoch: number,
    reasonMsg: string,
    auth?: Pick<GatewayAuthAttemptResult, 'authError' | 'originRejected' | 'quotaLimit' | 'gatewayQuotaLimit'>,
  ): void {
    if (auth?.originRejected) { this.stopSlotForHandshakeRejection(record, WS_ORIGIN_REJECTED_DECISION); return; }
    const { slot } = record;
    const { authError: explicitAuthError, quotaLimit, gatewayQuotaLimit } = auth ?? {};
    const kind = classifyConnectionError(reasonMsg);
    const quotaKind = isRelayQuotaExceededError(reasonMsg);
    const isGatewayPaused = isRelayGatewayDisabledError(reasonMsg);
    const isGatewayQuota =
      Boolean(gatewayQuotaLimit) || isGatewayPaused || quotaKind === 'gateways';
    const isClientQuota = quotaKind === 'clients';
    const isNonRetryable =
      isClientQuota ||
      isGatewayQuota ||
      (typeof explicitAuthError === 'boolean' ? explicitAuthError : kind === 'auth' || kind === 'config');
    slot.connected = false;
    slot.reason = reasonMsg;
    slot.quotaLimit = isClientQuota ? quotaLimit : undefined;
    slot.gatewayQuotaLimit = isGatewayQuota
      ? gatewayQuotaLimit ?? {
          kind: isGatewayPaused ? 'paused' : 'max_gateways',
          instanceId: slot.config.relay?.instanceId ?? null,
          limit: 2,
          admittedCount: 0,
          onlineCount: 0,
          gateways: [],
        }
      : undefined;
    if (isNonRetryable || this.options.enableColdStartRetry === false || slot.manualDisconnected || slot.config.enabled === false) {
      this.clearColdStartTimer(record);
      // Gateway relay limit/paused states are NOT auth failures (never show red auth error or login modal).
      slot.authError = isGatewayQuota ? false : isNonRetryable;
      record.coldStartAttempt = 0;
      slot.reconnectAttempt = 0;
      slot.phase = 'offline';
      this.emitHealth();
      return;
    }
    slot.authError = false;
    record.coldStartAttempt += 1;
    slot.reconnectAttempt = record.coldStartAttempt;
    slot.phase = 'reconnecting';
    this.emitHealth();
    const delayMs = computeColdStartRetryDelayMs(record.coldStartAttempt);
    record.coldStartTimer = setTimeout(() => {
      record.coldStartTimer = null;
      if (
        epoch !== record.epoch ||
        slot.manualDisconnected ||
        slot.authError ||
        slot.config.enabled === false
      ) {
        return;
      }
      void this.connectGateway(slot.gatewayId);
    }, delayMs);
    record.coldStartTimer.unref?.();
  }

  private instantiateClient(
    config: GatewayInstanceConfig,
    wsUrl: string,
    isManualOverride = false,
    disableLifecycleWake = false,
  ): HermesGatewayClient {
    const gatewayId = config.id;
    const shouldRefreshUrl =
      !isManualOverride && Boolean(this.options.authenticateGateway || this.options.resolveWsUrl);
    const resolveUrl = async (): Promise<string | null> => {
      const rec = this.slots.get(gatewayId);
      if (!rec) return null;
      const { slot } = rec;
      const myEpoch = rec.epoch;
      if (this.options.authenticateGateway) {
        slot.ticket = undefined;
        let auth: GatewayAuthAttemptResult;
        try {
          auth = await this.options.authenticateGateway(slot.config);
        } catch (err) {
          if (myEpoch !== rec.epoch) return null;
          slot.authError = false;
          slot.reason = err instanceof Error ? err.message : String(err);
          this.emitHealth();
          return null;
        }
        if (myEpoch !== rec.epoch) return null;
        if (!auth.ok) {
          if (auth.originRejected) { this.stopSlotForHandshakeRejection(rec, WS_ORIGIN_REJECTED_DECISION); return null; }
          const reasonMsg = auth.message || 'Authentication failed';
          const quotaKind = isRelayQuotaExceededError(reasonMsg);
          const isGatewayPaused = isRelayGatewayDisabledError(reasonMsg);
          const isGatewayQuota =
            Boolean(auth.gatewayQuotaLimit) || isGatewayPaused || quotaKind === 'gateways';
          const isClientQuota = quotaKind === 'clients';
          slot.authError = isGatewayQuota ? false : isClientQuota || Boolean(auth.authError);
          slot.reason = reasonMsg;
          slot.quotaLimit = isClientQuota ? auth.quotaLimit : undefined;
          slot.gatewayQuotaLimit = isGatewayQuota
            ? auth.gatewayQuotaLimit ?? {
                kind: isGatewayPaused ? 'paused' : 'max_gateways',
                instanceId: slot.config.relay?.instanceId ?? null,
                limit: 2,
                admittedCount: 0,
                onlineCount: 0,
                gateways: [],
              }
            : undefined;
          if (slot.authError || isGatewayQuota) {
            slot.connected = false;
            slot.phase = 'offline';
            slot.reconnectAttempt = 0;
            slot.client.disconnect();
          }
          this.emitHealth();
          return null;
        }
        slot.authError = false;
        slot.reason = '';
        slot.quotaLimit = undefined;
        slot.gatewayQuotaLimit = undefined;
        slot.sessionDisplaced = false;
        slot.ticket = auth.ticket;
        slot.latencyMs = auth.latency;
        if (auth.version) slot.version = auth.version;
        if (auth.installId) slot.installId = auth.installId;
        if (auth.activeRouteKind) slot.activeRouteKind = auth.activeRouteKind;
        if (auth.activeEndpointUrl !== undefined) slot.activeEndpointUrl = auth.activeEndpointUrl;
        this.applyAuthCapabilities(rec, auth, slot.client.getSocketGeneration() + 1);
        const resolvedTimeouts = this.options.resolveSlotTimeouts?.(
          slot.config,
          slot.activeRouteKind ?? (slot.config.routeKind || 'direct'),
        );
        if (resolvedTimeouts) {
          slot.client.updateTimeouts(resolvedTimeouts);
        }
      }
      const nextUrl = this.resolveSlotWsUrl(slot);
      return nextUrl || null;
    };
    const currentSlot = this.slots.get(gatewayId)?.slot;
    const initialTimeouts = this.options.resolveSlotTimeouts?.(
      config,
      currentSlot?.activeRouteKind ?? (config.routeKind || 'direct'),
    );
    const client = new HermesGatewayClient({
      url: wsUrl || 'ws://127.0.0.1:0',
      socketFactory: this.options.socketFactory,
      autoConnect: false,
      timeoutMs: initialTimeouts?.timeoutMs ?? this.options.clientTimeoutMs ?? 25_000,
      enableHeartbeat: this.options.enableHeartbeat ?? true,
      ...(initialTimeouts?.heartbeatIntervalMs !== undefined
        ? { heartbeatIntervalMs: initialTimeouts.heartbeatIntervalMs }
        : {}),
      ...(initialTimeouts?.heartbeatTimeoutMs !== undefined
        ? { heartbeatTimeoutMs: initialTimeouts.heartbeatTimeoutMs }
        : {}),
      ...(initialTimeouts?.probeTimeoutMs !== undefined
        ? { probeTimeoutMs: initialTimeouts.probeTimeoutMs }
        : {}),
      ...(initialTimeouts?.staleConnectingMs !== undefined
        ? { staleConnectingMs: initialTimeouts.staleConnectingMs }
        : {}),
      onPingLatency: (latencyMs) => {
        const targetSlot = this.slots.get(gatewayId)?.slot;
        if (!targetSlot || targetSlot.client !== client) return;
        targetSlot.latencyMs = latencyMs;
        this.emitHealth();
        this.options.onSlotPingSample?.(gatewayId, { ok: true, latencyMs });
      },
      onPingFailure: (reason) => {
        const targetSlot = this.slots.get(gatewayId)?.slot;
        if (!targetSlot || targetSlot.client !== client) return;
        this.options.onSlotPingSample?.(gatewayId, { ok: false, reason });
      },
      ...(this.options.checkSlotTunnelActivity
        ? {
            checkTunnelActivity: () => {
              const targetSlot = this.slots.get(gatewayId)?.slot;
              return this.options.checkSlotTunnelActivity!(gatewayId, targetSlot ? targetSlot.config : config);
            },
          }
        : {}),
      enableLifecycleWake: disableLifecycleWake ? false : (this.options.enableLifecycleWake ?? true),
      clientCapabilities: this.options.clientCapabilities ?? {
        server_requests: true,
        desktop_local: false,
      },
      shouldDeferReconnectOnClose: (closeInfo) => {
        const rec = this.slots.get(gatewayId);
        if (!rec || rec.slot.client !== client) return false;
        const routeCtx = this.resolveSlotRouteFlags(rec.slot);
        return isPotentialWsHandshakeRejection({
          code: closeInfo?.code,
          reason: closeInfo?.reason,
          wasConnected: closeInfo?.wasConnected ?? false,
          isRelayRoute: routeCtx.isRelayRoute,
          isLoopbackRoute: routeCtx.isLoopbackRoute,
          manualDisconnected: rec.slot.manualDisconnected,
        });
      },
      shouldDeferWake: () => {
        const rec = this.slots.get(gatewayId);
        if (!rec || rec.slot.client !== client) return false;
        return Boolean(
          rec.handshakePending || rec.slot.handshakeRejection?.shouldStopAutoReconnect,
        );
      },
      ...(shouldRefreshUrl ? { resolveUrl } : {}),
    });
    if (this.options.executeRestProxy) {
      const restProxyFn = this.options.executeRestProxy;
      client.setRestFallbackHandler(async (path: string, opts?: RestFallbackOptions) => {
        const slot = this.slots.get(gatewayId)?.slot;
        const resolvedBaseUrl = slot ? this.resolveAllowedRestBaseUrl(slot) : config.url;
        return restProxyFn(gatewayId, slot ? slot.config : config, {
          baseUrl: resolvedBaseUrl,
          path,
          method: opts?.method,
          ticket: slot?.ticket,
          params: opts?.params,
          body: opts?.body,
        });
      });
    }
    return client;
  }

  private resolveSlotWsUrl(slot: GatewayRuntimeSlot): string {
    if (this.options.resolveWsUrl) {
      return this.options.resolveWsUrl(slot.config, slot.ticket) || '';
    }
    const candidate = slot.activeEndpointUrl || slot.config.url;
    const policy = slot.config.routePolicy ?? 'auto';
    if (policy === 'relay-only' && !isRelaySyntheticUrl(candidate)) {
      return '';
    }
    if (policy === 'direct-only' && isRelaySyntheticUrl(candidate)) {
      return '';
    }
    return buildSlotDefaultWsUrl(candidate, slot.ticket);
  }

  private resolveAllowedRestBaseUrl(slot: GatewayRuntimeSlot): string {
    const policy = slot.config.routePolicy ?? 'auto';
    const candidate = slot.activeEndpointUrl || slot.config.url;
    if (policy === 'relay-only' && !isRelaySyntheticUrl(candidate)) {
      throw new Error(
        `REST proxy forbidden for gateway "${slot.gatewayId}" under relay-only policy without active relay route`,
      );
    }
    if (policy === 'direct-only' && isRelaySyntheticUrl(candidate)) {
      throw new Error(
        `REST proxy forbidden for gateway "${slot.gatewayId}" under direct-only policy on relay URL`,
      );
    }
    return candidate;
  }

  private resolveSlotRouteFlags(slot: GatewayRuntimeSlot): {
    effectiveUrl: string;
    effectiveRoute: GatewayRouteKind | undefined;
    isRelayRoute: boolean;
    isLoopbackRoute: boolean;
  } {
    const effectiveUrl = slot.activeEndpointUrl || slot.config.url;
    const effectiveRoute = slot.activeRouteKind ?? slot.config.routeKind;
    const isRelayRoute =
      slot.activeRouteKind !== undefined
        ? slot.activeRouteKind === 'relay' || isRelaySyntheticUrl(effectiveUrl)
        : slot.config.routeKind === 'relay' || isRelaySyntheticUrl(effectiveUrl);
    return {
      effectiveUrl,
      effectiveRoute,
      isRelayRoute,
      isLoopbackRoute: !isRelayRoute && isLoopbackGatewayUrl(effectiveUrl),
    };
  }

  private applyAuthCapabilities(
    record: SlotInternalRecord,
    auth: GatewayAuthAttemptResult,
    targetSocketGeneration?: number,
  ): void {
    const { slot } = record;
    const { effectiveUrl, effectiveRoute } = this.resolveSlotRouteFlags(slot);
    if (auth.authRequired !== undefined) {
      record.lastKnownAuthRequired = auth.authRequired;
    }
    if (auth.statusExtras?.privateLaunch !== undefined || auth.statusExtras?.launchLink !== undefined) {
      record.lastKnownPrivateLaunch =
        auth.statusExtras.privateLaunch === true || auth.statusExtras.launchLink === true;
    }
    const statusSnapshot: GatewayStatusCapabilityInput = {
      rawVersion: auth.rawVersion !== undefined ? auth.rawVersion : auth.version ?? null,
      versionSource: auth.versionSource,
      installId: auth.installId ?? null,
      authRequired: auth.authRequired,
      verified: auth.statusVerified,
      fsRename: auth.statusMetadata?.fsRename,
      fsRenamePending: auth.statusMetadata?.fsRenamePending,
      configUnset: auth.statusMetadata?.configUnset,
      profileImport: auth.statusExtras?.profileImport,
      privateLaunch: auth.statusExtras?.privateLaunch,
      launchLink: auth.statusExtras?.launchLink,
      authProviders: auth.statusExtras?.authProviders,
      authFlows: auth.statusExtras?.authFlows,
    };
    this.capabilityStore.applyStatusSnapshot(slot.gatewayId, {
      ...statusSnapshot,
      transportKind: resolveTransportKind(effectiveUrl, effectiveRoute),
      clientInstanceId: record.clientInstanceId,
      socketGeneration: targetSocketGeneration ?? slot.client.getSocketGeneration(),
    });
    if (auth.statusVerified === true) {
      record.lastVerifiedStatusSnapshot = {
        snapshot: statusSnapshot,
        invalidationVersion: this.capabilityStore.getInvalidationVersion(slot.gatewayId),
      };
    } else if (auth.statusVerified === false) {
      record.lastVerifiedStatusSnapshot = undefined;
    }
  }

  private stopSlotForHandshakeRejection(
    record: SlotInternalRecord,
    decision?: WsHandshakeRejectionDecision,
  ): void {
    const { slot } = record;
    record.handshakePending = undefined;
    record.unbindClient();
    slot.client.disconnect();
    slot.connected = false;
    if (decision) {
      slot.handshakeRejection = decision;
      slot.authError = decision.shouldPromptReLogin || decision.shouldPromptLaunchToken;
      slot.reason = decision.diagnosticCode;
    }
    record.coldStartAttempt = 0;
    slot.reconnectAttempt = 0;
    this.clearColdStartTimer(record);
    slot.phase = 'offline';
    this.emitHealth();
  }

  private startHandshakeRejectionHandling(
    record: SlotInternalRecord,
    expectedEpoch: number,
    preCloseInvVer: number,
    postCloseInvVer: number,
    closeInfo?: RpcSocketCloseInfo,
  ): void {
    const { slot } = record;
    const routeCtx = this.resolveSlotRouteFlags(slot);
    const closeCtx = {
      code: closeInfo?.code,
      reason: closeInfo?.reason,
      wasConnected: closeInfo?.wasConnected ?? false,
      isRelayRoute: routeCtx.isRelayRoute,
      isLoopbackRoute: routeCtx.isLoopbackRoute,
      manualDisconnected: slot.manualDisconnected,
    };
    if (!isPotentialWsHandshakeRejection(closeCtx)) return;

    // 显式 4403 / Origin 拒连同步锁存，不留任何 await 竞态窗口给并发 wakeSlot('online')
    const immediateOrigin = resolveImmediateOriginRejection(closeCtx, record.handshakeRetryCount);
    if (immediateOrigin) {
      this.stopSlotForHandshakeRejection(record, immediateOrigin);
      return;
    }

    const expectedClientId = record.clientInstanceId;
    const attemptId = ++record.handshakeAttemptSeq;
    record.handshakePending = { clientInstanceId: expectedClientId, attemptId };
    const isStillCurrent = (): boolean =>
      expectedEpoch === record.epoch &&
      expectedClientId === record.clientInstanceId &&
      record.handshakePending?.attemptId === attemptId &&
      !slot.manualDisconnected;

    void runHandshakeRejectionFlow({
      gatewayId: slot.gatewayId,
      config: slot.config,
      closeInfo,
      closeCtx,
      routeCtx,
      state: record,
      capabilityStore: this.capabilityStore,
      preCloseInvalidationVersion: preCloseInvVer,
      postCloseInvalidationVersion: postCloseInvVer,
      isStillCurrent,
      inspectHandshakeRejection: this.options.inspectHandshakeRejection,
      refreshWsTicket: this.options.refreshWsTicket,
      resumeReconnect: () => {
        if (record.handshakePending?.attemptId === attemptId) {
          record.handshakePending = undefined;
        }
        slot.client.resumeReconnectAfterClose();
      },
      onReconnectWithTicket: (nextTicket, hydrateSnapshot, transportKind) => {
        const prevCap = this.capabilityStore.getProfile(slot.gatewayId);
        slot.ticket = nextTicket;
        const nextWsUrl = this.resolveSlotWsUrl(slot);
        if (!nextWsUrl) return false;
        if (record.handshakePending?.attemptId === attemptId) {
          record.handshakePending = undefined;
        }
        this.rebindSlotClient(record, nextWsUrl, false);
        const nextSocketGen = slot.client.getSocketGeneration() + 1;
        this.capabilityStore.invalidateGateway(slot.gatewayId, 'client-rebind', {
          clientInstanceId: record.clientInstanceId,
          socketGeneration: nextSocketGen,
          transportKind,
          rawVersion: hydrateSnapshot !== undefined ? (hydrateSnapshot.rawVersion ?? null) : null,
          installId: hydrateSnapshot !== undefined ? (hydrateSnapshot.installId ?? prevCap.installId) : prevCap.installId,
          replayEpoch: prevCap.replayEpoch,
        });
        if (hydrateSnapshot) {
          this.capabilityStore.applyStatusSnapshot(slot.gatewayId, {
            ...hydrateSnapshot,
            transportKind,
            clientInstanceId: record.clientInstanceId,
            socketGeneration: nextSocketGen,
          });
          record.lastVerifiedStatusSnapshot =
            hydrateSnapshot.verified === true
              ? {
                  snapshot: hydrateSnapshot,
                  invalidationVersion: this.capabilityStore.getInvalidationVersion(slot.gatewayId),
                }
              : undefined;
        } else {
          record.lastVerifiedStatusSnapshot = undefined;
        }
        slot.client.connect();
        return true;
      },
      onStopOffline: (decision) => {
        this.stopSlotForHandshakeRejection(record, decision);
      },
    }).finally(() => {
      if (record.handshakePending?.attemptId === attemptId) {
        record.handshakePending = undefined;
      }
    });
  }

  private rebindSlotClient(
    record: SlotInternalRecord,
    wsUrl: string,
    isManualOverride = false,
  ): void {
    record.unbindClient();
    record.slot.client.disconnect();
    record.clientInstanceId = `cli-${++this.clientInstanceSeq}`;
    const nextClient = this.instantiateClient(record.slot.config, wsUrl, isManualOverride);
    record.slot.client = nextClient;
    this.bindClientToSlot(record, nextClient);
  }

  private bindClientToSlot(
    record: SlotInternalRecord,
    client: HermesGatewayClient,
  ): void {
    // Why: rebindSlotClient / disconnectGateway / removeGateway 在 disconnect() 前同步调用 unbindClient()，结构上杜绝旧 client 迟到回调。
    const { slot } = record;
    const applyReadyNotification = (params: unknown): void => {
      if (slot.client !== client) return;
      const ready = parseGatewayReadyParams(params);
      const prevAuthority = slot.sessionAuthority;
      slot.sessionAuthority = ready.sessionAuthority;
      slot.replayEpoch = ready.replayEpoch;
      this.capabilityStore.applyGatewayReady(slot.gatewayId, {
        replayEpoch: ready.replayEpoch,
        sessionAuthority: ready.sessionAuthority,
        heartbeat: ready.heartbeat,
        changeEvents: ready.changeEvents,
        resumedHandshake: ready.resumedHandshake,
        replayPaging: ready.replayPaging,
        replySurface: ready.replySurface,
        hudOrigin: ready.hudOrigin,
        automaticTurns: ready.automaticTurns,
        clientInstanceId: record.clientInstanceId,
        socketGeneration: client.getSocketGeneration(),
      });
      if (prevAuthority !== slot.sessionAuthority) {
        this.emitHealth();
      }
    };

    const unsubReady = client.onNotification('gateway.ready', applyReadyNotification);

    const unsubEvent = client.onNotification('event', (params: unknown) => {
      if (
        params &&
        typeof params === 'object' &&
        (params as Record<string, unknown>).type === 'gateway.ready'
      ) {
        applyReadyNotification((params as Record<string, unknown>).payload);
      }
      for (const listener of this.eventListeners) {
        listener(slot.gatewayId, params);
      }
    });

    const unsubFsm = client.getFsm().onStateChange((fsmState) => {
      const prevPhase = slot.phase;
      const isConnected = fsmState === 'CONNECTED';
      if (isConnected) {
        slot.hasConnectedOnce = true;
        record.handshakeRetryCount = 0;
        slot.handshakeRejection = undefined;
        record.coldStartAttempt = 0;
        this.clearColdStartTimer(record);
        slot.authError = false;
        slot.reason = '';
        slot.quotaLimit = undefined;
        slot.gatewayQuotaLimit = undefined;
        slot.sessionDisplaced = false;
      }
      slot.connected = isConnected;
      slot.reconnectAttempt = isConnected || slot.authError ? 0 : client.getReconnectAttempt();
      slot.phase = resolveConnectionPhase({
        hasGatewayUrl: Boolean(slot.config.url.trim()),
        manualDisconnected: slot.manualDisconnected,
        authError: slot.authError,
        fsmState,
        isSyncing: slot.phase === 'syncing',
        isSyncedFlash: slot.phase === 'synced',
        isColdStartRetrying: record.coldStartAttempt > 0,
        hasConnectedOnce: slot.hasConnectedOnce,
      });
      if (prevPhase !== slot.phase) {
        poolLog.info('gateway slot phase transitioned', {
          gatewayId: slot.gatewayId,
          from: prevPhase,
          to: slot.phase,
          fsmState,
          connected: isConnected,
        });
      }
      this.emitHealth();
    });

    const unsubInteractiveReq = client.onServerRequest((frame) => {
      let claimed = false;
      for (const listener of this.interactiveListeners) {
        if (listener(slot.gatewayId, frame, client) === true) {
          claimed = true;
        }
      }
      return claimed;
    });

    const unsubServerReq = client.setDefaultServerRequestHandler(async (req) => {
      if (this.serverRequestListeners.size === 0) {
        const err: { code: number; message: string } = {
          code: -32601,
          message: `Method not found: ${req.method}`,
        };
        throw err;
      }
      let result: unknown;
      for (const listener of this.serverRequestListeners) {
        result = await listener(slot.gatewayId, req, client);
      }
      return result;
    });

    const unsubSocketClosed = client.onSocketClosed((closedGeneration, closeInfo) => {
      const routeCtx = this.resolveSlotRouteFlags(slot);
      const prevCap = this.capabilityStore.getProfile(slot.gatewayId);
      const preCloseInvVer = prevCap.invalidationVersion;
      const postCloseCap = this.capabilityStore.invalidateGateway(slot.gatewayId, 'ws-reconnect', {
        clientInstanceId: record.clientInstanceId,
        socketGeneration: closedGeneration,
        transportKind: resolveTransportKind(routeCtx.effectiveUrl, routeCtx.effectiveRoute),
        rawVersion: prevCap.rawVersion,
        installId: prevCap.installId,
        replayEpoch: prevCap.replayEpoch,
      });
      if (closeInfo?.code === 4003 || isRelayDeviceIdentityError(closeInfo?.reason, closeInfo?.code)) {
        slot.connected = false;
        slot.authError = true;
        slot.reason = closeInfo?.reason || (closeInfo?.code === 4003 ? 'HTTP 403' : 'UNAUTHORIZED_CLIENT');
        record.coldStartAttempt = 0;
        slot.reconnectAttempt = 0;
        this.clearColdStartTimer(record);
        slot.phase = 'offline';
        this.emitHealth();
      } else if (isRelaySessionDisplacedError(closeInfo?.reason, closeInfo?.code)) {
        slot.connected = false;
        slot.authError = false;
        slot.quotaLimit = undefined;
        slot.gatewayQuotaLimit = undefined;
        slot.sessionDisplaced = true;
        slot.reason = closeInfo?.reason || 'SESSION_DISPLACED';
        record.coldStartAttempt = 0;
        slot.reconnectAttempt = 0;
        this.clearColdStartTimer(record);
        slot.phase = 'offline';
        this.emitHealth();
      } else {
        this.startHandshakeRejectionHandling(
          record,
          record.epoch,
          preCloseInvVer,
          postCloseCap.invalidationVersion,
          closeInfo,
        );
      }
      for (const listener of this.socketClosedListeners) {
        listener(slot.gatewayId, closedGeneration, closeInfo);
      }
    });

    record.unbindClient = () => {
      unsubReady();
      unsubEvent();
      unsubFsm();
      unsubInteractiveReq();
      unsubServerReq();
      unsubSocketClosed();
    };
  }

  private emitHealth(): void {
    if (this.healthListeners.size === 0) return;
    const summary = this.getHealthSummary();
    for (const listener of this.healthListeners) {
      listener(summary);
    }
  }
}
