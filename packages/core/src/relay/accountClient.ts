import type { GatewayEndpointConfig, GatewayRoutePolicy } from '../gateway/types.js';

export const DEFAULT_RELAY_CONTROL_PLANE_URL = 'https://broker.hermesflux.com';
export const LEGACY_RELAY_CONTROL_PLANE_URL = 'https://cloud.hermesflux.com';

export interface RelayAccountUser {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly policyId: string;
  readonly disabled: boolean;
  readonly hasPassword: boolean;
  readonly createdAtMs: number;
}

export interface RelayAccountDevice {
  readonly deviceId: string;
  readonly userId: string;
  readonly instanceId: string;
  readonly clientPubKeyHex: string;
  readonly label: string;
  readonly platform?: string | null;
  readonly appVersion?: string | null;
  readonly osMajor?: string | null;
  readonly revokedAtMs: number | null;
  readonly revocationEpoch: number;
  readonly revokedReason?: string | null;
  readonly lastSeenMs?: number | null;
  readonly createdAtMs?: number | null;
}

export interface RelayUsageSummary {
  readonly monthlyBytes: number;
  readonly limitBytes: number;
}

export interface RelayPreAuthKeyResult {
  readonly ok: boolean;
  readonly preAuthKey: string;
  readonly expiresAtMs: number;
  readonly ttlSec: number;
}

export interface RelayOtpRequestResult {
  readonly ok: boolean;
  readonly expiresInSec: number;
  readonly retryAfterSec?: number;
  readonly requestTag?: string;
}

export interface RelayAccountInstance {
  readonly instanceId: string;
  readonly installId?: string | null;
  readonly hostname: string;
  readonly displayName?: string | null;
  readonly gwPubKeyHex: string;
  readonly keyEpoch?: number;
  readonly hasRelay?: boolean;
  readonly relayEnabled?: boolean;
  readonly endpoints?: readonly GatewayEndpointConfig[];
  readonly routePolicy?: GatewayRoutePolicy;
  readonly activePopId: string | null;
  readonly standbyPopId: string | null;
  readonly activePopRegion: string | null;
  readonly activePopHealthy: boolean;
  readonly online?: boolean;
  readonly lastSeenMs?: number | null;
  readonly devices: readonly RelayAccountDevice[];
}

export interface RelayActiveClientSession {
  readonly deviceId: string;
  readonly label: string;
  readonly platform: string | null;
  readonly lastSeenMs: number | null;
}

export interface RelayClientQuotaLimitInfo {
  readonly limit: number;
  readonly current: number;
  readonly activeSessions: readonly RelayActiveClientSession[];
}

export interface RelayGatewayQuotaItem {
  readonly instanceId: string;
  readonly label: string;
  readonly hostname: string;
  readonly relayEnabled: boolean;
  readonly online: boolean;
  readonly hasDirectEndpoints: boolean;
  readonly lastSeenMs: number | null;
}

export interface RelayGatewayQuotaLimitInfo {
  readonly kind: 'paused' | 'max_gateways';
  readonly instanceId: string | null;
  readonly limit: number;
  readonly admittedCount: number;
  readonly onlineCount: number;
  readonly gateways: readonly RelayGatewayQuotaItem[];
}

export interface RelayUpdateGatewayAccessResult {
  readonly ok: boolean;
  readonly limit: number;
  readonly admittedCount: number;
  readonly admittedInstanceIds: readonly string[];
  readonly pausedInstanceIds: readonly string[];
  readonly stoppedInstanceIds: readonly string[];
}

export interface RelayRateLimitInfo {
  readonly retryAfterSec: number | null;
}

export interface RelayDisconnectSessionResult {
  readonly ok: boolean;
  readonly deviceId: string;
  readonly disconnectedCount: number;
}

export interface RelayAccountOverview {
  readonly ok: boolean;
  readonly user: RelayAccountUser;
  readonly quotaPolicy: Record<string, unknown>;
  readonly usage?: RelayUsageSummary;
  readonly instances: readonly RelayAccountInstance[];
  readonly devices?: readonly RelayAccountDevice[];
  readonly activeClientSessions?: readonly RelayActiveClientSession[];
}

export interface RelayLoginResult {
  readonly ok: boolean;
  readonly user: RelayAccountUser;
  readonly sessionToken: string;
  readonly expiresAtMs: number;
}

export interface RelayAssignTicketResult {
  readonly primaryPop: {
    readonly popId: string;
    readonly wsUrl: string;
    readonly regionId: string;
  };
  readonly standbyPop: {
    readonly popId: string;
    readonly wsUrl: string;
    readonly regionId: string;
  } | null;
  readonly popTicketB64: string;
  readonly popManifestB64: string;
}

export class RelayAccountError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    status: number,
    code: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'RelayAccountError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface OtpChallengeRequiredInfo {
  readonly reason: string;
  readonly challengeUrl: string;
  readonly siteKey: string;
  readonly isRetryAfterFailure: boolean;
}

interface RelayAccountErrorLike {
  readonly status: number;
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

function asRelayAccountErrorLike(err: unknown): RelayAccountErrorLike | null {
  if (err instanceof RelayAccountError) {
    return err;
  }
  if (!(err instanceof Error) || err.name !== 'RelayAccountError') {
    return null;
  }
  if (!('status' in err) || !('code' in err)) {
    return null;
  }
  const status = (err as { status?: unknown }).status;
  const code = (err as { code?: unknown }).code;
  const rawDetails = 'details' in err ? (err as { details?: unknown }).details : undefined;
  if (typeof status !== 'number' || typeof code !== 'string') {
    return null;
  }
  const details =
    rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)
      ? (rawDetails as Readonly<Record<string, unknown>>)
      : undefined;
  return { status, code, details };
}

export function parseOtpChallengeError(err: unknown): OtpChallengeRequiredInfo | null {
  const parsed = asRelayAccountErrorLike(err);
  if (!parsed || parsed.status !== 403) {
    return null;
  }
  if (parsed.code !== 'CHALLENGE_REQUIRED' && parsed.code !== 'CAPTCHA_FAILED') {
    return null;
  }
  const details = parsed.details ?? {};
  const challengeUrl =
    typeof details.challengeUrl === 'string' && details.challengeUrl.trim()
      ? details.challengeUrl.trim()
      : '/auth/challenge';
  const siteKey = typeof details.siteKey === 'string' ? details.siteKey.trim() : '';
  const reason =
    typeof details.reason === 'string' && details.reason.trim()
      ? details.reason.trim()
      : parsed.code;
  return {
    reason,
    challengeUrl,
    siteKey,
    isRetryAfterFailure: parsed.code === 'CAPTCHA_FAILED',
  };
}

export function parseOtpRateLimitRetryAfter(err: unknown): number | null {
  const parsed = asRelayAccountErrorLike(err);
  if (!parsed || parsed.status !== 429) {
    return null;
  }
  const raw = parsed.details?.retryAfterSec;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.ceil(raw);
  }
  return null;
}

export function parseRelayRateLimitError(err: unknown): RelayRateLimitInfo | null {
  const parsed = asRelayAccountErrorLike(err);
  if (!parsed || parsed.status !== 429) {
    return null;
  }
  const raw = parsed.details?.retryAfterSec;
  const retryAfterSec =
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : null;
  return { retryAfterSec };
}

export function parseRelayClientQuotaError(err: unknown): RelayClientQuotaLimitInfo | null {
  const parsed = asRelayAccountErrorLike(err);
  if (!parsed || parsed.status !== 403 || parsed.code !== 'QUOTA_MAX_CLIENTS') {
    return null;
  }
  const details = parsed.details ?? {};
  const limit =
    typeof details.limit === 'number' && Number.isFinite(details.limit) && details.limit > 0
      ? Math.floor(details.limit)
      : 3;
  const current =
    typeof details.current === 'number' && Number.isFinite(details.current) && details.current >= 0
      ? Math.floor(details.current)
      : 0;
  const rawSessions = Array.isArray(details.activeSessions) ? details.activeSessions : [];
  const activeSessions: RelayActiveClientSession[] = [];
  for (const item of rawSessions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const deviceId = typeof rec.deviceId === 'string' ? rec.deviceId.trim() : '';
    if (!deviceId) continue;
    const label =
      typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : deviceId;
    const platform =
      typeof rec.platform === 'string' && rec.platform.trim() ? rec.platform.trim() : null;
    const lastSeenMs =
      typeof rec.lastSeenMs === 'number' && Number.isFinite(rec.lastSeenMs) && rec.lastSeenMs > 0
        ? rec.lastSeenMs
        : null;
    activeSessions.push({ deviceId, label, platform, lastSeenMs });
  }
  activeSessions.sort((a, b) => {
    const aMs = a.lastSeenMs ?? 0;
    const bMs = b.lastSeenMs ?? 0;
    return aMs - bMs;
  });
  return { limit, current, activeSessions };
}

/** Parse cross-realm 403 GATEWAY_RELAY_DISABLED / QUOTA_MAX_GATEWAYS errors into structured UI state. */
export function parseRelayGatewayQuotaError(err: unknown): RelayGatewayQuotaLimitInfo | null {
  const parsed = asRelayAccountErrorLike(err);
  if (!parsed || parsed.status !== 403) {
    return null;
  }
  const kind: 'paused' | 'max_gateways' | null =
    parsed.code === 'GATEWAY_RELAY_DISABLED'
      ? 'paused'
      : parsed.code === 'QUOTA_MAX_GATEWAYS'
        ? 'max_gateways'
        : null;
  if (!kind) {
    return null;
  }
  const details = parsed.details ?? {};
  const instanceId =
    typeof details.instanceId === 'string' && details.instanceId.trim()
      ? details.instanceId.trim()
      : null;
  const limit =
    typeof details.limit === 'number' && Number.isFinite(details.limit) && details.limit >= 0
      ? Math.floor(details.limit)
      : 2;
  const admittedCount =
    typeof details.admittedCount === 'number' && Number.isFinite(details.admittedCount) && details.admittedCount >= 0
      ? Math.floor(details.admittedCount)
      : 0;
  const onlineCount =
    typeof details.onlineCount === 'number' && Number.isFinite(details.onlineCount) && details.onlineCount >= 0
      ? Math.floor(details.onlineCount)
      : 0;
  const rawGateways = Array.isArray(details.gateways) ? details.gateways : [];
  const gateways: RelayGatewayQuotaItem[] = [];
  for (const item of rawGateways) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.instanceId === 'string' ? rec.instanceId.trim() : '';
    if (!id) continue;
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : id;
    const hostname = typeof rec.hostname === 'string' ? rec.hostname.trim() : '';
    const lastSeenMs =
      typeof rec.lastSeenMs === 'number' && Number.isFinite(rec.lastSeenMs) && rec.lastSeenMs > 0
        ? rec.lastSeenMs
        : null;
    gateways.push({
      instanceId: id,
      label,
      hostname,
      relayEnabled: Boolean(rec.relayEnabled),
      online: Boolean(rec.online),
      hasDirectEndpoints: Boolean(rec.hasDirectEndpoints),
      lastSeenMs,
    });
  }
  return {
    kind,
    instanceId,
    limit,
    admittedCount,
    onlineCount,
    gateways,
  };
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '[::1]' || lower === '::1';
}

export function buildOtpChallengeUrl(
  controlPlaneUrl: string,
  rawChallengeUrl: string,
  mode: 'web' | 'desktop' | 'mobile',
  locale?: string,
): string {
  const baseStr = normalizeControlPlaneUrl(controlPlaneUrl);
  const base = new URL(baseStr);
  const targetCandidate = String(rawChallengeUrl || '').trim() || '/auth/challenge';
  const resolved = new URL(targetCandidate, base);
  if (resolved.origin !== base.origin) {
    throw new Error(`Refusing cross-origin OTP challenge URL: "${resolved.origin}"`);
  }
  if (resolved.protocol !== 'https:' && !(resolved.protocol === 'http:' && isLoopbackHostname(resolved.hostname))) {
    throw new Error(`Unsafe OTP challenge URL scheme: "${resolved.protocol}"`);
  }
  resolved.searchParams.set('mode', mode);
  const trimmedLocale = typeof locale === 'string' ? locale.trim() : '';
  if (trimmedLocale && !resolved.searchParams.has('lang')) {
    resolved.searchParams.set('lang', trimmedLocale);
  }
  return resolved.toString();
}

export function parseOtpChallengeCallbackUrl(
  rawUrl: string,
  mode: 'desktop' | 'mobile',
): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (mode === 'desktop') {
      if (u.protocol === 'hermesflux-challenge:' && u.hostname === 'ok') {
        const token = u.searchParams.get('token')?.trim() || '';
        return token || null;
      }
      return null;
    }
    if (u.protocol === 'hermesflux:' && u.hostname === 'auth' && u.pathname.startsWith('/callback')) {
      const token = u.searchParams.get('challenge_token')?.trim() || '';
      return token || null;
    }
    return null;
  // gate-degrade: 非法回调 URL 安全忽略
  } catch {
    return null;
  }
}

export interface RelayAccountClient {
  login(input: {
    controlPlaneUrl?: string;
    email: string;
    password: string;
  }): Promise<RelayLoginResult>;
  requestOtp(input: {
    controlPlaneUrl?: string;
    email: string;
    turnstileToken?: string;
    platform?: string;
    appVersion?: string;
    locale?: string;
  }): Promise<RelayOtpRequestResult>;
  verifyOtp(input: {
    controlPlaneUrl?: string;
    email: string;
    code: string;
  }): Promise<RelayLoginResult>;
  createPreAuthKey(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    ttlSec?: number;
    expectedInstallId?: string;
  }): Promise<RelayPreAuthKeyResult>;
  getMe(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    timeoutMs?: number;
    maxRetries?: number;
  }): Promise<RelayAccountOverview>;
  renameInstance(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    instanceId: string;
    displayName: string | null;
  }): Promise<{ ok: boolean; instanceId: string; displayName: string | null }>;
  updateInstanceRoutes(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    instanceId: string;
    endpoints: readonly Partial<GatewayEndpointConfig>[];
    routePolicy?: GatewayRoutePolicy;
  }): Promise<{
    ok: boolean;
    instanceId: string;
    endpoints: readonly GatewayEndpointConfig[];
    routePolicy: GatewayRoutePolicy;
  }>;
  upsertDirectInstance(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    installId: string;
    hostname?: string;
    displayName?: string | null;
    endpoints: readonly Partial<GatewayEndpointConfig>[];
    routePolicy?: GatewayRoutePolicy;
  }): Promise<{
    ok: boolean;
    instanceId: string;
    installId: string;
    displayName: string | null;
    endpoints: readonly GatewayEndpointConfig[];
    routePolicy: GatewayRoutePolicy;
    hasRelay: boolean;
  }>;
  unbindInstance(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    instanceId: string;
  }): Promise<{ ok: boolean; instanceId: string; revokedDeviceIds: readonly string[] }>;
  revokeUserDevice(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    deviceId: string;
  }): Promise<{ ok: boolean; deviceId: string; instanceId: string; revocationEpoch: number }>;
  disconnectUserSession(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    deviceId: string;
  }): Promise<RelayDisconnectSessionResult>;
  updateGatewayAccess(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    admittedInstanceIds: readonly string[];
  }): Promise<RelayUpdateGatewayAccessResult>;
  logout(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
  }): Promise<{ ok: boolean }>;
  authorizeDevice(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    instanceId: string;
    clientPubKeyHex: string;
    label: string;
    deviceId?: string;
    platform?: string;
    appVersion?: string;
    osMajor?: string;
  }): Promise<{ ok: boolean; device: RelayAccountDevice }>;
  revokeDevice(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    instanceId: string;
    deviceId: string;
  }): Promise<{ ok: boolean; deviceId: string; revocationEpoch: number }>;
  assignClientTicket(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
    instanceId: string;
    deviceId: string;
    clientPubKeyHex: string;
    excludePopIds?: readonly string[];
  }): Promise<RelayAssignTicketResult>;
}

export function normalizeControlPlaneUrl(raw?: string): string {
  const trimmed = String(raw || '').trim();
  const candidate = trimmed || DEFAULT_RELAY_CONTROL_PLANE_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid relay control plane URL: "${candidate}"`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Relay control plane URL must use http:// or https://: "${candidate}"`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function migrateLegacyControlPlaneUrl(raw?: string): string {
  const normalized = normalizeControlPlaneUrl(raw);
  return normalized === LEGACY_RELAY_CONTROL_PLANE_URL
    ? DEFAULT_RELAY_CONTROL_PLANE_URL
    : normalized;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const norm = b64.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm.padEnd(norm.length + ((4 - (norm.length % 4)) % 4), '=');
  if (typeof atob === 'function') {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return Uint8Array.from(Buffer.from(padded, 'base64'));
}

const DEFAULT_GET_RETRY_DELAYS_MS: readonly number[] = [250, 750];
const DEFAULT_MUTATION_RETRY_DELAYS_MS: readonly number[] = [250, 750];
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_OTP_REQUEST_TIMEOUT_MS = 25_000;
const REPLAY_SAFE_INITIAL_ATTEMPT_TIMEOUT_MS = 8_000;
const REPLAY_SAFE_RETRY_ATTEMPT_TIMEOUT_MS = 12_000;

type RelayRetryMode = 'idempotent' | 'replay-safe-post' | 'connect-only';

interface RelayFetchResilienceConfig {
  readonly retryDelaysMs: readonly number[];
  readonly mutationRetryDelaysMs: readonly number[];
  readonly requestTimeoutMs: number;
  readonly hasCustomTimeout: boolean;
}

const RESILIENCE_BY_FETCH = new WeakMap<typeof fetch, RelayFetchResilienceConfig>();

const CONNECT_PHASE_ERROR_RE =
  /\b(?:und_err_connect_timeout|und_err_connect|econnrefused|enotfound|eai_again|ehostunreach|enetunreach|err_tls_handshake_timeout|err_connection_timed_out|err_connection_refused|err_name_not_resolved|err_address_unreachable|err_network_changed|err_internet_disconnected|err_proxy_connection_failed|err_socks_connection_failed)\b|connect\s+etimedout|proxy\s+connect/i;

function generateIdempotencyKey(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') {
    return c.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof c?.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return `idem_${bytesToHex(bytes)}`;
}

function extractCauseDetail(err: unknown): string {
  let cursor: unknown = err;
  for (let depth = 0; depth < 2; depth += 1) {
    if (!cursor || typeof cursor !== 'object' || !('cause' in cursor)) break;
    const cause = (cursor as { cause?: unknown }).cause;
    if (!cause || typeof cause !== 'object') break;
    const code = typeof (cause as { code?: unknown }).code === 'string'
      ? (cause as { code: string }).code.trim()
      : '';
    const message = typeof (cause as { message?: unknown }).message === 'string'
      ? (cause as { message: string }).message.trim()
      : '';
    if (code && message && !message.includes(code)) return `${code}: ${message}`;
    if (code) return code;
    if (message) return message;
    cursor = cause;
  }
  return '';
}

/** Format a relay control-plane fetch error with underlying transport cause code/message when present. */
export function formatRelayFetchError(err: unknown): string {
  if (err instanceof RelayAccountError) return err.message;
  const msg = err instanceof Error ? err.message : String(err);
  const detail = extractCauseDetail(err);
  if (!detail || msg.includes(detail)) return msg;
  return `${msg} (${detail})`;
}

/** Return true when a transport failure happened before the HTTP request body could be sent. */
export function isConnectPhaseRelayFetchError(err: unknown): boolean {
  if (err instanceof RelayAccountError) return false;
  if (err instanceof Error && err.name === 'RelayAccountError') return false;
  return CONNECT_PHASE_ERROR_RE.test(formatRelayFetchError(err));
}

/** Return true for transient transport/timeout errors safe to retry on idempotent or replay-safe requests. */
export function isTransientRelayFetchError(err: unknown): boolean {
  if (err instanceof RelayAccountError) return false;
  if (err instanceof Error && err.name === 'RelayAccountError') return false;
  if (isConnectPhaseRelayFetchError(err)) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) return true;
  return /fetch failed|network|socket|timeout|econnreset|etimedout|enotfound|eai_again|econnrefused|ehostunreach|enetunreach|und_err_|err_connection_|err_name_not_resolved|err_address_unreachable|err_network_changed|err_internet_disconnected|err_proxy_connection_failed|err_socks_connection_failed|err_timed_out/i.test(
    formatRelayFetchError(err),
  );
}

function delayMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

async function requestJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  options?: {
    retryMode?: RelayRetryMode;
    timeoutMs?: number;
    maxRetries?: number;
  },
): Promise<T> {
  const cfg = RESILIENCE_BY_FETCH.get(fetchImpl);
  const method = (init.method || 'GET').toUpperCase();
  const retryMode: RelayRetryMode =
    options?.retryMode ?? (method === 'GET' ? 'idempotent' : 'connect-only');
  const baseRetryDelays =
    retryMode === 'idempotent'
      ? (cfg?.retryDelaysMs ?? [])
      : (cfg?.mutationRetryDelaysMs ?? []);
  const retryDelays =
    typeof options?.maxRetries === 'number' && options.maxRetries >= 0
      ? baseRetryDelays.slice(0, options.maxRetries)
      : baseRetryDelays;
  const baseTimeoutMs = options?.timeoutMs ?? cfg?.requestTimeoutMs ?? 0;

  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    const attemptTimeoutMs =
      retryMode === 'replay-safe-post' && retryDelays.length > 0 && baseTimeoutMs > 0
        ? attempt === 0
          ? Math.min(baseTimeoutMs, REPLAY_SAFE_INITIAL_ATTEMPT_TIMEOUT_MS)
          : Math.min(baseTimeoutMs, REPLAY_SAFE_RETRY_ATTEMPT_TIMEOUT_MS)
        : baseTimeoutMs;
    try {
      const attemptInit: RequestInit =
        attemptTimeoutMs > 0 && !init.signal && typeof AbortSignal?.timeout === 'function'
          ? { ...init, signal: AbortSignal.timeout(attemptTimeoutMs) }
          : init;
      const res = await fetchImpl(url, attemptInit);
      const text = await res.text();
      let parsed: Record<string, unknown> = {};
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        // gate-degrade: 非 JSON 响应按空对象处理并由状态码报错
        } catch {
          parsed = {};
        }
      }
      if (!res.ok) {
        const code = typeof parsed.error === 'string' ? parsed.error : `HTTP_${res.status}`;
        throw new RelayAccountError(`Relay control plane error (${res.status}): ${code}`, res.status, code, parsed);
      }
      return parsed as T;
    } catch (err) {
      if (err instanceof RelayAccountError) throw err;
      const canRetry =
        attempt < retryDelays.length &&
        (retryMode === 'connect-only'
          ? isConnectPhaseRelayFetchError(err)
          : isTransientRelayFetchError(err));
      if (canRetry) {
        await delayMs(retryDelays[attempt]);
        continue;
      }
      const formatted = formatRelayFetchError(err);
      if (err instanceof Error && formatted === err.message) {
        throw err;
      }
      throw new Error(formatted, { cause: err });
    }
  }
  throw new Error('Relay control plane request failed');
}

async function callControlPlane<T>(
  fetchImpl: typeof fetch,
  opts: {
    controlPlaneUrl?: string;
    path: string;
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    sessionToken?: string;
    extraHeaders?: Record<string, string>;
    body?: Record<string, unknown>;
    retryMode?: RelayRetryMode;
    timeoutMs?: number;
    maxRetries?: number;
  },
): Promise<T> {
  const base = normalizeControlPlaneUrl(opts.controlPlaneUrl);
  const headers: Record<string, string> = { accept: 'application/json', ...opts.extraHeaders };
  if (opts.sessionToken !== undefined) {
    headers.authorization = `Bearer ${opts.sessionToken}`;
  }
  if (
    opts.method === 'POST' &&
    !Object.keys(headers).some((k) => k.toLowerCase() === 'idempotency-key')
  ) {
    headers['idempotency-key'] = generateIdempotencyKey();
  }
  const init: RequestInit = { method: opts.method, headers };
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  return requestJson<T>(fetchImpl, `${base}${opts.path}`, init, {
    retryMode: opts.retryMode,
    timeoutMs: opts.timeoutMs,
    maxRetries: opts.maxRetries,
  });
}

export function createRelayAccountClient(opts?: {
  fetchImpl?: typeof fetch;
  getRetryDelaysMs?: readonly number[];
  mutationRetryDelaysMs?: readonly number[];
  requestTimeoutMs?: number;
}): RelayAccountClient {
  const baseFetch: typeof fetch =
    opts?.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const fetchImpl: typeof fetch = (input, init) => baseFetch(input, init);
  const hasCustomTimeout = opts?.requestTimeoutMs !== undefined;
  const resilience: RelayFetchResilienceConfig = {
    retryDelaysMs: opts?.getRetryDelaysMs ?? DEFAULT_GET_RETRY_DELAYS_MS,
    mutationRetryDelaysMs:
      opts?.mutationRetryDelaysMs ?? opts?.getRetryDelaysMs ?? DEFAULT_MUTATION_RETRY_DELAYS_MS,
    requestTimeoutMs: opts?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    hasCustomTimeout,
  };
  RESILIENCE_BY_FETCH.set(fetchImpl, resilience);

  return {
    async login(input) {
      return callControlPlane<RelayLoginResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/login',
        method: 'POST',
        retryMode: 'replay-safe-post',
        body: {
          email: input.email.trim(),
          password: input.password,
        },
      });
    },

    async requestOtp(input) {
      const body: Record<string, unknown> = {
        email: input.email.trim(),
      };
      if (input.turnstileToken && input.turnstileToken.trim()) {
        body.turnstileToken = input.turnstileToken.trim();
      }
      if (input.platform && input.platform.trim()) {
        body.platform = input.platform.trim();
      }
      if (input.appVersion && input.appVersion.trim()) {
        body.appVersion = input.appVersion.trim();
      }
      const trimmedLocale = input.locale?.trim();
      if (trimmedLocale) {
        body.locale = trimmedLocale;
      }
      return callControlPlane<RelayOtpRequestResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/otp/request',
        method: 'POST',
        retryMode: 'connect-only',
        timeoutMs: resilience.hasCustomTimeout
          ? resilience.requestTimeoutMs
          : DEFAULT_OTP_REQUEST_TIMEOUT_MS,
        ...(trimmedLocale ? { extraHeaders: { 'accept-language': trimmedLocale } } : {}),
        body,
      });
    },

    async verifyOtp(input) {
      return callControlPlane<RelayLoginResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/otp/verify',
        method: 'POST',
        retryMode: 'connect-only',
        body: {
          email: input.email.trim(),
          code: input.code.trim(),
        },
      });
    },

    async createPreAuthKey(input) {
      const body: Record<string, unknown> = {};
      if (input.ttlSec !== undefined) body.ttlSec = input.ttlSec;
      const expectedInstallId = input.expectedInstallId?.trim();
      if (expectedInstallId) body.expectedInstallId = expectedInstallId;
      return callControlPlane<RelayPreAuthKeyResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/pre-auth-keys',
        method: 'POST',
        retryMode: 'replay-safe-post',
        sessionToken: input.sessionToken,
        body,
      });
    },

    async getMe(input) {
      const overview = await callControlPlane<RelayAccountOverview>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/me',
        method: 'GET',
        retryMode: 'idempotent',
        timeoutMs: input.timeoutMs,
        maxRetries: input.maxRetries,
        sessionToken: input.sessionToken,
      });
      return {
        ...overview,
        instances: (overview.instances ?? []).map((inst) => ({
          ...inst,
          devices: Array.isArray(inst.devices) ? inst.devices : [],
        })),
        devices: Array.isArray(overview.devices) ? overview.devices : [],
      };
    },

    async renameInstance(input) {
      return callControlPlane<{ ok: boolean; instanceId: string; displayName: string | null }>(
        fetchImpl,
        {
          controlPlaneUrl: input.controlPlaneUrl,
          path: `/v1/me/instances/${encodeURIComponent(input.instanceId)}`,
          method: 'PATCH',
          retryMode: 'idempotent',
          sessionToken: input.sessionToken,
          body: { displayName: input.displayName },
        },
      );
    },

    async updateInstanceRoutes(input) {
      return callControlPlane<{
        ok: boolean;
        instanceId: string;
        endpoints: readonly GatewayEndpointConfig[];
        routePolicy: GatewayRoutePolicy;
      }>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: `/v1/me/instances/${encodeURIComponent(input.instanceId)}/endpoints`,
        method: 'PUT',
        retryMode: 'idempotent',
        sessionToken: input.sessionToken,
        body: {
          endpoints: input.endpoints,
          ...(input.routePolicy ? { routePolicy: input.routePolicy } : {}),
        },
      });
    },

    async upsertDirectInstance(input) {
      return callControlPlane<{
        ok: boolean;
        instanceId: string;
        installId: string;
        displayName: string | null;
        endpoints: readonly GatewayEndpointConfig[];
        routePolicy: GatewayRoutePolicy;
        hasRelay: boolean;
      }>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/me/instances/direct',
        method: 'POST',
        retryMode: 'replay-safe-post',
        sessionToken: input.sessionToken,
        body: {
          installId: input.installId,
          ...(input.hostname !== undefined ? { hostname: input.hostname } : {}),
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
          endpoints: input.endpoints,
          ...(input.routePolicy ? { routePolicy: input.routePolicy } : {}),
        },
      });
    },

    async unbindInstance(input) {
      return callControlPlane<{ ok: boolean; instanceId: string; revokedDeviceIds: readonly string[] }>(
        fetchImpl,
        {
          controlPlaneUrl: input.controlPlaneUrl,
          path: `/v1/me/instances/${encodeURIComponent(input.instanceId)}`,
          method: 'DELETE',
          retryMode: 'connect-only',
          sessionToken: input.sessionToken,
        },
      );
    },

    async revokeUserDevice(input) {
      return callControlPlane<{ ok: boolean; deviceId: string; instanceId: string; revocationEpoch: number }>(
        fetchImpl,
        {
          controlPlaneUrl: input.controlPlaneUrl,
          path: `/v1/me/devices/${encodeURIComponent(input.deviceId)}`,
          method: 'DELETE',
          retryMode: 'connect-only',
          sessionToken: input.sessionToken,
        },
      );
    },

    async disconnectUserSession(input) {
      return callControlPlane<RelayDisconnectSessionResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: `/v1/me/sessions/${encodeURIComponent(input.deviceId)}/disconnect`,
        method: 'POST',
        retryMode: 'connect-only',
        sessionToken: input.sessionToken,
      });
    },

    async updateGatewayAccess(input) {
      return callControlPlane<RelayUpdateGatewayAccessResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/me/instances/relay-access',
        method: 'PUT',
        retryMode: 'idempotent',
        sessionToken: input.sessionToken,
        body: {
          admittedInstanceIds: [...input.admittedInstanceIds],
        },
      });
    },

    async logout(input) {
      return callControlPlane<{ ok: boolean }>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/logout',
        method: 'POST',
        retryMode: 'replay-safe-post',
        sessionToken: input.sessionToken,
      });
    },

    async authorizeDevice(input) {
      return callControlPlane<{ ok: boolean; device: RelayAccountDevice }>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: `/v1/instances/${encodeURIComponent(input.instanceId)}/devices`,
        method: 'POST',
        retryMode: 'replay-safe-post',
        sessionToken: input.sessionToken,
        body: {
          ...(input.deviceId ? { device_id: input.deviceId } : {}),
          client_pub_key_hex: input.clientPubKeyHex,
          label: input.label,
          ...(input.platform ? { platform: input.platform } : {}),
          ...(input.appVersion ? { app_version: input.appVersion } : {}),
          ...(input.osMajor ? { os_major: input.osMajor } : {}),
        },
      });
    },

    async revokeDevice(input) {
      return callControlPlane<{ ok: boolean; deviceId: string; revocationEpoch: number }>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: `/v1/instances/${encodeURIComponent(input.instanceId)}/devices/${encodeURIComponent(input.deviceId)}/revoke`,
        method: 'POST',
        retryMode: 'connect-only',
        sessionToken: input.sessionToken,
      });
    },

    async assignClientTicket(input) {
      return callControlPlane<RelayAssignTicketResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/scheduler/assign',
        method: 'POST',
        retryMode: 'replay-safe-post',
        sessionToken: input.sessionToken,
        body: {
          instance_id: input.instanceId,
          role: 'client',
          device_id: input.deviceId,
          pub_key_hex: input.clientPubKeyHex,
          ...(input.excludePopIds && input.excludePopIds.length > 0
            ? { exclude_pop_ids: input.excludePopIds }
            : {}),
        },
      });
    },
  };
}
