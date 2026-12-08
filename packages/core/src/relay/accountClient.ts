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

export interface RelayAccountInstance {
  readonly instanceId: string;
  readonly hostname: string;
  readonly gwPubKeyHex: string;
  readonly activePopId: string | null;
  readonly standbyPopId: string | null;
  readonly activePopRegion: string | null;
  readonly activePopHealthy: boolean;
  readonly devices: readonly RelayAccountDevice[];
}

export interface RelayAccountOverview {
  readonly ok: boolean;
  readonly user: RelayAccountUser;
  readonly quotaPolicy: Record<string, unknown>;
  readonly instances: readonly RelayAccountInstance[];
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
  getMe(input: {
    controlPlaneUrl?: string;
    sessionToken: string;
  }): Promise<RelayAccountOverview>;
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

export function createRelayAccountClient(opts?: { fetchImpl?: typeof fetch }): RelayAccountClient {
  const fetchImpl: typeof fetch =
    opts?.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  return {
    async login(input) {
      const base = normalizeControlPlaneUrl(input.controlPlaneUrl);
      return requestJson<RelayLoginResult>(fetchImpl, `${base}/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          email: input.email.trim(),
          password: input.password,
        }),
      });
    },

    async getMe(input) {
      const base = normalizeControlPlaneUrl(input.controlPlaneUrl);
      return requestJson<RelayAccountOverview>(fetchImpl, `${base}/v1/me`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${input.sessionToken}`,
        },
      });
    },

    async logout(input) {
      const base = normalizeControlPlaneUrl(input.controlPlaneUrl);
      return requestJson<{ ok: boolean }>(fetchImpl, `${base}/v1/auth/logout`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${input.sessionToken}`,
        },
      });
    },

    async authorizeDevice(input) {
      const base = normalizeControlPlaneUrl(input.controlPlaneUrl);
      return requestJson<{ ok: boolean; device: RelayAccountDevice }>(
        fetchImpl,
        `${base}/v1/instances/${encodeURIComponent(input.instanceId)}/devices`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            authorization: `Bearer ${input.sessionToken}`,
          },
          body: JSON.stringify({
            ...(input.deviceId ? { device_id: input.deviceId } : {}),
            client_pub_key_hex: input.clientPubKeyHex,
            label: input.label,
          }),
        },
      );
    },

    async revokeDevice(input) {
      const base = normalizeControlPlaneUrl(input.controlPlaneUrl);
      return requestJson<{ ok: boolean; deviceId: string; revocationEpoch: number }>(
        fetchImpl,
        `${base}/v1/instances/${encodeURIComponent(input.instanceId)}/devices/${encodeURIComponent(input.deviceId)}/revoke`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${input.sessionToken}`,
          },
        },
      );
    },

    async assignClientTicket(input) {
      const base = normalizeControlPlaneUrl(input.controlPlaneUrl);
      return requestJson<RelayAssignTicketResult>(fetchImpl, `${base}/v1/scheduler/assign`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${input.sessionToken}`,
        },
        body: JSON.stringify({
          instance_id: input.instanceId,
          role: 'client',
          device_id: input.deviceId,
          pub_key_hex: input.clientPubKeyHex,
          ...(input.excludePopIds && input.excludePopIds.length > 0
            ? { exclude_pop_ids: input.excludePopIds }
            : {}),
        }),
      });
    },
  };
}
