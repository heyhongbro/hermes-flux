import {
  buildRelaySyntheticOrigin,
  DEFAULT_CACHE_GATEWAY_ID,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  deriveGatewayShortLabel,
  isRelaySyntheticUrl,
  type GatewayInstanceConfig,
  type RelayAccountInstance,
} from '@hermes-flux/core';
import type {
  I18nKey,
  RelayAccountInstanceView,
  RelayAccountSnapshot,
  RelayLoginDraft,
  SettingsActions,
  StorageWriteFailure,
} from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import type { RelayAccountStatusView } from '../../main/relayAccountService.js';
import { upsertGatewayConfig } from '../gateway/gatewayRegistryStore.js';
import type { AppState } from '../state/appState.js';
import { reportStorageFailure } from './settingsStorageHelpers.js';

export interface SettingsRelayControllerDeps {
  readonly getState: () => AppState;
  readonly getDesktopApi: () => HermesDesktopBridge | undefined;
  readonly getGatewayConfigs: () => GatewayInstanceConfig[];
  readonly saveGatewayConfigs: (configs: readonly GatewayInstanceConfig[]) => StorageWriteFailure;
  readonly syncConfiguredGateways?: (options?: {
    configs?: readonly GatewayInstanceConfig[];
    connectIds?: readonly string[];
    disconnectIds?: readonly string[];
  }) => Promise<void>;
  readonly applyLegacyGatewayDraft: (draft: {
    url: string;
    username: string;
    password: string;
    profileName: string;
  }) => void;
  readonly connect?: () => Promise<void> | void;
  readonly render: () => void;
  readonly bootLog: { warn(message: string, meta?: Record<string, unknown>): void };
  readonly showToast: (message: string, durationMs?: number) => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
}

export interface SettingsRelayController {
  ensureLoaded(force?: boolean): Promise<void>;
  getSnapshot(): RelayAccountSnapshot;
  actions: Pick<
    SettingsActions,
    | 'onRelayLogin'
    | 'onRelayLogout'
    | 'onRelayRefreshInstances'
    | 'onRelayConnectInstance'
  >;
}

export function createSettingsRelayController(
  deps: SettingsRelayControllerDeps,
): SettingsRelayController {
  let snapshot: RelayAccountSnapshot = {
    status: 'idle',
    controlPlaneUrl: DEFAULT_RELAY_CONTROL_PLANE_URL,
    instances: [],
    busy: false,
  };
  let loadedOnce = false;

  function applyStatusView(view: RelayAccountStatusView): void {
    snapshot = {
      status: view.loggedIn ? 'signed_in' : 'signed_out',
      controlPlaneUrl: view.controlPlaneUrl || DEFAULT_RELAY_CONTROL_PLANE_URL,
      ...(view.user
        ? {
            email: view.user.email,
            displayName: view.user.displayName,
            policyId: view.user.policyId,
          }
        : {}),
      deviceId: view.deviceId,
      instances: view.instances.map((inst) => ({
        instanceId: inst.instanceId,
        hostname: inst.hostname,
        gwPubKeyHex: inst.gwPubKeyHex,
        activePopId: inst.activePopId,
        activePopRegion: inst.activePopRegion,
        activePopHealthy: inst.activePopHealthy,
        deviceCount: inst.devices.filter((d) => d.revokedAtMs === null).length,
      })),
      busy: false,
      ...(view.error ? { error: view.error } : {}),
    };
  }

  async function syncCloudInstancesToGateways(
    instances: readonly RelayAccountInstance[],
    options: { autoConnect: boolean; notifyToast?: boolean },
  ): Promise<void> {
    let nextConfigs = deps.getGatewayConfigs();
    const activeInstanceIds = new Set(instances.map((i) => i.instanceId));
    const staleConfigs = nextConfigs.filter(
      (c) => c.routeKind === 'relay' && c.relay?.instanceId && !activeInstanceIds.has(c.relay.instanceId),
    );
    const staleIds = staleConfigs.map((c) => c.id);
    if (instances.length === 0 && staleIds.length === 0) return;

    const state = deps.getState();
    if (
      nextConfigs.length === 0 &&
      state.gatewayUrl?.trim() &&
      !isRelaySyntheticUrl(state.gatewayUrl)
    ) {
      const cleanUrl = state.gatewayUrl.trim();
      const cleanUser = (state.username || '').trim();
      nextConfigs = [
        {
          id: DEFAULT_CACHE_GATEWAY_ID,
          name: deriveGatewayShortLabel('', cleanUrl),
          url: cleanUrl,
          enabled: true,
          routeKind: 'direct',
          ...(cleanUser ? { username: cleanUser } : {}),
        },
      ];
    }

    if (staleIds.length > 0) {
      const staleSet = new Set(staleIds);
      nextConfigs = nextConfigs.filter((c) => !staleSet.has(c.id));
      const desktopApi = deps.getDesktopApi();
      for (const stale of staleConfigs) {
        if (stale.relay?.instanceId) {
          await desktopApi?.relayDisconnectInstance?.(stale.relay.instanceId);
        }
      }
    }

    for (const inst of instances) {
      const entryId = `relay_${inst.instanceId}`;
      const existing = nextConfigs.find((c) => c.id === entryId);
      const nextEntry: GatewayInstanceConfig = {
        id: entryId,
        name: inst.hostname || inst.instanceId,
        url: buildRelaySyntheticOrigin(inst.instanceId),
        enabled: existing ? existing.enabled !== false : true,
        routeKind: 'relay',
        relay: {
          instanceId: inst.instanceId,
          gwPubKey: inst.gwPubKeyHex,
          ...(inst.activePopRegion ? { regionHint: inst.activePopRegion } : {}),
        },
      };
      nextConfigs = upsertGatewayConfig(nextConfigs, nextEntry);
    }

    reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));

    const onlineConnectIds = instances
      .filter((inst) => inst.activePopHealthy)
      .map((inst) => `relay_${inst.instanceId}`)
      .filter((id) => {
        const cfg = nextConfigs.find((c) => c.id === id);
        return Boolean(cfg && cfg.enabled !== false);
      });

    const connectTargets = options.autoConnect ? onlineConnectIds : [];
    if (staleIds.length === 0 && connectTargets.length === 0) return;

    if (nextConfigs.length <= 1) {
      if (connectTargets.length > 0 && nextConfigs.length === 1) {
        const firstEntry = nextConfigs[0];
        state.settingsGatewayId = firstEntry.id;
        deps.applyLegacyGatewayDraft({
          url: firstEntry.url,
          username: '',
          password: '',
          profileName: state.profileName || 'default',
        });
        await deps.connect?.();
      } else if (staleIds.length > 0 && nextConfigs.length > 0) {
        await deps.syncConfiguredGateways?.({
          configs: nextConfigs,
          disconnectIds: staleIds,
        });
      }
    } else {
      if (!state.settingsGatewayId && connectTargets.length > 0) {
        state.settingsGatewayId = connectTargets[0];
      }
      await deps.syncConfiguredGateways?.({
        configs: nextConfigs,
        connectIds: connectTargets,
        disconnectIds: staleIds,
      });
    }

    if (options.notifyToast && connectTargets.length > 0) {
      deps.showToast(deps.t('settings.relayAutoSyncToast'));
    }
  }

  async function refreshStatus(): Promise<void> {
    const desktopApi = deps.getDesktopApi();
    if (!desktopApi?.relayGetAccountStatus) return;
    snapshot = { ...snapshot, busy: true, error: undefined };
    deps.render();
    try {
      const view = await desktopApi.relayGetAccountStatus();
      applyStatusView(view);
      loadedOnce = true;
      if (view.loggedIn) {
        const current = deps.getGatewayConfigs();
        const existingIds = new Set(current.map((c) => c.id));
        const activeIds = new Set(view.instances.map((i) => `relay_${i.instanceId}`));
        const hasMissingOnline = view.instances.some(
          (i) => i.activePopHealthy && !existingIds.has(`relay_${i.instanceId}`),
        );
        const hasStaleCloud = current.some(
          (c) => c.routeKind === 'relay' && !activeIds.has(c.id),
        );
        if (hasMissingOnline || hasStaleCloud) {
          await syncCloudInstancesToGateways(view.instances, { autoConnect: true });
        }
      }
    } catch (err) {
      snapshot = {
        ...snapshot,
        status: 'signed_out',
        busy: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    deps.render();
  }

  return {
    async ensureLoaded(force = false): Promise<void> {
      if (loadedOnce && !force) return;
      await refreshStatus();
    },

    getSnapshot(): RelayAccountSnapshot {
      return snapshot;
    },

    actions: {
      onRelayLogin: async (draft: RelayLoginDraft) => {
        const desktopApi = deps.getDesktopApi();
        if (!desktopApi?.relayLogin) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        const res = await desktopApi.relayLogin({
          controlPlaneUrl: draft.controlPlaneUrl,
          email: draft.email,
          password: draft.password,
        });
        if (!res.ok || !res.status) {
          const msg = res.error || deps.t('settings.relayLoginFailed');
          snapshot = { ...snapshot, busy: false, error: msg };
          deps.render();
          return { ok: false, message: msg };
        }
        applyStatusView(res.status);
        await syncCloudInstancesToGateways(res.status.instances, {
          autoConnect: true,
          notifyToast: true,
        });
        deps.render();
        return { ok: true };
      },

      onRelayLogout: async () => {
        const desktopApi = deps.getDesktopApi();
        await desktopApi?.relayLogout?.();
        const current = deps.getGatewayConfigs();
        const removedIds = current.filter((c) => c.routeKind === 'relay').map((c) => c.id);
        if (removedIds.length > 0) {
          const remaining = current.filter((c) => c.routeKind !== 'relay');
          reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(remaining));
          if (remaining.length > 0) {
            await deps.syncConfiguredGateways?.({
              configs: remaining,
              disconnectIds: removedIds,
            });
          }
        }
        snapshot = {
          status: 'signed_out',
          controlPlaneUrl: snapshot.controlPlaneUrl,
          instances: [],
          busy: false,
        };
        deps.render();
      },

      onRelayRefreshInstances: async () => {
        const desktopApi = deps.getDesktopApi();
        if (!desktopApi?.relayRefreshInstances) return;
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        const res = await desktopApi.relayRefreshInstances();
        if (res.status) {
          applyStatusView(res.status);
          if (res.status.loggedIn) {
            await syncCloudInstancesToGateways(res.status.instances, { autoConnect: true });
          }
        } else {
          snapshot = { ...snapshot, busy: false, error: res.error };
        }
        deps.render();
      },

      onRelayConnectInstance: async (instanceId: string) => {
        const desktopApi = deps.getDesktopApi();
        if (!desktopApi?.relayConnectInstance) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        const inst = snapshot.instances.find((i: RelayAccountInstanceView) => i.instanceId === instanceId);
        snapshot = { ...snapshot, connectingInstanceId: instanceId, error: undefined };
        deps.render();

        const res = await desktopApi.relayConnectInstance({
          instanceId,
          gwPubKeyHex: inst?.gwPubKeyHex,
        });
        if (!res.ok || !res.gatewayUrl) {
          const msg = res.error || 'Relay connect failed';
          snapshot = { ...snapshot, connectingInstanceId: undefined, error: msg };
          deps.render();
          return { ok: false, message: msg };
        }

        const existingConfigs = deps.getGatewayConfigs();
        const entryId = `relay_${instanceId}`;
        const nextEntry: GatewayInstanceConfig = {
          id: entryId,
          name: inst?.hostname ? `${inst.hostname} (Relay)` : `Relay ${instanceId}`,
          url: res.gatewayUrl,
          enabled: true,
          routeKind: 'relay',
          relay: {
            instanceId,
            gwPubKey: inst?.gwPubKeyHex || '',
            ...(res.regionId ? { regionHint: res.regionId } : {}),
          },
        };
        const nextConfigs = upsertGatewayConfig(existingConfigs, nextEntry);
        reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));
        const state = deps.getState();
        state.settingsGatewayId = entryId;
        if (nextConfigs.length <= 1) {
          deps.applyLegacyGatewayDraft({
            url: res.gatewayUrl,
            username: '',
            password: '',
            profileName: state.profileName || 'default',
          });
          await deps.connect?.();
        } else {
          await deps.syncConfiguredGateways?.({
            configs: nextConfigs,
            connectIds: [entryId],
          });
        }

        snapshot = { ...snapshot, connectingInstanceId: undefined };
        deps.showToast(
          deps.t('settings.relayConnectedToast', {
            name: nextEntry.name,
            pop: res.popId || '-',
          }),
        );
        deps.render();
        return { ok: true, gatewayId: entryId };
      },
    },
  };
}
