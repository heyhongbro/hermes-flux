/**
 * Multi-gateway capability negotiation, scoping, write-fencing, and unified cache invalidation
 * (packages/core/src/gateway/capabilities.ts)
 *
 * 【设计意图 (Why)】
 *   多网关场景下同时接入 v0.22.5 / v1.0.7 / v1.1.2 / main 以及直连/中继多通道，
 *   必须以 `(gatewayId, clientInstanceId, socketGeneration, profile, transportKind)`
 *   隔离协商态，并在版本降级、重启、重连、身份变更或通道切换时立即同步清空正负缓存。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / React / Electron 依赖；
 *   - 严禁将 `gateway.ready.reply_surface` 误绑定为 `reply_to` 字段能力；
 *   - 严禁对写方法发起探测，严禁因业务 404 / Relay 403-502 / 401 / 超时写入负缓存。
 */

import { isLoopbackGatewayUrl } from '../fs/fileTreeService.js';
import { isRelaySyntheticUrl } from '../relay/origin.js';
import type { GatewayVersionSource } from '../pal/IPlatformBridge.js';
import type { GatewayRouteKind } from './types.js';

export type CapabilityState = 'supported' | 'unsupported' | 'unknown';

export type FsRenameCapabilityState = 'supported' | 'denied' | 'pending' | 'legacy' | 'unknown';

export type TransportKind = 'direct-loopback' | 'direct-remote' | 'relay';

export type CapabilityId =
  | 'inlineHeartbeat'
  | 'foldedHello'
  | 'replayPaging'
  | 'changeEvents'
  | 'automaticTurns'
  | 'fsRename'
  | 'configUnset'
  | 'promptSubmitReplyTo'
  | 'promptReplaceQueuedReplyTo'
  | 'promptCancelBatch'
  | 'promptSendQueuedNext'
  | 'providerAuthHealth'
  | 'fileVersionRollback'
  | 'pendingMemoryReview'
  | 'approvalRuleSave'
  | 'safePausedCronDraft'
  | 'sharedProjectAgents'
  | 'groupWorkspace'
  | 'stagedFileUpload'
  | 'recheckDetachedHold'
  | 'nativePkce'
  | 'pluginWs'
  | 'skillsManage'
  | 'skillsRevoked'
  | 'profileImport';

export type CapabilityInvalidationReason =
  | 'ws-reconnect'
  | 'gateway-restart'
  | 'version-change'
  | 'install-id-change'
  | 'transport-switch'
  | 'replay-epoch-change'
  | 'client-rebind'
  | 'auth-loss'
  | 'manual';

export interface CapabilityWriteFence {
  readonly gatewayId: string;
  readonly clientInstanceId: string;
  readonly socketGeneration: number;
  readonly profile: string;
  readonly transportKind: TransportKind;
  readonly invalidationVersion: number;
  readonly statusSeq?: number;
}

export interface ProfileScopedCapabilities {
  readonly fsRename: FsRenameCapabilityState;
  readonly configUnsetPaths: readonly string[] | null;
  readonly statusVerified: boolean;
}

export interface GatewayCapabilityProfile {
  readonly gatewayId: string;
  readonly clientInstanceId: string;
  readonly socketGeneration: number;
  readonly invalidationVersion: number;
  readonly transportKind: TransportKind;
  readonly rawVersion: string | null;
  readonly versionSource: GatewayVersionSource;
  readonly installId: string | null;
  readonly replayEpoch: string | null;
  readonly sessionAuthority: boolean;
  readonly statusVerified: boolean;
  readonly auth: {
    readonly required: boolean;
    readonly supportsPasswordBasic: boolean;
    readonly supportsNativePkce: boolean;
    readonly supportsPrivateLaunchToken: boolean;
    readonly authProviders: readonly string[];
    readonly authFlows: readonly string[];
  };
  readonly transport: {
    readonly inlineHeartbeat: boolean;
    readonly foldedHello: CapabilityState;
    readonly replayPaging: boolean;
    readonly changeEvents: boolean;
    readonly automaticTurns: boolean;
    readonly replySurface: boolean;
    readonly hudOrigin: boolean;
    readonly relayAllowsNativeAuth: boolean;
    readonly relayAllowsPluginWs: boolean;
  };
  readonly rpcFields: {
    readonly promptSubmitReplyTo: CapabilityState;
    readonly promptReplaceQueuedReplyTo: CapabilityState;
    readonly promptCancelBatch: CapabilityState;
    readonly promptSendQueuedNext: CapabilityState;
    readonly promptSubmitAutomatic: boolean;
  };
  readonly features: {
    readonly providerAuthHealth: CapabilityState;
    readonly fileVersionRollback: CapabilityState;
    readonly pendingMemoryReview: CapabilityState;
    readonly approvalRuleSave: CapabilityState;
    readonly safePausedCronDraft: CapabilityState;
    readonly sharedProjectAgents: CapabilityState;
    readonly groupWorkspace: CapabilityState;
    readonly stagedFileUpload: CapabilityState;
    readonly recheckDetachedHold: CapabilityState;
    readonly profileImport: CapabilityState;
  };
  readonly byProfile: Readonly<Record<string, ProfileScopedCapabilities>>;
  readonly negativeCache: Readonly<Record<string, string>>;
}

export interface GatewayStatusCapabilityInput {
  readonly rawVersion?: string | null;
  readonly versionSource?: GatewayVersionSource;
  readonly installId?: string | null;
  readonly authRequired?: boolean;
  readonly authProviders?: readonly string[];
  readonly authFlows?: readonly string[];
  readonly privateLaunch?: boolean;
  readonly launchLink?: boolean;
  readonly verified?: boolean;
  readonly fsRename?: boolean;
  readonly fsRenamePending?: boolean;
  readonly configUnset?: readonly string[];
  readonly profileImport?: boolean;
  readonly profile?: string;
  readonly transportKind?: TransportKind;
  readonly clientInstanceId?: string;
  readonly socketGeneration?: number;
  readonly statusSeq?: number;
}

export interface GatewayReadyCapabilityInput {
  readonly replayEpoch?: string | null;
  readonly sessionAuthority?: boolean | null;
  readonly heartbeat?: boolean | null;
  readonly changeEvents?: boolean | null;
  readonly resumedHandshake?: boolean | null;
  readonly replayPaging?: boolean | null;
  readonly replySurface?: boolean | null;
  readonly hudOrigin?: boolean | null;
  readonly automaticTurns?: boolean | null;
  readonly clientInstanceId?: string;
  readonly socketGeneration?: number;
}

export interface CapabilityProbeErrorInput {
  readonly status?: number;
  readonly rpcCode?: number;
  readonly message?: string;
  readonly detail?: string;
  readonly code?: string;
  readonly source?: 'gateway' | 'relay';
  readonly isCollectionRoute?: boolean;
  readonly resourceNotFound?: boolean;
  readonly timeout?: boolean;
  readonly fieldName?: string;
}

export interface CapabilityProbeUpdate {
  readonly capability: CapabilityId;
  readonly ok: boolean;
  readonly error?: CapabilityProbeErrorInput;
  readonly fsRenameState?: FsRenameCapabilityState;
  readonly configUnsetPaths?: readonly string[] | null;
  readonly probeMethod?: string;
  readonly probeHttpMethod?: string;
}

export interface GatewayCapabilityStore {
  getProfile(gatewayId: string): GatewayCapabilityProfile;
  getProfileCapabilities(gatewayId: string, profile?: string): ProfileScopedCapabilities;
  getInvalidationVersion(gatewayId: string): number;
  allocateStatusRequestSeq(gatewayId: string, profile?: string): number;
  getLatestAppliedStatusSeq(gatewayId: string, profile?: string): number;
  captureWriteFence(gatewayId: string, profile?: string): CapabilityWriteFence;
  isFenceValid(fence: CapabilityWriteFence): boolean;
  invalidateGateway(
    gatewayId: string,
    reason: CapabilityInvalidationReason,
    nextContext?: {
      readonly clientInstanceId?: string;
      readonly socketGeneration?: number;
      readonly transportKind?: TransportKind;
      readonly rawVersion?: string | null;
      readonly installId?: string | null;
      readonly replayEpoch?: string | null;
    },
  ): GatewayCapabilityProfile;
  applyStatusSnapshot(
    gatewayId: string,
    snapshot: GatewayStatusCapabilityInput,
    fence?: CapabilityWriteFence,
  ): GatewayCapabilityProfile;
  applyGatewayReady(
    gatewayId: string,
    ready: GatewayReadyCapabilityInput,
    fence?: CapabilityWriteFence,
  ): GatewayCapabilityProfile;
  recordProbeResult(fence: CapabilityWriteFence, update: CapabilityProbeUpdate): boolean;
  recordGatewayRestartCompleted(gatewayId: string): GatewayCapabilityProfile;
  removeGateway(gatewayId: string): void;
}

const DEFAULT_PROFILE_CAPABILITIES: ProfileScopedCapabilities = Object.freeze({
  fsRename: 'unknown',
  configUnsetPaths: null,
  statusVerified: false,
});

const SEMVER_RE =
  /^[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const READ_ONLY_RPC_METHODS = new Set([
  'ping',
  'gateway.capabilities',
  'client.hello',
  'client.capabilities',
  'agents.list',
  'approval.pending',
  'billing.state',
  'billing.charge_status',
  'bot_delivery.list',
  'command.resolve',
  'commands.catalog',
  'complete.path',
  'complete.slash',
  'config.get',
  'config.show',
  'connectors.accounts',
  'connectors.catalog',
  'connectors.list',
  'connectors.operation.status',
  'connectors.policy.get',
  'connectors.tools',
  'cron.status',
  'delegation.status',
  'display.status',
  'display.thumbnail',
  'free_tier.status',
  'groups.capabilities',
  'groups.list',
  'groups.list_all',
  'groups.log',
  'groups.replica_state',
  'groups.state',
  'handoff.state',
  'i18n.catalog',
  'i18n.languages',
  'inbox.list',
  'insights.get',
  'learning.detail',
  'learning.frames',
  'machine.facts',
  'mcp.catalog',
  'mcp.servers.list',
  'mcp.servers.status',
  'model.options',
  'onboarding.state',
  'pet.cells',
  'pet.gallery',
  'pet.generate.status',
  'pet.info',
  'pet.info.meta',
  'pet.thumb',
  'plugins.catalog.lookup',
  'plugins.list',
  'process.list',
  'profiles.describe',
  'profiles.get_asset',
  'profiles.list',
  'project.facts',
  'projects.discover_repos',
  'projects.for_cwd',
  'projects.get',
  'projects.list',
  'projects.project_sessions',
  'projects.tree',
  'prompt.history.list',
  'prompt.receipt',
  'provider.auth.status',
  'rollback.diff',
  'rollback.file_history',
  'session.events.since',
  'session.history',
  'session.info',
  'session.list',
  'session.state',
  'sessions.list',
  'sessions.list_all',
  'skin.get',
  'skills.list',
  'subagent.list',
  'subagent.logs',
]);

const READ_ONLY_HTTP_ROUTES = new Set([
  '/api/status',
  '/api/skills',
  '/api/skills/hub/search',
  '/api/fs/list',
  '/api/files',
  '/api/actions/gateway-restart/status',
  '/api/providers',
  '/api/profiles',
  '/api/version',
  '/health',
  '/status',
]);

const READ_ONLY_HTTP_ROUTE_PATTERNS = [
  /^\/api\/cron\/jobs\/paused\/[a-z0-9_-]+$/i,
] as const;

const NON_CAPABILITY_HTTP_STATUSES = new Set([401, 403, 408, 429, 500, 502, 503, 504]);

const PYDANTIC_UNKNOWN_FIELD_RE =
  /extra inputs? are not permitted|extra_forbidden|unexpected keyword argument|unknown (?:field|parameter|argument|input)|unrecognized (?:field|parameter|argument)/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 解析网关地址与路由类型对应的物理传输通道。 */
export function resolveTransportKind(url: string, routeKind?: GatewayRouteKind): TransportKind {
  if (routeKind === 'relay' || isRelaySyntheticUrl(url)) {
    return 'relay';
  }
  if (isLoopbackGatewayUrl(url)) {
    return 'direct-loopback';
  }
  return 'direct-remote';
}

function compareSemverPrerelease(a: string | undefined, b: string | undefined): -1 | 0 | 1 {
  if (!a && !b) return 0;
  if (a && !b) return -1;
  if (!a && b) return 1;
  const partsA = a!.split('.');
  const partsB = b!.split('.');
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const pa = partsA[i];
    const pb = partsB[i];
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    if (pa === pb) continue;
    const aNum = /^\d+$/.test(pa);
    const bNum = /^\d+$/.test(pb);
    if (aNum && bNum) {
      const na = Number.parseInt(pa, 10);
      const nb = Number.parseInt(pb, 10);
      if (na !== nb) return na < nb ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else {
      return pa < pb ? -1 : 1;
    }
  }
  return 0;
}

/** 比较两个语义版本号（含 SemVer 2.0 预发布优先级），任一无法解析时返回 `null`。 */
export function compareGatewaySemver(
  a: string | null | undefined,
  b: string | null | undefined,
): -1 | 0 | 1 | null {
  if (!a || !b) return null;
  const ma = SEMVER_RE.exec(a.trim());
  const mb = SEMVER_RE.exec(b.trim());
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i += 1) {
    const na = Number.parseInt(ma[i]!, 10);
    const nb = Number.parseInt(mb[i]!, 10);
    if (na !== nb) return na < nb ? -1 : 1;
  }
  return compareSemverPrerelease(ma[4], mb[4]);
}

/**
 * 负缓存准入守卫：
 * 非能力型 HTTP 失败（401/403/408/429/500/502/503/504、Relay 代理、超时、业务资源 404）
 * 拥有最高排除优先级；仅在确认端点/方法/未知额外字段未实现时才允许写入负缓存。
 */
export function isNegativeCacheEligibleError(error: CapabilityProbeErrorInput | undefined): boolean {
  if (!error) return false;
  if (error.source === 'relay' || error.timeout === true || error.resourceNotFound === true) {
    return false;
  }
  const text = `${error.message ?? ''} ${error.detail ?? ''} ${error.code ?? ''}`;
  if (/upstream redirect blocked|relay sidecar|relay proxy/i.test(text)) {
    return false;
  }
  if (typeof error.status === 'number' && NON_CAPABILITY_HTTP_STATUSES.has(error.status)) {
    return false;
  }
  if (error.rpcCode === -32601) {
    return true;
  }
  if (error.rpcCode === 4000 || error.rpcCode === 4001) {
    if (!error.fieldName) return false;
    const field = error.fieldName.trim();
    if (!field || !PYDANTIC_UNKNOWN_FIELD_RE.test(text)) return false;
    const boundaryRe = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(field)}(?:$|[^a-z0-9_])`, 'i');
    return boundaryRe.test(text);
  }
  if (error.status === 501) {
    return true;
  }
  if ((error.status === 404 || error.status === 405) && error.isCollectionRoute === true) {
    return true;
  }
  return false;
}

/** 只读探测守卫：基于显式正向白名单放行已知安全只读 RPC 与 GET/HEAD 路由，未知及写方法默认拒绝。 */
export function isReadOnlyProbeMethodAllowed(methodOrPath: string, httpMethod?: string): boolean {
  const target = methodOrPath.trim();
  if (!target) return false;
  if (httpMethod !== undefined) {
    const verb = httpMethod.trim().toUpperCase();
    if (verb !== 'GET' && verb !== 'HEAD') return false;
    const cleanPath = target.split('?')[0]?.trim().toLowerCase() ?? '';
    return (
      READ_ONLY_HTTP_ROUTES.has(cleanPath) ||
      READ_ONLY_HTTP_ROUTE_PATTERNS.some((re) => re.test(cleanPath))
    );
  }
  if (target.startsWith('/')) {
    return false;
  }
  return READ_ONLY_RPC_METHODS.has(target.toLowerCase());
}

function normalizeProfileKey(profile?: string): string {
  const trimmed = typeof profile === 'string' ? profile.trim() : '';
  return trimmed || 'default';
}

function createEmptyCapabilityProfile(
  gatewayId: string,
  context?: {
    clientInstanceId?: string;
    socketGeneration?: number;
    invalidationVersion?: number;
    transportKind?: TransportKind;
    rawVersion?: string | null;
    versionSource?: GatewayVersionSource;
    installId?: string | null;
    replayEpoch?: string | null;
  },
): GatewayCapabilityProfile {
  const transportKind = context?.transportKind ?? 'direct-remote';
  const isRelay = transportKind === 'relay';
  return {
    gatewayId,
    clientInstanceId: context?.clientInstanceId ?? 'init',
    socketGeneration: context?.socketGeneration ?? 0,
    invalidationVersion: context?.invalidationVersion ?? 0,
    transportKind,
    rawVersion: context?.rawVersion ?? null,
    versionSource: context?.versionSource ?? 'fallback',
    installId: context?.installId ?? null,
    replayEpoch: context?.replayEpoch ?? null,
    sessionAuthority: false,
    statusVerified: false,
    auth: {
      required: false,
      supportsPasswordBasic: false,
      supportsNativePkce: false,
      supportsPrivateLaunchToken: transportKind === 'direct-loopback',
      authProviders: [],
      authFlows: [],
    },
    transport: {
      inlineHeartbeat: false,
      foldedHello: 'unknown',
      replayPaging: false,
      changeEvents: false,
      automaticTurns: false,
      replySurface: false,
      hudOrigin: false,
      relayAllowsNativeAuth: !isRelay,
      relayAllowsPluginWs: !isRelay,
    },
    rpcFields: {
      promptSubmitReplyTo: 'unknown',
      promptReplaceQueuedReplyTo: 'unknown',
      promptCancelBatch: 'unknown',
      promptSendQueuedNext: 'unknown',
      promptSubmitAutomatic: false,
    },
    features: {
      providerAuthHealth: 'unknown',
      fileVersionRollback: 'unknown',
      pendingMemoryReview: 'unknown',
      approvalRuleSave: 'unknown',
      safePausedCronDraft: 'unknown',
      sharedProjectAgents: 'unknown',
      groupWorkspace: 'unknown',
      stagedFileUpload: 'unknown',
      recheckDetachedHold: 'unknown',
      profileImport: 'unknown',
    },
    byProfile: {},
    negativeCache: {},
  };
}

function deriveVersionBaselineState(
  rawVersion: string | null,
  minVersion: string,
  current: CapabilityState,
  negativelyCached: boolean,
): CapabilityState {
  if (negativelyCached) return 'unsupported';
  if (current === 'supported' || current === 'unsupported') return current;
  const cmp = compareGatewaySemver(rawVersion, minVersion);
  if (cmp === null) return 'unknown';
  return cmp >= 0 ? 'supported' : 'unsupported';
}

function resolveProfileFsRenameState(
  snapshot: GatewayStatusCapabilityInput,
  rawVersion: string | null,
  prev: FsRenameCapabilityState,
): FsRenameCapabilityState {
  if (snapshot.verified === false) {
    return 'unknown';
  }
  if (snapshot.verified !== true) {
    if (
      prev === 'legacy' &&
      snapshot.rawVersion !== undefined &&
      snapshot.fsRename === undefined &&
      snapshot.fsRenamePending !== true &&
      compareGatewaySemver(rawVersion, '1.0.7') === null
    ) {
      return 'unknown';
    }
    return prev === 'unknown' ? 'unknown' : prev;
  }
  if (snapshot.fsRenamePending === true) return 'pending';
  if (snapshot.fsRename === true) return 'supported';
  if (snapshot.fsRename === false) return 'denied';
  // 必须同时具备已核验状态与明确旧版语义版本号 (< 1.0.7，如 0.22.5) 才授权 legacy；缺版本、'dev' 或非法 semver 一律保持 unknown
  const cmp107 = compareGatewaySemver(rawVersion, '1.0.7');
  if (cmp107 !== null && cmp107 < 0) {
    return 'legacy';
  }
  return 'unknown';
}

function applyCapabilityStateToProfile(
  profile: GatewayCapabilityProfile,
  capability: CapabilityId,
  nextState: CapabilityState,
  negativeReason: string | null,
): GatewayCapabilityProfile {
  const nextNegative: Record<string, string> = { ...profile.negativeCache };
  if (negativeReason) {
    nextNegative[capability] = negativeReason;
  } else {
    delete nextNegative[capability];
  }

  switch (capability) {
    case 'foldedHello':
      return {
        ...profile,
        transport: { ...profile.transport, foldedHello: nextState },
        negativeCache: nextNegative,
      };
    case 'promptSubmitReplyTo':
      return {
        ...profile,
        rpcFields: { ...profile.rpcFields, promptSubmitReplyTo: nextState },
        negativeCache: nextNegative,
      };
    case 'promptReplaceQueuedReplyTo':
      return {
        ...profile,
        rpcFields: { ...profile.rpcFields, promptReplaceQueuedReplyTo: nextState },
        negativeCache: nextNegative,
      };
    case 'promptCancelBatch':
      return {
        ...profile,
        rpcFields: { ...profile.rpcFields, promptCancelBatch: nextState },
        negativeCache: nextNegative,
      };
    case 'promptSendQueuedNext':
      return {
        ...profile,
        rpcFields: { ...profile.rpcFields, promptSendQueuedNext: nextState },
        negativeCache: nextNegative,
      };
    case 'providerAuthHealth':
    case 'fileVersionRollback':
    case 'pendingMemoryReview':
    case 'approvalRuleSave':
    case 'safePausedCronDraft':
    case 'sharedProjectAgents':
    case 'groupWorkspace':
    case 'stagedFileUpload':
    case 'recheckDetachedHold':
    case 'profileImport':
      return {
        ...profile,
        features: { ...profile.features, [capability]: nextState },
        negativeCache: nextNegative,
      };
    default:
      return { ...profile, negativeCache: nextNegative };
  }
}

export function createGatewayCapabilityStore(): GatewayCapabilityStore {
  const profiles = new Map<string, GatewayCapabilityProfile>();
  const invalidationVersions = new Map<string, number>();
  const latestAppliedStatusSeq = new Map<string, number>();
  const gatewayMinStatusSeq = new Map<string, number>();
  let nextInvalidationVersion = 1;
  let nextStatusSeq = 1;

  const statusSeqKey = (gatewayId: string, profile?: string): string =>
    `${gatewayId}::${normalizeProfileKey(profile)}`;

  const advanceGatewayStatusFloor = (gatewayId: string, floorOverride?: number): void => {
    const floor = floorOverride !== undefined ? floorOverride : nextStatusSeq++;
    gatewayMinStatusSeq.set(gatewayId, floor);
    const prefix = `${gatewayId}::`;
    for (const key of latestAppliedStatusSeq.keys()) {
      if (key.startsWith(prefix)) {
        latestAppliedStatusSeq.delete(key);
      }
    }
  };

  const ensure = (gatewayId: string): GatewayCapabilityProfile => {
    let existing = profiles.get(gatewayId);
    if (!existing) {
      const invVer = invalidationVersions.get(gatewayId) ?? nextInvalidationVersion++;
      invalidationVersions.set(gatewayId, invVer);
      existing = createEmptyCapabilityProfile(gatewayId, { invalidationVersion: invVer });
      profiles.set(gatewayId, existing);
    }
    return existing;
  };

  const invalidateGatewayInternal = (
    gatewayId: string,
    _reason: CapabilityInvalidationReason,
    nextContext?: {
      readonly clientInstanceId?: string;
      readonly socketGeneration?: number;
      readonly transportKind?: TransportKind;
      readonly rawVersion?: string | null;
      readonly installId?: string | null;
      readonly replayEpoch?: string | null;
    },
    floorOverride?: number,
  ): GatewayCapabilityProfile => {
    const prev = profiles.get(gatewayId);
    const nextInvVer = nextInvalidationVersion++;
    invalidationVersions.set(gatewayId, nextInvVer);
    advanceGatewayStatusFloor(gatewayId, floorOverride);
    const fresh = createEmptyCapabilityProfile(gatewayId, {
      clientInstanceId: nextContext?.clientInstanceId ?? prev?.clientInstanceId ?? 'init',
      socketGeneration: nextContext?.socketGeneration ?? prev?.socketGeneration ?? 0,
      invalidationVersion: nextInvVer,
      transportKind: nextContext?.transportKind ?? prev?.transportKind ?? 'direct-remote',
      rawVersion: nextContext?.rawVersion !== undefined ? nextContext.rawVersion : null,
      installId: nextContext?.installId !== undefined ? nextContext.installId : null,
      replayEpoch: nextContext?.replayEpoch !== undefined ? nextContext.replayEpoch : null,
    });
    profiles.set(gatewayId, fresh);
    return fresh;
  };

  const invalidateGateway: GatewayCapabilityStore['invalidateGateway'] = (
    gatewayId,
    reason,
    nextContext,
  ) => invalidateGatewayInternal(gatewayId, reason, nextContext);

  const isFenceValid = (fence: CapabilityWriteFence): boolean => {
    const current = profiles.get(fence.gatewayId);
    if (!current) return false;
    return (
      current.invalidationVersion === fence.invalidationVersion &&
      current.clientInstanceId === fence.clientInstanceId &&
      current.socketGeneration === fence.socketGeneration &&
      current.transportKind === fence.transportKind
    );
  };

  const getLatestAppliedStatusSeq = (gatewayId: string, profile?: string): number =>
    Math.max(
      gatewayMinStatusSeq.get(gatewayId) ?? 0,
      latestAppliedStatusSeq.get(statusSeqKey(gatewayId, profile)) ?? 0,
    );

  return {
    getProfile: (gatewayId) => ensure(gatewayId),

    getProfileCapabilities: (gatewayId, profile) => {
      const current = ensure(gatewayId);
      const key = normalizeProfileKey(profile);
      return current.byProfile[key] ?? DEFAULT_PROFILE_CAPABILITIES;
    },

    getInvalidationVersion: (gatewayId) => ensure(gatewayId).invalidationVersion,

    allocateStatusRequestSeq: () => nextStatusSeq++,

    getLatestAppliedStatusSeq,

    captureWriteFence: (gatewayId, profile) => {
      const current = ensure(gatewayId);
      return {
        gatewayId,
        clientInstanceId: current.clientInstanceId,
        socketGeneration: current.socketGeneration,
        profile: normalizeProfileKey(profile),
        transportKind: current.transportKind,
        invalidationVersion: current.invalidationVersion,
      };
    },

    isFenceValid,
    invalidateGateway,

    applyStatusSnapshot: (gatewayId, snapshot, fence) => {
      if (fence && !isFenceValid(fence)) {
        return ensure(gatewayId);
      }
      const reqSeq = snapshot.statusSeq ?? fence?.statusSeq;
      if (typeof reqSeq === 'number' && reqSeq < getLatestAppliedStatusSeq(gatewayId, snapshot.profile)) {
        return ensure(gatewayId);
      }
      let current = ensure(gatewayId);
      const nextTransport = snapshot.transportKind ?? current.transportKind;
      const nextClientInstanceId = snapshot.clientInstanceId ?? current.clientInstanceId;
      const nextSocketGen = snapshot.socketGeneration ?? current.socketGeneration;
      const nextRawVersion =
        snapshot.rawVersion !== undefined ? snapshot.rawVersion : current.rawVersion;
      const nextInstallId =
        snapshot.installId !== undefined ? snapshot.installId : current.installId;

      const versionCleared = Boolean(current.rawVersion && snapshot.rawVersion === null);
      const versionChanged = Boolean(
        (current.rawVersion && nextRawVersion && current.rawVersion !== nextRawVersion) ||
          versionCleared,
      );
      const installChanged = Boolean(
        current.installId && nextInstallId && current.installId !== nextInstallId,
      );
      const transportChanged = current.transportKind !== nextTransport;
      const clientOrSocketChanged =
        current.clientInstanceId !== nextClientInstanceId ||
        current.socketGeneration !== nextSocketGen;
      const explicitAuthLoss = snapshot.verified === false && current.statusVerified;

      if (versionChanged || installChanged || transportChanged || clientOrSocketChanged || explicitAuthLoss) {
        current = invalidateGatewayInternal(
          gatewayId,
          versionChanged
            ? 'version-change'
            : installChanged
              ? 'install-id-change'
              : transportChanged
                ? 'transport-switch'
                : explicitAuthLoss
                  ? 'auth-loss'
                  : 'client-rebind',
          {
            clientInstanceId: nextClientInstanceId,
            socketGeneration: nextSocketGen,
            transportKind: nextTransport,
            rawVersion: nextRawVersion,
            installId: nextInstallId,
          },
          typeof reqSeq === 'number' ? reqSeq : undefined,
        );
      }

      const profileKey = normalizeProfileKey(snapshot.profile);
      const prevProfileCaps = current.byProfile[profileKey] ?? DEFAULT_PROFILE_CAPABILITIES;
      const fsRename = resolveProfileFsRenameState(snapshot, nextRawVersion, prevProfileCaps.fsRename);
      const configUnsetPaths =
        snapshot.verified === false
          ? null
          : snapshot.verified === true
            ? snapshot.configUnset !== undefined
              ? [...snapshot.configUnset]
              : null
            : prevProfileCaps.configUnsetPaths;
      const nextProfileCaps: ProfileScopedCapabilities = {
        fsRename,
        configUnsetPaths,
        statusVerified:
          snapshot.verified === false
            ? false
            : snapshot.verified === true || prevProfileCaps.statusVerified,
      };

      const authRequired =
        snapshot.authRequired !== undefined ? snapshot.authRequired : current.auth.required;
      const authProviders = snapshot.authProviders
        ? [...snapshot.authProviders]
        : current.auth.authProviders;
      const authFlows = snapshot.authFlows ? [...snapshot.authFlows] : current.auth.authFlows;
      const isRelay = nextTransport === 'relay';

      const nextProfileImport: CapabilityState =
        snapshot.verified === false
          ? 'unknown'
          : snapshot.verified === true && snapshot.profileImport === true
            ? 'supported'
            : current.features.profileImport;

      const updated: GatewayCapabilityProfile = {
        ...current,
        clientInstanceId: nextClientInstanceId,
        socketGeneration: nextSocketGen,
        transportKind: nextTransport,
        rawVersion: nextRawVersion,
        versionSource: snapshot.versionSource ?? (nextRawVersion ? 'status' : current.versionSource),
        installId: nextInstallId,
        statusVerified:
          snapshot.verified === false
            ? false
            : snapshot.verified === true || current.statusVerified,
        auth: {
          required: authRequired,
          supportsPasswordBasic:
            authRequired && (authProviders.length === 0 || authProviders.includes('basic')),
          supportsNativePkce: authRequired && authFlows.includes('native_pkce'),
          supportsPrivateLaunchToken:
            !authRequired &&
            (nextTransport === 'direct-loopback' ||
              snapshot.privateLaunch === true ||
              snapshot.launchLink === true),
          authProviders,
          authFlows,
        },
        transport: {
          ...current.transport,
          relayAllowsNativeAuth: !isRelay,
          relayAllowsPluginWs: !isRelay,
        },
        rpcFields: {
          ...current.rpcFields,
          promptSubmitReplyTo: deriveVersionBaselineState(
            nextRawVersion,
            '1.1.0',
            current.rpcFields.promptSubmitReplyTo,
            Boolean(current.negativeCache.promptSubmitReplyTo),
          ),
          promptReplaceQueuedReplyTo: deriveVersionBaselineState(
            nextRawVersion,
            '1.1.0',
            current.rpcFields.promptReplaceQueuedReplyTo,
            Boolean(current.negativeCache.promptReplaceQueuedReplyTo),
          ),
          promptCancelBatch: deriveVersionBaselineState(
            nextRawVersion,
            '1.1.0',
            current.rpcFields.promptCancelBatch,
            Boolean(current.negativeCache.promptCancelBatch),
          ),
        },
        features: {
          ...current.features,
          profileImport: nextProfileImport,
        },
        byProfile: {
          ...current.byProfile,
          [profileKey]: nextProfileCaps,
        },
      };
      profiles.set(gatewayId, updated);
      if (typeof reqSeq === 'number') {
        latestAppliedStatusSeq.set(statusSeqKey(gatewayId, snapshot.profile), reqSeq);
      }
      return updated;
    },

    applyGatewayReady: (gatewayId, ready, fence) => {
      if (fence && !isFenceValid(fence)) {
        return ensure(gatewayId);
      }
      let current = ensure(gatewayId);
      const nextEpoch = ready.replayEpoch ?? current.replayEpoch;
      const nextClientInstanceId = ready.clientInstanceId ?? current.clientInstanceId;
      const nextSocketGen = ready.socketGeneration ?? current.socketGeneration;

      const epochChanged = Boolean(
        current.replayEpoch && nextEpoch && current.replayEpoch !== nextEpoch,
      );
      const clientChanged =
        current.clientInstanceId !== 'init' &&
        current.clientInstanceId !== nextClientInstanceId;
      const socketReconnected =
        current.socketGeneration > 0 && current.socketGeneration !== nextSocketGen;
      if (epochChanged || clientChanged || socketReconnected) {
        current = invalidateGateway(
          gatewayId,
          epochChanged ? 'replay-epoch-change' : socketReconnected ? 'ws-reconnect' : 'client-rebind',
          {
            clientInstanceId: nextClientInstanceId,
            socketGeneration: nextSocketGen,
            transportKind: current.transportKind,
            rawVersion: current.rawVersion,
            installId: current.installId,
            replayEpoch: nextEpoch,
          },
        );
      }

      const foldedHello: CapabilityState =
        ready.resumedHandshake === true
          ? 'supported'
          : ready.resumedHandshake === false
            ? 'unsupported'
            : current.transport.foldedHello;
      const automaticTurns = ready.automaticTurns === true;

      const updated: GatewayCapabilityProfile = {
        ...current,
        clientInstanceId: nextClientInstanceId,
        socketGeneration: nextSocketGen,
        replayEpoch: nextEpoch,
        sessionAuthority: ready.sessionAuthority === true,
        transport: {
          ...current.transport,
          inlineHeartbeat: ready.heartbeat === true,
          changeEvents: ready.changeEvents === true,
          foldedHello,
          replayPaging: ready.replayPaging === true,
          replySurface: ready.replySurface === true,
          hudOrigin: ready.hudOrigin === true,
          automaticTurns,
        },
        rpcFields: {
          ...current.rpcFields,
          promptSubmitAutomatic: automaticTurns,
        },
      };
      profiles.set(gatewayId, updated);
      return updated;
    },

    recordProbeResult: (fence, update) => {
      if (!isFenceValid(fence)) {
        return false;
      }
      if (
        update.probeMethod &&
        !isReadOnlyProbeMethodAllowed(update.probeMethod, update.probeHttpMethod)
      ) {
        return false;
      }
      const current = ensure(fence.gatewayId);
      const profileKey = normalizeProfileKey(fence.profile);

      if (update.capability === 'fsRename') {
        const prevProfileCaps = current.byProfile[profileKey] ?? DEFAULT_PROFILE_CAPABILITIES;
        let nextFsRename = prevProfileCaps.fsRename;
        if (update.ok) {
          nextFsRename = update.fsRenameState ?? 'supported';
        } else if (update.error?.status === 501) {
          nextFsRename = 'denied';
        } else if (update.fsRenameState) {
          nextFsRename = update.fsRenameState;
        } else {
          return true;
        }
        const nextNegative: Record<string, string> = { ...current.negativeCache };
        if (nextFsRename === 'supported') delete nextNegative.fsRename;
        profiles.set(fence.gatewayId, {
          ...current,
          byProfile: {
            ...current.byProfile,
            [profileKey]: {
              ...prevProfileCaps,
              fsRename: nextFsRename,
            },
          },
          negativeCache: nextNegative,
        });
        return true;
      }

      if (update.ok) {
        const updated = applyCapabilityStateToProfile(current, update.capability, 'supported', null);
        profiles.set(fence.gatewayId, updated);
        return true;
      }

      if (!isNegativeCacheEligibleError(update.error)) {
        return true;
      }

      const reason =
        update.error?.detail ||
        update.error?.message ||
        (update.error?.rpcCode !== undefined
          ? `RPC ${update.error.rpcCode}`
          : update.error?.status !== undefined
            ? `HTTP ${update.error.status}`
            : 'unsupported');
      const updated = applyCapabilityStateToProfile(current, update.capability, 'unsupported', reason);
      profiles.set(fence.gatewayId, updated);
      return true;
    },

    recordGatewayRestartCompleted: (gatewayId) => {
      const prev = profiles.get(gatewayId);
      return invalidateGateway(gatewayId, 'gateway-restart', {
        installId: prev?.installId ?? null,
      });
    },

    removeGateway: (gatewayId) => {
      nextInvalidationVersion += 1;
      advanceGatewayStatusFloor(gatewayId);
      profiles.delete(gatewayId);
      invalidationVersions.delete(gatewayId);
    },
  };
}
