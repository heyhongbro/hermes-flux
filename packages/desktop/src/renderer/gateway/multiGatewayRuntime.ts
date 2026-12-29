/**
 * Desktop 多网关隔离运行时宿主适配器 (Multi-Gateway Runtime · M1.3)
 *
 * 【设计意图 (Why)】
 *   把核心层纯逻辑 `GatewayConnectionPool` 与 `aggregateMultiGatewaySnapshots`
 *   绑定到 Electron PAL 传输通道（`authenticateGateway`、`httpProxy`、`proxyWebSocketUrl`），
 *   并在本模块维护按 `gatewayId` 索引的快照缓存分片（`profiles`/`sessions`/`groups`），
 *   确保任意远端网关断线时其已缓存数据依然保留 `offline: true` 只读上屏。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 旧架构假定全局只有单个 `gatewayClient` 与单条 `httpProxy` 通道，
 *      多网关并存时会出现 Cookie/Ticket/Origin 混用；每个 Slot 经 `GatewayConnectionPool`
 *      物理校验同源并独立取票；
 *   2. 删除一台网关或退化为 1 台网关时必须彻底清理对应 Slot 与切片缓存，防止孤儿轮询与幽灵列表项。
 *
 * 【约束与规则 (Rules)】
 *   - 严禁出现 `as any`；
 *   - 禁止操作 DOM 或直接依赖 `index.ts`，外部协作统一经 Deps 回调注入。
 */

import {
  arbitrateRoute,
  buildRelaySyntheticOrigin,
  classifyConnectionError,
  GatewayConnectionPool,
  aggregateMultiGatewaySnapshots,
  buildSlotDefaultWsUrl,
  isRelayDeviceIdentityError,
  isRelayGatewayDisabledError,
  isRelayQuotaExceededError,
  isRelaySessionDisplacedError,
  isRelaySyntheticUrl,
  ROUTE_PROBE_DEFAULTS,
  RouteHealthMonitor,
  shouldSwitchRoute,
  sortRouteCandidates,
  type AggregatedMultiGatewayView,
  type AgentProfile,
  type ClientCapabilitiesParams,
  type GatewayAuthResult,
  type GatewayEndpointConfig,
  type GatewayInstanceConfig,
  type GatewayInstanceId,
  type GatewayPoolHealthSummary,
  type GatewayRestProxyRequest,
  type GatewayRouteKind,
  type GatewayRuntimeSlot,
  type GatewaySnapshotSlice,
  type GroupRoomSummary,
  type HermesGatewayClient,
  type IncomingServerRequest,
  type NormalizedSession,
  type ProbeOrWakeResult,
  type RelayClientQuotaLimitInfo,
  type RelayGatewayQuotaLimitInfo,
  type RouteCandidate,
  type RouteKind,
  type RouteQualityMetrics,
  type RpcSocketCloseInfo,
  type RpcSocketFactory,
  type ServerRequestFrame,
} from '@hermes-flux/core';
import type { HermesDesktopBridge } from '../../preload/index.js';
import {
  buildGatewayAuthAttemptResult,
  createProductionHandshakeInspector,
  createProductionWsTicketRefresher,
} from './multiGatewayAuthHelper.js';
import { resolveGatewayQuotaLimitFromConnectFailure } from './relayGatewayAccessRuntime.js';

export interface SlotSnapshotData {
  profiles: readonly AgentProfile[];
  sessions: readonly NormalizedSession[];
  groups: readonly GroupRoomSummary[];
}

export interface RouteCacheStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MultiGatewayRuntimeDeps {
  readonly getDesktopApi: () => HermesDesktopBridge | undefined;
  readonly resolvePassword: (config: GatewayInstanceConfig) => Promise<string>;
  readonly onSlotEvent?: (gatewayId: GatewayInstanceId, params: unknown) => void;
  readonly onSlotServerRequest?: (
    gatewayId: GatewayInstanceId,
    request: IncomingServerRequest,
    client: HermesGatewayClient,
  ) => Promise<unknown> | unknown;
  readonly onSlotInteractiveRequest?: (
    gatewayId: GatewayInstanceId,
    frame: ServerRequestFrame,
    client: HermesGatewayClient,
  ) => boolean | void;
  readonly onSlotSocketClosed?: (
    gatewayId: GatewayInstanceId,
    closedGeneration: number,
  ) => void;
  readonly clientCapabilities?: ClientCapabilitiesParams;
  readonly onHealthChange?: (summary: GatewayPoolHealthSummary) => void;
  readonly onSlicesUpdated?: (view: AggregatedMultiGatewayView) => void;
  readonly socketFactory?: RpcSocketFactory;
  readonly wsOrigin?: string | (() => string | undefined | null);
  readonly clientTimeoutMs?: number;
  readonly enableHeartbeat?: boolean;
  readonly enableLifecycleWake?: boolean;
  readonly isStreaming?: () => boolean;
  /** @deprecated 已由被动心跳监督触发测速替代，保留字段仅作向后兼容 */
  readonly directRecoveryIntervalMs?: number;
  readonly routeCacheStorage?: RouteCacheStorageLike | null;
  readonly now?: () => number;
  readonly onSlotIdentityDiscovered?: (
    gatewayId: GatewayInstanceId,
    identity: { installId?: string; version?: string },
  ) => void;
}

export interface MultiGatewayRuntime {
  syncGateways(configs: readonly GatewayInstanceConfig[]): void;
  connectAll(): Promise<PromiseSettledResult<boolean>[]>;
  connectGateway(gatewayId: GatewayInstanceId, wsUrlOverride?: string, opts?: { allowDisplacedReclaim?: boolean }): Promise<boolean>;
  reconnectGateway(gatewayId: GatewayInstanceId): Promise<boolean>;
  wakeSlot(gatewayId: GatewayInstanceId, reason?: string): Promise<ProbeOrWakeResult>;
  markNetworkOffline(): void;
  invalidateRouteCache(gatewayId?: GatewayInstanceId): void;
  reprobeGateway(gatewayId: GatewayInstanceId): Promise<boolean>;
  disconnectGateway(gatewayId: GatewayInstanceId, manual?: boolean): boolean;
  disconnectAll(manual?: boolean): void;
  setSlotSlice(gatewayId: GatewayInstanceId, patch: Partial<SlotSnapshotData>): AggregatedMultiGatewayView;
  mutateSlotSlice(gatewayId: GatewayInstanceId, updater: (prev: SlotSnapshotData) => Partial<SlotSnapshotData> | null): AggregatedMultiGatewayView | null;
  seedSlotSliceIfEmpty(gatewayId: GatewayInstanceId, patch: Partial<SlotSnapshotData>): boolean;
  recordGatewayRestartCompleted(gatewayId: GatewayInstanceId): void;
  hasAuthoritativeSlice(gatewayId: GatewayInstanceId): boolean;
  getSliceVersion(): number;
  getClient(gatewayId?: GatewayInstanceId): HermesGatewayClient | null;
  getSlot(gatewayId?: GatewayInstanceId): GatewayRuntimeSlot | undefined;
  getHealthSummary(): GatewayPoolHealthSummary;
  buildAggregatedView(): AggregatedMultiGatewayView;
  dispose(): void;
}

const EMPTY_SLICE: SlotSnapshotData = {
  profiles: [],
  sessions: [],
  groups: [],
};

function normalizeEffectiveGatewayUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (isRelaySyntheticUrl(trimmed)) return trimmed;
  if (/^wss:\/\//i.test(trimmed)) return `https://${trimmed.slice(6)}`;
  if (/^ws:\/\//i.test(trimmed)) return `http://${trimmed.slice(5)}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const hostPort = trimmed.split('/')[0] ?? '';
  const isLoopback = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(hostPort);
  return `${isLoopback ? 'http' : 'https'}://${trimmed}`;
}

function detectAuthFailureFlag(res: { message?: string; authError?: boolean }): boolean {
  if (typeof res.authError === 'boolean') return res.authError;
  return classifyConnectionError(res.message) !== 'transient';
}

function mapEndpointToRouteKind(kind: GatewayEndpointConfig['kind']): RouteKind {
  if (kind === 'lan') return 'lan';
  if (kind === 'tailscale') return 'tailscale';
  if (kind === 'public') return 'public';
  return 'custom-direct';
}

function buildCandidatesForGateway(config: GatewayInstanceConfig): RouteCandidate[] {
  const policy = config.routePolicy ?? 'auto';
  const enabledEndpoints = (config.endpoints ?? []).filter((e) => e.enabled && e.url.trim());
  const out: RouteCandidate[] = [];

  if (policy.startsWith('pinned:')) {
    const targetId = policy.slice('pinned:'.length);
    const pinned = enabledEndpoints.find((e) => e.id === targetId);
    if (pinned) {
      out.push({ kind: mapEndpointToRouteKind(pinned.kind), target: pinned.url.trim(), priority: pinned.priority ?? 0 });
    }
    return out;
  }

  if (policy !== 'relay-only') {
    for (const ep of enabledEndpoints) {
      out.push({
        kind: mapEndpointToRouteKind(ep.kind),
        target: ep.url.trim(),
        priority: ep.priority ?? 0,
      });
    }
    if (
      config.url.trim() &&
      config.routeKind !== 'relay' &&
      !out.some((c) => c.target === config.url.trim())
    ) {
      out.push({
        kind: config.routeKind === 'lan' ? 'lan' : 'custom-direct',
        target: config.url.trim(),
        priority: 100,
      });
    }
  }

  if (policy !== 'direct-only' && config.relay?.instanceId) {
    out.push({
      kind: 'relay',
      target: buildRelaySyntheticOrigin(config.relay.instanceId),
      priority: 1000,
    });
  }

  return out;
}

function toGatewayRouteKind(kind: RouteKind): GatewayRouteKind {
  if (kind === 'relay') return 'relay';
  if (kind === 'lan') return 'lan';
  return 'direct';
}

function resolveRouteTimeouts(routeKind: GatewayRouteKind): {
  timeoutMs: number;
  heartbeatIntervalMs: number;
  heartbeatTimeoutMs: number;
  probeTimeoutMs: number;
  staleConnectingMs: number;
} {
  if (routeKind === 'relay') {
    return {
      timeoutMs: 30_000,
      heartbeatIntervalMs: 20_000,
      heartbeatTimeoutMs: 10_000,
      probeTimeoutMs: 8_000,
      staleConnectingMs: 15_000,
    };
  }
  return {
    timeoutMs: 20_000,
    heartbeatIntervalMs: 15_000,
    heartbeatTimeoutMs: 5_000,
    probeTimeoutMs: 2_500,
    staleConnectingMs: 5_000,
  };
}

function isTunnelOrPopFailureClose(closeInfo?: RpcSocketCloseInfo): boolean {
  if (!closeInfo) return false;
  if (closeInfo.code === 4012 || closeInfo.code === 4011 || closeInfo.code === 1011) {
    return true;
  }
  const reason = closeInfo.reason || '';
  return /\b4012\b|\b4011\b|POP_DRAINING|pop_gone|GATEWAY_MIGRATED|GATEWAY_OFFLINE/i.test(reason);
}

const DIRECT_FAILURE_COOLDOWN_MS = 120_000;
const COLD_RELAY_PREPARE_TIMEOUT_MS = 8_000;
const ROUTE_CACHE_STORAGE_PREFIX = 'hermes.routeCache.v1.';
const NETWORK_CHANGE_REASONS = new Set(['online', 'mobile-network-change', 'netinfo-change']);

interface CachedRouteEntry {
  readonly target: string;
  readonly kind: RouteKind;
  readonly updatedAtMs: number;
}

function safeRunStorage<T>(fn: () => T): T | undefined {
  try {
    return fn();
  // gate-degrade: 受限环境或持久化存储损坏时安全降级为内存状态，不阻断连接流程
  } catch {
    return undefined;
  }
}

function resolveDefaultRouteCacheStorage(): RouteCacheStorageLike | null {
  const candidate = safeRunStorage(
    () => (globalThis as { localStorage?: RouteCacheStorageLike }).localStorage,
  );
  if (
    candidate &&
    typeof candidate.getItem === 'function' &&
    typeof candidate.setItem === 'function' &&
    typeof candidate.removeItem === 'function'
  ) {
    return candidate;
  }
  return null;
}

/** 构建面向 Desktop Renderer 的多网关连接池与聚合视图运行时。 */
export function createMultiGatewayRuntime(deps: MultiGatewayRuntimeDeps): MultiGatewayRuntime {
  const now = deps.now ?? (() => Date.now());
  const routeCacheStorage =
    deps.routeCacheStorage === undefined ? resolveDefaultRouteCacheStorage() : deps.routeCacheStorage;
  const sliceCache = new Map<GatewayInstanceId, SlotSnapshotData>();
  const activeRouteByGatewayId = new Map<GatewayInstanceId, { url: string; routeKind: GatewayRouteKind }>();
  const forcePopRefreshOnceByGatewayId = new Set<GatewayInstanceId>();
  const routeSelectedAtByGatewayId = new Map<GatewayInstanceId, number>();
  const directCooldownUntilByTarget = new Map<string, number>();
  const lastGoodRouteByGatewayId = new Map<GatewayInstanceId, CachedRouteEntry>();
  const healthMonitorByGatewayId = new Map<GatewayInstanceId, RouteHealthMonitor>();
  const reprobeInFlight = new Set<GatewayInstanceId>();
  const authoritativeSliceReceived = new Set<GatewayInstanceId>();
  let sliceVersion = 0;
  let disposed = false;

  const cooldownKey = (gatewayId: GatewayInstanceId, targetUrl: string): string =>
    `${gatewayId}:${targetUrl.trim().replace(/\/+$/, '')}`;
  const isDirectInCooldown = (gatewayId: GatewayInstanceId, targetUrl: string, nowMs = now()): boolean => {
    const until = directCooldownUntilByTarget.get(cooldownKey(gatewayId, targetUrl));
    if (!until) return false;
    if (nowMs >= until) {
      directCooldownUntilByTarget.delete(cooldownKey(gatewayId, targetUrl));
      return false;
    }
    return true;
  };
  const markDirectCooldown = (gatewayId: GatewayInstanceId, targetUrl: string, nowMs = now()): void => {
    directCooldownUntilByTarget.set(cooldownKey(gatewayId, targetUrl), nowMs + DIRECT_FAILURE_COOLDOWN_MS);
  };
  const clearGatewayCooldownsAndTracking = (gatewayId: GatewayInstanceId): void => {
    const prefix = `${gatewayId}:`;
    for (const k of directCooldownUntilByTarget.keys()) {
      if (k.startsWith(prefix)) {
        directCooldownUntilByTarget.delete(k);
      }
    }
    routeSelectedAtByGatewayId.delete(gatewayId);
    forcePopRefreshOnceByGatewayId.delete(gatewayId);
  };
  const getHealthMonitor = (gatewayId: GatewayInstanceId): RouteHealthMonitor => {
    let monitor = healthMonitorByGatewayId.get(gatewayId);
    if (!monitor) {
      monitor = new RouteHealthMonitor();
      healthMonitorByGatewayId.set(gatewayId, monitor);
    }
    return monitor;
  };
  const getCachedRoute = (gatewayId: GatewayInstanceId): CachedRouteEntry | null => {
    const mem = lastGoodRouteByGatewayId.get(gatewayId);
    if (mem) return mem;
    if (!routeCacheStorage) return null;
    const raw = safeRunStorage(() => routeCacheStorage.getItem(`${ROUTE_CACHE_STORAGE_PREFIX}${gatewayId}`));
    if (!raw) return null;
    const parsed = safeRunStorage(() => JSON.parse(raw) as Partial<CachedRouteEntry>);
    if (parsed && typeof parsed.target === 'string' && parsed.target.trim() && typeof parsed.kind === 'string') {
      const entry: CachedRouteEntry = {
        target: parsed.target.trim(),
        kind: parsed.kind as RouteKind,
        updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : 0,
      };
      lastGoodRouteByGatewayId.set(gatewayId, entry);
      return entry;
    }
    return null;
  };
  const setCachedRoute = (gatewayId: GatewayInstanceId, entry: CachedRouteEntry): void => {
    lastGoodRouteByGatewayId.set(gatewayId, entry);
    if (!routeCacheStorage) return;
    safeRunStorage(() => routeCacheStorage.setItem(`${ROUTE_CACHE_STORAGE_PREFIX}${gatewayId}`, JSON.stringify(entry)));
  };
  const invalidateRouteCache = (gatewayId?: GatewayInstanceId): void => {
    if (gatewayId) {
      lastGoodRouteByGatewayId.delete(gatewayId);
      if (routeCacheStorage) {
        safeRunStorage(() => routeCacheStorage.removeItem(`${ROUTE_CACHE_STORAGE_PREFIX}${gatewayId}`));
      }
      return;
    }
    const knownIds = new Set<string>([
      ...lastGoodRouteByGatewayId.keys(),
      ...pool.listSlots().map((s) => s.gatewayId),
    ]);
    lastGoodRouteByGatewayId.clear();
    if (routeCacheStorage) {
      for (const id of knownIds) {
        safeRunStorage(() => routeCacheStorage.removeItem(`${ROUTE_CACHE_STORAGE_PREFIX}${id}`));
      }
    }
  };

  type RelayRouteConnectResult = {
    ok: boolean;
    url?: string;
    error?: string;
    code?: string;
    status?: number;
    quotaLimit?: RelayClientQuotaLimitInfo;
    gatewayQuotaLimit?: RelayGatewayQuotaLimitInfo;
  };

  const connectRelayForConfig = async (
    desktopApi: HermesDesktopBridge,
    config: GatewayInstanceConfig,
    opts?: { allowDisplacedReclaim?: boolean },
  ): Promise<RelayRouteConnectResult> => {
    if (!config.relay?.instanceId) return { ok: false, error: 'Relay instance config missing' };
    if (!desktopApi.relayConnectInstance) return { ok: false, error: 'Relay bridge unavailable' };
    const forceRefresh = forcePopRefreshOnceByGatewayId.delete(config.id);
    const relayRes = await desktopApi.relayConnectInstance({
      instanceId: config.relay.instanceId,
      gwPubKeyHex: config.relay.gwPubKey,
      keyEpoch: config.relay.keyEpoch,
      ...(forceRefresh ? { forceRefreshPop: true } : {}),
      ...(opts?.allowDisplacedReclaim === false ? { allowDisplacedReclaim: false } : {}),
    });
    if (!relayRes.ok || !relayRes.gatewayUrl) {
      const gwQuota = resolveGatewayQuotaLimitFromConnectFailure({
        instanceId: config.relay.instanceId,
        code: relayRes.code,
        gatewayQuotaLimit: relayRes.gatewayQuotaLimit,
      });
      return {
        ok: false,
        error: relayRes.error || 'Relay tunnel connect failed',
        ...(relayRes.code ? { code: relayRes.code } : {}),
        ...(typeof relayRes.status === 'number' ? { status: relayRes.status } : {}),
        ...(relayRes.quotaLimit ? { quotaLimit: relayRes.quotaLimit } : {}),
        ...(gwQuota ? { gatewayQuotaLimit: gwQuota } : {}),
      };
    }
    return { ok: true, url: relayRes.gatewayUrl };
  };

  const manualReclaimDepthByGatewayId = new Map<string, number>();
  async function runWithManualReclaim<T>(gatewayId: GatewayInstanceId, fn: () => Promise<T>): Promise<T> {
    manualReclaimDepthByGatewayId.set(gatewayId, (manualReclaimDepthByGatewayId.get(gatewayId) ?? 0) + 1);
    try { return await fn(); } finally {
      const next = (manualReclaimDepthByGatewayId.get(gatewayId) ?? 1) - 1;
      if (next <= 0) manualReclaimDepthByGatewayId.delete(gatewayId);
      else manualReclaimDepthByGatewayId.set(gatewayId, next);
    }
  }

  const buildCandidateSetForAuth = (config: GatewayInstanceConfig): readonly RouteCandidate[] => {
    const allCandidates = buildCandidatesForGateway(config);
    const nowMs = now();
    const filteredCandidates = allCandidates.filter(
      (c) => c.kind === 'relay' || !isDirectInCooldown(config.id, c.target, nowMs),
    );
    return filteredCandidates.length > 0 ? filteredCandidates : allCandidates;
  };

  const resolveHandshakeBaseUrl = (cfg: GatewayInstanceConfig, activeUrl?: string): string =>
    normalizeEffectiveGatewayUrl(activeUrl || cfg.url);

  const pool = new GatewayConnectionPool({
    socketFactory: deps.socketFactory,
    clientTimeoutMs: deps.clientTimeoutMs,
    enableHeartbeat: deps.enableHeartbeat,
    enableLifecycleWake: deps.enableLifecycleWake,
    clientCapabilities: deps.clientCapabilities,
    resolveSlotTimeouts: (_cfg, routeKind) => resolveRouteTimeouts(routeKind),
    inspectHandshakeRejection: createProductionHandshakeInspector({
      getDesktopApi: deps.getDesktopApi,
      resolveEffectiveBaseUrl: resolveHandshakeBaseUrl,
      wsOrigin: deps.wsOrigin,
    }),
    refreshWsTicket: createProductionWsTicketRefresher({
      getDesktopApi: deps.getDesktopApi,
      resolveEffectiveBaseUrl: resolveHandshakeBaseUrl,
    }),
    authenticateGateway: async (config) => {
      const desktopApi = deps.getDesktopApi();
      if (!desktopApi?.authenticateGateway) {
        return { ok: false, message: 'Gateway auth bridge unavailable', authError: false };
      }

      const candidates = buildCandidateSetForAuth(config);
      if (candidates.length === 0) {
        return {
          ok: false,
          message: 'No eligible route candidates for current route policy',
          authError: true,
        };
      }
      const hasMultiCandidate = candidates.length > 1;
      const isQuotaMaxClientsFailure = (res: { code?: string; quotaLimit?: RelayClientQuotaLimitInfo }): boolean =>
        res.code === 'QUOTA_MAX_CLIENTS' || Boolean(res.quotaLimit);
      const isQuotaMaxGatewaysFailure = (res: { error?: string; code?: string; gatewayQuotaLimit?: RelayGatewayQuotaLimitInfo }): boolean =>
        res.code === 'GATEWAY_RELAY_DISABLED' || res.code === 'QUOTA_MAX_GATEWAYS' || Boolean(res.gatewayQuotaLimit) || isRelayGatewayDisabledError(res.error) || isRelayQuotaExceededError(res.error) === 'gateways';
      let cachedRelayTargetUrl: string | null = null;
      let cachedRelayFailure: (RelayRouteConnectResult & { ok: false }) | null = null;
      let lastRelayQuotaLimit: RelayClientQuotaLimitInfo | undefined;
      let lastRelayQuotaMessage = '';
      let sawRelayQuotaMaxClients = false;
      let lastRelayGwQuotaLimit: RelayGatewayQuotaLimitInfo | undefined;
      let lastRelayGwQuotaMessage = '';
      let sawRelayGwQuota = false;
      const connectRelayRoute = async (): Promise<RelayRouteConnectResult> => {
        if (cachedRelayTargetUrl) return { ok: true, url: cachedRelayTargetUrl };
        if (cachedRelayFailure) return cachedRelayFailure;
        const res = await connectRelayForConfig(desktopApi, config, {
          allowDisplacedReclaim: (manualReclaimDepthByGatewayId.get(config.id) ?? 0) > 0,
        });
        if (res.ok && res.url) {
          cachedRelayTargetUrl = res.url;
        } else if (!res.ok) {
          if (isQuotaMaxClientsFailure(res)) {
            sawRelayQuotaMaxClients = true;
            if (res.quotaLimit) lastRelayQuotaLimit = res.quotaLimit;
            lastRelayQuotaMessage = res.error || 'QUOTA_MAX_CLIENTS';
          } else if (isQuotaMaxGatewaysFailure(res)) {
            sawRelayGwQuota = true;
            if (res.gatewayQuotaLimit) lastRelayGwQuotaLimit = res.gatewayQuotaLimit;
            lastRelayGwQuotaMessage = res.error || 'GATEWAY_RELAY_DISABLED';
          }
          if (
            isRelayDeviceIdentityError(res.error, res.status) ||
            classifyConnectionError(res.error, res.status) !== 'transient'
          ) {
            cachedRelayFailure = {
              ok: false,
              error: res.error,
              code: res.code,
              status: res.status,
              ...(res.quotaLimit ? { quotaLimit: res.quotaLimit } : {}),
              ...(res.gatewayQuotaLimit ? { gatewayQuotaLimit: res.gatewayQuotaLimit } : {}),
            };
          }
        }
        return res;
      };

      if (!hasMultiCandidate) {
        let effectiveUrl = normalizeEffectiveGatewayUrl(candidates[0]!.target);
        const routeKind: GatewayRouteKind = toGatewayRouteKind(candidates[0]!.kind);
        if (routeKind === 'relay' && config.relay?.instanceId && desktopApi.relayConnectInstance) {
          const relayConn = await connectRelayRoute();
          if (!relayConn.ok) {
            if (isQuotaMaxGatewaysFailure(relayConn)) {
              return { ok: false, message: relayConn.error || 'GATEWAY_RELAY_DISABLED', authError: false, ...(relayConn.gatewayQuotaLimit ? { gatewayQuotaLimit: relayConn.gatewayQuotaLimit } : {}) };
            }
            return {
              ok: false,
              message: relayConn.error || 'Relay tunnel connect failed',
              authError:
                isRelayDeviceIdentityError(relayConn.error, relayConn.status) ||
                classifyConnectionError(relayConn.error, relayConn.status) !== 'transient',
              ...(relayConn.quotaLimit ? { quotaLimit: relayConn.quotaLimit } : {}),
            };
          }
          if (relayConn.url) {
            effectiveUrl = relayConn.url;
          }
        }
        const password = await deps.resolvePassword(config);
        const res = await desktopApi.authenticateGateway({
          url: effectiveUrl,
          username: config.username || '',
          password,
        });
        if (res.ok) {
          const selectedAtMs = now();
          routeSelectedAtByGatewayId.set(config.id, selectedAtMs);
          activeRouteByGatewayId.set(config.id, {
            url: effectiveUrl,
            routeKind,
          });
          if (candidates[0]) {
            setCachedRoute(config.id, {
              target: candidates[0].target,
              kind: candidates[0].kind,
              updatedAtMs: selectedAtMs,
            });
          }
          if (res.installId || res.version) {
            deps.onSlotIdentityDiscovered?.(config.id, {
              installId: res.installId,
              version: res.version,
            });
          }
        }
        return buildGatewayAuthAttemptResult({
          fullRes: res,
          routeKind,
          targetUrl: effectiveUrl,
          authError: !res.ok && detectAuthFailureFlag(res),
        });
      }

      const password = await deps.resolvePassword(config);
      interface ProbeMeta {
        readonly url: string;
        readonly probeRes: GatewayAuthResult;
        readonly cand: RouteCandidate;
      }
      let sawAuthRejection = false;
      let lastAuthMessage = '';

      const cachedRoute = getCachedRoute(config.id);
      const cachedTarget =
        cachedRoute && candidates.some((c) => c.target === cachedRoute.target)
          ? cachedRoute.target
          : undefined;

      const isColdRelayConnect =
        !cachedTarget &&
        !routeSelectedAtByGatewayId.has(config.id) &&
        candidates.some((c) => c.kind === 'relay');
      const effectivePrepareTimeoutMs = isColdRelayConnect
        ? COLD_RELAY_PREPARE_TIMEOUT_MS
        : ROUTE_PROBE_DEFAULTS.prepareTimeoutMs;

      let arbResult;
      try {
        arbResult = await arbitrateRoute<ProbeMeta>({
          candidates,
          cachedTarget,
          cachedRouteTimeoutMs: ROUTE_PROBE_DEFAULTS.cachedRouteTimeoutMs,
          sampleCount: ROUTE_PROBE_DEFAULTS.sampleCount,
          singleProbeTimeoutMs: ROUTE_PROBE_DEFAULTS.singleProbeTimeoutMs,
          routeTotalTimeoutMs: ROUTE_PROBE_DEFAULTS.routeTotalTimeoutMs,
          prepareTimeoutMs: effectivePrepareTimeoutMs,
          warmup: true,
          prepareCandidate: async (cand, signal, prepTimeoutMs) => {
            if (cand.kind !== 'relay' || !config.relay?.instanceId) {
              return { ok: true };
            }
            const prepStartedAt = now();
            const relayConn = await connectRelayRoute();
            if (signal.aborted) {
              return { ok: false, error: 'Probe aborted' };
            }
            const prepElapsed = Math.max(0, now() - prepStartedAt);
            if (prepElapsed >= prepTimeoutMs) {
              return { ok: false, error: `Relay connect timed out (${prepElapsed}ms >= ${prepTimeoutMs}ms)` };
            }
            if (!relayConn.ok || !relayConn.url) {
              const msg = relayConn.error || 'Relay tunnel connect failed';
              if (
                !isQuotaMaxClientsFailure(relayConn) &&
                !isQuotaMaxGatewaysFailure(relayConn) &&
                (isRelayDeviceIdentityError(msg, relayConn.status) ||
                  classifyConnectionError(msg, relayConn.status) !== 'transient')
              ) {
                sawAuthRejection = true;
                lastAuthMessage = msg;
              }
              return { ok: false, error: msg };
            }
            return { ok: true };
          },
          probe: async (cand, signal, timeoutMs) => {
            if (signal.aborted) {
              return { ok: false, latencyMs: 0, error: 'Probe aborted' };
            }
            const totalBudgetMs = timeoutMs ?? ROUTE_PROBE_DEFAULTS.singleProbeTimeoutMs;
            let targetUrl = cand.target;
            if (cand.kind === 'relay' && config.relay?.instanceId) {
              const relayConn = await connectRelayRoute();
              if (signal.aborted) {
                return { ok: false, latencyMs: 0, error: 'Probe aborted' };
              }
              if (!relayConn.ok || !relayConn.url) {
                const msg = relayConn.error || 'Relay tunnel connect failed';
                if (
                  !isQuotaMaxClientsFailure(relayConn) &&
                  !isQuotaMaxGatewaysFailure(relayConn) &&
                  (isRelayDeviceIdentityError(msg, relayConn.status) ||
                    classifyConnectionError(msg, relayConn.status) !== 'transient')
                ) {
                  sawAuthRejection = true;
                  lastAuthMessage = msg;
                }
                return {
                  ok: false,
                  latencyMs: 0,
                  error: msg,
                };
              }
              targetUrl = relayConn.url;
            }
            const probeStartedAt = now();
            const normalizedTargetUrl =
              cand.kind === 'relay' ? targetUrl : normalizeEffectiveGatewayUrl(targetUrl);
            const res = await desktopApi.authenticateGateway({
              url: normalizedTargetUrl,
              username: config.username || '',
              probeOnly: true,
              failFastOnMissingCredentials: !password,
              timeoutMs: Math.max(1, totalBudgetMs),
            });
            if (signal.aborted) {
              return { ok: false, latencyMs: now() - probeStartedAt, error: 'Probe aborted' };
            }
            const latencyMs = typeof res.latency === 'number' ? res.latency : now() - probeStartedAt;
            if (!res.ok) {
              if (cand.kind === 'relay') cachedRelayTargetUrl = null;
              if (cand.kind !== 'relay' && config.installId && res.installId && res.installId !== config.installId) {
                return { ok: false, latencyMs, error: 'Gateway installId mismatch' };
              }
              const isAuthErr = detectAuthFailureFlag(res);
              if (isAuthErr) sawAuthRejection = true;
              if (res.message) lastAuthMessage = res.message;
              const isTerminalAuthReject =
                isAuthErr &&
                !isRelayDeviceIdentityError(res.message) &&
                (res.authRequired === true || /\b401\b/.test(res.message || '') || (res.authError === true && !password));
              if (isTerminalAuthReject && res.authRequired === true) {
                setCachedRoute(config.id, {
                  target: cand.target,
                  kind: cand.kind,
                  updatedAtMs: now(),
                });
                if (res.installId || res.version) {
                  deps.onSlotIdentityDiscovered?.(config.id, {
                    installId: res.installId,
                    version: res.version,
                  });
                }
              }
              return {
                ok: false,
                latencyMs,
                error: res.message || 'Authentication failed',
                ...(isTerminalAuthReject ? { terminal: true } : {}),
              };
            }
            if (cand.kind !== 'relay' && config.installId && res.installId && res.installId !== config.installId) {
              return { ok: false, latencyMs, error: 'Gateway installId mismatch' };
            }
            if (res.authRequired === true && !password && !res.hasReusableSession) {
              setCachedRoute(config.id, {
                target: cand.target,
                kind: cand.kind,
                updatedAtMs: now(),
              });
              if (res.installId || res.version) {
                deps.onSlotIdentityDiscovered?.(config.id, {
                  installId: res.installId,
                  version: res.version,
                });
              }
              sawAuthRejection = true;
              lastAuthMessage = 'Missing credentials for password-protected gateway';
              return { ok: false, latencyMs, error: lastAuthMessage, terminal: true };
            }
            return {
              ok: true,
              latencyMs,
              metadata: { url: targetUrl, probeRes: res, cand },
            };
          },
        });
      } catch (err) {
        if (!sawAuthRejection && (sawRelayQuotaMaxClients || lastRelayQuotaLimit)) {
          return {
            ok: false,
            message: lastRelayQuotaMessage || lastAuthMessage || (err instanceof Error ? err.message : String(err)),
            authError: true,
            ...(lastRelayQuotaLimit ? { quotaLimit: lastRelayQuotaLimit } : {}),
          };
        }
        if (!sawAuthRejection && (sawRelayGwQuota || lastRelayGwQuotaLimit)) {
          return { ok: false, message: lastRelayGwQuotaMessage || lastAuthMessage || (err instanceof Error ? err.message : String(err)), authError: false, ...(lastRelayGwQuotaLimit ? { gatewayQuotaLimit: lastRelayGwQuotaLimit } : {}) };
        }
        return {
          ok: false,
          message: lastAuthMessage || (err instanceof Error ? err.message : String(err)),
          authError: sawAuthRejection,
        };
      }

      const arbResultsByTarget = new Map<string, { score: number; tier: RouteQualityMetrics['tier'] }>();
      for (const r of arbResult.allResults ?? []) {
        if (r.ok && r.metrics) {
          arbResultsByTarget.set(r.candidate.target, { score: r.metrics.score, tier: r.metrics.tier });
        }
      }
      const remainingSorted = candidates
        .filter((c) => c.target !== arbResult.winner.target)
        .sort((a, b) => {
          const ma = arbResultsByTarget.get(a.target);
          const mb = arbResultsByTarget.get(b.target);
          if (ma && mb) {
            const aLast = ma.tier === 'last-resort' ? 1 : 0;
            const bLast = mb.tier === 'last-resort' ? 1 : 0;
            if (aLast !== bLast) return aLast - bLast;
            if (ma.score !== mb.score) return ma.score - mb.score;
          } else if (ma || mb) {
            return ma ? -1 : 1;
          }
          return sortRouteCandidates([a, b])[0] === a ? -1 : 1;
        });

      const winnerCand = arbResult.winner;
      const orderedFallback = [winnerCand, ...remainingSorted];

      for (let idx = 0; idx < orderedFallback.length; idx += 1) {
        const cand = orderedFallback[idx]!;
        let targetUrl =
          cand.target === winnerCand.target && arbResult.metadata?.url
            ? arbResult.metadata.url
            : cand.target;
        const probeRes =
          cand.target === winnerCand.target ? arbResult.metadata?.probeRes : undefined;

        let fullRes: GatewayAuthResult;
        if (probeRes?.ok && typeof probeRes.ticket === 'string' && probeRes.ticket.length > 0) {
          fullRes = probeRes;
        } else {
          if (cand.kind === 'relay' && config.relay?.instanceId && (!probeRes || cand.target !== winnerCand.target)) {
            const relayConn = await connectRelayRoute();
            if (!relayConn.ok || !relayConn.url) {
              const relayMsg = relayConn.error || 'Relay tunnel connect failed';
              lastAuthMessage = relayMsg;
              if (isQuotaMaxClientsFailure(relayConn)) {
                const hasNonRelayLeft = orderedFallback.slice(idx + 1).some((c) => c.kind !== 'relay');
                if (hasNonRelayLeft) {
                  continue;
                }
                if (!sawAuthRejection) {
                  return {
                    ok: false,
                    message: lastRelayQuotaMessage || relayMsg,
                    authError: true,
                    ...(lastRelayQuotaLimit ? { quotaLimit: lastRelayQuotaLimit } : {}),
                  };
                }
                continue;
              }
              if (isQuotaMaxGatewaysFailure(relayConn)) {
                if (orderedFallback.slice(idx + 1).some((c) => c.kind !== 'relay')) continue;
                if (!sawAuthRejection) return { ok: false, message: lastRelayGwQuotaMessage || relayMsg, authError: false, ...(lastRelayGwQuotaLimit ? { gatewayQuotaLimit: lastRelayGwQuotaLimit } : {}) };
                continue;
              }
              if (
                isRelayDeviceIdentityError(relayMsg, relayConn.status) ||
                classifyConnectionError(relayMsg, relayConn.status) !== 'transient'
              ) {
                return {
                  ok: false,
                  message: relayMsg,
                  authError: true,
                };
              }
              continue;
            }
            targetUrl = relayConn.url;
          }
          const normalizedTargetUrl =
            cand.kind === 'relay' ? targetUrl : normalizeEffectiveGatewayUrl(targetUrl);
          fullRes = await desktopApi.authenticateGateway({
            url: normalizedTargetUrl,
            username: config.username || '',
            password,
            probeOnly: false,
          });
          targetUrl = normalizedTargetUrl;
        }

        if (!fullRes.ok) {
          const isAuthErr = detectAuthFailureFlag(fullRes);
          if (isAuthErr) sawAuthRejection = true;
          if (fullRes.message) lastAuthMessage = fullRes.message;
          if (isAuthErr || fullRes.originRejected) {
            return {
              ok: false,
              message: lastAuthMessage || 'Authentication failed',
              authError: true,
              ...(fullRes.originRejected ? { originRejected: true } : {}),
            };
          }
          if (cand.kind !== 'relay') {
            markDirectCooldown(config.id, cand.target);
          }
          continue;
        }
        if (cand.kind !== 'relay' && config.installId && fullRes.installId && fullRes.installId !== config.installId) {
          lastAuthMessage = 'Gateway installId mismatch';
          markDirectCooldown(config.id, cand.target);
          continue;
        }

        const routeKind = toGatewayRouteKind(cand.kind);
        const selectedAtMs = now();
        routeSelectedAtByGatewayId.set(config.id, selectedAtMs);
        activeRouteByGatewayId.set(config.id, { url: targetUrl, routeKind });
        setCachedRoute(config.id, {
          target: cand.target,
          kind: cand.kind,
          updatedAtMs: selectedAtMs,
        });
        const discoveredInstallId = fullRes.installId ?? probeRes?.installId;
        const discoveredVersion = fullRes.version ?? probeRes?.version;
        if (discoveredInstallId || discoveredVersion) {
          deps.onSlotIdentityDiscovered?.(config.id, {
            installId: discoveredInstallId,
            version: discoveredVersion,
          });
        }
        return buildGatewayAuthAttemptResult({
          fullRes,
          probeRes,
          routeKind,
          targetUrl,
          fallbackLatency: arbResult.latencyMs,
          authError: false,
        });
      }

      if (!sawAuthRejection && (sawRelayQuotaMaxClients || lastRelayQuotaLimit)) {
        return {
          ok: false,
          message: lastRelayQuotaMessage || lastAuthMessage || 'Authentication failed',
          authError: true,
          ...(lastRelayQuotaLimit ? { quotaLimit: lastRelayQuotaLimit } : {}),
        };
      }
      if (!sawAuthRejection && (sawRelayGwQuota || lastRelayGwQuotaLimit)) {
        return { ok: false, message: lastRelayGwQuotaMessage || lastAuthMessage || 'GATEWAY_RELAY_DISABLED', authError: false, ...(lastRelayGwQuotaLimit ? { gatewayQuotaLimit: lastRelayGwQuotaLimit } : {}) };
      }
      return {
        ok: false,
        message: lastAuthMessage || 'Authentication failed',
        authError: sawAuthRejection,
      };
    },
    resolveWsUrl: (config, ticket) => {
      const policy = config.routePolicy ?? 'auto';
      const activeUrl = activeRouteByGatewayId.get(config.id)?.url;
      const baseUrl = normalizeEffectiveGatewayUrl(activeUrl ?? config.url);
      if (!activeUrl) {
        if (policy === 'relay-only' && !isRelaySyntheticUrl(baseUrl)) return '';
        if (policy === 'direct-only' && isRelaySyntheticUrl(baseUrl)) return '';
      } else {
        if (policy === 'relay-only' && !isRelaySyntheticUrl(baseUrl)) return '';
        if (policy === 'direct-only' && isRelaySyntheticUrl(baseUrl)) return '';
      }
      const raw = buildSlotDefaultWsUrl(baseUrl, ticket);
      if (!raw) return '';
      const desktopApi = deps.getDesktopApi();
      if (desktopApi?.relayRpcOpen && isRelaySyntheticUrl(raw)) return raw;
      const proxy = desktopApi?.proxyWebSocketUrl;
      return proxy ? proxy(raw) : raw;
    },
    executeRestProxy: async (
      gatewayId: GatewayInstanceId,
      config: GatewayInstanceConfig,
      request: GatewayRestProxyRequest,
    ) => {
      const desktopApi = deps.getDesktopApi();
      if (!desktopApi?.httpProxy) {
        throw new Error('Desktop httpProxy bridge unavailable');
      }
      const policy = config.routePolicy ?? 'auto';
      const baseUrl = normalizeEffectiveGatewayUrl(activeRouteByGatewayId.get(gatewayId)?.url ?? config.url);
      if (policy === 'relay-only' && !isRelaySyntheticUrl(baseUrl)) {
        throw new Error(`REST proxy forbidden for gateway "${gatewayId}" under relay-only policy`);
      }
      if (policy === 'direct-only' && isRelaySyntheticUrl(baseUrl)) {
        throw new Error(`REST proxy forbidden for gateway "${gatewayId}" under direct-only policy`);
      }
      return desktopApi.httpProxy({
        baseUrl,
        path: request.path,
        method: request.method,
        ticket: request.ticket,
        params: request.params,
        ...(request.headers ? { headers: request.headers } : {}),
        body: request.body,
        ...(request.noRetry !== undefined ? { noRetry: request.noRetry } : {}),
      });
    },
    onSlotPingSample: (gatewayId, sample) => {
      if (disposed) return;
      const slot = pool.getSlot(gatewayId);
      if (!slot || slot.config.enabled === false || !slot.connected || slot.manualDisconnected) return;
      const candidates = buildCandidateSetForAuth(slot.config);
      if (candidates.length <= 1) return;
      const monitor = getHealthMonitor(gatewayId);
      const decision = monitor.recordSample({
        ok: sample.ok,
        rttMs: sample.latencyMs,
        nowMs: now(),
      });
      // probe_error / heartbeat_timeout 触发底层立即断线重连，交给 socket-close + 完整重连流程处理避免并发双测速
      if (
        !decision.degraded ||
        reprobeInFlight.has(gatewayId) ||
        deps.isStreaming?.() ||
        sample.reason === 'probe_error' ||
        sample.reason === 'heartbeat_timeout'
      ) {
        return;
      }
      void reprobeGateway(gatewayId);
    },
    checkSlotTunnelActivity: async (gatewayId, config) => {
      const activeRoute = activeRouteByGatewayId.get(gatewayId);
      if (activeRoute?.routeKind !== 'relay' || !config.relay?.instanceId) {
        return { connected: false };
      }
      const desktopApi = deps.getDesktopApi();
      if (!desktopApi?.relayPingTunnel) {
        return { connected: false };
      }
      const pingRes = await desktopApi.relayPingTunnel(config.relay.instanceId, 4_000);
      return {
        connected: pingRes.connected,
        pingOk: pingRes.ok,
        ...(pingRes.rttMs !== undefined ? { rttMs: pingRes.rttMs } : {}),
        ...(pingRes.lastInboundActivityAt !== undefined
          ? { lastInboundActivityAt: pingRes.lastInboundActivityAt }
          : {}),
      };
    },
  });

  let syncingGateways = false;
  let pendingHealthAfterSync = false;

  const unsubHealth = pool.onHealthChange((summary) => {
    if (syncingGateways) {
      pendingHealthAfterSync = true;
      return;
    }
    deps.onHealthChange?.(summary);
  });
  const unsubEvent = pool.onSlotEvent((gatewayId, params) => {
    deps.onSlotEvent?.(gatewayId, params);
  });
  const unsubServerReq = deps.onSlotServerRequest
    ? pool.onSlotServerRequest(deps.onSlotServerRequest)
    : () => {};
  const unsubInteractiveReq = deps.onSlotInteractiveRequest
    ? pool.onSlotInteractiveRequest(deps.onSlotInteractiveRequest)
    : () => {};
  const unsubSocketClosed = pool.onSlotSocketClosed((gatewayId, closedGeneration, closeInfo) => {
    const slot = pool.getSlot(gatewayId);
    const activeRoute = activeRouteByGatewayId.get(gatewayId);
    if (slot && !slot.manualDisconnected && activeRoute) {
      invalidateRouteCache(gatewayId);
      const selectedAt = routeSelectedAtByGatewayId.get(gatewayId) ?? 0;
      if (activeRoute.routeKind !== 'relay' && now() - selectedAt < 15_000) {
        markDirectCooldown(gatewayId, activeRoute.url);
      } else if (activeRoute.routeKind === 'relay') {
        const instanceId = slot.config.relay?.instanceId;
        const desktopApi = deps.getDesktopApi();
        if (isRelaySessionDisplacedError(closeInfo?.reason, closeInfo?.code)) {
          // 4009 SESSION_DISPLACED should not force a POP refresh on next manual reclaim
        } else if (isTunnelOrPopFailureClose(closeInfo)) {
          forcePopRefreshOnceByGatewayId.add(gatewayId);
        } else if (instanceId && desktopApi?.relayIsTunnelConnected) {
          const connCheck = desktopApi.relayIsTunnelConnected(instanceId);
          if (typeof connCheck === 'boolean') {
            if (!connCheck) {
              forcePopRefreshOnceByGatewayId.add(gatewayId);
            }
          } else {
            void Promise.resolve(connCheck)
              .then((isConn) => {
                if (!disposed && !isConn) {
                  forcePopRefreshOnceByGatewayId.add(gatewayId);
                }
              })
              // gate-degrade: 查询隧道状态异常时不强行封禁当前 POP
              .catch(() => {});
          }
        }
      }
    }
    deps.onSlotSocketClosed?.(gatewayId, closedGeneration);
  });

  function syncGateways(configs: readonly GatewayInstanceConfig[]): void {
    syncingGateways = true;
    pendingHealthAfterSync = false;
    try {
      const targetIds = new Set(configs.map((c) => c.id));
      for (const existing of pool.listSlots()) {
        if (!targetIds.has(existing.gatewayId)) {
          sliceCache.delete(existing.gatewayId);
          authoritativeSliceReceived.delete(existing.gatewayId);
          sliceVersion += 1;
          pool.removeGateway(existing.gatewayId);
          activeRouteByGatewayId.delete(existing.gatewayId);
          healthMonitorByGatewayId.delete(existing.gatewayId);
          invalidateRouteCache(existing.gatewayId);
          clearGatewayCooldownsAndTracking(existing.gatewayId);
        }
      }
      for (const cfg of configs) {
        const prevSlot = pool.getSlot(cfg.id);
        if (prevSlot) {
          if ((prevSlot.config.enabled !== false) !== (cfg.enabled !== false)) {
            sliceVersion += 1;
          }
          const routePolicyChanged =
            (prevSlot.config.routePolicy ?? 'auto') !== (cfg.routePolicy ?? 'auto');
          const endpointsChanged =
            JSON.stringify(prevSlot.config.endpoints ?? []) !== JSON.stringify(cfg.endpoints ?? []);
          const urlChanged =
            normalizeEffectiveGatewayUrl(prevSlot.config.url) !== normalizeEffectiveGatewayUrl(cfg.url);
          if (routePolicyChanged || endpointsChanged || urlChanged) {
            activeRouteByGatewayId.delete(cfg.id);
            invalidateRouteCache(cfg.id);
            clearGatewayCooldownsAndTracking(cfg.id);
          }
          pool.updateGatewayConfig(cfg.id, cfg);
        } else {
          sliceVersion += 1;
          pool.addGateway(cfg);
        }
        if (!sliceCache.has(cfg.id)) {
          sliceCache.set(cfg.id, { ...EMPTY_SLICE });
        }
      }
    } finally {
      syncingGateways = false;
    }
    if (pendingHealthAfterSync) {
      pendingHealthAfterSync = false;
      deps.onHealthChange?.(pool.getHealthSummary());
    }
  }

  function buildAggregatedView(): AggregatedMultiGatewayView {
    const slices: GatewaySnapshotSlice[] = pool
      .listSlots()
      .filter((slot) => slot.config.enabled !== false)
      .map((slot) => {
        const cached = sliceCache.get(slot.gatewayId) ?? EMPTY_SLICE;
        return {
          gatewayId: slot.gatewayId,
          name: slot.config.name,
          shortAlias: slot.config.shortAlias,
          url: slot.config.url,
          installId: slot.installId,
          fingerprint: slot.config.fingerprint,
          connected: slot.connected,
          offline: !slot.connected,
          routeKind: slot.config.routeKind,
          profiles: cached.profiles,
          sessions: cached.sessions,
          groups: cached.groups,
        };
      });
    return aggregateMultiGatewaySnapshots(slices);
  }

  function setSlotSlice(
    gatewayId: GatewayInstanceId,
    patch: Partial<SlotSnapshotData>,
  ): AggregatedMultiGatewayView {
    const prev = sliceCache.get(gatewayId) ?? EMPTY_SLICE;
    authoritativeSliceReceived.add(gatewayId);
    sliceVersion += 1;
    sliceCache.set(gatewayId, {
      profiles: patch.profiles ?? prev.profiles,
      sessions: patch.sessions ?? prev.sessions,
      groups: patch.groups ?? prev.groups,
    });
    const view = buildAggregatedView();
    deps.onSlicesUpdated?.(view);
    return view;
  }

  function mutateSlotSlice(
    gatewayId: GatewayInstanceId,
    updater: (prev: SlotSnapshotData) => Partial<SlotSnapshotData> | null,
  ): AggregatedMultiGatewayView | null {
    const prev = sliceCache.get(gatewayId) ?? EMPTY_SLICE;
    const patch = updater(prev);
    if (!patch) return null;
    sliceVersion += 1;
    sliceCache.set(gatewayId, {
      profiles: patch.profiles ?? prev.profiles,
      sessions: patch.sessions ?? prev.sessions,
      groups: patch.groups ?? prev.groups,
    });
    const view = buildAggregatedView();
    deps.onSlicesUpdated?.(view);
    return view;
  }

  function seedSlotSliceIfEmpty(
    gatewayId: GatewayInstanceId,
    patch: Partial<SlotSnapshotData>,
  ): boolean {
    const slot = pool.getSlot(gatewayId);
    const prev =
      slot && slot.config.enabled !== false && !authoritativeSliceReceived.has(gatewayId)
        ? sliceCache.get(gatewayId)
        : undefined;
    if (!prev) return false;
    let nextProfiles = prev.profiles;
    let nextSessions = prev.sessions;
    let nextGroups = prev.groups;
    let changed = false;
    if (nextProfiles.length === 0 && patch.profiles && patch.profiles.length > 0) {
      nextProfiles = patch.profiles;
      changed = true;
    }
    if (nextSessions.length === 0 && patch.sessions && patch.sessions.length > 0) {
      nextSessions = patch.sessions;
      changed = true;
    }
    if (nextGroups.length === 0 && patch.groups && patch.groups.length > 0) {
      nextGroups = patch.groups;
      changed = true;
    }
    if (!changed) return false;
    sliceVersion += 1;
    sliceCache.set(gatewayId, {
      profiles: nextProfiles,
      sessions: nextSessions,
      groups: nextGroups,
    });
    return true;
  }

  function getClient(gatewayId?: GatewayInstanceId): HermesGatewayClient | null {
    if (gatewayId) {
      return pool.getSlot(gatewayId)?.client ?? null;
    }
    return pool.getPrimarySlot()?.client ?? null;
  }

  function getSlot(gatewayId?: GatewayInstanceId): GatewayRuntimeSlot | undefined {
    return gatewayId ? pool.getSlot(gatewayId) : pool.getPrimarySlot();
  }

  async function reprobeGateway(gatewayId: GatewayInstanceId): Promise<boolean> {
    const desktopApi = deps.getDesktopApi();
    const slot = pool.getSlot(gatewayId);
    if (
      !desktopApi?.authenticateGateway ||
      !slot ||
      slot.config.enabled === false ||
      !slot.connected ||
      slot.manualDisconnected ||
      deps.isStreaming?.() ||
      reprobeInFlight.has(gatewayId)
    ) {
      return false;
    }

    const candidates = buildCandidateSetForAuth(slot.config);
    if (candidates.length <= 1) {
      return false;
    }

    reprobeInFlight.add(gatewayId);
    const monitor = getHealthMonitor(gatewayId);
    try {
      const activeRoute = activeRouteByGatewayId.get(gatewayId);
      const activeKind = activeRoute?.routeKind ?? slot.activeRouteKind ?? slot.config.routeKind ?? 'direct';
      const activeUrl = activeRoute?.url ?? slot.activeEndpointUrl ?? slot.config.url;
      let cachedRelayTargetUrl: string | null = null;
      const connectRelayRoute = async (): Promise<{ ok: boolean; url?: string; error?: string }> => {
        if (cachedRelayTargetUrl) {
          return { ok: true, url: cachedRelayTargetUrl };
        }
        const res = await connectRelayForConfig(desktopApi, slot.config, {
          allowDisplacedReclaim: false,
        });
        if (res.ok && res.url) {
          cachedRelayTargetUrl = res.url;
        }
        return res;
      };

      const arbResult = await arbitrateRoute({
        candidates,
        sampleCount: ROUTE_PROBE_DEFAULTS.sampleCount,
        singleProbeTimeoutMs: ROUTE_PROBE_DEFAULTS.singleProbeTimeoutMs,
        routeTotalTimeoutMs: ROUTE_PROBE_DEFAULTS.routeTotalTimeoutMs,
        prepareTimeoutMs: ROUTE_PROBE_DEFAULTS.prepareTimeoutMs,
        warmup: true,
        prepareCandidate: async (cand, signal, prepTimeoutMs) => {
          if (cand.kind !== 'relay' || !slot.config.relay?.instanceId) {
            return { ok: true };
          }
          const prepStartedAt = now();
          const relayConn = await connectRelayRoute();
          if (signal.aborted) {
            return { ok: false, error: 'Probe aborted' };
          }
          const prepElapsed = Math.max(0, now() - prepStartedAt);
          if (prepElapsed >= prepTimeoutMs) {
            return { ok: false, error: `Relay connect timed out (${prepElapsed}ms >= ${prepTimeoutMs}ms)` };
          }
          if (!relayConn.ok || !relayConn.url) {
            return { ok: false, error: relayConn.error || 'Relay tunnel connect failed' };
          }
          return { ok: true };
        },
        probe: async (cand, signal, timeoutMs) => {
          if (signal.aborted) {
            return { ok: false, latencyMs: 0, error: 'Probe aborted' };
          }
          const totalBudgetMs = timeoutMs ?? ROUTE_PROBE_DEFAULTS.singleProbeTimeoutMs;
          let targetUrl = cand.target;
          if (cand.kind === 'relay' && slot.config.relay?.instanceId) {
            const relayConn = await connectRelayRoute();
            if (signal.aborted) {
              return { ok: false, latencyMs: 0, error: 'Probe aborted' };
            }
            if (!relayConn.ok || !relayConn.url) {
              return {
                ok: false,
                latencyMs: 0,
                error: relayConn.error || 'Relay tunnel connect failed',
              };
            }
            targetUrl = relayConn.url;
          }
          const probeStartedAt = now();
          const normalizedTargetUrl =
            cand.kind === 'relay' ? targetUrl : normalizeEffectiveGatewayUrl(targetUrl);
          const res = await desktopApi.authenticateGateway!({
            url: normalizedTargetUrl,
            username: slot.config.username || '',
            probeOnly: true,
            timeoutMs: Math.max(1, totalBudgetMs),
          });
          if (signal.aborted) {
            return { ok: false, latencyMs: now() - probeStartedAt, error: 'Probe aborted' };
          }
          const latencyMs = typeof res.latency === 'number' ? res.latency : now() - probeStartedAt;
          if (!res.ok) {
            if (cand.kind === 'relay') cachedRelayTargetUrl = null;
            return { ok: false, latencyMs, error: res.message || 'Probe failed' };
          }
          if (cand.kind !== 'relay' && slot.config.installId && res.installId && res.installId !== slot.config.installId) {
            return { ok: false, latencyMs, error: 'Gateway installId mismatch' };
          }
          return { ok: true, latencyMs };
        },
      });

      const latestSlot = pool.getSlot(gatewayId);
      if (
        disposed ||
        !latestSlot ||
        latestSlot.config.enabled === false ||
        latestSlot.manualDisconnected ||
        !latestSlot.connected ||
        deps.isStreaming?.()
      ) {
        return false;
      }

      const winnerIsCurrent =
        activeKind === 'relay'
          ? arbResult.winner.kind === 'relay'
          : arbResult.winner.kind !== 'relay' && arbResult.winner.target === activeUrl;

      if (winnerIsCurrent || !arbResult.metrics) {
        monitor.recordReprobeOutcome({ switched: false, nowMs: now() });
        return false;
      }

      const currentProbe = (arbResult.allResults ?? []).find((r) =>
        activeKind === 'relay'
          ? r.candidate.kind === 'relay'
          : r.candidate.kind !== 'relay' && r.candidate.target === activeUrl,
      );
      const currentMetrics = currentProbe
        ? currentProbe.ok && currentProbe.metrics
          ? currentProbe.metrics
          : null
        : monitor.getRecentQualityMetrics();

      const canSwitch = shouldSwitchRoute({
        currentMetrics,
        candidateMetrics: arbResult.metrics,
        isStreaming: deps.isStreaming?.() ?? false,
        lastSwitchAtMs: monitor.getLastSwitchAtMs(),
        switchCooldownMs: ROUTE_PROBE_DEFAULTS.switchCooldownMs,
        nowMs: now(),
      });
      if (!canSwitch) {
        monitor.recordReprobeOutcome({ switched: false, nowMs: now() });
        return false;
      }

      const prevCached = getCachedRoute(gatewayId);
      setCachedRoute(gatewayId, {
        target: arbResult.winner.target,
        kind: arbResult.winner.kind,
        updatedAtMs: now(),
      });
      const connectedOk = await pool.connectGateway(gatewayId);
      if (!connectedOk) {
        if (prevCached) {
          setCachedRoute(gatewayId, prevCached);
        } else {
          invalidateRouteCache(gatewayId);
        }
        monitor.recordReprobeOutcome({ switched: false, nowMs: now() });
        return false;
      }
      monitor.recordReprobeOutcome({ switched: true, nowMs: now() });
      return true;
    } catch {
      // gate-degrade: 重测所有候选全失败时保持现有会话并进入退避冷却
      monitor.recordReprobeOutcome({ switched: false, nowMs: now() });
      return false;
    } finally {
      reprobeInFlight.delete(gatewayId);
    }
  }

  function dispose(): void {
    disposed = true;
    reprobeInFlight.clear();
    forcePopRefreshOnceByGatewayId.clear();
    routeSelectedAtByGatewayId.clear();
    directCooldownUntilByTarget.clear();
    lastGoodRouteByGatewayId.clear();
    healthMonitorByGatewayId.clear();
    activeRouteByGatewayId.clear();
    unsubHealth();
    unsubEvent();
    unsubServerReq();
    unsubInteractiveReq();
    unsubSocketClosed();
    pool.disconnectAll(true);
    sliceCache.clear();
    authoritativeSliceReceived.clear();
  }

  return {
    syncGateways,
    connectAll: () => pool.connectAll(),
    connectGateway: (gatewayId, wsUrlOverride, opts) =>
      opts?.allowDisplacedReclaim === true ? runWithManualReclaim(gatewayId, () => pool.connectGateway(gatewayId, wsUrlOverride)) : pool.connectGateway(gatewayId, wsUrlOverride),
    reconnectGateway: (gatewayId) => {
      const slot = pool.getSlot(gatewayId);
      const instanceId = slot?.config.relay?.instanceId;
      const desktopApi = deps.getDesktopApi();
      if (activeRouteByGatewayId.get(gatewayId)?.routeKind === 'relay') {
        const liveCheck = instanceId ? desktopApi?.relayIsTunnelConnected?.(instanceId) : undefined;
        if (slot?.manualDisconnected || liveCheck !== true) {
          forcePopRefreshOnceByGatewayId.add(gatewayId);
        }
      }
      return runWithManualReclaim(gatewayId, () => pool.reconnectGateway(gatewayId));
    },
    wakeSlot: async (gatewayId, reason) => {
      const slotBefore = pool.getSlot(gatewayId);
      const activeBefore = activeRouteByGatewayId.get(gatewayId);
      const policy = slotBefore?.config.routePolicy ?? 'auto';
      const activeUrl = slotBefore?.activeEndpointUrl || activeBefore?.url || '';
      if (
        slotBefore &&
        activeUrl &&
        ((policy === 'relay-only' && !isRelaySyntheticUrl(activeUrl)) ||
          (policy === 'direct-only' && isRelaySyntheticUrl(activeUrl)))
      ) {
        activeRouteByGatewayId.delete(gatewayId);
        invalidateRouteCache(gatewayId);
        pool.disconnectGateway(gatewayId, false);
      }
      const isNetworkChange = Boolean(reason && NETWORK_CHANGE_REASONS.has(reason));
      if (isNetworkChange) {
        invalidateRouteCache(gatewayId);
        clearGatewayCooldownsAndTracking(gatewayId);
        healthMonitorByGatewayId.get(gatewayId)?.onNetworkChange();
      }
      const wakeResult =
        reason === 'manual-retry'
          ? await runWithManualReclaim(gatewayId, () => pool.wakeSlot(gatewayId, reason))
          : await pool.wakeSlot(gatewayId, reason);
      if (isNetworkChange && wakeResult === 'alive' && !deps.isStreaming?.()) {
        const slot = pool.getSlot(gatewayId);
        if (slot && buildCandidateSetForAuth(slot.config).length > 1) {
          void reprobeGateway(gatewayId);
        }
      }
      return wakeResult;
    },
    markNetworkOffline: () => pool.markNetworkOffline(),
    recordGatewayRestartCompleted: (gatewayId) => pool.recordGatewayRestartCompleted(gatewayId),
    invalidateRouteCache,
    reprobeGateway,
    disconnectGateway: (gatewayId, manual = true) => pool.disconnectGateway(gatewayId, manual),
    disconnectAll(manual = true) { activeRouteByGatewayId.clear(); pool.disconnectAll(manual); },
    setSlotSlice,
    mutateSlotSlice,
    seedSlotSliceIfEmpty,
    hasAuthoritativeSlice: (gatewayId) => authoritativeSliceReceived.has(gatewayId),
    getSliceVersion: () => sliceVersion,
    getClient,
    getSlot,
    getHealthSummary: () => pool.getHealthSummary(),
    buildAggregatedView,
    dispose,
  };
}
