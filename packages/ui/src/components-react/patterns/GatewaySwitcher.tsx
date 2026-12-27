import * as React from 'react';
import { isRelayDeviceIdentityError, isRelayGatewayDisabledError, isRelayQuotaExceededError } from '@hermes-flux/core';
import { KeyRound, Power, RefreshCw, Server, Settings2 } from 'lucide-react';
import { t, type I18nKey } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { SegmentedControl } from './SegmentedControl.js';
import { Button } from '../primitives/Button.js';
import { Select, type SelectOption } from '../primitives/Select.js';

export type GatewayStatusKind = 'connected' | 'connecting' | 'offline' | 'disabled' | 'auth_error';

export interface GatewaySwitcherItem {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly status: GatewayStatusKind;
  readonly error?: string;
}

export interface GatewayStatusVisualMeta {
  readonly dotClass: string;
  readonly dotPulse?: boolean;
  readonly labelKey: I18nKey;
}

/** 统一映射网关连接状态点样式与文案键，供开关器、列表与守卫共用。 */
export function resolveGatewayStatusVisual(status: GatewayStatusKind): GatewayStatusVisualMeta {
  switch (status) {
    case 'connected':
      return { dotClass: 'bg-success', labelKey: 'settings.gatewayConnected' };
    case 'connecting':
      return { dotClass: 'bg-warning', dotPulse: true, labelKey: 'settings.gatewayConnecting' };
    case 'auth_error':
      return { dotClass: 'bg-destructive', labelKey: 'settings.gatewayStatusAuthError' };
    case 'disabled':
      return { dotClass: 'hf-gw-status-dot--disabled', labelKey: 'settings.gatewayStatusDisabled' };
    case 'offline':
    default:
      return { dotClass: 'hf-gw-status-dot--offline', labelKey: 'settings.gatewayDisconnected' };
  }
}

export interface GatewaySwitcherProps {
  readonly gateways?: readonly GatewaySwitcherItem[];
  readonly selectedGatewayId?: string;
  readonly onSelectGateway?: (gatewayId: string) => void;
  /** toolbar=顶栏无框紧凑选择器；bar=带作用域标签与地址提示的横条；sheet=移动端底部抽屉模式 */
  readonly variant?: 'toolbar' | 'bar' | 'sheet' | 'segments';
  readonly strictSelection?: boolean;
  readonly includeAll?: boolean;
  readonly allLabel?: string;
  readonly triggerVariant?: 'field' | 'subtle' | 'ghost';
  readonly size?: 'default' | 'sm' | 'xs';
  readonly sheetPortal?: boolean;
  readonly fit?: 'auto' | 'full';
  readonly showHost?: boolean;
  readonly density?: 'desktop' | 'mobile';
  readonly className?: string;
  readonly selectClassName?: string;
  readonly 'data-testid'?: string;
}

function formatGatewayHost(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export function GatewayTriggerContent({
  gateway,
  extraLabel,
}: {
  gateway: GatewaySwitcherItem;
  extraLabel?: string;
}): React.ReactElement {
  const meta = resolveGatewayStatusVisual(gateway.status);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        className="relative inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground"
        aria-hidden="true"
      >
        <Server size={14} />
        <span
          className={cn(
            'absolute bottom-0 right-0 size-1 rounded-full border border-background box-content',
            meta.dotClass,
            gateway.status === 'offline' && 'bg-muted-foreground',
            gateway.status === 'disabled' && 'bg-muted-foreground opacity-50',
            meta.dotPulse && 'hf-gw-status-dot--pulse',
          )}
        />
      </span>
      <span className="truncate text-caption font-medium text-foreground">
        {extraLabel ? `${gateway.name} · ${extraLabel}` : gateway.name}
      </span>
    </span>
  );
}

export function GatewayOptionContent({
  gateway,
  mobile,
  extraLabel,
  showHost = true,
}: {
  gateway: GatewaySwitcherItem;
  mobile: boolean;
  extraLabel?: string;
  showHost?: boolean;
}): React.ReactElement {
  const meta = resolveGatewayStatusVisual(gateway.status);
  const host = showHost && gateway.url ? formatGatewayHost(gateway.url) : '';
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0">
      <span className="flex min-w-0 items-center gap-2">
        <span className={cn('size-2 shrink-0 rounded-full', meta.dotClass,
          gateway.status === 'offline' && 'bg-muted-foreground',
          gateway.status === 'disabled' && 'bg-muted-foreground opacity-50')} aria-hidden="true" />
        <span className={cn('truncate font-medium text-foreground', mobile ? 'text-body' : 'text-aux')}>
          {extraLabel ? `${gateway.name} · ${extraLabel}` : gateway.name}
        </span>
        <span className={cn('shrink-0 text-muted-foreground', mobile ? 'text-caption' : 'font-code text-micro')}>{t(meta.labelKey)}</span>
      </span>
      {host ? (
        <span className={cn('truncate pl-4 font-code text-muted-foreground', mobile ? 'text-aux' : 'text-micro')}>{host}</span>
      ) : null}
    </span>
  );
}

/**
 * 全站唯一多网关切换器（统一替代设置页丑下拉框、定时任务跨区引用的 ScopeBar 与移动端自绘选择器）。
 * 单网关时自动隐身，零多余视觉噪音。
 */
export function GatewaySwitcher({
  gateways,
  selectedGatewayId,
  onSelectGateway,
  variant = 'toolbar',
  strictSelection = false,
  includeAll = false,
  allLabel,
  triggerVariant,
  size,
  sheetPortal,
  fit,
  showHost = true,
  density = 'desktop',
  className,
  selectClassName,
  'data-testid': dataTestId = 'settings-gateway-select',
}: GatewaySwitcherProps): React.ReactElement | null {
  const uid = React.useId();
  if (!gateways?.length) return null;
  const selected = gateways.find(g => g.id === selectedGatewayId) ?? (strictSelection ? undefined : gateways[0]);
  if (gateways.length === 1 && (includeAll || selected)) return null;
  const byId = new Map<string, GatewaySwitcherItem>(gateways.map((gw) => [gw.id, gw]));
  const allText = allLabel ?? t('settings.gatewayScopeLabel');
  const isAll = Boolean(includeAll && (!selectedGatewayId || selectedGatewayId === 'all'));
  const options: SelectOption[] = [
    ...(includeAll ? [{ value: 'all', label: allText }] : []),
    ...gateways.map((gw) => ({
      value: gw.id,
      label: gw.name,
    })),
  ];
  const isSheet = variant === 'sheet' || density === 'mobile';
  const resolvedFit = fit ?? (variant === 'sheet' ? 'full' : 'auto');

  if (!includeAll && variant === 'segments' && selected && gateways.length === 2 && gateways.every(g => g.name.length <= 8)) {
    return <SegmentedControl density={density} fullWidth={density === 'mobile'} ariaLabel={t('settings.gatewayScopeLabel')}
      value={selected.id} options={options} disabled={!onSelectGateway}
      onChange={id => onSelectGateway?.(id)} />;
  }

  const selectControl = (
    <Select
      id={strictSelection || includeAll ? uid : 'settings-gateway-scope-select'}
      data-testid={dataTestId}
      variant={triggerVariant ?? 'ghost'}
      size={size ?? (isSheet && variant !== 'toolbar' ? 'sm' : 'xs')}
      fit={resolvedFit}
      density={density}
      sheetPortal={sheetPortal ?? (variant !== 'bar')}
      indicator="chevrons"
      align="end"
      presentation={isSheet ? 'sheet' : 'menu'}
      className={cn(
        resolvedFit === 'full' ? 'w-full' : 'w-auto min-w-0 max-w-44 gap-2 px-2',
        selectClassName,
      )}
      contentClassName="w-64"
      ariaLabel={t('settings.gatewayScopeLabel')}
      value={isAll ? 'all' : (selected?.id ?? '')}
      disabled={!onSelectGateway}
      groups={[{ label: t('settings.gatewayScopeLabel'), options }]}
      onChange={(nextId) => onSelectGateway?.(nextId)}
      renderValue={(val) => {
        if (includeAll && val === 'all') {
          return (
            <span className="flex min-w-0 items-center gap-2">
              <Server size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate text-caption font-medium text-foreground">{allText}</span>
            </span>
          );
        }
        const gw = byId.get(val) ?? selected;
        return gw ? <GatewayTriggerContent gateway={gw} /> : <span>{t('flux.choose')}</span>;
      }}
      renderOption={(option) => {
        if (includeAll && option.value === 'all') {
          return (
            <span className="flex min-w-0 items-center gap-2">
              <Server size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className={cn('truncate font-medium text-foreground', isSheet ? 'text-body' : 'text-aux')}>
                {allText}
              </span>
            </span>
          );
        }
        const gw = byId.get(option.value);
        return gw ? <GatewayOptionContent gateway={gw} mobile={isSheet} showHost={showHost} /> : <span>{option.label}</span>;
      }}
    />
  );

  if (variant === 'toolbar' || variant === 'segments' || variant === 'sheet') {
    return selectControl;
  }

  return (
    <div
      data-testid="settings-gateway-scope-bar"
      title={selected?.url}
      className={cn(
        'm-settings-scope-bar flex items-center justify-between gap-3 border-b border-border-subtle py-2',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Server size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate text-caption font-medium text-muted-foreground">
          {t('settings.gatewayScopeLabel')}
        </span>
      </div>
      <div className="flex min-w-0 shrink-0 items-center">
        {selectControl}
      </div>
    </div>
  );
}

export interface GatewayScopeGuardProps {
  readonly gateways?: readonly GatewaySwitcherItem[];
  readonly selectedGatewayId?: string;
  readonly onConnectGateway?: (gatewayId: string) => Promise<void> | void;
  readonly onToggleGatewayEnabled?: (gatewayId: string, enabled: boolean) => Promise<void> | void;
  readonly onRelayReauthorizeDevice?: () => Promise<{ ok: boolean; message?: string } | void> | void;
  readonly relayBusy?: boolean;
  readonly onOpenGatewaySettings: (gatewayId?: string) => void;
  readonly includeSingle?: boolean;
  readonly fillHeight?: boolean;
  readonly density?: 'desktop' | 'mobile';
  readonly children: React.ReactNode;
}

/**
 * 多网关所选实例离线或停用时的统一恢复拦截视图。
 */
export function GatewayScopeGuard({
  gateways,
  selectedGatewayId,
  onConnectGateway,
  onToggleGatewayEnabled,
  onRelayReauthorizeDevice,
  relayBusy = false,
  onOpenGatewaySettings,
  fillHeight = false,
  includeSingle = false,
  density = 'desktop',
  children,
}: GatewayScopeGuardProps): React.ReactElement {
  const [reauthError, setReauthError] = React.useState<string | null>(null);
  const selectedIdForReset = selectedGatewayId ?? gateways?.[0]?.id ?? '';
  React.useEffect(() => {
    setReauthError(null);
  }, [selectedIdForReset]);

  if (!gateways?.length || (!includeSingle && gateways.length < 2)) {
    return <>{children}</>;
  }
  const selected = gateways.find((gw) => gw.id === selectedGatewayId) ?? gateways[0];
  if (selected.status === 'connected') {
    return <>{children}</>;
  }

  const iconSize = density === 'mobile' ? 14 : 13;
  const inlineSize = density === 'mobile' ? 'sm' : 'action';
  const inlineActions = cn('flex flex-wrap items-center gap-2', density === 'mobile' && 'gap-y-4');
  if (selected.status === 'disabled') {
    return (
      <div className={fillHeight ? 'p-4' : 'py-2'} data-testid="settings-gateway-disabled-guard">
        <div className="flex flex-col gap-3 p-2">
          <div className="flex items-start gap-3">
            <Power size={18} className="mt-1 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-body font-medium text-foreground">
                {t('settings.gatewayDisabledGuardTitle', { name: selected.name })}
              </span>
              <span className="text-caption text-muted-foreground">{t('settings.gatewayDisabledGuardDesc')}</span>
            </div>
          </div>
          <div className={inlineActions}>
            {onToggleGatewayEnabled ? (
              <Button
                type="button"
                size={inlineSize}
                density={density}
                data-testid="settings-scope-enable-btn"
                onClick={() => {
                  void onToggleGatewayEnabled(selected.id, true);
                }}
              >
                {t('settings.gatewayEnableBtn')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size={inlineSize}
              density={density}
              onClick={() => onOpenGatewaySettings(selected.id)}
            >
              <Settings2 size={iconSize} aria-hidden="true" />
              {t('settings.gatewayOpenSettingsBtn')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={fillHeight ? 'p-4' : 'py-2'} data-testid="settings-gateway-offline-guard">
      <div className="flex flex-col gap-3 p-2">
        <div className="flex items-start gap-3">
          <Server
            size={18}
            className={cn('mt-1 shrink-0', selected.status === 'auth_error' ? 'text-destructive' : 'text-warning')}
            aria-hidden="true"
          />
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-body font-medium text-foreground">
              {(() => {
                if (isRelayGatewayDisabledError(selected.error)) return t('conn.gatewayRelayPausedTitle');
                const qk = isRelayQuotaExceededError(selected.error);
                if (qk === 'clients') return t('conn.quotaMaxClientsTitle');
                if (qk === 'gateways') return t('conn.quotaMaxGatewaysTitle');
                return t('settings.gatewayOfflineGuardTitle', { name: selected.name });
              })()}
            </span>
            <span className="text-caption text-muted-foreground">
              {(() => {
                if (isRelayGatewayDisabledError(selected.error)) return t('conn.gatewayRelayPausedDesc');
                const qk = isRelayQuotaExceededError(selected.error);
                if (qk === 'clients') return t('conn.quotaMaxClientsDesc');
                if (qk === 'gateways') return t('conn.quotaMaxGatewaysDesc');
                return selected.error || t('settings.gatewayOfflineGuardDesc');
              })()}
            </span>
            {reauthError ? (
              <span className="text-caption text-destructive" data-testid="settings-scope-reauth-error">
                {reauthError}
              </span>
            ) : null}
          </div>
        </div>
        <div className={inlineActions}>
          {selected.status === 'auth_error' && isRelayDeviceIdentityError(selected.error) ? (
            onRelayReauthorizeDevice ? (
              <Button
                type="button"
                variant="outline"
                size={inlineSize}
                density={density}
                data-testid="relay-reauthorize-device-btn"
                disabled={Boolean(relayBusy)}
                onClick={async () => {
                  setReauthError(null);
                  const res = await onRelayReauthorizeDevice();
                  if (res && !res.ok) {
                    setReauthError(res.message || t('settings.cloudActionFailed'));
                  }
                }}
              >
                <KeyRound size={iconSize} aria-hidden="true" />
                {relayBusy ? t('settings.cloudDeviceReauthorizingBtn') : t('settings.cloudDeviceReauthorizeBtn')}
              </Button>
            ) : null
          ) : isRelayGatewayDisabledError(selected.error) || isRelayQuotaExceededError(selected.error) === 'gateways' ? null : onConnectGateway ? (
            <Button
              type="button"
              variant="outline"
              size={inlineSize}
              density={density}
              data-testid="settings-scope-reconnect-btn"
              disabled={selected.status === 'connecting'}
              onClick={() => {
                void onConnectGateway(selected.id);
              }}
            >
              <RefreshCw size={iconSize} className={selected.status === 'connecting' ? 'animate-spin' : undefined} aria-hidden="true" />
              {selected.status === 'connecting' ? t('settings.gatewayConnecting') : t('settings.gatewayReconnectBtn')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size={inlineSize}
            density={density}
            onClick={() => onOpenGatewaySettings(selected.id)}
          >
            <Settings2 size={iconSize} aria-hidden="true" />
            {t('settings.gatewayOpenSettingsBtn')}
          </Button>
        </div>
      </div>
    </div>
  );
}
