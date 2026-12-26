import type { DeliverableItem, DeliverableKind } from '@hermes-flux/core';
import {
  getLocale,
  mountArtifactsPane,
  type ArtifactsPaneActions,
  type ArtifactsPaneSnapshot,
} from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import type { FileViewerService } from './fileViewerService.js';

export interface ArtifactsMountDeps {
  readonly getState: () => AppState;
  readonly render: () => void;
  readonly getSessionDeliverables: () => readonly DeliverableItem[];
  readonly resolveMediaUrl: (path: string, gatewayId?: string) => Promise<string | null>;
  readonly fileViewerService: FileViewerService;
  readonly mountPane?: typeof mountArtifactsPane;
}

export interface ArtifactsMountController {
  readonly buildSnapshot: () => ArtifactsPaneSnapshot;
  readonly getActions: () => ArtifactsPaneActions;
  readonly syncDesktopHost: () => void;
  readonly dispose: () => void;
}

function buildArtifactsFingerprint(snapshot: ArtifactsPaneSnapshot): string {
  return JSON.stringify({
    locale: getLocale(),
    isOpen: snapshot.isOpen,
    isFullscreen: Boolean(snapshot.isFullscreen),
    activeFilePath: snapshot.activeFilePath ?? '',
    filterQuery: snapshot.filterQuery,
    categoryFilter: snapshot.categoryFilter,
    viewMode: snapshot.viewMode,
    selectMode: snapshot.selectMode,
    selectedPaths: snapshot.selectedPaths,
    deliverables: snapshot.deliverables.map((d) => `${d.id}:${d.path}:${d.previewUrl ?? ''}:${d.modifiedAt ?? ''}`),
  });
}

/**
 * 桌面右侧成果物宿主控制器（#react-artifacts-host）。
 * 与 `automationMount.ts` 保持同等惰性挂载 + 指纹去重契约，永不销毁持久化挂点。
 */
export function createArtifactsMountController(deps: ArtifactsMountDeps): ArtifactsMountController {
  let mountedElement: HTMLElement | null = null;
  let updateHost: (() => void) | null = null;
  let lastFingerprint = '';

  const buildSnapshot = (): ArtifactsPaneSnapshot => {
    const state = deps.getState();
    const podKind = state.rightPodMode?.kind ?? (state.inspectorCollapsed ? 'closed' : 'files');
    const isOpen =
      !state.inspectorCollapsed &&
      podKind === 'files' &&
      state.activeInspectorTab === 'artifacts';
    const currentFilePath = state.activeFileTabKey
      ? state.openFiles.find((f) => (f.tabKey ?? f.path) === state.activeFileTabKey)?.path ?? state.activeFilePath
      : state.activeFilePath;

    return {
      isOpen,
      isFullscreen: Boolean(state.inspectorFullscreen),
      deliverables: deps.getSessionDeliverables(),
      activeFilePath: currentFilePath,
      filterQuery: state.artifactsFilterQuery,
      categoryFilter: state.artifactsCategoryFilter,
      viewMode: state.artifactsViewMode,
      selectMode: state.artifactsSelectMode,
      selectedPaths: state.artifactsSelectedPaths,
    };
  };

  const actions: ArtifactsPaneActions = {
    onChangeFilterQuery: (query: string) => {
      deps.getState().artifactsFilterQuery = query;
      deps.render();
    },
    onChangeCategoryFilter: (category) => {
      deps.fileViewerService.artifactsController.setCategoryFilter(category);
    },
    onToggleViewMode: () => {
      deps.fileViewerService.artifactsController.toggleViewMode();
    },
    onToggleSelectMode: () => {
      deps.fileViewerService.artifactsController.toggleSelectMode();
    },
    onToggleSelectAll: () => {
      deps.fileViewerService.artifactsController.toggleSelectAll();
    },
    onToggleItemSelected: (filePath: string) => {
      deps.fileViewerService.artifactsController.toggleItemSelected(filePath);
    },
    onOpenArtifact: (filePath: string, kind: DeliverableKind) => {
      deps.fileViewerService.openArtifact(filePath, kind);
    },
    onDownloadItem: (item: DeliverableItem) => {
      void deps.fileViewerService.downloadMedia({
        path: item.path,
        src: item.previewUrl || item.path,
        name: item.name,
        gatewayId: item.gatewayId,
      });
    },
    onDownloadBatch: (items: readonly DeliverableItem[]) => {
      if (items.length === 0) return;
      deps.fileViewerService.artifactsController.resetSelection();
      deps.render();
      void deps.fileViewerService.downloadBatch(
        items.map((d) => ({
          path: d.path,
          src: d.previewUrl || d.path,
          name: d.name,
          gatewayId: d.gatewayId,
        })),
      );
    },
    onToggleFullscreen: () => {
      deps.fileViewerService.toggleInspectorFullscreen();
    },
    onClose: () => {
      deps.fileViewerService.closeInspector();
    },
    resolveMediaUrl: deps.resolveMediaUrl,
  };

  const syncDesktopHost = (): void => {
    const host = typeof document !== 'undefined' ? document.getElementById('react-artifacts-host') : null;
    if (!host) {
      mountedElement = null;
      updateHost = null;
      lastFingerprint = '';
      return;
    }
    const snapshot = buildSnapshot();
    if (!snapshot.isOpen && !updateHost) {
      return;
    }
    if (mountedElement !== host) {
      mountedElement = host;
      const mountFn = deps.mountPane ?? mountArtifactsPane;
      updateHost = mountFn(host, buildSnapshot, actions);
      lastFingerprint = buildArtifactsFingerprint(snapshot);
      return;
    }
    const nextFingerprint = buildArtifactsFingerprint(snapshot);
    if (nextFingerprint !== lastFingerprint) {
      lastFingerprint = nextFingerprint;
      updateHost?.();
    }
  };

  const dispose = (): void => {
    mountedElement = null;
    updateHost = null;
    lastFingerprint = '';
  };

  return {
    buildSnapshot,
    getActions: () => actions,
    syncDesktopHost,
    dispose,
  };
}
