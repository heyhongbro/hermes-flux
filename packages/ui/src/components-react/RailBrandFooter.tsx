import * as React from 'react';
import { Download } from 'lucide-react';
import type { GatewayPluginUpdateSummary, TitlebarConnectionStatus } from '@hermes-flux/core';
import { t } from '../i18n/index.js';
import { BrandSwiftMark } from '../icons/BrandMark.js';
import { SettingsGlyph } from '../icons/titlebarGlyphs.js';
import { Button } from './primitives/Button.js';
import { Tooltip } from './primitives/Tooltip.js';
import type { TitlebarGatewayHealthItem } from './GatewayHealthPopover.js';
import type { AppUpdateSnapshot } from './settings/settingsModel.js';

export interface RailBrandFooterProps {
  gatewayConnected?: boolean;
  connectionStatus?: TitlebarConnectionStatus;
  gateways?: readonly TitlebarGatewayHealthItem[];
  appUpdate?: AppUpdateSnapshot;
  pluginUpdateSummary?: GatewayPluginUpdateSummary;
  onOpenSettings?: () => void;
  onDownloadUpdate?: () => void;
  onInstallUpdate?: () => void;
  onOpenAbout?: () => void;
  onReconnectGateway?: (gatewayId: string) => void;
  onDisconnectGateway?: (gatewayId: string) => void;
  onManageGateways?: () => void;
  onManageGatewayPluginUpdate?: (gatewayId?: string) => void;
}

/**
 * 左侧栏底部品牌与快捷工具尾栏：
 * 折纸雨燕 Logo + Hermes Flux + 网关实例状态标签 + 按需出现的下载更新按钮 + 设置按钮。
 * 规则：仅当检测到新版本（available / downloading / downloaded）时才展示下载按钮；
 * 已是最新版本时不展示任何更新按钮。
 */
export function RailBrandFooter({
  gatewayConnected = false,
  connectionStatus,
  gateways,
  appUpdate,
  pluginUpdateSummary,
  onOpenSettings,
  onDownloadUpdate,
  onInstallUpdate,
  onOpenAbout,
  onManageGateways,
  onManageGatewayPluginUpdate,
}: RailBrandFooterProps): React.ReactElement {
  const effectiveStatus: TitlebarConnectionStatus =
    connectionStatus ?? (gatewayConnected ? 'connected' : 'offline');

  const statusTitle =
    effectiveStatus === 'connected'
      ? t('titlebar.online')
      : effectiveStatus === 'partial'
        ? t('titlebar.partialOffline')
        : effectiveStatus === 'reconnecting'
          ? t('conn.reconnecting')
          : effectiveStatus === 'syncing'
            ? t('conn.syncing')
            : t('titlebar.offline');

  const gatewayCountText =
    gateways && gateways.length > 1
      ? `${gateways.filter((g) => g.connected).length}/${gateways.length}`
      : '';

  const hasPluginUpdates = Boolean(
    pluginUpdateSummary?.hasUpdates || gateways?.some((g) => g.pluginUpdateAvailable),
  );

  const updateStatus = appUpdate?.status;
  const showUpdateDownload =
    updateStatus === 'available' ||
    updateStatus === 'downloading' ||
    updateStatus === 'downloaded';

  const updateButtonTitle =
    updateStatus === 'downloading'
      ? t('settings.updateDownloading', { percent: String(appUpdate?.downloadPercent ?? 0) })
      : updateStatus === 'downloaded'
        ? t('settings.updateInstallBtn')
        : t('settings.updateAvailable', { version: appUpdate?.latestVersion || '' });

  const handleUpdateClick = (): void => {
    if (updateStatus === 'available') {
      onDownloadUpdate?.();
      return;
    }
    if (updateStatus === 'downloaded') {
      onInstallUpdate?.();
      return;
    }
    onOpenAbout?.();
  };

  return (
    <div
      className="flux-rail-brand-footer relative flex shrink-0 select-none items-center justify-between gap-2 px-3 py-2"
      data-testid="rail-brand-footer"
    >
      <div className="flex min-w-0 items-center gap-2">
        <BrandSwiftMark variant="mark" size={18} decorative />
        <span className="truncate text-caption font-semibold tracking-tight text-muted-foreground">
          Hermes Flux
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Tooltip
          content={`${t('gateway.healthTitle')} · ${statusTitle}${gatewayCountText ? ` (${gatewayCountText})` : ''}${hasPluginUpdates ? ` · ${t('settings.pluginUpdateTitle')}` : ''}`}
          placement="top"
        >
          <Button
            id="rail-gateway-health-btn"
            data-testid="rail-gateway-health-btn"
            type="button"
            variant="ghost"
            size="xs"
            className="gap-1 font-normal"
            aria-label={`${t('gateway.healthTitle')} · ${statusTitle}${hasPluginUpdates ? ` · ${t('settings.pluginUpdateTitle')}` : ''}`}
            onClick={() => {
              if (hasPluginUpdates && onManageGatewayPluginUpdate) {
                onManageGatewayPluginUpdate(pluginUpdateSummary?.primaryGatewayId ?? undefined);
                return;
              }
              (onManageGateways ?? onOpenSettings)?.();
            }}
          >
            <span
              className="titlebar-connection-indicator"
              data-connected={gatewayConnected}
              data-status={effectiveStatus}
            />
            <span className="whitespace-nowrap">{statusTitle}</span>
            {hasPluginUpdates ? (
              <span
                data-testid="rail-plugin-update-dot"
                className="size-2 shrink-0 rounded-full bg-warning"
                aria-hidden="true"
              />
            ) : null}
          </Button>
        </Tooltip>

        {showUpdateDownload ? (
          <Tooltip content={updateButtonTitle} placement="top">
            <Button
              id="rail-download-update-btn"
              data-testid="rail-download-update-btn"
              type="button"
              variant="ghost"
              size="icon-xs"
              className="relative"
              title={updateButtonTitle}
              aria-label={updateButtonTitle}
              onClick={handleUpdateClick}
            >
              <Download
                size={14}
                strokeWidth={1.75}
                className={updateStatus === 'downloading' ? 'animate-pulse' : undefined}
                aria-hidden="true"
              />
              {updateStatus === 'available' || updateStatus === 'downloaded' ? (
                <span
                  className="absolute right-1 top-1 size-2 rounded-full bg-success"
                  aria-hidden="true"
                />
              ) : null}
            </Button>
          </Tooltip>
        ) : null}

        <Tooltip content={t('titlebar.settings')} placement="top">
          <Button
            id="rail-open-settings-btn"
            data-testid="rail-open-settings-btn"
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('titlebar.settings')}
            onClick={onOpenSettings}
          >
            <SettingsGlyph />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
