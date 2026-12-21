import { modelCatalogFingerprint } from '@hermes-flux/core';
import {
  mountInputDock,
  reasoningLevelLabel,
  t,
  type InputDockMountHandle,
  type InputDockProps,
  type ReasoningScrubLevel,
  type RenderInputDockSnapshot,
  type RollbackBannerView,
} from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import { projectVisibleQueueForDock } from '../queueControl.js';

export interface InputDockFilterState {
  modelFilterTab: 'all' | 'fav' | 'recent';
  modelProviderFilter: string | null;
}

export interface InputDockMountDeps {
  readonly getState: () => AppState;
  readonly getHasDraft: () => boolean;
  readonly isStreamingActiveForCurrentSession: () => boolean;
  readonly getRollbackBanner?: () => RollbackBannerView | null;
  readonly onSelectReasoningLevel: (level: ReasoningScrubLevel) => void;
  readonly onCommitted?: () => void;
  readonly mountDock?: typeof mountInputDock;
}

export interface InputDockMountController {
  readonly setFilterState: (next: Partial<InputDockFilterState>) => void;
  readonly getFilterState: () => InputDockFilterState;
  readonly buildProps: (hasDraftOverride?: boolean) => InputDockProps;
  readonly syncDesktopHost: (
    visible: boolean,
    options?: { hasDraft?: boolean; force?: boolean },
  ) => boolean;
  readonly isMounted: () => boolean;
  readonly dispose: () => void;
}

function defaultGetRollbackBanner(state: AppState): RollbackBannerView | null {
  return state.rollbackArmed
    ? { removedCount: state.rollbackArmed.removedCount, anchorLabel: state.rollbackArmed.anchorLabel }
    : null;
}

export function buildInputDockSnapshot(
  state: AppState,
  isStreaming: boolean,
): RenderInputDockSnapshot {
  const dockDisabled = !state.gatewayConnected || Boolean(state.activeEntityGatewayOffline);
  const effectiveDockNotice =
    state.dockNotice || (state.activeEntityGatewayOffline ? t('gateway.offlineReadOnlyNotice') : '');
  const queueProj = projectVisibleQueueForDock(state.queuedMessages, {
    activeFocusType: state.activeFocus.type,
    activeSessionId: state.activeSessionId,
    activeGatewayId: state.activeFocus?.gatewayId || state.activeGatewayId,
  });

  return {
    selectedModel: state.selectedModel,
    currentProvider: state.currentProvider,
    reasoningLevel: state.reasoningLevel,
    approvalMode: state.approvalMode,
    isStreaming,
    disabled: dockDisabled,
    modelMenuOpen: state.modelMenuOpen,
    notice: effectiveDockNotice,
    modelCount: state.availableModels.length,
    modelCatalogHash: state.modelCatalogHash,
    modelSearchQuery: state.modelSearchQuery,
    recentModelsHash: state.recentModels.join(','),
    favoriteModelsHash: state.favoriteModels.join(','),
    attachmentsCount: state.attachments.length,
    attachmentsHash: state.attachments.map((a) => `${a.id}:${a.name}`).join(','),
    queuedHash: queueProj.hash,
    followUpMode: state.followUpMode,
    rollbackArmedHash: state.rollbackArmed
      ? `${state.rollbackArmed.targetId}:${state.rollbackArmed.removedCount}`
      : '',
  };
}

export function buildInputDockProps(options: {
  state: AppState;
  hasDraft: boolean;
  isStreaming: boolean;
  filterState: InputDockFilterState;
  rollbackBanner: RollbackBannerView | null;
  onSelectReasoningLevel: (level: ReasoningScrubLevel) => void;
  onProviderFilterChange?: InputDockProps['onProviderFilterChange'];
  onCommitted?: () => void;
}): InputDockProps {
  const { state, hasDraft, isStreaming, filterState, rollbackBanner, onSelectReasoningLevel, onCommitted } = options;
  const dockDisabled = !state.gatewayConnected || Boolean(state.activeEntityGatewayOffline);
  const effectiveDockNotice =
    state.dockNotice || (state.activeEntityGatewayOffline ? t('gateway.offlineReadOnlyNotice') : '');
  const queueProj = projectVisibleQueueForDock(state.queuedMessages, {
    activeFocusType: state.activeFocus.type,
    activeSessionId: state.activeSessionId,
    activeGatewayId: state.activeFocus?.gatewayId || state.activeGatewayId,
  });

  return {
    selectedModel: state.selectedModel,
    models: state.availableModels,
    modelDetails: state.modelDetails,
    modelCatalog: state.modelCatalog,
    currentProvider: state.currentProvider,
    favoriteModels: state.favoriteModels,
    recentModels: state.recentModels,
    modelSearchQuery: state.modelSearchQuery,
    modelMenuOpen: state.modelMenuOpen,
    modelFilterTab: filterState.modelFilterTab,
    modelProviderFilter: filterState.modelProviderFilter,
    collapsedProviders: state.collapsedProviders,
    reasoningLevel: state.reasoningLevel,
    approvalMode: state.approvalMode,
    isStreaming,
    disabled: dockDisabled,
    hasDraft: Boolean(hasDraft) || (state.attachments?.length ?? 0) > 0,
    notice: effectiveDockNotice,
    rollbackBanner,
    queuedMessages: queueProj.items,
    attachments: state.attachments,
    badges: state.composerBadges,
    slashItems: state.slashItems,
    slashPopperOpen: state.slashPopperOpen,
    mentionItems: state.mentionItems,
    mentionPopperOpen: state.mentionPopperOpen,
    followUpMode: state.followUpMode,
    onSelectReasoningLevel,
    onProviderFilterChange: options.onProviderFilterChange,
    onCommitted,
  };
}

function buildInputDockFingerprint(props: InputDockProps): string {
  return JSON.stringify({
    selectedModel: props.selectedModel,
    modelsCount: props.models?.length ?? 0,
    modelsJoined: props.models?.join(',') ?? '',
    modelDetails: props.modelDetails?.map((m) => `${m.id}:${m.provider}:${m.contextLength ?? ''}:${Boolean(m.supportsVision)}`),
    modelCatalog: modelCatalogFingerprint(props.modelCatalog ?? []),
    currentProvider: props.currentProvider ?? '',
    favoriteModels: props.favoriteModels ?? [],
    recentModels: props.recentModels ?? [],
    modelSearchQuery: props.modelSearchQuery ?? '',
    modelMenuOpen: Boolean(props.modelMenuOpen),
    modelFilterTab: props.modelFilterTab ?? 'all',
    modelProviderFilter: props.modelProviderFilter ?? null,
    collapsedProviders: props.collapsedProviders ?? [],
    reasoningLevel: props.reasoningLevel,
    approvalMode: props.approvalMode,
    isStreaming: props.isStreaming,
    disabled: Boolean(props.disabled),
    hasDraft: Boolean(props.hasDraft),
    notice: props.notice ?? '',
    rollbackBanner: props.rollbackBanner
      ? `${props.rollbackBanner.removedCount}:${props.rollbackBanner.anchorLabel}`
      : '',
    queuedMessages: props.queuedMessages?.map((q) => `${q.id}:${q.text}:${q.steering ? 1 : 0}:${q.readOnly ? 1 : 0}`),
    attachments: props.attachments?.map((a) => `${a.id}:${a.name}:${a.type}:${a.previewUrl ?? ''}`),
    badges: props.badges?.map((b) => `${b.id}:${b.type}:${b.name}:${b.path ?? ''}`),
    slashPopperOpen: Boolean(props.slashPopperOpen),
    slashItems: props.slashItems?.map((s) => `${s.name}:${s.description}:${Boolean(s.isSkill)}:${s.replaceFrom ?? ''}`),
    mentionPopperOpen: Boolean(props.mentionPopperOpen),
    mentionItems: props.mentionItems?.map((m) => `${m.type}:${m.name}:${m.detail ?? ''}`),
    followUpMode: props.followUpMode ?? '',
  });
}

/**
 * 桌面输入舱持久宿主控制器 (#react-input-dock-host)。
 * 通过单一 React Root 协调渲染与指纹跳过，消除整舱 outerHTML 替换导致的输入框焦点与 IME 选区丢失。
 */
export function createInputDockMountController(deps: InputDockMountDeps): InputDockMountController {
  let mountedHost: HTMLElement | null = null;
  let handle: InputDockMountHandle | null = null;
  let lastFingerprint = '';
  let filterState: InputDockFilterState = {
    modelFilterTab: 'all',
    modelProviderFilter: null,
  };
  let pendingHasDraftOverride: boolean | undefined;

  const setFilterState = (next: Partial<InputDockFilterState>): void => {
    filterState = {
      modelFilterTab: next.modelFilterTab ?? filterState.modelFilterTab,
      modelProviderFilter:
        next.modelProviderFilter === undefined ? filterState.modelProviderFilter : next.modelProviderFilter,
    };
  };

  const getFilterState = (): InputDockFilterState => ({ ...filterState });

  const buildProps = (hasDraftOverride?: boolean): InputDockProps => {
    const state = deps.getState();
    const resolvedHasDraft =
      hasDraftOverride !== undefined
        ? hasDraftOverride
        : pendingHasDraftOverride !== undefined
          ? pendingHasDraftOverride
          : deps.getHasDraft();
    const rollbackBanner = deps.getRollbackBanner
      ? deps.getRollbackBanner()
      : defaultGetRollbackBanner(state);
    return buildInputDockProps({
      state,
      hasDraft: resolvedHasDraft,
      isStreaming: deps.isStreamingActiveForCurrentSession(),
      filterState,
      rollbackBanner,
      onSelectReasoningLevel: deps.onSelectReasoningLevel,
      onProviderFilterChange: (modelProviderFilter) => {
        setFilterState({ modelProviderFilter });
        syncDesktopHost(true, { force: true });
      },
      onCommitted: deps.onCommitted,
    });
  };

  const syncDesktopHost = (
    visible: boolean,
    options?: { hasDraft?: boolean; force?: boolean },
  ): boolean => {
    const host = typeof document !== 'undefined' ? document.getElementById('react-input-dock-host') : null;
    if (!host) {
      if (handle) {
        try {
          handle.unmount();
        // gate-degrade: 宿主节点已脱离文档时忽略卸载异常
        } catch {
          // safe cleanup
        }
      }
      mountedHost = null;
      handle = null;
      lastFingerprint = '';
      return false;
    }

    if (!visible) {
      if (handle) {
        handle.unmount();
        handle = null;
      }
      mountedHost = null;
      lastFingerprint = '';
      return true;
    }

    pendingHasDraftOverride = options?.hasDraft;
    const nextProps = buildProps(options?.hasDraft);
    const nextFingerprint = buildInputDockFingerprint(nextProps);

    if (mountedHost !== host || !handle) {
      if (handle) {
        handle.unmount();
        handle = null;
      }
      mountedHost = host;
      const mountFn = deps.mountDock ?? mountInputDock;
      handle = mountFn(host, () => buildProps(pendingHasDraftOverride));
      lastFingerprint = nextFingerprint;
      return true;
    }

    if (options?.force || nextFingerprint !== lastFingerprint) {
      lastFingerprint = nextFingerprint;
      handle.update();
    }
    return true;
  };

  const isMounted = (): boolean => Boolean(handle && mountedHost?.isConnected);

  const dispose = (): void => {
    if (handle) {
      try {
        handle.unmount();
      // gate-degrade: 清理阶段宿主已销毁时允许安全忽略卸载异常
      } catch {
        // safe cleanup
      }
      handle = null;
    }
    mountedHost = null;
    lastFingerprint = '';
    pendingHasDraftOverride = undefined;
  };

  return {
    setFilterState,
    getFilterState,
    buildProps,
    syncDesktopHost,
    isMounted,
    dispose,
  };
}

export interface RendererInputDockBridge {
  readonly controller: InputDockMountController;
  readonly getFilterState: InputDockMountController['getFilterState'];
  readonly syncDesktopHost: InputDockMountController['syncDesktopHost'];
  readonly syncSubtree: (
    filterPatch?: Partial<InputDockFilterState>,
    force?: boolean,
  ) => boolean;
  readonly dispose: () => void;
}

/** 封装桌面渲染主入口与 InputDockMountController 的重入保护与子树协同。 */
export function createRendererInputDockBridge(deps: {
  readonly getState: () => AppState;
  readonly isStreamingActiveForCurrentSession: () => boolean;
  readonly switchReasoning: (level: ReasoningScrubLevel) => Promise<void> | void;
  readonly onAfterCommit: () => void;
}): RendererInputDockBridge {
  let committing = false;
  const controller = createInputDockMountController({
    getState: deps.getState,
    getHasDraft: () => {
      const el =
        typeof document !== 'undefined'
          ? (document.getElementById('dock-prompt-input') as HTMLTextAreaElement | null)
          : null;
      return Boolean(el?.value.trim());
    },
    isStreamingActiveForCurrentSession: deps.isStreamingActiveForCurrentSession,
    onSelectReasoningLevel: (level) => {
      if (typeof document !== 'undefined') {
        const levelEl = document.querySelector('#dock-model-selector-btn .composer-ctrl__level');
        if (levelEl) levelEl.textContent = reasoningLevelLabel(level);
      }
      void deps.switchReasoning(level);
    },
    onCommitted: () => {
      if (committing) return;
      committing = true;
      try {
        deps.onAfterCommit();
      } finally {
        committing = false;
      }
    },
  });

  return {
    controller,
    getFilterState: controller.getFilterState,
    syncDesktopHost: controller.syncDesktopHost,
    syncSubtree: (filterPatch, force) => {
      if (filterPatch) controller.setFilterState(filterPatch);
      return controller.isMounted() ? controller.syncDesktopHost(true, { force }) : false;
    },
    dispose: controller.dispose,
  };
}
