import * as React from 'react';
import { t } from '../../i18n/index.js';
import { DEFAULT_CONVERSATION_ORG_PREFS } from '../../tokens/conversationOrgPrefs.js';
import { DEFAULT_FOLLOW_UP_MODE } from '../../tokens/followUpMode.js';
import { Switch } from '../primitives/Switch.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { SettingInset, SettingRow, SettingSection } from './SettingRow.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';
import { PrivacyDiagnosticsPanel } from './PrivacyDiagnosticsPanel.js';
import type { SettingsActions, SettingsSnapshot } from './settingsModel.js';

export function GeneralSettingsPanel({
  snapshot,
  actions,
}: {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
}): React.ReactElement {
  const orgPrefs = snapshot.orgPrefs ?? DEFAULT_CONVERSATION_ORG_PREFS;
  return (
    <div className="flex flex-col gap-6">
      <SettingSection>
        <SettingsSectionHeading title={t('settings.languageTitle')} hint={t('settings.languageHint')} />
        <SettingInset>
          <SettingRow label={t('settings.languageLabel')} anchorId="language">
            <SegmentedControl
              ariaLabel={t('settings.languageLabel')}
              value={snapshot.locale}
              onChange={(locale) => actions.onLocaleChange(locale)}
              options={[
                { value: 'zh', label: t('settings.languageZh') },
                { value: 'en', label: t('settings.languageEn') },
              ]}
            />
          </SettingRow>
        </SettingInset>
      </SettingSection>

      <SettingSection>
        <SettingsSectionHeading title={t('settings.orgGroupTitle')} />
        <SettingInset>
          <SettingRow
            label={t('settings.showDoneSection')}
            hint={t('settings.showDoneSectionDesc')}
            anchorId="show-done-section"
            onLabelActivate={() =>
              actions.onConversationOrgPrefsChange?.({
                showDoneSection: !orgPrefs.showDoneSection,
              })
            }
          >
            <Switch
              checked={orgPrefs.showDoneSection}
              aria-label={t('settings.showDoneSection')}
              onCheckedChange={(checked) =>
                actions.onConversationOrgPrefsChange?.({ showDoneSection: checked })
              }
            />
          </SettingRow>
          <SettingRow
            label={t('settings.autoReopenOnSend')}
            hint={t('settings.autoReopenOnSendDesc')}
            anchorId="auto-reopen-on-send"
            onLabelActivate={() =>
              actions.onConversationOrgPrefsChange?.({
                autoReopenOnSend: !orgPrefs.autoReopenOnSend,
              })
            }
          >
            <Switch
              checked={orgPrefs.autoReopenOnSend}
              aria-label={t('settings.autoReopenOnSend')}
              onCheckedChange={(checked) =>
                actions.onConversationOrgPrefsChange?.({ autoReopenOnSend: checked })
              }
            />
          </SettingRow>
          <SettingRow
            label={t('settings.showGatewayBadge')}
            hint={t('settings.showGatewayBadgeDesc')}
            anchorId="show-gateway-badge"
            onLabelActivate={() =>
              actions.onConversationOrgPrefsChange?.({
                showGatewayBadge: !orgPrefs.showGatewayBadge,
              })
            }
          >
            <Switch
              checked={orgPrefs.showGatewayBadge}
              aria-label={t('settings.showGatewayBadge')}
              onCheckedChange={(checked) =>
                actions.onConversationOrgPrefsChange?.({ showGatewayBadge: checked })
              }
            />
          </SettingRow>
          <SettingRow
            label={t('settings.showRowSubtitle')}
            hint={t('settings.showRowSubtitleDesc')}
            anchorId="show-row-subtitle"
            onLabelActivate={() =>
              actions.onConversationOrgPrefsChange?.({
                showRowSubtitle: !orgPrefs.showRowSubtitle,
              })
            }
          >
            <Switch
              checked={orgPrefs.showRowSubtitle}
              aria-label={t('settings.showRowSubtitle')}
              onCheckedChange={(checked) =>
                actions.onConversationOrgPrefsChange?.({ showRowSubtitle: checked })
              }
            />
          </SettingRow>
        </SettingInset>
      </SettingSection>

      <SettingSection>
        <SettingsSectionHeading title={t('settings.presenceTitle')} hint={t('settings.presenceHint')} />
        <SettingInset>
          <SettingRow label={t('settings.presenceLayout')} anchorId="presence-layout">
            <SegmentedControl
              ariaLabel={t('settings.presenceLayout')}
              value={snapshot.presenceLayout}
              onChange={(layout) => actions.onPresenceLayoutChange(layout)}
              options={[
                { value: 'stage', label: t('settings.presenceLayoutStage') },
                { value: 'dock', label: t('settings.presenceLayoutDock') },
              ]}
            />
          </SettingRow>
        </SettingInset>
      </SettingSection>

      <SettingSection>
        <SettingsSectionHeading title={t('settings.followUpTitle')} hint={t('settings.followUpHint')} />
        <SettingInset>
          <SettingRow label={t('settings.followUpMode')} anchorId="follow-up-mode">
            <SegmentedControl
              ariaLabel={t('settings.followUpMode')}
              value={snapshot.followUpMode ?? DEFAULT_FOLLOW_UP_MODE}
              onChange={(mode) => actions.onFollowUpModeChange?.(mode)}
              options={[
                { value: 'steer', label: t('settings.followUpModeSteer') },
                { value: 'queue', label: t('settings.followUpModeQueue') },
              ]}
            />
          </SettingRow>
        </SettingInset>
      </SettingSection>

      {snapshot.telemetry || actions.onTelemetryToggle ? (
        <PrivacyDiagnosticsPanel
          enabled={Boolean(snapshot.telemetry?.enabled)}
          anonIdShort={snapshot.telemetry?.anonIdShort}
          recentSummaries={snapshot.telemetry?.recentSummaries}
          onToggle={(enabled) => actions.onTelemetryToggle?.(enabled)}
          onResetAnonId={actions.onTelemetryResetAnonId}
          onExportDiagnostics={actions.onExportDiagnostics}
        />
      ) : null}
    </div>
  );
}
