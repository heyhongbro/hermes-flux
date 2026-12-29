import {
  migrateLegacyControlPlaneUrl,
  RelayAccountError,
  type RelayAccountDevice,
  type RelayAccountOverview,
  type RelayLoginResult,
} from './accountClient.js';
import {
  parseRelayAccountCache,
  RELAY_ACCOUNT_CACHE_SECRET_KEY,
  serializeRelayAccountCache,
  type RelayAccountStatusView,
  type StoredRelayAccountCache,
  type StoredRelayAccountSession,
  type StoredRelayClientIdentity,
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
export const RELAY_INSTANCE_INVALIDATED_ERROR = 'Relay instance state changed';

export function resolveRelayRpcTerminalError(
  code: number,
  reason: string,
  message?: string,
): string {
  if (message) return message;
  if (code === 4003) return RELAY_DEVICE_REVOKED_ERROR;
  if (code === 4009) return RELAY_SESSION_DISPLACED_ERROR;
  return reason || 'Relay tunnel connect failed';
}

export interface RelayAccountSecretStoreLike {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<unknown>;
}

export interface RelayAccountStorageAdapter {
  ensureClientIdentityForUser(
    userId: string,
    overview?: RelayIdentityOverviewLike | RelayAccountOverview | null,
    opts?: { canPersist?: () => boolean },
  ): Promise<StoredRelayClientIdentity>;
  persistClientIdentityForUser(
    userId: string,
    identity: StoredRelayClientIdentity,
    opts?: { canPersist?: () => boolean },
  ): Promise<boolean>;
  readIdentityIfPresentForUser(userId?: string): Promise<StoredRelayClientIdentity>;
  readStoredSession(): Promise<StoredRelayAccountSession | null>;
  saveAccountSession(controlPlaneUrl: string, loginRes: RelayLoginResult): Promise<StoredRelayAccountSession>;
  readStoredAccountCache(): Promise<StoredRelayAccountCache | null>;
  writeStoredAccountCache(view: RelayAccountStatusView, userId: string): Promise<void>;
}

export function createRelayAccountStorageAdapter(deps: {
  getStore: () => RelayAccountSecretStoreLike;
  generateFreshIdentity: () => Promise<StoredRelayClientIdentity>;
  identityV1Key: string;
  identityV2Prefix: string;
  sessionKey: string;
  emptyIdentity: StoredRelayClientIdentity;
}): RelayAccountStorageAdapter {
  const identityWriteQueues = new Map<string, Promise<void>>();
  const enqueueIdentityWrite = <T,>(userId: string, run: () => Promise<T>): Promise<T> => {
    const prev = identityWriteQueues.get(userId) ?? Promise.resolve();
    const next = prev.then(run, run);
    const tail = next.then(
      () => undefined,
      // gate-degrade: 串行身份写队列链尾吞掉单次写入失败，避免阻塞后续写入
      () => undefined,
    );
    identityWriteQueues.set(userId, tail);
    void tail.finally(() => {
      if (identityWriteQueues.get(userId) === tail) identityWriteQueues.delete(userId);
    });
    return next;
  };
  const parseJson = <T,>(raw: string | null): T | null => {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    // gate-degrade: 密钥库中损坏的 JSON 条目安全忽略并触发重新登录/生成
    } catch {
      return null;
    }
  };
  return {
    async ensureClientIdentityForUser(userId, overview, opts) {
      const canPersist = opts?.canPersist;
      if (canPersist && !canPersist()) return deps.emptyIdentity;
      const store = deps.getStore();
      const v2Key = `${deps.identityV2Prefix}${userId}`;
      const existingV2 = parseJson<StoredRelayClientIdentity>(await store.getSecret(v2Key));
      if (canPersist && !canPersist()) return deps.emptyIdentity;
      const hadValidV2 = isValidStoredRelayIdentity(existingV2);
      const legacyV1 = hadValidV2
        ? null
        : parseJson<StoredRelayClientIdentity>(await store.getSecret(deps.identityV1Key));
      if (canPersist && !canPersist()) return deps.emptyIdentity;
      return resolveStoredRelayIdentityForOverview({
        existingV2,
        legacyV1,
        overview,
        generateFresh: deps.generateFreshIdentity,
        canPersist,
        persistV2: (identity) =>
          enqueueIdentityWrite(userId, async () => {
            if (canPersist && !canPersist()) return deps.emptyIdentity;
            const latestV2 = parseJson<StoredRelayClientIdentity>(await store.getSecret(v2Key));
            if (canPersist && !canPersist()) return deps.emptyIdentity;
            if (!hadValidV2 && isValidStoredRelayIdentity(latestV2)) {
              return latestV2;
            }
            if (
              hadValidV2 &&
              isValidStoredRelayIdentity(latestV2) &&
              latestV2.deviceId !== existingV2.deviceId &&
              !isStoredRelayIdentityRevokedInOverview(latestV2, overview)
            ) {
              return latestV2;
            }
            await store.setSecret(v2Key, JSON.stringify(identity));
            return identity;
          }),
      });
    },
    async persistClientIdentityForUser(userId, identity, opts) {
      const canPersist = opts?.canPersist;
      let written = false;
      await enqueueIdentityWrite(userId, async () => {
        if (canPersist && !canPersist()) return;
        await deps.getStore().setSecret(`${deps.identityV2Prefix}${userId}`, JSON.stringify(identity));
        written = true;
      });
      return written;
    },
    async readIdentityIfPresentForUser(userId) {
      if (!userId) return deps.emptyIdentity;
      const existingV2 = parseJson<StoredRelayClientIdentity>(
        await deps.getStore().getSecret(`${deps.identityV2Prefix}${userId}`),
      );
      return isValidStoredRelayIdentity(existingV2) ? existingV2 : deps.emptyIdentity;
    },
    async readStoredSession() {
      const parsed = parseJson<StoredRelayAccountSession>(await deps.getStore().getSecret(deps.sessionKey));
      if (!parsed) return null;
      return { ...parsed, controlPlaneUrl: migrateLegacyControlPlaneUrl(parsed.controlPlaneUrl) };
    },
    async saveAccountSession(controlPlaneUrl, loginRes) {
      const session: StoredRelayAccountSession = {
        controlPlaneUrl,
        sessionToken: loginRes.sessionToken,
        userId: loginRes.user.userId,
        email: loginRes.user.email,
        displayName: loginRes.user.displayName,
        policyId: loginRes.user.policyId,
        expiresAtMs: loginRes.expiresAtMs,
      };
      await deps.getStore().setSecret(deps.sessionKey, JSON.stringify(session));
      return session;
    },
    async readStoredAccountCache() {
      return parseRelayAccountCache(await deps.getStore().getSecret(RELAY_ACCOUNT_CACHE_SECRET_KEY));
    },
    async writeStoredAccountCache(view, userId) {
      const payload = serializeRelayAccountCache({
        controlPlaneUrl: view.controlPlaneUrl,
        userId,
        user: view.user,
        instances: view.instances,
        usage: view.usage,
        devices: view.devices,
      });
      await deps.getStore().setSecret(RELAY_ACCOUNT_CACHE_SECRET_KEY, payload);
    },
  };
}

export interface PinnedRelayGwKeyEntry {
  gwPubKeyHex: string;
  keyEpoch: number;
}

export interface PinnedRelayGwKeyStore {
  readAll(): Promise<Record<string, PinnedRelayGwKeyEntry>>;
  commit(normId: string, normGwHex: string, keyEpoch?: number): Promise<void>;
  remove(normId: string): Promise<void>;
}

export function createPinnedRelayGwKeyStore(deps: {
  readSecret: () => Promise<string | null>;
  writeSecret: (value: string) => Promise<unknown>;
}): PinnedRelayGwKeyStore {
  let writeQueue: Promise<void> = Promise.resolve();
  const readAll = async (): Promise<Record<string, PinnedRelayGwKeyEntry>> => {
    const raw = await deps.readSecret();
    if (!raw) return parsePinnedRelayGwKeys(null);
    try {
      return parsePinnedRelayGwKeys(JSON.parse(raw));
    // gate-degrade: 损坏的 pin JSON 回退为空表，避免阻断后续重连
    } catch {
      return parsePinnedRelayGwKeys(null);
    }
  };
  const enqueue = (run: () => Promise<void>): Promise<void> => {
    const next = writeQueue.then(run, run);
    writeQueue = next.then(
      () => undefined,
      // gate-degrade: 串行写队列链尾吞掉单次写入失败，避免阻塞后续 pin 写入
      () => undefined,
    );
    return next;
  };
  return {
    readAll,
    commit(normId: string, normGwHex: string, keyEpoch = 1): Promise<void> {
      return enqueue(async () => {
        const latest = await readAll();
        const existing = latest[normId];
        if (existing && existing.gwPubKeyHex !== normGwHex && keyEpoch <= existing.keyEpoch) {
          throw new Error(
            `CRITICAL: gwPubKey mismatch for pinned instance "${normId}" (possible MITM key swap)`,
          );
        }
        if (!existing || existing.gwPubKeyHex !== normGwHex || keyEpoch > existing.keyEpoch) {
          latest[normId] = { gwPubKeyHex: normGwHex, keyEpoch: Math.max(1, keyEpoch) };
          await deps.writeSecret(JSON.stringify(latest));
        }
      });
    },
    remove(normId: string): Promise<void> {
      return enqueue(async () => {
        const latest = await readAll();
        if (!(normId in latest)) return;
        delete latest[normId];
        await deps.writeSecret(JSON.stringify(latest));
      });
    },
  };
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
  readonly code: 'DEVICE_REVOKED' | 'SESSION_DISPLACED' | 'SESSION_INVALIDATED' | 'INSTANCE_INVALIDATED';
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
  registerClient(instanceId: string, client: object): void;
  clearClient(instanceId: string, client?: object): void;
  isClientCurrent(
    instanceId: string,
    ownerSessionEpoch: number,
    registeredClient: object,
    managerClient?: unknown,
    requireManagerMatch?: boolean,
  ): boolean;
  getSessionEpoch(): number;
  isSessionCurrent(epoch: number): boolean;
  bumpSessionEpoch(): number;
  beginAuthOp(): number;
  isAuthOpCurrent(seq: number): boolean;
  beginAuthTransition(epoch?: number): () => void;
  isAuthTransitionActive(): boolean;
  waitForAuthTransition(): Promise<void>;
  readAfterAuthTransition<T>(read: () => Promise<T>): Promise<{ value: T; sessionEpoch: number }>;
  captureContinuation(instanceId: string): RelayConnectContinuationSnapshot;
  validateContinuation(
    instanceId: string,
    snapshot: RelayConnectContinuationSnapshot,
    opts?: { allowDisplacedReclaim?: boolean; client?: RelayTunnelLockStateLike | null },
  ): RelayTerminalConnectFailure | null;
  terminalConnectFailureForClient(
    instanceId: string,
    client?: RelayTunnelLockStateLike | null,
    ownerSessionEpoch?: number,
    expectedInstanceEpoch?: number,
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
  sessionInvalidatedConnectResult(): {
    readonly ok: false;
    readonly error: string;
    readonly code: 'SESSION_INVALIDATED';
    readonly status: 401;
  };
  instanceInvalidatedConnectResult(): {
    readonly ok: false;
    readonly error: string;
    readonly code: 'INSTANCE_INVALIDATED';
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
  const trackedInstances = new Set<string>();
  const activeClients = new Map<string, object>();
  const instanceEpochs = new Map<string, number>();
  let sessionEpoch = 0;
  let authOpSeq = 0;
  let activeTransitionEpoch: number | null = null;
  let activeTransitionPromise: Promise<void> | null = null;
  let resolveActiveTransition: (() => void) | null = null;
  const releaseTransition = (): void => {
    const fn = resolveActiveTransition;
    activeTransitionEpoch = null;
    activeTransitionPromise = null;
    resolveActiveTransition = null;
    fn?.();
  };
  const norm = (id: string): string => id.trim().toLowerCase();
  const isAuthTransitionActive = (): boolean =>
    activeTransitionEpoch !== null && activeTransitionEpoch === sessionEpoch;
  const waitForAuthTransition = async (): Promise<void> => {
    while (activeTransitionPromise !== null && activeTransitionEpoch === sessionEpoch) {
      await activeTransitionPromise;
    }
  };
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
  const sessionInvalidatedResult = () => ({
    ok: false as const,
    error: RELAY_SESSION_INVALIDATED_ERROR,
    code: 'SESSION_INVALIDATED' as const,
    status: 401 as const,
  });
  const instanceInvalidatedResult = () => ({
    ok: false as const,
    error: RELAY_INSTANCE_INVALIDATED_ERROR,
    code: 'INSTANCE_INVALIDATED' as const,
    status: 409 as const,
  });

  return {
    markRevoked(instanceId: string): void {
      const key = norm(instanceId);
      if (!key) return;
      trackedInstances.add(key);
      revoked.add(key);
      displaced.delete(key);
      bumpInstance(key);
    },
    markDisplaced(instanceId: string): void {
      const key = norm(instanceId);
      if (!key) return;
      trackedInstances.add(key);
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
      trackedInstances.delete(key);
      activeClients.delete(key);
      bumpInstance(key);
    },
    clearAll(disposeSession?: (instanceId: string) => void): void {
      const tracked = new Set([...trackedInstances, ...activeClients.keys(), ...revoked, ...displaced]);
      activeClients.clear();
      trackedInstances.clear();
      if (disposeSession) {
        for (const id of tracked) {
          disposeSession(id);
        }
      }
      for (const id of tracked) bumpInstance(id);
      revoked.clear();
      displaced.clear();
    },
    registerClient(instanceId: string, client: object): void {
      const key = norm(instanceId);
      if (!key) return;
      trackedInstances.add(key);
      activeClients.set(key, client);
    },
    clearClient(instanceId: string, client?: object): void {
      const key = norm(instanceId);
      if (!key) return;
      if (!client || activeClients.get(key) === client) {
        activeClients.delete(key);
      }
    },
    isClientCurrent(
      instanceId: string,
      ownerSessionEpoch: number,
      registeredClient: object,
      managerClient?: unknown,
      requireManagerMatch = false,
    ): boolean {
      const key = norm(instanceId);
      if (!key || ownerSessionEpoch !== sessionEpoch) return false;
      if (activeClients.get(key) !== registeredClient) return false;
      if (requireManagerMatch && managerClient !== registeredClient) return false;
      return true;
    },
    getSessionEpoch(): number {
      return sessionEpoch;
    },
    isSessionCurrent(epoch: number): boolean {
      return epoch === sessionEpoch;
    },
    bumpSessionEpoch(): number {
      sessionEpoch += 1;
      releaseTransition();
      return sessionEpoch;
    },
    beginAuthOp(): number {
      authOpSeq += 1;
      return authOpSeq;
    },
    isAuthOpCurrent(seq: number): boolean {
      return seq === authOpSeq;
    },
    beginAuthTransition(epoch = sessionEpoch): () => void {
      releaseTransition();
      let resolveFn!: () => void;
      const promise = new Promise<void>((resolve) => {
        resolveFn = resolve;
      });
      activeTransitionEpoch = epoch;
      activeTransitionPromise = promise;
      resolveActiveTransition = resolveFn;
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        if (activeTransitionEpoch === epoch && activeTransitionPromise === promise) {
          releaseTransition();
        } else {
          resolveFn();
        }
      };
    },
    isAuthTransitionActive,
    waitForAuthTransition,
    async readAfterAuthTransition<T>(
      read: () => Promise<T>,
    ): Promise<{ value: T; sessionEpoch: number }> {
      await waitForAuthTransition();
      const firstEpoch = sessionEpoch;
      const firstValue = await read();
      if (!isAuthTransitionActive()) {
        return { value: firstValue, sessionEpoch: firstEpoch };
      }
      await waitForAuthTransition();
      return { value: await read(), sessionEpoch };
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
      if (snapshot.sessionEpoch !== sessionEpoch || (activeTransitionEpoch !== null && activeTransitionEpoch === sessionEpoch)) {
        return sessionInvalidatedResult();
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
      if (snapshot.instanceEpoch !== (instanceEpochs.get(key) ?? 0)) {
        return instanceInvalidatedResult();
      }
      return null;
    },
    terminalConnectFailureForClient(
      instanceId: string,
      client?: RelayTunnelLockStateLike | null,
      ownerSessionEpoch?: number,
      expectedInstanceEpoch?: number,
    ): RelayTerminalConnectFailure | null {
      if (ownerSessionEpoch !== undefined && ownerSessionEpoch !== sessionEpoch) {
        return sessionInvalidatedResult();
      }
      const key = norm(instanceId);
      if (
        expectedInstanceEpoch !== undefined &&
        expectedInstanceEpoch !== (instanceEpochs.get(key) ?? 0)
      ) {
        if (revoked.has(key)) return revokedResult();
        if (displaced.has(key)) return displacedResult();
        return instanceInvalidatedResult();
      }
      if (Boolean(client?.isRevoked?.()) || revoked.has(key)) {
        if (key) {
          trackedInstances.add(key);
          revoked.add(key);
          displaced.delete(key);
          bumpInstance(key);
        }
        return revokedResult();
      }
      if (Boolean(client?.isDisplaced?.())) {
        if (key) {
          trackedInstances.add(key);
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
        trackedInstances.add(id);
        revoked.add(id);
        displaced.delete(id);
        activeClients.delete(id);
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
    sessionInvalidatedConnectResult: sessionInvalidatedResult,
    instanceInvalidatedConnectResult: instanceInvalidatedResult,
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
  persistV2: (identity: StoredRelayClientIdentity) => Promise<StoredRelayClientIdentity | unknown>;
  canPersist?: () => boolean;
}): Promise<StoredRelayClientIdentity> {
  const commit = async (candidate: StoredRelayClientIdentity): Promise<StoredRelayClientIdentity> => {
    if (opts.canPersist && !opts.canPersist()) return candidate;
    const saved = await opts.persistV2(candidate);
    return isValidStoredRelayIdentity(saved) ? saved : candidate;
  };
  if (isValidStoredRelayIdentity(opts.existingV2)) {
    if (!isStoredRelayIdentityRevokedInOverview(opts.existingV2, opts.overview)) {
      return opts.existingV2;
    }
    const rotated = await opts.generateFresh();
    return commit(rotated);
  }
  if (
    opts.overview &&
    isValidStoredRelayIdentity(opts.legacyV1) &&
    !isStoredRelayIdentityRevokedInOverview(opts.legacyV1, opts.overview) &&
    hasActiveRelayIdentityInOverview(opts.legacyV1, opts.overview)
  ) {
    return commit(opts.legacyV1);
  }
  const created = await opts.generateFresh();
  return commit(created);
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
