import type { FluxDensity } from '../../tokens/flux.js';
import * as React from 'react';
import { t } from '../../i18n/index.js';
import { Switch } from '../primitives/Switch.js';
import { SettingGroup, SettingRow } from './SettingRow.js';

export interface PrivacyDiagnosticsPanelProps {
  enabled: boolean;
  anonIdShort?: string;
  recentSummaries?: readonly unknown[];
  density?: FluxDensity;
  onToggle?: (enabled: boolean) => void;
  onResetAnonId?: () => void;
  onExportDiagnostics?: () => void;
}

export function PrivacyDiagnosticsPanel({
  enabled,
  density = 'desktop',
  onToggle,
}: PrivacyDiagnosticsPanelProps): React.ReactElement {
  return (
    <SettingGroup density={density} title={t('settings.privacyTitle')}>
      <SettingRow
        density={density}
        disabled={!onToggle}
        label={t('settings.privacyToggleLabel')}
        hint={t('settings.privacyToggleHint')}
        anchorId="telemetry-opt-in"
        onLabelActivate={() => onToggle?.(!enabled)}
      >
        <Switch
          density={density}
          disabled={!onToggle}
          checked={enabled}
          aria-label={t('settings.privacyToggleLabel')}
          data-testid={density === 'mobile' ? 'mobile-telemetry-opt-in-switch' : 'telemetry-opt-in-switch'}
          onCheckedChange={onToggle}
        />
      </SettingRow>
    </SettingGroup>
  );
}
