import {
  RelayAccountError,
  type RelayAccountDevice,
  type RelayAccountOverview,
} from './accountClient.js';
import type {
  RelayAccountStatusView,
  StoredRelayAccountSession,
  StoredRelayClientIdentity,
} from './accountStatusCache.js';

export type RelayOverviewDeviceLike = Pick<RelayAccountDevice, 'deviceId' | 'clientPubKeyHex' | 'revokedAtMs'>;

export interface RelayIdentityInstanceLike {
  instanceId?: string;
  hasRelay?: boolean;
  devices?: readonly RelayOverviewDeviceLike[] | null;
}

export interface RelayIdentityOverviewLike {
  devices?: readonly RelayOverviewDeviceLike[] | null;
  instances?: readonly RelayIdentityInstanceLike[] | null;
}

const DEVICE_ID_HEX_RE = /^[0-9a-f]{24}$/i;
const KEY_HEX_RE = /^[0-9a-f]{64}$/i;

export function isValidStoredRelayIdentity(candidate: unknown): candidate is StoredRelayClientIdentity {
  if (!candidate || typeof candidate !== 'object') return false;
  const obj = candidate as Partial<StoredRelayClientIdentity>;
  return (
    typeof obj.deviceId === 'string' &&
    DEVICE_ID_HEX_RE.test(obj.deviceId.trim()) &&
    typeof obj.privKeyHex === 'string' &&
    KEY_HEX_RE.test(obj.privKeyHex.trim()) &&
    typeof obj.pubKeyHex === 'string' &&
    KEY_HEX_RE.test(obj.pubKeyHex.trim())
  );
}

export function collectOverviewDevices(
  overview?: RelayIdentityOverviewLike | RelayAccountOverview | null,
): RelayOverviewDeviceLike[] {
  if (!overview) return [];
  const out: RelayOverviewDeviceLike[] = [];
  const seen = new Set<string>();
  const pushList = (list?: readonly RelayOverviewDeviceLike[] | null): void => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const devId = typeof item.deviceId === 'string' ? item.deviceId.trim() : '';
      const pubHex = typeof item.clientPubKeyHex === 'string' ? item.clientPubKeyHex.trim() : '';
      if (!devId && !pubHex) continue;
      const revokedFlag = item.revokedAtMs == null ? 'active' : 'revoked';
      const dedupeKey = `${devId.toLowerCase()}|${pubHex.toLowerCase()}|${revokedFlag}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({
        deviceId: devId,
        clientPubKeyHex: pubHex,
        revokedAtMs: item.revokedAtMs ?? null,
      });
    }
  };
  pushList(overview.devices);
  if (Array.isArray(overview.instances)) {
    for (const inst of overview.instances) {
      pushList(inst?.devices);
    }
  }
  return out;
}

function identityMatchesDeviceRecord(
  identity: Pick<StoredRelayClientIdentity, 'deviceId' | 'pubKeyHex'>,
  record: RelayOverviewDeviceLike,
): boolean {
  const idLower = identity.deviceId.trim().toLowerCase();
  const pubLower = identity.pubKeyHex.trim().toLowerCase();
  const recId = typeof record.deviceId === 'string' ? record.deviceId.trim().toLowerCase() : '';
  const recPub = typeof record.clientPubKeyHex === 'string' ? record.clientPubKeyHex.trim().toLowerCase() : '';
  return (Boolean(idLower) && recId === idLower) || (Boolean(pubLower) && recPub === pubLower);
}

export function hasActiveRelayIdentityInOverview(
  identity: Pick<StoredRelayClientIdentity, 'deviceId' | 'pubKeyHex'>,
  overview?: RelayIdentityOverviewLike | RelayAccountOverview | null,
): boolean {
  return collectOverviewDevices(overview).some(
    (dev) => identityMatchesDeviceRecord(identity, dev) && dev.revokedAtMs == null,
  );
}

export function isStoredRelayIdentityRevokedInOverview(
  identity: Pick<StoredRelayClientIdentity, 'deviceId' | 'pubKeyHex'>,
  overview?: RelayIdentityOverviewLike | RelayAccountOverview | null,
): boolean {
  const matched = collectOverviewDevices(overview).filter((dev) =>
    identityMatchesDeviceRecord(identity, dev),
  );
  if (matched.length === 0) return false;
  if (matched.some((dev) => dev.revokedAtMs == null)) return false;
  return matched.some((dev) => dev.revokedAtMs != null);
}

export function findRevokedInstanceIdsInOverview(
  identity: Pick<StoredRelayClientIdentity, 'deviceId' | 'pubKeyHex'>,
  overview?: RelayIdentityOverviewLike | RelayAccountOverview | null,
): string[] {
  if (!identity.deviceId && !identity.pubKeyHex) return [];
  const instances = overview?.instances;
  if (!Array.isArray(instances) || instances.length === 0) return [];
  const globallyRevoked = isStoredRelayIdentityRevokedInOverview(identity, overview);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const inst of instances) {
    const rawId = typeof inst?.instanceId === 'string' ? inst.instanceId.trim().toLowerCase() : '';
    if (!rawId || seen.has(rawId)) continue;
    if (globallyRevoked || isStoredRelayIdentityRevokedInOverview(identity, { instances: [inst] })) {
      seen.add(rawId);
      out.push(rawId);
    }
  }
  return out;
}

export const RELAY_DEVICE_REVOKED_ERROR = '4003 DEVICE_REVOKED: Relay device revoked';
export const RELAY_SESSION_DISPLACED_ERROR =
  '4009 SESSION_DISPLACED: Relay session displaced by newer device';
export const RELAY_SESSION_INVALIDATED_ERROR = 'Relay account not logged in';

export interface PinnedRelayGwKeyEntry {
  gwPubKeyHex: string;
  keyEpoch: number;
}

export function parsePinnedRelayGwKeys(parsed: unknown): Record<string, PinnedRelayGwKeyEntry> {
  const out: Record<string, PinnedRelayGwKeyEntry> = Object.create(null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
  for (const [k, v] of Object.entries(parsed)) {
    const key = k.trim().toLowerCase();
    if (typeof v === 'string' && KEY_HEX_RE.test(v)) {
      out[key] = { gwPubKeyHex: v.toLowerCase(), keyEpoch: 1 };
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      const pub = typeof obj.gwPubKeyHex === 'string' ? obj.gwPubKeyHex.trim().toLowerCase() : '';
      const epoch = typeof obj.keyEpoch === 'number' && Number.isFinite(obj.keyEpoch) ? obj.keyEpoch : 1;
      if (KEY_HEX_RE.test(pub)) {
        out[key] = { gwPubKeyHex: pub, keyEpoch: epoch };
      }
    }
  }
  return out;
}

export function readRelayAccountErrorMeta(err: unknown): { status?: number; code?: string } {
  if (err instanceof RelayAccountError) {
    return { status: err.status, ...(err.code ? { code: err.code } : {}) };
  }
  if (typeof err === 'object' && err !== null && Reflect.get(err, 'name') === 'RelayAccountError') {
    const rawStatus = Reflect.get(err, 'status');
    const rawCode = Reflect.get(err, 'code');
    return {
      ...(typeof rawStatus === 'number' ? { status: rawStatus } : {}),
      ...(typeof rawCode === 'string' && rawCode ? { code: rawCode } : {}),
    };
  }
  return {};
}

export function isUnauthorizedRelayAccountError(err: unknown): boolean {
  return readRelayAccountErrorMeta(err).status === 401;
}

export interface RelayTunnelLockStateLike {
  isRevoked?(): boolean;
  isDisplaced?(): boolean;
}

export interface RelayConnectContinuationSnapshot {
  readonly sessionEpoch: number;
  readonly instanceEpoch: number;
}

export interface RelayTerminalConnectFailure {
  readonly ok: false;
  readonly error: string;
  readonly code: 'DEVICE_REVOKED' | 'SESSION_DISPLACED' | 'SESSION_INVALIDATED';
  readonly status: 401 | 403 | 409;
}

export type RelayAutoConnectGuardResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: string;
      readonly code: 'DEVICE_REVOKED' | 'SESSION_DISPLACED';
      readonly closeCode: 4003 | 4009;
      readonly closeReason: 'DEVICE_REVOKED' | 'SESSION_DISPLACED';
    };

export interface RelayInstanceAccessLock {
  markRevoked(instanceId: string): void;
  markDisplaced(instanceId: string): void;
  clearDisplaced(instanceId: string): void;
  clearInstance(instanceId: string): void;
  clearAll(disposeSession?: (instanceId: string) => void): void;
  bumpSessionEpoch(): void;
  captureContinuation(instanceId: string): RelayConnectContinuationSnapshot;
  validateContinuation(
    instanceId: string,
    snapshot: RelayConnectContinuationSnapshot,
    opts?: { allowDisplacedReclaim?: boolean; client?: RelayTunnelLockStateLike | null },
  ): RelayTerminalConnectFailure | null;
  terminalConnectFailureForClient(
    instanceId: string,
    client?: RelayTunnelLockStateLike | null,
  ): RelayTerminalConnectFailure | null;
  recordRevocationsFromOverview(
    identity: Pick<StoredRelayClientIdentity, 'deviceId' | 'pubKeyHex'>,
    overview?: RelayIdentityOverviewLike | RelayAccountOverview | null,
  ): string[];
  hasAnyRevoked(): boolean;
  isRevoked(instanceId: string, client?: RelayTunnelLockStateLike | null): boolean;
  isDisplaced(instanceId: string, client?: RelayTunnelLockStateLike | null): boolean;
  revokedConnectResult(): {
    readonly ok: false;
    readonly error: string;
    readonly code: 'DEVICE_REVOKED';
    readonly status: 403;
  };
  displacedConnectResult(): {
    readonly ok: false;
    readonly error: string;
    readonly code: 'SESSION_DISPLACED';
    readonly status: 409;
  };
  checkAutoConnectAllowed(
    instanceId: string,
    client?: RelayTunnelLockStateLike | null,
  ): RelayAutoConnectGuardResult;
}

export function createRelayInstanceAccessLock(): RelayInstanceAccessLock {
  const revoked = new Set<string>();
  const displaced = new Set<string>();
  const instanceEpochs = new Map<string, number>();
  let sessionEpoch = 0;
  const norm = (id: string): string => id.trim().toLowerCase();
  const bumpInstance = (key: string): void => {
    if (key) instanceEpochs.set(key, (instanceEpochs.get(key) ?? 0) + 1);
  };

  const revokedResult = () => ({
    ok: false as const,
    error: RELAY_DEVICE_REVOKED_ERROR,
    code: 'DEVICE_REVOKED' as const,
    status: 403 as const,
  });
  const displacedResult = () => ({
    ok: false as const,
    error: RELAY_SESSION_DISPLACED_ERROR,
    code: 'SESSION_DISPLACED' as const,
    status: 409 as const,
  });

  return {
    markRevoked(instanceId: string): void {
      const key = norm(instanceId);
      if (!key) return;
      revoked.add(key);
      displaced.delete(key);
      bumpInstance(key);
    },
    markDisplaced(instanceId: string): void {
      const key = norm(instanceId);
      if (!key) return;
      displaced.add(key);
      bumpInstance(key);
    },
    clearDisplaced(instanceId: string): void {
      const key = norm(instanceId);
      if (displaced.delete(key)) bumpInstance(key);
    },
    clearInstance(instanceId: string): void {
      const key = norm(instanceId);
      revoked.delete(key);
      displaced.delete(key);
      bumpInstance(key);
    },
    clearAll(disposeSession?: (instanceId: string) => void): void {
      const tracked = new Set([...revoked, ...displaced]);
      if (disposeSession) {
        for (const id of tracked) {
          disposeSession(id);
        }
      }
      for (const id of tracked) bumpInstance(id);
      revoked.clear();
      displaced.clear();
    },
    bumpSessionEpoch(): void {
      sessionEpoch += 1;
    },
    captureContinuation(instanceId: string): RelayConnectContinuationSnapshot {
      const key = norm(instanceId);
      return { sessionEpoch, instanceEpoch: instanceEpochs.get(key) ?? 0 };
    },
    validateContinuation(
      instanceId: string,
      snapshot: RelayConnectContinuationSnapshot,
      opts?: { allowDisplacedReclaim?: boolean; client?: RelayTunnelLockStateLike | null },
    ): RelayTerminalConnectFailure | null {
      const key = norm(instanceId);
      if (snapshot.sessionEpoch !== sessionEpoch) {
        return {
          ok: false,
          error: RELAY_SESSION_INVALIDATED_ERROR,
          code: 'SESSION_INVALIDATED',
          status: 401,
        };
      }
      if (revoked.has(key) || Boolean(opts?.client?.isRevoked?.())) {
        if (key) {
          revoked.add(key);
          displaced.delete(key);
        }
        return revokedResult();
      }
      if (
        opts?.allowDisplacedReclaim === false &&
        (displaced.has(key) || Boolean(opts?.client?.isDisplaced?.()))
      ) {
        if (key) displaced.add(key);
        return displacedResult();
      }
      return null;
    },
    terminalConnectFailureForClient(
      instanceId: string,
      client?: RelayTunnelLockStateLike | null,
    ): RelayTerminalConnectFailure | null {
      const key = norm(instanceId);
      if (Boolean(client?.isRevoked?.()) || revoked.has(key)) {
        if (key) {
          revoked.add(key);
          displaced.delete(key);
          bumpInstance(key);
        }
        return revokedResult();
      }
      if (Boolean(client?.isDisplaced?.())) {
        if (key) {
          displaced.add(key);
          bumpInstance(key);
        }
        return displacedResult();
      }
      return null;
    },
    recordRevocationsFromOverview(
      identity: Pick<StoredRelayClientIdentity, 'deviceId' | 'pubKeyHex'>,
      overview?: RelayIdentityOverviewLike | RelayAccountOverview | null,
    ): string[] {
      const ids = findRevokedInstanceIdsInOverview(identity, overview);
      for (const id of ids) {
        revoked.add(id);
        displaced.delete(id);
        bumpInstance(id);
      }
      return ids;
    },
    hasAnyRevoked(): boolean {
      return revoked.size > 0;
    },
    isRevoked(instanceId: string, client?: RelayTunnelLockStateLike | null): boolean {
      const key = norm(instanceId);
      return revoked.has(key) || Boolean(client?.isRevoked?.());
    },
    isDisplaced(instanceId: string, client?: RelayTunnelLockStateLike | null): boolean {
      const key = norm(instanceId);
      return displaced.has(key) || Boolean(client?.isDisplaced?.());
    },
    revokedConnectResult: revokedResult,
    displacedConnectResult: displacedResult,
    checkAutoConnectAllowed(
      instanceId: string,
      client?: RelayTunnelLockStateLike | null,
    ): RelayAutoConnectGuardResult {
      const key = norm(instanceId);
      if (revoked.has(key) || Boolean(client?.isRevoked?.())) {
        if (key) {
          revoked.add(key);
          displaced.delete(key);
        }
        return {
          ok: false,
          error: RELAY_DEVICE_REVOKED_ERROR,
          code: 'DEVICE_REVOKED',
          closeCode: 4003,
          closeReason: 'DEVICE_REVOKED',
        };
      }
      if (displaced.has(key) || Boolean(client?.isDisplaced?.())) {
        if (key) displaced.add(key);
        return {
          ok: false,
          error: RELAY_SESSION_DISPLACED_ERROR,
          code: 'SESSION_DISPLACED',
          closeCode: 4009,
          closeReason: 'SESSION_DISPLACED',
        };
      }
      return { ok: true };
    },
  };
}

export function isSessionDeviceMismatchRelayError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\bSESSION_DEVICE_MISMATCH\b/i.test(msg);
}

export async function resolveStoredRelayIdentityForOverview(opts: {
  existingV2: StoredRelayClientIdentity | null;
  legacyV1?: StoredRelayClientIdentity | null;
  overview?: RelayIdentityOverviewLike | RelayAccountOverview | null;
  generateFresh: () => Promise<StoredRelayClientIdentity>;
  persistV2: (identity: StoredRelayClientIdentity) => Promise<unknown>;
}): Promise<StoredRelayClientIdentity> {
  if (isValidStoredRelayIdentity(opts.existingV2)) {
    if (!isStoredRelayIdentityRevokedInOverview(opts.existingV2, opts.overview)) {
      return opts.existingV2;
    }
    const rotated = await opts.generateFresh();
    await opts.persistV2(rotated);
    return rotated;
  }
  if (
    opts.overview &&
    isValidStoredRelayIdentity(opts.legacyV1) &&
    !isStoredRelayIdentityRevokedInOverview(opts.legacyV1, opts.overview) &&
    hasActiveRelayIdentityInOverview(opts.legacyV1, opts.overview)
  ) {
    await opts.persistV2(opts.legacyV1);
    return opts.legacyV1;
  }
  const created = await opts.generateFresh();
  await opts.persistV2(created);
  return created;
}

export async function authorizeRotatedRelayIdentity(opts: {
  session: StoredRelayAccountSession;
  controlPlaneUrl: string;
  instances: readonly { instanceId: string; hasRelay?: boolean }[];
  generateFresh: () => Promise<StoredRelayClientIdentity>;
  persistV2: (identity: StoredRelayClientIdentity) => Promise<unknown>;
  authorizeDevice: (instanceId: string, identity: StoredRelayClientIdentity) => Promise<unknown>;
  logoutRemote: () => Promise<unknown>;
  clearSession: () => Promise<unknown>;
  isUnauthorizedError: (err: unknown) => boolean;
  buildStatusFromSession: (session: StoredRelayAccountSession) => Promise<RelayAccountStatusView>;
  buildSignedOutStatus: (identity: StoredRelayClientIdentity) => RelayAccountStatusView;
}): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }> {
  const fresh = await opts.generateFresh();
  await opts.persistV2(fresh);
  const relayInstances = opts.instances.filter((inst) => inst.hasRelay !== false);
  let successCount = 0;
  let lastError = '';
  for (const inst of relayInstances) {
    try {
      await opts.authorizeDevice(inst.instanceId, fresh);
      successCount += 1;
    } catch (err) {
      if (isSessionDeviceMismatchRelayError(err)) {
        try {
          await opts.logoutRemote();
        // gate-degrade: best-effort remote logout before clearing local session after 403 SESSION_DEVICE_MISMATCH
        } catch {
          // ignore remote logout error while tearing down stale session
        }
        await opts.clearSession();
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          status: opts.buildSignedOutStatus(fresh),
          error: msg,
        };
      }
      if (opts.isUnauthorizedError(err)) {
        throw err;
      }
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  if (relayInstances.length > 0 && successCount === 0) {
    return {
      ok: false,
      error: lastError || 'Relay device authorization failed',
    };
  }
  const status = await opts.buildStatusFromSession(opts.session);
  if (!status.loggedIn || status.error) {
    return {
      ok: false,
      status,
      error: status.error || 'Relay session unavailable',
    };
  }
  return { ok: true, status };
}
