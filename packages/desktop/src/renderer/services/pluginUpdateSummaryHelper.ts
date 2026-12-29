import {
  fetchLatestPluginManifest,
  summarizeGatewayPluginUpdates,
  type GatewayPluginUpdateState,
  type GatewayPluginUpdateSummary,
  type PluginLatestManifestInfo,
} from '@hermes-flux/core';
import type { SettingsActions, SettingsGatewayItem, TitlebarGatewayHealthItem } from '@hermes-flux/ui';
import type { GatewayPluginUpdateService } from './gatewayPluginUpdateService.js';
import { createGatewayPluginUpdateService } from './gatewayPluginUpdateService.js';
import type { GatewayRelayInstallService } from './gatewayRelayInstallService.js';
import { createGatewayRelayInstallService, persistGatewayInstallId } from './gatewayRelayInstallService.js';
import type { GatewayInstanceConfig, GatewayRestProxyRequest } from '@hermes-flux/core';
import type { I18nKey, StorageWriteFailure } from '@hermes-flux/ui';
import type { SettingsRelayController } from './settingsRelayActions.js';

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
  relayInstallService?: GatewayRelayInstallService,
): SettingsGatewayItem[] {
  if ((!statesByGatewayId || statesByGatewayId.size === 0) && !relayInstallService) {
    return [...gateways];
  }
  return gateways.map((gw) => {
    const state = statesByGatewayId?.get(gw.id);
    const relayInstall = relayInstallService?.getStateForGateway(gw);
    if (!state && !relayInstall) return gw;
    return {
      ...gw,
      ...(state ? { pluginUpdate: state } : {}),
      ...(relayInstall ? { relayInstall } : {}),
    };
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
  relayInstallService?: GatewayRelayInstallService,
): Pick<
  SettingsActions,
  | 'onCheckGatewayPluginUpdate'
  | 'onUpdateGatewayPlugin'
  | 'onRestartGatewayAfterPluginUpdate'
  | 'onCancelGatewayPluginConfirm'
  | 'onStartDirectRelayInstall'
  | 'onConfirmDirectRelayInstall'
  | 'onRetryDirectRelayInstall'
  | 'onResetDirectRelayInstall'
> {
  return {
    ...(service
      ? {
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
        }
      : {}),
    ...(relayInstallService
      ? {
          onStartDirectRelayInstall: async (gatewayId) => {
            await relayInstallService.startInstall(gatewayId);
          },
          onConfirmDirectRelayInstall: async (gatewayId, opts) => {
            await relayInstallService.confirmInstall(gatewayId, opts);
          },
          onRetryDirectRelayInstall: async (gatewayId) => {
            await relayInstallService.retry(gatewayId);
          },
          onResetDirectRelayInstall: (gatewayId) => {
            relayInstallService.reset(gatewayId);
          },
        }
      : {}),
  };
}

async function fetchLatestPluginManifestWithBridge(): Promise<PluginLatestManifestInfo | null> {
  const bridge = (
    globalThis as {
      hermesDesktop?: {
        fetchRelayPluginLatestManifest?: () => Promise<PluginLatestManifestInfo | null>;
      };
    }
  ).hermesDesktop;
  if (typeof bridge?.fetchRelayPluginLatestManifest === 'function') {
    try {
      const viaBridge = await bridge.fetchRelayPluginLatestManifest();
      if (viaBridge) return viaBridge;
    // gate-degrade: local live proxy unavailable; fall back to direct fetchLatestPluginManifest
    } catch {
      // fall through
    }
  }
  return fetchLatestPluginManifest();
}

export function createRendererPluginServices(opts: {
  getConfigs: () => readonly {
    id: string;
    name: string;
    url: string;
    installId?: string;
    enabled?: boolean;
    routeKind?: string;
    relay?: unknown;
    endpoints?: readonly import('@hermes-flux/core').GatewayEndpointConfig[];
    routePolicy?: import('@hermes-flux/core').GatewayRoutePolicy;
  }[];
  getSlot: (gatewayId: string) => WaitForSlotLike & {
    activeRouteKind?: string;
    activeEndpointUrl?: string;
    restProxy?: (req: GatewayRestProxyRequest) => Promise<unknown>;
    capabilityStore?: import('@hermes-flux/core').GatewayCapabilityStore;
  } | undefined;
  getClient: (gatewayId: string) => {
    request<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  } | null;
  onGatewayRestartCompleted?: (gatewayId: string) => void;
  onStateChange: () => void;
  showToast: (message: string, durationMs?: number, tone?: 'success' | 'info' | 'warning' | 'error') => void;
  t: (key: I18nKey, params?: Record<string, string | number>) => string;
}): {
  pluginUpdateService: GatewayPluginUpdateService;
  relayInstallService: GatewayRelayInstallService;
} {
  const restProxy = async (gatewayId: string, req: GatewayRestProxyRequest): Promise<unknown> => {
    const s = opts.getSlot(gatewayId);
    if (!s?.restProxy) throw new Error('Gateway slot unavailable');
    return s.restProxy(req);
  };
  const notifyRestartCompleted = (gatewayId: string): void => {
    if (opts.onGatewayRestartCompleted) {
      opts.onGatewayRestartCompleted(gatewayId);
      return;
    }
    opts.getSlot(gatewayId)?.capabilityStore?.recordGatewayRestartCompleted(gatewayId);
  };
  const pluginUpdateService = createGatewayPluginUpdateService({
    getGateways: () => buildPluginUpdateGatewayDescriptors(opts.getConfigs(), opts.getSlot),
    getClient: opts.getClient,
    restProxy,
    waitForGatewayReady: (gw, ms) => waitForGatewaySlotReady(opts.getSlot, gw, ms),
    onGatewayRestartCompleted: notifyRestartCompleted,
    fetchLatestManifest: fetchLatestPluginManifestWithBridge,
    onStateChange: opts.onStateChange,
    showToast: opts.showToast,
    t: opts.t,
  });
  const relayInstallService = createGatewayRelayInstallService({
    getGateways: () =>
      opts.getConfigs().map((cfg) => {
        const slot = opts.getSlot(cfg.id);
        return {
          id: cfg.id,
          name: cfg.name,
          url: cfg.url,
          installId: cfg.installId,
          enabled: cfg.enabled !== false,
          hasRelay: Boolean(cfg.relay) || cfg.routeKind === 'relay',
          routeKind: cfg.routeKind,
          activeRouteKind: slot?.activeRouteKind,
          activeEndpointUrl: slot?.activeEndpointUrl,
          status: cfg.enabled === false ? 'disabled' : slot?.connected ? 'connected' : 'offline',
          endpoints: cfg.endpoints,
          routePolicy: cfg.routePolicy,
          pluginUpdate: pluginUpdateService.getState(cfg.id),
        };
      }),
    getClient: opts.getClient,
    restProxy,
    pluginUpdateService,
    waitForGatewayReady: (gw, ms) => waitForGatewaySlotReady(opts.getSlot, gw, ms),
    onGatewayRestartCompleted: notifyRestartCompleted,
    fetchLatestManifest: fetchLatestPluginManifestWithBridge,
    onStateChange: opts.onStateChange,
    t: opts.t,
  });
  return { pluginUpdateService, relayInstallService };
}

export function bindRelayInstallCloudContext(opts: {
  relayInstallService?: GatewayRelayInstallService;
  relayController: SettingsRelayController;
  getGatewayConfigs: () => GatewayInstanceConfig[];
  saveGatewayConfigs: (configs: readonly GatewayInstanceConfig[]) => StorageWriteFailure;
}): void {
  if (!opts.relayInstallService) return;
  opts.relayInstallService.bindCloudContext({
    createAutoEnrollBindingCode: (ttlSec, expectedInstallId) =>
      opts.relayController.createAutoEnrollBindingCode(ttlSec, expectedInstallId),
    refreshCloudInstances: async () => {
      await opts.relayController.actions.onRelayRefreshInstances?.();
    },
    getCloudInstanceIds: () =>
      new Set(opts.relayController.getSnapshot().instances.map((i) => i.instanceId)),
    updateInstanceRoutes: opts.relayController.actions.onRelayUpdateInstanceRoutes
      ? (instanceId, endpoints, routePolicy) =>
          opts.relayController.actions.onRelayUpdateInstanceRoutes!(instanceId, endpoints, routePolicy)
      : undefined,
    persistLocalInstallId: (gatewayId, installId) => {
      const res = persistGatewayInstallId(opts.getGatewayConfigs(), gatewayId, installId);
      if (res.changed) {
        opts.saveGatewayConfigs(res.configs);
      }
    },
  });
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

export function hasActivePluginOrRelayOperation(
  pluginUpdateService?: Pick<GatewayPluginUpdateService, 'getStatesMap'> | null,
  relayInstallService?: Pick<GatewayRelayInstallService, 'getStatesMap'> | null,
): boolean {
  if (pluginUpdateService) {
    for (const st of pluginUpdateService.getStatesMap().values()) {
      if (st.phase === 'updating' || st.phase === 'restarting' || st.phase === 'reconnecting') {
        return true;
      }
    }
  }
  if (relayInstallService) {
    for (const st of relayInstallService.getStatesMap().values()) {
      if (st.phase === 'installing' || st.phase === 'restarting' || st.phase === 'enrolling') {
        return true;
      }
    }
  }
  return false;
}

export interface UnloadEventLike {
  preventDefault?: () => void;
  returnValue?: string;
}

export interface UnloadWindowLike {
  addEventListener: (
    type: 'beforeunload' | 'pagehide',
    listener: (ev?: UnloadEventLike) => void,
    options?: { once?: boolean },
  ) => void;
}

export function bindRendererBeforeUnloadGuard(
  targetWindow: UnloadWindowLike,
  isActive: () => boolean,
  disposeAll: () => void,
): void {
  let disposed = false;
  const runDispose = (): void => {
    if (disposed) return;
    disposed = true;
    disposeAll();
  };
  targetWindow.addEventListener('beforeunload', (ev) => {
    if (isActive()) {
      ev?.preventDefault?.();
      if (ev && typeof ev === 'object') ev.returnValue = '';
      return;
    }
    runDispose();
  });
  targetWindow.addEventListener('pagehide', () => runDispose(), { once: true });
}


