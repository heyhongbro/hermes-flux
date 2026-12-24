import * as React from 'react';
import { ChevronDown, ChevronLeft, Globe, Laptop, RefreshCw, Smartphone } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { ModalShell } from '../patterns/ModalShell.js';
import {
  groupRelayDevices,
  type RelayAccountSnapshot,
  type RelayDeviceGroupView,
} from './settingsModel.js';

export interface GatewayDevicesSubpageProps {
  relayAccount: RelayAccountSnapshot;
  hideBackHeader?: boolean;
  mobileSheet?: boolean;
  onlineDeviceIds?: readonly string[];
  maxRelayClients?: number;
  onBack: () => void;
  onRefreshDevices?: () => Promise<void> | void;
  onDisconnectDevice?: (
    deviceId: string,
  ) => Promise<{ ok: boolean; message?: string; status?: number; code?: string; retryAfterSec?: number | null }>;
  onRevokeDevice: (deviceId: string) => Promise<{ ok: boolean; message?: string }>;
}

const MOBILE_LABEL_REGEX = /iphone|ipad|ios|android|mobile|phone|tablet|pixel/i;

function formatLastSeen(lastSeenMs?: number | null): string | null {
  if (typeof lastSeenMs !== 'number' || !Number.isFinite(lastSeenMs) || lastSeenMs <= 0) {
    return null;
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - lastSeenMs) / 1000));
  if (diffSec < 60) {
    return t('settings.cloudTimeJustNow');
  }
  if (diffSec < 3600) {
    return `${Math.floor(diffSec / 60)}m`;
  }
  if (diffSec < 86400) {
    return `${Math.floor(diffSec / 3600)}h`;
  }
  const diffDays = Math.floor(diffSec / 86400);
  if (diffDays < 30) {
    return `${diffDays}d`;
  }
  const d = new Date(lastSeenMs);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Level-2 Subpage: Authorized Cloud Devices with Dialog-based revoke confirmation.
 */
export function GatewayDevicesSubpage({
  relayAccount,
  hideBackHeader = false,
  mobileSheet = false,
  onlineDeviceIds,
  maxRelayClients,
  onBack,
  onRefreshDevices,
  onDisconnectDevice,
  onRevokeDevice,
}: GatewayDevicesSubpageProps): React.ReactElement {
  const [confirmDevice, setConfirmDevice] = React.useState<RelayDeviceGroupView | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [disconnectingId, setDisconnectingId] = React.useState<string | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [revokedExpanded, setRevokedExpanded] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = React.useState<string | null>(null);
  const devices = relayAccount.devices ?? [];
  const { active: activeDevices, revoked: revokedDevices } = React.useMemo(
    () => groupRelayDevices(devices, relayAccount.instances ?? []),
    [devices, relayAccount.instances],
  );
  const effectiveOnlineIds = onlineDeviceIds ?? relayAccount.onlineRelayDeviceIds;
  const hasOnlineInfo = Array.isArray(effectiveOnlineIds);
  const onlineSet = React.useMemo(
    () => new Set(effectiveOnlineIds ?? []),
    [effectiveOnlineIds],
  );
  const relayLimit =
    typeof maxRelayClients === 'number' && Number.isFinite(maxRelayClients) && maxRelayClients > 0
      ? maxRelayClients
      : typeof relayAccount.maxRelayClients === 'number' &&
          Number.isFinite(relayAccount.maxRelayClients) &&
          relayAccount.maxRelayClients > 0
        ? relayAccount.maxRelayClients
        : 3;
  const onlineActiveCount = hasOnlineInfo
    ? activeDevices.filter((d) => onlineSet.has(d.deviceId)).length
    : 0;

  const handleDisconnect = async (dev: RelayDeviceGroupView): Promise<void> => {
    if (!onDisconnectDevice || busy || disconnectingId !== null) return;
    setDisconnectingId(dev.deviceId);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await onDisconnectDevice(dev.deviceId);
      if (res.ok) {
        setNoticeMsg(
          t('settings.cloudDeviceRelayDisconnectedNotice', { name: dev.label || dev.deviceId }),
        );
      } else {
        setErrorMsg(res.message || t('settings.cloudActionFailed'));
      }
    } finally {
      setDisconnectingId(null);
    }
  };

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

  const handleRefresh = async (): Promise<void> => {
    if (!onRefreshDevices || refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshDevices();
    } finally {
      setRefreshing(false);
    }
  };

  const renderDeviceRow = (dev: RelayDeviceGroupView, isRevoked: boolean): React.ReactElement => {
    const isCurrent = dev.deviceId === relayAccount.deviceId;
    const labelStr = dev.label || dev.deviceId;
    const plat = (dev.platform || '').trim().toLowerCase();
    const isMobileDev = plat ? plat === 'ios' || plat === 'android' || plat === 'mobile' : MOBILE_LABEL_REGEX.test(labelStr);
    const isWebDev = plat === 'web';
    const lastSeenText = formatLastSeen(dev.lastSeenMs);
    const gatewaysText = dev.instanceNames.length > 0 ? dev.instanceNames.join(', ') : '';
    const isRelayOnline = !isRevoked && hasOnlineInfo && onlineSet.has(dev.deviceId);
    const isDisconnecting = disconnectingId === dev.deviceId;
    const canDisconnect = isRelayOnline && !isCurrent && Boolean(onDisconnectDevice);
    return (
      <div
        key={dev.deviceId}
        data-testid={`cloud-device-group-${dev.deviceId}`}
        className={`flex gap-3 py-3${mobileSheet ? ' flex-col' : ' items-start justify-between gap-4'}${isRevoked ? ' opacity-70' : ''}`}
      >
        <div className="min-w-0 flex flex-col gap-1">
          <span className="inline-flex flex-wrap items-center gap-2 text-body text-foreground">
            {isMobileDev ? (
              <Smartphone size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : isWebDev ? (
              <Globe size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Laptop size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="font-medium">{labelStr}</span>
            {isCurrent ? <Badge variant="secondary">{t('settings.cloudDeviceCurrentBadge')}</Badge> : null}
            {isRelayOnline ? (
              <Badge variant="success" size="status" data-testid={`cloud-device-relay-badge-${dev.deviceId}`}>
                {t('settings.cloudDeviceRelayOnlineBadge')}
              </Badge>
            ) : null}
            {isRevoked ? <Badge variant="destructive">{t('settings.cloudDeviceRevokedBadge')}</Badge> : null}
          </span>
          <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
            {gatewaysText ? <span>{t('settings.cloudDeviceGatewaysLabel', { gateways: gatewaysText })}</span> : null}
            {lastSeenText ? (
              <span className="tabular-nums">
                {gatewaysText ? '· ' : ''}
                {t('settings.cloudDeviceLastSeen', { time: lastSeenText })}
              </span>
            ) : null}
          </div>
        </div>
        <div className={`flex shrink-0 items-center gap-2${mobileSheet ? ' justify-end' : ''}`}>
          {canDisconnect ? (
            <Button
              density={mobileSheet ? 'mobile' : 'desktop'}
              type="button"
              variant="outline"
              size="xs"
              className="hf-press"
              disabled={busy || disconnectingId !== null}
              aria-busy={isDisconnecting || undefined}
              data-testid={`cloud-disconnect-device-${dev.deviceId}`}
              onClick={() => void handleDisconnect(dev)}
            >
              {isDisconnecting
                ? t('settings.cloudDeviceRelayDisconnectingBtn')
                : t('settings.cloudDeviceRelayDisconnectBtn')}
            </Button>
          ) : null}
          {!isRevoked ? (
            <Button
              density={mobileSheet ? 'mobile' : 'desktop'}
              type="button"
              variant="ghost"
              size="xs"
              className="hf-press"
              disabled={busy || disconnectingId !== null}
              data-testid={`cloud-revoke-device-${dev.deviceId}`}
              onClick={() => {
                setErrorMsg(null);
                setConfirmDevice(dev);
              }}
            >
              {t('settings.cloudDeviceRevokeBtn')}
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-5 pb-6" data-testid="gateway-devices-subpage">
      {hideBackHeader ? (
        hasOnlineInfo || onRefreshDevices ? (
          <div className="flex items-center justify-between gap-2">
            {hasOnlineInfo ? (
              <Badge variant="secondary" size="status" className="tabular-nums" data-testid="cloud-devices-quota-badge">
                {t('settings.cloudDeviceRelayQuotaBadge', { count: String(onlineActiveCount), limit: String(relayLimit) })}
              </Badge>
            ) : (
              <span />
            )}
            {onRefreshDevices ? (
              <Button
                density={mobileSheet ? 'mobile' : 'desktop'}
                type="button"
                variant="outline"
                size="xs"
                className="hf-press"
                disabled={refreshing || Boolean(relayAccount.busy)}
                data-testid="cloud-devices-refresh-btn"
                onClick={() => void handleRefresh()}
              >
                <RefreshCw
                  size={12}
                  className={refreshing || relayAccount.busy ? 'animate-spin' : undefined}
                  aria-hidden="true"
                />
                <span>{t('settings.cloudDevicesRefreshBtn')}</span>
              </Button>
            ) : null}
          </div>
        ) : null
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <Button
              density={mobileSheet ? 'mobile' : 'desktop'}
              type="button"
              variant="ghost"
              size="sm"
              className="hf-press sm:-ml-2"
              data-testid="gateway-subpage-back-btn"
              onClick={onBack}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>{t('settings.gatewayBackToList')}</span>
            </Button>
            {onRefreshDevices ? (
              <Button
                density={mobileSheet ? 'mobile' : 'desktop'}
                type="button"
                variant="outline"
                size="xs"
                className="hf-press"
                disabled={refreshing || Boolean(relayAccount.busy)}
                data-testid="cloud-devices-refresh-btn"
                onClick={() => void handleRefresh()}
              >
                <RefreshCw
                  size={12}
                  className={refreshing || relayAccount.busy ? 'animate-spin' : undefined}
                  aria-hidden="true"
                />
                <span>{t('settings.cloudDevicesRefreshBtn')}</span>
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-title font-semibold text-foreground">{t('settings.gatewaySubpageDevices')}</h3>
            {hasOnlineInfo ? (
              <Badge variant="secondary" size="status" className="tabular-nums" data-testid="cloud-devices-quota-badge">
                {t('settings.cloudDeviceRelayQuotaBadge', { count: String(onlineActiveCount), limit: String(relayLimit) })}
              </Badge>
            ) : null}
          </div>
        </>
      )}

      {noticeMsg ? (
        <div role="status" className="rounded-card surface-success-pill px-3 py-2 text-caption">
          {noticeMsg}
        </div>
      ) : null}
      {errorMsg && !confirmDevice ? (
        <div role="alert" className="rounded-card border badge-tint-destructive px-3 py-2 text-caption">
          {errorMsg}
        </div>
      ) : null}

      {devices.length === 0 ? (
        <div className="rounded-panel border border-border-subtle bg-card px-4 py-4">
          <p className="text-aux text-muted-foreground">{t('settings.cloudDevicesEmpty')}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col divide-y divide-border-subtle rounded-panel border border-border-subtle bg-card px-4">
            {activeDevices.map((dev) => renderDeviceRow(dev, false))}
          </div>

          {revokedDevices.length > 0 ? (
            <div className="flex flex-col gap-2">
              <Button
                density={mobileSheet ? 'mobile' : 'desktop'}
                type="button"
                variant="ghost"
                size="xs"
                className="self-start"
                data-testid="cloud-devices-revoked-toggle"
                onClick={() => setRevokedExpanded((prev) => !prev)}
              >
                <ChevronDown
                  size={13}
                  className={`transition-transform ${revokedExpanded ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
                <span>{t('settings.cloudDevicesRevokedToggle', { count: String(revokedDevices.length) })}</span>
              </Button>
              <div className="hf-collapse-grid" data-open={revokedExpanded ? 'true' : 'false'}>
                <div className="hf-collapse-grid__inner">
                  <div className="flex flex-col divide-y divide-border-subtle rounded-panel border border-border-subtle bg-card/70 px-4">
                    {revokedDevices.map((dev) => renderDeviceRow(dev, true))}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {confirmDevice ? (
        <ModalShell
          open
          onOpenChange={(next) => {
            if (!next && !busy) {
              setErrorMsg(null);
              setConfirmDevice(null);
            }
          }}
          portal={false}
          mobileSheet={mobileSheet}
          size="sm"
          maxHeight="none"
          scrollableBody={false}
          showClose={false}
          data-testid="gateway-revoke-device-dialog"
          title={t('settings.cloudDeviceRevokeBtn')}
          description={confirmDevice.label || confirmDevice.deviceId}
          footer={
            <>
              <Button
                density={mobileSheet ? 'mobile' : 'desktop'}
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setErrorMsg(null);
                  setConfirmDevice(null);
                }}
              >
                {t('settings.cancel')}
              </Button>
              <Button
                density={mobileSheet ? 'mobile' : 'desktop'}
                type="button"
                variant="destructive"
                size="sm"
                disabled={busy}
                data-testid={`cloud-revoke-confirm-${confirmDevice.deviceId}`}
                onClick={() => void handleConfirmRevoke()}
              >
                {t('settings.cloudDeviceRevokeConfirmBtn')}
              </Button>
            </>
          }
        >
          {confirmDevice.deviceId === relayAccount.deviceId || errorMsg ? (
            <div className="flex flex-col gap-2">
              {confirmDevice.deviceId === relayAccount.deviceId ? (
                <p className="rounded-card border badge-tint-destructive px-3 py-2 text-caption">
                  {t('settings.cloudDeviceRevokeCurrentWarn')}
                </p>
              ) : null}
              {errorMsg ? (
                <p role="alert" className="text-caption text-destructive">
                  {errorMsg}
                </p>
              ) : null}
            </div>
          ) : null}
        </ModalShell>
      ) : null}
    </div>
  );
}
