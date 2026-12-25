import {
  isRelayQuotaExceededError,
  isRelaySyntheticUrl,
  type GatewayInstanceConfig,
  type GatewayPoolHealthSummary,
  type GatewaySlotHealth,
  type RelayActiveClientSession,
} from '@hermes-flux/core';
import type {
  RelayClientLimitErrorState,
  RelayClientLimitModalProps,
  RelaySessionStatusBarProps,
} from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';

export interface RelaySessionLimitControllerDeps {
  readonly getDesktopApi: () => HermesDesktopBridge | undefined;
  readonly getFocusedGatewayId: () => string | undefined;
  readonly getGatewayConfigs: () => readonly GatewayInstanceConfig[];
  readonly getSlotHealth: (gatewayId: string) => GatewaySlotHealth | undefined;
  readonly reconnectGateway: (gatewayId: string) => Promise<boolean>;
  readonly wakeSlot?: (gatewayId: string, reason?: string) => Promise<unknown>;
  readonly switchGatewayToDirect: (gatewayId: string) => Promise<boolean>;
  readonly switchGatewaysToDirect?: (gatewayIds: readonly string[]) => Promise<Record<string, boolean>>;
  readonly openDevicesSettings: () => void;
  readonly onRefreshRelayAccount?: () => Promise<void> | void;
  readonly render: () => void;
  readonly now?: () => number;
}

export interface RelaySessionLimitController {
  handleHealthChange(summary: GatewayPoolHealthSummary, focusedGatewayId?: string): void;
  markManualTrigger(gatewayId: string): void;
  isStatusBarActive(density?: 'desktop' | 'mobile'): boolean;
  getStatusBarProps(density?: 'desktop' | 'mobile'): RelaySessionStatusBarProps;
  getModalProps(mobileSheet?: boolean): RelayClientLimitModalProps;
  getOverlaySnapshot(density?: 'desktop' | 'mobile'): {
    relaySessionBar?: RelaySessionStatusBarProps;
    relayLimitModal?: RelayClientLimitModalProps;
  };
  openModal(gatewayId?: string): void;
  closeModal(): void;
  disconnectAndJoin(deviceId: string): Promise<void>;
  switchToDirect(gatewayId?: string): Promise<void>;
  reclaimDisplaced(gatewayId?: string): Promise<void>;
  dismissConnectedNotice(): void;
  dispose(): void;
}

interface ConnectedNoticeState {
  readonly gatewayId: string;
  readonly gatewayName: string;
  readonly via: 'relay' | 'direct';
  readonly disconnectedDeviceLabel?: string;
  sawConnected: boolean;
}

/** True when a gateway config has at least one enabled non-relay direct endpoint. */
export function isGatewayDirectCapable(config: GatewayInstanceConfig | undefined): boolean {
  if (!config) return false;
  if (Array.isArray(config.endpoints)) {
    const hasEnabledDirect = config.endpoints.some(
      (ep) => ep.enabled !== false && typeof ep.url === 'string' && ep.url.trim().length > 0 && !isRelaySyntheticUrl(ep.url),
    );
    if (hasEnabledDirect) return true;
  }
  return typeof config.url === 'string' && config.url.trim().length > 0 && !isRelaySyntheticUrl(config.url);
}

/** Pure helper: sets `routePolicy: 'direct-only'` on target gateway(s) without erasing Relay metadata. */
export function applyDirectOnlyRoutePolicy(
  configs: readonly GatewayInstanceConfig[],
  gatewayIds: string | readonly string[],
): GatewayInstanceConfig[] {
  const targetSet = new Set(typeof gatewayIds === 'string' ? [gatewayIds] : gatewayIds);
  return configs.map((cfg) =>
    targetSet.has(cfg.id)
      ? {
          ...cfg,
          routePolicy: 'direct-only',
        }
      : cfg,
  );
}

/**
 * Coordinates Cloud Relay 3-client limit auto-popup, 4009 SESSION_DISPLACED status bar,
 * and 1-click disconnect/direct-switch actions across Desktop and Mobile shells.
 */
export function createRelaySessionLimitController(
  deps: RelaySessionLimitControllerDeps,
): RelaySessionLimitController {
  const dismissedAutoPopupGatewayIds = new Set<string>();
  const removedDeviceIdsByGateway = new Map<string, Set<string>>();
  let modalGatewayId: string | null = null;
  let busyDeviceId: string | null = null;
  let lastFailedDeviceId: string | null = null;
  let busyPhase: 'closing' | 'joining' | 'direct' | null = null;
  let reclaimingGatewayId: string | null = null;
  let pendingDirectNoticeGatewayId: string | null = null;
  let error: RelayClientLimitErrorState | null = null;
  let cooldownRemainingSec = 0;
  let cooldownTimer: ReturnType<typeof setInterval> | null = null;
  let connectedNotice: ConnectedNoticeState | null = null;
  let disposed = false;

  function clearCooldownTimer(): void {
    if (cooldownTimer !== null) {
      clearInterval(cooldownTimer);
      cooldownTimer = null;
    }
  }

  function startCooldown(seconds: number): void {
    clearCooldownTimer();
    const initial = Math.max(0, Math.ceil(seconds));
    cooldownRemainingSec = initial;
    if (initial <= 0) return;
    cooldownTimer = setInterval(() => {
      if (disposed) {
        clearCooldownTimer();
        return;
      }
      cooldownRemainingSec = Math.max(0, cooldownRemainingSec - 1);
      if (cooldownRemainingSec <= 0) {
        clearCooldownTimer();
      }
      deps.render();
    }, 1000);
  }

  function getConfig(gatewayId: string | undefined): GatewayInstanceConfig | undefined {
    if (!gatewayId) return undefined;
    return deps.getGatewayConfigs().find((c) => c.id === gatewayId);
  }

  function getGatewayName(gatewayId: string): string {
    const cfg = getConfig(gatewayId);
    return cfg?.name?.trim() || gatewayId;
  }

  function getVisibleSessions(gatewayId: string, raw: readonly RelayActiveClientSession[]): RelayActiveClientSession[] {
    const removed = removedDeviceIdsByGateway.get(gatewayId);
    if (!removed || removed.size === 0) return [...raw];
    return raw.filter((s) => !removed.has(s.deviceId));
  }

  function isSlotBlockedByRelayClientQuota(slot: GatewaySlotHealth | undefined): boolean {
    return Boolean(
      slot &&
        !slot.connected &&
        !slot.sessionDisplaced &&
        (slot.quotaLimit || isRelayQuotaExceededError(slot.reason) === 'clients'),
    );
  }

  function getRelayReconnectSiblingIds(primaryId: string): string[] {
    return deps
      .getGatewayConfigs()
      .filter((cfg) => cfg.enabled !== false && cfg.id !== primaryId)
      .filter((cfg) => {
        const slot = deps.getSlotHealth(cfg.id);
        return Boolean(slot && !slot.connected && (isSlotBlockedByRelayClientQuota(slot) || slot.sessionDisplaced));
      })
      .map((cfg) => cfg.id);
  }

  function getDirectSwitchTargets(primaryId: string): string[] {
    const targets: string[] = [primaryId];
    for (const cfg of deps.getGatewayConfigs()) {
      if (cfg.enabled === false || cfg.id === primaryId) continue;
      if (!isGatewayDirectCapable(cfg)) continue;
      const slot = deps.getSlotHealth(cfg.id);
      if (!slot || slot.connected) continue;
      const blockedByQuota = isSlotBlockedByRelayClientQuota(slot);
      const relayOnlyOffline = Boolean(cfg.relay?.instanceId) && cfg.routePolicy === 'relay-only';
      const connectingViaRelay =
        slot.phase === 'connecting' && Boolean(cfg.relay?.instanceId) && cfg.routePolicy !== 'direct-only';
      if (blockedByQuota || slot.sessionDisplaced || relayOnlyOffline || connectingViaRelay) {
        targets.push(cfg.id);
      }
    }
    return targets;
  }

  function getDisplacedReclaimTargets(primaryId: string): string[] {
    const targets: string[] = [primaryId];
    for (const cfg of deps.getGatewayConfigs()) {
      if (cfg.enabled === false || cfg.id === primaryId) continue;
      const slot = deps.getSlotHealth(cfg.id);
      if (slot && !slot.connected && (slot.sessionDisplaced || isSlotBlockedByRelayClientQuota(slot))) {
        targets.push(cfg.id);
      }
    }
    return targets;
  }

  async function reconnectSiblingQuotaGateways(primaryId: string): Promise<void> {
    if (disposed) return;
    const siblingIds = getRelayReconnectSiblingIds(primaryId);
    if (siblingIds.length === 0) return;
    for (const id of siblingIds) {
      dismissedAutoPopupGatewayIds.delete(id);
      removedDeviceIdsByGateway.delete(id);
    }
    await Promise.allSettled(siblingIds.map((id) => deps.reconnectGateway(id)));
  }

  function resolveTargetGatewayId(explicitId?: string): string | undefined {
    if (explicitId) return explicitId;
    const focused = deps.getFocusedGatewayId();
    if (focused) return focused;
    const enabled = deps.getGatewayConfigs().filter((c) => c.enabled !== false);
    return enabled.length === 1 ? enabled[0]!.id : undefined;
  }

  function resolveAutoPopupCandidate(
    summary: GatewayPoolHealthSummary,
    focusedGatewayId?: string,
  ): GatewaySlotHealth | undefined {
    const targetId = focusedGatewayId || deps.getFocusedGatewayId();
    if (targetId) {
      const focusedSlot = summary.slots.find((s) => s.gatewayId === targetId);
      if (focusedSlot) return focusedSlot;
    }
    // Cold launch fallback: single enabled gateway, or first enabled gateway when nothing is online yet
    const enabledConfigs = deps.getGatewayConfigs().filter((c) => c.enabled !== false);
    if (enabledConfigs.length === 1) {
      return summary.slots.find((s) => s.gatewayId === enabledConfigs[0]!.id);
    }
    if (summary.onlineCount === 0 && enabledConfigs.length > 0) {
      const firstEnabled = summary.slots.find((s) => s.gatewayId === enabledConfigs[0]!.id);
      if (firstEnabled) return firstEnabled;
    }
    if (summary.slots.length === 1) {
      return summary.slots[0];
    }
    return undefined;
  }

  function handleHealthChange(summary: GatewayPoolHealthSummary, focusedGatewayId?: string): void {
    if (disposed) return;
    let changed = false;

    for (const slot of summary.slots) {
      if (slot.connected) {
        if (dismissedAutoPopupGatewayIds.delete(slot.gatewayId)) changed = true;
        removedDeviceIdsByGateway.delete(slot.gatewayId);
        if (pendingDirectNoticeGatewayId === slot.gatewayId) {
          pendingDirectNoticeGatewayId = null;
          connectedNotice = {
            gatewayId: slot.gatewayId,
            gatewayName: getGatewayName(slot.gatewayId),
            via: 'direct',
            sawConnected: true,
          };
          changed = true;
        }
        if (connectedNotice?.gatewayId === slot.gatewayId) {
          connectedNotice.sawConnected = true;
        }
        if (modalGatewayId === slot.gatewayId && busyPhase === null) {
          modalGatewayId = null;
          lastFailedDeviceId = null;
          error = null;
          clearCooldownTimer();
          cooldownRemainingSec = 0;
          changed = true;
        }
      } else {
        if (connectedNotice?.gatewayId === slot.gatewayId && connectedNotice.sawConnected) {
          connectedNotice = null;
          changed = true;
        }
        if (pendingDirectNoticeGatewayId === slot.gatewayId && (slot.sessionDisplaced || slot.quotaLimit || slot.authError)) {
          pendingDirectNoticeGatewayId = null;
        }
      }
      if (slot.sessionDisplaced && connectedNotice?.gatewayId === slot.gatewayId) {
        connectedNotice = null;
        changed = true;
      }
    }

    if (modalGatewayId && busyPhase === null) {
      const activeModalSlot = summary.slots.find((s) => s.gatewayId === modalGatewayId);
      if (!activeModalSlot || activeModalSlot.connected || !activeModalSlot.quotaLimit || activeModalSlot.sessionDisplaced) {
        modalGatewayId = null;
        error = null;
        clearCooldownTimer();
        cooldownRemainingSec = 0;
        changed = true;
      }
    }

    if (!modalGatewayId) {
      const candidate = resolveAutoPopupCandidate(summary, focusedGatewayId);
      if (
        candidate &&
        !candidate.connected &&
        !candidate.sessionDisplaced &&
        candidate.quotaLimit &&
        !dismissedAutoPopupGatewayIds.has(candidate.gatewayId)
      ) {
        modalGatewayId = candidate.gatewayId;
        error = null;
        if (connectedNotice?.gatewayId === candidate.gatewayId) {
          connectedNotice = null;
        }
        changed = true;
      }
    }

    if (changed) {
      deps.render();
    }
  }

  function markManualTrigger(gatewayId: string): void {
    dismissedAutoPopupGatewayIds.delete(gatewayId);
    removedDeviceIdsByGateway.delete(gatewayId);
    if (connectedNotice?.gatewayId === gatewayId) {
      connectedNotice = null;
    }
  }

  function openModal(gatewayId?: string): void {
    const targetId = resolveTargetGatewayId(gatewayId);
    if (!targetId) return;
    const slot = deps.getSlotHealth(targetId);
    if (!slot?.quotaLimit) return;
    modalGatewayId = targetId;
    error = null;
    deps.render();
  }

  function closeModal(): void {
    if (busyPhase !== null) return;
    if (modalGatewayId) {
      dismissedAutoPopupGatewayIds.add(modalGatewayId);
    }
    modalGatewayId = null;
    lastFailedDeviceId = null;
    error = null;
    clearCooldownTimer();
    cooldownRemainingSec = 0;
    deps.render();
  }

  async function disconnectAndJoin(deviceId: string): Promise<void> {
    if (disposed || busyPhase !== null || !modalGatewayId) return;
    const gwId = modalGatewayId;
    const slot = deps.getSlotHealth(gwId);
    const sessionLabel = slot?.quotaLimit?.activeSessions.find((s) => s.deviceId === deviceId)?.label || deviceId;
    const desktopApi = deps.getDesktopApi();
    if (!desktopApi?.relayDisconnectSession) {
      error = { kind: 'network' };
      deps.render();
      return;
    }

    busyDeviceId = deviceId;
    lastFailedDeviceId = null;
    busyPhase = 'closing';
    error = null;
    deps.render();

    let disconnectRes;
    try {
      disconnectRes = await desktopApi.relayDisconnectSession({ deviceId });
    } catch (err) {
      if (disposed) return;
      busyDeviceId = null;
      busyPhase = null;
      lastFailedDeviceId = deviceId;
      error = { kind: 'network', message: err instanceof Error ? err.message : String(err) };
      deps.render();
      return;
    }
    if (disposed) return;

    if (!disconnectRes.ok) {
      busyDeviceId = null;
      busyPhase = null;
      if (disconnectRes.status === 429) {
        const retrySec =
          typeof disconnectRes.retryAfterSec === 'number' && disconnectRes.retryAfterSec > 0
            ? disconnectRes.retryAfterSec
            : null;
        error = { kind: 'rate-limit', retryAfterSec: retrySec };
        if (retrySec) {
          startCooldown(retrySec);
        }
      } else if (disconnectRes.status === 404) {
        let removedSet = removedDeviceIdsByGateway.get(gwId);
        if (!removedSet) {
          removedSet = new Set<string>();
          removedDeviceIdsByGateway.set(gwId, removedSet);
        }
        removedSet.add(deviceId);
        error = { kind: 'not-found' };
      } else if (disconnectRes.status === 401) {
        error = { kind: 'generic', message: disconnectRes.error };
        void Promise.resolve(deps.onRefreshRelayAccount?.()).catch(() => {});
      } else {
        lastFailedDeviceId = deviceId;
        error = { kind: 'network', message: disconnectRes.error };
      }
      deps.render();
      return;
    }

    // Treat 200 OK (including disconnectedCount === 0) as success and proceed to reconnect
    busyPhase = 'joining';
    deps.render();

    let connected = false;
    try {
      connected = await deps.reconnectGateway(gwId);
    } catch (err) {
      if (disposed) return;
      busyDeviceId = null;
      busyPhase = null;
      error = { kind: 'network', message: err instanceof Error ? err.message : String(err) };
      deps.render();
      return;
    }
    if (disposed) return;

    busyDeviceId = null;
    busyPhase = null;
    if (connected) {
      modalGatewayId = null;
      lastFailedDeviceId = null;
      error = null;
      clearCooldownTimer();
      cooldownRemainingSec = 0;
      dismissedAutoPopupGatewayIds.delete(gwId);
      connectedNotice = {
        gatewayId: gwId,
        gatewayName: getGatewayName(gwId),
        via: 'relay',
        disconnectedDeviceLabel: sessionLabel,
        sawConnected: Boolean(deps.getSlotHealth(gwId)?.connected),
      };
      void Promise.resolve(deps.onRefreshRelayAccount?.()).catch(() => {});
      deps.render();
      await reconnectSiblingQuotaGateways(gwId);
      if (!disposed) {
        deps.render();
      }
      return;
    }
    const latestSlot = deps.getSlotHealth(gwId);
    const stillQuotaBlocked = isSlotBlockedByRelayClientQuota(latestSlot);
    error = stillQuotaBlocked ? { kind: 'generic' } : { kind: 'network' };
    deps.render();
    if (!stillQuotaBlocked) {
      await reconnectSiblingQuotaGateways(gwId);
      if (!disposed) {
        deps.render();
      }
    }
  }

  async function switchToDirect(explicitId?: string): Promise<void> {
    if (disposed || busyPhase !== null) return;
    const gwId = explicitId || modalGatewayId || resolveTargetGatewayId();
    if (!gwId) return;
    const targetIds = getDirectSwitchTargets(gwId);
    if (modalGatewayId === gwId) {
      busyPhase = 'direct';
      error = null;
      deps.render();
    }
    let results: Record<string, boolean> = {};
    try {
      if (deps.switchGatewaysToDirect) {
        results = await deps.switchGatewaysToDirect(targetIds);
      } else {
        for (const id of targetIds) {
          results[id] = Boolean(await deps.switchGatewayToDirect(id));
        }
      }
    } catch (err) {
      if (disposed) return;
      busyPhase = null;
      if (modalGatewayId === gwId) {
        error = { kind: 'network', message: err instanceof Error ? err.message : String(err) };
      }
      deps.render();
      return;
    }
    if (disposed) return;
    busyPhase = null;
    for (const id of targetIds) {
      if (results[id] === true) {
        dismissedAutoPopupGatewayIds.delete(id);
        removedDeviceIdsByGateway.delete(id);
      }
    }
    const primaryOk = Boolean(results[gwId]);
    if (primaryOk) {
      lastFailedDeviceId = null;
      if (modalGatewayId === gwId) {
        modalGatewayId = null;
        error = null;
        clearCooldownTimer();
        cooldownRemainingSec = 0;
      }
      if (deps.getSlotHealth(gwId)?.connected) {
        pendingDirectNoticeGatewayId = null;
        connectedNotice = {
          gatewayId: gwId,
          gatewayName: getGatewayName(gwId),
          via: 'direct',
          sawConnected: true,
        };
      } else {
        if (connectedNotice?.gatewayId === gwId) {
          connectedNotice = null;
        }
        pendingDirectNoticeGatewayId = gwId;
      }
    } else if (modalGatewayId === gwId) {
      error = { kind: 'network' };
    }
    deps.render();
  }

  async function reclaimDisplaced(explicitId?: string): Promise<void> {
    if (disposed || reclaimingGatewayId !== null) return;
    const gwId = resolveTargetGatewayId(explicitId);
    if (!gwId) return;
    const targetIds = getDisplacedReclaimTargets(gwId);
    reclaimingGatewayId = gwId;
    for (const id of targetIds) {
      markManualTrigger(id);
    }
    try {
      await Promise.allSettled(
        targetIds.map((id) =>
          deps.wakeSlot ? deps.wakeSlot(id, 'manual-retry') : deps.reconnectGateway(id),
        ),
      );
    // gate-degrade: 手动接管触发异常由底层连接状态机上报，不抛出未捕获 rejection
    } catch {
      // handled by pool health state
    } finally {
      reclaimingGatewayId = null;
      if (!disposed) {
        deps.render();
      }
    }
  }

  function dismissConnectedNotice(): void {
    if (!connectedNotice) return;
    connectedNotice = null;
    deps.render();
  }

  function getStatusBarProps(density: 'desktop' | 'mobile' = 'desktop'): RelaySessionStatusBarProps {
    const targetId = resolveTargetGatewayId();
    if (!targetId) return { mode: 'hidden', density };
    if (connectedNotice && connectedNotice.gatewayId === targetId) {
      return {
        mode: 'connected',
        density,
        gatewayName: connectedNotice.gatewayName,
        connectedVia: connectedNotice.via,
        disconnectedDeviceLabel: connectedNotice.disconnectedDeviceLabel,
        onDismissConnected: dismissConnectedNotice,
      };
    }
    const slot = deps.getSlotHealth(targetId);
    if (!slot || slot.connected) return { mode: 'hidden', density };
    if (slot.sessionDisplaced) {
      return {
        mode: 'displaced',
        density,
        gatewayName: getGatewayName(targetId),
        onReclaim: () => {
          void reclaimDisplaced(targetId);
        },
        onOpenDevices: deps.openDevicesSettings,
      };
    }
    if (slot.quotaLimit) {
      const canSwitchDirect = isGatewayDirectCapable(getConfig(targetId));
      return {
        mode: 'quota',
        density,
        gatewayName: getGatewayName(targetId),
        current: slot.quotaLimit.current,
        limit: slot.quotaLimit.limit,
        canSwitchDirect,
        onOpenSwapModal: () => openModal(targetId),
        ...(canSwitchDirect
          ? {
              onSwitchDirect: () => {
                void switchToDirect(targetId);
              },
            }
          : {}),
      };
    }
    return { mode: 'hidden', density };
  }

  function getModalProps(mobileSheet = false): RelayClientLimitModalProps {
    const gwId = modalGatewayId;
    const slot = gwId ? deps.getSlotHealth(gwId) : undefined;
    const quota = slot?.quotaLimit;
    if (!gwId || !quota) {
      return {
        open: false,
        limit: 3,
        current: 0,
        sessions: [],
        mobileSheet,
        portal: true,
        onClose: closeModal,
        onDisconnectAndJoin: () => {},
      };
    }
    const canSwitchDirect = isGatewayDirectCapable(getConfig(gwId));
    return {
      open: true,
      limit: quota.limit,
      current: quota.current,
      sessions: getVisibleSessions(gwId, quota.activeSessions),
      mobileSheet,
      portal: true,
      canSwitchDirect,
      busyDeviceId,
      failedDeviceId: lastFailedDeviceId,
      busyPhase,
      error,
      cooldownRemainingSec,
      onClose: closeModal,
      onDisconnectAndJoin: (deviceId) => {
        void disconnectAndJoin(deviceId);
      },
      ...(canSwitchDirect
        ? {
            onSwitchDirect: () => {
              void switchToDirect(gwId);
            },
          }
        : {}),
      onRetryConnect: () => {
        void (async () => {
          if (disposed || busyPhase !== null) return;
          busyPhase = 'joining';
          lastFailedDeviceId = null;
          error = null;
          deps.render();
          let ok = false;
          let failedWithThrow = false;
          try {
            ok = await deps.reconnectGateway(gwId);
          } catch (err) {
            if (disposed) return;
            failedWithThrow = true;
            error = { kind: 'network', message: err instanceof Error ? err.message : String(err) };
          } finally {
            busyPhase = null;
          }
          if (disposed) return;
          if (failedWithThrow) {
            deps.render();
            return;
          }
          if (ok) {
            modalGatewayId = null;
            lastFailedDeviceId = null;
            clearCooldownTimer();
            cooldownRemainingSec = 0;
            dismissedAutoPopupGatewayIds.delete(gwId);
            connectedNotice = {
              gatewayId: gwId,
              gatewayName: getGatewayName(gwId),
              via: 'relay',
              sawConnected: Boolean(deps.getSlotHealth(gwId)?.connected),
            };
            deps.render();
            await reconnectSiblingQuotaGateways(gwId);
            if (!disposed) {
              deps.render();
            }
            return;
          }
          const latest = deps.getSlotHealth(gwId);
          const stillQuotaBlocked = isSlotBlockedByRelayClientQuota(latest);
          error = stillQuotaBlocked ? { kind: 'generic' } : { kind: 'network' };
          deps.render();
          if (!stillQuotaBlocked) {
            await reconnectSiblingQuotaGateways(gwId);
            if (!disposed) {
              deps.render();
            }
          }
        })();
      },
      onOpenDevices: () => {
        closeModal();
        deps.openDevicesSettings();
      },
    };
  }

  return {
    handleHealthChange,
    markManualTrigger,
    isStatusBarActive: (density = 'desktop') => getStatusBarProps(density).mode !== 'hidden',
    getStatusBarProps,
    getModalProps,
    getOverlaySnapshot: (density = 'mobile') => {
      const bar = getStatusBarProps(density);
      const modal = getModalProps(density === 'mobile');
      return {
        ...(bar.mode !== 'hidden' ? { relaySessionBar: bar } : {}),
        ...(modal.open ? { relayLimitModal: modal } : {}),
      };
    },
    openModal,
    closeModal,
    disconnectAndJoin,
    switchToDirect,
    reclaimDisplaced,
    dismissConnectedNotice,
    dispose: () => {
      disposed = true;
      clearCooldownTimer();
    },
  };
}
