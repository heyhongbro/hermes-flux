import { gatewayFeedback } from '../../i18n/gatewayFeedback.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Monitor,
  Network,
  Plus,
  Smartphone,
  Wifi,
} from 'lucide-react';
import {
  convertWsToHttpUrl,
  detectWebsocketScheme,
  formatPluginVersionOrRef,
  isRelayDeviceIdentityError,
  isRelayQuotaExceededError,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Surface } from '../primitives/Surface.js';
import { Switch } from '../primitives/Switch.js';
import { ModalShell } from '../patterns/ModalShell.js';
import {
  OnboardingCloudAuthStep,
  OnboardingPluginWizardStep,
} from '../onboarding/GatewayOnboardingCloudSteps.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';
import { settingsStack, settingSectionGap, settingRowsGap, SettingField, SettingInset, SettingSection, SettingTwoColumn } from './SettingRow.js';
import { GatewayCloudAccountCard } from './GatewayCloudAccountCard.js';
import { MobileGatewayAddChoiceView, MobileGatewayListCard } from './GatewayMobileViews.js';
import { GatewayDirectSubpage } from './GatewayDirectSubpage.js';
import { GatewayManageSubpage } from './GatewayManageSubpage.js';
import { GatewayDevicesSubpage } from './GatewayDevicesSubpage.js';
import { GatewayRelayAccessSubpage } from './GatewayRelayAccessSubpage.js';
import { GatewaySettingsDialogs } from './GatewaySettingsDialogs.js';
import { GatewayHandshakeNotice } from './GatewayHandshakeNotice.js';
import {
  isGatewayTestStale,
  resolveActiveRouteInfo,
  resolveGatewayStatusVisual,
  type GatewayDraft,
  type GatewayRouteIconKind,
  type RelayAccountInstanceView,
  type SettingsActions,
  type SettingsGatewayItem,
  type SettingsSnapshot,
} from './settingsModel.js';

export interface GatewayFormBinding {
  draft: GatewayDraft;
  onDraftChange: (next: GatewayDraft) => void;
  testedDraft: GatewayDraft | null;
  onTested: (draft: GatewayDraft | null) => void;
}

type GatewaySubpage =
  | { kind: 'cloud-auth' }
  | { kind: 'add-relay' }
  | { kind: 'add-direct' }
  | { kind: 'manage'; gatewayId: string; installId?: string; url?: string; autoOpenDirectInstall?: boolean }
  | { kind: 'devices' }
  | { kind: 'relay-access'; targetInstanceId?: string }
  | null;

type PendingRelayAfterAuth =
  | { kind: 'direct-install'; gatewayId: string; installId?: string; url?: string }
  | { kind: 'add-relay' }
  | null;

function GatewayRouteSquircle({
  iconKind,
  status,
  isEnabled,
}: {
  iconKind: GatewayRouteIconKind;
  status: SettingsGatewayItem['status'];
  isEnabled: boolean;
}): React.ReactElement {
  const effectiveStatus = isEnabled ? status : 'disabled';
  const statusVisual = resolveGatewayStatusVisual(effectiveStatus);
  const squircleCls = cn(
    'hf-gw-squircle',
    isEnabled && iconKind === 'relay' && 'badge-tint-cloud',
    isEnabled && iconKind !== 'relay' && status === 'connected' && 'hf-gw-squircle--connected',
    isEnabled && status === 'auth_error' && 'hf-gw-squircle--error',
  );
  const Icon =
    iconKind === 'relay'
      ? Cloud
      : iconKind === 'lan'
        ? Wifi
        : iconKind === 'tailscale'
          ? Network
          : Globe;
  return (
    <span className={squircleCls}>
      <Icon size={17} aria-hidden="true" />
      <span
        className={cn(
          'hf-gw-status-dot',
          statusVisual.dotClass,
          statusVisual.dotPulse && isEnabled && 'hf-gw-status-dot--pulse',
        )}
        aria-hidden="true"
      />
    </span>
  );
}

function statusLabel(item: SettingsGatewayItem): string {
  if (!item.enabled || item.status === 'disabled') {
    return t('settings.gatewayStatusDisabled');
  }
  if (item.hasRelay && item.relayEnabled === false && item.status === 'offline') {
    return t('settings.gatewayStatusRelayPaused');
  }
  return t(resolveGatewayStatusVisual(item.status).labelKey);
}

function resolveActiveRouteDisplay(item: SettingsGatewayItem): {
  isRelay: boolean;
  iconKind: GatewayRouteIconKind;
  label: string;
} {
  const info = resolveActiveRouteInfo(item);
  return {
    isRelay: info.isRelay,
    iconKind: info.iconKind,
    label: info.customLabel ?? t(info.labelKey),
  };
}

function buildUnifiedGateways(
  gateways: readonly SettingsGatewayItem[],
  relayInstances: readonly RelayAccountInstanceView[],
): SettingsGatewayItem[] {
  const list = gateways.map((gw) => ({ ...gw }));
  for (const inst of relayInstances) {
    const instHasRelay =
      typeof inst.hasRelay === 'boolean' ? inst.hasRelay : Boolean(inst.gwPubKeyHex);
    const matched = list.find(
      (gw) =>
        gw.id === `relay_${inst.instanceId}` ||
        gw.relayInstanceId === inst.instanceId ||
        Boolean(inst.installId && gw.installId === inst.installId),
    );
    if (matched) {
      matched.hasRelay = Boolean(matched.hasRelay || instHasRelay);
      matched.relayInstanceId = matched.relayInstanceId ?? inst.instanceId;
      matched.relayOnline = inst.online;
      if (typeof inst.relayEnabled === 'boolean') matched.relayEnabled = inst.relayEnabled;
      if (!matched.activePopRegion && inst.activePopRegion) {
        matched.activePopRegion = inst.activePopRegion;
      }
      if ((!matched.endpoints || matched.endpoints.length === 0) && inst.endpoints?.length) {
        matched.endpoints = inst.endpoints;
      }
      if (!matched.routePolicy && inst.routePolicy) {
        matched.routePolicy = inst.routePolicy;
      }
    } else {
      const id = `relay_${inst.instanceId}`;
      const primaryEndpoint =
        inst.endpoints?.find((ep) => ep.enabled !== false) ?? inst.endpoints?.[0];
      list.push({
        id,
        name: inst.displayName || inst.hostname || inst.instanceId,
        url: instHasRelay ? '' : (primaryEndpoint?.url ?? ''),
        username: '',
        enabled: true,
        status: inst.online ? 'connected' : 'offline',
        routeKind: instHasRelay
          ? 'relay'
          : primaryEndpoint?.kind === 'lan'
            ? 'lan'
            : 'direct',
        hasRelay: instHasRelay,
        ...(typeof inst.relayEnabled === 'boolean' ? { relayEnabled: inst.relayEnabled } : {}),
        relayInstanceId: inst.instanceId,
        installId: inst.installId ?? undefined,
        activePopRegion: inst.activePopRegion,
        relayOnline: inst.online,
        endpoints: inst.endpoints,
        routePolicy: inst.routePolicy,
      });
    }
  }
  return list;
}

export function GatewaySettingsPanel({
  snapshot,
  actions,
  gateway,
  mobileShell,
  focusRequest,
}: {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  gateway: GatewayFormBinding;
  mobileShell?: {
    onNestedNavChange: (nav: { title: string; onBack: () => void; rightAction?: React.ReactNode } | null) => void;
    onHeaderActionChange?: (action: React.ReactNode) => void;
  };
  focusRequest?: { gatewayId?: string; anchorId: string; seq: number } | null;
}): React.ReactElement {
  const { draft, onDraftChange, testedDraft, onTested } = gateway;
  const gw = snapshot.gateway;
  const relayAccount = snapshot.relayAccount;
  const cloudSignedIn = relayAccount?.status === 'signed_in';
  const isMobileShell = Boolean(mobileShell);
  const density = isMobileShell ? 'mobile' : 'desktop';

  const [subpage, setSubpageState] = useState<GatewaySubpage>(null);
  const [navDir, setNavDir] = useState<'push' | 'pop'>('push');
  const [addChoiceOpen, setAddChoiceOpen] = useState(false);

  const [reauthTarget, setReauthTarget] = useState<SettingsGatewayItem | null>(null);
  const [reauthUser, setReauthUser] = useState('');
  const [reauthPass, setReauthPass] = useState('');
  const [showReauthPass, setShowReauthPass] = useState(false);
  const [reauthSubmitting, setReauthSubmitting] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);

  const [removeTarget, setRemoveTarget] = useState<SettingsGatewayItem | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [optimisticEnabled, setOptimisticEnabled] = useState<Record<string, boolean>>({});
  const [reconnectingIds, setReconnectingIds] = useState<Record<string, boolean>>({});
  const [otpStepBack, setOtpStepBack] = useState<{ title: string; onBack: () => void } | null>(null);
  const [subModalBack, setSubModalBack] = useState<{ title: string; onBack: () => void; rightAction?: React.ReactNode } | null>(null);
  const [manageRenameAction, setManageRenameAction] = useState<React.ReactNode>(null);
  const [relayBindAction, setRelayBindAction] = useState<React.ReactNode>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const openedAddFromChoicesRef = useRef<boolean>(false);
  const pendingRelayBindAfterAuthRef = useRef<PendingRelayAfterAuth>(null);

  const setSubpage = React.useCallback((next: GatewaySubpage): void => {
    setNavDir(next ? 'push' : 'pop');
    if (next !== null) {
      setAddChoiceOpen(false);
    }
    setSubpageState(next);
  }, []);

  useEffect(() => {
    if (!cloudSignedIn && subpage?.kind === 'add-relay') setSubpage(null);
    if ((!isMobileShell && !cloudSignedIn) || subpage !== null) {
      setAddChoiceOpen(false);
    }
  }, [cloudSignedIn, subpage, setSubpage, isMobileShell]);

  useEffect(() => {
    if (reauthTarget) {
      setReauthUser(reauthTarget.username || '');
      setReauthPass('');
      setShowReauthPass(false);
      setReauthError(null);
    }
  }, [reauthTarget]);

  useEffect(() => {
    setRemoveError(null);
  }, [removeTarget]);

  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof el.closest !== 'function') return;
    const scroller = el.closest('.overflow-y-auto, .m-settings-page__scroll') as HTMLElement | null;
    if (scroller) scroller.scrollTop = 0;
  }, [subpage]);

  const unifiedGateways = useMemo(
    () => buildUnifiedGateways(snapshot.gateways ?? [], relayAccount?.instances ?? []),
    [snapshot.gateways, relayAccount?.instances],
  );

  const onlineRelayCount = useMemo(
    () => (relayAccount?.instances ?? []).filter((inst) => inst.online).length,
    [relayAccount?.instances],
  );
  const relayBoundInstances = useMemo(
    () => (relayAccount?.instances ?? []).filter((inst) => (typeof inst.hasRelay === 'boolean' ? inst.hasRelay : Boolean(inst.gwPubKeyHex))),
    [relayAccount?.instances],
  );
  const admittedRelayIds = useMemo(
    () => relayBoundInstances.filter((inst) => inst.relayEnabled !== false).map((inst) => inst.instanceId),
    [relayBoundInstances],
  );
  const admittedRelayCount = admittedRelayIds.length;
  const maxRelayGateways = relayAccount?.maxRelayGateways ?? 2;
  const isRelayQuotaFull = maxRelayGateways > 0 && admittedRelayCount >= maxRelayGateways;

  const lastFocusSeqRef = useRef<number>(0);
  const openManageSubpage = React.useCallback((item: SettingsGatewayItem): void => {
    const cleanUrl = item.url?.trim().replace(/\/+$/, '');
    setSubpage({ kind: 'manage', gatewayId: item.id, ...(item.installId ? { installId: item.installId } : {}), ...(cleanUrl ? { url: cleanUrl } : {}) });
  }, [setSubpage]);

  useEffect(() => {
    if (!focusRequest || focusRequest.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = focusRequest.seq;
    if (focusRequest.anchorId === 'cloud-account') {
      setSubpage(null);
      return;
    }
    if (focusRequest.anchorId === 'gateway-relay-access') {
      const target = focusRequest.gatewayId ? unifiedGateways.find((g) => g.id === focusRequest.gatewayId) : undefined;
      setSubpage({ kind: 'relay-access', ...(target?.relayInstanceId ? { targetInstanceId: target.relayInstanceId } : {}) });
      return;
    }
    if (unifiedGateways.length > 0) {
      const target =
        (focusRequest.gatewayId ? unifiedGateways.find((g) => g.id === focusRequest.gatewayId) : undefined) ??
        (focusRequest.anchorId === 'gateway-plugin-update'
          ? unifiedGateways.find((g) => g.pluginUpdate?.updateAvailable) ??
            unifiedGateways.find((g) => g.pluginUpdate?.installed)
          : undefined) ??
        unifiedGateways[0];
      if (!target) return;
      if (focusRequest.anchorId === 'gateway-password' || focusRequest.anchorId === 'gateway-username') {
        setReauthTarget(target);
      } else if (focusRequest.anchorId === 'gateway-url' || focusRequest.anchorId === 'gateway-plugin-update') {
        openManageSubpage(target);
      }
    }
  }, [focusRequest, unifiedGateways, setSubpage, openManageSubpage]);

  const returnToChoices = React.useCallback(() => {
    setSubpage(null);
    setAddChoiceOpen(true);
  }, [setSubpage]);

  const nestedNavCallbackRef = React.useRef(mobileShell?.onNestedNavChange);
  nestedNavCallbackRef.current = mobileShell?.onNestedNavChange;
  const headerActionCallbackRef = React.useRef(mobileShell?.onHeaderActionChange);
  headerActionCallbackRef.current = mobileShell?.onHeaderActionChange;

  useEffect(() => {
    const notifyHeader = headerActionCallbackRef.current;
    if (!notifyHeader) return;
    if (isMobileShell && !subpage && !addChoiceOpen && !reauthTarget && !removeTarget && cloudSignedIn) {
      notifyHeader(
        <Button
          density="mobile"
          type="button"
          variant="ghost"
          size="icon-sm"
          className="hf-press"
          aria-label={t('settings.gatewaySubpageDevices')}
          data-testid="gateway-open-devices-btn"
          onClick={() => setSubpage({ kind: 'devices' })}
        >
          <Smartphone size={18} aria-hidden="true" />
        </Button>,
      );
      return;
    }
    notifyHeader(null);
  }, [isMobileShell, subpage, addChoiceOpen, reauthTarget, removeTarget, cloudSignedIn, setSubpage]);

  useEffect(() => {
    const notify = nestedNavCallbackRef.current;
    if (!notify) return;
    if (addChoiceOpen) {
      notify({ title: t('settings.gatewayMobileAdd'), onBack: () => setAddChoiceOpen(false) });
      return;
    }
    if (reauthTarget) {
      notify({
        title: t('settings.gatewayCredentialsDialogTitle', { name: reauthTarget.name }),
        onBack: () => {
          if (!reauthSubmitting) setReauthTarget(null);
        },
      });
      return;
    }
    if (removeTarget) {
      notify({
        title: removeTarget.name,
        onBack: () => {
          if (!removing) setRemoveTarget(null);
        },
      });
      return;
    }
    if (subModalBack) {
      notify(subModalBack);
      return;
    }
    if (subpage?.kind === 'cloud-auth' && otpStepBack) {
      notify(otpStepBack);
      return;
    }
    if (!subpage) {
      notify(null);
      return;
    }
    let title = t('settings.gatewayManageBtn');
    let rightAction: React.ReactNode = undefined;
    if (subpage.kind === 'manage') {
      const target =
        unifiedGateways.find((item) => item.id === subpage.gatewayId) ??
        (subpage.installId ? unifiedGateways.find((item) => item.installId === subpage.installId) : undefined) ??
        (subpage.url ? unifiedGateways.find((item) => item.url?.trim().replace(/\/+$/, '') === subpage.url || item.endpoints?.some((ep) => ep.url.trim().replace(/\/+$/, '') === subpage.url)) : undefined);
      title = isMobileShell ? t('settings.gatewayMobileDetailTitle') : target?.name || t('settings.gatewayManageBtn');
      if (isMobileShell && manageRenameAction) {
        rightAction = manageRenameAction;
      }
    } else if (subpage.kind === 'add-direct') {
      title = t('settings.gatewaySubpageAddDirect');
    } else if (subpage.kind === 'add-relay') {
      title = isMobileShell ? t('settings.gatewayMobileCloud') : t('settings.gatewaySubpageAddRelay');
      if (isMobileShell && relayBindAction) {
        rightAction = relayBindAction;
      }
    } else if (subpage.kind === 'devices') {
      title = t('settings.gatewaySubpageDevices');
    } else if (subpage.kind === 'relay-access') {
      title = t('settings.gatewayRelayAccessTitle');
    } else if (subpage.kind === 'cloud-auth') {
      title = t('settings.gatewayCloudPitchTitle');
    }
    if (isMobileShell && openedAddFromChoicesRef.current && (subpage.kind === 'add-relay' || subpage.kind === 'add-direct')) {
      notify({ title, onBack: returnToChoices, ...(rightAction ? { rightAction } : {}) });
      return;
    }
    notify({ title, onBack: () => setSubpage(null), ...(rightAction ? { rightAction } : {}) });
  }, [
    subpage,
    cloudSignedIn,
    returnToChoices,
    unifiedGateways,
    isMobileShell,
    addChoiceOpen,
    reauthTarget,
    reauthSubmitting,
    removeTarget,
    removing,
    otpStepBack,
    subModalBack,
    manageRenameAction,
    relayBindAction,
    setSubpage,
  ]);

  useEffect(() => {
    return () => {
      nestedNavCallbackRef.current?.(null);
      headerActionCallbackRef.current?.(null);
    };
  }, []);

  const canRemoveItem = (item: SettingsGatewayItem): boolean => {
    if (item.hasRelay || item.routeKind === 'relay') {
      return Boolean(item.relayInstanceId || item.id.startsWith('relay_'));
    }
    return true;
  };

  const handleOpenAdd = (): void => {
    if (isMobileShell || cloudSignedIn) {
      setAddChoiceOpen(true);
    } else {
      setSubpage({ kind: 'add-direct' });
    }
  };

  const handleSubmitReauth = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!reauthTarget || reauthSubmitting) return;
    setReauthSubmitting(true);
    setReauthError(null);
    try {
      const targetId = reauthTarget.id;
      const creds = { username: reauthUser.trim(), password: reauthPass };
      if (actions.onReauthGateway) {
        const isPausedRelayOnly = Boolean(
          reauthTarget.hasRelay &&
            reauthTarget.relayEnabled === false &&
            !(reauthTarget.endpoints ?? []).some((ep) => ep.enabled !== false) &&
            (!reauthTarget.url ||
              reauthTarget.url.includes('.relay.hermes.internal') ||
              reauthTarget.url.includes('.relay.internal')),
        );
        const res = await actions.onReauthGateway(
          targetId,
          creds,
          isPausedRelayOnly ? { saveOfflineOnly: true } : undefined,
        );
        if (!res.ok) {
          setReauthError(res.message || t('settings.gatewayStatusAuthError'));
          return;
        }
      } else if (actions.onUpdateGateway) {
        const res = await actions.onUpdateGateway(targetId, {
          name: reauthTarget.name,
          url: reauthTarget.url,
          username: creds.username,
          password: creds.password,
          profileName: reauthTarget.profileName || 'default',
        });
        if (!res.ok) {
          setReauthError(res.message || t('settings.gatewayStatusAuthError'));
          return;
        }
        await actions.onConnectGatewayInstance?.(targetId);
      }
      setReauthTarget(null);
    } catch (err) {
      setReauthError(err instanceof Error ? err.message : t('settings.gatewayStatusAuthError'));
    } finally {
      setReauthSubmitting(false);
    }
  };

  const handleConfirmRemove = async (): Promise<void> => {
    if (!removeTarget || removing) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const cloudId =
        removeTarget.relayInstanceId ||
        (removeTarget.id.startsWith('relay_')
          ? removeTarget.id.slice('relay_'.length)
          : undefined);
      let res: { ok: boolean; message?: string } | undefined;
      if (
        (removeTarget.hasRelay || removeTarget.routeKind === 'relay') &&
        cloudId &&
        actions.onRelayUnbindInstance
      ) {
        res = await actions.onRelayUnbindInstance(cloudId);
      } else {
        res = await actions.onRemoveGateway?.(removeTarget.id);
      }
      if (res && !res.ok) {
        setRemoveError(res.message || t('settings.loadFailed'));
        return;
      }
      if (subpage?.kind === 'manage' && subpage.gatewayId === removeTarget.id) {
        setSubpage(null);
      }
      setRemoveTarget(null);
    } finally {
      setRemoving(false);
    }
  };

  const handleToggleEnabled = async (item: SettingsGatewayItem, checked: boolean): Promise<void> => {
    if (!actions.onToggleGatewayEnabled || Object.prototype.hasOwnProperty.call(optimisticEnabled, item.id) || item.status === 'connecting') {
      return;
    }
    setOptimisticEnabled((prev) => ({ ...prev, [item.id]: checked }));
    try {
      await actions.onToggleGatewayEnabled(item.id, checked);
    } finally {
      setOptimisticEnabled((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, item.id)) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleReconnect = async (gatewayId: string): Promise<void> => {
    if (!actions.onConnectGatewayInstance || reconnectingIds[gatewayId]) return;
    setReconnectingIds((prev) => ({ ...prev, [gatewayId]: true }));
    try {
      await actions.onConnectGatewayInstance(gatewayId);
    } finally {
      setReconnectingIds((prev) => {
        if (!prev[gatewayId]) return prev;
        const next = { ...prev };
        delete next[gatewayId];
        return next;
      });
    }
  };

  const applyRelayAccessUpdate = async (ids: readonly string[]): Promise<{ ok: boolean; message?: string }> => {
    if (!actions.onRelayUpdateGatewayAccess) return { ok: false, message: t('settings.loadFailed') };
    const nextSet = new Set(ids);
    const pausedHybrid = unifiedGateways.filter((g) => g.relayInstanceId && admittedRelayIds.includes(g.relayInstanceId) && !nextSet.has(g.relayInstanceId) && g.routePolicy === 'relay-only' && (g.endpoints ?? []).some((ep) => ep.enabled !== false));
    // Downgrade paused hybrid relay-only gateways BEFORE updating Relay access so re-sync routes directly.
    for (const gw of pausedHybrid) {
      const dr = actions.onUpdateGateway
        ? await actions.onUpdateGateway(gw.id, { name: gw.name, url: gw.url, username: gw.username ?? '', password: '', profileName: gw.profileName || 'default', enabled: gw.enabled, installId: gw.installId, endpoints: gw.endpoints, routePolicy: 'auto' })
        : gw.relayInstanceId && actions.onRelayUpdateInstanceRoutes
          ? await actions.onRelayUpdateInstanceRoutes(gw.relayInstanceId, gw.endpoints ?? [], 'auto')
          : null;
      if (dr && !dr.ok) actions.onNotify(dr.message || t('settings.saveFailed'));
    }
    return actions.onRelayUpdateGatewayAccess(ids);
  };
  const handleToggleGatewayRelayAccess = async (item: SettingsGatewayItem, nextEnabled: boolean): Promise<void> => {
    const instId = item.relayInstanceId || (item.id.startsWith('relay_') ? item.id.slice(6) : '');
    if (!instId || !actions.onRelayUpdateGatewayAccess) return;
    const nextIds = new Set(admittedRelayIds);
    if (nextEnabled) {
      if (!nextIds.has(instId) && nextIds.size >= maxRelayGateways) {
        setSubpage({ kind: 'relay-access', targetInstanceId: instId });
        return;
      }
      nextIds.add(instId);
    } else {
      nextIds.delete(instId);
    }
    await applyRelayAccessUpdate(Array.from(nextIds));
  };

  let body: React.ReactNode = null;
  if (subpage?.kind === 'cloud-auth') {
    body = (
      <div
        key="subpage-cloud-auth"
        className="hf-nav-push mx-auto flex w-full max-w-md flex-col gap-4 pb-6"
        data-testid="gateway-cloud-auth-subpage"
      >
        <OnboardingCloudAuthStep
          snapshot={snapshot}
          actions={actions}
          isMobile={isMobileShell}
          hideBackButton={isMobileShell}
          embeddedInSettings
          onStepBackChange={setOtpStepBack}
          backLabel={t('settings.gatewayBackToList')}
          onBack={() => {
            pendingRelayBindAfterAuthRef.current = null;
            setSubpage(null);
          }}
          onAuthenticated={() => {
            const pending = pendingRelayBindAfterAuthRef.current;
            pendingRelayBindAfterAuthRef.current = null;
            if (pending?.kind === 'direct-install') {
              setSubpage({
                kind: 'manage',
                gatewayId: pending.gatewayId,
                ...(pending.installId ? { installId: pending.installId } : {}),
                ...(pending.url ? { url: pending.url } : {}),
                autoOpenDirectInstall: true,
              });
              return;
            }
            if (pending?.kind === 'add-relay') {
              setSubpage({ kind: 'add-relay' });
              return;
            }
            setSubpage(null);
          }}
        />
      </div>
    );
  } else if (subpage?.kind === 'add-relay') {
    body = (
      <div key="subpage-add-relay" className="hf-nav-push flex flex-col gap-4 pb-6" data-testid="gateway-relay-subpage">
        {isMobileShell ? null : (
          <div className="flex items-center justify-between gap-2">
            <Button
              density={density}
              type="button"
              variant="ghost"
              size="sm"
              className="hf-press sm:-ml-2"
              onClick={() => setSubpage(null)}
              data-testid="gateway-subpage-back-btn"
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>{t('settings.gatewayBackToList')}</span>
            </Button>
            <span className="text-aux font-medium text-muted-foreground">
              {t('settings.gatewaySubpageAddRelay')}
            </span>
          </div>
        )}
        <OnboardingPluginWizardStep
          isMobile={isMobileShell}
          snapshot={snapshot}
          actions={actions}
          hideSkipButton
          onHeaderActionChange={isMobileShell ? setRelayBindAction : undefined}
          onSkip={() => setSubpage(null)}
          onSelectGatewayForLogin={(gatewayId) => {
            const instanceId = gatewayId.replace(/^relay_/, '');
            const matched = unifiedGateways.find(item => item.relayInstanceId === instanceId)
              ?? unifiedGateways.find(item => item.id === gatewayId);
            setSubpage(null);
            if (matched) {
              setReauthTarget(matched);
            }
          }}
        />
      </div>
    );
  } else if (subpage?.kind === 'add-direct') {
    body = (
      <div key="subpage-add-direct" className="hf-nav-push">
        <GatewayDirectSubpage
          hideBackHeader={isMobileShell}
          onBack={() => setSubpageState(current => current === subpage ? null : current)}
          onTestConnection={actions.onTestGatewayInstance}
          onSubmit={async (nextDraft) => {
            if (!actions.onAddGateway) {
              return { ok: false, message: t('settings.loadFailed') };
            }
            return actions.onAddGateway(nextDraft);
          }}
        />
      </div>
    );
  } else if (subpage?.kind === 'devices' && relayAccount) {
    body = (
      <div key="subpage-devices" className="hf-nav-push">
        <GatewayDevicesSubpage
          relayAccount={relayAccount}
          hideBackHeader={isMobileShell}
          mobileSheet={isMobileShell}
          onBack={() => setSubpage(null)}
          onRefreshDevices={actions.onRelayRefreshInstances}
          onDisconnectDevice={actions.onRelayDisconnectDevice}
          onRevokeDevice={async (deviceId) => {
            if (!actions.onRelayRevokeDevice) {
              return { ok: false, message: t('settings.loadFailed') };
            }
            return actions.onRelayRevokeDevice(deviceId);
          }}
        />
      </div>
    );
  } else if (subpage?.kind === 'relay-access' && relayAccount) {
    body = (
      <div key="subpage-relay-access" className="hf-nav-push">
        <GatewayRelayAccessSubpage
          relayAccount={relayAccount}
          gateways={unifiedGateways}
          targetInstanceId={subpage.targetInstanceId}
          hideBackHeader={isMobileShell}
          mobileSheet={isMobileShell}
          onBack={() => setSubpage(null)}
          onSave={async (ids) => {
            const res = await applyRelayAccessUpdate(ids);
            if (res.ok) actions.onNotify(t('settings.gatewayRelayAccessSavedToast'));
            return res;
          }}
        />
      </div>
    );
  } else if (subpage?.kind === 'manage') {
    const manageTarget =
      unifiedGateways.find((item) => item.id === subpage.gatewayId) ??
      (subpage.installId ? unifiedGateways.find((item) => item.installId === subpage.installId) : undefined) ??
      (subpage.url ? unifiedGateways.find((item) => item.url?.trim().replace(/\/+$/, '') === subpage.url || item.endpoints?.some((ep) => ep.url.trim().replace(/\/+$/, '') === subpage.url)) : undefined);
    if (manageTarget) {
      body = (
        <div key="subpage-manage" className="hf-nav-push">
          <GatewayManageSubpage
            gateway={manageTarget}
            cloudSignedIn={cloudSignedIn}
            canRemove={canRemoveItem(manageTarget)}
            showDefaultOption={unifiedGateways.length > 1}
            hideBackHeader={isMobileShell}
            mobileSheet={isMobileShell}
            relayBusy={Boolean(relayAccount?.busy)}
            onSubModalBackChange={setSubModalBack}
            onRenameActionChange={isMobileShell ? setManageRenameAction : undefined}
            onBack={() => setSubpage(null)}
            manualInstall={cloudSignedIn ? (
              <OnboardingPluginWizardStep
                snapshot={snapshot}
                actions={actions}
                isMobile={isMobileShell}
                inlineGateway={manageTarget}
                hideSkipButton
                onSkip={() => setSubpage(null)}
                onSelectGatewayForLogin={() => setReauthTarget(manageTarget)}
              />
            ) : undefined}
            autoOpenDirectInstall={Boolean(subpage.autoOpenDirectInstall)}
            admittedRelayCount={admittedRelayCount}
            maxRelayGateways={maxRelayGateways}
            onToggleRelayAccess={actions.onRelayUpdateGatewayAccess ? (next) => void handleToggleGatewayRelayAccess(manageTarget, next) : undefined}
            onOpenRelayAccess={() => setSubpage({ kind: 'relay-access', targetInstanceId: manageTarget.relayInstanceId })}
            onDirectInstallAutoOpened={() => {
              setSubpageState((current) =>
                current?.kind === 'manage' && current.autoOpenDirectInstall
                  ? { ...current, autoOpenDirectInstall: false }
                  : current,
              );
            }}
            onBindRelay={() => {
              openedAddFromChoicesRef.current = false;
              pendingRelayBindAfterAuthRef.current = null;
              setSubpage({ kind: 'add-relay' });
            }}
            onOpenCloudLogin={() => {
              openedAddFromChoicesRef.current = false;
              pendingRelayBindAfterAuthRef.current = {
                kind: 'direct-install',
                gatewayId: manageTarget.id,
                ...(manageTarget.installId ? { installId: manageTarget.installId } : {}),
                ...(manageTarget.url ? { url: manageTarget.url.trim().replace(/\/+$/, '') } : {}),
              };
              setSubpage({ kind: 'cloud-auth' });
            }}
            onOpenCredentials={() => setReauthTarget(manageTarget)}
            onOpenRemoveConfirm={() => setRemoveTarget(manageTarget)}
            actions={actions}
          />
        </div>
      );
    }
  }

  if (!body) {
    const safeUrl = draft.url ?? '';
    const wsScheme = detectWebsocketScheme(safeUrl);
    const staleTest = isGatewayTestStale(testedDraft, draft);
    const testResult = !staleTest ? gw?.test : undefined;
    const gwStatus = gw?.status ?? 'disconnected';
    const gwLatency = gw?.latencyMs ?? 0;
    const canShowAddBtn = Boolean(actions.onAddGateway || cloudSignedIn);

    body = (
      <div key="gateway-root-view" className={cn(settingsStack(density), navDir === 'pop' && 'hf-nav-pop')}>
        <SettingSection anchorId="cloud-account" className={settingSectionGap(density)}>
          <SettingsSectionHeading density={density} title={t('settings.cloudAccountHeading')} />
          <GatewayCloudAccountCard
            relayAccount={relayAccount}
            syncedGatewayCount={unifiedGateways.length}
            onlineRelayCount={onlineRelayCount}
            relayGatewayCount={relayBoundInstances.length}
            admittedRelayCount={admittedRelayCount}
            maxRelayGateways={maxRelayGateways}
            mobileSheet={isMobileShell}
            hideMobileDevicesButton={Boolean(mobileShell?.onHeaderActionChange)}
            onOpenCloudLogin={() => setSubpage({ kind: 'cloud-auth' })}
            onRefresh={() => actions.onRelayRefreshInstances?.()}
            onOpenDevices={() => setSubpage({ kind: 'devices' })}
            onOpenRelayAccess={() => setSubpage({ kind: 'relay-access' })}
            onLogout={() => actions.onRelayLogout?.()}
          />
        </SettingSection>

        <SettingSection className={settingSectionGap(density)}>
          <SettingsSectionHeading
            density={density}
            title={t('settings.gatewaySavedListTitle')}
            meta={unifiedGateways.length > 0 ? (
              <span data-testid="gateway-list-count" className="text-aux tabular-nums">{unifiedGateways.length}</span>
            ) : safeUrl.trim() ? (
              <>
                <Badge variant={gwStatus === 'connected' ? 'default' : gwStatus === 'auth_error' ? 'destructive' : 'secondary'}>
                  {gwStatus === 'connected'
                    ? t('settings.gatewayConnected')
                    : gwStatus === 'connecting'
                      ? t('settings.gatewayConnecting')
                      : gwStatus === 'auth_error'
                        ? t('settings.gatewayStatusAuthError')
                        : t('settings.gatewayDisconnected')}
                </Badge>
                {gwStatus === 'connected' && gwLatency > 0 ? (
                  <span className="font-code text-caption tabular-nums text-muted-foreground">
                    {gwLatency}ms
                  </span>
                ) : null}
              </>
            ) : null}
            action={canShowAddBtn ? (
              <Button
                density={density}
                type="button"
                variant="outline"
                size={isMobileShell ? 'sm' : 'xs'}
                className="hf-press"
                onClick={handleOpenAdd}
                data-testid="gateway-add-btn"
              >
                <Plus size={14} aria-hidden="true" />
                <span>{t('settings.gatewayAddBtn')}</span>
              </Button>
            ) : null}
          />

          {unifiedGateways.length > 0 && isMobileShell ? (
            <MobileGatewayListCard
              gateways={unifiedGateways}
              optimisticEnabled={optimisticEnabled}
              canToggleEnabled={Boolean(actions.onToggleGatewayEnabled)}
              onSelectGateway={(gatewayId) => {
                const target = unifiedGateways.find((g) => g.id === gatewayId);
                if (target) openManageSubpage(target);
                else setSubpage({ kind: 'manage', gatewayId });
              }}
              onToggleEnabled={(item, checked) => void handleToggleEnabled(item, checked)}
              gatewayFeedback={gatewayFeedback}
              renderRecoveryAction={(item, isEnabled) => {
                if (!isEnabled) return null;
                const isReconnecting = Boolean(reconnectingIds[item.id]);
                if (item.status === 'auth_error') {
                  if (isRelayQuotaExceededError(item.error)) {
                    return (
                      <Button
                        density="mobile"
                        type="button"
                        variant="outline"
                        size="sm"
                        className="hf-press"
                        disabled={isReconnecting}
                        aria-busy={isReconnecting || undefined}
                        onClick={() => void handleReconnect(item.id)}
                        data-testid={`gateway-connect-btn-${item.id}`}
                      >
                        {isReconnecting ? t('settings.gatewayConnecting') : t('settings.gatewayReconnectBtn')}
                      </Button>
                    );
                  }
                  if (isRelayDeviceIdentityError(item.error) && actions.onRelayReauthorizeDevice) {
                    return (
                      <Button
                        density="mobile"
                        type="button"
                        variant="outline"
                        size="sm"
                        className="hf-press"
                        disabled={Boolean(relayAccount?.busy)}
                        onClick={() => void actions.onRelayReauthorizeDevice?.()}
                        data-testid="relay-reauthorize-device-btn"
                      >
                        <KeyRound size={14} aria-hidden="true" />
                        <span>
                          {relayAccount?.busy
                            ? t('settings.cloudDeviceReauthorizingBtn')
                            : t('settings.cloudDeviceReauthorizeBtn')}
                        </span>
                      </Button>
                    );
                  }
                  return (
                    <Button
                      density="mobile"
                      type="button"
                      variant="outline"
                      size="sm"
                      className="hf-press"
                      onClick={() => setReauthTarget(item)}
                      data-testid={`gateway-reauth-btn-${item.id}`}
                    >
                      <KeyRound size={14} aria-hidden="true" />
                      <span>{t('settings.gatewayEnterCredentials')}</span>
                    </Button>
                  );
                }
                if (item.status === 'offline') {
                  if (item.hasRelay && item.relayEnabled === false) {
                    return !isRelayQuotaFull && actions.onRelayUpdateGatewayAccess ? (
                      <Button density="mobile" type="button" variant="outline" size="sm" className="hf-press" onClick={() => void handleToggleGatewayRelayAccess(item, true)} data-testid={`gateway-enable-relay-btn-${item.id}`}>
                        {t('settings.gatewayEnableRelayAccessBtn')}
                      </Button>
                    ) : (
                      <Button density="mobile" type="button" variant="outline" size="sm" className="hf-press" onClick={() => setSubpage({ kind: 'relay-access', targetInstanceId: item.relayInstanceId })} data-testid={`gateway-switch-relay-btn-${item.id}`}>
                        {t('settings.gatewaySwitchRelayAccessBtn')}
                      </Button>
                    );
                  }
                  return (
                    <Button
                      density="mobile"
                      type="button"
                      variant="outline"
                      size="sm"
                      className="hf-press"
                      disabled={isReconnecting}
                      aria-busy={isReconnecting || undefined}
                      onClick={() => void handleReconnect(item.id)}
                      data-testid={`gateway-connect-btn-${item.id}`}
                    >
                      {isReconnecting ? t('settings.gatewayConnecting') : t('settings.gatewayReconnectBtn')}
                    </Button>
                  );
                }
                return null;
              }}
            />
          ) : unifiedGateways.length > 0 ? (
            <div className={cn('hf-gw-list flex flex-col', settingRowsGap(density) ?? 'gap-4')} data-testid="gateway-list">
              {unifiedGateways.map((item) => {
                const hasOptimistic = Object.prototype.hasOwnProperty.call(optimisticEnabled, item.id);
                const isToggling = hasOptimistic;
                const isEnabled = hasOptimistic ? Boolean(optimisticEnabled[item.id]) : item.enabled !== false;
                const isReconnecting = Boolean(reconnectingIds[item.id]);
                const activeRoute = resolveActiveRouteDisplay(item);
                const showDefaultBadge = unifiedGateways.length > 1 && Boolean(item.isDefault);
                const switchDisabled = !actions.onToggleGatewayEnabled || isToggling || item.status === 'connecting';
                const statusTextClass = !isEnabled
                  ? 'text-muted-foreground'
                  : item.status === 'connected'
                    ? 'font-medium text-success'
                    : item.status === 'auth_error'
                      ? 'font-medium text-destructive'
                      : item.status === 'connecting'
                        ? 'font-medium text-warning'
                        : 'text-muted-foreground';

                const renderRecoveryAction = (compact: boolean): React.ReactNode => {
                  if (!isEnabled) return null;
                  if (item.status === 'auth_error') {
                    if (isRelayQuotaExceededError(item.error)) {
                      return (
                        <Button
                          density={density}
                          type="button"
                          variant="outline"
                          size="xs"
                          className={compact ? 'hf-press' : 'hf-press shrink-0'}
                          disabled={isReconnecting}
                          aria-busy={isReconnecting || undefined}
                          onClick={() => void handleReconnect(item.id)}
                          data-testid={`gateway-connect-btn-${item.id}`}
                        >
                          {isReconnecting ? t('settings.gatewayConnecting') : t('settings.gatewayReconnectBtn')}
                        </Button>
                      );
                    }
                    if (isRelayDeviceIdentityError(item.error) && actions.onRelayReauthorizeDevice) {
                      return (
                        <Button
                          density={density}
                          type="button"
                          variant="outline"
                          size="xs"
                          className={compact ? 'hf-press' : 'hf-press shrink-0'}
                          disabled={Boolean(relayAccount?.busy)}
                          onClick={() => void actions.onRelayReauthorizeDevice?.()}
                          data-testid="relay-reauthorize-device-btn"
                        >
                          <KeyRound size={12} aria-hidden="true" />
                          <span>
                            {relayAccount?.busy
                              ? t('settings.cloudDeviceReauthorizingBtn')
                              : t('settings.cloudDeviceReauthorizeBtn')}
                          </span>
                        </Button>
                      );
                    }
                    return (
                      <Button
                        density={density}
                        type="button"
                        variant="outline"
                        size="xs"
                        className={compact ? 'hf-press' : 'hf-press shrink-0'}
                        onClick={() => setReauthTarget(item)}
                        data-testid={`gateway-reauth-btn-${item.id}`}
                      >
                        <KeyRound size={12} aria-hidden="true" />
                        <span>{t('settings.gatewayEnterCredentials')}</span>
                      </Button>
                    );
                  }
                  if (item.status === 'offline') {
                    if (item.hasRelay && item.relayEnabled === false) {
                      return !isRelayQuotaFull && actions.onRelayUpdateGatewayAccess ? (
                        <Button density={density} type="button" variant="outline" size="xs" className={compact ? 'hf-press' : 'hf-press shrink-0'} onClick={() => void handleToggleGatewayRelayAccess(item, true)} data-testid={`gateway-enable-relay-btn-${item.id}`}>
                          {t('settings.gatewayEnableRelayAccessBtn')}
                        </Button>
                      ) : (
                        <Button density={density} type="button" variant="outline" size="xs" className={compact ? 'hf-press' : 'hf-press shrink-0'} onClick={() => setSubpage({ kind: 'relay-access', targetInstanceId: item.relayInstanceId })} data-testid={`gateway-switch-relay-btn-${item.id}`}>
                          {t('settings.gatewaySwitchRelayAccessBtn')}
                        </Button>
                      );
                    }
                    return (
                      <Button
                        density={density}
                        type="button"
                        variant="outline"
                        size="xs"
                        className={compact ? 'hf-press' : 'hf-press shrink-0'}
                        disabled={isReconnecting}
                        aria-busy={isReconnecting || undefined}
                        onClick={() => void handleReconnect(item.id)}
                        data-testid={`gateway-connect-btn-${item.id}`}
                      >
                        {isReconnecting ? t('settings.gatewayConnecting') : t('settings.gatewayReconnectBtn')}
                      </Button>
                    );
                  }
                  return null;
                };

                return (
                  <Surface
                    key={item.id}
                    level="flat"
                    padding="none"
                    bordered={false}
                    specular={false}
                    className={cn('hf-gw-row-shell', !isEnabled && 'opacity-65')}
                    data-gateway-id={item.id}
                    data-testid={`gateway-item-${item.id}`}
                  >
                    <div className="hf-gw-row">
                      <button
                        type="button"
                        className="hf-gw-row-body hf-press rounded-panel hover:bg-card-hover"
                        data-testid={isMobileShell ? `gateway-manage-btn-${item.id}` : `gateway-row-body-${item.id}`}
                        onClick={() => openManageSubpage(item)}
                      >
                        <GatewayRouteSquircle
                          iconKind={activeRoute.iconKind}
                          status={item.status}
                          isEnabled={isEnabled}
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-body font-semibold text-foreground">
                              {item.name}
                            </span>
                            {showDefaultBadge ? (
                              <span
                                data-testid={`gateway-default-badge-${item.id}`}
                                className="shrink-0 text-micro text-muted-foreground"
                              >
                                · {t('settings.gatewayDefaultBadge')}
                              </span>
                            ) : null}
                          </div>

                          <div className={cn('flex min-w-0 flex-wrap items-center gap-y-1 font-ui text-aux text-muted-foreground', isMobileShell ? 'gap-x-1' : 'gap-x-2')}>
                            <span className={cn('shrink-0', statusTextClass)}>{statusLabel(item)}</span>
                            {item.status === 'connected' && isEnabled ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  className="truncate text-secondary-foreground"
                                  data-testid={`gateway-active-route-${item.id}`}
                                >
                                  {activeRoute.label}
                                </span>
                                {typeof item.latencyMs === 'number' && item.latencyMs > 0 ? (
                                  <span className="inline-flex shrink-0 items-center gap-1 font-code tabular-nums">
                                    <span aria-hidden="true">·</span>
                                    {item.latencyMs}ms
                                  </span>
                                ) : null}
                              </>
                            ) : null}
                          </div>

                          {isEnabled && !item.handshakeRejection && item.error && (item.status === 'offline' || item.status === 'auth_error') ? (
                            <span
                              className={cn(
                                'truncate text-micro',
                                item.status === 'auth_error' ? 'text-destructive' : 'text-muted-foreground',
                              )}
                            >
                              {gatewayFeedback(item.error)}
                            </span>
                          ) : null}
                        </div>
                        {isMobileShell ? <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                      </button>

                      <div className="hf-gw-actions hf-gw-actions--desktop">
                        {isMobileShell ? null : (
                          <>
                            {item.pluginUpdate?.updateAvailable ? (
                              <Button
                                density={density}
                                type="button"
                                variant="secondary"
                                size="xs"
                                className="hf-press"
                                onClick={() => openManageSubpage(item)}
                                data-testid={`gateway-plugin-list-update-btn-${item.id}`}
                              >
                                {t('settings.pluginUpdateListBtn', {
                                  target: formatPluginVersionOrRef(
                                    item.pluginUpdate.updateTarget ??
                                      item.pluginUpdate.latestVersion ??
                                      item.pluginUpdate.latestSha,
                                    t('settings.pluginUpdateTitle'),
                                  ),
                                })}
                              </Button>
                            ) : null}
                            {renderRecoveryAction(false)}
                            <Button
                              density={density}
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="hf-press"
                              onClick={() => openManageSubpage(item)}
                              data-testid={`gateway-manage-btn-${item.id}`}
                            >
                              <span>{t('settings.gatewayManageBtn')}</span>
                              <ChevronRight size={14} className="text-muted-foreground" aria-hidden="true" />
                            </Button>
                          </>
                        )}
                        <Switch
                          density={density}
                          checked={isEnabled}
                          disabled={switchDisabled}
                          aria-busy={isToggling || undefined}
                          onCheckedChange={(checked) => void handleToggleEnabled(item, checked)}
                          aria-label={`${t('settings.gatewayEnabledLabel')} ${item.name}`}
                          data-testid={`gateway-enable-switch-${item.id}`}
                        />
                      </div>
                    </div>

                    {isEnabled && item.handshakeRejection && (item.status === 'offline' || item.status === 'auth_error') ? (
                      <GatewayHandshakeNotice gatewayId={item.id} decision={item.handshakeRejection} embedded compact className={isMobileShell ? '' : 'mt-2 pl-12 pr-2'} />
                    ) : null}

                    {isMobileShell &&
                    ((isEnabled && (item.status === 'auth_error' || item.status === 'offline')) ||
                      item.pluginUpdate?.updateAvailable) ? (
                      <div className="flex flex-wrap items-center gap-3 pb-2 pl-16 pr-4">
                        {item.pluginUpdate?.updateAvailable ? (
                          <Button
                            density={density}
                            type="button"
                            variant="secondary"
                            size="xs"
                            className="hf-press"
                            onClick={() => openManageSubpage(item)}
                            data-testid={`gateway-plugin-list-update-btn-${item.id}`}
                          >
                            {t('settings.pluginUpdateListBtn', {
                              target: formatPluginVersionOrRef(
                                item.pluginUpdate.updateTarget ??
                                  item.pluginUpdate.latestVersion ??
                                  item.pluginUpdate.latestSha,
                                t('settings.pluginUpdateTitle'),
                              ),
                            })}
                          </Button>
                        ) : null}
                        {renderRecoveryAction(true)}
                      </div>
                    ) : null}
                  </Surface>
                );
              })}
            </div>
          ) : !safeUrl.trim() ? (
            <div
              className={cn(
                'flex flex-col gap-4',
                isMobileShell && 'rounded-panel border border-border-subtle bg-card p-4',
              )}
              data-testid="gateway-empty-list"
            >
              <div className="flex items-start gap-3" data-testid="gateway-empty-hero">
                <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-card badge-tint-cloud">
                  <Monitor size={18} aria-hidden="true" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-body font-semibold text-foreground">
                    {t('settings.gatewayEmptyHeroTitle')}
                  </span>
                  <span className="text-caption text-muted-foreground">
                    {t('settings.gatewayEmptyHeroDesc')}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  density={density}
                  type="button"
                  variant="default"
                  size="sm"
                  className="hf-press"
                  data-testid="gateway-empty-connect-cloud-btn"
                  onClick={() => {
                    openedAddFromChoicesRef.current = false;
                    setSubpage({ kind: cloudSignedIn ? 'add-relay' : 'cloud-auth' });
                  }}
                >
                  <Cloud size={14} aria-hidden="true" />
                  <span>{t(isMobileShell ? 'settings.gatewayMobileCloud' : 'settings.gatewayAddRelayTitle')}</span>
                </Button>
                <Button
                  density={density}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="hf-press"
                  data-testid="gateway-empty-add-direct-btn"
                  onClick={() => {
                    openedAddFromChoicesRef.current = false;
                    setSubpage({ kind: 'add-direct' });
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{t(isMobileShell ? 'settings.gatewayMobileDirect' : 'settings.gatewayAddLocalTitle')}</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3" data-testid="gateway-empty-list">
              <p className="text-aux text-muted-foreground">{t('settings.gatewayEmptyListHint')}</p>
              <SettingInset className={cn('flex flex-col gap-4', isMobileShell && 'rounded-panel border border-border-subtle bg-card p-4')}>
                <SettingField
                  label={t('settings.gatewayUrl')}
                  htmlFor="settings-gateway-url"
                  anchorId="gateway-url"
                >
                  <Input
                    density={density}
                    id="settings-gateway-url"
                    value={draft.url}
                    onChange={(e) => onDraftChange({ ...draft, url: e.target.value })}
                    placeholder={t('settings.gatewayUrlPlaceholder')}
                    className="w-full font-code"
                  />
                </SettingField>
                {wsScheme ? (
                  <div
                    id="settings-gateway-ws-warning"
                    data-testid="gateway-ws-warning"
                    className="flex flex-wrap items-center justify-between gap-2 text-caption text-destructive"
                  >
                    <span>{t('settings.gatewayWsWarning')}</span>
                    <Button
                      density={density}
                      type="button"
                      variant="outline"
                      size="xs"
                      data-testid="gateway-convert-ws-btn"
                      onClick={() =>
                        onDraftChange({
                          ...draft,
                          url: convertWsToHttpUrl(draft.url),
                        })
                      }
                    >
                      {t('settings.gatewayConvertWsBtn', {
                        scheme: wsScheme === 'wss' ? 'https://' : 'http://',
                      })}
                    </Button>
                  </div>
                ) : null}
                <SettingTwoColumn>
                  <SettingField
                    label={t('settings.gatewayUsername')}
                    htmlFor="settings-gateway-username"
                    anchorId="gateway-username"
                  >
                    <Input
                      density={density}
                      id="settings-gateway-username"
                      value={draft.username}
                      onChange={(e) => onDraftChange({ ...draft, username: e.target.value })}
                      placeholder={t('gateway.onboardingOptionalPlaceholder')}
                      className="w-full"
                    />
                  </SettingField>
                  <SettingField
                    label={t('settings.gatewayPassword')}
                    htmlFor="settings-gateway-password"
                    anchorId="gateway-password"
                  >
                    <Input
                      density={density}
                      id="settings-gateway-password"
                      type="password"
                      value={draft.password}
                      onChange={(e) => onDraftChange({ ...draft, password: e.target.value })}
                      placeholder={
                        gw?.hasStoredPassword
                          ? t('settings.gatewayPasswordSaved')
                          : t('gateway.onboardingOptionalPlaceholder')
                      }
                      className="w-full"
                    />
                  </SettingField>
                </SettingTwoColumn>
                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <Button
                    density={density}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-10 sm:h-8"
                    onClick={() => {
                      const normalizedDraft: GatewayDraft = {
                        ...draft,
                        profileName: draft.profileName.trim() || 'default',
                      };
                      onTested(normalizedDraft);
                      actions.onTestGateway(normalizedDraft);
                    }}
                    data-testid="gateway-test-btn"
                  >
                    {t('settings.testConnection')}
                  </Button>
                  <Button
                    density={density}
                    type="button"
                    variant="default"
                    size="sm"
                    className="h-10 sm:h-8"
                    onClick={() =>
                      actions.onConnectGateway({
                        ...draft,
                        profileName: draft.profileName.trim() || 'default',
                      })
                    }
                    data-testid="gateway-connect-btn"
                  >
                    {t('settings.saveAndConnect')}
                  </Button>
                </div>
                {testResult ? (
                  <p
                    className={`text-aux pt-1 ${
                      testResult.ok ? 'text-success' : 'text-destructive'
                    }`}
                  >
                    {gatewayFeedback(testResult.message) ||
                      (testResult.ok ? t('settings.testOk') : t('settings.testFailed'))}
                  </p>
                ) : null}
              </SettingInset>
            </div>
          )}
        </SettingSection>
      </div>
    );
  }

  return (
    <div ref={panelRef} data-gateway-settings={density} className="hf-gw-pane flex flex-col gap-4" data-testid="gateway-settings-panel">
      {isMobileShell && reauthTarget ? null : isMobileShell && addChoiceOpen ? (
        <MobileGatewayAddChoiceView
          onSelectRelay={() => {
            openedAddFromChoicesRef.current = true;
            setAddChoiceOpen(false);
            setSubpage({ kind: cloudSignedIn ? 'add-relay' : 'cloud-auth' });
          }}
          onSelectDirect={() => {
            openedAddFromChoicesRef.current = true;
            setAddChoiceOpen(false);
            setSubpage({ kind: 'add-direct' });
          }}
        />
      ) : body}

      <GatewaySettingsDialogs
        density={density}
        isMobileShell={isMobileShell}
        hasSubpage={Boolean(subpage)}
        addChoiceOpen={addChoiceOpen}
        onAddChoiceOpenChange={setAddChoiceOpen}
        onChooseRelay={() => {
          setAddChoiceOpen(false);
          setSubpage({ kind: 'add-relay' });
        }}
        onChooseDirect={() => {
          setAddChoiceOpen(false);
          setSubpage({ kind: 'add-direct' });
        }}
        reauthTarget={reauthTarget}
        reauthUser={reauthUser}
        reauthPass={reauthPass}
        showReauthPass={showReauthPass}
        reauthSubmitting={reauthSubmitting}
        reauthError={reauthError}
        onReauthClose={() => setReauthTarget(null)}
        onReauthUserChange={setReauthUser}
        onReauthPassChange={setReauthPass}
        onToggleReauthPass={() => setShowReauthPass((prev) => !prev)}
        onSubmitReauth={handleSubmitReauth}
        removeTarget={removeTarget}
        removing={removing}
        removeError={removeError}
        onRemoveClose={() => setRemoveTarget(null)}
        onConfirmRemove={handleConfirmRemove}
      />
    </div>
  );
}
