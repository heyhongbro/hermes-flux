import * as React from 'react';
import { ArrowRight, Cloud, Lock, LogOut, RefreshCw, Smartphone } from 'lucide-react';
import { t } from '../../i18n/index.js';
import {
  MultiDeviceSyncIcon,
  RelayTunnelIcon,
  ZeroKnowledgeShieldIcon,
} from '../../icons/OnboardingIcons.js';
import { Badge } from '../primitives/Badge.js';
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

function formatPitchFeature(text: string): React.ReactNode {
  const sepIdx = text.indexOf('：') >= 0 ? text.indexOf('：') : text.indexOf(':');
  if (sepIdx <= 0) return text;
  const lead = text.slice(0, sepIdx + 1);
  const rest = text.slice(sepIdx + 1).trimStart();
  return (
    <>
      <strong className="font-semibold text-foreground">{lead}</strong>{' '}
      <span className="text-muted-foreground">{rest}</span>
    </>
  );
}

/**
 * Cloud account status / attraction banner embedded cleanly at the top of Gateway Settings.
 * - Signed out: shows persuasive Cloud value pitch + single CTA entering the Level-2 auth subpage.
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
        className="hf-onboard-mobile-cloud-hero"
        data-testid="gateway-cloud-pitch-card"
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="hf-onboard-cloud-badge">
              <Cloud size={12} aria-hidden="true" />
              <span>{t('settings.gatewayCloudPitchTitle')}</span>
            </span>
            <Badge variant="outline">
              <Lock size={11} aria-hidden="true" />
              <span>{t('settings.onboardE2eeBadge')}</span>
            </Badge>
          </div>
          <p className="pt-1 text-aux leading-relaxed text-secondary-foreground">
            {t('settings.gatewayCloudPitchDesc')}
          </p>
        </div>

        <div className="hf-onboard-feature-list">
          <div className="hf-onboard-feature-list-item">
            <span className="hf-onboard-feature-icon hf-onboard-feature-icon--compact" data-tone="network">
              <RelayTunnelIcon size={16} />
            </span>
            <span className="text-caption leading-snug text-foreground">
              {formatPitchFeature(t('settings.gatewayCloudPitchNat'))}
            </span>
          </div>
          <div className="hf-onboard-feature-list-item">
            <span className="hf-onboard-feature-icon hf-onboard-feature-icon--compact" data-tone="sync">
              <MultiDeviceSyncIcon size={16} />
            </span>
            <span className="text-caption leading-snug text-foreground">
              {formatPitchFeature(t('settings.gatewayCloudPitchSync'))}
            </span>
          </div>
          <div className="hf-onboard-feature-list-item">
            <span className="hf-onboard-feature-icon hf-onboard-feature-icon--compact" data-tone="security">
              <ZeroKnowledgeShieldIcon size={16} />
            </span>
            <span className="text-caption leading-snug text-foreground">
              {formatPitchFeature(t('settings.gatewayCloudPitchE2ee'))}
            </span>
          </div>
        </div>

        <Button
          type="button"
          variant="default"
          size="lg"
          className="hf-onboard-cloud-cta w-full justify-center gap-2"
          data-testid="gateway-cloud-login-btn"
          onClick={onOpenCloudLogin}
        >
          <span>{t('settings.gatewayCloudLoginBtn')}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </Button>
      </div>
    );
  }

  const activeDevices = (relayAccount?.devices ?? []).filter((d) => d.revokedAtMs === null).length;

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border-subtle bg-card px-4 py-3"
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

      <div className="flex flex-wrap items-center gap-2">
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
