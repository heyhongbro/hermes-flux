import * as React from 'react';
import { Globe, Laptop, Loader2, Smartphone } from 'lucide-react';
import type { RelayActiveClientSession } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { ModalShell } from './ModalShell.js';

export type RelayClientLimitErrorKind = 'rate-limit' | 'network' | 'not-found' | 'generic';

export interface RelayClientLimitErrorState {
  readonly kind: RelayClientLimitErrorKind;
  readonly message?: string;
  readonly retryAfterSec?: number | null;
}

export interface RelayClientLimitModalProps {
  readonly open: boolean;
  readonly limit: number;
  readonly current: number;
  readonly sessions: readonly RelayActiveClientSession[];
  readonly mobileSheet?: boolean;
  readonly portal?: boolean;
  readonly canSwitchDirect?: boolean;
  readonly busyDeviceId?: string | null;
  readonly failedDeviceId?: string | null;
  readonly busyPhase?: 'closing' | 'joining' | 'direct' | null;
  readonly error?: RelayClientLimitErrorState | null;
  readonly cooldownRemainingSec?: number;
  readonly onClose: () => void;
  readonly onDisconnectAndJoin: (deviceId: string) => void;
  readonly onSwitchDirect?: () => void;
  readonly onRetryConnect?: () => void;
  readonly onOpenDevices?: () => void;
}

const MOBILE_LABEL_RE = /iphone|ipad|ios|android|mobile|phone|tablet|pixel/i;

function resolvePlatformKind(session: RelayActiveClientSession): 'mobile' | 'web' | 'desktop' {
  const plat = (session.platform || '').trim().toLowerCase();
  if (plat === 'ios' || plat === 'android' || plat === 'mobile') return 'mobile';
  if (plat === 'web') return 'web';
  if (plat === 'macos' || plat === 'windows' || plat === 'linux' || plat === 'desktop') return 'desktop';
  return MOBILE_LABEL_RE.test(session.label || session.deviceId) ? 'mobile' : 'desktop';
}

function formatLastActive(lastSeenMs: number | null): string | null {
  if (typeof lastSeenMs !== 'number' || !Number.isFinite(lastSeenMs) || lastSeenMs <= 0) {
    return null;
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - lastSeenMs) / 1000));
  if (diffSec < 60) return t('settings.cloudTimeJustNow');
  if (diffSec < 3600) return t('time.minutesAgo', { count: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return t('time.hoursAgo', { count: Math.floor(diffSec / 3600) });
  return t('time.daysAgo', { count: Math.floor(diffSec / 86400) });
}

function sortSessionsOldestFirst(
  sessions: readonly RelayActiveClientSession[],
): RelayActiveClientSession[] {
  return [...sessions].sort((a, b) => (a.lastSeenMs ?? 0) - (b.lastSeenMs ?? 0));
}

function resolveErrorMessage(
  error: RelayClientLimitErrorState,
  cooldownRemainingSec: number,
): string {
  if (error.kind === 'rate-limit') {
    const sec = cooldownRemainingSec > 0 ? cooldownRemainingSec : (error.retryAfterSec ?? 0);
    return sec > 0
      ? t('conn.relayLimitRateLimitCountdown', { seconds: sec })
      : t('conn.relayLimitRateLimitNoTimer');
  }
  if (error.kind === 'not-found') return t('conn.relayLimitAlreadyClosed');
  if (error.kind === 'network') return t('conn.relayLimitNetworkError');
  return error.message || t('conn.relayLimitNetworkError');
}

/**
 * Cloud Relay 3-client limit 1-click disconnect modal (Desktop Dialog + Mobile Sheet).
 * Strictly reuses ModalShell, Button, and Badge with zero internal node IDs or trigger labels.
 */
export function RelayClientLimitModal({
  open,
  limit,
  current,
  sessions,
  mobileSheet = false,
  portal = true,
  canSwitchDirect = false,
  busyDeviceId = null,
  failedDeviceId = null,
  busyPhase = null,
  error = null,
  cooldownRemainingSec = 0,
  onClose,
  onDisconnectAndJoin,
  onSwitchDirect,
  onRetryConnect,
  onOpenDevices,
}: RelayClientLimitModalProps): React.ReactElement | null {
  if (!open) return null;

  const density = mobileSheet ? 'mobile' : 'desktop';
  const sorted = sortSessionsOldestFirst(sessions);
  const isBusy = busyPhase !== null;
  const isDirectBusy = busyPhase === 'direct';
  const inCooldown = cooldownRemainingSec > 0;
  const showDirect = Boolean(canSwitchDirect && onSwitchDirect);
  const countLabel = `${current} / ${limit}`;

  const description = showDirect
    ? t('conn.relayLimitDescDirect')
    : t('conn.relayLimitDesc', { limit });

  const errorText = error ? resolveErrorMessage(error, cooldownRemainingSec) : null;

  const footer = mobileSheet ? (
    <>
      {showDirect ? (
        <Button
          type="button"
          variant="default"
          size="action"
          density="mobile"
          fullWidth
          disabled={isBusy}
          aria-busy={isDirectBusy || undefined}
          data-testid="relay-limit-switch-direct-btn"
          onClick={() => onSwitchDirect?.()}
        >
          {isDirectBusy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
          <span>{isDirectBusy ? t('conn.relayLimitDirectConnecting') : t('conn.relayLimitUseDirect')}</span>
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="action"
        density="mobile"
        fullWidth
        disabled={isBusy}
        data-testid="relay-limit-cancel-btn"
        onClick={onClose}
      >
        {t('settings.cancel')}
      </Button>
    </>
  ) : (
    <>
      {showDirect ? (
        <Button
          type="button"
          variant="default"
          size="action"
          density="desktop"
          disabled={isBusy}
          aria-busy={isDirectBusy || undefined}
          data-testid="relay-limit-switch-direct-btn"
          onClick={() => onSwitchDirect?.()}
        >
          {isDirectBusy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
          <span>{isDirectBusy ? t('conn.relayLimitDirectConnecting') : t('conn.relayLimitUseDirect')}</span>
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="action"
        density="desktop"
        disabled={isBusy}
        data-testid="relay-limit-cancel-btn"
        onClick={onClose}
      >
        {t('settings.cancel')}
      </Button>
    </>
  );

  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => {
        if (!next && !isBusy) onClose();
      }}
      onEscapeKeyDown={(event) => {
        if (isBusy) event.preventDefault();
      }}
      portal={portal}
      mobileSheet={mobileSheet}
      size="flow"
      maxHeight="md"
      closeDisabled={isBusy}
      footerStacked={mobileSheet}
      data-testid="relay-client-limit-modal"
      title={t('conn.relayLimitTitle')}
      titleMeta={
        <Badge variant="secondary" size="status" className="tabular-nums">
          {countLabel}
        </Badge>
      }
      description={description}
      footerLeft={
        mobileSheet ? undefined : (
          <span className="text-caption text-muted-foreground">{t('conn.relayLimitFooterHint')}</span>
        )
      }
      footer={footer}
    >
      {sorted.length === 0 ? (
        <div
          className="flex flex-col gap-3 rounded-panel border border-border-subtle bg-card px-4 py-4"
          data-testid="relay-limit-empty-sessions"
        >
          <p className="text-aux text-muted-foreground">{t('conn.relayLimitEmptySessions')}</p>
          <div className="flex flex-wrap items-center gap-2">
            {onRetryConnect ? (
              <Button
                type="button"
                variant="default"
                size="xs"
                density={density}
                disabled={isBusy}
                data-testid="relay-limit-empty-retry-btn"
                onClick={onRetryConnect}
              >
                {t('conn.retry')}
              </Button>
            ) : null}
            {onOpenDevices ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                density={density}
                disabled={isBusy}
                data-testid="relay-limit-open-devices-btn"
                onClick={onOpenDevices}
              >
                {t('conn.relayDisplacedDevices')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div
          className="flex flex-col divide-y divide-border-subtle rounded-panel border border-border-subtle bg-card px-4"
          data-testid="relay-limit-session-list"
        >
          {sorted.map((session, idx) => {
            const isRecommended = idx === 0;
            const kind = resolvePlatformKind(session);
            const lastActive = formatLastActive(session.lastSeenMs);
            const isTarget = busyDeviceId === session.deviceId;
            const isClosing = isTarget && busyPhase === 'closing';
            const isJoining = isTarget && busyPhase === 'joining';
            const showRetry = Boolean(error && error.kind === 'network' && failedDeviceId === session.deviceId);
            const platformLabel =
              kind === 'mobile'
                ? t('conn.relayLimitPlatformMobile')
                : kind === 'web'
                  ? t('conn.relayLimitPlatformWeb')
                  : t('conn.relayLimitPlatformDesktop');
            const label = session.label || session.deviceId;
            const idleBtnLabel = showRetry
              ? t('conn.relayLimitRetryDisconnect')
              : mobileSheet
                ? t('conn.relayLimitSwapBtnMobile')
                : t('conn.relayLimitSwapBtn');
            const btnLabel = isClosing
              ? t('conn.relayLimitSwapping')
              : isJoining
                ? t('conn.relayLimitJoining')
                : idleBtnLabel;

            return (
              <div
                key={session.deviceId}
                data-testid={`relay-limit-row-${session.deviceId}`}
                className="flex items-center justify-between gap-3 py-3"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <span className="mt-1 flex shrink-0 text-muted-foreground" aria-hidden="true">
                    {kind === 'mobile' ? (
                      <Smartphone size={14} />
                    ) : kind === 'web' ? (
                      <Globe size={14} />
                    ) : (
                      <Laptop size={14} />
                    )}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body font-medium text-foreground">{label}</span>
                      {isRecommended && !mobileSheet ? (
                        <Badge variant="info" size="status" className="shrink-0">
                          {t('conn.relayLimitLongestIdle')}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex min-w-0 items-center gap-2 text-caption text-muted-foreground tabular-nums">
                      {!mobileSheet ? <span className="shrink-0">{platformLabel}</span> : null}
                      {lastActive ? (
                        <span className="truncate">{t('conn.relayLimitLastActive', { time: lastActive })}</span>
                      ) : null}
                      {isRecommended && mobileSheet ? (
                        <Badge variant="info" size="status" className="shrink-0">
                          {t('conn.relayLimitLongestIdle')}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </div>
                <div className="shrink-0">
                  <Button
                    type="button"
                    variant={isRecommended ? 'default' : 'outline'}
                    size="xs"
                    density={density}
                    disabled={isBusy || inCooldown}
                    aria-busy={isClosing || isJoining || undefined}
                    data-testid={`relay-limit-swap-${session.deviceId}`}
                    onClick={() => onDisconnectAndJoin(session.deviceId)}
                  >
                    {isClosing || isJoining ? (
                      <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    ) : null}
                    <span>{btnLabel}</span>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {errorText ? (
        <div
          role="alert"
          data-testid="relay-limit-error"
          className="mt-3 rounded-card border badge-tint-destructive px-3 py-2 text-caption tabular-nums"
        >
          {errorText}
        </div>
      ) : null}

      {mobileSheet ? (
        <p className="mt-3 text-caption text-muted-foreground">{t('conn.relayLimitFooterHint')}</p>
      ) : null}
    </ModalShell>
  );
}
