import type {
  RelayAccountDevice,
  RelayAccountInstance,
  RelayAccountOverview,
  RelayAccountUser,
  RelayUsageSummary,
} from './accountClient.js';

export const RELAY_ACCOUNT_CACHE_SECRET_KEY = 'relay:account-cache:v1';

export interface StoredRelayClientIdentity {
  readonly deviceId: string;
  readonly privKeyHex: string;
  readonly pubKeyHex: string;
}

export interface StoredRelayAccountSession {
  readonly controlPlaneUrl: string;
  readonly sessionToken: string;
  readonly userId: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly policyId: string;
  readonly expiresAtMs: number;
}

export interface StoredRelayAccountCache {
  readonly controlPlaneUrl: string;
  readonly userId: string;
  readonly user?: RelayAccountUser;
  readonly instances: readonly RelayAccountInstance[];
  readonly usage?: RelayUsageSummary;
  readonly devices?: readonly RelayAccountDevice[];
  readonly updatedAtMs: number;
}

export interface RelayAccountStatusView {
  readonly loggedIn: boolean;
  readonly controlPlaneUrl: string;
  readonly user?: RelayAccountUser;
  readonly deviceId: string;
  readonly clientPubKeyHex: string;
  readonly instances: readonly RelayAccountInstance[];
  readonly usage?: RelayUsageSummary;
  readonly devices?: readonly RelayAccountDevice[];
  readonly onlineRelayDeviceIds?: readonly string[];
  readonly maxRelayClients?: number;
  readonly maxRelayGateways?: number;
  readonly error?: string;
}

/** Parse serialized local relay account cache JSON safely, returning null on invalid shape. */
export function parseRelayAccountCache(raw: string | null): StoredRelayAccountCache | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.controlPlaneUrl !== 'string' ||
      typeof obj.userId !== 'string' ||
      !Array.isArray(obj.instances)
    ) {
      return null;
    }
    const instances = (obj.instances as unknown[]).filter(
      (item): item is RelayAccountInstance =>
        Boolean(item && typeof item === 'object' && typeof (item as RelayAccountInstance).instanceId === 'string'),
    );
    const devices = Array.isArray(obj.devices)
      ? (obj.devices as unknown[]).filter(
          (item): item is RelayAccountDevice =>
            Boolean(item && typeof item === 'object' && typeof (item as RelayAccountDevice).deviceId === 'string'),
        )
      : undefined;
    const userObj =
      obj.user && typeof obj.user === 'object' && !Array.isArray(obj.user)
        ? (obj.user as RelayAccountUser)
        : undefined;
    const usageObj =
      obj.usage &&
      typeof obj.usage === 'object' &&
      !Array.isArray(obj.usage) &&
      typeof (obj.usage as RelayUsageSummary).monthlyBytes === 'number' &&
      typeof (obj.usage as RelayUsageSummary).limitBytes === 'number'
        ? (obj.usage as RelayUsageSummary)
        : undefined;
    return {
      controlPlaneUrl: obj.controlPlaneUrl,
      userId: obj.userId,
      ...(userObj ? { user: userObj } : {}),
      instances,
      ...(usageObj ? { usage: usageObj } : {}),
      ...(devices ? { devices } : {}),
      updatedAtMs: typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs) ? obj.updatedAtMs : 0,
    };
  // gate-degrade: 密钥库损坏缓存 JSON 安全降级为缺失，等待控制面刷新重建
  } catch {
    return null;
  }
}

/** Serialize fresh control-plane overview fields into a local encrypted cache payload. */
export function serializeRelayAccountCache(input: {
  controlPlaneUrl: string;
  userId: string;
  user?: RelayAccountUser;
  instances: readonly RelayAccountInstance[];
  usage?: RelayUsageSummary;
  devices?: readonly RelayAccountDevice[];
  updatedAtMs?: number;
}): string {
  const payload: StoredRelayAccountCache = {
    controlPlaneUrl: input.controlPlaneUrl,
    userId: input.userId,
    ...(input.user ? { user: input.user } : {}),
    instances: input.instances,
    ...(input.usage ? { usage: input.usage } : {}),
    ...(input.devices ? { devices: input.devices } : {}),
    updatedAtMs: input.updatedAtMs ?? Date.now(),
  };
  return JSON.stringify(payload);
}

/** Construct a minimal RelayAccountUser fallback from a stored local session. */
export function buildFallbackRelayAccountUser(session: StoredRelayAccountSession): RelayAccountUser {
  return {
    userId: session.userId,
    email: session.email,
    displayName: session.displayName,
    policyId: session.policyId,
    disabled: false,
    hasPassword: true,
    createdAtMs: 0,
  };
}

function matchCacheForSession(
  session: StoredRelayAccountSession,
  cache: StoredRelayAccountCache | null,
): StoredRelayAccountCache | null {
  if (!cache) return null;
  if (cache.userId !== session.userId || cache.controlPlaneUrl !== session.controlPlaneUrl) {
    return null;
  }
  return cache;
}

/** Build an immediate local-only RelayAccountStatusView without issuing network requests. */
export function buildCachedRelayAccountStatus(input: {
  session: StoredRelayAccountSession | null;
  identity: StoredRelayClientIdentity;
  cache: StoredRelayAccountCache | null;
  defaultControlPlaneUrl: string;
}): RelayAccountStatusView {
  const { session, identity, cache, defaultControlPlaneUrl } = input;
  if (!session) {
    return {
      loggedIn: false,
      controlPlaneUrl: defaultControlPlaneUrl,
      deviceId: identity.deviceId,
      clientPubKeyHex: identity.pubKeyHex,
      instances: [],
      devices: [],
    };
  }
  const matched = matchCacheForSession(session, cache);
  return {
    loggedIn: true,
    controlPlaneUrl: session.controlPlaneUrl,
    user: matched?.user ?? buildFallbackRelayAccountUser(session),
    deviceId: identity.deviceId,
    clientPubKeyHex: identity.pubKeyHex,
    instances: matched?.instances ?? [],
    ...(matched?.usage ? { usage: matched.usage } : {}),
    devices: matched?.devices ?? [],
  };
}

/** Build an offline/degraded RelayAccountStatusView that preserves cached instances and devices. */
export function buildOfflineRelayAccountStatus(input: {
  session: StoredRelayAccountSession;
  identity: StoredRelayClientIdentity;
  cache: StoredRelayAccountCache | null;
  error: string;
}): RelayAccountStatusView {
  const base = buildCachedRelayAccountStatus({
    session: input.session,
    identity: input.identity,
    cache: input.cache,
    defaultControlPlaneUrl: input.session.controlPlaneUrl,
  });
  return {
    ...base,
    error: input.error,
  };
}

/** Normalize a live control-plane /me response into a RelayAccountStatusView. */
export function buildRelayAccountStatusFromOverview(input: {
  controlPlaneUrl: string;
  identity: StoredRelayClientIdentity;
  overview: RelayAccountOverview;
}): RelayAccountStatusView {
  const { controlPlaneUrl, identity, overview } = input;
  const onlineRelayDeviceIds = Array.isArray(overview.activeClientSessions)
    ? overview.activeClientSessions
        .map((s) => s.deviceId)
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : undefined;
  const rawMaxClients = overview.quotaPolicy?.max_clients;
  const maxRelayClients =
    typeof rawMaxClients === 'number' && Number.isFinite(rawMaxClients) && rawMaxClients > 0
      ? rawMaxClients
      : undefined;
  const rawMaxGateways = overview.quotaPolicy?.max_gateways;
  const maxRelayGateways =
    typeof rawMaxGateways === 'number' && Number.isFinite(rawMaxGateways) && rawMaxGateways >= 0
      ? Math.floor(rawMaxGateways)
      : undefined;
  return {
    loggedIn: true,
    controlPlaneUrl,
    user: overview.user,
    deviceId: identity.deviceId,
    clientPubKeyHex: identity.pubKeyHex,
    instances: (overview.instances ?? []).map((inst) => ({
      ...inst,
      devices: Array.isArray(inst.devices) ? inst.devices : [],
    })),
    usage: overview.usage,
    devices: Array.isArray(overview.devices) ? overview.devices : [],
    ...(onlineRelayDeviceIds ? { onlineRelayDeviceIds } : {}),
    ...(maxRelayClients !== undefined ? { maxRelayClients } : {}),
    ...(maxRelayGateways !== undefined ? { maxRelayGateways } : {}),
  };
}
