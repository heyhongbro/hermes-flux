/**
 * 设置中心多网关实例管理动作与状态投影（Settings Gateway Actions）
 *
 * 【设计意图 (Why)】
 *   从 `settingsDataService.ts` 中抽离多网关注册表增删改查、启停开关、单节点建连/断开与
 *   设置作用域当前网关解析，避免 `settingsDataService.ts` 超过 1500 行门禁上限，
 *   并确保从单网关无缝升级到多网关时自动保留既有主节点及其 OS 密钥库口令。
 */

import {
  DEFAULT_CACHE_GATEWAY_ID,
  deriveGatewayShortLabel,
  isRelayGatewayDisabledError,
  isRelayQuotaExceededError,
  isRouteConfigError,
  normalizeGatewayOriginUrl,
  type GatewayEndpointConfig,
  type GatewayInstanceConfig,
  type GatewayPoolHealthSummary,
  type GatewayRoutePolicy,
  type GatewayRuntimeSlot,
} from '@hermes-flux/core';
import type {
  GatewayDraft,
  GatewayInstanceDraft,
  I18nKey,
  RelayAccountInstanceView,
  RelayEndpointView,
  RelayRoutePolicyView,
  SettingsActions,
  SettingsGatewayItem,
  SettingsGatewayStatus,
  StorageWriteFailure,
} from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import {
  areAllConfiguredGatewaysDisabled,
  deleteGatewayPassword,
  GATEWAY_REGISTRY_STORAGE_KEY,
  removeGatewayConfig,
  resolveGatewayInstancePassword,
  saveGatewayPassword,
  setGatewayEnabled,
  upsertGatewayConfig,
} from '../gateway/gatewayRegistryStore.js';
import type { AppState } from '../state/appState.js';
import { reportStorageFailure, resetStateForZeroGateways } from './settingsStorageHelpers.js';

export interface GatewayTestResult {
  ok: boolean;
  authError?: boolean;
  message?: string;
  latency?: number;
  installId?: string;
}

export interface SettingsGatewayActionsDeps {
  readonly getState: () => AppState;
  readonly getGatewayConfigs: () => GatewayInstanceConfig[];
  readonly saveGatewayConfigs: (configs: readonly GatewayInstanceConfig[]) => StorageWriteFailure;
  readonly getGatewaySlot?: (gatewayId?: string) => GatewayRuntimeSlot | undefined;
  readonly getHealthSummary?: () => GatewayPoolHealthSummary | undefined;
  readonly getDesktopApi?: () => HermesDesktopBridge | undefined;
  readonly testConnection: (url: string, user: string, pass: string) => Promise<GatewayTestResult>;
  readonly connect: () => Promise<void>;
  readonly disconnect: () => void;
  readonly syncConfiguredGateways?: (options?: {
    configs?: readonly GatewayInstanceConfig[];
    connectIds?: readonly string[];
    disconnectIds?: readonly string[];
    allowDisplacedReclaim?: boolean;
  }) => Promise<void>;
  readonly connectGatewayInstance?: (gatewayId: string) => Promise<boolean>;
  readonly disconnectGatewayInstance?: (gatewayId: string) => boolean;
  readonly purgeGateway?: (
    gatewayId: string,
    target: GatewayInstanceConfig,
    remainingConfigs: readonly GatewayInstanceConfig[],
  ) => Promise<void>;
  readonly getRelayInstances?: () => readonly RelayAccountInstanceView[];
  readonly onSyncDirectToCloud?: (input: {
    installId: string;
    hostname?: string;
    displayName?: string;
    endpoints: readonly Partial<RelayEndpointView>[];
    routePolicy?: RelayRoutePolicyView;
  }) => Promise<{ ok: boolean; instanceId?: string }>;
  readonly onSyncRoutesToCloud?: (
    instanceId: string,
    endpoints: readonly Partial<RelayEndpointView>[],
    routePolicy?: RelayRoutePolicyView,
  ) => Promise<{ ok: boolean; message?: string }>;
  readonly onRenameCloudInstance?: (
    instanceId: string,
    displayName: string | null,
  ) => Promise<{ ok: boolean; message?: string }>;
  readonly render: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly bootLog: { warn(message: string, meta?: Record<string, unknown>): void };
  readonly showToast: (message: string, durationMs?: number) => void;
  readonly runBusy: (task: () => Promise<void>) => Promise<void>;
}

export function resolveSelectedGatewayIdFromState(
  state: Pick<AppState, 'settingsGatewayId' | 'activeFocus' | 'activeGatewayId'>,
  configs: readonly GatewayInstanceConfig[],
  health?: GatewayPoolHealthSummary,
): string {
  if (configs.length === 0) return '';
  if (state.settingsGatewayId && configs.some((cfg) => cfg.id === state.settingsGatewayId)) {
    return state.settingsGatewayId;
  }
  const focused = state.activeFocus?.gatewayId || state.activeGatewayId;
  if (focused && configs.some((cfg) => cfg.id === focused)) {
    return focused;
  }
  const connectedSlot = health?.slots.find(
    (slot) => slot.connected && configs.some((cfg) => cfg.id === slot.gatewayId),
  );
  if (connectedSlot) return connectedSlot.gatewayId;
  return configs[0].id;
}

function isNonAuthRelayGatewayBlock(
  reason: string | undefined,
  slotHealth?: GatewayPoolHealthSummary['slots'][number],
): boolean {
  return Boolean(
    slotHealth?.gatewayQuotaLimit ||
      isRelayGatewayDisabledError(reason) ||
      isRelayQuotaExceededError(reason) === 'gateways',
  );
}

function resolveGatewayItemStatus(
  cfg: GatewayInstanceConfig,
  slotHealth: GatewayPoolHealthSummary['slots'][number] | undefined,
  singleLegacyState: Pick<AppState, 'gatewayConnected' | 'gatewayConnecting' | 'connectionAuthError'> & {
    connectionReason?: string;
  },
  totalConfigs: number,
  inFlightConnectingIds?: ReadonlySet<string>,
): SettingsGatewayStatus {
  if (cfg.enabled === false) return 'disabled';
  if (slotHealth) {
    if (slotHealth.connected) return 'connected';
    if (
      slotHealth.authError &&
      !isRouteConfigError(slotHealth.reason) &&
      !isNonAuthRelayGatewayBlock(slotHealth.reason, slotHealth)
    ) {
      return 'auth_error';
    }
    if (
      slotHealth.status === 'reconnecting' ||
      slotHealth.status === 'syncing' ||
      inFlightConnectingIds?.has(cfg.id)
    ) {
      return 'connecting';
    }
    return 'offline';
  }
  if (inFlightConnectingIds?.has(cfg.id)) return 'connecting';
  if (totalConfigs <= 1) {
    if (singleLegacyState.gatewayConnected) return 'connected';
    if (
      singleLegacyState.connectionAuthError &&
      !isRouteConfigError(singleLegacyState.connectionReason) &&
      !isNonAuthRelayGatewayBlock(singleLegacyState.connectionReason)
    ) {
      return 'auth_error';
    }
    if (singleLegacyState.gatewayConnecting) return 'connecting';
  }
  return 'offline';
}

export function buildSettingsGatewayItems(input: {
  configs: readonly GatewayInstanceConfig[];
  state: Pick<AppState, 'gatewayConnected' | 'gatewayConnecting' | 'connectionAuthError' | 'gatewayLatencyMs' | 'password' | 'profileName'> & {
    connectionReason?: string;
  };
  health?: GatewayPoolHealthSummary;
  profileNamesByGateway?: ReadonlyMap<string, string>;
  hasPasswordByGateway?: ReadonlyMap<string, boolean>;
  relayInstances?: readonly RelayAccountInstanceView[];
  inFlightConnectingIds?: ReadonlySet<string>;
}): SettingsGatewayItem[] {
  const { configs, state, health, profileNamesByGateway, hasPasswordByGateway, relayInstances, inFlightConnectingIds } = input;
  return configs.map((cfg, index) => {
    const slotHealth = health?.slots.find((slot) => slot.gatewayId === cfg.id);
    const status = resolveGatewayItemStatus(cfg, slotHealth, state, configs.length, inFlightConnectingIds);
    const effectiveError = slotHealth?.reason || (configs.length === 1 ? state.connectionReason : undefined);
    const latencyMs =
      slotHealth?.latencyMs ??
      (configs.length <= 1 && state.gatewayConnected ? state.gatewayLatencyMs : undefined);
    const knownPassword =
      hasPasswordByGateway?.get(cfg.id) ?? (Boolean(cfg.credentialRef) || (index === 0 && Boolean(state.password)));
    const matchedRelay = relayInstances?.find(
      (r) =>
        (cfg.relay?.instanceId && r.instanceId === cfg.relay.instanceId) ||
        (cfg.installId && r.installId && r.installId === cfg.installId) ||
        cfg.id === `relay_${r.instanceId}`,
    );
    const hasRelay = Boolean(cfg.relay?.instanceId) || Boolean(matchedRelay?.hasRelay ?? matchedRelay?.gwPubKeyHex);
    const relayEnabled =
      slotHealth?.gatewayQuotaLimit?.kind === 'paused'
        ? false
        : typeof matchedRelay?.relayEnabled === 'boolean'
          ? matchedRelay.relayEnabled
          : hasRelay
            ? true
            : undefined;
    const mergedEndpoints = (cfg.endpoints && cfg.endpoints.length > 0 ? cfg.endpoints : matchedRelay?.endpoints) ?? undefined;
    const resolvedInstallId = cfg.installId ?? matchedRelay?.installId ?? undefined;
    const activeRouteKind = slotHealth?.activeRouteKind ?? slotHealth?.routeKind ?? cfg.routeKind;
    const resolvedPopRegion = matchedRelay?.activePopRegion ?? cfg.relay?.regionHint ?? null;
    return {
      id: cfg.id,
      name: cfg.name,
      url: cfg.url,
      username: cfg.username,
      profileName: profileNamesByGateway?.get(cfg.id) || (index === 0 ? state.profileName || 'default' : 'default'),
      enabled: cfg.enabled !== false,
      ...(activeRouteKind ? { routeKind: activeRouteKind, activeRouteKind } : {}),
      ...(slotHealth?.activeEndpointUrl ? { activeEndpointUrl: slotHealth.activeEndpointUrl } : {}),
      status,
      ...(slotHealth?.version ? { version: slotHealth.version } : {}),
      ...(slotHealth?.protocolMode ? { protocolMode: slotHealth.protocolMode } : {}),
      ...(typeof latencyMs === 'number' ? { latencyMs } : {}),
      ...(effectiveError && status !== 'connected' ? { error: effectiveError } : {}),
      ...(slotHealth?.handshakeRejection ? { handshakeRejection: slotHealth.handshakeRejection } : {}),
      ...(index === 0 ? { isDefault: true } : {}),
      hasStoredPassword: knownPassword,
      ...(resolvedInstallId ? { installId: resolvedInstallId } : {}),
      ...(mergedEndpoints ? { endpoints: mergedEndpoints as readonly RelayEndpointView[] } : {}),
      ...(cfg.routePolicy || matchedRelay?.routePolicy ? { routePolicy: (cfg.routePolicy ?? matchedRelay?.routePolicy) as RelayRoutePolicyView } : {}),
      hasRelay,
      ...(typeof relayEnabled === 'boolean' ? { relayEnabled } : {}),
      ...(slotHealth?.gatewayQuotaLimit ? { gatewayQuotaLimit: slotHealth.gatewayQuotaLimit } : {}),
      ...(cfg.relay?.instanceId || matchedRelay?.instanceId ? { relayInstanceId: cfg.relay?.instanceId || matchedRelay?.instanceId } : {}),
      ...(resolvedPopRegion ? { activePopRegion: resolvedPopRegion } : {}),
      ...(matchedRelay ? { relayOnline: Boolean(matchedRelay.online ?? matchedRelay.activePopHealthy) } : {}),
    };
  });
}

function normalizeDirectEndpoints(draft: GatewayInstanceDraft): GatewayEndpointConfig[] {
  const out: GatewayEndpointConfig[] = [];
  const seen = new Set<string>();
  const rawList =
    draft.endpoints && draft.endpoints.length > 0
      ? draft.endpoints
      : draft.url.trim()
        ? [{ kind: 'custom-direct' as const, url: draft.url.trim(), enabled: true }]
        : [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    const cleanUrl = (item.url ?? '').trim().replace(/\/+$/, '');
    if (!cleanUrl || seen.has(cleanUrl)) continue;
    seen.add(cleanUrl);
    const kind =
      item.kind === 'lan' || item.kind === 'tailscale' || item.kind === 'public' || item.kind === 'custom-direct'
        ? item.kind
        : 'custom-direct';
    out.push({
      id: (item.id ?? '').trim() || `ep_${i + 1}`,
      kind,
      url: cleanUrl,
      ...(item.label?.trim() ? { label: item.label.trim() } : {}),
      priority: typeof item.priority === 'number' ? item.priority : i,
      enabled: item.enabled !== false,
    });
  }
  return out;
}

function deriveHostForCloud(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl;
  // gate-degrade: invalid URL falls back to raw string as Cloud hostname label
  } catch {
    return rawUrl;
  }
}

function generateGatewayInstanceId(
  _name: string,
  _url: string,
  existing: readonly GatewayInstanceConfig[],
): string {
  const used = new Set(existing.map((item) => item.id));
  const nextId = (): string => {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return `gw_${globalThis.crypto.randomUUID()}`;
    }
    return `gw_${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  };
  let candidate = nextId();
  while (used.has(candidate)) {
    candidate = nextId();
  }
  return candidate;
}

export interface SettingsGatewayController {
  getItems(): SettingsGatewayItem[];
  getSelectedGatewayId(): string;
  getProfileNameForGateway(gatewayId?: string): string;
  actions: Pick<
    SettingsActions,
    | 'onAddGateway'
    | 'onUpdateGateway'
    | 'onRemoveGateway'
    | 'onSetDefaultGateway'
    | 'onToggleGatewayEnabled'
    | 'onConnectGatewayInstance'
    | 'onDisconnectGatewayInstance'
    | 'onTestGatewayInstance'
    | 'onTestGateway'
    | 'onConnectGateway'
    | 'onDisconnectGateway'
    | 'onReauthGateway'
  >;
}

function hasExplicitRegistryKey(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(GATEWAY_REGISTRY_STORAGE_KEY) !== null;
  // gate-degrade: 隐私模式读取 localStorage 可能抛 SecurityError，按未显式配置处理
  } catch {
    return false;
  }
}

export function createSettingsGatewayController(
  deps: SettingsGatewayActionsDeps,
): SettingsGatewayController {
  const profileNamesByGateway = new Map<string, string>();
  const hasPasswordByGateway = new Map<string, boolean>();
  const inFlightConnectingIds = new Set<string>();

  async function ensureSeedPrimaryConfig(configs: GatewayInstanceConfig[]): Promise<GatewayInstanceConfig[]> {
    if (configs.length > 0 || hasExplicitRegistryKey()) return configs;
    const state = deps.getState();
    const url = (state.gatewayUrl || '').trim();
    if (!url) return configs;
    const username = (state.username || '').trim();
    const primary: GatewayInstanceConfig = {
      id: DEFAULT_CACHE_GATEWAY_ID,
      name: deriveGatewayShortLabel('', url),
      url,
      enabled: true,
      routeKind: 'direct',
      ...(username ? { username } : {}),
    };
    if (state.password) {
      const saved = await saveGatewayPassword(primary, state.password, deps.getDesktopApi?.());
      if (saved.credentialRef) {
        primary.credentialRef = saved.credentialRef;
      }
      hasPasswordByGateway.set(primary.id, true);
    }
    if (state.profileName) {
      profileNamesByGateway.set(primary.id, state.profileName);
    }
    return [primary];
  }

  return {
    getItems: () => {
      const state = deps.getState();
      const configs = deps.getGatewayConfigs();
      const cleanLegacyUrl = (state.gatewayUrl || '').trim();
      const cleanLegacyUser = (state.username || '').trim();
      const effectiveConfigs: readonly GatewayInstanceConfig[] =
        configs.length > 0
          ? configs
          : cleanLegacyUrl && !hasExplicitRegistryKey()
            ? [
                {
                  id: DEFAULT_CACHE_GATEWAY_ID,
                  name: deriveGatewayShortLabel('', cleanLegacyUrl),
                  url: cleanLegacyUrl,
                  enabled: true,
                  routeKind: 'direct',
                  ...(cleanLegacyUser ? { username: cleanLegacyUser } : {}),
                },
              ]
            : [];
      return buildSettingsGatewayItems({
        configs: effectiveConfigs,
        state,
        health: deps.getHealthSummary?.() ?? state.gatewayHealthSummary,
        profileNamesByGateway,
        hasPasswordByGateway,
        relayInstances: deps.getRelayInstances?.(),
        inFlightConnectingIds,
      });
    },
    getSelectedGatewayId: () => {
      const state = deps.getState();
      return resolveSelectedGatewayIdFromState(
        state,
        deps.getGatewayConfigs(),
        deps.getHealthSummary?.() ?? state.gatewayHealthSummary,
      );
    },
    getProfileNameForGateway: (gatewayId) => {
      const stored = gatewayId ? profileNamesByGateway.get(gatewayId) : undefined;
      if (stored) {
        return stored;
      }
      return deps.getState().profileName || 'default';
    },
    actions: {
      onAddGateway: async (draft: GatewayInstanceDraft) => {
        const endpoints = normalizeDirectEndpoints(draft);
        const primaryUrl = endpoints.find((e) => e.enabled)?.url ?? draft.url.trim();
        if (!primaryUrl) {
          return { ok: false, message: deps.t('gateway.urlRequired') };
        }
        const seeded = await ensureSeedPrimaryConfig(deps.getGatewayConfigs());

        const enabledEndpoints = endpoints.filter((e) => e.enabled);
        const urlsToProbe = enabledEndpoints.length > 0 ? enabledEndpoints.map((e) => e.url) : [primaryUrl];
        let discoveredInstallId = draft.installId?.trim() || undefined;
        let probePassed = false;
        let lastProbeError: string | undefined;
        for (const probeUrl of urlsToProbe) {
          try {
            const probe = await deps.testConnection(probeUrl, draft.username, draft.password);
            if (probe.ok) {
              probePassed = true;
              if (!discoveredInstallId && probe.installId?.trim()) {
                discoveredInstallId = probe.installId.trim();
              }
              break;
            }
            lastProbeError = probe.message || deps.t('settings.testFailed');
          // gate-degrade: try remaining direct addresses before failing on timeout/connection error
          } catch (err) {
            lastProbeError = err instanceof Error ? err.message : deps.t('settings.testFailed');
            deps.bootLog.warn('settings.addGateway.probeFailed', {
              url: probeUrl,
              error: lastProbeError,
            });
          }
        }
        if (!probePassed && !draft.allowOffline) {
          return { ok: false, message: lastProbeError || deps.t('settings.testFailed') };
        }

        const mergeTarget = discoveredInstallId
          ? seeded.find((c) => c.installId && c.installId === discoveredInstallId)
          : undefined;

        const id = mergeTarget?.id || draft.id?.trim() || generateGatewayInstanceId(draft.name, primaryUrl, seeded);
        const existingEndpoints = mergeTarget?.endpoints ?? [];
        const mergedEndpoints: GatewayEndpointConfig[] = [...existingEndpoints];
        for (const ep of endpoints) {
          if (!mergedEndpoints.some((e) => e.url.replace(/\/+$/, '') === ep.url)) {
            mergedEndpoints.push(ep);
          }
        }

        let entry: GatewayInstanceConfig = mergeTarget
          ? {
              ...mergeTarget,
              name: draft.name.trim() ? deriveGatewayShortLabel(draft.name, primaryUrl, mergeTarget.shortAlias) : mergeTarget.name,
              enabled: draft.enabled !== false,
              endpoints: mergedEndpoints,
              routePolicy: (draft.routePolicy as GatewayRoutePolicy | undefined) ?? mergeTarget.routePolicy ?? 'auto',
              ...(draft.username.trim() ? { username: draft.username.trim() } : {}),
            }
          : {
              id,
              name: deriveGatewayShortLabel(draft.name, primaryUrl),
              url: primaryUrl,
              enabled: draft.enabled !== false,
              routeKind: 'direct',
              ...(discoveredInstallId ? { installId: discoveredInstallId } : {}),
              ...(mergedEndpoints.length > 0 ? { endpoints: mergedEndpoints } : {}),
              ...(draft.routePolicy ? { routePolicy: draft.routePolicy as GatewayRoutePolicy } : {}),
              ...(draft.username.trim() ? { username: draft.username.trim() } : {}),
            };

        profileNamesByGateway.set(id, (draft.profileName ?? '').trim() || 'default');
        if (draft.password) {
          const saved = await saveGatewayPassword(entry, draft.password, deps.getDesktopApi?.());
          if (saved.credentialRef) {
            entry = { ...entry, credentialRef: saved.credentialRef };
          }
          hasPasswordByGateway.set(id, true);
        }
        const nextConfigs = upsertGatewayConfig(seeded, entry);
        reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));
        const state = deps.getState();
        if (deps.syncConfiguredGateways) {
          try {
            await deps.syncConfiguredGateways({
              configs: nextConfigs,
              connectIds: entry.enabled !== false ? [id] : [],
            });
          } catch (err: unknown) {
            deps.bootLog.warn('settings.addGateway.syncFailed', {
              gatewayId: id,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        } else {
          state.gatewayUrl = primaryUrl;
          state.username = draft.username;
          if (draft.password) state.password = draft.password;
          state.profileName = (draft.profileName ?? '').trim() || 'default';
        }
        if (!state.settingsGatewayId) {
          state.settingsGatewayId = id;
          state.settingsProfiles = { status: 'idle' };
        }
        if (deps.onSyncDirectToCloud && (entry.endpoints?.length ?? 0) > 0) {
          void Promise.resolve(
            deps.onSyncDirectToCloud({
              installId: entry.installId || `direct_${id}`,
              hostname: deriveHostForCloud(primaryUrl),
              displayName: entry.name,
              endpoints: entry.endpoints as readonly Partial<RelayEndpointView>[],
              routePolicy: (entry.routePolicy ?? 'auto') as RelayRoutePolicyView,
            }),
          ).catch((err: unknown) => {
            deps.bootLog.warn('settings.addGateway.cloudSyncFailed', {
              gatewayId: id,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
        deps.render();
        return { ok: true, gatewayId: id };
      },

      onUpdateGateway: async (gatewayId: string, draft: GatewayInstanceDraft) => {
        const endpoints = normalizeDirectEndpoints(draft);
        const configs = await ensureSeedPrimaryConfig(deps.getGatewayConfigs());
        const existing = configs.find((c) => c.id === gatewayId);
        if (!existing) {
          return { ok: false, message: deps.t('settings.loadFailed') };
        }
        const cleanUrl =
          draft.endpoints !== undefined
            ? (endpoints.find((e) => e.enabled)?.url ?? draft.url.trim())
            : draft.url.trim();
        if (!cleanUrl) {
          return { ok: false, message: deps.t('gateway.urlRequired') };
        }
        const effectiveEndpoints =
          draft.endpoints !== undefined
            ? endpoints
            : existing.endpoints;
        const prevProfile = profileNamesByGateway.get(gatewayId) ?? 'default';
        const nextProfile = (draft.profileName ?? '').trim() || 'default';
        const nextUrl = existing.relay ? existing.url : cleanUrl;
        const nextUser = draft.username.trim() || undefined;
        const connectionUnchanged =
          existing.url === nextUrl &&
          (existing.username ?? undefined) === nextUser &&
          !draft.password &&
          (existing.enabled !== false) === (draft.enabled !== false) &&
          (existing.routePolicy ?? 'auto') === ((draft.routePolicy as GatewayRoutePolicy | undefined) ?? existing.routePolicy ?? 'auto') &&
          JSON.stringify(existing.endpoints ?? []) === JSON.stringify(effectiveEndpoints ?? []) &&
          prevProfile === nextProfile;
        let updated: GatewayInstanceConfig = {
          ...existing,
          name: deriveGatewayShortLabel(draft.name, cleanUrl, existing.shortAlias),
          url: nextUrl,
          enabled: draft.enabled !== false,
          ...(effectiveEndpoints !== undefined ? { endpoints: effectiveEndpoints } : {}),
          ...(draft.routePolicy ? { routePolicy: draft.routePolicy as GatewayRoutePolicy } : {}),
          ...(nextUser ? { username: nextUser } : { username: undefined }),
        };
        profileNamesByGateway.set(gatewayId, nextProfile);
        if (draft.password) {
          const saved = await saveGatewayPassword(updated, draft.password, deps.getDesktopApi?.());
          if (saved.credentialRef) {
            updated = { ...updated, credentialRef: saved.credentialRef };
          }
          hasPasswordByGateway.set(gatewayId, true);
        } else if (
          draft.endpoints === undefined &&
          normalizeGatewayOriginUrl(existing.url) !== normalizeGatewayOriginUrl(cleanUrl)
        ) {
          const { credentialRef: _droppedRef, ...withoutRef } = updated;
          updated = withoutRef;
          hasPasswordByGateway.set(gatewayId, false);
        } else if (
          draft.endpoints !== undefined &&
          !updated.relay &&
          normalizeGatewayOriginUrl(existing.url) !== normalizeGatewayOriginUrl(updated.url)
        ) {
          const st = deps.getState();
          const sameLegacy =
            existing.id === DEFAULT_CACHE_GATEWAY_ID ||
            (Boolean(st.gatewayUrl) &&
              normalizeGatewayOriginUrl(existing.url) === normalizeGatewayOriginUrl(st.gatewayUrl));
          const existingPwd = await resolveGatewayInstancePassword(
            existing,
            deps.getDesktopApi?.(),
            sameLegacy ? st.password || '' : '',
          );
          if (existingPwd) {
            const saved = await saveGatewayPassword(updated, existingPwd, deps.getDesktopApi?.());
            if (saved.credentialRef) {
              updated = { ...updated, credentialRef: saved.credentialRef };
            }
            hasPasswordByGateway.set(gatewayId, true);
          }
        }
        const nextConfigs = upsertGatewayConfig(configs, updated);
        reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));
        if (deps.syncConfiguredGateways) {
          const shouldConnect = updated.enabled !== false && !connectionUnchanged;
          void Promise.resolve(
            deps.syncConfiguredGateways({
              configs: nextConfigs,
              connectIds: shouldConnect ? [gatewayId] : [],
              disconnectIds: updated.enabled === false ? [gatewayId] : [],
            }),
          ).catch((err: unknown) => {
            deps.bootLog.warn('settings.updateGateway.syncFailed', {
              gatewayId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        } else if (nextConfigs.length === 1) {
          const st = deps.getState();
          st.gatewayUrl = cleanUrl;
          st.username = draft.username;
          if (draft.password) st.password = draft.password;
          st.profileName = nextProfile;
        }

        const cloudInstId = updated.relay?.instanceId || (updated.id.startsWith('relay_') ? updated.id.slice('relay_'.length) : undefined);
        if (cloudInstId && deps.onSyncRoutesToCloud && updated.endpoints) {
          void Promise.resolve(
            deps.onSyncRoutesToCloud(
              cloudInstId,
              updated.endpoints as readonly Partial<RelayEndpointView>[],
              (updated.routePolicy ?? 'auto') as RelayRoutePolicyView,
            ),
          ).catch((err: unknown) => {
            deps.bootLog.warn('settings.updateGateway.cloudRouteSyncFailed', {
              gatewayId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
          if (draft.name.trim() && deps.onRenameCloudInstance && updated.name !== existing.name) {
            void Promise.resolve(deps.onRenameCloudInstance(cloudInstId, updated.name)).catch(
              (err: unknown) => {
                deps.bootLog.warn('settings.updateGateway.cloudRenameFailed', {
                  gatewayId,
                  error: err instanceof Error ? err.message : String(err),
                });
              },
            );
          }
        } else if (deps.onSyncDirectToCloud && (updated.endpoints?.length ?? 0) > 0) {
          void Promise.resolve(
            deps.onSyncDirectToCloud({
              installId: updated.installId || `direct_${gatewayId}`,
              hostname: deriveHostForCloud(cleanUrl),
              displayName: updated.name,
              endpoints: updated.endpoints as readonly Partial<RelayEndpointView>[],
              routePolicy: (updated.routePolicy ?? 'auto') as RelayRoutePolicyView,
            }),
          ).catch((err: unknown) => {
            deps.bootLog.warn('settings.updateGateway.cloudDirectSyncFailed', {
              gatewayId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
        deps.render();
        return { ok: true };
      },

      onRemoveGateway: async (gatewayId: string) => {
        const configs = await ensureSeedPrimaryConfig(deps.getGatewayConfigs());
        const target = configs.find((c) => c.id === gatewayId);
        if (!target) {
          return { ok: false, message: deps.t('settings.loadFailed') };
        }
        const nextConfigs = removeGatewayConfig(configs, gatewayId);
        // 强制顺序：先断连，再清内存与磁盘，最后删配置（防止配置已删但连接还在写缓存）
        deps.disconnectGatewayInstance?.(gatewayId);
        if (target.routeKind === 'relay' && target.relay?.instanceId) {
          await deps.getDesktopApi?.()?.relayDisconnectInstance?.(target.relay.instanceId);
        }
        if (deps.purgeGateway) {
          await deps.purgeGateway(gatewayId, target, nextConfigs);
        } else {
          const desktopApi = deps.getDesktopApi?.();
          await deleteGatewayPassword(target, desktopApi);
          const targetOrigin = normalizeGatewayOriginUrl(target.url);
          const originShared = Boolean(
            targetOrigin && nextConfigs.some((c) => normalizeGatewayOriginUrl(c.url) === targetOrigin),
          );
          if (targetOrigin && !originShared) {
            await desktopApi?.clearGatewayCookie?.(target.url);
          }
        }
        hasPasswordByGateway.delete(gatewayId);
        profileNamesByGateway.delete(gatewayId);
        reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));
        const state = deps.getState();
        if (nextConfigs.length === 0) {
          deps.disconnect();
        } else {
          if (state.settingsGatewayId === gatewayId) {
            state.settingsGatewayId = nextConfigs[0].id;
            state.settingsProfiles = { status: 'idle' };
          }
          if (nextConfigs.length === 1) {
            state.gatewayUrl = nextConfigs[0].url;
            state.username = nextConfigs[0].username || '';
            state.gatewayCount = 1;
          }
        }
        await deps.syncConfiguredGateways?.({
          configs: nextConfigs,
          disconnectIds: [gatewayId],
        });
        if (nextConfigs.length === 0) {
          resetStateForZeroGateways(state);
        }
        deps.render();
        return { ok: true };
      },

      onSetDefaultGateway: async (gatewayId: string) => {
        const configs = await ensureSeedPrimaryConfig(deps.getGatewayConfigs());
        const target = configs.find((c) => c.id === gatewayId);
        if (!target) {
          return { ok: false, message: deps.t('settings.loadFailed') };
        }
        const reordered = [target, ...configs.filter((c) => c.id !== gatewayId)];
        reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(reordered));
        const state = deps.getState();
        state.settingsGatewayId = gatewayId;
        state.settingsProfiles = { status: 'idle' };
        if (deps.syncConfiguredGateways) {
          await deps.syncConfiguredGateways({ configs: reordered });
        }
        deps.render();
        return { ok: true };
      },

      onToggleGatewayEnabled: async (gatewayId: string, enabled: boolean) => {
        const configs = await ensureSeedPrimaryConfig(deps.getGatewayConfigs());
        const target = configs.find((c) => c.id === gatewayId);
        const nextConfigs = setGatewayEnabled(configs, gatewayId, enabled);
        reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));
        if (enabled) {
          inFlightConnectingIds.add(gatewayId);
        }
        deps.render();
        try {
          if (!deps.syncConfiguredGateways && nextConfigs.length <= 1 && !enabled) {
            deps.disconnect();
          }
          await deps.syncConfiguredGateways?.({
            configs: nextConfigs,
            connectIds: enabled ? [gatewayId] : [],
            disconnectIds: enabled ? [] : [gatewayId],
          });
          if (!enabled && target?.routeKind === 'relay' && target.relay?.instanceId) {
            await deps.getDesktopApi?.()?.relayDisconnectInstance?.(target.relay.instanceId);
          } else if (!deps.syncConfiguredGateways && nextConfigs.length <= 1 && enabled) {
            await deps.connect();
          }
          if (!enabled && areAllConfiguredGatewaysDisabled(nextConfigs)) {
            const st = deps.getState();
            st.connectionPhase = 'disabled';
            st.connectionAuthError = false;
            st.connectionReason = '';
            st.connectionReconnectAttempt = 0;
            st.gatewayConnecting = false;
            st.gatewayConnected = false;
            st.manualDisconnected = true;
          }
        } finally {
          inFlightConnectingIds.delete(gatewayId);
          deps.render();
        }
      },

      onConnectGatewayInstance: async (gatewayId: string) => {
        inFlightConnectingIds.add(gatewayId);
        deps.render();
        try {
          const configs = await ensureSeedPrimaryConfig(deps.getGatewayConfigs());
          const missingSlot = Boolean(deps.getGatewaySlot) && !deps.getGatewaySlot?.(gatewayId);
          if (deps.syncConfiguredGateways && (!deps.getGatewaySlot || missingSlot)) {
            await deps.syncConfiguredGateways({ configs, connectIds: [gatewayId], allowDisplacedReclaim: true });
          } else if (deps.connectGatewayInstance) {
            await deps.connectGatewayInstance(gatewayId);
          } else if (deps.syncConfiguredGateways) {
            await deps.syncConfiguredGateways({ configs, connectIds: [gatewayId], allowDisplacedReclaim: true });
          } else {
            await deps.connect();
          }
        } finally {
          inFlightConnectingIds.delete(gatewayId);
          deps.render();
        }
      },

      onDisconnectGatewayInstance: (gatewayId: string) => {
        deps.disconnectGatewayInstance?.(gatewayId);
        deps.render();
      },

      onTestGatewayInstance: async (draft: GatewayInstanceDraft) => {
        const cleanUrl = draft.url.trim();
        if (!cleanUrl) {
          return { ok: false, message: deps.t('gateway.urlRequired') };
        }
        const existing = draft.id
          ? deps.getGatewayConfigs().find((c) => c.id === draft.id)
          : undefined;
        const effectiveUsername = draft.username.trim() || existing?.username || '';
        let password = draft.password;
        if (!password && draft.id) {
          const st = deps.getState();
          const legacyAnchorUrl =
            !existing && draft.id === DEFAULT_CACHE_GATEWAY_ID && st.gatewayUrl?.trim()
              ? st.gatewayUrl.trim()
              : '';
          const anchorUrl = existing?.url || legacyAnchorUrl || cleanUrl;
          const legacyOrigin = normalizeGatewayOriginUrl(st.gatewayUrl || '');
          const anchorMatchesLegacy =
            !existing ||
            existing.id === DEFAULT_CACHE_GATEWAY_ID ||
            (Boolean(legacyOrigin) &&
              (normalizeGatewayOriginUrl(anchorUrl) === legacyOrigin ||
                Boolean(existing.endpoints?.some((ep) => normalizeGatewayOriginUrl(ep.url) === legacyOrigin))));
          password = await resolveGatewayInstancePassword(
            {
              id: draft.id,
              url: anchorUrl,
              username: effectiveUsername || undefined,
              credentialRef: existing?.credentialRef,
              endpoints: existing?.endpoints,
            },
            deps.getDesktopApi?.(),
            anchorMatchesLegacy ? st.password || '' : '',
          );
        }
        return await deps.testConnection(cleanUrl, effectiveUsername, password);
      },

      onTestGateway: (draft: GatewayDraft) => {
        const state = deps.getState();
        const cleanUrl = draft.url.trim();
        state.gatewayUrl = cleanUrl;
        state.username = draft.username;
        if (draft.password) {
          state.password = draft.password;
        }
        state.profileName = draft.profileName.trim() || 'default';
        void deps.runBusy(async () => {
          let effectivePass = draft.password;
          if (!effectivePass) {
            const configs = deps.getGatewayConfigs();
            const cleanOrigin = normalizeGatewayOriginUrl(cleanUrl);
            const selectedId = resolveSelectedGatewayIdFromState(
              state,
              configs,
              deps.getHealthSummary?.() ?? state.gatewayHealthSummary,
            );
            const matched =
              configs.find((c) => c.id === selectedId) ??
              configs.find((c) => cleanOrigin && normalizeGatewayOriginUrl(c.url) === cleanOrigin) ??
              configs[0];
            effectivePass = matched
              ? await resolveGatewayInstancePassword(matched, deps.getDesktopApi?.(), state.password || '')
              : state.password || '';
          }
          state.testStatus = await deps.testConnection(state.gatewayUrl, state.username, effectivePass);
        });
      },

      onConnectGateway: (draft: GatewayDraft) => {
        const state = deps.getState();
        const cleanUrl = draft.url.trim();
        const cleanUser = draft.username.trim();
        const nextProfile = draft.profileName.trim() || 'default';
        state.gatewayUrl = cleanUrl;
        state.username = draft.username;
        if (draft.password) {
          state.password = draft.password;
        }
        state.profileName = nextProfile;
        if (!cleanUrl) {
          state.testStatus = { ok: false, message: deps.t('gateway.urlRequired'), latency: 0 };
          deps.render();
          return;
        }
        const configs = deps.getGatewayConfigs();
        const selectedId = resolveSelectedGatewayIdFromState(
          state,
          configs,
          deps.getHealthSummary?.() ?? state.gatewayHealthSummary,
        );
        const existing =
          configs.find((c) => c.id === selectedId) ??
          configs.find((c) => c.id === DEFAULT_CACHE_GATEWAY_ID) ??
          configs[0];
        const targetId = existing?.id || DEFAULT_CACHE_GATEWAY_ID;
        const cleanOrigin = normalizeGatewayOriginUrl(cleanUrl);
        const existingOrigin = existing ? normalizeGatewayOriginUrl(existing.url) : '';
        const keepCredentialRef =
          !draft.password && existing && cleanOrigin && existingOrigin === cleanOrigin
            ? existing.credentialRef
            : undefined;
        let entry: GatewayInstanceConfig = {
          ...(existing ?? {}),
          id: targetId,
          name: existing?.name || deriveGatewayShortLabel('', cleanUrl),
          url: cleanUrl,
          enabled: existing?.enabled ?? true,
          routeKind: existing?.routeKind ?? 'direct',
          ...(cleanUser ? { username: cleanUser } : { username: undefined }),
          ...(keepCredentialRef ? { credentialRef: keepCredentialRef } : { credentialRef: undefined }),
        };
        profileNamesByGateway.set(targetId, nextProfile);
        if (draft.password) {
          hasPasswordByGateway.set(targetId, true);
        }
        const initialConfigs = upsertGatewayConfig(configs, entry);
        reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(initialConfigs));
        void deps.runBusy(async () => {
          let finalConfigs = initialConfigs;
          if (draft.password) {
            const saved = await saveGatewayPassword(entry, draft.password, deps.getDesktopApi?.());
            if (saved.credentialRef && saved.credentialRef !== entry.credentialRef) {
              entry = { ...entry, credentialRef: saved.credentialRef };
              finalConfigs = upsertGatewayConfig(deps.getGatewayConfigs(), entry);
              reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(finalConfigs));
            }
          }
          if (deps.syncConfiguredGateways) {
            await deps.syncConfiguredGateways({
              configs: finalConfigs,
              connectIds: [targetId],
            });
          } else {
            await deps.connect();
          }
        });
      },

      onDisconnectGateway: () => {
        deps.disconnect();
      },

      onReauthGateway: async (
        gatewayId: string,
        credentials: { username: string; password: string },
        options?: { saveOfflineOnly?: boolean },
      ) => {
        const configs = await ensureSeedPrimaryConfig(deps.getGatewayConfigs());
        const existing = configs.find((c) => c.id === gatewayId);
        if (!existing) {
          return { ok: false, message: deps.t('settings.loadFailed') };
        }
        const cleanUser = (credentials.username ?? '').trim();
        const desktopApi = deps.getDesktopApi?.();
        let updated: GatewayInstanceConfig = {
          ...existing,
          ...(cleanUser ? { username: cleanUser } : { username: undefined }),
        };
        const saved = await saveGatewayPassword(updated, credentials.password, desktopApi);
        if (credentials.password) {
          if (saved.credentialRef) {
            updated = { ...updated, credentialRef: saved.credentialRef };
          }
          hasPasswordByGateway.set(gatewayId, true);
        } else {
          updated = { ...updated, credentialRef: undefined };
          hasPasswordByGateway.set(gatewayId, false);
        }
        await desktopApi?.clearGatewayCookie?.(updated.url);
        const nextConfigs = upsertGatewayConfig(configs, updated);
        reportStorageFailure(deps, 'gateway', deps.saveGatewayConfigs(nextConfigs));
        const matchedRelay = deps.getRelayInstances?.().find(
          (r) =>
            (updated.relay?.instanceId && r.instanceId === updated.relay.instanceId) ||
            (updated.installId && r.installId && r.installId === updated.installId) ||
            updated.id === `relay_${r.instanceId}`,
        );
        const hasEnabledDirect = (updated.endpoints ?? []).some((ep) => ep.enabled !== false);
        const skipConnect = Boolean(
          options?.saveOfflineOnly || (matchedRelay?.relayEnabled === false && !hasEnabledDirect),
        );
        if (skipConnect) {
          await deps.syncConfiguredGateways?.({ configs: nextConfigs });
          deps.render();
          return { ok: true };
        }
        if (deps.syncConfiguredGateways) {
          await deps.syncConfiguredGateways({
            configs: nextConfigs,
            connectIds: [gatewayId],
          });
        } else if (deps.connectGatewayInstance) {
          await deps.connectGatewayInstance(gatewayId);
        } else {
          await deps.connect();
        }
        deps.render();
        return { ok: true };
      },
    },
  };
}
