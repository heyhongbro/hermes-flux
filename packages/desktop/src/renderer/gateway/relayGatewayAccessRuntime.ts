import type {
  GatewayInstanceConfig,
  RelayAccountInstance,
  RelayGatewayQuotaLimitInfo,
} from '@hermes-flux/core';

export interface WaitForRelayOnlineOptions {
  readonly targetInstanceIds: readonly string[];
  readonly refreshAccount: () => Promise<readonly RelayAccountInstance[] | null>;
  readonly onInstanceOnline?: (instanceId: string) => Promise<void> | void;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Poll `/v1/me` after admitting paused gateways via `PUT /v1/me/instances/relay-access`.
 * Thanks to persistent Keep-Alive `/v1/scheduler/standby`, gateways typically wake in <1s.
 */
export async function waitForAdmittedRelaysOnline(
  opts: WaitForRelayOnlineOptions,
): Promise<string[]> {
  const pending = new Set(opts.targetInstanceIds.map((id) => id.trim()).filter(Boolean));
  if (pending.size === 0) return [];
  const intervalMs = opts.intervalMs ?? 1_500;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? (() => Date.now());
  const onlineIds: string[] = [];
  const deadline = now() + timeoutMs;

  while (pending.size > 0 && now() < deadline) {
    const instances = await opts.refreshAccount();
    if (instances) {
      for (const inst of instances) {
        if (pending.has(inst.instanceId) && inst.online) {
          pending.delete(inst.instanceId);
          onlineIds.push(inst.instanceId);
          await opts.onInstanceOnline?.(inst.instanceId);
        }
      }
    }
    if (pending.size === 0 || now() >= deadline) break;
    await sleep(intervalMs);
  }
  return onlineIds;
}

/**
 * Filter local gateway configs that are paused on Relay and have no Direct endpoint configured.
 */
export function resolveAffectedRelayConfigsAfterAccessChange(
  configs: readonly GatewayInstanceConfig[],
  changedIds: readonly string[],
): { relayIds: string[]; configIds: string[] } {
  const idSet = new Set(changedIds.map((id) => id.trim()).filter(Boolean));
  const relayIds: string[] = [];
  const configIds: string[] = [];
  for (const cfg of configs) {
    const instId = cfg.relay?.instanceId || (cfg.id.startsWith('relay_') ? cfg.id.slice(6) : '');
    if (instId && idSet.has(instId) && cfg.enabled !== false) {
      relayIds.push(instId);
      configIds.push(cfg.id);
    }
  }
  return { relayIds, configIds };
}

/**
 * Pick fallback gatewayQuotaLimit metadata from a Relay connect failure result.
 */
export function resolveGatewayQuotaLimitFromConnectFailure(params: {
  instanceId: string;
  code?: string;
  gatewayQuotaLimit?: RelayGatewayQuotaLimitInfo;
}): RelayGatewayQuotaLimitInfo | undefined {
  if (params.gatewayQuotaLimit) {
    return params.gatewayQuotaLimit;
  }
  if (params.code === 'GATEWAY_RELAY_DISABLED' || params.code === 'QUOTA_MAX_GATEWAYS') {
    return {
      kind: params.code === 'GATEWAY_RELAY_DISABLED' ? 'paused' : 'max_gateways',
      instanceId: params.instanceId,
      limit: 2,
      admittedCount: 0,
      onlineCount: 0,
      gateways: [],
    };
  }
  return undefined;
}
