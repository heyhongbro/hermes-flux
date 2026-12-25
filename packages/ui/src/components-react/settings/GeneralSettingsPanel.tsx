import * as React from 'react';
import { LANGUAGE_SELECT_GROUPS, resolveSupportedLang, t, type I18nKey } from '../../i18n/index.js';
import { DEFAULT_CONVERSATION_ORG_PREFS, type ConversationOrgPrefs } from '../../tokens/conversationOrgPrefs.js';
import type { FluxDensity } from '../../tokens/flux.js';
import { DEFAULT_FOLLOW_UP_MODE } from '../../tokens/followUpMode.js';
import { Select } from '../primitives/Select.js';
import { Switch } from '../primitives/Switch.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SettingGroup, SettingRow, SettingSection, settingsStack } from './SettingRow.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';
import { PrivacyDiagnosticsPanel } from './PrivacyDiagnosticsPanel.js';
import type { SettingsActions, SettingsSnapshot } from './settingsModel.js';

type Preference = keyof Pick<ConversationOrgPrefs,
  'showDoneSection' | 'autoReopenOnSend' | 'showGatewayBadge' | 'showRowSubtitle'>;

interface GeneralProps {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  density?: FluxDensity;
  onPreferencesChange?: SettingsActions['onConversationOrgPrefsChange'];
}

interface PreferenceProps {
  field: Preference;
  anchorId: string;
  mobileTestId: string;
  prefs: ConversationOrgPrefs;
  density: FluxDensity;
  onChange?: GeneralProps['onPreferencesChange'];
}

function PreferenceRow({ field, anchorId, mobileTestId, prefs, density, onChange }: PreferenceProps) {
  const mobile = density === 'mobile';
  const labelKey: I18nKey = mobile ? `mobile.settings.${field}` : `settings.${field}`;
  const label = t(labelKey);
  const hintKey: I18nKey = `settings.${field}Desc`;
  const apply = (checked: boolean) => onChange?.({ [field]: checked });
  return (
    <SettingRow density={density} anchorId={anchorId} label={label}
      hint={mobile ? undefined : t(hintKey)} disabled={!onChange}
      onLabelActivate={() => apply(!prefs[field])}>
      <Switch density={density} aria-label={label} checked={prefs[field]}
        disabled={!onChange} data-testid={mobile ? mobileTestId : undefined} onCheckedChange={apply} />
    </SettingRow>
  );
}

export function GeneralSettingsPanel({
  snapshot,
  actions,
  density = 'desktop',
  onPreferencesChange = actions.onConversationOrgPrefsChange,
}: GeneralProps): React.ReactElement {
  const mobile = density === 'mobile';
  const common = {
    prefs: snapshot.orgPrefs ?? DEFAULT_CONVERSATION_ORG_PREFS,
    density,
    onChange: onPreferencesChange,
  };
  const languageLabel = t(mobile ? 'mobile.settings.language' : 'settings.languageTitle');
  const language = (
    <Select
      id="settings-language-select"
      data-testid="settings-language-select"
      density={density}
      size={mobile ? undefined : 'sm'}
      className={mobile ? 'w-full' : 'w-52'}
      menuTheme={snapshot.theme}
      align={mobile ? 'start' : 'end'}
      ariaLabel={languageLabel}
      value={snapshot.locale}
      groups={LANGUAGE_SELECT_GROUPS}
      onChange={(next) => {
        const resolved = resolveSupportedLang(next);
        if (resolved) actions.onLocaleChange(resolved);
      }}
    />
  );
  return (
    <div data-general-settings={density} className={settingsStack(density)}>
      <SettingSection anchorId="language" className="gap-3">
        <SettingsSectionHeading density={density} title={languageLabel}
          action={mobile ? undefined : language} />
        {mobile && language}
      </SettingSection>
      <SettingGroup density={density} title={t(mobile ? 'mobile.settings.orgGroup' : 'settings.orgGroupTitle')}>
        <PreferenceRow {...common} field="showDoneSection" anchorId="show-done-section"
          mobileTestId="mobile-org-show-done-switch" />
        <PreferenceRow {...common} field="autoReopenOnSend" anchorId="auto-reopen-on-send"
          mobileTestId="mobile-org-auto-reopen-switch" />
        <PreferenceRow {...common} field="showGatewayBadge" anchorId="show-gateway-badge"
          mobileTestId="mobile-org-show-gateway-badge-switch" />
        <PreferenceRow {...common} field="showRowSubtitle" anchorId="show-row-subtitle"
          mobileTestId="mobile-org-show-row-subtitle-switch" />
      </SettingGroup>

      {!mobile && (
        <SettingGroup density={density} title={t('settings.conversationGroup')}>
          <SettingRow density={density} label={t('settings.presenceTitle')}
            hint={t('settings.presenceHint')} anchorId="presence-layout">
            <SegmentedControl
              ariaLabel={t('settings.presenceTitle')}
              value={snapshot.presenceLayout}
              onChange={actions.onPresenceLayoutChange}
              options={[
                { value: 'stage', label: t('settings.presenceLayoutStage') },
                { value: 'dock', label: t('settings.presenceLayoutDock') },
              ]}
            />
          </SettingRow>
          <SettingRow density={density} label={t('settings.followUpTitle')}
            hint={t('settings.followUpHint')} anchorId="follow-up-mode">
            <SegmentedControl
              ariaLabel={t('settings.followUpTitle')}
              value={snapshot.followUpMode ?? DEFAULT_FOLLOW_UP_MODE}
              disabled={!actions.onFollowUpModeChange}
              onChange={(mode) => actions.onFollowUpModeChange?.(mode)}
              options={[
                { value: 'steer', label: t('settings.followUpModeSteer') },
                { value: 'queue', label: t('settings.followUpModeQueue') },
              ]}
            />
          </SettingRow>
        </SettingGroup>
      )}
      {snapshot.telemetry || actions.onTelemetryToggle ? (
        <PrivacyDiagnosticsPanel density={density} enabled={Boolean(snapshot.telemetry?.enabled)}
          onToggle={actions.onTelemetryToggle} />
      ) : null}
    </div>
  );
}
