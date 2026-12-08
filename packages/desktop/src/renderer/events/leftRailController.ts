/**
 * 左轨交互控制器 (LeftRailController)
 *
 * 【设计意图 (Why)】
 *   将左侧微轨、抽屉折叠、群聊/会话/Agent 菜单弹出、快速新建任务、手风琴折叠、
 *   群聊乐观重命名及其失败回滚、以及高频实体装饰快照缓存逻辑，从 index.ts 抽离为
 *   独立自治的事件与动作协调器。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 群聊乐观改名失败必须显式回滚，否则界面显示"改好了"而服务端还是旧名，刷新后打脸；
 *   2. 点击 Bot/群聊/会话一律不自动展开抽屉（leftRailCollapsed 不动），保留用户当前折叠意图；
 *   3. 宽度拖拽仅委托统一入口，避免内部重写几何；
 *   4. 单向 Deps 注入，严禁反向 import index.ts。
 *
 * 【约束与规则 (Rules)】
 *   - 0 TS 报错，严禁 as any；
 *   - 保持判别联合与不可变数据流更新。
 */

import type {
  HermesGatewayClient,
  GroupRoomStore,
  ActivityTransitionTracker,
  NormalizedSession,
  WaitingPromptReason,
} from '@hermes-flux/core';
import {
  saveGroupedRailSections,
  type LeftRailActions,
  type LeftRailFolder,
  type LeftRailProject,
  type LeftRailSnapshot,
  type LeftRailSession,
  type LeftRailGroupRoom,
  type LeftRailProfile,
  type OrgContainerCollapseState,
  type ActivityIndicatorVariant,
  type t,
} from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import { LeftRailSnapshotManager } from '../leftrail/leftRailSnapshotManager.js';

export interface LeftRailControllerDeps {
  getState: () => AppState;
  render: () => void;
  t: (key: Parameters<typeof t>[0], params?: Record<string, string | number>) => string;
  showToast: (message: string) => void;
  describeRpcError: (error: unknown) => string;
  getGatewayClient: () => HermesGatewayClient | null;
  getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  groupRoomStore: GroupRoomStore;
  getGroupRoomStoreForGateway?: (gatewayId?: string) => GroupRoomStore | undefined;
  cancelColdStartFocus: () => void;
  selectSession: (id: string, opts?: { botName?: string; gatewayId?: string }) => void | Promise<void>;
  openBotChat: (profile: string, gatewayId?: string) => void | Promise<void>;
  openGroupRoom: (roomId: string, gatewayId?: string) => void | Promise<void>;
  fetchProjects: () => void | Promise<void>;
  fetchGroupRooms: () => void | Promise<void>;
  beginLeftRailResize: (event: React.PointerEvent<HTMLDivElement>) => void;
  getActivityVariant: () => ActivityIndicatorVariant;
  activeRunningSessionIds: ReadonlySet<string>;
  unreadSessionIds: ReadonlySet<string>;
  getActiveStreamingStoredSessionId: () => string | null;
  activeRunningGroupRoomIds: ReadonlySet<string>;
  unreadGroupRoomIds: ReadonlySet<string>;
  activeRunningBotNames: ReadonlySet<string>;
  unreadBotNames: ReadonlySet<string>;
  getWaitingEntityMaps?: () => {
    sessionWaitingReasons: Map<string, WaitingPromptReason>;
    groupWaitingReasons: Map<string, WaitingPromptReason>;
  };
  getBotForeverSessionMap?: () => ReadonlyMap<string, string>;
  resolveAgentAvatar: (name?: string, gatewayId?: string) => string;
  activityTransitionTracker: ActivityTransitionTracker;
  onToggleContainer?: (containerId: string) => void;
  onRetryDoneSection?: () => void;
  onRequestMarkDone?: (entityKind: 'session' | 'group', id: string, title: string, profile?: string, gatewayId?: string) => void;
  onRestoreDone?: (entityKind: 'session' | 'group', id: string, profile?: string, gatewayId?: string) => void;
  onSearchQueryChanged?: (query: string) => void;
  onOpenAutomation?: () => void;
  onCloseAutomation?: () => void;
  getMoveEntityContext?: (entityKind: 'session' | 'group', id: string, profile?: string, gatewayId?: string) => {
    isDone: boolean;
    currentContainerId: string | null;
    hasCwdProjectMatch: boolean;
  };
}

export class LeftRailController {
  private readonly deps: LeftRailControllerDeps;
  private readonly snapshotManager: LeftRailSnapshotManager;
  private lastBaseSnapshot: LeftRailSnapshot | null = null;
  private lastAutomationKey = '';
  private lastMergedSnapshot: LeftRailSnapshot | null = null;

  constructor(deps: LeftRailControllerDeps) {
    this.deps = deps;
    this.snapshotManager = new LeftRailSnapshotManager({
      getSessions: () => deps.getState().sessions,
      getArchivedSessions: () => deps.getState().archivedSessions ?? [],
      getGroupRooms: () => deps.getState().groupRooms,
      getProfiles: () => deps.getState().profiles,
      getProjects: () => deps.getState().projects ?? [],
      getFolders: () => deps.getState().orgFolders ?? [],
      getAssignments: () => deps.getState().orgAssignments ?? {},
      getDoneRoomsMap: () => deps.getState().orgDoneRooms ?? {},
      getContainerCollapsed: () => deps.getState().orgContainerCollapsed ?? { done: true },
      getHiddenProjectIds: () => deps.getState().orgPrefs?.hiddenProjectIds ?? [],
      getShowDoneSection: () => deps.getState().orgPrefs?.showDoneSection ?? true,
      getShowGatewayBadge: () => deps.getState().orgPrefs?.showGatewayBadge ?? false,
      getShowRowSubtitle: () => deps.getState().orgPrefs?.showRowSubtitle ?? false,
      getDoneLoading: () => Boolean(deps.getState().doneLoading),
      getDoneError: () => deps.getState().doneError ?? '',
      getActiveSessionId: () => deps.getState().activeSessionId,
      getActiveFocus: () => deps.getState().activeFocus,
      getProfileName: () => deps.getState().profileName,
      getSearchQuery: () => deps.getState().sessionSearchQuery,
      getGatewayCount: () => deps.getState().gatewayCount ?? 1,
      isBotsGroupExpanded: () => deps.getState().isBotsGroupExpanded !== false,
      isSessionsGroupExpanded: () => deps.getState().isSessionsGroupExpanded !== false,
      isGroupsGroupExpanded: () => deps.getState().isGroupsGroupExpanded !== false,
      getError: () => deps.getState().sessionListError,
      isCollapsed: () => deps.getState().leftRailCollapsed,
      getEditingGroupRoomId: () => deps.getState().editingGroupRoomId,
      getEditingGroupGatewayId: () => deps.getState().editingGroupGatewayId,
      getProfilesPhase: () => deps.getState().profilesPhase,
      getSessionsPhase: () => deps.getState().sessionsPhase,
      getActivityVariant: () => deps.getActivityVariant(),
      getActiveRunningSessionIds: () => deps.activeRunningSessionIds,
      getUnreadSessionIds: () => deps.unreadSessionIds,
      getActiveStreamingStoredSessionId: () => deps.getActiveStreamingStoredSessionId(),
      getActiveRunningGroupRoomIds: () => deps.activeRunningGroupRoomIds,
      getUnreadGroupRoomIds: () => deps.unreadGroupRoomIds,
      getActiveRunningBotNames: () => deps.activeRunningBotNames,
      getUnreadBotNames: () => deps.unreadBotNames,
      getWaitingEntityMaps: () =>
        deps.getWaitingEntityMaps?.() ?? {
          sessionWaitingReasons: new Map(),
          groupWaitingReasons: new Map(),
        },
      getBotForeverSessionMap: () => deps.getBotForeverSessionMap?.() ?? new Map(),
      resolveAgentAvatar: (name, gatewayId) => deps.resolveAgentAvatar(name, gatewayId),
      resolveTransition: (scope, id, st, now) => deps.activityTransitionTracker.resolveTransition(scope, id, st, now),
    });
  }

  createLeftRailActions(): LeftRailActions {
    const { deps } = this;
    const state = deps.getState();
    const persistGroupedSections = (): void => {
      saveGroupedRailSections({
        bots: state.isBotsGroupExpanded !== false,
        groups: state.isGroupsGroupExpanded !== false,
        sessions: state.isSessionsGroupExpanded !== false,
      });
    };
    return {
      onSelectSession: (sessionId: string, botName?: string, gatewayId?: string) => {
        deps.cancelColdStartFocus();
        deps.onCloseAutomation?.();
        void deps.selectSession(sessionId, { botName, ...(gatewayId ? { gatewayId } : {}) });
      },
      onSelectBot: (profileName: string, gatewayId?: string) => {
        deps.cancelColdStartFocus();
        deps.onCloseAutomation?.();
        void (gatewayId ? deps.openBotChat(profileName, gatewayId) : deps.openBotChat(profileName));
      },
      onSelectGroup: (roomId: string, gatewayId?: string) => {
        deps.cancelColdStartFocus();
        deps.onCloseAutomation?.();
        void (gatewayId ? deps.openGroupRoom(roomId, gatewayId) : deps.openGroupRoom(roomId));
      },
      onOpenSessionMenu: (sessionId: string, title: string, x: number, y: number, profile?: string, gatewayId?: string) => {
        const entityCtx = deps.getMoveEntityContext?.('session', sessionId, profile, gatewayId);
        state.sessionContextMenu = {
          x,
          y,
          targetType: 'session',
          targetId: sessionId,
          targetName: title,
          sessionId,
          sessionTitle: title,
          sessionProfile: profile,
          ...(gatewayId ? { gatewayId } : {}),
          ...entityCtx,
          projects: state.projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name })),
          folders: state.orgFolders.map((f) => ({ id: f.id, name: f.name })),
        };
        deps.render();
      },
      onOpenBotMenu: (profileName: string, x: number, y: number, gatewayId?: string) => {
        state.sessionContextMenu = {
          x,
          y,
          targetType: 'bot',
          targetId: profileName,
          targetName: profileName,
          ...(gatewayId ? { gatewayId } : {}),
        };
        deps.render();
      },
      onOpenGroupMenu: (roomId: string, name: string, x: number, y: number, gatewayId?: string) => {
        const entityCtx = deps.getMoveEntityContext?.('group', roomId, undefined, gatewayId);
        state.sessionContextMenu = {
          x,
          y,
          targetType: 'group',
          targetId: roomId,
          targetName: name,
          ...(gatewayId ? { gatewayId } : {}),
          ...entityCtx,
          projects: state.projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name })),
          folders: state.orgFolders.map((f) => ({ id: f.id, name: f.name })),
        };
        deps.render();
      },
      onOpenFolderMenu: (folderId: string, name: string, x: number, y: number) => {
        state.sessionContextMenu = { x, y, targetType: 'folder', targetId: folderId, targetName: name };
        deps.render();
      },
      onOpenRailMenu: (x: number, y: number) => {
        state.sessionContextMenu = { x, y, targetType: 'rail', targetId: 'rail', targetName: 'rail' };
        deps.render();
      },
      onSearchChange: (value: string) => {
        state.sessionSearchQuery = value;
        deps.onSearchQueryChanged?.(value);
        deps.render();
      },
      onNewChat: (kind: 'session' | 'group') => {
        deps.cancelColdStartFocus();
        void deps.fetchProjects();
        state.selectedNewTaskContainerId = undefined;
        state.selectedNewTaskProjectId = undefined;
        state.newTaskModalTab = kind === 'group' ? 'group' : 'solo';
        state.isNewTaskModalOpen = true;
        deps.render();
      },
      onNewChatInContainer: (kind: 'session' | 'group', containerId: string) => {
        deps.cancelColdStartFocus();
        void deps.fetchProjects();
        state.selectedNewTaskProjectId = undefined;
        state.selectedNewTaskContainerId = containerId;
        state.newTaskModalTab = kind === 'group' ? 'group' : 'solo';
        state.isNewTaskModalOpen = true;
        deps.render();
      },
      onToggleContainer: (containerId: string) => {
        deps.onToggleContainer?.(containerId);
      },
      onToggleDoneSection: () => {
        deps.onToggleContainer?.('done');
      },
      onRetryDoneSection: () => {
        deps.onRetryDoneSection?.();
      },
      onRequestMarkDone: (entityKind: 'session' | 'group', id: string, title: string, profile?: string, gatewayId?: string) => {
        deps.onRequestMarkDone?.(entityKind, id, title, profile, gatewayId);
      },
      onRestoreDone: (entityKind: 'session' | 'group', id: string, profile?: string, gatewayId?: string) => {
        deps.onRestoreDone?.(entityKind, id, profile, gatewayId);
      },
      onToggleBots: () => {
        state.isBotsGroupExpanded = !state.isBotsGroupExpanded;
        persistGroupedSections();
        deps.render();
      },
      onToggleSessions: () => {
        state.isSessionsGroupExpanded = !state.isSessionsGroupExpanded;
        persistGroupedSections();
        deps.render();
      },
      onToggleGroups: () => {
        state.isGroupsGroupExpanded = !state.isGroupsGroupExpanded;
        persistGroupedSections();
        deps.render();
      },
      onStartGroupRename: (roomId: string, gatewayId?: string) => {
        state.editingGroupRoomId = roomId;
        state.editingGroupGatewayId = gatewayId;
        deps.render();
      },
      onConfirmGroupRename: (roomId: string, name: string, gatewayId?: string) => {
        void this.confirmGroupRename(roomId, name, gatewayId ?? state.editingGroupGatewayId);
      },
      onCancelGroupRename: () => {
        state.editingGroupRoomId = undefined;
        state.editingGroupGatewayId = undefined;
        deps.render();
      },
      onResizeStart: (event: React.PointerEvent<HTMLDivElement>) => {
        deps.beginLeftRailResize(event);
      },
      ...(deps.onOpenAutomation ? { onOpenAutomation: () => deps.onOpenAutomation?.() } : {}),
    };
  }

  async confirmGroupRename(roomId: string, name: string, gatewayId?: string): Promise<void> {
    const { deps } = this;
    const state = deps.getState();
    const targetGw =
      gatewayId ||
      (state.activeFocus.type === 'group' && state.activeFocus.roomId === roomId
        ? state.activeFocus.gatewayId
        : undefined) ||
      state.groupRooms.find((r) => r.roomId === roomId)?.gatewayId ||
      state.activeGatewayId;
    const client = deps.getClientForGateway ? deps.getClientForGateway(targetGw) : deps.getGatewayClient();
    const newName = name.trim();
    state.editingGroupRoomId = undefined;
    state.editingGroupGatewayId = undefined;
    if (!newName || !client) {
      deps.render();
      return;
    }
    const matchesRoom = (r: { roomId: string; gatewayId?: string }): boolean =>
      r.roomId === roomId && (!targetGw || !r.gatewayId || r.gatewayId === targetGw);
    const previousName = state.groupRooms.find(matchesRoom)?.name;
    state.groupRooms = state.groupRooms.map((r) => (matchesRoom(r) ? { ...r, name: newName } : r));
    deps.render();
    try {
      const store = deps.getGroupRoomStoreForGateway?.(targetGw) ?? deps.groupRoomStore;
      await store.renameRoom(roomId, newName, client);
      deps.showToast(deps.t('toast.groupRenamed'));
      await deps.fetchGroupRooms();
    } catch (err) {
      if (previousName !== undefined) {
        state.groupRooms = state.groupRooms.map((r) => (matchesRoom(r) ? { ...r, name: previousName } : r));
        deps.render();
      }
      deps.showToast(deps.t('ctx.groupRenameFailed', { error: deps.describeRpcError(err) }));
    }
  }

  decorateRailSessions(nowMs: number): LeftRailSession[] {
    return this.snapshotManager.decorateSessions(nowMs);
  }

  decorateRailGroups(nowMs: number): LeftRailGroupRoom[] {
    return this.snapshotManager.decorateGroups(nowMs);
  }

  decorateRailProfiles(nowMs: number): LeftRailProfile[] {
    return this.snapshotManager.decorateProfiles(nowMs);
  }

  getLeftRailSnapshot(): LeftRailSnapshot {
    const base = this.snapshotManager.getSnapshot();
    if (!this.deps.onOpenAutomation) return base;
    const state = this.deps.getState();
    const automationActive = Boolean(state.isAutomationOpen);
    let automationActiveCount: number | undefined;
    let automationErrorCount: number | undefined;
    if (state.automationJobsState?.status === 'ready') {
      const jobs = state.automationJobsState.data;
      automationActiveCount = jobs.filter((j) => j.status === 'active').length;
      automationErrorCount = jobs.filter((j) => j.status === 'error').length;
    }
    const autoKey = `${automationActive ? 1 : 0}:${automationActiveCount ?? ''}:${automationErrorCount ?? ''}`;
    if (this.lastMergedSnapshot && this.lastBaseSnapshot === base && this.lastAutomationKey === autoKey) {
      return this.lastMergedSnapshot;
    }
    this.lastBaseSnapshot = base;
    this.lastAutomationKey = autoKey;
    this.lastMergedSnapshot = {
      ...base,
      automationActive,
      ...(automationActiveCount !== undefined ? { automationActiveCount } : {}),
      ...(automationErrorCount !== undefined ? { automationErrorCount } : {}),
    };
    return this.lastMergedSnapshot;
  }
}

export function createLeftRailController(deps: LeftRailControllerDeps): LeftRailController {
  return new LeftRailController(deps);
}
