import * as React from 'react';
import { t } from '../../i18n/index.js';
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
  onToggle,
}: PrivacyDiagnosticsPanelProps): React.ReactElement {
  return (
    <SettingSection>
      <SettingsSectionHeading title={t('settings.privacyTitle')} />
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
            data-testid="telemetry-opt-in-switch"
            onCheckedChange={(checked) => onToggle(checked)}
          />
        </SettingRow>
      </SettingInset>
    </SettingSection>
  );
}
