import crypto from 'node:crypto';
import os from 'node:os';
import {
  base64ToBytes,
  buildRelaySyntheticOrigin,
  bytesToHex,
  createRelayAccountClient,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  generateX25519KeyPairRaw,
  hexToBytes,
  normalizeControlPlaneUrl,
  parseOtpChallengeError,
  parseOtpRateLimitRetryAfter,
  parseRelaySyntheticOrigin,
  RelayAccountError,
  type BinaryWsTransportFactory,
  type GatewayEndpointConfig,
  type GatewayRoutePolicy,
  type IRpcSocket,
  type RelayAccountClient,
  type RelayAccountDevice,
  type RelayAccountInstance,
  type RelayAccountUser,
  type RelayLoginResult,
  type RelayUsageSummary,
} from '@hermes-flux/core';
import { createNodeBinaryWsTransport } from './nodeBinaryWsTransport.js';
import type { OtpChallengeSolver } from './otpChallengeWindow.js';
import type { DesktopRelayHostBridge } from './relayHostBridge.js';
import type { SecretStore } from './secretStore.js';

const RELAY_IDENTITY_SECRET_KEY = 'relay:client-identity:v1';
const RELAY_SESSION_SECRET_KEY = 'relay:account-session:v1';
const RELAY_PINNED_GW_KEYS_SECRET_KEY = 'relay:pinned-gw-keys:v1';

function resolveDefaultControlPlaneUrl(): string {
  const override = (process.env.FLUX_RELAY_CONTROL_PLANE_URL || '').trim();
  return override || DEFAULT_RELAY_CONTROL_PLANE_URL;
}

interface StoredClientIdentity {
  deviceId: string;
  privKeyHex: string;
  pubKeyHex: string;
}

interface StoredAccountSession {
  controlPlaneUrl: string;
  sessionToken: string;
  userId: string;
  email: string;
  displayName: string | null;
  policyId: string;
  expiresAtMs: number;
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
  readonly error?: string;
}

export interface RelayConnectResult {
  readonly ok: boolean;
  readonly instanceId?: string;
  readonly gatewayUrl?: string;
  readonly popId?: string;
  readonly regionId?: string;
  readonly error?: string;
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
  openRpcSocket(wsUrl: string, emitEvent: (ev: RelayRpcEventPayload) => void): number;
  sendRpcSocket(socketId: number, data: string): boolean;
  closeRpcSocket(socketId: number, code?: number, reason?: string): void;
  disposeAll(): void;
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

export function createDesktopRelayAccountService(deps: {
  relayBridge: DesktopRelayHostBridge;
  getSecretStore: () => SecretStore;
  accountClient?: RelayAccountClient;
  transportFactory?: BinaryWsTransportFactory;
  hostname?: string;
  appVersion?: string;
  solveOtpChallenge?: OtpChallengeSolver;
}): DesktopRelayAccountService {
  const accountClient = deps.accountClient ?? createRelayAccountClient();
  const transportFactory = deps.transportFactory ?? createNodeBinaryWsTransport;
  const deviceLabel = (deps.hostname ?? os.hostname()) || 'hermes-desktop';
  const rpcSockets = new Map<number, IRpcSocket>();
  const rpcSocketInstances = new Map<number, string>();
  const activePopMeta = new Map<string, { popId: string; regionId: string }>();
  const connectingByInstance = new Map<string, Promise<RelayConnectResult>>();
  let nextSocketId = 1;

  async function ensureClientIdentity(): Promise<StoredClientIdentity> {
    const store = deps.getSecretStore();
    const existing = parseJsonSafe<StoredClientIdentity>(
      await store.getSecret(RELAY_IDENTITY_SECRET_KEY),
    );
    if (
      existing &&
      typeof existing.deviceId === 'string' &&
      typeof existing.privKeyHex === 'string' &&
      existing.privKeyHex.length === 64 &&
      typeof existing.pubKeyHex === 'string' &&
      existing.pubKeyHex.length === 64
    ) {
      return existing;
    }
    const kp = await generateX25519KeyPairRaw();
    const created: StoredClientIdentity = {
      deviceId: `dev_${crypto.randomBytes(6).toString('hex')}`,
      privKeyHex: bytesToHex(kp.privateKeyRaw),
      pubKeyHex: bytesToHex(kp.publicKeyRaw),
    };
    await store.setSecret(RELAY_IDENTITY_SECRET_KEY, JSON.stringify(created));
    return created;
  }

  async function readStoredSession(): Promise<StoredAccountSession | null> {
    const store = deps.getSecretStore();
    return parseJsonSafe<StoredAccountSession>(await store.getSecret(RELAY_SESSION_SECRET_KEY));
  }

  interface PinnedGwKeyEntry {
    gwPubKeyHex: string;
    keyEpoch: number;
  }

  async function readPinnedGwKeys(): Promise<Record<string, PinnedGwKeyEntry>> {
    const store = deps.getSecretStore();
    const parsed = parseJsonSafe<unknown>(
      await store.getSecret(RELAY_PINNED_GW_KEYS_SECRET_KEY),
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
    await deps.getSecretStore().setSecret(RELAY_PINNED_GW_KEYS_SECRET_KEY, JSON.stringify(pins));
  }

  let pinWriteQueue: Promise<void> = Promise.resolve();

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

  async function buildStatusFromSession(
    session: StoredAccountSession | null,
    identity: StoredClientIdentity,
  ): Promise<RelayAccountStatusView> {
    if (!session) {
      return {
        loggedIn: false,
        controlPlaneUrl: resolveDefaultControlPlaneUrl(),
        deviceId: identity.deviceId,
        clientPubKeyHex: identity.pubKeyHex,
        instances: [],
        devices: [],
      };
    }
    try {
      const me = await accountClient.getMe({
        controlPlaneUrl: session.controlPlaneUrl,
        sessionToken: session.sessionToken,
      });
      return {
        loggedIn: true,
        controlPlaneUrl: session.controlPlaneUrl,
        user: me.user,
        deviceId: identity.deviceId,
        clientPubKeyHex: identity.pubKeyHex,
        instances: (me.instances ?? []).map((inst) => ({
          ...inst,
          devices: Array.isArray(inst.devices) ? inst.devices : [],
        })),
        usage: me.usage,
        devices: Array.isArray(me.devices) ? me.devices : [],
      };
    } catch (err) {
      if (isUnauthorizedRelayError(err)) {
        await deps.getSecretStore().deleteSecret(RELAY_SESSION_SECRET_KEY);
        return {
          loggedIn: false,
          controlPlaneUrl: session.controlPlaneUrl,
          deviceId: identity.deviceId,
          clientPubKeyHex: identity.pubKeyHex,
          instances: [],
          devices: [],
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        loggedIn: true,
        controlPlaneUrl: session.controlPlaneUrl,
        user: {
          userId: session.userId,
          email: session.email,
          displayName: session.displayName,
          policyId: session.policyId,
          disabled: false,
          hasPassword: true,
          createdAtMs: 0,
        },
        deviceId: identity.deviceId,
        clientPubKeyHex: identity.pubKeyHex,
        instances: [],
        devices: [],
        error: msg,
      };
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
    await deps.getSecretStore().setSecret(RELAY_SESSION_SECRET_KEY, JSON.stringify(session));
    return session;
  }

  async function completeSessionAuth(
    rawControlPlaneUrl: string | undefined,
    authenticate: (controlPlaneUrl: string) => Promise<RelayLoginResult>,
  ): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }> {
    const identity = await ensureClientIdentity();
    try {
      const controlPlaneUrl = normalizeControlPlaneUrl(rawControlPlaneUrl ?? resolveDefaultControlPlaneUrl());
      const loginRes = await authenticate(controlPlaneUrl);
      const session = await saveAccountSession(controlPlaneUrl, loginRes);
      const status = await buildStatusFromSession(session, identity);
      return { ok: true, status };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function handleAuthMutationError(err: unknown): Promise<{ ok: false; error: string }> {
    if (isUnauthorizedRelayError(err)) {
      await deps.getSecretStore().deleteSecret(RELAY_SESSION_SECRET_KEY);
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  async function runAuthenticatedStatusMutation(
    mutate: (session: StoredAccountSession) => Promise<void>,
  ): Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }> {
    const [identity, session] = await Promise.all([
      ensureClientIdentity(),
      readStoredSession(),
    ]);
    if (!session) {
      return { ok: false, error: 'Relay account not logged in' };
    }
    try {
      await mutate(session);
      const status = await buildStatusFromSession(session, identity);
      return status.error ? { ok: false, status, error: status.error } : { ok: true, status };
    } catch (err) {
      return handleAuthMutationError(err);
    }
  }

  function disconnectInstanceState(instanceId: string): boolean {
    const normId = instanceId.trim().toLowerCase();
    connectingByInstance.delete(normId);
    activePopMeta.delete(normId);
    return deps.relayBridge.manager.disposeSession(instanceId);
  }

  return {
    async getStatus() {
      const [identity, session] = await Promise.all([
        ensureClientIdentity(),
        readStoredSession(),
      ]);
      return buildStatusFromSession(session, identity);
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
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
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
        });
        return {
          ok: true,
          preAuthKey: res.preAuthKey,
          expiresAtMs: res.expiresAtMs,
          ttlSec: res.ttlSec,
        };
      } catch (err) {
        return handleAuthMutationError(err);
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
        const identity = await ensureClientIdentity();
        const status = await buildStatusFromSession(session, identity);
        return { ok: true, instanceId: upserted.instanceId, status };
      } catch (err) {
        return handleAuthMutationError(err);
      }
    },

    async unbindInstance(input) {
      return runAuthenticatedStatusMutation(async (session) => {
        await accountClient.unbindInstance({
          controlPlaneUrl: session.controlPlaneUrl,
          sessionToken: session.sessionToken,
          instanceId: input.instanceId,
        });
        disconnectInstanceState(input.instanceId);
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
      await deps.getSecretStore().deleteSecret(RELAY_SESSION_SECRET_KEY);
      closeAllRpcSockets();
      activePopMeta.clear();
      connectingByInstance.clear();
      deps.relayBridge.disposeAll();
      return { ok: true };
    },

    async refreshInstances() {
      const [identity, session] = await Promise.all([
        ensureClientIdentity(),
        readStoredSession(),
      ]);
      const status = await buildStatusFromSession(session, identity);
      return status.error ? { ok: false, status, error: status.error } : { ok: true, status };
    },

    async connectInstance(input) {
      const [identity, session] = await Promise.all([
        ensureClientIdentity(),
        readStoredSession(),
      ]);
      if (!session) {
        return { ok: false, error: 'Relay account not logged in' };
      }
      const normId = input.instanceId.trim().toLowerCase();
      const prevPopId = input.forceRefreshPop ? activePopMeta.get(normId)?.popId : undefined;
      if (input.forceRefreshPop) {
        activePopMeta.delete(normId);
        deps.relayBridge.manager?.disposeSession?.(input.instanceId);
      } else {
        const existing = deps.relayBridge.manager.getClient?.(normId);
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
          let gwPubKeyHex = input.gwPubKeyHex?.trim() || '';
          let remoteKeyEpoch = input.keyEpoch;
          if (!gwPubKeyHex) {
            const me = await accountClient.getMe({
              controlPlaneUrl: session.controlPlaneUrl,
              sessionToken: session.sessionToken,
            });
            const found = me.instances.find((i) => i.instanceId.trim().toLowerCase() === normId);
            if (!found) {
              return { ok: false, error: `Gateway instance not found: ${input.instanceId}` };
            }
            gwPubKeyHex = found.gwPubKeyHex;
            if (remoteKeyEpoch === undefined) remoteKeyEpoch = found.keyEpoch ?? 1;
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
            gwPubKey: hexToBytes(gwPubKeyHex),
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
            },
          });
          await client.connect();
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
            await deps.getSecretStore().deleteSecret(RELAY_SESSION_SECRET_KEY);
          }
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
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
      return disconnectInstanceState(instanceId);
    },

    openRpcSocket(wsUrl, emitEvent) {
      const socketId = nextSocketId;
      nextSocketId += 1;
      const sock = deps.relayBridge.manager.openRpcSocketForUrl(wsUrl);
      rpcSockets.set(socketId, sock);
      const normInst = parseRelaySyntheticOrigin(wsUrl)?.instanceId.trim().toLowerCase() ?? '';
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
    },
  };
}
