import * as React from 'react';
import { t } from '../../i18n/index.js';
import {
  CloseGlyph,
  MaximizeGlyph,
  MinimizeGlyph,
  RestoreGlyph,
  SettingsGlyph,
} from '../../icons/titlebarGlyphs.js';
import { Button } from '../primitives/Button.js';
import { Tooltip } from '../primitives/Tooltip.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import { GatewayOnboardingFlow } from './GatewayOnboardingFlow.js';

export type DesktopOnboardingPlatform = 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'web';

export interface DesktopOnboardingChromeSnapshot {
  readonly visible: boolean;
  readonly platform: DesktopOnboardingPlatform;
  readonly isMaximized: boolean;
}

export interface DesktopOnboardingScreenProps {
  readonly visible: boolean;
  readonly platform: DesktopOnboardingPlatform;
  readonly isMaximized: boolean;
  readonly snapshot: SettingsSnapshot;
  readonly actions: SettingsActions;
  readonly onOpenSettings?: () => void;
  readonly onDismissOnboarding?: () => void;
  readonly onMinimize?: () => void;
  readonly onMaximize?: () => void;
  readonly onClose?: () => void;
}

/**
 * Full-screen Desktop Onboarding Page covering the entire viewport and hiding workspace chrome,
 * while preserving frameless drag/window controls and a subtle top-right Settings shortcut.
 */
export function DesktopOnboardingScreen({
  visible,
  platform,
  isMaximized,
  snapshot,
  actions,
  onOpenSettings,
  onDismissOnboarding,
  onMinimize,
  onMaximize,
  onClose,
}: DesktopOnboardingScreenProps): React.ReactElement | null {
  if (!visible) return null;

  const isWindows = platform === 'windows';

  return (
    <section
      className="hf-onboard-desktop-page"
      data-flux-island=""
      data-testid="desktop-onboarding-page"
      data-platform={platform}
      aria-label={t('settings.onboardTitle')}
    >
      <header className="hf-onboard-desktop-chrome" data-testid="desktop-onboarding-chrome">
        <div className="hf-onboard-desktop-chrome__spacer" aria-hidden="true" />
        <div className="hf-onboard-desktop-chrome__actions">
          {onOpenSettings ? (
            <Tooltip content={t('titlebar.settings')} placement="bottom">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="hf-onboard-desktop-settings-btn"
                data-testid="desktop-onboarding-settings-btn"
                aria-label={t('titlebar.settings')}
                onClick={onOpenSettings}
              >
                <SettingsGlyph />
              </Button>
            </Tooltip>
          ) : null}
          {isWindows ? (
            <div className="win-caption-controls" data-testid="desktop-onboarding-win-controls">
              <button
                type="button"
                className="win-cap-btn"
                title={t('titlebar.minimize')}
                aria-label={t('titlebar.minimize')}
                onClick={onMinimize}
              >
                <MinimizeGlyph />
              </button>
              <button
                type="button"
                className="win-cap-btn"
                title={isMaximized ? t('titlebar.restore') : t('titlebar.maximize')}
                aria-label={isMaximized ? t('titlebar.restore') : t('titlebar.maximize')}
                onClick={onMaximize}
              >
                {isMaximized ? <RestoreGlyph /> : <MaximizeGlyph />}
              </button>
              <button
                type="button"
                className="win-cap-btn win-cap-close"
                title={t('titlebar.close')}
                aria-label={t('titlebar.close')}
                onClick={onClose}
              >
                <CloseGlyph />
              </button>
            </div>
          ) : null}
        </div>
      </header>

      <div className="hf-onboard-desktop-body">
        <GatewayOnboardingFlow
          snapshot={snapshot}
          actions={actions}
          variant="desktop"
          onDismissOnboarding={onDismissOnboarding}
        />
      </div>
    </section>
  );
}
