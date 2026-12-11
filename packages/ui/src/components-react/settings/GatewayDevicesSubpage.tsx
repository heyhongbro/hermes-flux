import * as React from 'react';
import { ChevronLeft, Laptop } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import type { RelayAccountSnapshot, RelayDeviceView } from './settingsModel.js';

export interface GatewayDevicesSubpageProps {
  relayAccount: RelayAccountSnapshot;
  hideBackHeader?: boolean;
  onBack: () => void;
  onRevokeDevice: (deviceId: string) => Promise<{ ok: boolean; message?: string }>;
}

/**
 * Level-2 Subpage: Authorized Cloud Devices with Dialog-based revoke confirmation.
 */
export function GatewayDevicesSubpage({
  relayAccount,
  hideBackHeader = false,
  onBack,
  onRevokeDevice,
}: GatewayDevicesSubpageProps): React.ReactElement {
  const [confirmDevice, setConfirmDevice] = React.useState<RelayDeviceView | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const devices = relayAccount.devices ?? [];

  const handleConfirmRevoke = async (): Promise<void> => {
    if (!confirmDevice || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await onRevokeDevice(confirmDevice.deviceId);
      if (res.ok) {
        setConfirmDevice(null);
      } else {
        setErrorMsg(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5 pb-6" data-testid="gateway-devices-subpage">
      {hideBackHeader ? null : (
        <>
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="sm:-ml-2"
              data-testid="gateway-subpage-back-btn"
              onClick={onBack}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>{t('settings.gatewayBackToList')}</span>
            </Button>
          </div>

          <h3 className="text-title font-semibold text-foreground">{t('settings.gatewaySubpageDevices')}</h3>
        </>
      )}

      {errorMsg ? <p className="text-caption text-destructive">{errorMsg}</p> : null}

      {devices.length === 0 ? (
        <div className="rounded-panel border border-border-subtle bg-card px-4 py-4">
          <p className="text-aux text-muted-foreground">{t('settings.cloudDevicesEmpty')}</p>
        </div>
      ) : (
        <div className="flex flex-col divide-y divide-border-subtle rounded-panel border border-border-subtle bg-card px-4">
          {devices.map((dev) => {
            const isCurrent = dev.deviceId === relayAccount.deviceId;
            const isRevoked = dev.revokedAtMs !== null;
            return (
              <div
                key={`${dev.instanceId}:${dev.deviceId}`}
                className="flex items-start justify-between gap-4 py-3"
              >
                <div className="min-w-0 flex flex-col gap-1">
                  <span className="inline-flex flex-wrap items-center gap-2 text-body text-foreground">
                    <Laptop size={14} className="text-muted-foreground" aria-hidden="true" />
                    <span>{dev.label || dev.deviceId}</span>
                    {isCurrent ? <Badge variant="secondary">{t('settings.cloudDeviceCurrentBadge')}</Badge> : null}
                    {isRevoked ? <Badge variant="destructive">{t('settings.cloudDeviceRevokedBadge')}</Badge> : null}
                  </span>
                  {dev.instanceId ? (
                    <span className="text-caption text-muted-foreground font-code">
                      {dev.instanceId}
                    </span>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {!isRevoked ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      data-testid={`cloud-revoke-device-${dev.deviceId}`}
                      onClick={() => setConfirmDevice(dev)}
                    >
                      {t('settings.cloudDeviceRevokeBtn')}
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={Boolean(confirmDevice)} onOpenChange={(next) => !next && !busy && setConfirmDevice(null)}>
        <DialogContent portal={false} className="max-w-sm" data-testid="gateway-revoke-device-dialog">
          <DialogTitle className="text-section font-semibold text-foreground">
            {t('settings.cloudDeviceRevokeBtn')}
          </DialogTitle>
          <DialogDescription className="text-aux text-muted-foreground">
            {confirmDevice?.label || confirmDevice?.deviceId}
          </DialogDescription>
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDevice(null)}>
              {t('settings.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              data-testid={`cloud-revoke-confirm-${confirmDevice?.deviceId ?? 'none'}`}
              onClick={() => void handleConfirmRevoke()}
            >
              {t('settings.cloudDeviceRevokeConfirmBtn')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
