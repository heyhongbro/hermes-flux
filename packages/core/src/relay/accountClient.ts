import type { GatewayEndpointConfig, GatewayRoutePolicy } from '../gateway/types.js';

export const DEFAULT_RELAY_CONTROL_PLANE_URL = 'https://cloud.hermesflux.com';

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
  readonly revokedAtMs: number | null;
  readonly revocationEpoch: number;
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
}

export interface RelayAccountInstance {
  readonly instanceId: string;
  readonly installId?: string | null;
  readonly hostname: string;
  readonly displayName?: string | null;
  readonly gwPubKeyHex: string;
  readonly keyEpoch?: number;
  readonly hasRelay?: boolean;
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

export interface RelayAccountOverview {
  readonly ok: boolean;
  readonly user: RelayAccountUser;
  readonly quotaPolicy: Record<string, unknown>;
  readonly usage?: RelayUsageSummary;
  readonly instances: readonly RelayAccountInstance[];
  readonly devices?: readonly RelayAccountDevice[];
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

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'RelayAccountError';
    this.status = status;
    this.code = code;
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
  }): Promise<RelayPreAuthKeyResult>;
  getMe(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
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

async function requestJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<T> {
  const res = await fetchImpl(url, init);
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
    throw new RelayAccountError(`Relay control plane error (${res.status}): ${code}`, res.status, code);
  }
  return parsed as T;
}

async function callControlPlane<T>(
  fetchImpl: typeof fetch,
  opts: {
    controlPlaneUrl?: string;
    path: string;
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    sessionToken?: string;
    body?: Record<string, unknown>;
  },
): Promise<T> {
  const base = normalizeControlPlaneUrl(opts.controlPlaneUrl);
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.sessionToken !== undefined) {
    headers.authorization = `Bearer ${opts.sessionToken}`;
  }
  const init: RequestInit = { method: opts.method, headers };
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  return requestJson<T>(fetchImpl, `${base}${opts.path}`, init);
}

export function createRelayAccountClient(opts?: { fetchImpl?: typeof fetch }): RelayAccountClient {
  const fetchImpl: typeof fetch =
    opts?.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  return {
    async login(input) {
      return callControlPlane<RelayLoginResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/login',
        method: 'POST',
        body: {
          email: input.email.trim(),
          password: input.password,
        },
      });
    },

    async requestOtp(input) {
      return callControlPlane<RelayOtpRequestResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/otp/request',
        method: 'POST',
        body: {
          email: input.email.trim(),
        },
      });
    },

    async verifyOtp(input) {
      return callControlPlane<RelayLoginResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/otp/verify',
        method: 'POST',
        body: {
          email: input.email.trim(),
          code: input.code.trim(),
        },
      });
    },

    async createPreAuthKey(input) {
      return callControlPlane<RelayPreAuthKeyResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/pre-auth-keys',
        method: 'POST',
        sessionToken: input.sessionToken,
        body: input.ttlSec !== undefined ? { ttlSec: input.ttlSec } : {},
      });
    },

    async getMe(input) {
      const overview = await callControlPlane<RelayAccountOverview>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/me',
        method: 'GET',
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
          sessionToken: input.sessionToken,
        },
      );
    },

    async logout(input) {
      return callControlPlane<{ ok: boolean }>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/auth/logout',
        method: 'POST',
        sessionToken: input.sessionToken,
      });
    },

    async authorizeDevice(input) {
      return callControlPlane<{ ok: boolean; device: RelayAccountDevice }>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: `/v1/instances/${encodeURIComponent(input.instanceId)}/devices`,
        method: 'POST',
        sessionToken: input.sessionToken,
        body: {
          ...(input.deviceId ? { device_id: input.deviceId } : {}),
          client_pub_key_hex: input.clientPubKeyHex,
          label: input.label,
        },
      });
    },

    async revokeDevice(input) {
      return callControlPlane<{ ok: boolean; deviceId: string; revocationEpoch: number }>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: `/v1/instances/${encodeURIComponent(input.instanceId)}/devices/${encodeURIComponent(input.deviceId)}/revoke`,
        method: 'POST',
        sessionToken: input.sessionToken,
      });
    },

    async assignClientTicket(input) {
      return callControlPlane<RelayAssignTicketResult>(fetchImpl, {
        controlPlaneUrl: input.controlPlaneUrl,
        path: '/v1/scheduler/assign',
        method: 'POST',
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
