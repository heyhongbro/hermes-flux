import * as React from 'react';
import { Globe, Settings } from 'lucide-react';
import { getLanguageEndonym, LANGUAGE_SELECT_GROUPS, resolveSupportedLang, t } from '../../i18n/index.js';
import { Select } from '../primitives/Select.js';
import { BrandSwiftMark } from '../../icons/BrandMark.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import { GatewayOnboardingFlow } from '../onboarding/GatewayOnboardingFlow.js';

export interface MobileOnboardingScreenProps {
  settingsSnapshot: SettingsSnapshot;
  settingsActions: SettingsActions;
  onOpenSettings: () => void;
}

/**
 * Dedicated standalone full-screen Mobile Onboarding Page, decoupled from MobileHomeScreen
 * so first-run Cloud & Gateway setup renders without empty workspace chrome.
 */
export function MobileOnboardingScreen({
  settingsSnapshot,
  settingsActions,
  onOpenSettings,
}: MobileOnboardingScreenProps): React.ReactElement {
  return (
    <section
      className="m-onboarding-page m-no-swipe"
      data-flux-island=""
      data-testid="mobile-onboarding-page"
      aria-label={t('settings.onboardTitle')}
    >
      <header className="m-onboarding-page__header">
        <div className="m-onboarding-page__brand">
          <BrandSwiftMark variant="mark" motion="static" size={28} />
          <span className="m-onboarding-page__brand-name">{t('settings.onboardBrandName')}</span>
        </div>
        <Select
          variant="ghost"
          density="mobile"
          size="sm"
          fit="auto"
          touchHalo
          data-testid="mobile-onboarding-language"
          ariaLabel={t('mobile.settings.language')}
          value={settingsSnapshot.locale}
          groups={LANGUAGE_SELECT_GROUPS}
          renderValue={(_val, current) => (
            <>
              <Globe size={16} aria-hidden="true" className="shrink-0" />
              <span className="truncate">{current?.label ?? getLanguageEndonym(settingsSnapshot.locale)}</span>
            </>
          )}
          onChange={(next) => {
            const resolved = resolveSupportedLang(next);
            if (resolved) settingsActions.onLocaleChange(resolved);
          }}
        />
        <button
          type="button"
          className="m-icon-btn"
          data-testid="mobile-onboarding-settings-btn"
          aria-label={t('mobile.home.settingsAria')}
          onClick={onOpenSettings}
        >
          <Settings size={18} strokeWidth={1.85} aria-hidden="true" />
        </button>
      </header>

      <div className="m-onboarding-page__body">
        <GatewayOnboardingFlow variant="mobile" snapshot={settingsSnapshot} actions={settingsActions} />
      </div>
    </section>
  );
}
