import * as React from 'react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Switch } from '../primitives/Switch.js';
import { SettingInset, SettingRow, SettingSection } from './SettingRow.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';

export interface PrivacyDiagnosticsPanelProps {
  enabled: boolean;
  anonIdShort?: string;
  recentSummaries?: readonly unknown[];
  onToggle: (enabled: boolean) => void;
  onResetAnonId?: () => void;
  onExportDiagnostics?: () => void;
}

export function PrivacyDiagnosticsPanel({
  enabled,
  anonIdShort,
  recentSummaries,
  onToggle,
  onResetAnonId,
  onExportDiagnostics,
}: PrivacyDiagnosticsPanelProps): React.ReactElement {
  const [showRecent, setShowRecent] = React.useState(false);

  return (
    <SettingSection anchorId="privacy-diagnostics">
      <SettingsSectionHeading
        title={t('settings.privacyTitle')}
        hint={t('settings.privacyHint')}
      />
      <SettingInset>
        <SettingRow
          label={t('settings.privacyToggleLabel')}
          hint={t('settings.privacyToggleHint')}
          anchorId="telemetry-opt-in"
          onLabelActivate={() => onToggle(!enabled)}
        >
          <Switch
            checked={enabled}
            aria-label={t('settings.privacyToggleLabel')}
            onCheckedChange={(checked) => onToggle(checked)}
          />
        </SettingRow>

        <SettingRow
          label={t('settings.privacyRecentBtn')}
          hint={anonIdShort ? `ID: ${anonIdShort}` : undefined}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowRecent((v) => !v)}
            >
              {t('settings.privacyRecentBtn')}
            </Button>
            {onResetAnonId ? (
              <Button type="button" variant="outline" size="sm" onClick={onResetAnonId}>
                {t('settings.privacyResetIdBtn')}
              </Button>
            ) : null}
            {onExportDiagnostics ? (
              <Button type="button" variant="outline" size="sm" onClick={onExportDiagnostics}>
                {t('settings.privacyExportBtn')}
              </Button>
            ) : null}
          </div>
        </SettingRow>

        {showRecent ? (
          <div className="border-t border-border-subtle px-4 py-3">
            {recentSummaries && recentSummaries.length > 0 ? (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-code text-aux text-muted-foreground">
                {JSON.stringify(recentSummaries, null, 2)}
              </pre>
            ) : (
              <p className="text-caption text-muted-foreground">
                {t('settings.privacyRecentEmpty')}
              </p>
            )}
          </div>
        ) : null}
      </SettingInset>
    </SettingSection>
  );
}
