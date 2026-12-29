import crypto from 'node:crypto';
import os from 'node:os';
import {
  authorizeRotatedRelayIdentity,
  base64ToBytes,
  buildCachedRelayAccountStatus,
  buildOfflineRelayAccountStatus,
  buildRelayAccountStatusFromOverview,
  buildRelaySyntheticOrigin,
  bytesToHex,
  createPinnedRelayGwKeyStore,
  createRelayAccountClient,
  createRelayAccountStorageAdapter,
  createRelayInstanceAccessLock,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  formatRelayFetchError,
  generateX25519KeyPairRaw,
  hexToBytes,
  isStoredRelayIdentityRevokedInOverview,
  isUnauthorizedRelayAccountError,
  normalizeControlPlaneUrl,
  parseOtpChallengeError,
  parseOtpRateLimitRetryAfter,
  parseRelayClientQuotaError,
  parseRelayGatewayQuotaError,
  parseRelayRateLimitError,
  parseRelaySyntheticOrigin,
  readRelayAccountErrorMeta,
  RELAY_ACCOUNT_CACHE_SECRET_KEY,
  RELAY_SESSION_INVALIDATED_ERROR,
  RelayAccountError,
  resolveRelayRpcTerminalError,
  type BinaryWsTransportFactory,
  type GatewayEndpointConfig,
  type GatewayRoutePolicy,
  type IRpcSocket,
  type RelayAccountClient,
  type RelayAccountStatusView,
  type RelayClientQuotaLimitInfo,
  type RelayGatewayQuotaLimitInfo,
  type RelayLoginResult,
  type StoredRelayAccountSession,
  type StoredRelayClientIdentity,
} from '@hermes-flux/core';
import { createNodeBinaryWsTransport } from './nodeBinaryWsTransport.js';
import type { OtpChallengeSolver } from './otpChallengeWindow.js';
import { createControlPlaneFetch } from './controlPlaneFetch.js';
import type { DesktopRelayHostBridge } from './relayHostBridge.js';
import type { SecretStore } from './secretStore.js';

const RELAY_IDENTITY_SECRET_KEY = 'relay:client-identity:v1';
const RELAY_IDENTITY_V2_PREFIX = 'relay:client-identity:v2:';
const RELAY_SESSION_SECRET_KEY = 'relay:account-session:v1';
const RELAY_PINNED_GW_KEYS_SECRET_KEY = 'relay:pinned-gw-keys:v1';

const EMPTY_LOGGED_OUT_IDENTITY: StoredClientIdentity = {
  deviceId: '',
  privKeyHex: '',
  pubKeyHex: '',
};

function resolveDesktopOsLabel(platform: string): string {
  switch (platform) {
    case 'darwin':
      return 'macOS';
    case 'win32':
      return 'Windows';
    case 'web':
      return 'Web';
    default:
      return 'Linux';
  }
}

function resolveDefaultControlPlaneUrl(): string {
  const override = (process.env.FLUX_RELAY_CONTROL_PLANE_URL || '').trim();
  return override || DEFAULT_RELAY_CONTROL_PLANE_URL;
}

type StoredClientIdentity = StoredRelayClientIdentity;
type StoredAccountSession = StoredRelayAccountSession;
export type { RelayAccountStatusView };

export interface RelayConnectResult {
  readonly ok: boolean;
  readonly instanceId?: string;
  readonly gatewayUrl?: string;
  readonly popId?: string;
  readonly regionId?: string;
  readonly error?: string;
  readonly code?: string;
  readonly status?: number;
  readonly quotaLimit?: RelayClientQuotaLimitInfo;
  readonly gatewayQuotaLimit?: RelayGatewayQuotaLimitInfo;
}

export interface RelayUpdateGatewayAccessActionResult {
  readonly ok: boolean;
  readonly limit?: number;
  readonly admittedCount?: number;
  readonly admittedInstanceIds?: readonly string[];
  readonly pausedInstanceIds?: readonly string[];
  readonly stoppedInstanceIds?: readonly string[];
  readonly status?: RelayAccountStatusView;
  readonly error?: string;
  readonly code?: string;
  readonly statusCode?: number;
  readonly retryAfterSec?: number | null;
}

export interface RelayDisconnectSessionActionResult {
  readonly ok: boolean;
  readonly deviceId?: string;
  readonly disconnectedCount?: number;
  readonly error?: string;
  readonly status?: number;
  readonly code?: string;
  readonly retryAfterSec?: number | null;
  readonly accountStatus?: RelayAccountStatusView;
}

export interface RelayRpcEventPayload {
  readonly socketId: number;
  readonly kind: 'open' | 'message' | 'error' | 'close';
  readonly data?: string;
  readonly message?: string;
  readonly code?: number;
  readonly reason?: string;
}

export interface DesktopRelayAccountService {
  getCachedStatus(): Promise<RelayAccountStatusView>;
  getStatus(): Promise<RelayAccountStatusView>;
  login(input: {
    controlPlaneUrl?: string;
    email: string;
    password: string;
  }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  requestOtp(input: {
    controlPlaneUrl?: string;
    email: string;
    locale?: string;
  }): Promise<{
    ok: boolean;
    expiresInSec?: number;
    retryAfterSec?: number;
    requestTag?: string;
    error?: string;
  }>;
  verifyOtp(input: {
    controlPlaneUrl?: string;
    email: string;
    code: string;
  }): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  createPreAuthKey(input?: {
    ttlSec?: number;
    expectedInstallId?: string;
  }): Promise<{
    ok: boolean;
    preAuthKey?: string;
    expiresAtMs?: number;
    ttlSec?: number;
    error?: string;
  }>;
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
  disconnectSession(input: {
    deviceId: string;
  }): Promise<RelayDisconnectSessionActionResult>;
  updateGatewayAccess(input: {
    admittedInstanceIds: readonly string[];
  }): Promise<RelayUpdateGatewayAccessActionResult>;
  reauthorizeThisDevice(): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  logout(): Promise<{ ok: boolean }>;
  refreshInstances(): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>;
  connectInstance(input: {
    instanceId: string;
    gwPubKeyHex?: string;
    keyEpoch?: number;
    label?: string;
    forceRefreshPop?: boolean;
    allowDisplacedReclaim?: boolean;
  }): Promise<RelayConnectResult>;
  ensureConnected(urlOrOrigin: string, opts?: { forceRefreshPop?: boolean }): Promise<{ ok: boolean; error?: string }>;
  isTunnelConnected(instanceId: string): boolean;
  pingTunnel(
    instanceId: string,
    timeoutMs?: number,
  ): Promise<{ ok: boolean; connected: boolean; rttMs?: number; lastInboundActivityAt?: number }>;
  disconnectInstance(instanceId: string): boolean;
  openRpcSocket(wsUrl: string, emitEvent: (ev: RelayRpcEventPayload) => void): number;
  sendRpcSocket(socketId: number, data: string): boolean;
  closeRpcSocket(socketId: number, code?: number, reason?: string): void;
  disposeAll(): void;
}

const readRelayErrorMeta = readRelayAccountErrorMeta;
const isUnauthorizedRelayError = isUnauthorizedRelayAccountError;

export function createDesktopRelayAccountService(deps: {
  relayBridge: DesktopRelayHostBridge;
  getSecretStore: () => SecretStore;
  accountClient?: RelayAccountClient;
  controlPlaneFetch?: typeof fetch;
  transportFactory?: BinaryWsTransportFactory;
  hostname?: string;
  platform?: string;
  labelSuffix?: string;
  appVersion?: string;
  solveOtpChallenge?: OtpChallengeSolver;
}): DesktopRelayAccountService {
  const accountClient =
    deps.accountClient ??
    createRelayAccountClient({ fetchImpl: deps.controlPlaneFetch ?? createControlPlaneFetch() });
  const transportFactory = deps.transportFactory ?? createNodeBinaryWsTransport;
  const effectivePlatform = deps.platform?.trim() || process.platform;
  const osLabel = deps.labelSuffix?.trim() || resolveDesktopOsLabel(effectivePlatform);
  const hostBase = (deps.hostname ?? os.hostname())?.trim() || 'hermes-desktop';
  const deviceLabel = `${hostBase} (${osLabel})`;
  const osMajor = os.release().split('.')[0] || undefined;
  const rpcSockets = new Map<number, IRpcSocket>();
  const rpcSocketInstances = new Map<number, string>();
  const pendingRpcTerminators = new Map<number, (code: number, reason: string, message?: string) => void>();
  const activePopMeta = new Map<string, { popId: string; regionId: string }>();
  const connectingByInstance = new Map<string, Promise<RelayConnectResult>>();
  const authorizedDeviceKeys = new Set<string>();
  const instanceLock = createRelayInstanceAccessLock();
  const pinnedGwKeys = createPinnedRelayGwKeyStore({
    readSecret: () => deps.getSecretStore().getSecret(RELAY_PINNED_GW_KEYS_SECRET_KEY),
    writeSecret: (val) => deps.getSecretStore().setSecret(RELAY_PINNED_GW_KEYS_SECRET_KEY, val),
  });
  let lastQuotaOnlineDeviceIds: Set<string> | null = null;
  let lastQuotaMaxClients: number | undefined;
  let nextSocketId = 1;

  async function generateFreshIdentity(): Promise<StoredClientIdentity> {
    const kp = await generateX25519KeyPairRaw();
    return {
      deviceId: crypto.randomBytes(12).toString('hex'),
      privKeyHex: bytesToHex(kp.privateKeyRaw),
      pubKeyHex: bytesToHex(kp.publicKeyRaw),
    };
  }

  const {
    ensureClientIdentityForUser,
    persistClientIdentityForUser,
    readIdentityIfPresentForUser,
    readStoredSession,
    saveAccountSession,
    readStoredAccountCache,
    writeStoredAccountCache,
  } = createRelayAccountStorageAdapter({
    getStore: deps.getSecretStore,
    generateFreshIdentity,
    identityV1Key: RELAY_IDENTITY_SECRET_KEY,
    identityV2Prefix: RELAY_IDENTITY_V2_PREFIX,
    sessionKey: RELAY_SESSION_SECRET_KEY,
    emptyIdentity: EMPTY_LOGGED_OUT_IDENTITY,
  });

  function pruneAuthorizedKeysForInstance(normId: string): void {
    for (const k of [...authorizedDeviceKeys]) {
      if (k.includes(`:${normId}:`)) authorizedDeviceKeys.delete(k);
    }
  }

  function recordRevocations(
    identity: StoredClientIdentity,
    overview: Awaited<ReturnType<RelayAccountClient['getMe']>>,
  ): void {
    for (const revId of instanceLock.recordRevocationsFromOverview(identity, overview)) {
      pruneAuthorizedKeysForInstance(revId);
      connectingByInstance.delete(revId);
      activePopMeta.delete(revId);
      closeRpcSocketsForInstance(revId, 4003, 'DEVICE_REVOKED');
      deps.relayBridge.manager?.disposeSession?.(revId);
    }
  }

  function retireManagerSessions(): void {
    authorizedDeviceKeys.clear();
    closeAllRpcSockets();
    connectingByInstance.clear();
    instanceLock.bumpSessionEpoch();
    instanceLock.clearAll((id) => deps.relayBridge.manager?.disposeSession?.(id));
    for (const id of activePopMeta.keys()) {
      deps.relayBridge.manager?.disposeSession?.(id);
    }
    activePopMeta.clear();
    deps.relayBridge.manager?.disposeAll?.();
  }

  async function clearStoredSession(): Promise<void> {
    retireManagerSessions();
    lastQuotaOnlineDeviceIds = null;
    lastQuotaMaxClients = undefined;
    const store = deps.getSecretStore();
    await Promise.all([
      store.deleteSecret(RELAY_SESSION_SECRET_KEY),
      store.deleteSecret(RELAY_ACCOUNT_CACHE_SECRET_KEY),
    ]);
  }

  function closeAllRpcSockets(): void {
    pendingRpcTerminators.clear();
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
      const terminatePending = pendingRpcTerminators.get(socketId);
      if (terminatePending) {
        terminatePending(code, reason);
        continue;
      }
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

  function buildSignedOutView(cpUrl = resolveDefaultControlPlaneUrl()): RelayAccountStatusView {
    return buildCachedRelayAccountStatus({
      session: null,
      identity: EMPTY_LOGGED_OUT_IDENTITY,
      cache: null,
      defaultControlPlaneUrl: cpUrl,
    });
  }

  async function buildStatusOutcomeFromSession(
    session: StoredAccountSession | null,
    interactiveAuth = false,
    expectedEpoch = instanceLock.getSessionEpoch(),
    replaceLocksBeforeRecord = false,
  ): Promise<{ view: RelayAccountStatusView; stale: boolean; clearedOwnSession?: boolean }> {
    if (!instanceLock.isSessionCurrent(expectedEpoch)) {
      return { view: buildSignedOutView(session?.controlPlaneUrl), stale: true };
    }
    if (!session) {
      return { view: buildSignedOutView(), stale: false };
    }
    const canPersist = (): boolean => instanceLock.isSessionCurrent(expectedEpoch);
    try {
      const me = await accountClient.getMe({
        controlPlaneUrl: session.controlPlaneUrl,
        sessionToken: session.sessionToken,
        ...(interactiveAuth ? { timeoutMs: INTERACTIVE_AUTH_ME_TIMEOUT_MS, maxRetries: 1 } : {}),
      });
      if (!canPersist()) return { view: buildSignedOutView(session.controlPlaneUrl), stale: true };
      const existingIdentity = await readIdentityIfPresentForUser(session.userId);
      if (!canPersist()) return { view: buildSignedOutView(session.controlPlaneUrl), stale: true };
      const identity =
        !interactiveAuth && existingIdentity.deviceId
          ? existingIdentity
          : await ensureClientIdentityForUser(session.userId, me, { canPersist });
      if (!canPersist()) return { view: buildSignedOutView(session.controlPlaneUrl), stale: true };
      const view = buildRelayAccountStatusFromOverview({
        controlPlaneUrl: session.controlPlaneUrl,
        identity,
        overview: me,
      });
      const enrichedView: RelayAccountStatusView =
        !view.onlineRelayDeviceIds && lastQuotaOnlineDeviceIds
          ? {
              ...view,
              onlineRelayDeviceIds: Array.from(lastQuotaOnlineDeviceIds),
              ...(view.maxRelayClients === undefined && lastQuotaMaxClients !== undefined
                ? { maxRelayClients: lastQuotaMaxClients }
                : {}),
            }
          : view;
      await writeStoredAccountCache(enrichedView, session.userId);
      if (!canPersist()) return { view: buildSignedOutView(session.controlPlaneUrl), stale: true };
      if (view.onlineRelayDeviceIds) {
        lastQuotaOnlineDeviceIds = null;
        lastQuotaMaxClients = undefined;
      }
      if (replaceLocksBeforeRecord) instanceLock.clearAll();
      recordRevocations(identity, me);
      return { view: enrichedView, stale: false };
    } catch (err) {
      if (isUnauthorizedRelayError(err)) {
        if (!canPersist()) return { view: buildSignedOutView(session.controlPlaneUrl), stale: true };
        await clearStoredSession();
        return { view: buildSignedOutView(session.controlPlaneUrl), stale: false, clearedOwnSession: true };
      }
      if (!canPersist()) return { view: buildSignedOutView(session.controlPlaneUrl), stale: true };
      const msg = formatRelayFetchError(err);
      const [cache, identity] = await Promise.all([
        readStoredAccountCache(),
        ensureClientIdentityForUser(session.userId, undefined, { canPersist }),
      ]);
      if (!canPersist()) return { view: buildSignedOutView(session.controlPlaneUrl), stale: true };
      return { view: buildOfflineRelayAccountStatus({ session, identity, cache, error: msg }), stale: false };
    }
  }

  async function buildStatusFromSession(
    session: StoredAccountSession | null,
    interactiveAuth = false,
    expectedEpoch = instanceLock.getSessionEpoch(),
    replaceLocksBeforeRecord = false,
  ): Promise<RelayAccountStatusView> {
    return (await buildStatusOutcomeFromSession(session, interactiveAuth, expectedEpoch, replaceLocksBeforeRecord)).view;
  }

  async function completeSessionAuth(
    rawControlPlaneUrl: string | undefined,
    authenticate: (controlPlaneUrl: string) => Promise<RelayLoginResult>,
  ): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }> {
    const authOp = instanceLock.beginAuthOp();
    try {
      const controlPlaneUrl = normalizeControlPlaneUrl(rawControlPlaneUrl ?? resolveDefaultControlPlaneUrl());
      const loginRes = await authenticate(controlPlaneUrl);
      if (!instanceLock.isAuthOpCurrent(authOp)) {
        return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
      }
      retireManagerSessions();
      const authEpoch = instanceLock.getSessionEpoch();
      const endTransition = instanceLock.beginAuthTransition(authEpoch);
      try {
        const session = await saveAccountSession(controlPlaneUrl, loginRes);
        if (!instanceLock.isAuthOpCurrent(authOp) || !instanceLock.isSessionCurrent(authEpoch)) {
          return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
        }
        const { view: status, stale } = await buildStatusOutcomeFromSession(session, true, authEpoch);
        if (stale || !instanceLock.isAuthOpCurrent(authOp)) {
          return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
        }
        return { ok: true, status };
      } finally {
        endTransition();
      }
    } catch (err) {
      return {
        ok: false,
        error: formatRelayFetchError(err),
      };
    }
  }

  async function handleAuthMutationError(
    err: unknown,
    controlPlaneUrl = resolveDefaultControlPlaneUrl(),
    expectedEpoch = instanceLock.getSessionEpoch(),
  ): Promise<{ ok: false; status?: RelayAccountStatusView; error: string }> {
    let status: RelayAccountStatusView | undefined;
    if (isUnauthorizedRelayError(err) && instanceLock.isSessionCurrent(expectedEpoch)) {
      await clearStoredSession();
      status = buildSignedOutView(controlPlaneUrl);
    }
    return {
      ok: false,
      ...(status ? { status } : {}),
      error: formatRelayFetchError(err),
    };
  }

  async function runAuthenticatedStatusMutation(
    mutate: (session: StoredAccountSession, startEpoch: number) => Promise<void>,
  ): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }> {
    const startEpoch = instanceLock.getSessionEpoch();
    const session = await readStoredSession();
    if (!session || !instanceLock.isSessionCurrent(startEpoch)) {
      return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
    }
    try {
      await mutate(session, startEpoch);
      if (!instanceLock.isSessionCurrent(startEpoch)) {
        return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
      }
      const { view: status, stale } = await buildStatusOutcomeFromSession(session, false, startEpoch);
      if (stale) return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
      return status.error ? { ok: false, status, error: status.error } : { ok: true, status };
    } catch (err) {
      return handleAuthMutationError(err, session.controlPlaneUrl, startEpoch);
    }
  }

  function disconnectInstanceState(instanceId: string): boolean {
    const normId = instanceId.trim().toLowerCase();
    connectingByInstance.delete(normId);
    activePopMeta.delete(normId);
    instanceLock.clearClient(normId);
    return deps.relayBridge.manager.disposeSession(instanceId);
  }

  const service: DesktopRelayAccountService = {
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
        defaultControlPlaneUrl: resolveDefaultControlPlaneUrl(),
      });
    },

    async getStatus() {
      let startEpoch = 0;
      let session: StoredAccountSession | null = null;
      do {
        await instanceLock.waitForAuthTransition();
        startEpoch = instanceLock.getSessionEpoch();
        session = await readStoredSession();
      } while (instanceLock.isAuthTransitionActive());
      return buildStatusFromSession(session, false, startEpoch);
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
        const controlPlaneUrl = normalizeControlPlaneUrl(input.controlPlaneUrl ?? resolveDefaultControlPlaneUrl());
        let turnstileToken: string | undefined;
        let challengeAttempts = 0;

        while (true) {
          try {
            const res = await accountClient.requestOtp({
              controlPlaneUrl,
              email: input.email,
              ...(turnstileToken ? { turnstileToken } : {}),
              platform: 'desktop',
              ...(deps.appVersion ? { appVersion: deps.appVersion } : {}),
              ...(input.locale?.trim() ? { locale: input.locale.trim() } : {}),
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
                ...(input.locale?.trim() ? { locale: input.locale.trim() } : {}),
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
      const startEpoch = instanceLock.getSessionEpoch();
      const session = await readStoredSession();
      if (!session || !instanceLock.isSessionCurrent(startEpoch)) {
        return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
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
        return handleAuthMutationError(err, session.controlPlaneUrl, startEpoch);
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
      const startEpoch = instanceLock.getSessionEpoch();
      const session = await readStoredSession();
      if (!session || !instanceLock.isSessionCurrent(startEpoch)) {
        return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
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
        const status = await buildStatusFromSession(session, false, startEpoch);
        return { ok: true, instanceId: upserted.instanceId, status };
      } catch (err) {
        return handleAuthMutationError(err, session.controlPlaneUrl, startEpoch);
      }
    },

    async unbindInstance(input) {
      return runAuthenticatedStatusMutation(async (session, startEpoch) => {
        await accountClient.unbindInstance({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          instanceId: input.instanceId,
        });
        if (!instanceLock.isSessionCurrent(startEpoch)) return;
        const normUnbind = input.instanceId.trim().toLowerCase();
        pruneAuthorizedKeysForInstance(normUnbind);
        instanceLock.clearInstance(normUnbind);
        disconnectInstanceState(input.instanceId);
        deps.relayBridge.manager?.clearPinnedGwKey?.(input.instanceId);
        await pinnedGwKeys.remove(normUnbind);
      });
    },

    async revokeDevice(input) {
      return runAuthenticatedStatusMutation(async (session, startEpoch) => {
        await accountClient.revokeUserDevice({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          deviceId: input.deviceId,
        });
        if (!instanceLock.isSessionCurrent(startEpoch)) return;
        for (const k of [...authorizedDeviceKeys]) {
          if (k.includes(`:${input.deviceId}:`)) authorizedDeviceKeys.delete(k);
        }
        lastQuotaOnlineDeviceIds?.delete(input.deviceId);
      });
    },

    async disconnectSession(input) {
      const deviceId = typeof input?.deviceId === 'string' ? input.deviceId.trim() : '';
      if (!deviceId) {
        return { ok: false, error: 'Missing deviceId', status: 400, code: 'INVALID_ARGUMENT' };
      }
      const startEpoch = instanceLock.getSessionEpoch();
      const session = await readStoredSession();
      if (!session || !instanceLock.isSessionCurrent(startEpoch)) {
        return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR, status: 401 };
      }
      try {
        const res = await accountClient.disconnectUserSession({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          deviceId,
        });
        const ok = res.ok ?? true;
        if (ok && instanceLock.isSessionCurrent(startEpoch)) {
          lastQuotaOnlineDeviceIds?.delete(deviceId);
        }
        return {
          ok,
          deviceId: res.deviceId ?? deviceId,
          disconnectedCount: typeof res.disconnectedCount === 'number' ? res.disconnectedCount : 0,
        };
      } catch (err) {
        const { status, code } = readRelayErrorMeta(err);
        if (isUnauthorizedRelayError(err)) {
          if (instanceLock.isSessionCurrent(startEpoch)) {
            await clearStoredSession();
          }
          return {
            ok: false,
            error: formatRelayFetchError(err),
            status: 401,
            ...(code ? { code } : {}),
            accountStatus: buildCachedRelayAccountStatus({
              session: null,
              identity: EMPTY_LOGGED_OUT_IDENTITY,
              cache: null,
              defaultControlPlaneUrl: session.controlPlaneUrl,
            }),
          };
        }
        if (status === 404 && instanceLock.isSessionCurrent(startEpoch)) {
          lastQuotaOnlineDeviceIds?.delete(deviceId);
        }
        const rateLimit = parseRelayRateLimitError(err);
        return {
          ok: false,
          error: formatRelayFetchError(err),
          ...(typeof status === 'number' ? { status } : {}),
          ...(code ? { code } : {}),
          ...(rateLimit ? { retryAfterSec: rateLimit.retryAfterSec } : {}),
        };
      }
    },

    async updateGatewayAccess(input) {
      const rawIds = Array.isArray(input?.admittedInstanceIds)
        ? input.admittedInstanceIds
            .filter((id): id is string => typeof id === 'string')
            .map((id) => id.trim())
            .filter(Boolean)
        : null;
      if (!rawIds) {
        return {
          ok: false,
          error: 'Invalid admittedInstanceIds',
          statusCode: 400,
          code: 'INVALID_ADMITTED_INSTANCES',
        };
      }
      const startEpoch = instanceLock.getSessionEpoch();
      const session = await readStoredSession();
      if (!session || !instanceLock.isSessionCurrent(startEpoch)) {
        return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR, statusCode: 401 };
      }
      try {
        const res = await accountClient.updateGatewayAccess({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          admittedInstanceIds: rawIds,
        });
        const status = await buildStatusFromSession(session, false, startEpoch);
        if (instanceLock.isSessionCurrent(startEpoch)) {
          for (const pausedId of res.pausedInstanceIds ?? []) {
            activePopMeta.delete(pausedId.trim().toLowerCase());
          }
        }
        return {
          ok: res.ok ?? true,
          limit: res.limit,
          admittedCount: res.admittedCount,
          admittedInstanceIds: res.admittedInstanceIds,
          pausedInstanceIds: res.pausedInstanceIds,
          stoppedInstanceIds: res.stoppedInstanceIds,
          status,
        };
      } catch (err) {
        const { status: httpStatus, code } = readRelayErrorMeta(err);
        if (isUnauthorizedRelayError(err)) {
          if (instanceLock.isSessionCurrent(startEpoch)) {
            await clearStoredSession();
          }
          return {
            ok: false,
            error: formatRelayFetchError(err),
            statusCode: 401,
            ...(code ? { code } : {}),
            status: buildCachedRelayAccountStatus({
              session: null,
              identity: EMPTY_LOGGED_OUT_IDENTITY,
              cache: null,
              defaultControlPlaneUrl: session.controlPlaneUrl,
            }),
          };
        }
        const rateLimit = parseRelayRateLimitError(err);
        return {
          ok: false,
          error: formatRelayFetchError(err),
          ...(typeof httpStatus === 'number' ? { statusCode: httpStatus } : {}),
          ...(code ? { code } : {}),
          ...(rateLimit ? { retryAfterSec: rateLimit.retryAfterSec } : {}),
        };
      }
    },

    async logout() {
      const authOp = instanceLock.beginAuthOp();
      const session = await readStoredSession();
      if (!instanceLock.isAuthOpCurrent(authOp)) return { ok: false };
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
      if (!instanceLock.isAuthOpCurrent(authOp)) return { ok: false };
      await clearStoredSession();
      closeAllRpcSockets();
      activePopMeta.clear();
      connectingByInstance.clear();
      deps.relayBridge.disposeAll();
      return { ok: true };
    },

    async reauthorizeThisDevice() {
      const entryEpoch = instanceLock.getSessionEpoch();
      const session = await readStoredSession();
      if (!session || !instanceLock.isSessionCurrent(entryEpoch) || instanceLock.isAuthTransitionActive()) {
        return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
      }
      pendingRpcTerminators.clear();
      for (const sock of rpcSockets.values()) {
        try {
          sock.close(1000, 'reauthorize');
        // gate-degrade: 关闭重授权前旧 RPC socket 的清理异常不阻断重新授权
        } catch {
          // ignore close error
        }
      }
      rpcSockets.clear();
      rpcSocketInstances.clear();
      activePopMeta.clear();
      connectingByInstance.clear();
      authorizedDeviceKeys.clear();
      const authEpoch = instanceLock.bumpSessionEpoch();
      const endTransition = instanceLock.beginAuthTransition(authEpoch);
      deps.relayBridge.disposeAll();
      try {
        const me = await accountClient.getMe({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
        });
        if (!instanceLock.isSessionCurrent(authEpoch)) {
          return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
        }
        let clearedOwnSession = false;
        const res = await authorizeRotatedRelayIdentity({
          session,
          controlPlaneUrl: session.controlPlaneUrl,
          instances: me.instances,
          generateFresh: generateFreshIdentity,
          persistV2: (identity) =>
            persistClientIdentityForUser(session.userId, identity, {
              canPersist: () => instanceLock.isSessionCurrent(authEpoch),
            }),
          authorizeDevice: (instanceId, identity) =>
            accountClient.authorizeDevice({
              controlPlaneUrl: session.controlPlaneUrl,
              sessionToken: session.sessionToken,
              instanceId,
              deviceId: identity.deviceId,
              clientPubKeyHex: identity.pubKeyHex,
              label: deviceLabel,
              platform: effectivePlatform,
              ...(deps.appVersion ? { appVersion: deps.appVersion } : {}),
              ...(osMajor ? { osMajor } : {}),
            }),
          logoutRemote: () =>
            accountClient.logout({
              controlPlaneUrl: session.controlPlaneUrl,
              sessionToken: session.sessionToken,
            }),
          clearSession: async () => {
            if (instanceLock.isSessionCurrent(authEpoch)) {
              clearedOwnSession = true;
              await clearStoredSession();
            }
          },
          isUnauthorizedError: isUnauthorizedRelayError,
          buildStatusFromSession: async (s) => {
            const out = await buildStatusOutcomeFromSession(s, false, authEpoch, true);
            if (out.clearedOwnSession) clearedOwnSession = true;
            return out.view;
          },
          buildSignedOutStatus: (identity) =>
            buildCachedRelayAccountStatus({
              session: null,
              identity,
              cache: null,
              defaultControlPlaneUrl: session.controlPlaneUrl,
            }),
        });
        if (!clearedOwnSession && !instanceLock.isSessionCurrent(authEpoch)) {
          return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
        }
        return res;
      } catch (err) {
        return handleAuthMutationError(err, session.controlPlaneUrl, authEpoch);
      } finally {
        endTransition();
      }
    },

    async refreshInstances() {
      let startEpoch = 0;
      let session: StoredAccountSession | null = null;
      do {
        await instanceLock.waitForAuthTransition();
        startEpoch = instanceLock.getSessionEpoch();
        session = await readStoredSession();
      } while (instanceLock.isAuthTransitionActive());
      const { view: status, stale } = await buildStatusOutcomeFromSession(session, false, startEpoch);
      if (stale) return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
      return status.error ? { ok: false, status, error: status.error } : { ok: true, status };
    },

    async connectInstance(input) {
      await instanceLock.waitForAuthTransition();
      const normId = input.instanceId.trim().toLowerCase();
      const contSnap = instanceLock.captureContinuation(normId);
      const checkContinuation = (): RelayConnectResult | null =>
        instanceLock.validateContinuation(normId, contSnap, {
          allowDisplacedReclaim: input.allowDisplacedReclaim,
          client: deps.relayBridge.manager?.getClient?.(normId),
        });
      const session = await readStoredSession();
      const afterSessionAbort = checkContinuation();
      if (afterSessionAbort) return afterSessionAbort;
      if (!session) {
        return { ok: false, error: RELAY_SESSION_INVALIDATED_ERROR };
      }
      const existing = deps.relayBridge.manager?.getClient?.(normId);
      const prevPopId = input.forceRefreshPop ? activePopMeta.get(normId)?.popId : undefined;
      if (input.forceRefreshPop) {
        activePopMeta.delete(normId);
        instanceLock.clearClient(normId);
        deps.relayBridge.manager?.disposeSession?.(input.instanceId);
      } else if (existing?.isConnected()) {
        return {
          ok: true,
          instanceId: input.instanceId,
          gatewayUrl: buildRelaySyntheticOrigin(input.instanceId),
          ...(activePopMeta.get(normId) ?? {}),
        };
      }
      const inflight = connectingByInstance.get(normId);
      if (inflight) {
        return inflight;
      }

      const task = (async (): Promise<RelayConnectResult> => {
        try {
          let meOverview: Awaited<ReturnType<RelayAccountClient['getMe']>> | undefined;
          let identity = await readIdentityIfPresentForUser(session.userId);
          const afterIdentityAbort = checkContinuation();
          if (afterIdentityAbort) return afterIdentityAbort;
          let gwPubKeyHex = input.gwPubKeyHex?.trim() || '';
          let remoteKeyEpoch = input.keyEpoch;
          if (!gwPubKeyHex || !identity.deviceId) {
            meOverview = await accountClient.getMe({
              controlPlaneUrl: session.controlPlaneUrl,
              sessionToken: session.sessionToken,
            });
            const afterMeAbort = checkContinuation();
            if (afterMeAbort) return afterMeAbort;
            if (!identity.deviceId) {
              identity = await ensureClientIdentityForUser(session.userId, meOverview, {
                canPersist: () => checkContinuation() === null,
              });
              const afterEnsureAbort = checkContinuation();
              if (afterEnsureAbort) return afterEnsureAbort;
            }
            recordRevocations(identity, meOverview);
            if (isStoredRelayIdentityRevokedInOverview(identity, meOverview) || instanceLock.isRevoked(normId)) {
              instanceLock.markRevoked(normId);
              return instanceLock.revokedConnectResult();
            }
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
          const pins = await pinnedGwKeys.readAll();
          const afterPinsReadAbort = checkContinuation();
          if (afterPinsReadAbort) return afterPinsReadAbort;
          const pinned = pins[normId];
          if (pinned && pinned.gwPubKeyHex !== normGwHex && remoteKeyEpoch === undefined) {
            const me = await accountClient.getMe({
              controlPlaneUrl: session.controlPlaneUrl,
              sessionToken: session.sessionToken,
            });
            const afterPinMeAbort = checkContinuation();
            if (afterPinMeAbort) return afterPinMeAbort;
            recordRevocations(identity, me);
            if (isStoredRelayIdentityRevokedInOverview(identity, me) || instanceLock.isRevoked(normId)) {
              instanceLock.markRevoked(normId);
              return instanceLock.revokedConnectResult();
            }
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

          const authCacheKey = `${session.userId}:${normId}:${identity.deviceId}:${identity.pubKeyHex.toLowerCase()}`;
          const authorizePayload = {
            controlPlaneUrl: session.controlPlaneUrl,
            sessionToken: session.sessionToken,
            instanceId: input.instanceId,
            deviceId: identity.deviceId,
            clientPubKeyHex: identity.pubKeyHex,
            label: input.label?.trim() || deviceLabel,
            platform: effectivePlatform,
            ...(deps.appVersion ? { appVersion: deps.appVersion } : {}),
            ...(osMajor ? { osMajor } : {}),
          };
          const skippedAuthorize = !input.forceRefreshPop && authorizedDeviceKeys.has(authCacheKey);
          if (!skippedAuthorize) {
            await accountClient.authorizeDevice(authorizePayload);
            const afterAuthAbort = checkContinuation();
            if (afterAuthAbort) return afterAuthAbort;
            authorizedDeviceKeys.add(authCacheKey);
          }

          const assignPayload = {
            controlPlaneUrl: session.controlPlaneUrl,
            sessionToken: session.sessionToken,
            instanceId: input.instanceId,
            deviceId: identity.deviceId,
            clientPubKeyHex: identity.pubKeyHex,
            ...(prevPopId ? { excludePopIds: [prevPopId] } : {}),
          };
          let assign;
          try {
            assign = await accountClient.assignClientTicket(assignPayload);
          } catch (assignErr) {
            const isDeviceUnauth =
              assignErr instanceof RelayAccountError &&
              assignErr.status === 403 &&
              /DEVICE_NOT_AUTHORIZED/i.test(`${assignErr.code ?? ''} ${assignErr.message}`);
            if (!skippedAuthorize || !isDeviceUnauth) {
              throw assignErr;
            }
            authorizedDeviceKeys.delete(authCacheKey);
            const beforeRetryAbort = checkContinuation();
            if (beforeRetryAbort) return beforeRetryAbort;
            await accountClient.authorizeDevice(authorizePayload);
            const afterRetryAuthAbort = checkContinuation();
            if (afterRetryAuthAbort) return afterRetryAuthAbort;
            authorizedDeviceKeys.add(authCacheKey);
            assign = await accountClient.assignClientTicket(assignPayload);
          }
          const afterAssignAbort = checkContinuation();
          if (afterAssignAbort) return afterAssignAbort;

          let managerTracksRef = false;
          let clientRef: object | null = null;
          const isClientCurrent = (): boolean =>
            clientRef !== null &&
            instanceLock.isClientCurrent(
              normId,
              contSnap.sessionEpoch,
              clientRef,
              managerTracksRef ? deps.relayBridge.manager?.getClient?.(normId) : undefined,
              managerTracksRef,
            );

          const client = deps.relayBridge.registerSession({
            instanceId: input.instanceId,
            popWsUrl: assign.primaryPop.wsUrl,
            popTicket: base64ToBytes(assign.popTicketB64),
            clientPrivKey: hexToBytes(identity.privKeyHex),
            clientPubKey: hexToBytes(identity.pubKeyHex),
            gwPubKey: hexToBytes(gwPubKeyHex),
            transportFactory,
            onDisplaced: () => {
              if (!isClientCurrent()) return;
              instanceLock.markDisplaced(normId);
              activePopMeta.delete(normId);
              closeRpcSocketsForInstance(normId, 4009, 'SESSION_DISPLACED');
            },
            onRevoked: () => {
              if (!isClientCurrent()) return;
              instanceLock.markRevoked(normId);
              pruneAuthorizedKeysForInstance(normId);
              activePopMeta.delete(normId);
              closeRpcSocketsForInstance(normId, 4003, 'DEVICE_REVOKED');
            },
            onTunnelInvalidated: () => {
              if (!isClientCurrent()) return;
              activePopMeta.delete(normId);
              instanceLock.clearClient(normId, client);
              if (deps.relayBridge.manager.getClient?.(normId) === client) {
                deps.relayBridge.manager.disposeSession(input.instanceId);
              }
            },
          });
          clientRef = client;
          managerTracksRef = deps.relayBridge.manager?.getClient?.(normId) === client;
          instanceLock.registerClient(normId, client);
          const disposeIfCurrent = (): void => {
            instanceLock.clearClient(normId, client);
            if (deps.relayBridge.manager.getClient?.(normId) === client) {
              deps.relayBridge.manager.disposeSession(input.instanceId);
            }
          };
          try {
            await client.connect();
          } catch (connectErr) {
            if (!instanceLock.isSessionCurrent(contSnap.sessionEpoch)) {
              disposeIfCurrent();
              return instanceLock.sessionInvalidatedConnectResult();
            }
            if (!isClientCurrent()) {
              return checkContinuation() ?? instanceLock.instanceInvalidatedConnectResult();
            }
            const terminalFailure = instanceLock.terminalConnectFailureForClient(
              normId,
              client,
              contSnap.sessionEpoch,
              contSnap.instanceEpoch,
            );
            disposeIfCurrent();
            if (terminalFailure) return terminalFailure;
            const contAbort = checkContinuation();
            if (contAbort) return contAbort;
            throw connectErr;
          }
          const afterConnectAbort = checkContinuation();
          if (afterConnectAbort) {
            disposeIfCurrent();
            return afterConnectAbort;
          }
          await pinnedGwKeys.commit(normId, normGwHex, effectiveEpoch);
          const afterPinAbort = checkContinuation();
          if (afterPinAbort) {
            disposeIfCurrent();
            return afterPinAbort;
          }
          instanceLock.clearDisplaced(normId);
          activePopMeta.set(normId, {
            popId: assign.primaryPop.popId,
            regionId: assign.primaryPop.regionId,
          });
          lastQuotaOnlineDeviceIds = null;
          lastQuotaMaxClients = undefined;

          return {
            ok: true,
            instanceId: input.instanceId,
            gatewayUrl: buildRelaySyntheticOrigin(input.instanceId),
            popId: assign.primaryPop.popId,
            regionId: assign.primaryPop.regionId,
          };
        } catch (err) {
          if (!instanceLock.isSessionCurrent(contSnap.sessionEpoch)) {
            return instanceLock.sessionInvalidatedConnectResult();
          }
          if (isUnauthorizedRelayError(err)) {
            await clearStoredSession();
          }
          const quotaLimit = parseRelayClientQuotaError(err);
          const gatewayQuotaLimit = parseRelayGatewayQuotaError(err);
          if (quotaLimit) {
            lastQuotaOnlineDeviceIds = new Set(quotaLimit.activeSessions.map((s) => s.deviceId));
            lastQuotaMaxClients = quotaLimit.limit;
          }
          const { status, code } = readRelayErrorMeta(err);
          return {
            ok: false,
            error: formatRelayFetchError(err),
            ...(code ? { code } : {}),
            ...(typeof status === 'number' ? { status } : {}),
            ...(quotaLimit ? { quotaLimit } : {}),
            ...(gatewayQuotaLimit ? { gatewayQuotaLimit } : {}),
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

    async ensureConnected(urlOrOrigin, opts) {
      const parsed = parseRelaySyntheticOrigin(urlOrOrigin);
      if (!parsed) return { ok: true };
      const normId = parsed.instanceId.trim().toLowerCase();
      const existing = deps.relayBridge.manager?.getClient?.(parsed.instanceId);
      const guard = instanceLock.checkAutoConnectAllowed(normId, existing);
      if (!guard.ok) {
        return { ok: false, error: guard.error };
      }
      if (!opts?.forceRefreshPop && existing?.isConnected()) {
        return { ok: true };
      }
      const res = await service.connectInstance({
        instanceId: parsed.instanceId,
        allowDisplacedReclaim: false,
        ...(opts?.forceRefreshPop ? { forceRefreshPop: true } : {}),
      });
      return res.ok ? { ok: true } : { ok: false, error: res.error };
    },

    isTunnelConnected(instanceId) {
      const normId = instanceId.trim().toLowerCase();
      return Boolean(deps.relayBridge.manager.getClient?.(normId)?.isConnected());
    },

    async pingTunnel(instanceId, timeoutMs = 5_000) {
      const normId = instanceId.trim().toLowerCase();
      const client = deps.relayBridge.manager.getClient?.(normId);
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
      // gate-degrade: Yamux ping 超时或中断时返回隧道活性探测失败，交由上层看门狗裁决
      } catch {
        return {
          ok: false,
          connected: client.isConnected(),
          lastInboundActivityAt: client.getLastInboundActivityAt(),
        };
      }
    },

    disconnectInstance(instanceId) {
      return disconnectInstanceState(instanceId);
    },

    openRpcSocket(wsUrl, emitEvent) {
      const socketId = nextSocketId;
      nextSocketId += 1;
      const parsed = parseRelaySyntheticOrigin(wsUrl);
      const normInst = parsed?.instanceId.trim().toLowerCase() ?? '';
      if (normInst) {
        rpcSocketInstances.set(socketId, normInst);
      }

      const wireSocket = (sock: IRpcSocket): void => {
        pendingRpcTerminators.delete(socketId);
        rpcSockets.set(socketId, sock);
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
      };

      if (parsed) {
        const existingClient = deps.relayBridge.manager?.getClient?.(parsed.instanceId);
        const guard = instanceLock.checkAutoConnectAllowed(normInst, existingClient);
        if (!guard.ok) {
          rpcSocketInstances.delete(socketId);
          queueMicrotask(() => {
            emitEvent({ socketId, kind: 'error', message: guard.error });
            emitEvent({ socketId, kind: 'close', code: guard.closeCode, reason: guard.closeReason });
          });
          return socketId;
        }
        if (existingClient?.isConnected()) {
          const sock = deps.relayBridge.manager.openRpcSocketForUrl(wsUrl);
          wireSocket(sock);
          return socketId;
        }
      } else {
        const sock = deps.relayBridge.manager.openRpcSocketForUrl(wsUrl);
        wireSocket(sock);
        return socketId;
      }

      // Tunnel expired or not yet connected: transparently refresh ticket / reconnect before opening RPC substream
      let closedEarly = false;
      const queuedSends: string[] = [];
      const emitPendingTerminal = (code: number, reason: string, message?: string): void => {
        if (closedEarly) return;
        closedEarly = true;
        rpcSockets.delete(socketId);
        rpcSocketInstances.delete(socketId);
        pendingRpcTerminators.delete(socketId);
        emitEvent({ socketId, kind: 'error', message: resolveRelayRpcTerminalError(code, reason, message) });
        emitEvent({ socketId, kind: 'close', code, reason });
      };
      pendingRpcTerminators.set(socketId, emitPendingTerminal);
      const pendingAdapter: IRpcSocket = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send(data: string): void {
          if (!closedEarly) {
            queuedSends.push(data);
          }
        },
        close(code = 1000, reason = ''): void {
          if (closedEarly) return;
          closedEarly = true;
          rpcSockets.delete(socketId);
          rpcSocketInstances.delete(socketId);
          pendingRpcTerminators.delete(socketId);
          emitEvent({ socketId, kind: 'close', code, reason });
        },
      };
      rpcSockets.set(socketId, pendingAdapter);

      void service
        .connectInstance({ instanceId: parsed.instanceId, allowDisplacedReclaim: false })
        .then((res) => {
          if (closedEarly) return;
          if (!res.ok) {
            const fallbackMsg = res.error || 'Relay tunnel connect failed';
            const closeCode = res.code === 'DEVICE_REVOKED' ? 4003 : res.code === 'SESSION_DISPLACED' ? 4009 : 1006;
            const closeReason =
              res.code === 'DEVICE_REVOKED'
                ? 'DEVICE_REVOKED'
                : res.code === 'SESSION_DISPLACED'
                  ? 'SESSION_DISPLACED'
                  : fallbackMsg;
            emitPendingTerminal(closeCode, closeReason, fallbackMsg);
            return;
          }
          const sock = deps.relayBridge.manager.openRpcSocketForUrl(wsUrl);
          wireSocket(sock);
          const origOnOpen = sock.onopen;
          sock.onopen = (ev) => {
            while (queuedSends.length > 0) {
              const item = queuedSends.shift();
              if (item !== undefined) {
                try {
                  sock.send(item);
                // gate-degrade: 排队发送失败由 socket 自身错误/关闭链路收敛
                } catch {
                  break;
                }
              }
            }
            origOnOpen?.(ev);
          };
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          emitPendingTerminal(1006, msg, msg);
        });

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
      pendingRpcTerminators.delete(socketId);
      sock.close(code, reason);
    },

    disposeAll() {
      closeAllRpcSockets();
      activePopMeta.clear();
      connectingByInstance.clear();
      instanceLock.bumpSessionEpoch();
      instanceLock.clearAll();
      deps.relayBridge.disposeAll();
    },
  };

  return service;
}
