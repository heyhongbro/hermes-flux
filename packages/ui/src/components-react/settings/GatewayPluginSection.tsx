import * as React from 'react';
import { RefreshCw } from 'lucide-react';
import { evaluateGatewayRelayAccess, isPluginConfirmedNotInstalled, type GatewayPluginUpdateState } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { SettingField, SettingRow, SettingSection } from './SettingRow.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';

export function resolveMissingPluginLabel(pluginUpdate?: GatewayPluginUpdateState | null): string {
  if (!pluginUpdate?.installed && pluginUpdate?.phase === 'checking') {
    return t('settings.pluginUpdateStatusChecking');
  }
  if (!pluginUpdate?.installed && pluginUpdate?.phase === 'failed') {
    return t('settings.pluginCheckStatusFailed');
  }
  return isPluginConfirmedNotInstalled(pluginUpdate)
    ? t('settings.gatewayMobilePluginNotInstalled')
    : t('settings.gatewayPluginUnknown');
}

export function GatewayPluginMissingSection({
  hideBackHeader,
  density,
  gatewayId,
  connected,
  hasRelay,
  cloudSignedIn,
  canOpenDirectInstall,
  pluginUpdate,
  onCheck,
  onOpenLogin,
  onInstall,
}: {
  hideBackHeader: boolean;
  density: 'desktop' | 'mobile';
  gatewayId: string;
  connected: boolean;
  hasRelay: boolean;
  cloudSignedIn: boolean;
  canOpenDirectInstall: boolean;
  pluginUpdate?: GatewayPluginUpdateState | null;
  onCheck?: (gatewayId: string, opts?: { force?: boolean }) => Promise<void> | void;
  onOpenLogin?: () => void;
  onInstall: () => void;
}): React.ReactElement {
  const access = evaluateGatewayRelayAccess({
    cloudSignedIn,
    hasRelay,
    status: connected ? 'connected' : 'offline',
    pluginUpdate,
    hasDirectInstallAction: canOpenDirectInstall,
  });
  const checking = access.pluginChecking;
  const failed = access.pluginCheckFailed;
  const confirmedMissing = access.pluginConfirmedNotInstalled;
  const needsInstall = access.needsPluginInstallOrBind;
  const missingLabel = resolveMissingPluginLabel(pluginUpdate);
  const badgeVariant: React.ComponentProps<typeof Badge>['variant'] = failed
    ? 'destructive'
    : checking
      ? 'secondary'
      : 'outline';
  const hintKey: Parameters<typeof t>[0] = checking
    ? 'settings.gatewayDesktopPluginHintChecking'
    : failed
      ? 'settings.gatewayDesktopPluginHintCheckFailed'
      : !needsInstall
        ? 'settings.gatewayDesktopPluginHintRelayUnchecked'
        : !cloudSignedIn
          ? 'settings.gatewayDesktopPluginHintSignedOut'
          : canOpenDirectInstall
            ? 'settings.gatewayDesktopPluginHintDirectOnline'
            : 'settings.gatewayDesktopPluginHintOffline';
  const showCheckBtn =
    connected && Boolean(onCheck) && (checking || failed || !confirmedMissing);

  return (
    <GatewayPluginSection
      hideBackHeader={hideBackHeader}
      compactSingleRow
      titleKey="settings.gatewayMobilePluginRow"
      hintKey={hintKey}
      summary={{
        currentLabel: null,
        versionHint: missingLabel,
        badgeVariant,
        statusText: missingLabel,
        badgeTitle: failed && pluginUpdate?.errorMessage ? pluginUpdate.errorMessage : undefined,
        pluginBusy: checking,
        actionButtons: (
          <div className="flex flex-wrap items-center gap-2">
            {showCheckBtn ? (
              <Button
                density={density}
                type="button"
                variant="outline"
                size="xs"
                className="hf-press"
                disabled={checking}
                data-testid="gateway-plugin-check-btn"
                onClick={() => void onCheck?.(gatewayId, { force: true })}
              >
                <RefreshCw size={12} className={checking ? 'animate-spin' : undefined} aria-hidden="true" />
                <span>
                  {checking
                    ? t('settings.pluginUpdateStatusChecking')
                    : failed
                      ? t('settings.pluginCheckBtnRetry')
                      : t('settings.pluginCheckBtn')}
                </span>
              </Button>
            ) : null}
            {needsInstall ? (
              !cloudSignedIn && onOpenLogin ? (
                <Button
                  density={density}
                  type="button"
                  variant="outline"
                  size="xs"
                  className="hf-press"
                  data-testid="gateway-plugin-login-btn"
                  onClick={onOpenLogin}
                >
                  <span>{t('settings.gatewayMobileRelayGuideStep2Cta')}</span>
                </Button>
              ) : (
                <Button
                  density={density}
                  type="button"
                  variant={canOpenDirectInstall ? 'default' : 'outline'}
                  size="xs"
                  className="hf-press"
                  data-testid="gateway-plugin-install-btn"
                  onClick={onInstall}
                >
                  <span>
                    {canOpenDirectInstall
                      ? t('settings.gatewayDesktopPluginCtaDirectInstall')
                      : t('settings.directInstallManualBtn')}
                  </span>
                </Button>
              )
            ) : null}
          </div>
        ),
        stripNode: null,
        mobileBadge: null,
        mobileInlineSlot: null,
      }}
    />
  );
}

export interface GatewayPluginSummaryView {
  currentLabel: string | null;
  versionHint: string;
  badgeVariant: React.ComponentProps<typeof Badge>['variant'];
  statusText: string;
  badgeTitle?: string;
  pluginBusy: boolean;
  actionButtons: React.ReactNode;
  stripNode: React.ReactNode;
  mobileBadge: React.ReactNode;
  mobileInlineSlot: React.ReactNode;
}

export function GatewayPluginSection({
  summary,
  hideBackHeader,
  compactSingleRow = false,
  titleKey = 'settings.pluginUpdateTitle',
  hintKey = 'settings.pluginUpdateHint',
}: {
  summary: GatewayPluginSummaryView;
  hideBackHeader: boolean;
  compactSingleRow?: boolean;
  titleKey?: Parameters<typeof t>[0];
  hintKey?: Parameters<typeof t>[0];
}): React.ReactElement {
  return (
    <SettingSection anchorId="gateway-plugin-update" className="border-t border-border-subtle pt-4">
      <SettingsSectionHeading
        title={t(titleKey)}
        hint={t(hintKey)}
        compact={compactSingleRow}
        meta={
          <>
            {compactSingleRow && summary.currentLabel && (
              <span className="break-all font-code text-aux text-muted-foreground" data-testid="gateway-plugin-version">
                {summary.currentLabel}
              </span>
            )}
            <Badge variant={summary.badgeVariant} title={summary.badgeTitle} data-testid="gateway-plugin-status-badge">
              {summary.statusText}
            </Badge>
          </>
        }
        action={compactSingleRow ? summary.actionButtons : undefined}
      />
      {compactSingleRow ? (
        summary.stripNode
      ) : (
        <div className="flex flex-col gap-3">
          {hideBackHeader ? (
            <div className="py-2">
              <SettingField
                label={t('settings.pluginUpdatePluginName')}
                meta={<span className="font-code text-caption text-muted-foreground">{summary.versionHint}</span>}
              >
                {summary.actionButtons}
              </SettingField>
            </div>
          ) : (
            <SettingRow label={t('settings.pluginUpdatePluginName')} hint={summary.versionHint}>
              {summary.actionButtons}
            </SettingRow>
          )}
          {summary.stripNode}
        </div>
      )}
    </SettingSection>
  );
}
