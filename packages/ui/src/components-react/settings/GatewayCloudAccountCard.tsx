import * as React from 'react';
import { ArrowRight, CheckCircle2, ChevronRight, Cloud, LogOut, RefreshCw, Smartphone } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';
import { ModalShell } from '../patterns/ModalShell.js';
import type { RelayAccountSnapshot } from './settingsModel.js';

export interface GatewayCloudAccountCardProps {
  relayAccount?: RelayAccountSnapshot;
  syncedGatewayCount: number;
  onlineRelayCount: number;
  relayGatewayCount?: number;
  admittedRelayCount?: number;
  maxRelayGateways?: number;
  mobileSheet?: boolean;
  hideMobileDevicesButton?: boolean;
  onOpenCloudLogin: () => void;
  onRefresh: () => Promise<void> | void;
  onOpenDevices: () => void;
  onOpenRelayAccess?: () => void;
  onLogout: () => Promise<void> | void;
}

/**
 * Cloud account status below the unified gateway list.
 * - Signed out: single-row summary + compact Sign in / Register CTA on the right.
 * - Signed in: shows email + synced gateway summary + Devices / Sync / Logout (no plan, quota, or URL).
 */
export function GatewayCloudAccountCard({
  relayAccount,
  syncedGatewayCount,
  onlineRelayCount,
  relayGatewayCount = 0,
  admittedRelayCount = 0,
  maxRelayGateways = 0,
  mobileSheet = false,
  hideMobileDevicesButton = false,
  onOpenCloudLogin,
  onRefresh,
  onOpenDevices,
  onOpenRelayAccess,
  onLogout,
}: GatewayCloudAccountCardProps): React.ReactElement {
  const showRelayAccess = Boolean(onOpenRelayAccess && relayGatewayCount > 0 && maxRelayGateways > 0);
  const isOverQuota = relayGatewayCount > maxRelayGateways;
  const density = mobileSheet ? 'mobile' : 'desktop';
  const [logoutOpen, setLogoutOpen] = React.useState(false);
  const [busyLogout, setBusyLogout] = React.useState(false);
  const [lastRefreshedMs, setLastRefreshedMs] = React.useState<number | null>(null);

  const handleRefresh = React.useCallback(async () => {
    await onRefresh();
    setLastRefreshedMs(Date.now());
  }, [onRefresh]);

  const formatSyncTimeLabel = (): string => {
    let latestMs = lastRefreshedMs ?? 0;
    for (const dev of relayAccount?.devices ?? []) {
      if (typeof dev.lastSeenMs === 'number' && dev.lastSeenMs > latestMs) {
        latestMs = dev.lastSeenMs;
      }
    }
    for (const inst of relayAccount?.instances ?? []) {
      if (typeof inst.lastSeenMs === 'number' && inst.lastSeenMs > latestMs) {
        latestMs = inst.lastSeenMs;
      }
    }
    if (!latestMs) return t('settings.gatewayMobileSyncedJustNow');
    const diffMin = Math.floor(Math.max(0, Date.now() - latestMs) / 60_000);
    if (diffMin < 1) return t('settings.gatewayMobileSyncedJustNow');
    if (diffMin < 60) return t('settings.gatewayMobileSyncedMinutesAgo', { count: String(diffMin) });
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return t('settings.gatewayMobileSyncedHoursAgo', { count: String(diffHr) });
    return t('settings.gatewayMobileSyncedDaysAgo', { count: String(Math.floor(diffHr / 24)) });
  };

  if (relayAccount?.status === 'idle') {
    return (
      <div
        className={cn(
          'hf-gw-cloud-card flex items-center gap-3',
          mobileSheet && 'rounded-panel border border-border-subtle bg-card p-4',
        )}
        data-testid="gateway-cloud-checking-card"
      >
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-panel badge-tint-cloud">
          <Cloud size={17} aria-hidden="true" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-body font-semibold text-foreground truncate">
            {t('settings.gatewayCloudPitchTitle')}
          </span>
          <span className="inline-flex items-center gap-2 text-aux text-muted-foreground">
            <RefreshCw size={12} className="shrink-0 animate-spin" aria-hidden="true" />
            <span>{t('settings.gatewayCloudCheckingStatus')}</span>
          </span>
        </div>
      </div>
    );
  }

  const signedIn = relayAccount?.status === 'signed_in';

  if (!signedIn) {
    return (
      <div
        className={cn(
          'hf-gw-cloud-card flex flex-col gap-4',
          !mobileSheet && 'sm:flex-row sm:items-center sm:justify-between',
          mobileSheet && 'rounded-panel border border-border-subtle bg-card p-4',
        )}
        data-testid="gateway-cloud-pitch-card"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-panel badge-tint-cloud">
            <Cloud size={17} aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-body font-semibold text-foreground truncate">
              {t('settings.gatewayCloudPitchTitle')}
            </span>
            <span className="text-aux text-muted-foreground">
              {t('settings.gatewayCloudPitchCompact')}
            </span>
            {relayAccount?.error ? (
              <span className="text-caption text-destructive" data-testid="gateway-cloud-auth-error">
                {relayAccount.error}
              </span>
            ) : null}
          </div>
        </div>
        <Button
          density={density}
          type="button"
          variant="default"
          size={mobileSheet ? 'action' : 'sm'}
          fullWidth
          className={cn('hf-press', !mobileSheet && 'sm:w-auto sm:shrink-0')}
          data-testid="gateway-cloud-login-btn"
          onClick={onOpenCloudLogin}
        >
          <span>{t('settings.gatewayCloudLoginBtnShort')}</span>
          <ArrowRight size={14} aria-hidden="true" />
        </Button>
      </div>
    );
  }

  const activeDevices = new Set(
    (relayAccount?.devices ?? []).filter((d) => d.revokedAtMs === null || d.revokedAtMs === undefined).map((d) => d.deviceId),
  ).size;

  const logoutDialog = (
    <ModalShell
      open={logoutOpen}
      onOpenChange={(next) => !busyLogout && setLogoutOpen(next)}
      portal={false}
      mobileSheet={mobileSheet}
      size="sm"
      maxHeight="none"
      scrollableBody={false}
      showClose={false}
      data-testid="gateway-logout-confirm-dialog"
      title={t('settings.gatewayCloudLogoutConfirmTitle')}
      description={t('settings.gatewayCloudLogoutConfirmDesc')}
      footer={
        <>
          <Button
            density={density}
            type="button"
            variant="ghost"
            size="sm"
            disabled={busyLogout}
            onClick={() => setLogoutOpen(false)}
          >
            {t('settings.cancel')}
          </Button>
          <Button
            density={density}
            type="button"
            variant="destructive"
            size="sm"
            disabled={busyLogout}
            data-testid="gateway-logout-confirm-btn"
            onClick={async () => {
              setBusyLogout(true);
              try {
                await onLogout();
                setLogoutOpen(false);
              } finally {
                setBusyLogout(false);
              }
            }}
          >
            {t('settings.relayLogoutBtn')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 rounded-card border border-border-subtle bg-secondary/50 px-3 py-2 text-caption text-secondary-foreground">
        <span className="font-medium text-foreground">{t('settings.gatewayCloudLogoutImpactTitle')}</span>
        <span>· {t('settings.gatewayCloudLogoutImpactKeep')}</span>
        <span>· {t('settings.gatewayCloudLogoutImpactClear')}</span>
      </div>
    </ModalShell>
  );

  if (mobileSheet) {
    return (
      <div
        className="divide-y divide-border-subtle overflow-hidden rounded-panel border border-border-subtle bg-card"
        data-testid="gateway-cloud-signedin-card"
      >
        <button
          type="button"
          data-card-option="true"
          disabled={Boolean(relayAccount?.busy)}
          data-testid="cloud-logout-btn"
          onClick={() => setLogoutOpen(true)}
          className="hf-press flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-card-hover active:bg-card-active disabled:pointer-events-none disabled:opacity-60"
        >
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-panel badge-tint-cloud">
            <Cloud size={18} aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-body font-semibold text-foreground">
              {t('settings.gatewayMobileCloudBrand')}
            </span>
            <span className="truncate text-aux text-muted-foreground" data-testid="gateway-cloud-email">
              {relayAccount?.email}
            </span>
          </div>
          <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>

        {relayAccount?.error ? (
          <div className="px-4 py-2 text-caption text-destructive" data-testid="gateway-cloud-auth-error">
            {relayAccount.error}
          </div>
        ) : null}

        <div className="flex min-h-11 items-center justify-between gap-2 px-4 py-1">
          <div className="flex min-w-0 flex-1 items-center gap-2" data-testid="gateway-cloud-summary">
            <CheckCircle2 size={15} className="shrink-0 text-success" aria-hidden="true" />
            <span className="shrink-0 text-aux font-medium text-success">
              {t('settings.gatewayMobileCloudSynced')}
            </span>
            <span className="min-w-0 truncate text-aux tabular-nums text-muted-foreground">
              {formatSyncTimeLabel()}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {!hideMobileDevicesButton ? (
              <Button
                density="mobile"
                type="button"
                variant="ghost"
                size="icon-sm"
                className="hf-press shrink-0"
                aria-label={t('settings.gatewaySubpageDevices')}
                data-testid="gateway-open-devices-btn"
                onClick={onOpenDevices}
              >
                <Smartphone size={15} aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              density="mobile"
              type="button"
              variant="ghost"
              size="icon-sm"
              className="hf-press shrink-0"
              disabled={Boolean(relayAccount?.busy)}
              aria-label={t('settings.relayRefreshBtn')}
              data-testid="cloud-refresh-btn"
              onClick={() => void handleRefresh()}
            >
              <RefreshCw
                size={15}
                className={relayAccount?.busy ? 'animate-spin' : undefined}
                aria-hidden="true"
              />
            </Button>
          </div>
        </div>

        {showRelayAccess ? (
          <button
            type="button"
            data-card-option="true"
            data-settings-anchor="gateway-relay-access"
            data-testid="gateway-open-relay-access-btn"
            onClick={onOpenRelayAccess}
            className="hf-press flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left transition-colors hover:bg-card-hover active:bg-card-active"
          >
            <span className="min-w-0 truncate text-aux font-medium text-foreground">
              {t('settings.gatewayMobileRelayAccessRow')}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <span
                className={cn(
                  'font-code text-aux tabular-nums',
                  isOverQuota ? 'font-medium text-warning' : 'text-muted-foreground',
                )}
              >
                {admittedRelayCount} / {maxRelayGateways}
              </span>
              <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            </span>
          </button>
        ) : null}

        {logoutDialog}
      </div>
    );
  }

  return (
    <div
      className="hf-gw-cloud-card flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
      data-testid="gateway-cloud-signedin-card"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-panel badge-tint-cloud">
          <Cloud size={17} aria-hidden="true" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-body font-semibold text-foreground" data-testid="gateway-cloud-email">
            {relayAccount?.email}
          </span>
          <span className="text-aux text-muted-foreground tabular-nums" data-testid="gateway-cloud-summary">
            {t('settings.gatewayCloudSignedInSummary', {
              count: String(syncedGatewayCount),
              online: String(onlineRelayCount),
            })}
          </span>
          {relayAccount?.error ? (
            <span className="text-caption text-destructive" data-testid="gateway-cloud-auth-error">
              {relayAccount.error}
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 sm:w-auto sm:shrink-0 sm:justify-end sm:pt-0">
        {showRelayAccess ? (
          <Button
            density={density}
            type="button"
            variant="outline"
            size="xs"
            className="hf-press whitespace-nowrap tabular-nums"
            data-settings-anchor="gateway-relay-access"
            data-testid="gateway-open-relay-access-btn"
            onClick={onOpenRelayAccess}
          >
            {isOverQuota ? <span className="size-1 rounded-full bg-warning" aria-hidden="true" /> : null}
            <span>
              {t('settings.gatewayCloudRelayAccessBtn', {
                admitted: String(admittedRelayCount),
                limit: String(maxRelayGateways),
              })}
            </span>
          </Button>
        ) : null}
        <Button
          density={density}
          type="button"
          variant="outline"
          size="xs"
          className="hf-press whitespace-nowrap tabular-nums"
          data-testid="gateway-open-devices-btn"
          onClick={onOpenDevices}
        >
          <Smartphone size={12} aria-hidden="true" />
          <span>{t('settings.gatewayCloudDevicesBtn', { count: String(activeDevices) })}</span>
        </Button>
        <div className="flex items-center gap-2">
          <Button
            density={density}
            type="button"
            variant="outline"
            size="xs"
            className="hf-press whitespace-nowrap"
            disabled={Boolean(relayAccount?.busy)}
            data-testid="cloud-refresh-btn"
            onClick={() => void handleRefresh()}
          >
            <RefreshCw
              size={12}
              className={relayAccount?.busy ? 'animate-spin' : undefined}
              aria-hidden="true"
            />
            <span>{t('settings.relayRefreshBtn')}</span>
          </Button>
          <Button
            density={density}
            type="button"
            variant="ghost"
            size="xs"
            className="hf-press whitespace-nowrap"
            disabled={Boolean(relayAccount?.busy)}
            data-testid="cloud-logout-btn"
            onClick={() => setLogoutOpen(true)}
          >
            <LogOut size={12} aria-hidden="true" />
            <span>{t('settings.relayLogoutBtn')}</span>
          </Button>
        </div>
      </div>

      {logoutDialog}
    </div>
  );
}
