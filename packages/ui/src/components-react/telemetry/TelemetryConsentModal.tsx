import * as React from 'react';
import { buildTelemetrySamplePayload, type TelemetryPlatform } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';

export interface TelemetryConsentModalProps {
  open: boolean;
  appVersion?: string;
  platform?: TelemetryPlatform;
  buildId?: string;
  onAccept: () => void;
  onDecline: () => void;
}

export function TelemetryConsentModal({
  open,
  appVersion,
  platform,
  buildId,
  onAccept,
  onDecline,
}: TelemetryConsentModalProps): React.ReactElement {
  const sampleJson = React.useMemo(
    () =>
      JSON.stringify(
        buildTelemetrySamplePayload({
          appVersion,
          platform,
          buildId,
        }),
        null,
        2,
      ),
    [appVersion, platform, buildId],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onDecline();
      }}
    >
      <DialogContent className="max-w-lg max-h-modal-md overflow-y-auto" data-testid="telemetry-consent-modal">
        <div className="flex flex-col gap-1">
          <DialogTitle className="text-title font-semibold text-foreground">
            {t('settings.telemetryModalTitle')}
          </DialogTitle>
          <DialogDescription className="text-body text-muted-foreground">
            {t('settings.telemetryModalDesc')}
          </DialogDescription>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-card border border-border-subtle bg-card p-3">
            <div className="text-caption font-semibold text-foreground">
              {t('settings.telemetryCollectHeading')}
            </div>
            <p className="mt-2 text-caption leading-relaxed text-muted-foreground">
              {t('settings.telemetryCollectList')}
            </p>
          </div>
          <div className="rounded-card border border-border-subtle bg-card p-3">
            <div className="text-caption font-semibold text-foreground">
              {t('settings.telemetryNeverHeading')}
            </div>
            <p className="mt-2 text-caption leading-relaxed text-muted-foreground">
              {t('settings.telemetryNeverList')}
            </p>
          </div>
        </div>

        <details className="rounded-card border border-border-subtle bg-muted/40 px-3 py-2 text-caption">
          <summary className="cursor-pointer select-none font-medium text-foreground">
            {t('settings.telemetrySampleToggle')}
          </summary>
          <pre
            data-testid="telemetry-sample-json"
            className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all font-code text-aux leading-snug text-muted-foreground"
          >
            {sampleJson}
          </pre>
        </details>

        <div className="flex items-center justify-end gap-3 pt-1">
          <Button
            type="button"
            variant="outline"
            data-testid="telemetry-consent-decline"
            onClick={onDecline}
          >
            {t('settings.telemetryDeclineBtn')}
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid="telemetry-consent-accept"
            onClick={onAccept}
          >
            {t('settings.telemetryAcceptBtn')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
