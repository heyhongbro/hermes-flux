import * as React from 'react';
import { ArrowRight, Cloud, LogOut, RefreshCw, Smartphone } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import type { RelayAccountSnapshot } from './settingsModel.js';

export interface GatewayCloudAccountCardProps {
  relayAccount?: RelayAccountSnapshot;
  syncedGatewayCount: number;
  onlineRelayCount: number;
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
  onOpenCloudLogin,
  onRefresh,
  onOpenDevices,
  onLogout,
}: GatewayCloudAccountCardProps): React.ReactElement {
  const [logoutOpen, setLogoutOpen] = React.useState(false);
  const [busyLogout, setBusyLogout] = React.useState(false);
  const signedIn = relayAccount?.status === 'signed_in';

  if (!signedIn) {
    return (
      <div
        className="flex flex-col gap-3 rounded-panel border border-border-subtle bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
        data-testid="gateway-cloud-pitch-card"
      >
        <div className="min-w-0 flex-1 flex flex-wrap items-center gap-2">
          <Cloud size={15} className="text-primary shrink-0" aria-hidden="true" />
          <span className="text-body font-semibold text-foreground shrink-0">
            {t('settings.gatewayCloudPitchTitle')}
          </span>
          <span className="text-caption text-muted-foreground sm:truncate">
            {t('settings.gatewayCloudPitchCompact')}
          </span>
        </div>
        <Button
          type="button"
          variant="default"
          size="sm"
          className="w-full justify-center sm:w-auto sm:shrink-0"
          data-testid="gateway-cloud-login-btn"
          onClick={onOpenCloudLogin}
        >
          <span>{t('settings.gatewayCloudLoginBtnShort')}</span>
          <ArrowRight size={14} aria-hidden="true" />
        </Button>
      </div>
    );
  }

  const activeDevices = (relayAccount?.devices ?? []).filter((d) => d.revokedAtMs === null).length;

  return (
    <div
      className="flex flex-col gap-3 rounded-panel border border-border-subtle bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      data-testid="gateway-cloud-signedin-card"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="hf-onboard-feature-icon hf-onboard-feature-icon--compact" data-tone="network">
          <Cloud size={15} className="text-foreground" aria-hidden="true" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-body font-semibold text-foreground" data-testid="gateway-cloud-email">
            {relayAccount?.email}
          </span>
          <span className="text-caption text-muted-foreground" data-testid="gateway-cloud-summary">
            {t('settings.gatewayCloudSignedInSummary', {
              count: String(syncedGatewayCount),
              online: String(onlineRelayCount),
            })}
          </span>
        </div>
      </div>

      <div className="flex w-full items-center justify-between gap-2 pt-1 sm:w-auto sm:shrink-0 sm:pt-0">
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="whitespace-nowrap"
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
            className="whitespace-nowrap"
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
            className="whitespace-nowrap"
            disabled={Boolean(relayAccount?.busy)}
            data-testid="cloud-logout-btn"
            onClick={() => setLogoutOpen(true)}
          >
            <LogOut size={12} aria-hidden="true" />
            <span>{t('settings.relayLogoutBtn')}</span>
          </Button>
        </div>
      </div>

      <Dialog open={logoutOpen} onOpenChange={(next) => !busyLogout && setLogoutOpen(next)}>
        <DialogContent portal={false} className="max-w-sm" data-testid="gateway-logout-confirm-dialog">
          <DialogTitle className="text-section font-semibold text-foreground">
            {t('settings.gatewayCloudLogoutConfirmTitle')}
          </DialogTitle>
          <DialogDescription className="text-aux text-muted-foreground">
            {t('settings.gatewayCloudLogoutConfirmDesc')}
          </DialogDescription>
          <div className="flex items-center justify-end gap-2 pt-2">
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
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
