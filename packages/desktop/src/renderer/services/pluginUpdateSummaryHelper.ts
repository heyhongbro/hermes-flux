import {
  summarizeGatewayPluginUpdates,
  type GatewayPluginUpdateState,
  type GatewayPluginUpdateSummary,
} from '@hermes-flux/core';
import type { SettingsActions, SettingsGatewayItem, TitlebarGatewayHealthItem } from '@hermes-flux/ui';
import type { GatewayPluginUpdateService } from './gatewayPluginUpdateService.js';

export interface PluginUpdateGatewayLike {
  readonly id: string;
  readonly name: string;
  readonly enabled?: boolean;
  readonly hasRelay?: boolean;
  readonly routeKind?: string;
}

export function attachPluginUpdatesToSettingsGateways(
  gateways: readonly SettingsGatewayItem[],
  statesByGatewayId?: ReadonlyMap<string, GatewayPluginUpdateState>,
): SettingsGatewayItem[] {
  if (!statesByGatewayId || statesByGatewayId.size === 0) return [...gateways];
  return gateways.map((gw) => {
    const state = statesByGatewayId.get(gw.id);
    return state ? { ...gw, pluginUpdate: state } : gw;
  });
}

export function attachPluginUpdatesToTitlebarGateways(
  gateways: readonly TitlebarGatewayHealthItem[] | undefined,
  summary: GatewayPluginUpdateSummary | undefined,
): TitlebarGatewayHealthItem[] | undefined {
  if (!gateways || !summary || summary.items.length === 0) return gateways ? [...gateways] : undefined;
  const byId = new Map(summary.items.map((item) => [item.gatewayId, item.state]));
  return gateways.map((gw) => {
    const state = byId.get(gw.gatewayId);
    if (!state || !state.updateAvailable) return gw;
    return {
      ...gw,
      pluginUpdateAvailable: true,
      pluginUpdateTarget: state.updateTarget ?? state.latestVersion ?? state.latestSha ?? null,
    };
  });
}

export function deriveGatewayPluginUpdateSummary(
  statesByGatewayId: ReadonlyMap<string, GatewayPluginUpdateState>,
  gateways: readonly PluginUpdateGatewayLike[],
): GatewayPluginUpdateSummary {
  return summarizeGatewayPluginUpdates(statesByGatewayId, gateways);
}

export function createGatewayPluginUpdateSettingsActions(
  service?: GatewayPluginUpdateService,
): Pick<
  SettingsActions,
  | 'onCheckGatewayPluginUpdate'
  | 'onUpdateGatewayPlugin'
  | 'onRestartGatewayAfterPluginUpdate'
  | 'onCancelGatewayPluginConfirm'
> {
  if (!service) return {};
  return {
    onCheckGatewayPluginUpdate: async (gatewayId, opts) => {
      await service.checkGateway(gatewayId, opts);
    },
    onUpdateGatewayPlugin: async (gatewayId, opts) => {
      await service.startUpdate(gatewayId, opts);
    },
    onRestartGatewayAfterPluginUpdate: async (gatewayId) => {
      await service.restartGateway(gatewayId);
    },
    onCancelGatewayPluginConfirm: (gatewayId) => {
      service.cancelPendingConfirm(gatewayId);
    },
  };
}

export interface WaitForSlotLike {
  readonly connected?: boolean;
  readonly client?: { request<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> } | null;
}

export async function waitForGatewaySlotReady(
  getSlot: (gatewayId: string) => WaitForSlotLike | undefined,
  gatewayId: string,
  timeoutMs: number,
  pollIntervalMs = 350,
): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() <= deadline) {
    const slot = getSlot(gatewayId);
    if (slot?.connected && slot.client) {
      return true;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, Math.min(pollIntervalMs, remaining));
    });
  }
  const finalSlot = getSlot(gatewayId);
  return Boolean(finalSlot?.connected && finalSlot.client);
}

export function buildPluginUpdateGatewayDescriptors(
  configs: readonly { id: string; name: string; enabled?: boolean; routeKind?: string; relay?: unknown }[],
  getSlot: (gatewayId: string) => { connected?: boolean } | undefined,
): Array<{ id: string; name: string; enabled: boolean; hasRelay: boolean; routeKind?: string; status: string }> {
  return configs.map((cfg) => ({
    id: cfg.id,
    name: cfg.name,
    enabled: cfg.enabled !== false,
    hasRelay: Boolean(cfg.relay) || cfg.routeKind === 'relay',
    routeKind: cfg.routeKind,
    status: cfg.enabled === false ? 'disabled' : getSlot(cfg.id)?.connected ? 'connected' : 'offline',
  }));
}


