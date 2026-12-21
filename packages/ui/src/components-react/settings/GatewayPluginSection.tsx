import * as React from 'react';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { SettingField, SettingRow, SettingSection } from './SettingRow.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';

export interface GatewayPluginSummaryView {
  currentLabel: string | null;
  versionHint: string;
  badgeVariant: React.ComponentProps<typeof Badge>['variant'];
  statusText: string;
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
            <Badge variant={summary.badgeVariant} data-testid="gateway-plugin-status-badge">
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
