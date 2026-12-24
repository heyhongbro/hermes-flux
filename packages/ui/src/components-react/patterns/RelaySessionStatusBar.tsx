import * as React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';

export type RelaySessionStatusBarMode = 'hidden' | 'quota' | 'displaced' | 'connected';

export interface RelaySessionStatusBarProps {
  readonly mode: RelaySessionStatusBarMode;
  readonly density?: 'desktop' | 'mobile';
  readonly gatewayName?: string;
  readonly current?: number;
  readonly limit?: number;
  readonly canSwitchDirect?: boolean;
  readonly connectedVia?: 'relay' | 'direct';
  readonly disconnectedDeviceLabel?: string;
  readonly onOpenSwapModal?: () => void;
  readonly onSwitchDirect?: () => void;
  readonly onReclaim?: () => void;
  readonly onOpenDevices?: () => void;
  readonly onDismissConnected?: () => void;
}

/**
 * Inset rounded status bar for Cloud Relay quota limit (3/3), displaced (4009), and swap confirmation.
 * Desktop uses elevated popover dock card; mobile uses matte rounded card matching Flux Design System 2.0.
 */
export function RelaySessionStatusBar({
  mode,
  density = 'desktop',
  gatewayName = '',
  current = 3,
  limit = 3,
  canSwitchDirect = false,
  connectedVia = 'relay',
  disconnectedDeviceLabel = '',
  onOpenSwapModal,
  onSwitchDirect,
  onReclaim,
  onOpenDevices,
  onDismissConnected,
}: RelaySessionStatusBarProps): React.ReactElement | null {
  if (mode === 'hidden') return null;

  const isMobile = density === 'mobile';
  const showDirect = Boolean(canSwitchDirect && onSwitchDirect);
  const roleAttr = mode === 'connected' ? 'status' : 'alert';
  const ariaLive = mode === 'connected' ? 'polite' : undefined;

  const dotToneClass =
    mode === 'displaced'
      ? 'bg-warning'
      : mode === 'connected'
        ? 'bg-success'
        : 'bg-destructive';

  const iconEl =
    mode === 'displaced' ? (
      <AlertTriangle size={16} className="shrink-0 text-warning" aria-hidden="true" />
    ) : mode === 'connected' ? (
      <CheckCircle2 size={16} className="shrink-0 text-success" aria-hidden="true" />
    ) : (
      <AlertCircle size={16} className="shrink-0 text-destructive" aria-hidden="true" />
    );

  const shellClass = cn(
    'box-border flex rounded-panel border border-border text-foreground',
    isMobile
      ? 'm-no-swipe mx-3 mt-2 bg-card shadow-card'
      : 'specular-top mx-4 mt-3 bg-popover px-3 py-2 shadow-dock items-center justify-between gap-3',
  );

  if (mode === 'connected') {
    const title = t('conn.relayConnectedBarTitle', { name: gatewayName });
    const sub =
      connectedVia === 'direct'
        ? t('conn.relayConnectedDirectSub')
        : t('conn.relayConnectedRelaySub', { device: disconnectedDeviceLabel });
    return (
      <div
        data-flux-island=""
        data-testid="relay-session-status-bar"
        data-mode="connected"
        data-gesture-ignore={isMobile ? 'pan-x' : undefined}
        role={roleAttr}
        aria-live={ariaLive}
        className={cn(shellClass, isMobile && 'items-center justify-between gap-2 px-3 py-2')}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isMobile ? (
            <span className={cn('size-2 shrink-0 rounded-full', dotToneClass)} aria-hidden="true" />
          ) : (
            iconEl
          )}
          <div className={cn('flex min-w-0 flex-1', isMobile ? 'flex-col' : 'items-center gap-2')}>
            <span className="truncate text-body font-medium text-foreground">{title}</span>
            <span className="truncate text-aux text-muted-foreground">{sub}</span>
          </div>
        </div>
        {onDismissConnected ? (
          <Button
            type="button"
            variant="ghost"
            size={isMobile ? 'sm' : 'xs'}
            density={density}
            className="m-no-swipe shrink-0"
            data-gesture-ignore={isMobile ? 'pan-x' : undefined}
            data-testid="relay-status-bar-dismiss-btn"
            onClick={onDismissConnected}
          >
            {t('conn.relayConnectedDismiss')}
          </Button>
        ) : null}
      </div>
    );
  }

  if (mode === 'displaced') {
    if (isMobile) {
      return (
        <div
          data-flux-island=""
          data-testid="relay-session-status-bar"
          data-mode="displaced"
          data-gesture-ignore="pan-x"
          role={roleAttr}
          className={cn(shellClass, 'flex-col gap-2 px-3 py-3')}
        >
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className={cn('size-2 shrink-0 rounded-full', dotToneClass)} aria-hidden="true" />
              <span className="truncate text-body font-medium text-foreground">
                {t('conn.relayDisplacedBarTitle')}
              </span>
            </div>
            <span className="shrink-0 text-aux text-muted-foreground">
              {t('conn.relayDisplacedBarSubMobile')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {onReclaim ? (
              <Button
                type="button"
                variant="default"
                size="sm"
                density="mobile"
                className="m-no-swipe min-w-0 flex-1 whitespace-normal text-center leading-tight"
                data-gesture-ignore="pan-x"
                data-testid="relay-status-bar-reclaim-btn"
                onClick={onReclaim}
              >
                {t('conn.relayDisplacedReclaim')}
              </Button>
            ) : null}
            {onOpenDevices ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                density="mobile"
                className="m-no-swipe min-w-0 flex-1 whitespace-normal text-center leading-tight"
                data-gesture-ignore="pan-x"
                data-testid="relay-status-bar-devices-btn"
                onClick={onOpenDevices}
              >
                {t('conn.relayDisplacedDevices')}
              </Button>
            ) : null}
          </div>
        </div>
      );
    }

    return (
      <div
        data-flux-island=""
        data-testid="relay-session-status-bar"
        data-mode="displaced"
        role={roleAttr}
        className={shellClass}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {iconEl}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate text-body font-medium text-foreground">
              {t('conn.relayDisplacedBarTitle')}
            </span>
            <span className="truncate text-aux text-muted-foreground">
              {t('conn.relayDisplacedBarSub')}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {onOpenDevices ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              density="desktop"
              data-testid="relay-status-bar-devices-btn"
              onClick={onOpenDevices}
            >
              {t('conn.relayDisplacedDevices')}
            </Button>
          ) : null}
          {onReclaim ? (
            <Button
              type="button"
              variant="default"
              size="xs"
              density="desktop"
              data-testid="relay-status-bar-reclaim-btn"
              onClick={onReclaim}
            >
              {t('conn.relayDisplacedReclaim')}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  // mode === 'quota'
  if (isMobile) {
    if (showDirect) {
      return (
        <div
          data-flux-island=""
          data-testid="relay-session-status-bar"
          data-mode="quota"
          data-gesture-ignore="pan-x"
          role={roleAttr}
          className={cn(shellClass, 'flex-col gap-2 px-3 py-3')}
        >
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className={cn('size-2 shrink-0 rounded-full', dotToneClass)} aria-hidden="true" />
              <span className="truncate text-body font-medium tabular-nums text-foreground">
                {t('conn.relayLimitBarTitleMobile', { current, limit })}
              </span>
            </div>
            <span className="shrink-0 text-aux text-muted-foreground">
              {t('conn.relayLimitBarSubDirectMobile')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="default"
              size="sm"
              density="mobile"
              className="m-no-swipe min-w-0 flex-1 whitespace-normal text-center leading-tight"
              data-gesture-ignore="pan-x"
              data-testid="relay-status-bar-direct-btn"
              onClick={() => onSwitchDirect?.()}
            >
              {t('conn.relayLimitUseDirect')}
            </Button>
            {onOpenSwapModal ? (
              <Button
                type="button"
                variant="default"
                size="sm"
                density="mobile"
                className="m-no-swipe min-w-0 flex-1 whitespace-normal text-center leading-tight"
                data-gesture-ignore="pan-x"
                data-testid="relay-status-bar-swap-btn"
                onClick={onOpenSwapModal}
              >
                {t('conn.relayLimitDisconnectOld')}
              </Button>
            ) : null}
          </div>
        </div>
      );
    }

    return (
      <div
        data-flux-island=""
        data-testid="relay-session-status-bar"
        data-mode="quota"
        data-gesture-ignore="pan-x"
        role={roleAttr}
        className={cn(shellClass, 'min-h-12 items-center justify-between gap-2 px-3 py-2')}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className={cn('size-2 shrink-0 rounded-full', dotToneClass)} aria-hidden="true" />
          <span className="truncate text-body font-medium tabular-nums text-foreground">
            {t('conn.relayLimitBarTitleMobile', { current, limit })}
          </span>
        </div>
        {onOpenSwapModal ? (
          <Button
            type="button"
            variant="default"
            size="sm"
            density="mobile"
            className="m-no-swipe shrink-0"
            data-gesture-ignore="pan-x"
            data-testid="relay-status-bar-swap-btn"
            onClick={onOpenSwapModal}
          >
            {t('conn.relayLimitDisconnectOld')}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-flux-island=""
      data-testid="relay-session-status-bar"
      data-mode="quota"
      role={roleAttr}
      className={shellClass}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {iconEl}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-body font-medium tabular-nums text-foreground">
            {t('conn.relayLimitBarTitle', { current, limit })}
          </span>
          <span className="truncate text-aux text-muted-foreground">
            {showDirect ? t('conn.relayLimitBarSubDirect') : t('conn.relayLimitBarSub')}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {showDirect ? (
          <Button
            type="button"
            variant="default"
            size="xs"
            density="desktop"
            data-testid="relay-status-bar-direct-btn"
            onClick={() => onSwitchDirect?.()}
          >
            {t('conn.relayLimitUseDirect')}
          </Button>
        ) : null}
        {onOpenSwapModal ? (
          <Button
            type="button"
            variant="default"
            size="xs"
            density="desktop"
            data-testid="relay-status-bar-swap-btn"
            onClick={onOpenSwapModal}
          >
            {t('conn.relayLimitDisconnectOld')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
