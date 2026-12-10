import * as React from 'react';
import { Settings } from 'lucide-react';
import { t } from '../../i18n/index.js';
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
          <BrandSwiftMark variant="badge" motion="static" size={30} />
          <span className="m-onboarding-page__brand-name">{t('settings.onboardBrandName')}</span>
        </div>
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
