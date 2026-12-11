import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  KeyRound,
  Monitor,
  Plus,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { convertWsToHttpUrl, detectWebsocketScheme } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../primitives/Dialog.js';
import { Input } from '../primitives/Input.js';
import { Surface } from '../primitives/Surface.js';
import { Switch } from '../primitives/Switch.js';
import {
  OnboardingCloudAuthStep,
  OnboardingPluginWizardStep,
} from '../onboarding/GatewayOnboardingCloudSteps.js';
import { SettingField, SettingInset, SettingSection, SettingTwoColumn } from './SettingRow.js';
import { GatewayCloudAccountCard } from './GatewayCloudAccountCard.js';
import { GatewayDirectSubpage } from './GatewayDirectSubpage.js';
import { GatewayManageSubpage } from './GatewayManageSubpage.js';
import { GatewayDevicesSubpage } from './GatewayDevicesSubpage.js';
import {
  isGatewayTestStale,
  resolveActiveRouteInfo,
  type GatewayDraft,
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
  | { kind: 'manage'; gatewayId: string }
  | { kind: 'devices' }
  | null;

function statusDotClass(status: SettingsGatewayItem['status']): string {
  switch (status) {
    case 'connected':
      return 'bg-success';
    case 'connecting':
      return 'bg-warning animate-pulse';
    case 'auth_error':
      return 'bg-destructive';
    default:
      return 'bg-muted-foreground';
  }
}

function statusLabel(item: SettingsGatewayItem): string {
  if (!item.enabled || item.status === 'disabled') {
    return t('settings.gatewayStatusDisabled');
  }
  switch (item.status) {
    case 'connected':
      return t('settings.gatewayConnected');
    case 'connecting':
      return t('settings.gatewayConnecting');
    case 'auth_error':
      return t('settings.gatewayStatusAuthError');
    default:
      return t('settings.gatewayDisconnected');
  }
}

function resolveActiveRouteDisplay(item: SettingsGatewayItem): { isRelay: boolean; label: string } {
  const info = resolveActiveRouteInfo(item);
  return {
    isRelay: info.isRelay,
    label: info.customLabel ?? t(info.labelKey),
  };
}

function buildUnifiedGateways(
  gateways: readonly SettingsGatewayItem[],
  relayInstances: readonly RelayAccountInstanceView[],
): SettingsGatewayItem[] {
  const list = gateways.map((gw) => ({ ...gw }));
  for (const inst of relayInstances) {
    const matched = list.find(
      (gw) =>
        gw.id === `relay_${inst.instanceId}` ||
        gw.relayInstanceId === inst.instanceId ||
        Boolean(inst.installId && gw.installId === inst.installId),
    );
    if (matched) {
      matched.hasRelay = true;
      matched.relayInstanceId = matched.relayInstanceId ?? inst.instanceId;
      matched.relayOnline = inst.online;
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
      list.push({
        id,
        name: inst.displayName || inst.hostname || inst.instanceId,
        url: '',
        username: '',
        enabled: true,
        status: inst.online ? 'connected' : 'offline',
        routeKind: 'relay',
        hasRelay: true,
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
}: {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  gateway: GatewayFormBinding;
  mobileShell?: {
    onNestedNavChange: (nav: { title: string; onBack: () => void } | null) => void;
  };
}): React.ReactElement {
  const { draft, onDraftChange, testedDraft, onTested } = gateway;
  const gw = snapshot.gateway;
  const relayAccount = snapshot.relayAccount;
  const cloudSignedIn = relayAccount?.status === 'signed_in';
  const isMobileShell = Boolean(mobileShell);

  const [subpage, setSubpage] = useState<GatewaySubpage>(null);
  const [addChoiceOpen, setAddChoiceOpen] = useState(false);

  const [reauthTarget, setReauthTarget] = useState<SettingsGatewayItem | null>(null);
  const [reauthUser, setReauthUser] = useState('');
  const [reauthPass, setReauthPass] = useState('');
  const [reauthSubmitting, setReauthSubmitting] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);

  const [removeTarget, setRemoveTarget] = useState<SettingsGatewayItem | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    if (reauthTarget) {
      setReauthUser(reauthTarget.username || '');
      setReauthPass('');
      setReauthError(null);
    }
  }, [reauthTarget]);

  useEffect(() => {
    setRemoveError(null);
  }, [removeTarget]);

  const unifiedGateways = useMemo(
    () => buildUnifiedGateways(snapshot.gateways ?? [], relayAccount?.instances ?? []),
    [snapshot.gateways, relayAccount?.instances],
  );

  const onlineRelayCount = useMemo(
    () => (relayAccount?.instances ?? []).filter((inst) => inst.online).length,
    [relayAccount?.instances],
  );

  const nestedNavCallbackRef = React.useRef(mobileShell?.onNestedNavChange);
  nestedNavCallbackRef.current = mobileShell?.onNestedNavChange;

  useEffect(() => {
    const notify = nestedNavCallbackRef.current;
    if (!notify) return;
    if (!subpage) {
      notify(null);
      return;
    }
    let title = t('settings.gatewayManageBtn');
    if (subpage.kind === 'manage') {
      const target = unifiedGateways.find((item) => item.id === subpage.gatewayId);
      title = target?.name || t('settings.gatewayManageBtn');
    } else if (subpage.kind === 'add-direct') {
      title = t('settings.gatewaySubpageAddDirect');
    } else if (subpage.kind === 'add-relay') {
      title = t('settings.gatewaySubpageAddRelay');
    } else if (subpage.kind === 'devices') {
      title = t('settings.gatewaySubpageDevices');
    } else if (subpage.kind === 'cloud-auth') {
      title = t('settings.gatewayCloudPitchTitle');
    }
    notify({ title, onBack: () => setSubpage(null) });
  }, [subpage, unifiedGateways, isMobileShell]);

  useEffect(() => {
    return () => {
      nestedNavCallbackRef.current?.(null);
    };
  }, []);

  const canRemoveItem = (item: SettingsGatewayItem): boolean => {
    if (item.hasRelay || item.routeKind === 'relay') {
      return Boolean(item.relayInstanceId || item.id.startsWith('relay_'));
    }
    return true;
  };

  const handleOpenAdd = (): void => {
    if (cloudSignedIn) {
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
        const res = await actions.onReauthGateway(targetId, creds);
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

  let body: React.ReactNode = null;
  if (subpage?.kind === 'cloud-auth') {
    body = (
      <div
        key="subpage-cloud-auth"
        className="mx-auto w-full max-w-md flex flex-col gap-4 pb-6"
        data-testid="gateway-cloud-auth-subpage"
      >
        <OnboardingCloudAuthStep
          snapshot={snapshot}
          actions={actions}
          isMobile={isMobileShell}
          hideBackButton={isMobileShell}
          backLabel={t('settings.gatewayBackToList')}
          onBack={() => setSubpage(null)}
          onAuthenticated={() => setSubpage(null)}
        />
      </div>
    );
  } else if (subpage?.kind === 'add-relay') {
    body = (
      <div key="subpage-add-relay" className="flex flex-col gap-4 pb-6" data-testid="gateway-relay-subpage">
        {isMobileShell ? null : (
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="sm:-ml-2"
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
          snapshot={snapshot}
          actions={actions}
          onSkip={() => setSubpage(null)}
          onSelectGatewayForLogin={(gatewayId) => {
            const matched = unifiedGateways.find(
              (item) => item.id === gatewayId || item.relayInstanceId === gatewayId,
            );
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
      <GatewayDirectSubpage
        key="subpage-add-direct"
        hideBackHeader={isMobileShell}
        onBack={() => setSubpage(null)}
        onSubmit={async (draft) => {
          if (!actions.onAddGateway) {
            return { ok: false, message: t('settings.loadFailed') };
          }
          const res = await actions.onAddGateway(draft);
          if (res.ok) {
            setSubpage(null);
          }
          return res;
        }}
      />
    );
  } else if (subpage?.kind === 'devices' && relayAccount) {
    body = (
      <GatewayDevicesSubpage
        key="subpage-devices"
        relayAccount={relayAccount}
        hideBackHeader={isMobileShell}
        onBack={() => setSubpage(null)}
        onRevokeDevice={async (deviceId) => {
          if (!actions.onRelayRevokeDevice) {
            return { ok: false, message: t('settings.loadFailed') };
          }
          return actions.onRelayRevokeDevice(deviceId);
        }}
      />
    );
  } else if (subpage?.kind === 'manage') {
    const manageTarget = unifiedGateways.find((item) => item.id === subpage.gatewayId);
    if (manageTarget) {
      body = (
        <GatewayManageSubpage
          key={`subpage-manage-${manageTarget.id}`}
          gateway={manageTarget}
          cloudSignedIn={cloudSignedIn}
          canRemove={canRemoveItem(manageTarget)}
          showDefaultOption={unifiedGateways.length > 1}
          hideBackHeader={isMobileShell}
          onBack={() => setSubpage(null)}
          onBindRelay={() => setSubpage({ kind: 'add-relay' })}
          onOpenCredentials={() => setReauthTarget(manageTarget)}
          onOpenRemoveConfirm={() => setRemoveTarget(manageTarget)}
          actions={actions}
        />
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
      <div className="flex flex-col gap-6">
        <div data-settings-anchor="cloud-account">
          <GatewayCloudAccountCard
            relayAccount={relayAccount}
            syncedGatewayCount={unifiedGateways.length}
            onlineRelayCount={onlineRelayCount}
            onOpenCloudLogin={() => setSubpage({ kind: 'cloud-auth' })}
            onRefresh={() => actions.onRelayRefreshInstances?.()}
            onOpenDevices={() => setSubpage({ kind: 'devices' })}
            onLogout={() => actions.onRelayLogout?.()}
          />
        </div>

        <SettingSection>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-title font-semibold text-foreground">
                {t('settings.gatewaySavedListTitle')}
              </h3>
              {unifiedGateways.length === 0 ? (
                <>
                  <Badge
                    variant={gwStatus === 'connected' ? 'default' : 'secondary'}
                  >
                    {gwStatus === 'connected'
                      ? t('settings.gatewayConnected')
                      : gwStatus === 'connecting'
                        ? t('settings.gatewayConnecting')
                        : t('settings.gatewayDisconnected')}
                  </Badge>
                  {gwStatus === 'connected' && gwLatency > 0 ? (
                    <span className="text-caption text-muted-foreground font-code">
                      {gwLatency}ms
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>
            {canShowAddBtn ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-9 sm:h-7"
                onClick={handleOpenAdd}
                data-testid="gateway-add-btn"
              >
                <Plus size={14} aria-hidden="true" />
                <span>{t('settings.gatewayAddBtn')}</span>
              </Button>
            ) : null}
          </div>

          {unifiedGateways.length > 0 ? (
            <div className="flex flex-col gap-1" data-testid="gateway-list">
              {unifiedGateways.map((item) => {
                const isEnabled = item.enabled !== false;
                const effectiveRouteKind = item.activeRouteKind ?? item.routeKind;
                const hasRelayBadge = Boolean(item.hasRelay || effectiveRouteKind === 'relay');
                const activeRoute = resolveActiveRouteDisplay(item);
                const showDefaultBadge = unifiedGateways.length > 1 && Boolean(item.isDefault);
                const showRemoveBtn = hasRelayBadge
                  ? Boolean(item.relayInstanceId && actions.onRelayUnbindInstance)
                  : Boolean(actions.onRemoveGateway);
                const formattedVersion = item.version
                  ? item.version.startsWith('v')
                    ? item.version
                    : `v${item.version}`
                  : '';
                const versionLatencyText = [
                  formattedVersion,
                  typeof item.latencyMs === 'number' ? `${item.latencyMs}ms` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                const dotColor = !isEnabled ? 'bg-muted-foreground' : statusDotClass(item.status);
                const statusTextClass = !isEnabled
                  ? 'text-muted-foreground'
                  : item.status === 'connected'
                    ? 'font-medium text-success'
                    : item.status === 'auth_error'
                      ? 'font-medium text-destructive'
                      : 'text-muted-foreground';
                return (
                  <Surface
                    key={item.id}
                    level="flat"
                    padding="none"
                    bordered={false}
                    specular={false}
                    className={`hover:bg-card-hover transition-colors flex items-center justify-between gap-3 px-2 py-3 sm:px-3 sm:py-2 ${
                      !isEnabled ? 'opacity-60' : ''
                    }`}
                    data-gateway-id={item.id}
                    data-testid={`gateway-item-${item.id}`}
                  >
                    <div
                      className={`min-w-0 flex-1 flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2 ${
                        isMobileShell ? 'cursor-pointer' : ''
                      }`}
                      onClick={
                        isMobileShell
                          ? () => setSubpage({ kind: 'manage', gatewayId: item.id })
                          : undefined
                      }
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`hidden sm:inline-block size-2 rounded-full shrink-0 ${dotColor}`}
                        />
                        <span className="text-section sm:text-body font-semibold text-foreground truncate">
                          {item.name}
                        </span>
                        {showDefaultBadge ? (
                          <span
                            data-testid={`gateway-default-badge-${item.id}`}
                            className="shrink-0 text-caption font-medium text-muted-foreground"
                          >
                            · {t('settings.gatewayDefaultBadge')}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex min-w-0 items-center gap-2 text-caption text-muted-foreground font-ui">
                        <span
                          className={`inline-block sm:hidden size-2 rounded-full shrink-0 ${dotColor}`}
                        />
                        <span className={`shrink-0 ${statusTextClass}`}>{statusLabel(item)}</span>
                        {item.status === 'connected' && isEnabled ? (
                          activeRoute.isRelay ? (
                            <span
                              className="inline-flex items-center gap-1 rounded-full badge-tint-cloud px-2 py-0 text-caption font-medium shrink-0"
                              data-testid={`gateway-active-route-${item.id}`}
                            >
                              <Cloud size={12} aria-hidden="true" />
                              <span>{activeRoute.label}</span>
                            </span>
                          ) : isMobileShell ? (
                            <span
                              className="font-medium text-secondary-foreground truncate"
                              data-testid={`gateway-active-route-${item.id}`}
                            >
                              · {activeRoute.label}
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center rounded-full bg-secondary px-2 py-0 text-caption font-medium text-secondary-foreground shrink-0"
                              data-testid={`gateway-active-route-${item.id}`}
                            >
                              {activeRoute.label}
                            </span>
                          )
                        ) : null}
                        {item.status === 'connected' && isEnabled && versionLatencyText ? (
                          <span className="font-code tabular-nums truncate text-muted-foreground">
                            {isMobileShell ? `· ${versionLatencyText}` : versionLatencyText}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {item.status === 'auth_error' && isEnabled ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => setReauthTarget(item)}
                          data-testid={`gateway-reauth-btn-${item.id}`}
                        >
                          <KeyRound size={14} aria-hidden="true" />
                          <span>{t('settings.gatewayEnterCredentials')}</span>
                        </Button>
                      ) : item.status !== 'connected' && isEnabled ? (
                        <Button
                          type="button"
                          variant="default"
                          size="xs"
                          onClick={() => actions.onConnectGatewayInstance?.(item.id)}
                          data-testid={`gateway-connect-btn-${item.id}`}
                        >
                          {t('settings.gatewayConnectBtn')}
                        </Button>
                      ) : null}
                      <Switch
                        checked={isEnabled}
                        onCheckedChange={(checked) =>
                          actions.onToggleGatewayEnabled?.(item.id, checked)
                        }
                        aria-label={t('settings.gatewayEnabledLabel')}
                        data-testid={`gateway-enable-switch-${item.id}`}
                      />
                      {isMobileShell ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => setSubpage({ kind: 'manage', gatewayId: item.id })}
                          aria-label={t('settings.gatewayManageBtn')}
                          data-testid={`gateway-manage-btn-${item.id}`}
                        >
                          <ChevronRight size={16} className="text-muted-foreground" aria-hidden="true" />
                        </Button>
                      ) : (
                        <>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => setSubpage({ kind: 'manage', gatewayId: item.id })}
                            data-testid={`gateway-manage-btn-${item.id}`}
                          >
                            <SlidersHorizontal size={14} aria-hidden="true" />
                            <span>{t('settings.gatewayManageBtn')}</span>
                          </Button>
                          {showRemoveBtn ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              onClick={() => setRemoveTarget(item)}
                              aria-label={t('settings.gatewayRemoveBtn')}
                              data-testid={`gateway-remove-btn-${item.id}`}
                            >
                              <Trash2 size={14} className="text-muted-foreground" aria-hidden="true" />
                            </Button>
                          ) : null}
                        </>
                      )}
                    </div>
                  </Surface>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-3" data-testid="gateway-empty-list">
              <p className="text-aux text-muted-foreground">{t('settings.gatewayEmptyListHint')}</p>
              <SettingInset className="flex flex-col gap-4">
                <SettingField
                  label={t('settings.gatewayUrl')}
                  htmlFor="settings-gateway-url"
                  anchorId="gateway-url"
                >
                  <Input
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
                    {testResult.message ||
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
    <div className="flex flex-col gap-4" data-testid="gateway-settings-panel">
      {body}

      {/* Signed-in Add Gateway 2-option picker dialog */}
      {addChoiceOpen ? (
        <Dialog open onOpenChange={setAddChoiceOpen}>
          <DialogContent
            portal={false}
            className="max-h-modal-md max-w-md overflow-y-auto"
            data-testid="gateway-add-choice-dialog"
          >
            <DialogTitle>{t('settings.gatewayAddChoiceTitle')}</DialogTitle>
            <DialogDescription>{t('settings.gatewayAddChoiceDesc')}</DialogDescription>
            <div className="grid grid-cols-1 gap-3 pt-2">
              <button
                type="button"
                data-card-option="true"
                onClick={() => {
                  setAddChoiceOpen(false);
                  setSubpage({ kind: 'add-relay' });
                }}
                className="text-left rounded-card border border-border bg-card hover:bg-card-hover px-4 py-3 transition-colors flex items-start gap-3"
                data-testid="gateway-choice-relay-btn"
              >
                <div className="w-8 h-8 rounded-card bg-primary-subtle text-foreground flex items-center justify-center shrink-0">
                  <Cloud size={16} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="text-body font-semibold text-foreground">
                    {t('settings.gatewayAddRelayTitle')}
                  </div>
                  <div className="text-caption text-muted-foreground mt-1 leading-relaxed">
                    {t('settings.gatewayAddRelayDesc')}
                  </div>
                </div>
              </button>

              <button
                type="button"
                data-card-option="true"
                onClick={() => {
                  setAddChoiceOpen(false);
                  setSubpage({ kind: 'add-direct' });
                }}
                className="text-left rounded-card border border-border bg-card hover:bg-card-hover px-4 py-3 transition-colors flex items-start gap-3"
                data-testid="gateway-choice-local-btn"
              >
                <div className="w-8 h-8 rounded-card bg-secondary text-foreground flex items-center justify-center shrink-0">
                  <Monitor size={16} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="text-body font-semibold text-foreground">
                    {t('settings.gatewayAddLocalTitle')}
                  </div>
                  <div className="text-caption text-muted-foreground mt-1 leading-relaxed">
                    {t('settings.gatewayAddLocalDesc')}
                  </div>
                </div>
              </button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}

      {/* Credentials / Re-auth dialog */}
      {reauthTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setReauthTarget(null);
          }}
        >
          <DialogContent
            portal={false}
            className="max-w-sm"
            data-testid="gateway-reauth-dialog"
          >
            <DialogTitle>
              {t('settings.gatewayCredentialsDialogTitle', {
                name: reauthTarget.name,
              })}
            </DialogTitle>
            <DialogDescription>{t('settings.gatewayCredentialsSection')}</DialogDescription>
            <form
              onSubmit={handleSubmitReauth}
              className="flex flex-col gap-3 pt-2"
              data-testid={`gateway-reauth-form-${reauthTarget.id}`}
            >
              <SettingField label={t('settings.gatewayUsername')}>
                <Input
                  value={reauthUser}
                  onChange={(e) => setReauthUser(e.target.value)}
                  placeholder={t('gateway.onboardingOptionalPlaceholder')}
                  data-testid={`gateway-reauth-username-${reauthTarget.id}`}
                />
              </SettingField>
              <SettingField label={t('settings.gatewayPassword')}>
                <Input
                  type="password"
                  value={reauthPass}
                  onChange={(e) => setReauthPass(e.target.value)}
                  placeholder={t('gateway.onboardingOptionalPlaceholder')}
                  data-testid={`gateway-reauth-password-${reauthTarget.id}`}
                />
              </SettingField>
              {reauthError ? (
                <p className="text-aux text-destructive">{reauthError}</p>
              ) : null}
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setReauthTarget(null)}
                >
                  {t('settings.cancel')}
                </Button>
                <Button
                  type="submit"
                  variant="default"
                  size="sm"
                  disabled={reauthSubmitting}
                  data-testid={`gateway-reauth-submit-${reauthTarget.id}`}
                >
                  {t('settings.gatewayReauthSubmit')}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}

      {/* Remove / Unbind confirm dialog */}
      {removeTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setRemoveTarget(null);
          }}
        >
          <DialogContent
            portal={false}
            className="max-w-sm"
            data-testid="gateway-remove-dialog"
          >
            <DialogTitle>
              {removeTarget.hasRelay || removeTarget.routeKind === 'relay'
                ? t('settings.gatewayUnbindDialogTitle', {
                    name: removeTarget.name,
                  })
                : t('settings.gatewayDeleteDialogTitle', {
                    name: removeTarget.name,
                  })}
            </DialogTitle>
            <DialogDescription>
              {removeTarget.hasRelay || removeTarget.routeKind === 'relay'
                ? t('settings.gatewayUnbindDialogDesc', {
                    name: removeTarget.name,
                  })
                : t('settings.gatewayRemoveConfirm', {
                    name: removeTarget.name,
                  })}
            </DialogDescription>
            {removeError ? (
              <p className="text-aux text-destructive">{removeError}</p>
            ) : null}
            <div className="flex justify-end gap-2 pt-3">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setRemoveTarget(null)}
              >
                {t('settings.cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="xs"
                disabled={removing}
                onClick={handleConfirmRemove}
                data-testid="gateway-remove-confirm-btn"
              >
                {t('settings.gatewayRemoveBtn')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
