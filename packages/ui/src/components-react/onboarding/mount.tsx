import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { createShellMountUpdater } from '../mount-shell-components.js';
import type { SettingsActions, SettingsSnapshot } from '../settings/settingsModel.js';
import { GatewayOnboardingFlow } from './GatewayOnboardingFlow.js';

/**
 * Persistent React mount bridge for Desktop Gateway onboarding (`#react-onboarding-host`).
 */
export function mountGatewayOnboarding(
  host: HTMLElement,
  getSnapshot: () => SettingsSnapshot,
  actions: SettingsActions,
  options?: { onDismissOnboarding?: () => void },
): () => void {
  const render = (): React.ReactElement => (
    <GatewayOnboardingFlow
      snapshot={getSnapshot()}
      actions={actions}
      variant="desktop"
      onDismissOnboarding={options?.onDismissOnboarding}
    />
  );
  const update = createShellMountUpdater(host, render(), (element) => createRoot(element));
  return () => update(render());
}
