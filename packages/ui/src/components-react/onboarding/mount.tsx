import * as React from 'react';
import { createRoot } from 'react-dom/client';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import {
  DesktopOnboardingScreen,
  type DesktopOnboardingChromeSnapshot,
} from './FullscreenOnboardingScreen.js';

export type GatewayOnboardingMountHandle = (() => void) & { unmount?: () => void };

export interface MountGatewayOnboardingOptions {
  readonly getChrome?: () => DesktopOnboardingChromeSnapshot;
  readonly onOpenSettings?: () => void;
  readonly onDismissOnboarding?: () => void;
  readonly onMinimize?: () => void;
  readonly onMaximize?: () => void;
  readonly onClose?: () => void;
  readonly createRoot?: (host: HTMLElement) => {
    render(element: React.ReactElement): void;
    unmount?: () => void;
  };
}

const DEFAULT_CHROME: DesktopOnboardingChromeSnapshot = {
  visible: true,
  platform: 'web',
  isMaximized: false,
};

/**
 * Persistent React mount bridge for Desktop full-screen Gateway onboarding (`#react-desktop-onboarding-host`).
 */
export function mountGatewayOnboarding(
  host: HTMLElement,
  getSnapshot: () => SettingsSnapshot,
  actions: SettingsActions,
  options?: MountGatewayOnboardingOptions,
): GatewayOnboardingMountHandle {
  if (!host || !host.isConnected) {
    throw new Error('React shell host must be connected before mounting');
  }
  const render = (): React.ReactElement => {
    const chrome = options?.getChrome?.() ?? DEFAULT_CHROME;
    return (
      <DesktopOnboardingScreen
        visible={chrome.visible}
        platform={chrome.platform}
        isMaximized={chrome.isMaximized}
        snapshot={getSnapshot()}
        actions={actions}
        onOpenSettings={options?.onOpenSettings}
        onDismissOnboarding={options?.onDismissOnboarding}
        onMinimize={options?.onMinimize}
        onMaximize={options?.onMaximize}
        onClose={options?.onClose}
      />
    );
  };
  const root = (options?.createRoot ?? createRoot)(host);
  root.render(render());
  let unmounted = false;
  return Object.assign(
    () => {
      if (!unmounted) root.render(render());
    },
    {
      unmount: () => {
        if (!unmounted) {
          unmounted = true;
          root.unmount?.();
        }
      },
    },
  );
}
