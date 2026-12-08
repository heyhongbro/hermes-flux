import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { createShellMountUpdater } from '../mount-shell-components.js';
import { AutomationDashboard } from './AutomationDashboard.js';
import type { AutomationDashboardActions, AutomationDashboardSnapshot } from './types.js';

export function mountAutomationDashboard(
  host: HTMLElement,
  getSnapshot: () => AutomationDashboardSnapshot,
  actions: AutomationDashboardActions,
): () => void {
  const render = (): React.ReactElement => (
    <AutomationDashboard snapshot={getSnapshot()} actions={actions} />
  );
  const update = createShellMountUpdater(host, render(), createRoot);
  return () => update(render());
}
