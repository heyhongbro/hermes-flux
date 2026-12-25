import * as React from 'react';
import { Info, Lock, Plus } from 'lucide-react';
import { evaluateGatewayRelayAccess, type GatewayRelayUnavailableReason } from '@hermes-flux/core';
import { getLocale, t, type I18nKey } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Switch } from '../primitives/Switch.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import {
  endpointKindLabelKey,
  type RelayEndpointView,
  type RelayRoutePolicyView,
  type SettingsGatewayItem,
} from './settingsModel.js';

export interface GatewayRouteSectionProps {
  gateway: SettingsGatewayItem;
  density: 'desktop' | 'mobile';
  cloudSignedIn: boolean;
  canInstallDirectly?: boolean;
  hasRelay: boolean;
  isEnabled: boolean;
  busy: boolean;
  directEndpoints: readonly RelayEndpointView[];
  normalizedPolicy: 'auto' | 'direct-only' | 'relay-only';
  policyDescKey: I18nKey;
  undoDelete: { endpoint: RelayEndpointView; prevEndpoints?: readonly RelayEndpointView[]; prevPolicy?: RelayRoutePolicyView; index?: number } | null;
  normalizeUrl: (raw: string) => string;
  onChangePolicy: (policy: RelayRoutePolicyView) => void;
  onAddAddress: () => void;
  onEditAddress: (ep: RelayEndpointView) => void;
  onRemoveAddress: (ep: RelayEndpointView) => void;
  onUndoRemoveAddress: () => void;
  onBindRelay: () => void;
  onOpenCloudLogin?: () => void;
  admittedRelayCount?: number;
  maxRelayGateways?: number;
  onToggleRelayAccess?: (nextEnabled: boolean) => void;
  onOpenRelayAccess?: () => void;
}

const RELAY_UNAVAILABLE_REASON_KEYS: Record<GatewayRelayUnavailableReason, I18nKey> = {
  not_signed_in: 'settings.gatewayMobileRelayUnavailNotSignedIn',
  not_signed_in_only: 'settings.gatewayMobileRelayUnavailNotSignedInOnly',
  relay_paused: 'settings.gatewayRelayUnavailPaused',
  offline: 'settings.gatewayDesktopRouteOfflineFallback',
  not_bound: 'settings.gatewayMobileRelayUnavailNotBound',
  no_plugin: 'settings.gatewayMobileRelayUnavailNoPlugin',
  manual_fallback: 'settings.directInstallFallbackBanner',
};

/**
 * Desktop flat-frameless Gateway Detail sections:
 * - Section 1: Access Route (always visible SegmentedControl + Design 2.0 20px-aligned Info notice bar)
 * - Section 2: Direct Addresses (standalone section separated by 1px hairline)
 */
export function GatewayRouteSection({
  gateway,
  density,
  cloudSignedIn,
  canInstallDirectly,
  hasRelay,
  isEnabled,
  busy,
  directEndpoints,
  normalizedPolicy,
  policyDescKey,
  undoDelete,
  normalizeUrl,
  onChangePolicy,
  onAddAddress,
  onEditAddress,
  onRemoveAddress,
  onUndoRemoveAddress,
  onBindRelay,
  onOpenCloudLogin,
  admittedRelayCount = 0,
  maxRelayGateways = 2,
  onToggleRelayAccess,
  onOpenRelayAccess,
}: GatewayRouteSectionProps): React.ReactElement {
  const access = evaluateGatewayRelayAccess({
    cloudSignedIn,
    hasRelay,
    relayEnabled: gateway.relayEnabled,
    status: gateway.status,
    activeRouteKind: gateway.activeRouteKind,
    routeKind: gateway.routeKind,
    url: gateway.url,
    activeEndpointUrl: gateway.activeEndpointUrl,
    pluginUpdate: gateway.pluginUpdate,
    hasDirectInstallAction: canInstallDirectly,
  });
  const isRelayPaused = Boolean(hasRelay && gateway.relayEnabled === false);
  const isRelayQuotaFull = maxRelayGateways > 0 && admittedRelayCount >= maxRelayGateways;
  const pluginInstalled = access.pluginInstalled;
  const canSelectRelay = access.canSelectRelay;
  const canSelectDirect = directEndpoints.length > 0;
  const isPinnedRoute = (gateway.routePolicy ?? 'auto').startsWith('pinned:');
  const canInstall = canInstallDirectly ?? access.directInstallEligibility.eligible;
  const effectiveReason: GatewayRelayUnavailableReason | null =
    access.unavailableReason === 'no_plugin' && !canInstall
      ? 'manual_fallback'
      : access.unavailableReason;
  const relayUnavailableReasonKey: I18nKey = effectiveReason
    ? RELAY_UNAVAILABLE_REASON_KEYS[effectiveReason]
    : 'settings.gatewayMobileRelayUnavailNoPlugin';

  const triggerRelayAction = (): void => {
    if (effectiveReason === 'relay_paused') {
      if (!isRelayQuotaFull && onToggleRelayAccess) {
        onToggleRelayAccess(true);
      } else {
        onOpenRelayAccess?.();
      }
      return;
    }
    if (!cloudSignedIn && onOpenCloudLogin) {
      onOpenCloudLogin();
      return;
    }
    onBindRelay();
  };

  interface RouteNoticeItem {
    testId: string;
    text: string;
    ctaLabel?: string;
    ctaTestId?: string;
    onCta?: () => void;
  }

  const notices: RouteNoticeItem[] = [];
  if (isPinnedRoute) {
    notices.push({
      testId: 'gateway-desktop-pinned-override-hint',
      text: t('settings.gatewayMobilePinnedOverrideHint'),
    });
  }
  if (!canSelectDirect) {
    notices.push({
      testId: 'gateway-desktop-direct-unavail-hint',
      text: t('settings.gatewayMobileDirectUnavailHint'),
      ctaLabel: t('settings.gatewayAddressAddBtn'),
      onCta: onAddAddress,
    });
  }
  if (!canSelectRelay) {
    const isPausedReason = effectiveReason === 'relay_paused';
    notices.push({
      testId: 'gateway-desktop-relay-unavail-hint',
      text: t(relayUnavailableReasonKey),
      ctaLabel: isPausedReason
        ? !isRelayQuotaFull && onToggleRelayAccess
          ? t('settings.gatewayEnableRelayAccessBtn')
          : t('settings.gatewaySwitchRelayAccessBtn')
        : !cloudSignedIn
          ? t('settings.gatewayDesktopRouteLoginCta')
          : pluginInstalled
            ? t('settings.gatewayMobileRelayGuideStep2BindCta')
            : !canInstall
              ? t('settings.directInstallManualBtn')
              : t('settings.gatewayDesktopRouteDirectInstallCta'),
      ctaTestId: isPausedReason ? 'gateway-manage-relay-access-cta' : 'gateway-manage-bind-relay-btn',
      onCta: triggerRelayAction,
    });
  }

  return (
    <>
      {/* Section 1: Access Route (Flat Frameless, Standalone) */}
      <section
        className="flex flex-col gap-3"
        data-testid="gateway-desktop-route-section"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-body font-semibold text-foreground">{t('settings.cloudRoutesBtn')}</span>
            <p className="text-aux text-muted-foreground">{t(policyDescKey)}</p>
          </div>
          <SegmentedControl
            density={density}
            variant="compact"
            fullWidth={density === 'desktop'}
            className={density === 'desktop' ? (!/^zh(?:-|$)/i.test(getLocale()) ? 'w-76 max-w-full shrink-0' : 'w-64 max-w-full shrink-0') : undefined}
            disabled={busy}
            ariaLabel={t('settings.cloudRoutesBtn')}
            value={normalizedPolicy}
            options={[
              {
                value: 'auto',
                label: t('settings.cloudRoutePolicyAuto'),
                testId: 'gateway-desktop-route-opt-auto',
              },
              {
                value: 'direct-only',
                label: t('settings.cloudRoutePolicyDirectOnly'),
                icon: !canSelectDirect ? <Lock size={12} aria-hidden="true" /> : undefined,
                disabled: !canSelectDirect || busy,
                onDisabledClick: !canSelectDirect ? onAddAddress : undefined,
                testId: 'gateway-desktop-route-opt-direct-only',
              },
              {
                value: 'relay-only',
                label: t('settings.cloudRoutePolicyRelayOnly'),
                icon: !canSelectRelay ? <Lock size={12} aria-hidden="true" /> : undefined,
                disabled: !canSelectRelay || busy,
                onDisabledClick: !canSelectRelay ? triggerRelayAction : undefined,
                testId: 'gateway-desktop-route-opt-relay-only',
              },
            ]}
            onChange={(policy) => onChangePolicy(policy as RelayRoutePolicyView)}
          />
        </div>

        {notices.length > 0 ? (
          <div
            data-testid="gateway-desktop-route-notices"
            className="flex flex-col gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2"
          >
            {notices.map((notice) => (
              <div
                key={notice.testId}
                data-testid={notice.testId}
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <p className="flex min-w-0 flex-1 items-start gap-2 text-aux font-normal leading-5 text-secondary-foreground">
                  <span className="inline-flex h-5 shrink-0 items-center text-info" aria-hidden="true">
                    <Info size={14} />
                  </span>
                  <span>{notice.text}</span>
                </p>
                {notice.ctaLabel && notice.onCta ? (
                  <Button
                    density={density}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="hf-press shrink-0"
                    disabled={busy}
                    data-testid={notice.ctaTestId}
                    onClick={notice.onCta}
                  >
                    {notice.ctaLabel}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {((onToggleRelayAccess || onOpenRelayAccess) && (access.canSelectRelay || access.unavailableReason === 'relay_paused')) ? (
          <div
            data-settings-anchor="gateway-relay-access"
            data-testid="gateway-detail-relay-access-row"
            className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-aux font-medium text-foreground">
                {t('settings.gatewayRelayAccessRowLabel')}
              </span>
              <span className="text-caption text-muted-foreground">
                {isRelayPaused && isRelayQuotaFull
                  ? t('settings.gatewayRelayAccessRowHintFull', {
                      admitted: String(admittedRelayCount),
                      limit: String(maxRelayGateways),
                    })
                  : isRelayPaused
                    ? t('settings.gatewayRelayAccessRowHintOff')
                    : t('settings.gatewayRelayAccessRowHintOn')}
              </span>
            </div>
            {isRelayPaused && isRelayQuotaFull && onOpenRelayAccess ? (
              <Button
                density={density}
                type="button"
                variant="outline"
                size="xs"
                className="hf-press shrink-0"
                disabled={busy}
                data-testid="gateway-detail-switch-relay-btn"
                onClick={onOpenRelayAccess}
              >
                {t('settings.gatewaySwitchRelayAccessBtn')}
              </Button>
            ) : onToggleRelayAccess ? (
              <Switch
                density={density}
                checked={!isRelayPaused}
                disabled={busy}
                aria-label={`${t('settings.gatewayRelayAccessRowLabel')} ${gateway.name}`}
                data-testid="gateway-detail-relay-access-switch"
                onCheckedChange={(checked) => onToggleRelayAccess(checked)}
              />
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Section 2: Direct Addresses (Flat Frameless, Standalone) */}
      <section
        className="flex flex-col gap-3 border-t border-border-subtle pt-4"
        data-testid="gateway-desktop-addresses-section"
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body font-semibold text-foreground">
                {t('settings.gatewayMobileDirectAddrRow')}
              </span>
            </div>
            <Button
              density={density}
              type="button"
              variant="outline"
              size="xs"
              className="hf-press"
              disabled={busy}
              data-testid="gateway-manage-add-address-btn"
              onClick={onAddAddress}
            >
              <Plus size={12} aria-hidden="true" />
              <span>{t('settings.gatewayAddressAddBtn')}</span>
            </Button>
          </div>
          <p className="text-aux text-muted-foreground">{t('settings.gatewayAddressesHint')}</p>
        </div>

        {undoDelete ? (
          <div
            data-testid="gateway-manage-undo-banner"
            className="flex items-center justify-between gap-3 rounded-card border border-border bg-secondary/70 px-3 py-2 text-aux"
          >
            <span className="min-w-0 truncate text-foreground">
              {t('settings.gatewayAddressDeletedUndo', { addr: undoDelete.endpoint.url })}
            </span>
            <Button
              density={density}
              type="button"
              variant="outline"
              size="xs"
              className="hf-press shrink-0"
              disabled={busy}
              data-testid="gateway-manage-undo-btn"
              onClick={onUndoRemoveAddress}
            >
              {t('settings.gatewayUndoBtn')}
            </Button>
          </div>
        ) : null}

        {directEndpoints.length > 0 ? (
          <div className="flex flex-col gap-2">
            {directEndpoints.map((ep) => {
              const disableDel = busy || (directEndpoints.length <= 1 && !hasRelay);
              const isEndpointActive =
                gateway.status === 'connected' &&
                isEnabled &&
                gateway.activeRouteKind !== 'relay' &&
                normalizeUrl(gateway.activeEndpointUrl || gateway.url) === normalizeUrl(ep.url);
              const isPinned = gateway.routePolicy === `pinned:${ep.id}`;
              return (
                <div
                  key={ep.id}
                  className={density === 'mobile' ? 'flex flex-col gap-1 text-aux' : 'flex items-center justify-between gap-2 text-aux'}
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    {isEndpointActive ? (
                      <span
                        className="size-2 shrink-0 rounded-full bg-success"
                        data-testid={`gateway-manage-active-addr-${ep.id}`}
                        aria-label={t('settings.gatewayConnected')}
                      />
                    ) : null}
                    <span className="max-w-full break-all rounded-full bg-secondary px-2 text-aux font-medium text-secondary-foreground">
                      {ep.label || t(endpointKindLabelKey(ep.kind))}
                    </span>
                    {isPinned ? (
                      <span className="shrink-0 text-micro font-medium text-info">
                        {t('settings.gatewayRoutePinnedBadge')}
                      </span>
                    ) : null}
                    <span className="min-w-0 break-all font-code text-foreground">{ep.url}</span>
                  </div>
                  <div className="flex shrink-0 items-center justify-end gap-1">
                    {directEndpoints.length > 1 || hasRelay ? (
                      <Button
                        density={density}
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        data-testid={`gateway-manage-pin-addr-${ep.id}`}
                        onClick={() =>
                          onChangePolicy(
                            isPinned ? 'auto' : (`pinned:${ep.id}` as RelayRoutePolicyView),
                          )
                        }
                      >
                        {isPinned ? t('settings.gatewayRouteUnpinAction') : t('settings.gatewayRoutePinAction')}
                      </Button>
                    ) : null}
                    <Button
                      density={density}
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      aria-label={t('settings.gatewayEditBtn')}
                      data-testid={`gateway-manage-edit-addr-${ep.id}`}
                      onClick={() => onEditAddress(ep)}
                    >
                      {t('settings.gatewayEditBtn')}
                    </Button>
                    <Button
                      density={density}
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={disableDel}
                      aria-label={t('settings.gatewayRemoveBtn')}
                      data-testid={`gateway-manage-del-addr-${ep.id}`}
                      onClick={() => onRemoveAddress(ep)}
                    >
                      {t('settings.gatewayRemoveBtn')}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-aux text-muted-foreground">{t('settings.gatewayAddressesEmptyHint')}</p>
        )}
      </section>
    </>
  );
}
