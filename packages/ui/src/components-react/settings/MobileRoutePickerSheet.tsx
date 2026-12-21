import * as React from 'react';
import {
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Info,
  Lock,
  Network,
  Zap,
} from 'lucide-react';
import { isDirectRelayInstallEligible } from '@hermes-flux/core';
import { cn } from '../../lib/utils.js';
import { t, type I18nKey } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { GatewayDirectInstallModal } from './GatewayDirectInstallModal.js';
import type { RelayRoutePolicyView, SettingsActions, SettingsGatewayItem } from './settingsModel.js';

export type MobileRouteSheetView = 'closed' | 'picker' | 'relay-guide' | 'direct-install';

export interface MobileRoutePickerSheetProps {
  view: MobileRouteSheetView;
  onViewChange: (view: MobileRouteSheetView) => void;
  gateway: SettingsGatewayItem;
  cloudSignedIn: boolean;
  busy: boolean;
  normalizedPolicy: 'auto' | 'direct-only' | 'relay-only';
  canSelectDirect: boolean;
  canSelectRelay: boolean;
  pluginInstalled: boolean;
  routeNotices: ReadonlyArray<{ testId: string; text: string }>;
  actions: SettingsActions;
  onChangePolicy: (policy: RelayRoutePolicyView) => void;
  onOpenAddresses: () => void;
  onBindRelay: () => void;
  onOpenCloudLogin?: () => void;
}

export function MobileRoutePickerSheet({
  view,
  onViewChange,
  gateway,
  cloudSignedIn,
  busy,
  normalizedPolicy,
  canSelectDirect,
  canSelectRelay,
  pluginInstalled,
  routeNotices,
  actions,
  onChangePolicy,
  onOpenAddresses,
  onBindRelay,
  onOpenCloudLogin,
}: MobileRoutePickerSheetProps): React.ReactElement {
  const eligibility = isDirectRelayInstallEligible({
    status: gateway.status,
    activeRouteKind: gateway.activeRouteKind,
    routeKind: gateway.routeKind,
    hasRelay: gateway.hasRelay,
    url: gateway.url,
    activeEndpointUrl: gateway.activeEndpointUrl,
    pluginUpdate: gateway.pluginUpdate,
  });
  const canDirectInstall = Boolean(cloudSignedIn && eligibility.eligible && actions.onStartDirectRelayInstall);
  const installState = gateway.relayInstall;
  const installPhase = installState?.phase ?? (eligibility.mode === 'bind_only' ? 'bind_only' : 'ready');
  const isBindOnly = (installState?.mode ?? eligibility.mode) === 'bind_only';
  const isInstallRunning =
    view === 'direct-install' &&
    (installPhase === 'installing' || installPhase === 'restarting' || installPhase === 'enrolling');
  const isInstallTerminal =
    installPhase === 'done' ||
    installPhase === 'failed' ||
    installPhase === 'conflict_409' ||
    installPhase === 'scan_blocked';

  const closeAndResetIfTerminal = React.useCallback(() => {
    if (view === 'direct-install' && isInstallTerminal) {
      actions.onResetDirectRelayInstall?.(gateway.id);
    }
    onViewChange('closed');
  }, [actions, gateway.id, isInstallTerminal, onViewChange, view]);

  const directInstallTitleKey: I18nKey =
    installPhase === 'done'
      ? 'settings.directInstallDoneTitle'
      : installPhase === 'conflict_409'
        ? 'settings.directInstallConflictTitle'
        : installPhase === 'consent_required'
          ? 'settings.directInstallConsentTitle'
          : installPhase === 'scan_caution'
            ? 'settings.directInstallScanCautionTitle'
            : installPhase === 'scan_blocked'
              ? 'settings.directInstallScanBlockedTitle'
              : installPhase === 'failed'
                ? 'settings.pluginUpdateStatusFailed'
                : isBindOnly
                  ? 'settings.directInstallBindTitle'
                  : 'settings.directInstallTitle';

  const directInstallDescKey: I18nKey =
    installPhase === 'done'
      ? 'settings.directInstallDoneDesc'
      : installPhase === 'conflict_409'
        ? 'settings.directInstallConflictDesc'
        : installPhase === 'consent_required'
          ? 'settings.directInstallConsentDesc'
          : installPhase === 'scan_caution'
            ? 'settings.directInstallScanCautionDesc'
            : installPhase === 'scan_blocked'
              ? 'settings.directInstallScanBlockedDesc'
              : installPhase === 'failed'
                ? 'settings.directInstallErrorGeneric'
                : isBindOnly
                  ? 'settings.directInstallBindDesc'
                  : 'settings.directInstallDesc';

  const titleKey: I18nKey =
    view === 'direct-install'
      ? directInstallTitleKey
      : view === 'relay-guide'
        ? 'settings.gatewayMobileRelayGuideTitle'
        : 'settings.gatewayMobileRoutePickerTitle';

  const descKey: I18nKey =
    view === 'direct-install'
      ? directInstallDescKey
      : view === 'relay-guide'
        ? 'settings.gatewayMobileRelayGuideDesc'
        : 'settings.gatewayMobileRoutePickerDesc';

  return (
    <ModalShell
      open={view !== 'closed'}
      onOpenChange={(next) => {
        if (!next && !isInstallRunning) {
          closeAndResetIfTerminal();
        }
      }}
      portal={false}
      mobileSheet
      size="sm"
      maxHeight="none"
      scrollableBody={false}
      showClose={false}
      data-testid={
        view === 'direct-install'
          ? 'gateway-mobile-direct-install-sheet'
          : view === 'relay-guide'
            ? 'gateway-mobile-relay-guide-sheet'
            : 'gateway-mobile-route-picker-sheet'
      }
      title={t(titleKey)}
      description={t(descKey)}
      footer={
        view === 'direct-install' ? undefined : view === 'relay-guide' ? (
          <>
            <Button
              density="mobile"
              type="button"
              variant="ghost"
              size="sm"
              data-testid="gateway-relay-guide-back-btn"
              onClick={() => onViewChange('picker')}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>{t('settings.gatewayMobilePolicyLabel')}</span>
            </Button>
            <Button
              density="mobile"
              type="button"
              variant="ghost"
              size="sm"
              data-testid="gateway-relay-guide-close-btn"
              onClick={closeAndResetIfTerminal}
            >
              {t('settings.cancel')}
            </Button>
          </>
        ) : (
          <Button
            density="mobile"
            type="button"
            variant="ghost"
            size="sm"
            data-testid="gateway-route-picker-close-btn"
            onClick={closeAndResetIfTerminal}
          >
            {t('settings.cancel')}
          </Button>
        )
      }
    >
      {view === 'direct-install' ? (
        <GatewayDirectInstallModal
          open
          presentation="inline-sheet"
          density="mobile"
          gateway={gateway}
          actions={actions}
          onClose={closeAndResetIfTerminal}
          onBack={() => {
            if (!isInstallRunning) {
              if (isInstallTerminal) {
                actions.onResetDirectRelayInstall?.(gateway.id);
              }
              onViewChange('picker');
            }
          }}
          onSwitchToManualInstall={() => {
            closeAndResetIfTerminal();
            onBindRelay();
          }}
          onSwitchPolicy={(policy) => {
            onChangePolicy(policy);
            closeAndResetIfTerminal();
          }}
        />
      ) : view === 'picker' ? (
        <div className="flex flex-col gap-3">
          {routeNotices.length > 0 ? (
            <div
              data-testid="gateway-mobile-route-notices"
              className="flex flex-col gap-2 rounded-card border border-border-subtle bg-secondary/60 px-3 py-2"
            >
              {routeNotices.map((notice) => (
                <p
                  key={notice.testId}
                  data-testid={notice.testId}
                  className="flex items-start gap-2 text-caption font-normal leading-5 text-secondary-foreground"
                >
                  <span className="inline-flex h-5 shrink-0 items-center text-info" aria-hidden="true">
                    <Info size={14} />
                  </span>
                  <span>{notice.text}</span>
                </p>
              ))}
            </div>
          ) : null}

          <div className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-secondary/40">
            <button
              type="button"
              data-card-option="true"
              data-testid="gateway-route-opt-auto"
              aria-pressed={normalizedPolicy === 'auto'}
              disabled={busy}
              onClick={() => {
                onChangePolicy('auto');
                onViewChange('closed');
              }}
              className={cn(
                'hf-press flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active',
                normalizedPolicy === 'auto' && 'bg-info/10',
              )}
            >
              <span
                className={cn(
                  'inline-flex size-8 shrink-0 items-center justify-center rounded-card border',
                  normalizedPolicy === 'auto'
                    ? 'border-info/50 bg-info/15 text-info'
                    : 'border-border-subtle bg-card text-muted-foreground',
                )}
              >
                <Zap size={16} aria-hidden="true" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className={cn('text-body font-medium', normalizedPolicy === 'auto' ? 'text-info' : 'text-foreground')}>
                    {t('settings.cloudRoutePolicyAuto')}
                  </span>
                  {normalizedPolicy === 'auto' ? <Check size={16} className="shrink-0 text-info" aria-hidden="true" /> : null}
                </div>
                <p className="text-caption leading-snug text-muted-foreground">
                  {t('settings.gatewayRoutePolicyDescAuto')}
                </p>
              </div>
            </button>

            <button
              type="button"
              data-card-option="true"
              data-testid="gateway-route-opt-direct-only"
              aria-pressed={canSelectDirect && normalizedPolicy === 'direct-only'}
              data-option-disabled={!canSelectDirect ? 'true' : undefined}
              disabled={busy}
              onClick={() => {
                if (!canSelectDirect) {
                  onViewChange('closed');
                  onOpenAddresses();
                  return;
                }
                onChangePolicy('direct-only');
                onViewChange('closed');
              }}
              className={cn(
                'hf-press flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active',
                canSelectDirect && normalizedPolicy === 'direct-only' && 'bg-info/10',
              )}
            >
              <span
                className={cn(
                  'inline-flex size-8 shrink-0 items-center justify-center rounded-card border',
                  canSelectDirect && normalizedPolicy === 'direct-only'
                    ? 'border-info/50 bg-info/15 text-info'
                    : 'border-border-subtle bg-card text-muted-foreground',
                )}
              >
                {canSelectDirect ? <Network size={16} aria-hidden="true" /> : <Lock size={16} aria-hidden="true" />}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      'text-body font-medium',
                      !canSelectDirect
                        ? 'text-muted-foreground'
                        : normalizedPolicy === 'direct-only'
                          ? 'text-info'
                          : 'text-foreground',
                    )}
                  >
                    {t('settings.cloudRoutePolicyDirectOnly')}
                  </span>
                  {canSelectDirect && normalizedPolicy === 'direct-only' ? (
                    <Check size={16} className="shrink-0 text-info" aria-hidden="true" />
                  ) : !canSelectDirect ? (
                    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-caption font-medium text-info">
                      <span>{t('settings.gatewayMobileDirectAddCta')}</span>
                      <ChevronRight size={14} aria-hidden="true" />
                    </span>
                  ) : null}
                </div>
                <p className="text-caption leading-snug text-muted-foreground">
                  {t('settings.gatewayRoutePolicyDescDirect')}
                </p>
              </div>
            </button>

            <button
              type="button"
              data-card-option="true"
              data-testid="gateway-route-opt-relay-only"
              aria-pressed={canSelectRelay && normalizedPolicy === 'relay-only'}
              data-option-disabled={!canSelectRelay ? 'true' : undefined}
              disabled={busy}
              onClick={() => {
                if (!canSelectRelay) {
                  onViewChange(canDirectInstall ? 'direct-install' : 'relay-guide');
                  return;
                }
                onChangePolicy('relay-only');
                onViewChange('closed');
              }}
              className={cn(
                'hf-press flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active',
                canSelectRelay && normalizedPolicy === 'relay-only' && 'bg-info/10',
              )}
            >
              <span
                className={cn(
                  'inline-flex size-8 shrink-0 items-center justify-center rounded-card border',
                  canSelectRelay && normalizedPolicy === 'relay-only'
                    ? 'border-info/50 bg-info/15 text-info'
                    : 'border-border-subtle bg-card text-muted-foreground',
                )}
              >
                {canSelectRelay ? <Cloud size={16} aria-hidden="true" /> : <Lock size={16} aria-hidden="true" />}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      'text-body font-medium',
                      !canSelectRelay
                        ? 'text-muted-foreground'
                        : normalizedPolicy === 'relay-only'
                          ? 'text-info'
                          : 'text-foreground',
                    )}
                  >
                    {t('settings.cloudRoutePolicyRelayOnly')}
                  </span>
                  {canSelectRelay && normalizedPolicy === 'relay-only' ? (
                    <Check size={16} className="shrink-0 text-info" aria-hidden="true" />
                  ) : !canSelectRelay ? (
                    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-caption font-medium text-info">
                      <span>{t('settings.gatewayMobileRelayEnableCta')}</span>
                      <ChevronRight size={14} aria-hidden="true" />
                    </span>
                  ) : null}
                </div>
                <p className="text-caption leading-snug text-muted-foreground">
                  {t('settings.gatewayRoutePolicyDescRelay')}
                </p>
              </div>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div
            data-testid="gateway-relay-guide-step1"
            className="flex flex-col gap-2 rounded-panel border border-border-subtle bg-secondary/40 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-body font-semibold text-foreground">
                {t('settings.gatewayMobileRelayGuideStep1Title')}
              </span>
              {cloudSignedIn ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-caption font-medium text-success">
                  <Check size={14} aria-hidden="true" />
                  <span>{t('settings.gatewayMobileRelayGuideStep1Done')}</span>
                </span>
              ) : null}
            </div>
            {!cloudSignedIn ? (
              <>
                <p className="text-caption text-muted-foreground">
                  {t('settings.gatewayMobileRelayGuideStep1Desc')}
                </p>
                {onOpenCloudLogin ? (
                  <Button
                    density="mobile"
                    type="button"
                    variant="default"
                    size="sm"
                    data-testid="gateway-relay-guide-login-btn"
                    onClick={() => {
                      onViewChange('closed');
                      onOpenCloudLogin();
                    }}
                  >
                    <Cloud size={14} aria-hidden="true" />
                    <span>{t('settings.gatewayMobileRelayGuideStep1Cta')}</span>
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>

          <div
            data-testid="gateway-relay-guide-step2"
            className="flex flex-col gap-2 rounded-panel border border-border-subtle bg-secondary/40 p-4"
          >
            <span className="text-body font-semibold text-foreground">
              {t('settings.gatewayMobileRelayGuideStep2Title')}
            </span>
            <p className="text-caption text-muted-foreground">
              {t(
                pluginInstalled
                  ? 'settings.gatewayMobileRelayGuideStep2DescUnbound'
                  : 'settings.gatewayMobileRelayGuideStep2DescNoPlugin',
              )}
            </p>
            {cloudSignedIn ? (
              <Button
                density="mobile"
                type="button"
                variant="default"
                size="sm"
                data-testid="gateway-relay-guide-bind-btn"
                onClick={() => {
                  if (canDirectInstall) {
                    onViewChange('direct-install');
                    return;
                  }
                  onViewChange('closed');
                  onBindRelay();
                }}
              >
                <Box size={14} aria-hidden="true" />
                <span>
                  {t(
                    pluginInstalled
                      ? 'settings.gatewayMobileRelayGuideStep2BindCta'
                      : 'settings.gatewayMobileRelayGuideStep2Cta',
                  )}
                </span>
              </Button>
            ) : (
              <p className="text-caption text-muted-foreground">
                {t('settings.gatewayMobileRelayGuideStep2NeedLogin')}
              </p>
            )}
          </div>
        </div>
      )}
    </ModalShell>
  );
}
