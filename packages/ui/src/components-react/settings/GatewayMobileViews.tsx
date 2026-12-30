import * as React from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  Cloud,
  HardDrive,
  Info,
  KeyRound,
  Laptop,
  Lock,
  Network,
  Pencil,
  Power,
  RefreshCw,
  Route,
  Server,
  Smartphone,
  Zap,
} from 'lucide-react';
import {
  evaluateGatewayRelayAccess,
  formatPluginVersionOrRef,
  isRelayDeviceIdentityError,
  isRelayQuotaExceededError,
  type GatewayRelayUnavailableReason,
} from '@hermes-flux/core';
import { cn } from '../../lib/utils.js';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Switch } from '../primitives/Switch.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { GatewayHandshakeNotice } from './GatewayHandshakeNotice.js';
import { MobileRoutePickerSheet, type MobileRouteSheetView } from './MobileRoutePickerSheet.js';
import {
  resolveActiveRouteInfo,
  resolveGatewayStatusVisual,
  type RelayRoutePolicyView,
  type SettingsActions,
  type SettingsGatewayItem,
} from './settingsModel.js';

export type MobileGatewayIconKind = 'laptop' | 'server' | 'hard-drive';

export function resolveMobileGatewayIconKind(item: SettingsGatewayItem): MobileGatewayIconKind {
  const name = item.name || '';
  if (/mac|studio|laptop|book|desktop|pc|workstation/i.test(name)) return 'laptop';
  if (/\b(dev|nas|drive|mini|pi|nuc|box)\b/i.test(name)) return 'hard-drive';
  if (/lab|server|prod|cluster|host|vps/i.test(name)) return 'server';
  const info = resolveActiveRouteInfo(item);
  return info.isRelay ? 'laptop' : 'server';
}

export function MobileGatewayDeviceIcon({
  kind,
  size = 18,
}: {
  kind: MobileGatewayIconKind;
  size?: number;
}): React.ReactElement {
  switch (kind) {
    case 'laptop':
      return <Laptop size={size} aria-hidden="true" />;
    case 'hard-drive':
      return <HardDrive size={size} aria-hidden="true" />;
    case 'server':
    default:
      return <Server size={size} aria-hidden="true" />;
  }
}

export function resolveMobileRouteLabel(item: SettingsGatewayItem): string {
  const info = resolveActiveRouteInfo(item);
  if (info.customLabel) return info.customLabel;
  if (info.isRelay) return t('settings.gatewayMobileRouteRelay');
  return t('settings.gatewayMobileRouteDirect');
}

function resolveStatusDotClass(status: SettingsGatewayItem['status'], isEnabled: boolean): string {
  if (!isEnabled || status === 'disabled') return 'bg-muted-foreground';
  if (status === 'connected') return 'bg-success';
  if (status === 'auth_error') return 'bg-destructive';
  if (status === 'connecting') return 'bg-warning';
  return 'bg-muted-foreground';
}

function resolveStatusTextClass(status: SettingsGatewayItem['status'], isEnabled: boolean): string {
  if (!isEnabled || status === 'disabled') return 'text-muted-foreground';
  if (status === 'connected') return 'text-success';
  if (status === 'auth_error') return 'text-destructive';
  if (status === 'connecting') return 'text-warning';
  return 'text-muted-foreground';
}

function resolveStatusText(item: SettingsGatewayItem, isEnabled: boolean): string {
  if (!isEnabled || item.status === 'disabled') return t('settings.gatewayStatusDisabled');
  if (item.hasRelay && item.relayEnabled === false && item.status === 'offline') {
    return t('settings.gatewayStatusRelayPaused');
  }
  return t(resolveGatewayStatusVisual(item.status).labelKey);
}

export interface MobileGatewayListCardProps {
  gateways: readonly SettingsGatewayItem[];
  optimisticEnabled: Record<string, boolean>;
  canToggleEnabled: boolean;
  onSelectGateway: (gatewayId: string) => void;
  onToggleEnabled: (item: SettingsGatewayItem, checked: boolean) => void;
  renderRecoveryAction: (item: SettingsGatewayItem, isEnabled: boolean) => React.ReactNode;
  gatewayFeedback: (raw: string) => string;
}

export function MobileGatewayListCard({
  gateways,
  optimisticEnabled,
  canToggleEnabled,
  onSelectGateway,
  onToggleEnabled,
  renderRecoveryAction,
  gatewayFeedback,
}: MobileGatewayListCardProps): React.ReactElement {
  return (
    <div className="flex flex-col gap-3">
      <div
        className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card"
        data-testid="gateway-list"
      >
        {gateways.map((item) => {
          const hasOptimistic = Object.prototype.hasOwnProperty.call(optimisticEnabled, item.id);
          const isToggling = hasOptimistic;
          const isEnabled = hasOptimistic ? Boolean(optimisticEnabled[item.id]) : item.enabled !== false;
          const switchDisabled = !canToggleEnabled || isToggling || item.status === 'connecting';
          const routeLabel = resolveMobileRouteLabel(item);
          const iconKind = resolveMobileGatewayIconKind(item);
          const recoveryNode = renderRecoveryAction(item, isEnabled);
          const hasPluginUpdate = Boolean(item.pluginUpdate?.updateAvailable);

          return (
            <div
              key={item.id}
              className={cn('transition-opacity', !isEnabled && 'opacity-75')}
              data-gateway-id={item.id}
              data-testid={`gateway-item-${item.id}`}
            >
              <div className="flex min-h-16 items-center gap-2 px-4 py-3">
                <button
                  type="button"
                  data-card-option="true"
                  data-testid={`gateway-manage-btn-${item.id}`}
                  onClick={() => onSelectGateway(item.id)}
                  className="hf-press flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-card text-left transition-colors hover:bg-card-hover active:bg-card-active"
                >
                  <span
                    className={cn(
                      'inline-flex size-10 shrink-0 items-center justify-center rounded-panel border border-border-subtle',
                      isEnabled && item.status === 'connected'
                        ? 'badge-tint-cloud'
                        : 'bg-secondary text-muted-foreground',
                    )}
                  >
                    <MobileGatewayDeviceIcon kind={iconKind} size={18} />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body font-semibold text-foreground">{item.name}</span>
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 text-aux">
                      <span
                        className={cn('size-2 shrink-0 rounded-full', resolveStatusDotClass(item.status, isEnabled))}
                        aria-hidden="true"
                      />
                      <span className={cn('shrink-0 font-medium', resolveStatusTextClass(item.status, isEnabled))}>
                        {resolveStatusText(item, isEnabled)}
                      </span>
                      {item.status === 'connected' && isEnabled ? (
                        <>
                          <span className="text-muted-foreground" aria-hidden="true">
                            ·
                          </span>
                          <span
                            className="truncate text-muted-foreground"
                            data-testid={`gateway-active-route-${item.id}`}
                          >
                            {routeLabel}
                          </span>
                          {typeof item.latencyMs === 'number' && item.latencyMs > 0 ? (
                            <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground">
                              <span aria-hidden="true">·</span>
                              {item.latencyMs} ms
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
                  <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>

                <div className="flex shrink-0 items-center">
                  <Switch
                    density="mobile"
                    checked={isEnabled}
                    disabled={switchDisabled}
                    aria-busy={isToggling || undefined}
                    onCheckedChange={(checked) => onToggleEnabled(item, checked)}
                    aria-label={`${t('settings.gatewayEnabledLabel')} ${item.name}`}
                    data-testid={`gateway-enable-switch-${item.id}`}
                  />
                </div>
              </div>

              {isEnabled && item.handshakeRejection && (item.status === 'offline' || item.status === 'auth_error') ? (
                <GatewayHandshakeNotice gatewayId={item.id} decision={item.handshakeRejection} embedded compact />
              ) : null}

              {(isEnabled && (item.status === 'auth_error' || item.status === 'offline')) || hasPluginUpdate ? (
                <div
                  className={cn(
                    'flex flex-wrap items-center gap-x-2 gap-y-4 pb-3 pr-4',
                    isEnabled && item.handshakeRejection ? 'pl-4' : 'pl-16',
                  )}
                >
                  {hasPluginUpdate ? (
                    <Button
                      density="mobile"
                      type="button"
                      variant="outline"
                      size="action"
                      className="hf-press"
                      onClick={() => onSelectGateway(item.id)}
                      data-testid={`gateway-plugin-list-update-btn-${item.id}`}
                    >
                      {t('settings.pluginUpdateListBtn', {
                        target: formatPluginVersionOrRef(
                          item.pluginUpdate?.updateTarget ??
                            item.pluginUpdate?.latestVersion ??
                            item.pluginUpdate?.latestSha,
                          t('settings.pluginUpdateTitle'),
                        ),
                      })}
                    </Button>
                  ) : null}
                  {recoveryNode}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <p className="px-1 text-caption text-muted-foreground">
        {t('settings.gatewayMobileListFooter')}
      </p>
    </div>
  );
}

export interface MobileGatewayAddChoiceViewProps {
  onSelectRelay: () => void;
  onSelectDirect: () => void;
}

export function MobileGatewayAddChoiceView({
  onSelectRelay,
  onSelectDirect,
}: MobileGatewayAddChoiceViewProps): React.ReactElement {
  return (
    <div data-testid="gateway-add-choice-page" className="flex flex-col gap-5 pt-2">
      <div className="flex flex-col gap-2 px-1">
        <h3 className="text-hero font-semibold text-foreground">{t('settings.gatewayMobileChoose')}</h3>
        <p className="text-body text-muted-foreground">{t('settings.gatewayMobileChooseDesc')}</p>
      </div>

      <div className="grid grid-cols-1 gap-3">
        <button
          type="button"
          data-card-option="true"
          data-testid="gateway-choice-relay-btn"
          onClick={onSelectRelay}
          className="hf-press flex flex-col gap-4 rounded-panel border border-border-subtle bg-card p-5 text-left transition-colors hover:bg-card-hover active:bg-card-active"
        >
          <div className="flex w-full items-start justify-between">
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-panel badge-tint-cloud">
              <Cloud size={20} aria-hidden="true" />
            </span>
            <ArrowUpRight size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-section font-semibold text-foreground">
              {t('settings.gatewayMobileCloud')}
            </span>
            <span className="text-aux leading-relaxed text-muted-foreground">
              {t('settings.gatewayMobileCloudDesc')}
            </span>
          </div>
        </button>

        <button
          type="button"
          data-card-option="true"
          data-testid="gateway-choice-local-btn"
          onClick={onSelectDirect}
          className="hf-press flex flex-col gap-4 rounded-panel border border-border-subtle bg-card p-5 text-left transition-colors hover:bg-card-hover active:bg-card-active"
        >
          <div className="flex w-full items-start justify-between">
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-panel badge-tint-cloud">
              <Network size={20} aria-hidden="true" />
            </span>
            <ArrowUpRight size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-section font-semibold text-foreground">
              {t('settings.gatewayMobileDirect')}
            </span>
            <span className="text-aux leading-relaxed text-muted-foreground">
              {t('settings.gatewayMobileDirectDesc')}
            </span>
          </div>
        </button>
      </div>

      <p className="px-1 text-caption text-muted-foreground">
        {t('settings.gatewayMobileChooseFooter')}
      </p>
    </div>
  );
}

function TopologyPulseLine({ active }: { active: boolean }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 64 24"
      className={cn('h-6 min-w-0 flex-1', active ? 'text-info' : 'text-muted-foreground')}
      fill="none"
      aria-hidden="true"
    >
      <path
        d={active ? 'M0 12 H15 L20 5 L26 19 L32 6 L37 15 L41 12 H64' : 'M0 12 H64'}
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={active ? undefined : '4 4'}
      />
    </svg>
  );
}

const RELAY_UNAVAILABLE_REASON_KEYS: Record<GatewayRelayUnavailableReason, Parameters<typeof t>[0]> = {
  not_signed_in: 'settings.gatewayMobileRelayUnavailNotSignedIn',
  not_signed_in_only: 'settings.gatewayMobileRelayUnavailNotSignedInOnly',
  relay_paused: 'settings.gatewayRelayUnavailPaused',
  offline: 'settings.gatewayDesktopRouteOfflineFallback',
  not_bound: 'settings.gatewayMobileRelayUnavailNotBound',
  no_plugin: 'settings.gatewayMobileRelayUnavailNoPlugin',
  manual_fallback: 'settings.directInstallFallbackBanner',
};

export interface MobileGatewayManageViewProps {
  gateway: SettingsGatewayItem;
  cloudSignedIn: boolean;
  canRemove: boolean;
  showDefaultOption: boolean;
  relayBusy: boolean;
  hasRelay: boolean;
  directEndpointCount: number;
  routePolicy: RelayRoutePolicyView;
  normalizedPolicy: 'auto' | 'direct-only' | 'relay-only';
  policyDescKey: Parameters<typeof t>[0];
  formattedVersion: string;
  isEnabled: boolean;
  probing: boolean;
  probeNotice: string | null;
  busy: boolean;
  nameDraft: string;
  savingName: boolean;
  savedNotice: boolean;
  renameOpen: boolean;
  showInlineRenameFallback: boolean;
  pluginSummaryLabel: string;
  pluginInlineSlot: React.ReactNode;
  pluginSheetStatusBadge: React.ReactNode;
  pluginChecking: boolean;
  onRenameOpenChange: (open: boolean) => void;
  onNameDraftChange: (next: string) => void;
  onSaveName: () => Promise<void>;
  onChangePolicy: (policy: RelayRoutePolicyView) => void;
  onOpenAddresses: () => void;
  onOpenCredentials: () => void;
  onOpenRemoveConfirm: () => void;
  manualInstall?: React.ReactNode;
  onBindRelay: () => void;
  onOpenCloudLogin?: () => void;
  onReprobe: () => Promise<void>;
  onSetDefault: () => Promise<void>;
  onError: (msg: string | null) => void;
  autoOpenDirectInstall?: boolean;
  onDirectInstallAutoOpened?: () => void;
  admittedRelayCount?: number;
  maxRelayGateways?: number;
  onToggleRelayAccess?: (nextEnabled: boolean) => void;
  onOpenRelayAccess?: () => void;
  actions: SettingsActions;
}

export function MobileGatewayManageView({
  gateway,
  cloudSignedIn,
  canRemove,
  showDefaultOption,
  relayBusy,
  hasRelay,
  directEndpointCount,
  routePolicy,
  normalizedPolicy,
  policyDescKey,
  formattedVersion,
  isEnabled,
  probing,
  probeNotice,
  busy,
  nameDraft,
  savingName,
  savedNotice,
  renameOpen,
  showInlineRenameFallback,
  pluginSummaryLabel,
  pluginInlineSlot,
  pluginSheetStatusBadge,
  pluginChecking,
  onRenameOpenChange,
  onNameDraftChange,
  onSaveName,
  onChangePolicy,
  onOpenAddresses,
  onOpenCredentials,
  onOpenRemoveConfirm,
  manualInstall,
  onBindRelay,
  onOpenCloudLogin,
  onReprobe,
  onSetDefault,
  onError,
  autoOpenDirectInstall,
  onDirectInstallAutoOpened,
  admittedRelayCount = 0,
  maxRelayGateways = 2,
  onToggleRelayAccess,
  onOpenRelayAccess,
  actions,
}: MobileGatewayManageViewProps): React.ReactElement {
  const [serviceSheetOpen, setServiceSheetOpen] = React.useState(false);
  const [pluginSheetOpen, setPluginSheetOpen] = React.useState(false);
  const [routeSheetView, setRouteSheetView] = React.useState<MobileRouteSheetView>('closed');
  const isRelayPaused = Boolean(hasRelay && gateway.relayEnabled === false);
  const isRelayQuotaFull = maxRelayGateways > 0 && admittedRelayCount >= maxRelayGateways;

  const relayAccess = evaluateGatewayRelayAccess({
    cloudSignedIn,
    hasRelay,
    relayEnabled: gateway.relayEnabled,
    status: gateway.status,
    activeRouteKind: gateway.activeRouteKind,
    routeKind: gateway.routeKind,
    url: gateway.url,
    activeEndpointUrl: gateway.activeEndpointUrl,
    pluginUpdate: gateway.pluginUpdate,
    hasDirectInstallAction: Boolean(actions.onStartDirectRelayInstall),
  });
  const canDirectInstall = relayAccess.canDirectInstall;

  React.useEffect(() => {
    if (autoOpenDirectInstall) {
      setRouteSheetView(canDirectInstall ? 'direct-install' : 'relay-guide');
      onDirectInstallAutoOpened?.();
    }
  }, [autoOpenDirectInstall, canDirectInstall, onDirectInstallAutoOpened]);

  const isConnected = isEnabled && gateway.status === 'connected';
  const pluginInstalled = relayAccess.pluginInstalled;
  const pluginExplicitlyMissing = relayAccess.pluginConfirmedNotInstalled;
  const pluginCheckFailed = relayAccess.pluginCheckFailed;
  const canSelectRelay = relayAccess.canSelectRelay;
  const canSelectDirect = directEndpointCount > 0;
  const isPinnedRoute = routePolicy.startsWith('pinned:');
  const relayUnavailableReasonKey = relayAccess.unavailableReason
    ? RELAY_UNAVAILABLE_REASON_KEYS[relayAccess.unavailableReason]
    : 'settings.gatewayMobileRelayUnavailNoPlugin';
  const policyLabelKey =
    normalizedPolicy === 'direct-only'
      ? 'settings.cloudRoutePolicyDirectOnly'
      : normalizedPolicy === 'relay-only'
        ? 'settings.cloudRoutePolicyRelayOnly'
        : 'settings.cloudRoutePolicyAuto';
  const routeSummaryLabel = isPinnedRoute
    ? `${t(policyLabelKey)} · ${t('settings.gatewayMobileRoutePinnedSuffix')}`
    : t(policyLabelKey);
  const routeNotices: Array<{ testId: string; text: string }> = [];
  if (isPinnedRoute) {
    routeNotices.push({
      testId: 'gateway-mobile-pinned-override-hint',
      text: t('settings.gatewayMobilePinnedOverrideHint'),
    });
  }
  if (!canSelectDirect) {
    routeNotices.push({
      testId: 'gateway-mobile-direct-unavail-hint',
      text: t('settings.gatewayMobileDirectUnavailHint'),
    });
  }
  if (!canSelectRelay) {
    routeNotices.push({
      testId: 'gateway-mobile-relay-unavail-hint',
      text: t(relayUnavailableReasonKey),
    });
  }
  void policyDescKey;
  const activeRouteInfo = resolveActiveRouteInfo(gateway);
  const mobileRouteLabel = resolveMobileRouteLabel(gateway);
  const heroStatusText = resolveStatusText(gateway, isEnabled);
  const iconKind = resolveMobileGatewayIconKind(gateway);
  const credSummary = gateway.username
    ? gateway.username
    : gateway.hasStoredPassword
      ? t('settings.gatewayMobileCredSaved')
      : t('settings.gatewayMobileCredUnset');

  return (
    <div className="flex flex-col gap-5">
      {/* Hero Topology & Live Latency Card */}
      <section
        data-testid={`gateway-manage-telemetry-${gateway.id}`}
        className="hf-gw-mobile-hero flex flex-col gap-5 overflow-hidden rounded-panel border border-border-subtle bg-card p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2 pt-1 text-aux">
            <span
              className={cn('size-2 shrink-0 rounded-full', resolveStatusDotClass(gateway.status, isEnabled))}
              aria-hidden="true"
            />
            <span className={cn('truncate font-medium', resolveStatusTextClass(gateway.status, isEnabled))}>
              {heroStatusText}
            </span>
            {isConnected ? (
              <span className="truncate text-muted-foreground">· {mobileRouteLabel}</span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className="inline-flex items-baseline gap-1 tabular-nums">
              {isConnected && typeof gateway.latencyMs === 'number' && gateway.latencyMs > 0 ? (
                <>
                  <span className="text-hero font-semibold leading-none text-foreground">
                    {gateway.latencyMs}
                  </span>
                  <span className="text-aux text-muted-foreground">ms</span>
                </>
              ) : (
                <span className="text-hero font-semibold leading-none text-muted-foreground">—</span>
              )}
            </span>
            {showInlineRenameFallback ? (
              <Button
                density="mobile"
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('settings.gatewayRenameLabel')}
                data-testid="gateway-mobile-rename-btn"
                onClick={() => onRenameOpenChange(true)}
              >
                <Pencil size={16} aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-2 py-2">
          <div className="flex items-center gap-1 px-1">
            <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground">
              <Smartphone size={18} aria-hidden="true" />
            </span>
            <TopologyPulseLine active={isConnected} />
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-background text-info">
              {activeRouteInfo.isRelay ? (
                <Cloud size={16} aria-hidden="true" />
              ) : (
                <Network size={16} aria-hidden="true" />
              )}
            </span>
            <TopologyPulseLine active={isConnected} />
            <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground">
              <MobileGatewayDeviceIcon kind={iconKind} size={18} />
            </span>
          </div>
          <div className="flex items-center justify-between px-2 text-caption text-muted-foreground">
            <span>{t('settings.gatewayMobileThisDevice')}</span>
            <span className="max-w-44 truncate text-right">{gateway.name || t('settings.gatewayMobileGatewayNode')}</span>
          </div>
        </div>

        {isEnabled && gateway.status === 'auth_error' ? (
          <div className="flex justify-end">
            {isRelayQuotaExceededError(gateway.error) && actions.onConnectGatewayInstance ? (
              <Button
                density="mobile"
                type="button"
                variant="outline"
                size="action"
                data-testid="gateway-manage-reconnect-btn"
                onClick={() => void actions.onConnectGatewayInstance?.(gateway.id)}
              >
                {t('settings.gatewayReconnectBtn')}
              </Button>
            ) : isRelayDeviceIdentityError(gateway.error) && actions.onRelayReauthorizeDevice ? (
              <Button
                density="mobile"
                type="button"
                variant="outline"
                size="action"
                disabled={Boolean(relayBusy)}
                data-testid="relay-reauthorize-device-btn"
                onClick={async () => {
                  onError(null);
                  const res = await actions.onRelayReauthorizeDevice?.();
                  if (res && !res.ok) {
                    onError(res.message || t('settings.cloudActionFailed'));
                  }
                }}
              >
                {relayBusy ? t('settings.cloudDeviceReauthorizingBtn') : t('settings.cloudDeviceReauthorizeBtn')}
              </Button>
            ) : (
              <Button
                density="mobile"
                type="button"
                variant="outline"
                size="action"
                onClick={onOpenCredentials}
              >
                {t('settings.gatewayEnterCredentials')}
              </Button>
            )}
          </div>
        ) : null}

        {probeNotice ? (
          <p className="text-caption text-success">{probeNotice}</p>
        ) : null}
      </section>

      {/* Section 1: Connection Management */}
      <section className="flex flex-col gap-2">
        <span className="px-1 text-aux font-medium text-muted-foreground">
          {t('settings.gatewayMobileConnSection')}
        </span>
        <div className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card">
          <div
            className="flex min-h-14 items-center justify-between gap-3 px-4 py-2"
            data-testid="gateway-manage-enable-row"
          >
            <div className="flex min-w-0 items-center gap-3">
              <Power size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate text-body font-medium text-foreground">
                {t('settings.gatewayMobileEnableGateway')}
              </span>
            </div>
            {actions.onToggleGatewayEnabled ? (
              <Switch
                density="mobile"
                checked={gateway.enabled}
                disabled={gateway.status === 'connecting'}
                aria-label={`${t('settings.gatewayEnabledLabel')} ${gateway.name}`}
                data-testid="gateway-manage-enable-switch"
                onCheckedChange={(checked) => void actions.onToggleGatewayEnabled?.(gateway.id, checked)}
              />
            ) : null}
          </div>

          {((onToggleRelayAccess || onOpenRelayAccess) && (relayAccess.canSelectRelay || relayAccess.unavailableReason === 'relay_paused')) ? (
            <div
              data-settings-anchor="gateway-relay-access"
              data-testid="gateway-detail-relay-access-row"
              className="flex min-h-14 items-center justify-between gap-3 px-4 py-2"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <Cloud size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate text-body font-medium text-foreground">
                  {t('settings.gatewayRelayAccessRowLabel')}
                </span>
              </div>
              {isRelayPaused && isRelayQuotaFull && onOpenRelayAccess ? (
                <Button
                  density="mobile"
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  data-testid="gateway-detail-switch-relay-btn"
                  onClick={onOpenRelayAccess}
                >
                  {t('settings.gatewaySwitchRelayAccessBtn')}
                </Button>
              ) : onToggleRelayAccess ? (
                <Switch
                  density="mobile"
                  checked={!isRelayPaused}
                  disabled={busy}
                  aria-label={`${t('settings.gatewayRelayAccessRowLabel')} ${gateway.name}`}
                  data-testid="gateway-detail-relay-access-switch"
                  onCheckedChange={(checked) => onToggleRelayAccess(checked)}
                />
              ) : null}
            </div>
          ) : null}

          <button
            type="button"
            data-card-option="true"
            data-testid="gateway-manage-route-policy-row"
            disabled={busy}
            onClick={() => setRouteSheetView('picker')}
            className="hf-press flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active disabled:pointer-events-none disabled:opacity-60"
          >
            <Route size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              {t('settings.gatewayMobilePolicyLabel')}
            </span>
            <span className="shrink-0 text-aux text-muted-foreground">
              {routeSummaryLabel}
            </span>
            <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-card-option="true"
            data-testid="gateway-open-addresses"
            onClick={onOpenAddresses}
            className="hf-press flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active"
          >
            <Network size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              {t('settings.gatewayMobileDirectAddrRow')}
            </span>
            <span className="shrink-0 text-aux tabular-nums text-muted-foreground">
              {directEndpointCount}
            </span>
            <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-card-option="true"
            data-testid="gateway-manage-credentials-btn"
            onClick={onOpenCredentials}
            className="hf-press flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active"
          >
            <KeyRound size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              {t('settings.gatewayMobileCredentialsRow')}
            </span>
            <span className="max-w-28 shrink-0 truncate text-aux text-muted-foreground">
              {credSummary}
            </span>
            <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* Section 2: Service Info */}
      <section className="flex flex-col gap-2">
        <span className="px-1 text-aux font-medium text-muted-foreground">
          {t('settings.gatewayMobileServiceSection')}
        </span>
        <div className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card">
          <button
            type="button"
            data-card-option="true"
            data-testid="gateway-mobile-service-row"
            onClick={() => setServiceSheetOpen(true)}
            className="hf-press flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active"
          >
            <Server size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              {t('settings.gatewayMobileServiceRow')}
            </span>
            <span className="shrink-0 font-code text-aux tabular-nums text-muted-foreground">
              {formattedVersion}
            </span>
            <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-card-option="true"
            data-settings-anchor="gateway-plugin-update"
            data-testid="gateway-mobile-plugin-row"
            onClick={() => setPluginSheetOpen(true)}
            className="hf-press flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active"
          >
            <Box size={18} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              {t('settings.gatewayMobilePluginRow')}
            </span>
            <span className="max-w-32 shrink-0 truncate font-code text-aux tabular-nums text-muted-foreground">
              {pluginSummaryLabel}
            </span>
            <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
        </div>

        {pluginInlineSlot}
      </section>

      {canRemove ? (
        <div className="flex justify-center pt-1">
          <Button
            density="mobile"
            type="button"
            variant="ghost-destructive"
            size="action"
            className="hf-press px-6"
            data-testid="gateway-manage-remove-btn"
            onClick={onOpenRemoveConfirm}
          >
            {t('settings.gatewayRemoveSectionBtn')}
          </Button>
        </div>
      ) : null}

      {/* Rename Sheet */}
      <ModalShell
        open={renameOpen}
        onOpenChange={(next) => {
          if (!savingName) onRenameOpenChange(next);
        }}
        portal={false}
        mobileSheet
        size="sm"
        maxHeight="none"
        scrollableBody={false}
        showClose={false}
        data-testid="gateway-mobile-rename-dialog"
        title={t('settings.gatewayRenameLabel')}
        footer={
          <>
            <Button
              density="mobile"
              type="button"
              variant="ghost"
              size="action"
              disabled={savingName}
              onClick={() => onRenameOpenChange(false)}
            >
              {t('settings.cancel')}
            </Button>
            <Button
              density="mobile"
              type="button"
              variant="default"
              size="action"
              disabled={savingName || !nameDraft.trim()}
              data-testid="gateway-manage-name-save-btn"
              onClick={async () => {
                await onSaveName();
                onRenameOpenChange(false);
              }}
            >
              {savingName ? t('settings.gatewaySavingNameBtn') : t('settings.gatewaySaveNameBtn')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2">
          <Input
            density="mobile"
            id="gateway-manage-name"
            value={nameDraft}
            disabled={savingName}
            data-testid="gateway-manage-name-input"
            onChange={(e) => onNameDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void onSaveName().then(() => onRenameOpenChange(false));
              }
            }}
          />
          {savedNotice ? (
            <span className="text-caption text-success">{t('settings.gatewayRenameSaved')}</span>
          ) : null}
        </div>
      </ModalShell>

      {/* Gateway Service Detail & Actions Sheet */}
      <ModalShell
        open={serviceSheetOpen}
        onOpenChange={setServiceSheetOpen}
        portal={false}
        mobileSheet
        size="sm"
        maxHeight="none"
        scrollableBody={false}
        showClose={false}
        data-testid="gateway-mobile-service-sheet"
        title={t('settings.gatewayMobileServiceRow')}
        description={gateway.name}
        footer={
          <Button
            density="mobile"
            type="button"
            variant="ghost"
            size="action"
            data-testid="gateway-mobile-service-close-btn"
            onClick={() => setServiceSheetOpen(false)}
          >
            {t('settings.cancel')}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="divide-y divide-border-subtle rounded-panel border border-border-subtle bg-secondary/40 px-4">
            <div className="flex items-center justify-between gap-3 py-3 text-aux">
              <span className="text-muted-foreground">{t('settings.gatewayTelemetryVersion')}</span>
              <span className="font-code font-medium text-foreground">{formattedVersion}</span>
            </div>
            <div className="flex items-center justify-between gap-3 py-3 text-aux">
              <span className="text-muted-foreground">{t('settings.gatewayTelemetryProtocol')}</span>
              <span className="font-code font-medium text-foreground">{gateway.protocolMode ?? '—'}</span>
            </div>
            <div className="flex items-center justify-between gap-3 py-3 text-aux">
              <span className="text-muted-foreground">{t('settings.gatewayTelemetryRoute')}</span>
              <span className="font-medium text-foreground">
                {isConnected ? mobileRouteLabel : '—'}
                {isConnected && gateway.activePopRegion && activeRouteInfo.isRelay
                  ? ` (${gateway.activePopRegion})`
                  : ''}
              </span>
            </div>
          </div>

          {showDefaultOption && actions.onSetDefaultGateway ? (
            <div
              className="flex items-center justify-between gap-3 rounded-panel border border-border-subtle bg-secondary/40 px-4 py-3"
              data-testid="gateway-manage-default-row"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-body font-medium text-foreground">{t('settings.gatewayDefaultLabel')}</span>
                <span className="text-caption text-muted-foreground">{t('settings.gatewayDefaultHint')}</span>
              </div>
              {gateway.isDefault ? (
                <span
                  data-testid="gateway-manage-is-default"
                  className="shrink-0 text-caption font-medium text-muted-foreground"
                >
                  {t('settings.gatewayIsDefaultLabel')}
                </span>
              ) : (
                <Button
                  density="mobile"
                  type="button"
                  variant="outline"
                  size="action"
                  disabled={busy}
                  data-testid="gateway-manage-set-default-btn"
                  onClick={() => void onSetDefault()}
                >
                  {t('settings.gatewaySetDefaultBtn')}
                </Button>
              )}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-2 gap-y-4">
            {actions.onReprobeGatewayRoutes && isEnabled ? (
              <Button
                density="mobile"
                type="button"
                variant="outline"
                size="action"
                className="flex-1"
                disabled={probing}
                data-testid="gateway-manage-reprobe-btn"
                onClick={() => void onReprobe()}
              >
                <RefreshCw size={14} className={probing ? 'animate-spin' : undefined} aria-hidden="true" />
                <span>{t('settings.gatewayProbeBtn')}</span>
              </Button>
            ) : null}
            {isConnected && actions.onDisconnectGatewayInstance ? (
              <Button
                density="mobile"
                type="button"
                variant="outline"
                size="action"
                className="flex-1"
                data-testid="gateway-manage-disconnect-btn"
                onClick={() => actions.onDisconnectGatewayInstance?.(gateway.id)}
              >
                {t('settings.gatewayDisconnectBtn')}
              </Button>
            ) : isEnabled && !isConnected && actions.onConnectGatewayInstance ? (
              <Button
                density="mobile"
                type="button"
                variant="outline"
                size="action"
                className="flex-1"
                disabled={gateway.status === 'connecting'}
                data-testid="gateway-manage-reconnect-btn"
                onClick={() => void actions.onConnectGatewayInstance?.(gateway.id)}
              >
                {t('settings.gatewayReconnectBtn')}
              </Button>
            ) : null}
          </div>
        </div>
      </ModalShell>

      {/* Relay Plugin Detail Sheet */}
      <ModalShell
        open={pluginSheetOpen}
        onOpenChange={setPluginSheetOpen}
        portal={false}
        mobileSheet
        size="sm"
        maxHeight="none"
        scrollableBody={false}
        showClose={false}
        data-testid="gateway-mobile-plugin-sheet"
        title={t('settings.gatewayMobilePluginRow')}
        description={gateway.pluginUpdate?.installed ? t('settings.pluginUpdateHint') : t('settings.gatewayBindRelayCtaDesc')}
        footer={
          <Button
            density="mobile"
            type="button"
            variant="ghost"
            size="action"
            onClick={() => setPluginSheetOpen(false)}
          >
            {t('settings.cancel')}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          {gateway.pluginUpdate?.installed ? (
            <>
              <div className="flex items-center justify-between gap-2 rounded-panel border border-border-subtle bg-secondary/40 px-4 py-3">
                <span className="font-code text-body font-medium text-foreground">
                  {t('settings.pluginUpdatePluginName')}
                </span>
                {pluginSheetStatusBadge}
              </div>
              {(gateway.pluginUpdate.phase === 'updating' ||
                gateway.pluginUpdate.phase === 'restarting' ||
                gateway.pluginUpdate.phase === 'reconnecting') ? (
                <div
                  role="status"
                  data-testid="gateway-plugin-update-keepalive-notice"
                  className="flex items-start gap-2 rounded-card border border-warning/25 bg-warning/10 px-3 py-2 text-aux font-normal leading-5 text-foreground"
                >
                  <span className="inline-flex h-5 shrink-0 items-center text-warning" aria-hidden="true">
                    <AlertTriangle size={14} className="text-warning" />
                  </span>
                  <span className="min-w-0 break-words">
                    {t('settings.pluginUpdateKeepAliveNoticeMobile')}
                  </span>
                </div>
              ) : null}
              {relayAccess.needsPluginInstallOrBind && cloudSignedIn ? (
                <Button
                  density="mobile"
                  fullWidth
                  type="button"
                  variant="default"
                  size="action"
                  data-testid="gateway-plugin-bind-btn"
                  onClick={() => {
                    setPluginSheetOpen(false);
                    if (canDirectInstall) setRouteSheetView('direct-install');
                    else if (manualInstall) setRouteSheetView('manual');
                    else onBindRelay();
                  }}
                >
                  <Cloud size={14} aria-hidden="true" />
                  <span>{t('settings.gatewayMobileRelayGuideStep2BindCta')}</span>
                </Button>
              ) : null}
              <Button
                density="mobile"
                fullWidth
                type="button"
                variant="outline"
                size="action"
                disabled={pluginChecking}
                data-testid="gateway-plugin-check-btn"
                onClick={() => void actions.onCheckGatewayPluginUpdate?.(gateway.id, { force: true })}
              >
                <RefreshCw size={14} className={pluginChecking ? 'animate-spin' : undefined} aria-hidden="true" />
                <span>{pluginChecking ? t('settings.pluginUpdateStatusChecking') : t('settings.pluginUpdateBtnCheck')}</span>
              </Button>
            </>
          ) : (
            <>
              {(pluginChecking || pluginCheckFailed || !relayAccess.needsPluginInstallOrBind) ? (
                <div className="flex items-center justify-between gap-2 rounded-panel border border-border-subtle bg-secondary/40 px-4 py-3">
                  <span className="font-code text-body font-medium text-foreground">
                    {t('settings.pluginUpdatePluginName')}
                  </span>
                  <Badge
                    variant={pluginCheckFailed ? 'destructive' : pluginChecking ? 'secondary' : 'outline'}
                    data-testid="gateway-plugin-status-badge"
                  >
                    {pluginSummaryLabel}
                  </Badge>
                </div>
              ) : null}
              {isConnected &&
              actions.onCheckGatewayPluginUpdate &&
              (pluginChecking || pluginCheckFailed || !pluginExplicitlyMissing) ? (
                <Button
                  density="mobile"
                  fullWidth
                  type="button"
                  variant="outline"
                  size="action"
                  disabled={pluginChecking}
                  data-testid="gateway-plugin-check-btn"
                  onClick={() => void actions.onCheckGatewayPluginUpdate?.(gateway.id, { force: true })}
                >
                  <RefreshCw size={14} className={pluginChecking ? 'animate-spin' : undefined} aria-hidden="true" />
                  <span>
                    {pluginChecking
                      ? t('settings.pluginUpdateStatusChecking')
                      : pluginCheckFailed
                        ? t('settings.pluginCheckBtnRetry')
                        : t('settings.pluginCheckBtn')}
                  </span>
                </Button>
              ) : null}
              {relayAccess.needsPluginInstallOrBind && cloudSignedIn ? (
                <Button
                  density="mobile"
                  fullWidth
                  type="button"
                  variant="default"
                  size="action"
                  data-testid="gateway-manage-bind-relay-btn"
                  onClick={() => {
                    setPluginSheetOpen(false);
                    if (canDirectInstall) setRouteSheetView('direct-install');
                    else if (manualInstall) setRouteSheetView('manual');
                    else onBindRelay();
                  }}
                >
                  <Cloud size={14} aria-hidden="true" />
                  <span>{t('settings.gatewayMobileRelayGuideStep2Cta')}</span>
                </Button>
              ) : relayAccess.needsPluginInstallOrBind && onOpenCloudLogin ? (
                <Button
                  density="mobile"
                  fullWidth
                  type="button"
                  variant="default"
                  size="action"
                  data-testid="gateway-plugin-sheet-login-btn"
                  onClick={() => {
                    setPluginSheetOpen(false);
                    onOpenCloudLogin();
                  }}
                >
                  <Cloud size={14} aria-hidden="true" />
                  <span>{t('settings.gatewayMobileRelayGuideStep1Cta')}</span>
                </Button>
              ) : hasRelay && !relayAccess.needsPluginInstallOrBind ? (
                <p className="text-aux text-muted-foreground">
                  {t(
                    pluginChecking
                      ? 'settings.gatewayDesktopPluginHintChecking'
                      : pluginCheckFailed
                        ? 'settings.gatewayDesktopPluginHintCheckFailed'
                        : 'settings.gatewayDesktopPluginHintRelayUnchecked',
                  )}
                </p>
              ) : (
                <p className="text-aux text-muted-foreground">
                  {t(!cloudSignedIn && relayAccess.needsPluginInstallOrBind
                    ? 'settings.gatewayDesktopPluginHintSignedOut'
                    : 'settings.gatewayMobilePluginUnbound')}
                </p>
              )}
            </>
          )}
        </div>
      </ModalShell>

      {/* Unified Access Route Picker, Direct Install & Cloud Relay Enable Guide Sheet */}
      <MobileRoutePickerSheet
        view={routeSheetView}
        onViewChange={setRouteSheetView}
        gateway={gateway}
        cloudSignedIn={cloudSignedIn}
        hasRelay={hasRelay}
        busy={busy}
        normalizedPolicy={normalizedPolicy}
        canSelectDirect={canSelectDirect}
        canSelectRelay={canSelectRelay}
        pluginInstalled={pluginInstalled}
        routeNotices={routeNotices}
        actions={actions}
        onChangePolicy={onChangePolicy}
        onOpenAddresses={onOpenAddresses}
        manualInstall={manualInstall}
        onBindRelay={onBindRelay}
        onOpenCloudLogin={onOpenCloudLogin}
        admittedRelayCount={admittedRelayCount}
        maxRelayGateways={maxRelayGateways}
        onOpenRelayAccess={onOpenRelayAccess}
      />
    </div>
  );
}

export function GatewayPluginUpdateDialogs({
  gateway,
  density,
  mobileSheet,
  actions,
}: {
  gateway: SettingsGatewayItem;
  density: 'desktop' | 'mobile';
  mobileSheet: boolean;
  actions: SettingsActions;
}): React.ReactElement | null {
  const pu = gateway.pluginUpdate;
  if (!pu) return null;
  if (pu.phase === 'consent_required') {
    return (
      <ModalShell
        open
        onOpenChange={(next) => { if (!next) actions.onCancelGatewayPluginConfirm?.(gateway.id); }}
        portal={false}
        mobileSheet={mobileSheet}
        size="md"
        data-testid="gateway-plugin-consent-dialog"
        title={t('settings.pluginUpdateConsentTitle')}
        description={t('settings.pluginUpdateConsentDesc', {
          target: formatPluginVersionOrRef(
            pu.consent?.sha ?? pu.updateTarget ?? pu.latestVersion,
            t('settings.pluginUpdateUnknownVersion'),
          ),
        })}
        footer={
          <>
            <Button density={density} type="button" variant="ghost" size="action" data-testid="gateway-plugin-consent-cancel-btn" onClick={() => actions.onCancelGatewayPluginConfirm?.(gateway.id)}>
              {t('settings.pluginUpdateBtnCancel')}
            </Button>
            <Button density={density} type="button" size="action" data-testid="gateway-plugin-consent-confirm-btn" onClick={() => void actions.onUpdateGatewayPlugin?.(gateway.id, { acceptCapabilities: true })}>
              {t('settings.pluginUpdateBtnConfirmCapabilities')}
            </Button>
          </>
        }
      >
        <ul className="flex flex-col gap-2 font-code text-caption text-foreground">
          {(pu.consent?.deltaLines ?? []).map((line) => (
            <li key={line} className="rounded-card border border-border-subtle bg-card px-3 py-2">{line}</li>
          ))}
        </ul>
      </ModalShell>
    );
  }
  if (pu.phase === 'scan_caution') {
    return (
      <ModalShell
        open
        onOpenChange={(next) => { if (!next) actions.onCancelGatewayPluginConfirm?.(gateway.id); }}
        portal={false}
        mobileSheet={mobileSheet}
        size="md"
        leading={<AlertTriangle size={16} className="text-warning" aria-hidden="true" />}
        data-testid="gateway-plugin-scan-dialog"
        title={t('settings.pluginUpdateScanCautionTitle')}
        description={t('settings.pluginUpdateScanCautionDesc')}
        footer={
          <>
            <Button density={density} type="button" variant="ghost" size="action" data-testid="gateway-plugin-scan-cancel-btn" onClick={() => actions.onCancelGatewayPluginConfirm?.(gateway.id)}>
              {t('settings.pluginUpdateBtnCancel')}
            </Button>
            <Button density={density} type="button" variant="destructive" size="action" data-testid="gateway-plugin-scan-force-btn" onClick={() => void actions.onUpdateGatewayPlugin?.(gateway.id, { acceptCapabilities: true, force: true })}>
              {t('settings.pluginUpdateBtnForceUpdate')}
            </Button>
          </>
        }
      >
        <ul className="flex flex-col gap-2 text-caption text-foreground">
          {(pu.scanFindings ?? []).map((finding, idx) => (
            <li key={`${finding.code ?? 'finding'}-${idx}`} className="rounded-card border border-border-subtle bg-card px-3 py-2">
              <div className="font-semibold">
                {finding.severity ? `${finding.severity} · ` : ''}{finding.category ?? finding.code ?? 'Notice'}
                {finding.path ? ` · ${finding.path}${finding.line ? `:${finding.line}` : ''}` : ''}
              </div>
              <p className="mt-1 text-muted-foreground">{finding.message}</p>
            </li>
          ))}
        </ul>
      </ModalShell>
    );
  }
  return null;
}
