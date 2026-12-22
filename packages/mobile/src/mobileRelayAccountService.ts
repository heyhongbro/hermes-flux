import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, type Filesystem } from '@capacitor/filesystem';
import {
  authorizeRotatedRelayIdentity,
  base64ToBytes,
  buildCachedRelayAccountStatus,
  buildOfflineRelayAccountStatus,
  buildRelayAccountStatusFromOverview,
  buildRelaySyntheticOrigin,
  bytesToHex,
  createGlobalBinaryWsTransport,
  createRelayAccountClient,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  formatRelayFetchError,
  generateX25519KeyPairRaw,
  getRelayRawSetCookieHeaders,
  hexToBytes,
  isValidStoredRelayIdentity,
  migrateLegacyControlPlaneUrl,
  normalizeControlPlaneUrl,
  parseOtpChallengeError,
  parseOtpRateLimitRetryAfter,
  parseRelayAccountCache,
  parseRelaySyntheticOrigin,
  RELAY_ACCOUNT_CACHE_SECRET_KEY,
  RelayAccountError,
  resolveStoredRelayIdentityForOverview,
  serializeRelayAccountCache,
  type BinaryWsTransportFactory,
  type GatewayEndpointConfig,
  type GatewayRoutePolicy,
  type IRpcSocket,
  type RelayAccountClient,
  type RelayAccountStatusView,
  type RelayLoginResult,
  type StoredRelayAccountCache,
  type StoredRelayAccountSession,
  type StoredRelayClientIdentity,
} from '@hermes-flux/core';
import {
  createMobileRelayBridge,
  type MobileOtpChallengeSolver,
  type MobileRelayBridge,
} from './mobileRelayBridge';

const RELAY_IDENTITY_SECRET_KEY = 'relay:client-identity:v1';
const RELAY_IDENTITY_V2_PREFIX = 'relay:client-identity:v2:';
const RELAY_SESSION_SECRET_KEY = 'relay:account-session:v1';
const RELAY_PINNED_GW_KEYS_SECRET_KEY = 'relay:pinned-gw-keys:v1';
const RELAY_SECRET_STORE_PATH = 'relay-secrets.json';

const EMPTY_LOGGED_OUT_IDENTITY: StoredClientIdentity = {
  deviceId: '',
  privKeyHex: '',
  pubKeyHex: '',
};

type StoredClientIdentity = StoredRelayClientIdentity;
type StoredAccountSession = StoredRelayAccountSession;
export type { RelayAccountStatusView };

export interface RelaySecretStore {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<boolean>;
  deleteSecret(key: string): Promise<boolean>;
}

export interface NativeSecureStoragePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<{ value: boolean } | void>;
  remove(options: { key: string }): Promise<{ value: boolean } | void>;
}

export interface RelayConnectResult {
  readonly ok: boolean;
  readonly instanceId?: string;
  readonly gatewayUrl?: string;
  readonly popId?: string;
  readonly regionId?: string;
  readonly error?: string;
  readonly code?: string;
  readonly status?: number;
}

export interface RelayRpcEventPayload {
  readonly socketId: number;
  readonly kind: 'open' | 'message' | 'error' | 'close';
  readonly data?: string;
  readonly message?: string;
  readonly code?: number;
  readonly reason?: string;
}

export interface MobileRelayAccountService {
  getCachedStatus(): Promise<RelayAccountStatusView>;
  getStatus(): Promise<RelayAccountStatusView>;
  login(input: { controlPlaneUrl?: string; email: string; password: string }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  requestOtp(input: { controlPlaneUrl?: string; email: string; locale?: string }): Promise<{ ok: boolean; expiresInSec?: number; retryAfterSec?: number; requestTag?: string; error?: string }>;
  verifyOtp(input: { controlPlaneUrl?: string; email: string; code: string }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  createPreAuthKey(input?: { ttlSec?: number; expectedInstallId?: string }): Promise<{ ok: boolean; preAuthKey?: string; expiresAtMs?: number; ttlSec?: number; error?: string }>;
  renameInstance(input: {
    instanceId: string;
    displayName: string | null;
  }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  updateInstanceRoutes(input: {
    instanceId: string;
    endpoints: readonly Partial<GatewayEndpointConfig>[];
    routePolicy?: GatewayRoutePolicy;
  }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  upsertDirectInstance(input: {
    installId: string;
    hostname?: string;
    displayName?: string | null;
    endpoints: readonly Partial<GatewayEndpointConfig>[];
    routePolicy?: GatewayRoutePolicy;
  }): Promise<{ ok: boolean; instanceId?: string; status?: RelayAccountStatusView; error?: string }>;
  unbindInstance(input: {
    instanceId: string;
  }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  revokeDevice(input: {
    deviceId: string;
  }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  reauthorizeThisDevice(): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  logout(): Promise<{ ok: boolean }>;
  refreshInstances(): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  connectInstance(input: {
    instanceId: string;
    gwPubKeyHex?: string;
    keyEpoch?: number;
    label?: string;
    forceRefreshPop?: boolean;
  }): Promise<RelayConnectResult>;
  disconnectInstance(instanceId: string): boolean;
  reconnectActiveInstances(): Promise<void>;
  openRpcSocket(wsUrl: string, emitEvent: (ev: RelayRpcEventPayload) => void): Promise<number>;
  sendRpcSocket(socketId: number, data: string): boolean;
  closeRpcSocket(socketId: number, code?: number, reason?: string): void;
  disposeAll(): void;
}

export interface MobileRelayRuntime {
  readonly mobileRelayBridge: MobileRelayBridge;
  readonly accountService: MobileRelayAccountService;
  readonly secretStorageBackend: 'native_secure' | 'sandbox_file';
  isRelayUrl(rawUrl?: string): boolean;
  fetchRelay(url: string, init: RequestInit, signal: AbortSignal): Promise<Response>;
  ensureRelayConnected(urlOrOrigin: string, opts?: { forceRefreshPop?: boolean }): Promise<{ ok: boolean; error?: string }>;
  readonly bridgeMethods: {
    clearGatewayCookie(originOrUrl: string): Promise<boolean>;
    relayGetCachedAccountStatus(): Promise<RelayAccountStatusView>;
    relayGetAccountStatus(): Promise<RelayAccountStatusView>;
    relayLogin(input: {
      controlPlaneUrl?: string;
      email: string;
      password: string;
    }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
    relayRequestOtp(input: {
      controlPlaneUrl?: string;
      email: string;
    }): Promise<{
      ok: boolean;
      expiresInSec?: number;
      retryAfterSec?: number;
      requestTag?: string;
      error?: string;
    }>;
    relayVerifyOtp(input: {
      controlPlaneUrl?: string;
      email: string;
      code: string;
    }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
    relayCreatePreAuthKey(input?: {
      ttlSec?: number;
      expectedInstallId?: string;
    }): Promise<{
      ok: boolean;
      preAuthKey?: string;
      expiresAtMs?: number;
      ttlSec?: number;
      error?: string;
    }>;
    relayRenameInstance(input: {
      instanceId: string;
      displayName: string | null;
    }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
    relayUpdateInstanceRoutes(input: {
      instanceId: string;
      endpoints: readonly Partial<GatewayEndpointConfig>[];
      routePolicy?: GatewayRoutePolicy;
    }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
    relayUpsertDirectInstance(input: {
      installId: string;
      hostname?: string;
      displayName?: string | null;
      endpoints: readonly Partial<GatewayEndpointConfig>[];
      routePolicy?: GatewayRoutePolicy;
    }): Promise<{ ok: boolean; instanceId?: string; status?: RelayAccountStatusView; error?: string }>;
    relayUnbindInstance(input: {
      instanceId: string;
    }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
    relayRevokeDevice(input: {
      deviceId: string;
    }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
    relayReauthorizeDevice?(): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
    relayLogout(): Promise<{ ok: boolean }>;
    relayRefreshInstances(): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
    relayConnectInstance(input: {
      instanceId: string;
      gwPubKeyHex?: string;
      keyEpoch?: number;
      label?: string;
    }): Promise<RelayConnectResult>;
    relayDisconnectInstance(instanceId: string): Promise<boolean>;
    relayIsTunnelConnected(instanceId: string): boolean;
    relayPingTunnel(
      instanceId: string,
      timeoutMs?: number,
    ): Promise<{ ok: boolean; connected: boolean; rttMs?: number; lastInboundActivityAt?: number }>;
    relayRpcOpen(wsUrl: string): Promise<number>;
    relayRpcSend(socketId: number, data: string): Promise<boolean>;
    relayRpcClose(socketId: number, code?: number, reason?: string): Promise<void>;
    onRelayRpcEvent(listener: (payload: RelayRpcEventPayload) => void): () => void;
  };
}

function parseJsonSafe<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  // gate-degrade: 密钥库中损坏的 JSON 条目安全忽略并触发重新登录/生成
  } catch {
    return null;
  }
}

function isUnauthorizedRelayError(err: unknown): boolean {
  if (err instanceof RelayAccountError) {
    return err.status === 401;
  }
  return (
    err instanceof Error &&
    err.name === 'RelayAccountError' &&
    'status' in err &&
    (err as { status?: unknown }).status === 401
  );
}

function generateRandomDeviceId(): string {
  const rand = new Uint8Array(12);
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('WebCrypto getRandomValues is unavailable for Relay device identity');
  }
  globalThis.crypto.getRandomValues(rand);
  return bytesToHex(rand);
}

export function isReservedRelaySecretKey(key: string): boolean {
  return typeof key === 'string' && key.trim().toLowerCase().startsWith('relay:');
}

export function assertNonReservedRelaySecretKey(key: string): void {
  if (isReservedRelaySecretKey(key)) {
    throw new Error('Access denied to reserved relay secret key');
  }
}

function isNativeSecureStoragePlugin(candidate: unknown): candidate is NativeSecureStoragePlugin {
  if (!candidate || typeof candidate !== 'object') return false;
  return (
    typeof Reflect.get(candidate, 'get') === 'function' &&
    typeof Reflect.get(candidate, 'set') === 'function' &&
    typeof Reflect.get(candidate, 'remove') === 'function'
  );
}

function resolveCapacitorSecureStoragePlugin(): NativeSecureStoragePlugin | undefined {
  const plugins = Reflect.get(Capacitor, 'Plugins');
  if (!plugins || typeof plugins !== 'object') return undefined;
  for (const pluginName of ['SecureStoragePlugin', 'NativeSecureStorage', 'Keychain']) {
    if (typeof Capacitor.isPluginAvailable === 'function' && !Capacitor.isPluginAvailable(pluginName)) {
      continue;
    }
    const candidate = Reflect.get(plugins, pluginName);
    if (isNativeSecureStoragePlugin(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function createIsolatedRelaySecretStore(
  filesystemApi: Pick<typeof Filesystem, 'readFile' | 'writeFile'>,
  nativeSecureStorage?: NativeSecureStoragePlugin,
): RelaySecretStore {
  const cache = new Map<string, string>();
  let writeQueue: Promise<unknown> = Promise.resolve();
  const enqueueWrite = <T>(task: () => Promise<T>): Promise<T> => {
    const next = writeQueue.then(task, task);
    writeQueue = next.then(
      () => undefined,
      // gate-degrade: 串行写队列链尾吞掉单次写入异常，避免阻塞后续写入
      () => undefined,
    );
    return next;
  };

  const readStoreFile = async (): Promise<Record<string, string>> => {
    try {
      const res = await filesystemApi.readFile({
        path: RELAY_SECRET_STORE_PATH,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      if (typeof res.data !== 'string' || !res.data.trim()) return {};
      const parsed: unknown = JSON.parse(res.data);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    // gate-degrade: 首次运行或 Relay 密钥库不存在时返回空映射
    } catch {
      return {};
    }
  };

  const writeStoreFile = async (data: Record<string, string>): Promise<void> => {
    await filesystemApi.writeFile({
      path: RELAY_SECRET_STORE_PATH,
      data: JSON.stringify(data, null, 2),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  };

  return {
    async getSecret(key: string): Promise<string | null> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return null;
      const memVal = cache.get(normalizedKey);
      if (typeof memVal === 'string') return memVal;
      if (nativeSecureStorage) {
        try {
          const nativeRes = await nativeSecureStorage.get({ key: normalizedKey });
          if (typeof nativeRes?.value === 'string') {
            cache.set(normalizedKey, nativeRes.value);
            return nativeRes.value;
          }
          // gate-degrade: 原生安全存储读取失败时回退到旧沙盒文件迁移校验
        } catch {
          // fall through to legacy sandbox migration check
        }
      }
      try {
        const stored = await readStoreFile();
        const diskVal = stored[normalizedKey];
        if (typeof diskVal === 'string') {
          cache.set(normalizedKey, diskVal);
          if (nativeSecureStorage) {
            try {
              await nativeSecureStorage.set({ key: normalizedKey, value: diskVal });
            // gate-degrade: 迁移写入原生密钥库失败时保留沙盒文件兜底，下次继续重试
            } catch {
              // keep sandbox value if native migration fails
            }
          }
          return diskVal;
        }
        return null;
      // gate-degrade: Relay 密钥库读取失败按缺失处理
      } catch {
        return null;
      }
    },
    async setSecret(key: string, value: string): Promise<boolean> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      cache.set(normalizedKey, value);
      return enqueueWrite(async () => {
        if (nativeSecureStorage) {
          try {
            await nativeSecureStorage.set({ key: normalizedKey, value });
            try {
              const existing = await readStoreFile();
              if (normalizedKey in existing) {
                delete existing[normalizedKey];
                await writeStoreFile(existing);
              }
            // gate-degrade: 清理旧沙盒明文文件失败不影响原生安全存储成功状态
            } catch {
              // ignore cleanup failure on optional legacy file
            }
            return true;
          // gate-degrade: 原生安全存储不可用或抛出异常时降级写入应用沙盒隔离文件
          } catch {
            // fall through to sandbox file when native plugin throws
          }
        }
        try {
          const existing = await readStoreFile();
          existing[normalizedKey] = value;
          await writeStoreFile(existing);
          return true;
        // gate-degrade: 持久化失败保留内存会话并明确返回 false
        } catch {
          return false;
        }
      });
    },
    async deleteSecret(key: string): Promise<boolean> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      return enqueueWrite(async () => {
        const memRemoved = cache.delete(normalizedKey);
        let nativeRemoved = false;
        if (nativeSecureStorage) {
          try {
            await nativeSecureStorage.remove({ key: normalizedKey });
            nativeRemoved = true;
          // gate-degrade: 原生安全存储删除异常时不阻断继续清理旧沙盒文件
          } catch {
            // ignore native remove failure
          }
        }
        try {
          const existing = await readStoreFile();
          if (!(normalizedKey in existing)) {
            return memRemoved || nativeRemoved;
          }
          delete existing[normalizedKey];
          await writeStoreFile(existing);
          return true;
        // gate-degrade: 删除失败保留内存清理
        } catch {
          return memRemoved || nativeRemoved;
        }
      });
    },
  };
}

function extractSetCookieHeaders(headers: Headers): string[] {
  const maybeWithGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof maybeWithGetSetCookie.getSetCookie === 'function') {
    const list = maybeWithGetSetCookie.getSetCookie();
    if (Array.isArray(list)) return list;
  }
  const raw = headers.get('set-cookie');
  if (!raw) return [];
  return raw.split(/,(?=\s*[^=;\s]+=)/);
}

/**
 * 移动端 Relay 账号会话与隧道调度服务（纯 WebCrypto / WebSocket 实现，零 Node 依赖）。
 */
export function createMobileRelayAccountService(deps: {
  relayBridge: MobileRelayBridge;
  secretStore: RelaySecretStore;
  accountClient?: RelayAccountClient;
  transportFactory?: BinaryWsTransportFactory;
  deviceLabel?: string;
  platform?: string;
  appVersion?: string;
  osMajor?: string;
  solveOtpChallenge?: MobileOtpChallengeSolver;
  onDisconnectInstance?: (normInstanceId: string) => void;
  onLogout?: () => void;
}): MobileRelayAccountService {
  const accountClient = deps.accountClient ?? createRelayAccountClient();
  const transportFactory = deps.transportFactory ?? createGlobalBinaryWsTransport;
  const deviceLabel = deps.deviceLabel?.trim() || 'hermes-mobile';
  const rpcSockets = new Map<number, IRpcSocket>();
  const rpcSocketInstances = new Map<number, string>();
  const activePopMeta = new Map<string, { popId: string; regionId: string }>();
  const connectingByInstance = new Map<string, Promise<RelayConnectResult>>();
  let nextSocketId = 1;
  let pinWriteQueue: Promise<void> = Promise.resolve();

  async function generateFreshIdentity(): Promise<StoredClientIdentity> {
    const kp = await generateX25519KeyPairRaw();
    return {
      deviceId: generateRandomDeviceId(),
      privKeyHex: bytesToHex(kp.privateKeyRaw),
      pubKeyHex: bytesToHex(kp.publicKeyRaw),
    };
  }

  async function ensureClientIdentityForUser(
    userId: string,
    overview?: {
      devices?: readonly { deviceId: string; clientPubKeyHex: string; revokedAtMs: number | null }[];
      instances?: readonly { devices?: readonly { deviceId: string; clientPubKeyHex: string; revokedAtMs: number | null }[] }[];
    },
  ): Promise<StoredClientIdentity> {
    const v2Key = `${RELAY_IDENTITY_V2_PREFIX}${userId}`;
    const existingV2 = parseJsonSafe<StoredClientIdentity>(await deps.secretStore.getSecret(v2Key));
    const legacyV1 = isValidStoredRelayIdentity(existingV2)
      ? null
      : parseJsonSafe<StoredClientIdentity>(await deps.secretStore.getSecret(RELAY_IDENTITY_SECRET_KEY));
    return resolveStoredRelayIdentityForOverview({
      existingV2,
      legacyV1,
      overview,
      generateFresh: generateFreshIdentity,
      persistV2: (id) => deps.secretStore.setSecret(v2Key, JSON.stringify(id)),
    });
  }

  async function readIdentityIfPresentForUser(userId?: string): Promise<StoredClientIdentity> {
    if (!userId) return EMPTY_LOGGED_OUT_IDENTITY;
    const existingV2 = parseJsonSafe<StoredClientIdentity>(
      await deps.secretStore.getSecret(`${RELAY_IDENTITY_V2_PREFIX}${userId}`),
    );
    return isValidStoredRelayIdentity(existingV2) ? existingV2 : EMPTY_LOGGED_OUT_IDENTITY;
  }

  async function readStoredSession(): Promise<StoredAccountSession | null> {
    const parsed = parseJsonSafe<StoredAccountSession>(
      await deps.secretStore.getSecret(RELAY_SESSION_SECRET_KEY),
    );
    if (!parsed) return null;
    return {
      ...parsed,
      controlPlaneUrl: migrateLegacyControlPlaneUrl(parsed.controlPlaneUrl),
    };
  }

  async function readStoredAccountCache(): Promise<StoredRelayAccountCache | null> {
    return parseRelayAccountCache(
      await deps.secretStore.getSecret(RELAY_ACCOUNT_CACHE_SECRET_KEY),
    );
  }

  async function writeStoredAccountCache(view: RelayAccountStatusView, userId: string): Promise<void> {
    const payload = serializeRelayAccountCache({
      controlPlaneUrl: view.controlPlaneUrl,
      userId,
      user: view.user,
      instances: view.instances,
      usage: view.usage,
      devices: view.devices,
    });
    await deps.secretStore.setSecret(RELAY_ACCOUNT_CACHE_SECRET_KEY, payload);
  }

  async function clearStoredSession(): Promise<void> {
    await Promise.all([
      deps.secretStore.deleteSecret(RELAY_SESSION_SECRET_KEY),
      deps.secretStore.deleteSecret(RELAY_ACCOUNT_CACHE_SECRET_KEY),
    ]);
  }

  interface PinnedGwKeyEntry {
    gwPubKeyHex: string;
    keyEpoch: number;
  }

  async function readPinnedGwKeys(): Promise<Record<string, PinnedGwKeyEntry>> {
    const parsed = parseJsonSafe<unknown>(
      await deps.secretStore.getSecret(RELAY_PINNED_GW_KEYS_SECRET_KEY),
    );
    const out: Record<string, PinnedGwKeyEntry> = Object.create(null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [k, v] of Object.entries(parsed)) {
      const key = k.trim().toLowerCase();
      if (typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v)) {
        out[key] = { gwPubKeyHex: v.toLowerCase(), keyEpoch: 1 };
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        const obj = v as Record<string, unknown>;
        const pub = typeof obj.gwPubKeyHex === 'string' ? obj.gwPubKeyHex.trim().toLowerCase() : '';
        const epoch = typeof obj.keyEpoch === 'number' && Number.isFinite(obj.keyEpoch) ? obj.keyEpoch : 1;
        if (/^[0-9a-f]{64}$/.test(pub)) {
          out[key] = { gwPubKeyHex: pub, keyEpoch: epoch };
        }
      }
    }
    return out;
  }

  async function savePinnedGwKeys(pins: Record<string, PinnedGwKeyEntry>): Promise<void> {
    await deps.secretStore.setSecret(RELAY_PINNED_GW_KEYS_SECRET_KEY, JSON.stringify(pins));
  }

  function commitPinnedGwKey(normId: string, normGwHex: string, keyEpoch = 1): Promise<void> {
    const run = async (): Promise<void> => {
      const latest = await readPinnedGwKeys();
      const existing = latest[normId];
      if (existing && existing.gwPubKeyHex !== normGwHex && keyEpoch <= existing.keyEpoch) {
        throw new Error(
          `CRITICAL: gwPubKey mismatch for pinned instance "${normId}" (possible MITM key swap)`,
        );
      }
      if (!existing || existing.gwPubKeyHex !== normGwHex || keyEpoch > existing.keyEpoch) {
        latest[normId] = { gwPubKeyHex: normGwHex, keyEpoch: Math.max(1, keyEpoch) };
        await savePinnedGwKeys(latest);
      }
    };
    const next = pinWriteQueue.then(run, run);
    pinWriteQueue = next.then(
      () => undefined,
      // gate-degrade: 串行写队列链尾吞掉单次写入失败，避免阻塞后续 pin 写入
      () => undefined,
    );
    return next;
  }

  function removePinnedGwKey(normId: string): Promise<void> {
    const run = async (): Promise<void> => {
      const latest = await readPinnedGwKeys();
      if (!(normId in latest)) return;
      delete latest[normId];
      await savePinnedGwKeys(latest);
    };
    const next = pinWriteQueue.then(run, run);
    pinWriteQueue = next.then(
      () => undefined,
      // gate-degrade: 串行写队列链尾吞掉单次写入失败，避免阻塞后续 pin 清理
      () => undefined,
    );
    return next;
  }

  function closeAllRpcSockets(): void {
    for (const sock of rpcSockets.values()) {
      try {
        sock.close(1000, 'logout');
      // gate-degrade: 退出清理时单个已关闭 socket 抛错不阻断其余清理
      } catch {
        // ignore close error
      }
    }
    rpcSockets.clear();
    rpcSocketInstances.clear();
  }

  function closeRpcSocketsForInstance(normId: string, code: number, reason: string): void {
    for (const [socketId, ownerInst] of Array.from(rpcSocketInstances.entries())) {
      if (ownerInst !== normId) continue;
      const sock = rpcSockets.get(socketId);
      rpcSockets.delete(socketId);
      rpcSocketInstances.delete(socketId);
      if (!sock) continue;
      try {
        sock.close(code, reason);
      // gate-degrade: 隧道失效关闭 RPC socket 异常不阻断其余清理
      } catch {
        // ignore close error
      }
    }
  }

  const INTERACTIVE_AUTH_ME_TIMEOUT_MS = 5_000;

  async function buildStatusFromSession(
    session: StoredAccountSession | null,
    interactiveAuth = false,
  ): Promise<RelayAccountStatusView> {
    if (!session) {
      return buildCachedRelayAccountStatus({
        session: null,
        identity: EMPTY_LOGGED_OUT_IDENTITY,
        cache: null,
        defaultControlPlaneUrl: DEFAULT_RELAY_CONTROL_PLANE_URL,
      });
    }
    try {
      const me = await accountClient.getMe({
        controlPlaneUrl: session.controlPlaneUrl,
        sessionToken: session.sessionToken,
        ...(interactiveAuth ? { timeoutMs: INTERACTIVE_AUTH_ME_TIMEOUT_MS, maxRetries: 1 } : {}),
      });
      const identity = await ensureClientIdentityForUser(session.userId, me);
      const view = buildRelayAccountStatusFromOverview({
        controlPlaneUrl: session.controlPlaneUrl,
        identity,
        overview: me,
      });
      await writeStoredAccountCache(view, session.userId);
      return view;
    } catch (err) {
      if (isUnauthorizedRelayError(err)) {
        await clearStoredSession();
        return buildCachedRelayAccountStatus({
          session: null,
          identity: EMPTY_LOGGED_OUT_IDENTITY,
          cache: null,
          defaultControlPlaneUrl: session.controlPlaneUrl,
        });
      }
      const msg = formatRelayFetchError(err);
      const [cache, identity] = await Promise.all([
        readStoredAccountCache(),
        ensureClientIdentityForUser(session.userId),
      ]);
      return buildOfflineRelayAccountStatus({ session, identity, cache, error: msg });
    }
  }

  async function saveAccountSession(
    controlPlaneUrl: string,
    loginRes: RelayLoginResult,
  ): Promise<StoredAccountSession> {
    const session: StoredAccountSession = {
      controlPlaneUrl,
      sessionToken: loginRes.sessionToken,
      userId: loginRes.user.userId,
      email: loginRes.user.email,
      displayName: loginRes.user.displayName,
      policyId: loginRes.user.policyId,
      expiresAtMs: loginRes.expiresAtMs,
    };
    await deps.secretStore.setSecret(RELAY_SESSION_SECRET_KEY, JSON.stringify(session));
    return session;
  }

  async function completeSessionAuth(
    rawControlPlaneUrl: string | undefined,
    authenticate: (controlPlaneUrl: string) => Promise<RelayLoginResult>,
  ): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }> {
    try {
      const controlPlaneUrl = normalizeControlPlaneUrl(rawControlPlaneUrl);
      const loginRes = await authenticate(controlPlaneUrl);
      const session = await saveAccountSession(controlPlaneUrl, loginRes);
      const status = await buildStatusFromSession(session, true);
      return { ok: true, status };
    } catch (err) {
      return {
        ok: false,
        error: formatRelayFetchError(err),
      };
    }
  }

  async function handleAuthMutationError(
    err: unknown,
    controlPlaneUrl = DEFAULT_RELAY_CONTROL_PLANE_URL,
  ): Promise<{ ok: false; status?: RelayAccountStatusView; error: string }> {
    let status: RelayAccountStatusView | undefined;
    if (isUnauthorizedRelayError(err)) {
      await clearStoredSession();
      status = buildCachedRelayAccountStatus({
        session: null,
        identity: EMPTY_LOGGED_OUT_IDENTITY,
        cache: null,
        defaultControlPlaneUrl: controlPlaneUrl,
      });
    }
    return { ok: false, ...(status ? { status } : {}), error: formatRelayFetchError(err) };
  }

  async function runAuthenticatedStatusMutation(
    mutate: (session: StoredAccountSession) => Promise<void>,
  ): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }> {
    const session = await readStoredSession();
    if (!session) return { ok: false, error: 'Relay account not logged in' };
    try {
      await mutate(session);
      const status = await buildStatusFromSession(session);
      return status.error ? { ok: false, status, error: status.error } : { ok: true, status };
    } catch (err) {
      return handleAuthMutationError(err, session.controlPlaneUrl);
    }
  }

  const service: MobileRelayAccountService = {
    async getCachedStatus() {
      const [session, cache] = await Promise.all([
        readStoredSession(),
        readStoredAccountCache(),
      ]);
      const identity = await readIdentityIfPresentForUser(session?.userId);
      return buildCachedRelayAccountStatus({
        session,
        identity,
        cache,
        defaultControlPlaneUrl: DEFAULT_RELAY_CONTROL_PLANE_URL,
      });
    },

    async getStatus() {
      const session = await readStoredSession();
      return buildStatusFromSession(session);
    },

    async login(input) {
      return completeSessionAuth(input.controlPlaneUrl, (controlPlaneUrl) =>
        accountClient.login({
          controlPlaneUrl,
          email: input.email,
          password: input.password,
        }),
      );
    },

    async requestOtp(input) {
      try {
        const controlPlaneUrl = normalizeControlPlaneUrl(input.controlPlaneUrl);
        let turnstileToken: string | undefined;
        let challengeAttempts = 0;

        while (true) {
          try {
            const effectiveLocale =
              input.locale?.trim() ||
              (typeof document !== 'undefined' ? document.documentElement?.lang?.trim() : '');
            const res = await accountClient.requestOtp({
              controlPlaneUrl,
              email: input.email,
              ...(turnstileToken ? { turnstileToken } : {}),
              platform: deps.platform || 'mobile',
              ...(deps.appVersion ? { appVersion: deps.appVersion } : {}),
              ...(effectiveLocale ? { locale: effectiveLocale } : {}),
            });
            return {
              ok: res.ok ?? true,
              expiresInSec: res.expiresInSec,
              ...(typeof res.retryAfterSec === 'number' ? { retryAfterSec: res.retryAfterSec } : {}),
              ...(res.requestTag ? { requestTag: res.requestTag } : {}),
            };
          } catch (err) {
            const challenge = parseOtpChallengeError(err);
            if (challenge && deps.solveOtpChallenge && challengeAttempts < 2) {
              challengeAttempts += 1;
              const solvedToken = await deps.solveOtpChallenge({
                controlPlaneUrl,
                challengeUrl: challenge.challengeUrl,
                siteKey: challenge.siteKey,
                reason: challenge.reason,
              });
              if (!solvedToken) {
                return { ok: false, error: 'CHALLENGE_CANCELLED' };
              }
              turnstileToken = solvedToken;
              continue;
            }
            const retryAfterSec = parseOtpRateLimitRetryAfter(err);
            return {
              ok: false,
              ...(retryAfterSec !== null ? { retryAfterSec } : {}),
              error: formatRelayFetchError(err),
            };
          }
        }
      } catch (err) {
        return {
          ok: false,
          error: formatRelayFetchError(err),
        };
      }
    },

    async verifyOtp(input) {
      return completeSessionAuth(input.controlPlaneUrl, (controlPlaneUrl) =>
        accountClient.verifyOtp({
          controlPlaneUrl,
          email: input.email,
          code: input.code,
        }),
      );
    },

    async createPreAuthKey(input) {
      const session = await readStoredSession();
      if (!session) {
        return { ok: false, error: 'Relay account not logged in' };
      }
      try {
        const res = await accountClient.createPreAuthKey({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          ttlSec: input?.ttlSec,
          ...(input?.expectedInstallId ? { expectedInstallId: input.expectedInstallId } : {}),
        });
        return {
          ok: true,
          preAuthKey: res.preAuthKey,
          expiresAtMs: res.expiresAtMs,
          ttlSec: res.ttlSec,
        };
      } catch (err) {
        return handleAuthMutationError(err, session.controlPlaneUrl);
      }
    },

    async renameInstance(input) {
      return runAuthenticatedStatusMutation(async (session) => {
        await accountClient.renameInstance({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          instanceId: input.instanceId,
          displayName: input.displayName,
        });
      });
    },

    async updateInstanceRoutes(input) {
      return runAuthenticatedStatusMutation(async (session) => {
        await accountClient.updateInstanceRoutes({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          instanceId: input.instanceId,
          endpoints: input.endpoints,
          routePolicy: input.routePolicy,
        });
      });
    },

    async upsertDirectInstance(input) {
      const session = await readStoredSession();
      if (!session) {
        return { ok: false, error: 'Relay account not logged in' };
      }
      try {
        const upserted = await accountClient.upsertDirectInstance({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          installId: input.installId,
          hostname: input.hostname,
          displayName: input.displayName,
          endpoints: input.endpoints,
          routePolicy: input.routePolicy,
        });
        const status = await buildStatusFromSession(session);
        return { ok: true, instanceId: upserted.instanceId, status };
      } catch (err) {
        return handleAuthMutationError(err, session.controlPlaneUrl);
      }
    },

    async unbindInstance(input) {
      return runAuthenticatedStatusMutation(async (session) => {
        await accountClient.unbindInstance({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          instanceId: input.instanceId,
        });
        service.disconnectInstance(input.instanceId);
        deps.relayBridge.manager?.clearPinnedGwKey?.(input.instanceId);
        await removePinnedGwKey(input.instanceId.trim().toLowerCase());
      });
    },

    async revokeDevice(input) {
      return runAuthenticatedStatusMutation(async (session) => {
        await accountClient.revokeUserDevice({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          deviceId: input.deviceId,
        });
      });
    },

    async logout() {
      const session = await readStoredSession();
      if (session) {
        try {
          await accountClient.logout({
            controlPlaneUrl: session.controlPlaneUrl,
            sessionToken: session.sessionToken,
          });
        // gate-degrade: 控制面离线时仍必须清理本地会话凭据与隧道
        } catch {
          // ignore remote logout error
        }
      }
      await clearStoredSession();
      closeAllRpcSockets();
      activePopMeta.clear();
      connectingByInstance.clear();
      deps.relayBridge.disposeAll();
      deps.onLogout?.();
      return { ok: true };
    },

    async reauthorizeThisDevice() {
      const session = await readStoredSession();
      if (!session) {
        return { ok: false, error: 'Relay account not logged in' };
      }
      closeAllRpcSockets();
      activePopMeta.clear();
      connectingByInstance.clear();
      deps.relayBridge.disposeAll();
      try {
        const me = await accountClient.getMe({ controlPlaneUrl: session.controlPlaneUrl, sessionToken: session.sessionToken });
        return await authorizeRotatedRelayIdentity({
          session,
          controlPlaneUrl: session.controlPlaneUrl,
          instances: me.instances,
          generateFresh: generateFreshIdentity,
          persistV2: (id) => deps.secretStore.setSecret(`${RELAY_IDENTITY_V2_PREFIX}${session.userId}`, JSON.stringify(id)),
          authorizeDevice: (instanceId, id) => accountClient.authorizeDevice({
            controlPlaneUrl: session.controlPlaneUrl, sessionToken: session.sessionToken, instanceId,
            deviceId: id.deviceId, clientPubKeyHex: id.pubKeyHex, label: deviceLabel, platform: deps.platform || 'mobile',
            ...(deps.appVersion ? { appVersion: deps.appVersion } : {}), ...(deps.osMajor ? { osMajor: deps.osMajor } : {}),
          }),
          logoutRemote: () => accountClient.logout({ controlPlaneUrl: session.controlPlaneUrl, sessionToken: session.sessionToken }),
          clearSession: clearStoredSession,
          isUnauthorizedError: isUnauthorizedRelayError,
          buildStatusFromSession,
          buildSignedOutStatus: (identity) => buildCachedRelayAccountStatus({
            session: null, identity, cache: null, defaultControlPlaneUrl: session.controlPlaneUrl,
          }),
        });
      } catch (err) {
        return handleAuthMutationError(err, session.controlPlaneUrl);
      }
    },

    async refreshInstances() {
      const session = await readStoredSession();
      const status = await buildStatusFromSession(session);
      return status.error ? { ok: false, status, error: status.error } : { ok: true, status };
    },

    async connectInstance(input) {
      const session = await readStoredSession();
      if (!session) {
        return { ok: false, error: 'Relay account not logged in' };
      }
      const normId = input.instanceId.trim().toLowerCase();
      const prevPopId = input.forceRefreshPop ? activePopMeta.get(normId)?.popId : undefined;
      if (input.forceRefreshPop) {
        activePopMeta.delete(normId);
        deps.relayBridge.manager.disposeSession(input.instanceId);
      } else {
        const existing = deps.relayBridge.manager.getClient(normId);
        if (existing?.isConnected()) {
          return {
            ok: true,
            instanceId: input.instanceId,
            gatewayUrl: buildRelaySyntheticOrigin(input.instanceId),
            ...(activePopMeta.get(normId) ?? {}),
          };
        }
      }
      const inflight = connectingByInstance.get(normId);
      if (inflight) {
        return inflight;
      }

      const task = (async (): Promise<RelayConnectResult> => {
        try {
          let meOverview: Awaited<ReturnType<RelayAccountClient['getMe']>> | undefined;
          let identity = await readIdentityIfPresentForUser(session.userId);
          let gwPubKeyHex = input.gwPubKeyHex?.trim() || '';
          let remoteKeyEpoch = input.keyEpoch;
          if (!gwPubKeyHex || !identity.deviceId) {
            meOverview = await accountClient.getMe({
              controlPlaneUrl: session.controlPlaneUrl,
              sessionToken: session.sessionToken,
            });
            identity = await ensureClientIdentityForUser(session.userId, meOverview);
            if (!gwPubKeyHex) {
              const found = meOverview.instances.find((i) => i.instanceId.trim().toLowerCase() === normId);
              if (!found) {
                return { ok: false, error: `Gateway instance not found: ${input.instanceId}`, code: 'RELAY_NOT_ENROLLED' };
              }
              gwPubKeyHex = found.gwPubKeyHex;
              if (remoteKeyEpoch === undefined) remoteKeyEpoch = found.keyEpoch ?? 1;
            }
          }

          const normGwHex = gwPubKeyHex.trim().toLowerCase();
          if (!/^[0-9a-f]{64}$/.test(normGwHex)) {
            return { ok: false, error: `Invalid gwPubKeyHex for instance "${normId}"` };
          }
          const pins = await readPinnedGwKeys();
          const pinned = pins[normId];
          if (pinned && pinned.gwPubKeyHex !== normGwHex && remoteKeyEpoch === undefined) {
            const me = await accountClient.getMe({
              controlPlaneUrl: session.controlPlaneUrl,
              sessionToken: session.sessionToken,
            });
            const found = me.instances.find((i) => i.instanceId.trim().toLowerCase() === normId);
            if (found && found.gwPubKeyHex.trim().toLowerCase() === normGwHex) {
              remoteKeyEpoch = found.keyEpoch ?? 1;
            }
          }
          const effectiveEpoch = remoteKeyEpoch ?? pinned?.keyEpoch ?? 1;
          if (pinned && pinned.gwPubKeyHex !== normGwHex) {
            if (effectiveEpoch <= pinned.keyEpoch) {
              return {
                ok: false,
                error: `CRITICAL: gwPubKey mismatch for pinned instance "${normId}" (possible MITM key swap)`,
              };
            }
            deps.relayBridge.manager?.clearPinnedGwKey?.(input.instanceId);
          }

          await accountClient.authorizeDevice({
            controlPlaneUrl: session.controlPlaneUrl,
            sessionToken: session.sessionToken,
            instanceId: input.instanceId,
            deviceId: identity.deviceId,
            clientPubKeyHex: identity.pubKeyHex,
            label: input.label?.trim() || deviceLabel,
            platform: deps.platform || 'mobile',
            ...(deps.appVersion ? { appVersion: deps.appVersion } : {}),
            ...(deps.osMajor ? { osMajor: deps.osMajor } : {}),
          });

          const assign = await accountClient.assignClientTicket({
            controlPlaneUrl: session.controlPlaneUrl,
            sessionToken: session.sessionToken,
            instanceId: input.instanceId,
            deviceId: identity.deviceId,
            clientPubKeyHex: identity.pubKeyHex,
            ...(prevPopId ? { excludePopIds: [prevPopId] } : {}),
          });

          const client = deps.relayBridge.registerSession({
            instanceId: input.instanceId,
            popWsUrl: assign.primaryPop.wsUrl,
            popTicket: base64ToBytes(assign.popTicketB64),
            clientPrivKey: hexToBytes(identity.privKeyHex),
            clientPubKey: hexToBytes(identity.pubKeyHex),
            gwPubKey: hexToBytes(normGwHex),
            transportFactory,
            onDisplaced: () => {
              activePopMeta.delete(normId);
              closeRpcSocketsForInstance(normId, 4009, 'SESSION_DISPLACED');
            },
            onRevoked: () => {
              activePopMeta.delete(normId);
              closeRpcSocketsForInstance(normId, 4003, 'DEVICE_REVOKED');
            },
            onTunnelInvalidated: () => {
              activePopMeta.delete(normId);
              if (deps.relayBridge.manager.getClient?.(normId) === client) {
                deps.relayBridge.manager.disposeSession(input.instanceId);
              }
            },
          });
          try {
            await client.connect();
          } catch (connectErr) {
            if (deps.relayBridge.manager.getClient?.(normId) === client) {
              deps.relayBridge.manager.disposeSession(input.instanceId);
            }
            throw connectErr;
          }
          await commitPinnedGwKey(normId, normGwHex, effectiveEpoch);
          activePopMeta.set(normId, {
            popId: assign.primaryPop.popId,
            regionId: assign.primaryPop.regionId,
          });

          return {
            ok: true,
            instanceId: input.instanceId,
            gatewayUrl: buildRelaySyntheticOrigin(input.instanceId),
            popId: assign.primaryPop.popId,
            regionId: assign.primaryPop.regionId,
          };
        } catch (err) {
          if (isUnauthorizedRelayError(err)) {
            await clearStoredSession();
          }
          const code = err instanceof RelayAccountError ? err.code : undefined;
          const status = err instanceof RelayAccountError ? err.status : undefined;
          return {
            ok: false,
            error: formatRelayFetchError(err),
            ...(code ? { code } : {}),
            ...(typeof status === 'number' ? { status } : {}),
          };
        }
      })().finally(() => {
        if (connectingByInstance.get(normId) === task) {
          connectingByInstance.delete(normId);
        }
      });

      connectingByInstance.set(normId, task);
      return task;
    },

    disconnectInstance(instanceId) {
      const normId = instanceId.trim().toLowerCase();
      connectingByInstance.delete(normId);
      activePopMeta.delete(normId);
      deps.onDisconnectInstance?.(normId);
      return deps.relayBridge.manager.disposeSession(instanceId);
    },

    async reconnectActiveInstances() {
      const instanceIds = Array.from(activePopMeta.keys());
      for (const normId of instanceIds) {
        if (deps.relayBridge.manager.getClient(normId)?.isConnected()) {
          continue;
        }
        try {
          await service.connectInstance({ instanceId: normId });
        // gate-degrade: 单个实例恢复失败不阻断其余实例重连
        } catch {
          // ignore individual reconnect failure
        }
      }
    },

    async openRpcSocket(wsUrl, emitEvent) {
      const parsed = parseRelaySyntheticOrigin(wsUrl);
      if (parsed && !deps.relayBridge.manager.getClient(parsed.instanceId)?.isConnected()) {
        const res = await service.connectInstance({ instanceId: parsed.instanceId });
        if (!res.ok) {
          throw new Error(res.error || 'Relay tunnel connect failed');
        }
      }
      const socketId = nextSocketId;
      nextSocketId += 1;
      const sock = deps.relayBridge.openRpcSocket(wsUrl);
      rpcSockets.set(socketId, sock);
      const normInst = parsed?.instanceId.trim().toLowerCase() ?? '';
      if (normInst) {
        rpcSocketInstances.set(socketId, normInst);
      }

      sock.onopen = () => {
        emitEvent({ socketId, kind: 'open' });
      };
      sock.onmessage = (ev) => {
        const msg: { data?: unknown } = ev;
        const data = typeof msg.data === 'string' ? msg.data : String(msg.data ?? '');
        emitEvent({ socketId, kind: 'message', data });
      };
      sock.onerror = () => {
        emitEvent({ socketId, kind: 'error', message: 'Relay RPC socket error' });
      };
      sock.onclose = (ev?: unknown) => {
        const closeEv = ev as { code?: number; reason?: string } | undefined;
        rpcSockets.delete(socketId);
        rpcSocketInstances.delete(socketId);
        emitEvent({
          socketId,
          kind: 'close',
          ...(closeEv?.code !== undefined ? { code: closeEv.code } : {}),
          ...(closeEv?.reason ? { reason: closeEv.reason } : {}),
        });
      };
      return socketId;
    },

    sendRpcSocket(socketId, data) {
      const sock = rpcSockets.get(socketId);
      if (!sock) return false;
      sock.send(data);
      return true;
    },

    closeRpcSocket(socketId, code, reason) {
      const sock = rpcSockets.get(socketId);
      if (!sock) return;
      rpcSockets.delete(socketId);
      rpcSocketInstances.delete(socketId);
      sock.close(code, reason);
    },

    disposeAll() {
      closeAllRpcSockets();
      activePopMeta.clear();
      connectingByInstance.clear();
      deps.relayBridge.disposeAll();
      deps.onLogout?.();
    },
  };

  return service;
}

/**
 * 组装移动端 Relay 运行时（隔离密钥库、实例作用域 CookieJar、隧道 fetch 与 Bridge 方法面）。
 */
export function createMobileRelayRuntime(deps: {
  filesystemApi: Pick<typeof Filesystem, 'readFile' | 'writeFile'>;
  deviceLabel: string;
  platform?: string;
  appVersion?: string;
  osMajor?: string;
  solveOtpChallenge?: MobileOtpChallengeSolver;
  accountClient?: RelayAccountClient;
  transportFactory?: BinaryWsTransportFactory;
  nativeSecureStorage?: NativeSecureStoragePlugin;
}): MobileRelayRuntime {
  const resolvedNativeSecure = deps.nativeSecureStorage ?? resolveCapacitorSecureStoragePlugin();
  const secretStorageBackend: 'native_secure' | 'sandbox_file' = resolvedNativeSecure
    ? 'native_secure'
    : 'sandbox_file';
  const cookieJar = new Map<string, Map<string, string>>();
  const rpcListeners = new Set<(payload: RelayRpcEventPayload) => void>();

  const captureCookies = (url: string, res: Response): void => {
    const parsedRelay = parseRelaySyntheticOrigin(url);
    if (!parsedRelay) return;
    const rawCookies = getRelayRawSetCookieHeaders(res);
    const setCookies = rawCookies.length > 0 ? rawCookies : extractSetCookieHeaders(res.headers);
    if (setCookies.length === 0) return;
    let jar = cookieJar.get(parsedRelay.instanceId);
    if (!jar) {
      jar = new Map<string, string>();
      cookieJar.set(parsedRelay.instanceId, jar);
    }
    for (const rawCookie of setCookies) {
      const firstSegment = rawCookie.split(';')[0] ?? '';
      const eqIdx = firstSegment.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = firstSegment.slice(0, eqIdx).trim();
      const value = firstSegment.slice(eqIdx + 1).trim();
      if (!name) continue;
      const isDelete =
        !value ||
        /;\s*max-age\s*=\s*0(?:\s*;|\s*$)/i.test(rawCookie) ||
        /;\s*max-age\s*=\s*-/i.test(rawCookie);
      if (isDelete) jar.delete(name);
      else jar.set(name, value);
    }
  };

  const buildCookieHeader = (instanceId: string): string => {
    const jar = cookieJar.get(instanceId);
    if (!jar || jar.size === 0) return '';
    return Array.from(jar.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  };

  const emitRpcEvent = (payload: RelayRpcEventPayload): void => {
    for (const listener of rpcListeners) {
      try {
        listener(payload);
      // gate-degrade: 单个 RPC 监听器异常不影响其他监听器分发
      } catch {
        // ignore listener failure
      }
    }
  };

  let accountService: MobileRelayAccountService | null = null;
  const mobileRelayBridge = createMobileRelayBridge({
    onResumeReconnect: () => accountService?.reconnectActiveInstances(),
  });
  accountService = createMobileRelayAccountService({
    relayBridge: mobileRelayBridge,
    secretStore: createIsolatedRelaySecretStore(deps.filesystemApi, resolvedNativeSecure),
    accountClient: deps.accountClient,
    transportFactory: deps.transportFactory,
    deviceLabel: deps.deviceLabel,
    platform: deps.platform,
    appVersion: deps.appVersion,
    osMajor: deps.osMajor,
    solveOtpChallenge: deps.solveOtpChallenge,
    onDisconnectInstance: (normId) => {
      cookieJar.delete(normId);
    },
    onLogout: () => {
      cookieJar.clear();
    },
  });
  const activeService = accountService;

  return {
    mobileRelayBridge,
    accountService: activeService,
    secretStorageBackend,
    isRelayUrl: (rawUrl) => mobileRelayBridge.isRelayUrl(rawUrl),
    async fetchRelay(url, init, signal) {
      const parsedRelay = parseRelaySyntheticOrigin(url);
      if (!parsedRelay) {
        return mobileRelayBridge.fetchImpl(url, { ...init, signal });
      }
      const headerMap: Record<string, string> = {};
      if (init.headers instanceof Headers) {
        init.headers.forEach((value, name) => {
          headerMap[name] = value;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [name, value] of init.headers) {
          headerMap[String(name)] = String(value);
        }
      } else if (init.headers) {
        for (const [name, value] of Object.entries(init.headers)) {
          if (value !== undefined) headerMap[name] = String(value);
        }
      }
      if (!Object.keys(headerMap).some((k) => k.toLowerCase() === 'cookie')) {
        const cookieHeader = buildCookieHeader(parsedRelay.instanceId);
        if (cookieHeader) {
          headerMap['Cookie'] = cookieHeader;
        }
      }
      const res = await mobileRelayBridge.fetchImpl(url, { ...init, headers: headerMap, signal });
      captureCookies(url, res);
      return res;
    },
    async ensureRelayConnected(urlOrOrigin, opts) {
      const parsedRelay = parseRelaySyntheticOrigin(urlOrOrigin);
      if (!parsedRelay) {
        return { ok: true };
      }
      if (!opts?.forceRefreshPop && mobileRelayBridge.manager.getClient(parsedRelay.instanceId)?.isConnected()) {
        return { ok: true };
      }
      const res = await activeService.connectInstance({
        instanceId: parsedRelay.instanceId,
        ...(opts?.forceRefreshPop ? { forceRefreshPop: true } : {}),
      });
      return res.ok ? { ok: true } : { ok: false, error: res.error };
    },
    bridgeMethods: {
      async clearGatewayCookie(originOrUrl) {
        const parsedRelay = parseRelaySyntheticOrigin(originOrUrl);
        return parsedRelay ? cookieJar.delete(parsedRelay.instanceId) : false;
      },
      relayGetCachedAccountStatus: () => activeService.getCachedStatus(),
      relayGetAccountStatus: () => activeService.getStatus(),
      relayLogin: (input) => activeService.login(input),
      relayRequestOtp: (input) => activeService.requestOtp(input),
      relayVerifyOtp: (input) => activeService.verifyOtp(input),
      relayCreatePreAuthKey: (input) => activeService.createPreAuthKey(input),
      relayRenameInstance: (input) => activeService.renameInstance(input),
      relayUpdateInstanceRoutes: (input) => activeService.updateInstanceRoutes(input),
      relayUpsertDirectInstance: (input) => activeService.upsertDirectInstance(input),
      relayUnbindInstance: (input) => activeService.unbindInstance(input),
      relayRevokeDevice: (input) => activeService.revokeDevice(input),
      relayReauthorizeDevice: () => activeService.reauthorizeThisDevice(),
      relayLogout: () => activeService.logout(),
      relayRefreshInstances: () => activeService.refreshInstances(),
      relayConnectInstance: (input) => activeService.connectInstance(input),
      relayDisconnectInstance: async (instanceId) => activeService.disconnectInstance(instanceId),
      relayIsTunnelConnected: (instanceId) =>
        Boolean(mobileRelayBridge.manager.getClient(instanceId.trim().toLowerCase())?.isConnected()),
      relayPingTunnel: async (instanceId, timeoutMs = 5_000) => {
        const client = mobileRelayBridge.manager.getClient(instanceId.trim().toLowerCase());
        if (!client || !client.isConnected()) {
          return { ok: false, connected: false };
        }
        try {
          const rttMs = await client.ping(timeoutMs);
          return {
            ok: true,
            connected: client.isConnected(),
            rttMs,
            lastInboundActivityAt: client.getLastInboundActivityAt(),
          };
        // gate-degrade: 移动端 Yamux ping 超时返回活性失败供上层看门狗判定
        } catch {
          return {
            ok: false,
            connected: client.isConnected(),
            lastInboundActivityAt: client.getLastInboundActivityAt(),
          };
        }
      },
      relayRpcOpen: (wsUrl) => activeService.openRpcSocket(wsUrl, emitRpcEvent),
      relayRpcSend: async (socketId, data) => activeService.sendRpcSocket(socketId, data),
      relayRpcClose: async (socketId, code, reason) => activeService.closeRpcSocket(socketId, code, reason),
      onRelayRpcEvent: (listener) => {
        rpcListeners.add(listener);
        return () => {
          rpcListeners.delete(listener);
        };
      },
    },
  };
}
