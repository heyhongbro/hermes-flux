import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { createShellMountUpdater } from '../mount-shell-components.js';
import { KanbanWorkspace } from './KanbanWorkspace.js';
import type { KanbanWorkspaceActions, KanbanWorkspaceSnapshot } from './types.js';

export function mountKanbanWorkspace(
  host: HTMLElement,
  getSnapshot: () => KanbanWorkspaceSnapshot,
  actions: KanbanWorkspaceActions,
): () => void {
  const render = (): React.ReactElement => (
    <KanbanWorkspace snapshot={getSnapshot()} actions={actions} />
  );
  const update = createShellMountUpdater(host, render(), createRoot);
  return () => update(render());
}
