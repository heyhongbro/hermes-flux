import {
  buildRelaySyntheticOrigin,
  DEFAULT_CACHE_GATEWAY_ID,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  deriveGatewayShortLabel,
  isRelaySyntheticUrl,
  normalizeGatewayOriginUrl,
  toBcp47Locale,
  type GatewayEndpointConfig,
  type GatewayInstanceConfig,
  type GatewayRoutePolicy,
  type RelayAccountInstance,
} from '@hermes-flux/core';
import type {
  I18nKey,
  RelayAccountInstanceView,
  RelayAccountSnapshot,
  RelayBindingCodeView,
  RelayDeviceView,
  RelayEndpointView,
  RelayLoginDraft,
  RelayRoutePolicyView,
  SettingsActions,
  StorageWriteFailure,
} from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import type { RelayAccountStatusView } from '../../main/relayAccountService.js';
import {
  deleteGatewayPassword,
  resolveGatewayInstancePassword,
  saveGatewayPassword,
  upsertGatewayConfig,
} from '../gateway/gatewayRegistryStore.js';
import type { AppState } from '../state/appState.js';
import {
  resolveAffectedRelayConfigsAfterAccessChange,
  waitForAdmittedRelaysOnline,
} from '../gateway/relayGatewayAccessRuntime.js';
import { reportStorageFailure, resetStateForZeroGateways } from './settingsStorageHelpers.js';

export interface SettingsRelayControllerDeps {
  readonly getState: () => AppState;
  readonly getDesktopApi: () => HermesDesktopBridge | undefined;
  readonly getGatewayConfigs: () => GatewayInstanceConfig[];
  readonly saveGatewayConfigs: (configs: readonly GatewayInstanceConfig[]) => StorageWriteFailure;
  readonly syncConfiguredGateways?: (options?: {
    configs?: readonly GatewayInstanceConfig[];
    connectIds?: readonly string[];
    disconnectIds?: readonly string[];
    allowDisplacedReclaim?: boolean;
  }) => Promise<void>;
  readonly connect?: () => Promise<void> | void;
  readonly render: () => void;
  readonly bootLog: { warn(message: string, meta?: Record<string, unknown>): void };
  readonly showToast: (message: string, durationMs?: number) => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
}

export interface SettingsRelayController {
  hydrateCachedStatus(): Promise<void>;
  syncInBackground(): Promise<void>;
  ensureLoaded(force?: boolean): Promise<void>;
  getSnapshot(): RelayAccountSnapshot;
  upsertDirectToCloud: NonNullable<SettingsActions['onRelayUpsertDirectInstance']>;
  syncInstanceRoutesToCloud(
    instanceId: string,
    endpoints: readonly Partial<RelayEndpointView>[],
    routePolicy?: RelayRoutePolicyView,
    opts?: { reconnect?: boolean },
  ): Promise<{ ok: boolean; message?: string }>;
  createAutoEnrollBindingCode(
    ttlSec: number,
    expectedInstallId?: string,
  ): Promise<{
    ok: boolean;
    preAuthKey?: string;
    expiresAtMs?: number;
    ttlSec?: number;
    message?: string;
  }>;
  actions: Pick<
    SettingsActions,
    | 'onRelayLogin'
    | 'onRelayLogout'
    | 'onRelayRefreshInstances'
    | 'onRelayConnectInstance'
    | 'onRelayRequestOtp'
    | 'onRelayVerifyOtp'
    | 'onRelayCreateBindingCode'
    | 'onRelayRenameInstance'
    | 'onRelayUpdateInstanceRoutes'
    | 'onRelayUpsertDirectInstance'
    | 'onRelayUnbindInstance'
    | 'onRelayRevokeDevice'
    | 'onRelayDisconnectDevice'
    | 'onRelayUpdateGatewayAccess'
    | 'onRelayReauthorizeDevice'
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
  let statusVersion = 0;
  let authGeneration = 0;
  let refreshInFlight: Promise<void> | null = null;
  let bindingRequest = 0;
  let bindingCode: RelayBindingCodeView | null = null;

  function getActiveBindingCode(): RelayBindingCodeView | null {
    if (bindingCode && bindingCode.expiresAtMs <= Date.now()) {
      bindingCode = null;
    }
    return bindingCode;
  }

  function applyStatusView(view: RelayAccountStatusView): void {
    statusVersion += 1;
    if (!view.loggedIn || view.user?.email !== snapshot.email ||
        (view.controlPlaneUrl || DEFAULT_RELAY_CONTROL_PLANE_URL) !== snapshot.controlPlaneUrl) {
      bindingRequest += 1;
      bindingCode = null;
    }
    const devices: readonly RelayDeviceView[] | undefined = view.devices
      ? view.devices.map((d) => ({
          deviceId: d.deviceId,
          instanceId: d.instanceId,
          label: d.label,
          ...(d.platform !== undefined ? { platform: d.platform } : {}),
          ...(d.appVersion !== undefined ? { appVersion: d.appVersion } : {}),
          ...(d.osMajor !== undefined ? { osMajor: d.osMajor } : {}),
          ...(d.lastSeenMs !== undefined ? { lastSeenMs: d.lastSeenMs } : {}),
          ...(d.createdAtMs !== undefined ? { createdAtMs: d.createdAtMs } : {}),
          revokedAtMs: d.revokedAtMs,
          clientPubKeyHex: d.clientPubKeyHex,
        }))
      : undefined;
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
      ...(view.usage
        ? {
            usage: {
              monthlyBytes: view.usage.monthlyBytes,
              limitBytes: view.usage.limitBytes,
            },
          }
        : {}),
      instances: view.instances.map((inst) => ({
        instanceId: inst.instanceId,
        ...(inst.installId !== undefined ? { installId: inst.installId } : {}),
        hostname: inst.hostname,
        ...(inst.displayName !== undefined ? { displayName: inst.displayName } : {}),
        gwPubKeyHex: inst.gwPubKeyHex,
        ...(inst.keyEpoch !== undefined ? { keyEpoch: inst.keyEpoch } : {}),
        ...(inst.hasRelay !== undefined ? { hasRelay: inst.hasRelay } : {}),
        ...(inst.relayEnabled !== undefined ? { relayEnabled: inst.relayEnabled } : {}),
        ...(inst.endpoints !== undefined ? { endpoints: inst.endpoints } : {}),
        ...(inst.routePolicy !== undefined ? { routePolicy: inst.routePolicy } : {}),
        activePopId: inst.activePopId,
        activePopRegion: inst.activePopRegion,
        activePopHealthy: inst.activePopHealthy,
        ...(inst.online !== undefined ? { online: inst.online } : {}),
        ...(inst.lastSeenMs !== undefined ? { lastSeenMs: inst.lastSeenMs } : {}),
        deviceCount: (inst.devices ?? []).filter((d) => d.revokedAtMs === null).length,
      })),
      ...(devices ? { devices } : {}),
      ...(view.onlineRelayDeviceIds ? { onlineRelayDeviceIds: view.onlineRelayDeviceIds } : {}),
      ...(view.maxRelayClients !== undefined ? { maxRelayClients: view.maxRelayClients } : {}),
      ...(view.maxRelayGateways !== undefined ? { maxRelayGateways: view.maxRelayGateways } : {}),
      bindingCode: view.loggedIn ? getActiveBindingCode() : null,
      busy: false,
      ...(view.error ? { error: view.error } : {}),
    };
  }

  function findMatchingGatewayConfig(
    configs: readonly GatewayInstanceConfig[],
    inst: RelayAccountInstance,
  ): GatewayInstanceConfig | undefined {
    const entryId = `relay_${inst.instanceId}`;
    const byEntry = configs.find((c) => c.id === entryId);
    if (byEntry) return byEntry;
    if (inst.installId) {
      const byInstall = configs.find((c) => c.installId && c.installId === inst.installId);
      if (byInstall) return byInstall;
    }
    if ((inst.endpoints?.length ?? 0) > 0) {
      return configs.find((c) => {
        const normUrl = c.url.trim().replace(/\/+$/, '');
        return Boolean(normUrl && inst.endpoints!.some((ep) => ep.url.trim().replace(/\/+$/, '') === normUrl));
      });
    }
    return undefined;
  }

  async function mergeCloudInstancesIntoConfigs(
    initialConfigs: readonly GatewayInstanceConfig[],
    instances: readonly RelayAccountInstance[],
  ): Promise<{ configs: GatewayInstanceConfig[]; migratedIds: Map<string, string> }> {
    const state = deps.getState();
    let nextConfigs = [...initialConfigs];
    const migratedIds = new Map<string, string>();
    for (const inst of instances) {
      const entryId = `relay_${inst.instanceId}`;
      const existing = findMatchingGatewayConfig(nextConfigs, inst);
      if (existing && existing.id !== entryId) {
        migratedIds.set(existing.id, entryId);
        nextConfigs = nextConfigs.filter((c) => c.id !== existing.id);
      }

      const cloudEndpoints = [...(inst.endpoints ?? [])];
      const seenEndpointUrls = new Set(
        cloudEndpoints.map((e) => normalizeGatewayOriginUrl(e.url)).filter(Boolean),
      );
      if (existing?.endpoints?.length) {
        for (const ep of existing.endpoints) {
          const cleanEpUrl = (ep.url ?? '').trim().replace(/\/+$/, '');
          const normEpUrl = normalizeGatewayOriginUrl(cleanEpUrl);
          if (!cleanEpUrl || isRelaySyntheticUrl(cleanEpUrl) || !normEpUrl || seenEndpointUrls.has(normEpUrl)) {
            continue;
          }
          seenEndpointUrls.add(normEpUrl);
          cloudEndpoints.push({ ...ep, url: cleanEpUrl });
        }
      }
      if (existing && existing.url.trim() && !isRelaySyntheticUrl(existing.url)) {
        const cleanUrl = existing.url.trim().replace(/\/+$/, '');
        const normUrl = normalizeGatewayOriginUrl(cleanUrl);
        if (normUrl && !seenEndpointUrls.has(normUrl)) {
          seenEndpointUrls.add(normUrl);
          cloudEndpoints.unshift({
            id: 'ep_local',
            kind: existing.routeKind === 'lan' ? 'lan' : 'custom-direct',
            url: cleanUrl,
            label: existing.name || 'Direct',
            priority: 0,
            enabled: true,
          });
        }
      }

      const hasRelay = inst.hasRelay ?? Boolean(inst.gwPubKeyHex);
      const primaryUrl = hasRelay
        ? buildRelaySyntheticOrigin(inst.instanceId)
        : cloudEndpoints.find((e) => e.enabled)?.url ?? existing?.url ?? '';

      let nextEntry: GatewayInstanceConfig = {
        ...(existing ?? {}),
        id: entryId,
        name: inst.displayName || inst.hostname || existing?.name || inst.instanceId,
        url: primaryUrl,
        ...(inst.installId ? { installId: inst.installId } : {}),
        enabled: existing ? existing.enabled !== false : true,
        routeKind: hasRelay ? 'relay' : existing?.routeKind ?? 'direct',
        endpoints: cloudEndpoints,
        routePolicy: inst.routePolicy ?? existing?.routePolicy ?? 'auto',
        ...(hasRelay
          ? {
              relay: {
                instanceId: inst.instanceId,
                gwPubKey: inst.gwPubKeyHex,
                ...(inst.keyEpoch !== undefined ? { keyEpoch: inst.keyEpoch } : {}),
                ...(inst.activePopRegion ? { regionHint: inst.activePopRegion } : {}),
              },
            }
          : {}),
      };
      if (
        existing &&
        (existing.id !== nextEntry.id ||
          normalizeGatewayOriginUrl(existing.url) !== normalizeGatewayOriginUrl(nextEntry.url))
      ) {
        const legacyOrigin = normalizeGatewayOriginUrl(state.gatewayUrl || '');
        const matchesLegacy =
          existing.id === DEFAULT_CACHE_GATEWAY_ID ||
          (Boolean(legacyOrigin) &&
            (normalizeGatewayOriginUrl(existing.url) === legacyOrigin ||
              Boolean(existing.endpoints?.some((ep) => normalizeGatewayOriginUrl(ep.url) === legacyOrigin))));
        const desktopApi = deps.getDesktopApi();
        const existingPwd = await resolveGatewayInstancePassword(
          existing,
          desktopApi,
          matchesLegacy ? state.password || '' : '',
        );
        if (existingPwd) {
          const saved = await saveGatewayPassword(nextEntry, existingPwd, desktopApi);
          if (saved.credentialRef) {
            nextEntry = { ...nextEntry, credentialRef: saved.credentialRef };
          }
        }
      }
      nextConfigs = upsertGatewayConfig(nextConfigs, nextEntry);
    }
    return { configs: nextConfigs, migratedIds };
  }

  async function seedMissingCloudConfigsLocally(instances: readonly RelayAccountInstance[]): Promise<void> {
    const current = deps.getGatewayConfigs();
    const missing = instances.filter((inst) => !findMatchingGatewayConfig(current, inst));
    if (missing.length === 0) return;
    const { configs: nextConfigs } = await mergeCloudInstancesIntoConfigs(current, missing);
    reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));
  }

  interface ReconciledCloudSync {
    readonly nextConfigs: GatewayInstanceConfig[];
    readonly staleConfigs: GatewayInstanceConfig[];
    readonly staleIds: string[];
    readonly connectTargets: string[];
  }

  async function reconcileCloudInstancesLocally(
    instances: readonly RelayAccountInstance[],
    options: {
      autoConnect: boolean;
      onlyConnectNew?: boolean;
      reconnectInstanceId?: string;
    },
  ): Promise<ReconciledCloudSync | null> {
    let nextConfigs = deps.getGatewayConfigs();
    const prevConfigIds = new Set(nextConfigs.map((c) => c.id));
    const activeInstanceIds = new Set(instances.map((i) => i.instanceId));
    const staleConfigs = nextConfigs.filter(
      (c) =>
        (c.routeKind === 'relay' || c.id.startsWith('relay_')) &&
        !activeInstanceIds.has(c.relay?.instanceId || c.id.replace(/^relay_/, '')),
    );
    const staleIds = staleConfigs.map((c) => c.id);
    if (instances.length === 0 && staleIds.length === 0) return null;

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
    }

    const { configs: mergedConfigs, migratedIds } = await mergeCloudInstancesIntoConfigs(nextConfigs, instances);
    nextConfigs = mergedConfigs;

    reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));

    if (state.settingsGatewayId && migratedIds.has(state.settingsGatewayId)) {
      state.settingsGatewayId = migratedIds.get(state.settingsGatewayId)!;
    }

    const migratedConnectIds = Array.from(new Set(migratedIds.values())).filter((id) => {
      const cfg = nextConfigs.find((c) => c.id === id);
      return Boolean(cfg && cfg.enabled !== false);
    });

    const onlineConnectIds = instances
      .filter((inst) => {
        const hasRelay = inst.hasRelay ?? Boolean(inst.gwPubKeyHex);
        const hasDirect = (inst.endpoints ?? []).some((ep) => ep.enabled !== false);
        if (hasRelay && inst.relayEnabled === false && !hasDirect) return false;
        return Boolean(inst.online ?? inst.activePopHealthy);
      })
      .map((inst) => `relay_${inst.instanceId}`)
      .filter((id) => {
        const cfg = nextConfigs.find((c) => c.id === id);
        return Boolean(cfg && cfg.enabled !== false);
      });

    const filteredAutoConnectIds = options.onlyConnectNew
      ? onlineConnectIds.filter((id) => !prevConfigIds.has(id))
      : onlineConnectIds;
    const reconnectId = options.reconnectInstanceId ? `relay_${options.reconnectInstanceId}` : undefined;
    const reconnectCfg = reconnectId ? nextConfigs.find((c) => c.id === reconnectId) : undefined;
    const reconnectTarget = reconnectCfg && reconnectCfg.enabled !== false ? [reconnectCfg.id] : [];
    const baseConnectTargets = options.autoConnect ? filteredAutoConnectIds : reconnectTarget;
    const connectTargets = Array.from(new Set([...baseConnectTargets, ...migratedConnectIds]));
    if (staleIds.length === 0 && connectTargets.length === 0 && migratedIds.size === 0) return null;

    if (
      nextConfigs.length > 0 &&
      (!state.settingsGatewayId || !nextConfigs.some((c) => c.id === state.settingsGatewayId)) &&
      connectTargets.length > 0
    ) {
      state.settingsGatewayId = connectTargets[0];
      state.settingsProfiles = { status: 'idle' };
    }

    return { nextConfigs, staleConfigs, staleIds, connectTargets };
  }

  async function applyGatewayConnectionsForReconciled(
    reconciled: ReconciledCloudSync,
    options?: { notifyToast?: boolean },
  ): Promise<void> {
    const desktopApi = deps.getDesktopApi();
    for (const stale of reconciled.staleConfigs) {
      if (stale.relay?.instanceId) {
        await desktopApi?.relayDisconnectInstance?.(stale.relay.instanceId);
      }
    }
    if (reconciled.nextConfigs.length === 0) {
      await deps.syncConfiguredGateways?.({
        configs: [],
        disconnectIds: reconciled.staleIds,
      });
      resetStateForZeroGateways(deps.getState());
    } else if (deps.syncConfiguredGateways) {
      await deps.syncConfiguredGateways({
        configs: reconciled.nextConfigs,
        connectIds: reconciled.connectTargets,
        disconnectIds: reconciled.staleIds,
      });
    } else if (reconciled.connectTargets.length > 0) {
      await deps.connect?.();
    }
    if (options?.notifyToast && reconciled.connectTargets.length > 0) {
      deps.showToast(deps.t('settings.relayAutoSyncToast'));
    }
  }

  async function syncCloudInstancesToGateways(
    instances: readonly RelayAccountInstance[],
    options: {
      autoConnect: boolean;
      onlyConnectNew?: boolean;
      notifyToast?: boolean;
      reconnectInstanceId?: string;
    },
  ): Promise<void> {
    const reconciled = await reconcileCloudInstancesLocally(instances, options);
    if (!reconciled) return;
    await applyGatewayConnectionsForReconciled(reconciled, options);
  }

  async function hydrateCachedStatus(): Promise<void> {
    const desktopApi = deps.getDesktopApi();
    if (!desktopApi?.relayGetCachedAccountStatus || snapshot.status !== 'idle') return;
    const startVersion = statusVersion;
    try {
      const view = await desktopApi.relayGetCachedAccountStatus();
      if (statusVersion !== startVersion || snapshot.status !== 'idle') return;
      applyStatusView(view);
      if (view.loggedIn && !view.error && view.instances.length > 0) {
        await seedMissingCloudConfigsLocally(view.instances);
      }
      deps.render();
    // gate-degrade: 启动本地缓存水合失败时安全保留 idle，交由在线刷新兜底
    } catch {
      // ignore cache hydration failure
    }
  }

  function isSignedOutSnapshot(): boolean {
    return snapshot.status === 'signed_out';
  }

  async function refreshStatus(options?: { onlyConnectNew?: boolean }): Promise<void> {
    if (refreshInFlight) return refreshInFlight;
    const desktopApi = deps.getDesktopApi();
    if (!desktopApi?.relayGetAccountStatus) return;
    const startVersion = statusVersion;
    const task = (async (): Promise<void> => {
      snapshot = { ...snapshot, busy: true, error: undefined };
      deps.render();
      try {
        const view = await desktopApi.relayGetAccountStatus!();
        if (statusVersion !== startVersion) return;
        applyStatusView(view);
        loadedOnce = !view.error;
        if (view.loggedIn && !view.error) {
          const current = deps.getGatewayConfigs();
          const existingIds = new Set(current.map((c) => c.id));
          const activeIds = new Set(view.instances.map((i) => `relay_${i.instanceId}`));
          const hasMissingCloud = view.instances.some((i) => !existingIds.has(`relay_${i.instanceId}`));
          const hasStaleCloud = current.some(
            (c) =>
              (c.routeKind === 'relay' || c.id.startsWith('relay_')) &&
              !activeIds.has(`relay_${c.relay?.instanceId || c.id.replace(/^relay_/, '')}`),
          );
          if (hasMissingCloud || hasStaleCloud) {
            await syncCloudInstancesToGateways(view.instances, {
              autoConnect: true,
              ...(options?.onlyConnectNew ? { onlyConnectNew: true } : {}),
            });
          }
        }
      } catch (err) {
        if (statusVersion !== startVersion) return;
        snapshot = {
          ...snapshot,
          status: snapshot.status === 'signed_in' ? 'signed_in' : 'signed_out',
          busy: false,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        refreshInFlight = null;
      }
      deps.render();
    })();
    refreshInFlight = task;
    return task;
  }

  async function ensureLoaded(force = false): Promise<void> {
    if (loadedOnce && !force) return;
    if (!force && snapshot.status === 'idle' && !refreshInFlight && deps.getDesktopApi()?.relayGetCachedAccountStatus) {
      await hydrateCachedStatus();
      if (isSignedOutSnapshot()) {
        loadedOnce = true;
        return;
      }
    }
    await refreshStatus();
  }

  async function pushLocalDirectToCloud(
    instances: readonly RelayAccountInstance[],
    isCanceled?: () => boolean,
  ): Promise<{ instances: RelayAccountInstance[]; pushed: boolean }> {
    const desktopApi = deps.getDesktopApi();
    if (!desktopApi?.relayUpsertDirectInstance) return { instances: [...instances], pushed: false };
    const localDirect = deps.getGatewayConfigs().filter(
      (c) => c.routeKind !== 'relay' && !isRelaySyntheticUrl(c.url) && c.url.trim(),
    );
    let latestInstances = [...instances];
    let pushed = false;
    for (const cfg of localDirect) {
      if (isCanceled?.()) return { instances: latestInstances, pushed };
      const alreadyOnCloud = latestInstances.some(
        (inst) =>
          (cfg.installId && inst.installId === cfg.installId) ||
          inst.instanceId === cfg.id.replace(/^relay_/, '') ||
          (inst.endpoints ?? []).some((e) => e.url.replace(/\/+$/, '') === cfg.url.trim().replace(/\/+$/, '')),
      );
      if (alreadyOnCloud) continue;
      const res = await desktopApi.relayUpsertDirectInstance({
        installId: cfg.installId || `direct_${cfg.id}`,
        displayName: cfg.name,
        endpoints:
          cfg.endpoints && cfg.endpoints.length > 0
            ? cfg.endpoints
            : [{ kind: cfg.routeKind === 'lan' ? 'lan' : 'custom-direct', url: cfg.url.trim(), enabled: true }],
        routePolicy: cfg.routePolicy ?? 'auto',
      });
      if (isCanceled?.()) return { instances: latestInstances, pushed };
      if (res.ok && res.status) {
        applyStatusView(res.status);
        latestInstances = [...res.status.instances];
        pushed = true;
      }
    }
    return { instances: latestInstances, pushed };
  }

  const upsertDirectToCloud: NonNullable<SettingsActions['onRelayUpsertDirectInstance']> = async (input) => {
    const upsertFn = deps.getDesktopApi()?.relayUpsertDirectInstance;
    if (!upsertFn) {
      return { ok: false, message: 'Relay bridge unavailable' };
    }
    if (snapshot.status !== 'signed_in') {
      return { ok: false, message: deps.t('settings.gatewayCloudLoginBtn') };
    }
    const res = await upsertFn({
      installId: input.installId,
      hostname: input.hostname,
      displayName: input.displayName,
      endpoints: input.endpoints as readonly Partial<GatewayEndpointConfig>[],
      routePolicy: input.routePolicy as GatewayRoutePolicy | undefined,
    });
    if (!res.ok || !res.status) {
      return { ok: false, message: res.error || deps.t('settings.cloudActionFailed') };
    }
    applyStatusView(res.status);
    if (res.status.loggedIn) {
      await syncCloudInstancesToGateways(res.status.instances, { autoConnect: false });
    }
    deps.render();
    return { ok: true, ...(res.instanceId ? { instanceId: res.instanceId } : {}) };
  };

  async function runPostAuthBackgroundSync(
    runGen: number,
    initialStatus: RelayAccountStatusView,
    reconciled: ReconciledCloudSync | null,
  ): Promise<void> {
    const isCanceled = (): boolean => authGeneration !== runGen || snapshot.status !== 'signed_in';
    const connectTask = reconciled
      ? applyGatewayConnectionsForReconciled(reconciled, { notifyToast: true })
      : Promise.resolve();
    try {
      const pushedRes = await pushLocalDirectToCloud(initialStatus.instances, isCanceled);
      if (!isCanceled() && pushedRes.pushed) {
        const pushedReconciled = await reconcileCloudInstancesLocally(pushedRes.instances, { autoConnect: false });
        await connectTask;
        if (pushedReconciled && !isCanceled()) {
          await applyGatewayConnectionsForReconciled(pushedReconciled, { notifyToast: false });
        }
        deps.render();
      } else {
        await connectTask;
      }
      if (!isCanceled() && initialStatus.error) {
        await refreshStatus({ onlyConnectNew: true });
      }
    // gate-degrade: 登录后后台同步异常仅记录日志不回滚已登录态
    } catch (err) {
      deps.bootLog.warn('Post-auth background sync failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function runAuthAndSync(
    authFn: () => Promise<{ ok: boolean; status?: RelayAccountStatusView; error?: string }>,
    fallbackErrorKey: I18nKey,
  ): Promise<{ ok: boolean; message?: string }> {
    const runGen = ++authGeneration;
    statusVersion += 1;
    snapshot = { ...snapshot, busy: true, error: undefined };
    deps.render();
    const res = await authFn();
    if (runGen !== authGeneration) {
      return { ok: false, message: res.error || deps.t(fallbackErrorKey) };
    }
    if (!res.ok || !res.status) {
      statusVersion += 1;
      const msg = res.error || deps.t(fallbackErrorKey);
      snapshot = { ...snapshot, busy: false, error: msg };
      deps.render();
      return { ok: false, message: msg };
    }
    applyStatusView(res.status);
    loadedOnce = !res.status.error;
    const reconciled = await reconcileCloudInstancesLocally(res.status.instances, {
      autoConnect: true,
    });
    if (runGen !== authGeneration) {
      return { ok: false, message: deps.t(fallbackErrorKey) };
    }
    deps.render();
    void runPostAuthBackgroundSync(runGen, res.status, reconciled);
    return { ok: true };
  }

  const syncInstanceRoutesToCloud: SettingsRelayController['syncInstanceRoutesToCloud'] = async (
    instanceId,
    endpoints,
    routePolicy,
    opts,
  ) => {
    const updateRoutes = deps.getDesktopApi()?.relayUpdateInstanceRoutes;
    if (!updateRoutes) {
      return { ok: false, message: 'Relay bridge unavailable' };
    }
    snapshot = { ...snapshot, busy: true, error: undefined };
    deps.render();
    const res = await updateRoutes({
      instanceId,
      endpoints: endpoints as readonly Partial<GatewayEndpointConfig>[],
      routePolicy: routePolicy as GatewayRoutePolicy | undefined,
    });
    if (!res.ok || !res.status) {
      const msg = res.error || deps.t('settings.cloudActionFailed');
      if (res.status) {
        applyStatusView(res.status);
      }
      snapshot = { ...snapshot, busy: false, error: msg };
      deps.render();
      return { ok: false, message: msg };
    }
    applyStatusView(res.status);
    if (res.status.loggedIn) {
      await syncCloudInstancesToGateways(res.status.instances, {
        autoConnect: false,
        ...(opts?.reconnect === false ? {} : { reconnectInstanceId: instanceId }),
      });
    }
    deps.render();
    return { ok: true };
  };

  return {
    hydrateCachedStatus,
    syncInstanceRoutesToCloud,

    async syncInBackground(): Promise<void> {
      if (snapshot.status === 'signed_out') {
        loadedOnce = true;
        return;
      }
      if (loadedOnce) return;
      await refreshStatus({ onlyConnectNew: true });
    },

    ensureLoaded,

    getSnapshot(): RelayAccountSnapshot {
      if (snapshot.bindingCode && snapshot.bindingCode.expiresAtMs <= Date.now()) {
        bindingCode = null;
        snapshot = { ...snapshot, bindingCode: null };
      }
      return snapshot;
    },

    upsertDirectToCloud,

    async createAutoEnrollBindingCode(ttlSec, expectedInstallId) {
      const createPreAuthKey = deps.getDesktopApi()?.relayCreatePreAuthKey;
      if (!createPreAuthKey) {
        return { ok: false, message: 'Relay bridge unavailable' };
      }
      const trimmedInstallId = expectedInstallId?.trim();
      const res = await createPreAuthKey({
        ttlSec,
        ...(trimmedInstallId ? { expectedInstallId: trimmedInstallId } : {}),
      });
      if (!res.ok || !res.preAuthKey) {
        return { ok: false, message: res.error || deps.t('settings.cloudCreateCodeFailed') };
      }
      const effectiveTtl = res.ttlSec ?? ttlSec;
      const expiresAtMs = res.expiresAtMs ?? Date.now() + effectiveTtl * 1000;
      return {
        ok: true,
        preAuthKey: res.preAuthKey,
        expiresAtMs,
        ttlSec: effectiveTtl,
      };
    },

    actions: {
      onRelayLogin: async (draft: RelayLoginDraft) => {
        const relayLogin = deps.getDesktopApi()?.relayLogin;
        if (!relayLogin) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        return await runAuthAndSync(
          () =>
            relayLogin({
              controlPlaneUrl: draft.controlPlaneUrl,
              email: draft.email,
              password: draft.password,
            }),
          'settings.relayLoginFailed',
        );
      },

      onRelayRequestOtp: async (input) => {
        const requestOtp = deps.getDesktopApi()?.relayRequestOtp;
        if (!requestOtp) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        const locale = toBcp47Locale(deps.getState().lang);
        const res = await requestOtp({
          controlPlaneUrl: input.controlPlaneUrl,
          email: input.email,
          locale,
        });
        if (!res.ok) {
          const msg = res.error || deps.t('settings.cloudOtpSendFailed');
          snapshot = { ...snapshot, busy: false, error: msg };
          deps.render();
          return {
            ok: false,
            message: msg,
            ...(typeof res.retryAfterSec === 'number' ? { retryAfterSec: res.retryAfterSec } : {}),
          };
        }
        snapshot = { ...snapshot, busy: false, error: undefined };
        deps.render();
        return {
          ok: true,
          ...(typeof res.expiresInSec === 'number' ? { expiresInSec: res.expiresInSec } : {}),
          ...(typeof res.retryAfterSec === 'number' ? { retryAfterSec: res.retryAfterSec } : {}),
          ...(res.requestTag ? { requestTag: res.requestTag } : {}),
        };
      },

      onRelayVerifyOtp: async (input) => {
        const verifyOtp = deps.getDesktopApi()?.relayVerifyOtp;
        if (!verifyOtp) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        return await runAuthAndSync(
          () =>
            verifyOtp({
              controlPlaneUrl: input.controlPlaneUrl,
              email: input.email,
              code: input.code,
            }),
          'settings.cloudOtpVerifyFailed',
        );
      },

      onRelayCreateBindingCode: async (ttlSec) => {
        const createPreAuthKey = deps.getDesktopApi()?.relayCreatePreAuthKey;
        if (!createPreAuthKey) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        const request = ++bindingRequest;
        const res = await createPreAuthKey(ttlSec !== undefined ? { ttlSec } : undefined);
        if (request !== bindingRequest) return { ok: false, message: deps.t('settings.cloudCreateCodeFailed') };
        if (!res.ok || !res.preAuthKey) {
          const msg = res.error || deps.t('settings.cloudCreateCodeFailed');
          snapshot = { ...snapshot, busy: false, error: msg };
          deps.render();
          return { ok: false, message: msg };
        }
        const effectiveTtl = res.ttlSec ?? ttlSec ?? 900;
        const expiresAtMs = res.expiresAtMs ?? Date.now() + effectiveTtl * 1000;
        bindingCode = {
          preAuthKey: res.preAuthKey,
          expiresAtMs,
          ttlSec: effectiveTtl,
        };
        snapshot = {
          ...snapshot,
          busy: false,
          bindingCode: getActiveBindingCode(),
        };
        deps.render();
        return {
          ok: true,
          preAuthKey: res.preAuthKey,
          expiresAtMs,
          ttlSec: effectiveTtl,
        };
      },

      onRelayRenameInstance: async (instanceId, displayName) => {
        const renameInstance = deps.getDesktopApi()?.relayRenameInstance;
        if (!renameInstance) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        const res = await renameInstance({ instanceId, displayName });
        if (!res.ok || !res.status) {
          const msg = res.error || deps.t('settings.cloudActionFailed');
          if (res.status) {
            applyStatusView(res.status);
          }
          snapshot = { ...snapshot, busy: false, error: msg };
          deps.render();
          return { ok: false, message: msg };
        }
        applyStatusView(res.status);
        if (res.status.loggedIn) {
          await syncCloudInstancesToGateways(res.status.instances, { autoConnect: false });
        }
        deps.render();
        return { ok: true };
      },

      onRelayUpdateInstanceRoutes: (instanceId, endpoints, routePolicy) =>
        syncInstanceRoutesToCloud(instanceId, endpoints, routePolicy, { reconnect: true }),

      onRelayUpsertDirectInstance: upsertDirectToCloud,

      onRelayUnbindInstance: async (instanceId) => {
        const desktopApi = deps.getDesktopApi();
        const unbindInstance = desktopApi?.relayUnbindInstance;
        if (!unbindInstance) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        const res = await unbindInstance({ instanceId });
        if (!res.ok) {
          const msg = res.error || deps.t('settings.cloudActionFailed');
          snapshot = { ...snapshot, busy: false, error: msg };
          deps.render();
          return { ok: false, message: msg };
        }
        await desktopApi?.relayDisconnectInstance?.(instanceId);
        const entryId = `relay_${instanceId}`;
        const current = deps.getGatewayConfigs();
        const target = current.find((c) => c.id === entryId);
        const remaining = current.filter((c) => c.id !== entryId);
        if (target) {
          await deleteGatewayPassword(target, desktopApi);
          const targetOrigin = normalizeGatewayOriginUrl(target.url);
          const originShared = Boolean(
            targetOrigin && remaining.some((c) => normalizeGatewayOriginUrl(c.url) === targetOrigin),
          );
          if (targetOrigin && !originShared) {
            await desktopApi?.clearGatewayCookie?.(target.url);
          }
        }
        if (remaining.length !== current.length) {
          reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(remaining));
          const state = deps.getState();
          if (state.settingsGatewayId === entryId) {
            state.settingsGatewayId = remaining[0]?.id ?? '';
            state.settingsProfiles = { status: 'idle' };
          }
          await deps.syncConfiguredGateways?.({
            configs: remaining,
            disconnectIds: [entryId],
          });
          if (remaining.length === 0) {
            resetStateForZeroGateways(state);
          }
        }
        if (res.status) {
          applyStatusView(res.status);
        } else {
          await refreshStatus();
        }
        deps.render();
        return { ok: true };
      },

      onRelayRevokeDevice: async (deviceId) => {
        const desktopApi = deps.getDesktopApi();
        const revokeDevice = desktopApi?.relayRevokeDevice;
        if (!revokeDevice) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        const res = await revokeDevice({ deviceId });
        if (!res.ok) {
          const msg = res.error || deps.t('settings.cloudActionFailed');
          if (res.status) {
            applyStatusView(res.status);
          }
          snapshot = { ...snapshot, busy: false, error: msg };
          deps.render();
          return { ok: false, message: msg };
        }
        if (res.status) {
          applyStatusView(res.status);
        } else if (desktopApi?.relayGetAccountStatus) {
          const view = await desktopApi.relayGetAccountStatus();
          applyStatusView(view);
        } else {
          snapshot = { ...snapshot, busy: false };
        }
        deps.render();
        return { ok: true };
      },

      onRelayDisconnectDevice: async (deviceId) => {
        const desktopApi = deps.getDesktopApi();
        const disconnectFn = desktopApi?.relayDisconnectSession;
        if (!disconnectFn) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        try {
          const res = await disconnectFn({ deviceId });
          if (!res.ok) {
            if (res.status === 404) {
              const nextOnline = snapshot.onlineRelayDeviceIds?.filter((id) => id !== deviceId);
              snapshot = {
                ...snapshot,
                ...(nextOnline ? { onlineRelayDeviceIds: nextOnline } : {}),
              };
              deps.render();
              return { ok: false, message: deps.t('conn.relayLimitAlreadyClosed') };
            }
            if (res.status === 401 && res.accountStatus) {
              applyStatusView(res.accountStatus);
              deps.render();
              return { ok: false, message: res.error || deps.t('settings.cloudActionFailed') };
            }
            if (res.status === 429) {
              const sec = typeof res.retryAfterSec === 'number' && res.retryAfterSec > 0 ? res.retryAfterSec : 0;
              const msg = sec > 0
                ? deps.t('conn.relayLimitRateLimitCountdown', { seconds: sec })
                : deps.t('conn.relayLimitRateLimitNoTimer');
              return { ok: false, message: msg };
            }
            return { ok: false, message: res.error || deps.t('settings.cloudActionFailed') };
          }
          const nextOnline = snapshot.onlineRelayDeviceIds?.filter((id) => id !== deviceId);
          snapshot = {
            ...snapshot,
            ...(nextOnline ? { onlineRelayDeviceIds: nextOnline } : {}),
          };
          deps.render();
          return { ok: true };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : String(err) };
        }
      },

      onRelayUpdateGatewayAccess: async (admittedInstanceIds) => {
        const desktopApi = deps.getDesktopApi();
        const updateFn = desktopApi?.relayUpdateGatewayAccess;
        if (!updateFn) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        const prevAdmitted = new Set(
          snapshot.instances
            .filter((i) => (i.hasRelay ?? Boolean(i.gwPubKeyHex)) && i.relayEnabled !== false)
            .map((i) => i.instanceId),
        );
        const nextAdmittedSet = new Set(admittedInstanceIds.map((id) => id.trim()).filter(Boolean));
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        try {
          const res = await updateFn({ admittedInstanceIds: Array.from(nextAdmittedSet) });
          if (!res.ok) {
            if (res.statusCode === 401 && res.status) {
              applyStatusView(res.status);
            }
            const msg =
              res.statusCode === 429
                ? typeof res.retryAfterSec === 'number' && res.retryAfterSec > 0
                  ? deps.t('conn.relayLimitRateLimitCountdown', { seconds: res.retryAfterSec })
                  : deps.t('conn.relayLimitRateLimitNoTimer')
                : res.error || deps.t('settings.cloudActionFailed');
            snapshot = { ...snapshot, busy: false, error: msg };
            deps.render();
            return { ok: false, message: msg };
          }
          if (res.status) {
            applyStatusView(res.status);
          } else {
            snapshot = {
              ...snapshot,
              busy: false,
              instances: snapshot.instances.map((i) =>
                i.hasRelay ?? Boolean(i.gwPubKeyHex)
                  ? { ...i, relayEnabled: nextAdmittedSet.has(i.instanceId) }
                  : i,
              ),
            };
          }
          const pausedIds = Array.from(prevAdmitted).filter((id) => !nextAdmittedSet.has(id));
          const newlyAdmittedIds = Array.from(nextAdmittedSet).filter((id) => !prevAdmitted.has(id));
          const currentConfigs = deps.getGatewayConfigs();
          if (pausedIds.length > 0) {
            for (const id of pausedIds) {
              await desktopApi?.relayDisconnectInstance?.(id);
            }
            const affected = resolveAffectedRelayConfigsAfterAccessChange(currentConfigs, pausedIds);
            const connectIds: string[] = [];
            const disconnectIds: string[] = [];
            for (const cfgId of affected.configIds) {
              const cfg = currentConfigs.find((c) => c.id === cfgId);
              const hasDirect = (cfg?.endpoints ?? []).some((ep) => ep.enabled !== false);
              if (hasDirect) connectIds.push(cfgId);
              else disconnectIds.push(cfgId);
            }
            if (connectIds.length > 0 || disconnectIds.length > 0) {
              await deps.syncConfiguredGateways?.({ configs: currentConfigs, connectIds, disconnectIds });
            }
          }
          deps.render();
          if (newlyAdmittedIds.length > 0 && desktopApi?.relayGetAccountStatus) {
            const gen = authGeneration;
            void waitForAdmittedRelaysOnline({
              targetInstanceIds: newlyAdmittedIds,
              intervalMs: 1_200,
              timeoutMs: 12_000,
              refreshAccount: async () => {
                if (gen !== authGeneration) return null;
                try {
                  const view = await desktopApi.relayGetAccountStatus!();
                  if (gen !== authGeneration || !view.loggedIn) return null;
                  applyStatusView(view);
                  deps.render();
                  return view.instances;
                // gate-degrade: polling refresh failures retry until deadline
                } catch {
                  return null;
                }
              },
              onInstanceOnline: async (instanceId) => {
                if (gen !== authGeneration) return;
                const cfgs = deps.getGatewayConfigs();
                const matchedCfg = cfgs.find(
                  (c) => (c.relay?.instanceId === instanceId || c.id === `relay_${instanceId}`) && c.enabled !== false,
                );
                if (matchedCfg) {
                  await deps.syncConfiguredGateways?.({ configs: cfgs, connectIds: [matchedCfg.id] });
                  deps.render();
                }
              },
            });
          }
          return { ok: true };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          snapshot = { ...snapshot, busy: false, error: msg };
          deps.render();
          return { ok: false, message: msg };
        }
      },

      onRelayReauthorizeDevice: async () => {
        const desktopApi = deps.getDesktopApi();
        const reauthorizeFn = desktopApi?.relayReauthorizeDevice;
        if (!reauthorizeFn) {
          return { ok: false, message: 'Relay bridge unavailable' };
        }
        const runGen = ++authGeneration;
        statusVersion += 1;
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        try {
          const res = await reauthorizeFn();
          if (runGen !== authGeneration) {
            return { ok: false, message: res.error || deps.t('settings.cloudActionFailed') };
          }
          if (!res.ok || !res.status) {
            const msg = res.error || deps.t('settings.cloudActionFailed');
            if (res.status) {
              applyStatusView(res.status);
            }
            snapshot = { ...snapshot, busy: false, error: msg };
            deps.render();
            return { ok: false, message: msg };
          }
          applyStatusView(res.status);
          if (res.status.loggedIn) {
            await syncCloudInstancesToGateways(res.status.instances, { autoConnect: true });
          }
          if (runGen !== authGeneration) {
            return { ok: false, message: deps.t('settings.cloudActionFailed') };
          }
          deps.render();
          return { ok: true };
        } catch (err) {
          if (runGen !== authGeneration) {
            return { ok: false, message: err instanceof Error ? err.message : String(err) };
          }
          const msg = err instanceof Error ? err.message : String(err);
          snapshot = { ...snapshot, busy: false, error: msg };
          deps.render();
          return { ok: false, message: msg };
        }
      },

      onRelayLogout: async () => {
        const runGen = ++authGeneration;
        statusVersion += 1;
        bindingRequest += 1;
        const desktopApi = deps.getDesktopApi();
        await desktopApi?.relayLogout?.();
        if (runGen !== authGeneration) return;
        const current = deps.getGatewayConfigs();
        const isCloudSynced = (c: GatewayInstanceConfig): boolean =>
          c.routeKind === 'relay' || c.id.startsWith('relay_');
        const removedConfigs = current.filter(isCloudSynced);
        const removedIds = removedConfigs.map((c) => c.id);
        if (removedIds.length > 0) {
          const remaining = current.filter((c) => !isCloudSynced(c));
          for (const cfg of removedConfigs) {
            if (cfg.relay?.instanceId) {
              await desktopApi?.relayDisconnectInstance?.(cfg.relay.instanceId);
            }
            await deleteGatewayPassword(cfg, desktopApi);
            const origin = normalizeGatewayOriginUrl(cfg.url);
            const shared = Boolean(
              origin && remaining.some((c) => normalizeGatewayOriginUrl(c.url) === origin),
            );
            if (origin && !shared) {
              await desktopApi?.clearGatewayCookie?.(cfg.url);
            }
          }
          if (runGen !== authGeneration) return;
          reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(remaining));
          await deps.syncConfiguredGateways?.({
            configs: remaining,
            disconnectIds: removedIds,
          });
          if (runGen !== authGeneration) return;
          if (remaining.length === 0) {
            resetStateForZeroGateways(deps.getState());
          }
        }
        if (runGen !== authGeneration) return;
        statusVersion += 1;
        bindingRequest += 1;
        bindingCode = null;
        loadedOnce = true;
        snapshot = {
          status: 'signed_out',
          controlPlaneUrl: snapshot.controlPlaneUrl,
          instances: [],
          bindingCode: null,
          busy: false,
        };
        deps.render();
      },

      onRelayRefreshInstances: async () => {
        const desktopApi = deps.getDesktopApi();
        if (!desktopApi?.relayRefreshInstances) return;
        let expectedVersion = statusVersion;
        snapshot = { ...snapshot, busy: true, error: undefined };
        deps.render();
        try {
          const res = await desktopApi.relayRefreshInstances();
          if (statusVersion !== expectedVersion) return;
          if (res.status) {
            applyStatusView(res.status);
            expectedVersion = statusVersion;
            if (res.status.loggedIn) {
              await syncCloudInstancesToGateways(res.status.instances, { autoConnect: true });
            }
          } else {
            snapshot = { ...snapshot, busy: false, error: res.error };
          }
        } catch (err) {
          if (statusVersion !== expectedVersion) return;
          snapshot = { ...snapshot, busy: false, error: err instanceof Error ? err.message : String(err) };
        }
        if (statusVersion !== expectedVersion) return;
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
        const existing = existingConfigs.find((c) => c.id === entryId);
        const label = inst?.displayName || inst?.hostname;
        const nextEntry: GatewayInstanceConfig = {
          ...(existing ?? {}),
          id: entryId,
          name: label ? `${label} (Relay)` : `Relay ${instanceId}`,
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
        if (state.settingsGatewayId !== entryId) {
          state.settingsGatewayId = entryId;
          state.settingsProfiles = { status: 'idle' };
        }
        if (deps.syncConfiguredGateways) {
          await deps.syncConfiguredGateways({
            configs: nextConfigs,
            connectIds: [entryId],
            allowDisplacedReclaim: true,
          });
        } else {
          await deps.connect?.();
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
