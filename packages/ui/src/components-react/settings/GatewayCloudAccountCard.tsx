import * as React from 'react';
import { ArrowRight, Cloud, LogOut, RefreshCw, Smartphone } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { ModalShell } from '../patterns/ModalShell.js';
import type { RelayAccountSnapshot } from './settingsModel.js';

export interface GatewayCloudAccountCardProps {
  relayAccount?: RelayAccountSnapshot;
  syncedGatewayCount: number;
  onlineRelayCount: number;
  mobileSheet?: boolean;
  onOpenCloudLogin: () => void;
  onRefresh: () => Promise<void> | void;
  onOpenDevices: () => void;
  onLogout: () => Promise<void> | void;
}

/**
 * Cloud account status / compact banner embedded at the top of Gateway Settings.
 * - Signed out: single-row summary + compact Sign in / Register CTA on the right.
 * - Signed in: shows email + synced gateway summary + Devices / Sync / Logout (no plan, quota, or URL).
 */
export function GatewayCloudAccountCard({
  relayAccount,
  syncedGatewayCount,
  onlineRelayCount,
  mobileSheet = false,
  onOpenCloudLogin,
  onRefresh,
  onOpenDevices,
  onLogout,
}: GatewayCloudAccountCardProps): React.ReactElement {
  const [logoutOpen, setLogoutOpen] = React.useState(false);
  const [busyLogout, setBusyLogout] = React.useState(false);

  if (relayAccount?.status === 'idle') {
    return (
      <div
        className="hf-gw-cloud-card flex items-center gap-3 rounded-window border border-border-subtle bg-card px-4 py-3 shadow-card"
        data-testid="gateway-cloud-checking-card"
      >
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-card badge-tint-cloud">
          <Cloud size={17} aria-hidden="true" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-body font-semibold text-foreground truncate">
            {t('settings.gatewayCloudPitchTitle')}
          </span>
          <span className="inline-flex items-center gap-2 text-caption text-muted-foreground">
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
        className="hf-gw-cloud-card flex flex-col gap-3 rounded-window border border-border-subtle bg-card px-4 py-3 shadow-card sm:flex-row sm:items-center sm:justify-between"
        data-testid="gateway-cloud-pitch-card"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-card badge-tint-cloud">
            <Cloud size={17} aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-body font-semibold text-foreground truncate">
              {t('settings.gatewayCloudPitchTitle')}
            </span>
            <span className="text-caption text-muted-foreground">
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
          type="button"
          variant="default"
          size="sm"
          className="hf-press w-full justify-center sm:w-auto sm:shrink-0"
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

  return (
    <div
      className="hf-gw-cloud-card flex flex-col gap-3 rounded-window border border-border-subtle bg-card px-4 py-3 shadow-card sm:flex-row sm:items-center sm:justify-between"
      data-testid="gateway-cloud-signedin-card"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-card badge-tint-cloud">
          <Cloud size={17} aria-hidden="true" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-micro text-muted-foreground">
            {t('settings.gatewayCloudAccountEyebrow')}
          </span>
          <span className="truncate text-body font-semibold text-foreground" data-testid="gateway-cloud-email">
            {relayAccount?.email}
          </span>
          <span className="text-caption text-muted-foreground tabular-nums" data-testid="gateway-cloud-summary">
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
        <Button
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
            type="button"
            variant="outline"
            size="xs"
            className="hf-press whitespace-nowrap"
            disabled={Boolean(relayAccount?.busy)}
            data-testid="cloud-refresh-btn"
            onClick={() => void onRefresh()}
          >
            <RefreshCw
              size={12}
              className={relayAccount?.busy ? 'animate-spin' : undefined}
              aria-hidden="true"
            />
            <span>{t('settings.relayRefreshBtn')}</span>
          </Button>
          <Button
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
              type="button"
              variant="ghost"
              size="sm"
              disabled={busyLogout}
              onClick={() => setLogoutOpen(false)}
            >
              {t('settings.cancel')}
            </Button>
            <Button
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
    </div>
  );
}
