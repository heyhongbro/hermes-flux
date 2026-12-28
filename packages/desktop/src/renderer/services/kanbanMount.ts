/**
 * 任务看板挂载桥接与工厂 (services/kanbanMount.ts)
 * 管理 `#react-kanban-host` 惰性挂载与指纹去重，保持 renderer/index.ts 精简（< 1500 行）。
 */

import type { KanbanTaskDetail, KanbanTaskItem } from '@hermes-flux/core';
import {
  getLocale,
  mountKanbanWorkspace,
  type KanbanProfileOption,
  type KanbanWorkspaceActions,
  type KanbanWorkspaceSnapshot,
  type MediaLightboxItem,
  type SettingsGatewayItem,
  type t as uiT,
} from '@hermes-flux/ui';
import type { AutomationHttpProxyFn } from '../automationRest.js';
import type { AppState } from '../state/appState.js';
import type { AutomationRestConnectionTarget } from './automationService.js';
import { prefillDesktopAutomationCommand } from './automationMount.js';
import { createKanbanService, type KanbanService } from './kanbanService.js';

export interface KanbanMountDeps {
  readonly getState: () => AppState;
  readonly service: KanbanService;
  readonly t: (key: Parameters<typeof uiT>[0], params?: Record<string, string | number>) => string;
  readonly showToast: (message: string) => void;
  readonly getGatewayItems: () => readonly SettingsGatewayItem[];
  readonly getRestTarget?: (gatewayId: string) => AutomationRestConnectionTarget | null;
  readonly isMobileViewport?: () => boolean;
  readonly onExitDesktopFullscreen?: () => void;
  readonly openBotChat?: (profile: string, gatewayId?: string) => Promise<void> | void;
  readonly onOpenMobileStage?: () => void;
  readonly onPrefillMobileComposer?: (text: string) => void;
  readonly onOpenFile?: (task: KanbanTaskItem, filePath: string, previewUrl?: string) => Promise<void> | void;
  readonly resolveMediaUrl?: (gatewayId: string, pathOrUrl: string) => Promise<string | null>;
  readonly onOpenMediaLightbox?: (items: readonly MediaLightboxItem[], initialIndex: number) => void;
  readonly onCopyText?: (text: string) => Promise<void> | void;
  readonly onConnectGateway?: (gatewayId: string) => Promise<void> | void;
  readonly onOpenGatewaySettings: () => void;
  readonly mountWorkspace?: typeof mountKanbanWorkspace;
}

export function formatKanbanTaskChatPrompt(
  task: KanbanTaskItem,
  detail?: KanbanTaskDetail | null,
): string {
  const lines: string[] = [`[Kanban] ${task.title}`];
  lines.push(`Status: ${task.status}${task.assignee ? ` · Assignee: ${task.assignee}` : ''}`);
  if (task.workspacePath) {
    lines.push(`Workspace: ${task.workspacePath}${task.branchName ? ` (${task.branchName})` : ''}`);
  }
  const summary = detail?.result || task.latestSummary || task.body;
  if (summary) {
    const trimmed = summary.trim();
    const excerpt = trimmed.length > 500 ? `${trimmed.slice(0, 497).trim()}…` : trimmed;
    lines.push('', excerpt);
  }
  return lines.join('\n');
}

export async function continueKanbanTaskInChat(options: {
  task: KanbanTaskItem;
  detail?: KanbanTaskDetail | null;
  getState: () => AppState;
  isMobileViewport?: () => boolean;
  onExitDesktopFullscreen?: () => void;
  openBotChat?: (profile: string, gatewayId?: string) => Promise<void> | void;
  onOpenMobileStage?: () => void;
  onPrefillMobileComposer?: (text: string) => void;
  showToast: (message: string) => void;
  prefillMessage: string;
}): Promise<void> {
  const state = options.getState();
  const prompt = formatKanbanTaskChatPrompt(options.task, options.detail);
  const orch = state.kanbanOrchestrationByGateway[options.task.gatewayId];
  const orchProfile =
    orch?.status === 'ready' ? orch.data.orchestratorProfile || orch.data.resolvedOrchestrator : undefined;
  const targetProfile = options.task.assignee || orchProfile || 'default';

  if (options.isMobileViewport?.()) {
    if (options.openBotChat) {
      await options.openBotChat(targetProfile, options.task.gatewayId);
    }
    options.onOpenMobileStage?.();
    options.onPrefillMobileComposer?.(prompt);
    options.showToast(options.prefillMessage);
    return;
  }

  if (state.inspectorFullscreen) {
    options.onExitDesktopFullscreen?.();
  }
  await prefillDesktopAutomationCommand({
    command: prompt,
    targetProfile,
    gatewayId: options.task.gatewayId,
    getState: options.getState,
    closeDashboard: () => undefined,
    openBotChat: options.openBotChat ?? (() => undefined),
    showToast: options.showToast,
    prefillMessage: options.prefillMessage,
  });
}

export interface KanbanMountController {
  buildSnapshot(): KanbanWorkspaceSnapshot;
  getActions(): KanbanWorkspaceActions;
  syncDesktopHost(): void;
  dispose(): void;
}

function buildFingerprint(s: KanbanWorkspaceSnapshot): string {
  const tasksSig =
    s.tasksState.status === 'ready'
      ? s.tasksState.data
          .map(
            (item) =>
              `${item.gatewayId}:${item.boardSlug}:${item.id}:${item.status}:${item.title}:${item.latestSummary ?? ''}:${item.assignee ?? ''}:${item.progress?.done ?? ''}/${item.progress?.total ?? ''}:${item.updatedAt ?? ''}:${item.commentCount}:${item.consecutiveFailures ?? ''}:${item.lastFailureError ?? ''}:${item.parentIds?.join(',') ?? ''}:${item.childIds?.join(',') ?? ''}`,
          )
          .join('|')
      : `${s.tasksState.status}:${s.tasksState.status === 'error' ? s.tasksState.message : ''}`;
  const detailSig =
    s.detailState.status === 'ready' && s.detailState.data
      ? `ready:${s.detailState.data.task.gatewayId}:${s.detailState.data.task.boardSlug}:${s.detailState.data.task.id}:${s.detailState.data.task.status}:${s.detailState.data.task.workspacePath ?? ''}:${s.detailState.data.result ?? ''}:${s.detailState.data.comments.length}:${s.detailState.data.comments[s.detailState.data.comments.length - 1]?.id ?? ''}:${s.detailState.data.attachments.length}:${s.detailState.data.runs.length}:${s.detailState.data.childResults.length}:${s.detailState.data.children.map((c) => `${c.id}:${c.status}`).join(',')}:${s.detailState.data.parents.map((p) => `${p.id}:${p.status}`).join(',')}`
      : `${s.detailState.status}:${s.detailState.status === 'error' ? s.detailState.message : ''}`;
  const logSig =
    s.logState.status === 'ready' && s.logState.data
      ? `ready:${s.logState.data.exists ? 1 : 0}:${s.logState.data.sizeBytes}:${s.logState.data.content.length}:${s.logState.data.content.slice(-128)}`
      : `${s.logState.status}:${s.logState.status === 'error' ? s.logState.message : ''}`;
  const boardsSig = s.boards.map((b) => `${b.gatewayId}:${b.slug}:${b.name}:${b.assignees?.join(',') ?? ''}`).join(',');
  const profilesSig = s.profiles.map((p) => `${p.gatewayId ?? ''}:${p.id}:${p.displayName}`).join(',');
  const gwSig = (s.gateways ?? []).map((g) => `${g.id}:${g.name}:${g.status}`).join(',');
  const capsSig = Object.entries(s.capabilitiesByGateway ?? {})
    .map(([gw, c]) => `${gw}:${c.orchestration}/${c.decompose}`)
    .join(',');
  const orchSig = Object.entries(s.orchestrationByGateway ?? {})
    .map(([gw, st]) =>
      st.status === 'ready'
        ? `${gw}:ready:${st.data.orchestratorProfile ?? ''}:${st.data.defaultAssignee ?? ''}:${st.data.resolvedOrchestrator ?? ''}`
        : `${gw}:${st.status}`,
    )
    .join(',');
  const rosterSig = Object.entries(s.rosterByGateway ?? {})
    .map(([gw, st]) =>
      st.status === 'ready'
        ? `${gw}:ready:${st.data.map((p) => `${p.name}:${p.description.length}:${p.descriptionAuto ? 1 : 0}`).join(';')}`
        : `${gw}:${st.status}`,
    )
    .join(',');
  return [
    getLocale(),
    s.isOpen ? '1' : '0',
    s.isFullscreen ? '1' : '0',
    s.viewMode,
    s.bucket,
    s.gatewayFilter,
    s.selectedBoardKey,
    s.selectedTaskKey ?? '',
    s.gatewayConnected ? '1' : '0',
    s.pendingTaskKeys.join(','),
    (s.decomposingTaskKeys ?? []).join(','),
    s.pluginUnavailableGatewayIds.join(','),
    s.pendingCreateDraft ? String(s.pendingCreateDraft.nonce) : '',
    capsSig,
    orchSig,
    rosterSig,
    boardsSig,
    profilesSig,
    detailSig,
    logSig,
    tasksSig,
    gwSig,
  ].join('::');
}

export function createKanbanMountController(deps: KanbanMountDeps): KanbanMountController {
  let updateHost: (() => void) | null = null;
  let mountedElement: HTMLElement | null = null;
  let lastFingerprint = '';

  const buildProfiles = (state: AppState): KanbanProfileOption[] =>
    state.profiles.map((p) => ({
      id: p.name,
      gatewayId: p.gatewayId,
      displayName: p.displayName || p.name,
      avatar: p.avatar,
    }));

  const buildSnapshot = (): KanbanWorkspaceSnapshot => {
    const state = deps.getState();
    const gateways = deps.getGatewayItems();
    const gatewayConnected =
      gateways.length > 0
        ? gateways.some((g) => g.enabled && g.status === 'connected')
        : state.gatewayConnected;

    return {
      isOpen: state.isKanbanOpen,
      isFullscreen: Boolean(state.inspectorFullscreen),
      viewMode: state.kanbanViewMode,
      bucket: state.kanbanBucket,
      gatewayFilter: state.kanbanGatewayFilter,
      selectedBoardKey: state.kanbanSelectedBoardKey,
      selectedTaskKey: state.kanbanSelectedTaskKey,
      gatewayConnected,
      gateways,
      boards: state.kanbanBoards,
      tasksState: state.kanbanTasksState,
      detailState: state.kanbanDetailState,
      logState: state.kanbanLogState,
      pendingTaskKeys: state.kanbanPendingTaskKeys,
      decomposingTaskKeys: state.kanbanDecomposingTaskKeys,
      pluginUnavailableGatewayIds: state.kanbanPluginUnavailableGatewayIds,
      profiles: buildProfiles(state),
      orchestrationByGateway: state.kanbanOrchestrationByGateway,
      rosterByGateway: state.kanbanRosterByGateway,
      capabilitiesByGateway: state.kanbanCapabilitiesByGateway,
      pendingCreateDraft: state.kanbanPendingCreateDraft,
    };
  };

  const actions: KanbanWorkspaceActions = {
    onClose: () => deps.service.closeWorkspace(),
    onToggleFullscreen: () => deps.service.toggleFullscreen(),
    onSelectViewMode: (mode) => deps.service.selectViewMode(mode),
    onSelectBucket: (bucket) => deps.service.selectBucket(bucket),
    onSelectGatewayFilter: (gatewayId) => deps.service.selectGatewayFilter(gatewayId),
    onSelectBoard: (boardKey) => deps.service.selectBoard(boardKey),
    onSelectTask: (taskKey) => deps.service.selectTask(taskKey),
    onLoadLog: (task, options) => deps.service.loadTaskLog(task, options),
    onRefresh: () => {
      void deps.service.refresh();
      deps.showToast(deps.t('kanban.noticeRefreshed'));
    },
    onCreateTask: (draft) => deps.service.createTask(draft),
    onDecomposeTask: (task) => deps.service.decomposeTask(task),
    onAbortTask: (task, reason) => deps.service.abortTask(task, reason),
    onAssignTask: (task, assignee) => deps.service.assignTask(task, assignee),
    onApproveTask: (task) => deps.service.approveTask(task),
    onRequestChanges: (task, feedback) => deps.service.requestChanges(task, feedback),
    onRetryBlockedTask: (task) => deps.service.retryBlockedTask(task),
    onStartTask: (task) => deps.service.startTask(task),
    onArchiveTask: (task) => deps.service.archiveTask(task),
    onAddComment: (task, body) => deps.service.addComment(task, body),
    onLoadOrchestration: (gatewayId) => deps.service.loadOrchestration(gatewayId),
    onSaveOrchestration: (gatewayId, patch) => deps.service.saveOrchestration(gatewayId, patch),
    onSaveProfileDescription: (gatewayId, name, desc) => deps.service.saveProfileDescription(gatewayId, name, desc),
    onAutoDescribeProfile: (gatewayId, name, overwrite) => deps.service.autoDescribeProfile(gatewayId, name, overwrite),
    onConsumePendingCreateDraft: (nonce) => deps.service.consumePendingCreateDraft(nonce),
    onContinueInChat: (task, detail) =>
      continueKanbanTaskInChat({
        task,
        detail,
        getState: deps.getState,
        isMobileViewport: deps.isMobileViewport,
        onExitDesktopFullscreen: deps.onExitDesktopFullscreen,
        openBotChat: deps.openBotChat,
        onOpenMobileStage: deps.onOpenMobileStage,
        onPrefillMobileComposer: deps.onPrefillMobileComposer,
        showToast: deps.showToast,
        prefillMessage: deps.t('kanban.noticePrefilledChat'),
      }),
    ...(deps.onOpenFile ? { onOpenFile: deps.onOpenFile } : {}),
    ...(deps.resolveMediaUrl ? { resolveMediaUrl: deps.resolveMediaUrl } : {}),
    ...(deps.onOpenMediaLightbox ? { onOpenMediaLightbox: deps.onOpenMediaLightbox } : {}),
    ...(deps.onCopyText ? { onCopyText: deps.onCopyText } : {}),
    ...(deps.getRestTarget
      ? {
          buildAttachmentUrl: (task, attachmentId) => {
            const target = deps.getRestTarget?.(task.gatewayId);
            if (!target?.baseUrl) return undefined;
            const base = target.baseUrl.replace(/\/+$/, '');
            const qs = task.boardSlug ? `?board=${encodeURIComponent(task.boardSlug)}` : '';
            return `${base}/api/plugins/kanban/attachments/${encodeURIComponent(attachmentId)}${qs}`;
          },
        }
      : {}),
    ...(deps.onConnectGateway ? { onConnectGateway: deps.onConnectGateway } : {}),
    onOpenGatewaySettings: deps.onOpenGatewaySettings,
    onNotify: (msg) => deps.showToast(msg),
  };

  const syncDesktopHost = (): void => {
    const state = deps.getState();
    const host = typeof document !== 'undefined' ? document.getElementById('react-kanban-host') : null;
    if (!host) {
      mountedElement = null;
      updateHost = null;
      lastFingerprint = '';
      return;
    }
    if (!state.isKanbanOpen && !updateHost) {
      return;
    }
    if (mountedElement !== host) {
      mountedElement = host;
      const mountFn = deps.mountWorkspace ?? mountKanbanWorkspace;
      updateHost = mountFn(host, buildSnapshot, actions);
      lastFingerprint = buildFingerprint(buildSnapshot());
      return;
    }
    const nextFingerprint = buildFingerprint(buildSnapshot());
    if (nextFingerprint !== lastFingerprint) {
      lastFingerprint = nextFingerprint;
      updateHost?.();
    }
  };

  return {
    buildSnapshot,
    getActions: () => actions,
    syncDesktopHost,
    dispose() {
      mountedElement = null;
      updateHost = null;
      lastFingerprint = '';
    },
  };
}

export interface KanbanFeature {
  readonly service: KanbanService;
  readonly mount: KanbanMountController;
  dispose(): void;
}

export function createKanbanFeature(options: {
  readonly getState: () => AppState;
  readonly render: () => void;
  readonly t: (key: Parameters<typeof uiT>[0], params?: Record<string, string | number>) => string;
  readonly showToast: (message: string) => void;
  readonly getGatewayItems: () => readonly SettingsGatewayItem[];
  readonly getRestTarget: (gatewayId: string) => AutomationRestConnectionTarget | null;
  readonly getHttpProxy: () => AutomationHttpProxyFn | null;
  readonly onOpenDesktopRightPod: () => void;
  readonly onCloseDesktopRightPod: () => void;
  readonly onToggleDesktopFullscreen: () => void;
  readonly isMobileViewport?: () => boolean;
  readonly onExitDesktopFullscreen?: () => void;
  readonly openBotChat?: (profile: string, gatewayId?: string) => Promise<void> | void;
  readonly onOpenMobileStage?: () => void;
  readonly onPrefillMobileComposer?: (text: string) => void;
  readonly onOpenFile?: (task: KanbanTaskItem, filePath: string, previewUrl?: string) => Promise<void> | void;
  readonly resolveMediaUrl?: (gatewayId: string, pathOrUrl: string) => Promise<string | null>;
  readonly onOpenMediaLightbox?: (items: readonly MediaLightboxItem[], initialIndex: number) => void;
  readonly onCopyText?: (text: string) => Promise<void> | void;
  readonly onConnectGateway?: (gatewayId: string) => Promise<void> | void;
  readonly onOpenGatewaySettings: () => void;
}): KanbanFeature {
  const service = createKanbanService({
    getState: options.getState,
    render: options.render,
    t: options.t,
    showToast: options.showToast,
    getConnectedGatewayIds: () =>
      options
        .getGatewayItems()
        .filter((g) => g.enabled && g.status === 'connected')
        .map((g) => g.id),
    getRestTarget: options.getRestTarget,
    getHttpProxy: options.getHttpProxy,
    onOpenDesktopRightPod: options.onOpenDesktopRightPod,
    onCloseDesktopRightPod: options.onCloseDesktopRightPod,
    onToggleDesktopFullscreen: options.onToggleDesktopFullscreen,
  });
  const mount = createKanbanMountController({
    getState: options.getState,
    service,
    t: options.t,
    showToast: options.showToast,
    getGatewayItems: options.getGatewayItems,
    getRestTarget: options.getRestTarget,
    isMobileViewport: options.isMobileViewport,
    onExitDesktopFullscreen: options.onExitDesktopFullscreen,
    openBotChat: options.openBotChat,
    onOpenMobileStage: options.onOpenMobileStage,
    onPrefillMobileComposer: options.onPrefillMobileComposer,
    onOpenFile: options.onOpenFile,
    resolveMediaUrl: options.resolveMediaUrl,
    onOpenMediaLightbox: options.onOpenMediaLightbox,
    onCopyText: options.onCopyText,
    onConnectGateway: options.onConnectGateway,
    onOpenGatewaySettings: options.onOpenGatewaySettings,
  });
  return {
    service,
    mount,
    dispose() {
      service.dispose();
      mount.dispose();
    },
  };
}
