/**
 * 移动端表现壳薄协调适配器 (MobileShellCoordinator)
 *
 * 【设计意图 (Why)】
 *   将 `@hermes-flux/ui` 的纯表现壳 `MobileWorkspaceShell` 与既有的跨平台业务服务
 *   （`SessionOperationService` / `GroupOperationService` / `TurnExecutionService` /
 *   `SettingsDataService` / `FileViewerService` / `LeftRailController`）单向对接。
 *   桌面与移动共享 100% 领域模型、RPC 网关通信、状态存储与流式消息清单，
 *   本模块仅管理移动端专属的三屏瞬态导航状态、折叠偏好持久化和硬件返回栈路由。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 在切换会战目标或提交新建首条消息时，必须先行收起 `newChatOpen` 并滑入 `stage` 屏，
 *      同时绝不可在群聊房间下调用 `createNewSession` 或 `prompt.submit`（严格三态隔离）；
 *   2. 移动端仅允许深邃哑光黑 (`obsidian-gold`) 与纯净浅白 (`jade-white`) 两套纯哑光皮肤，
 *      任何桌面扩展皮肤在进入移动模式时须归一化为对应极性的纯哑光皮肤；
 *   3. 离开 `newChat` 或点击 Bot 时保持受物理保护（严禁触发 `deleteSession`）；
 *   4. 所有持久化读/写包裹在容错函数内，避免无头/隐私模式 `SecurityError` 阻断首屏挂载。
 *
 * 【约束与规则 (Rules)】
 *   - 严禁反向 `import ../index.js`，全部宿主能力经由 `MobileShellCoordinatorDeps` 注入；
 *   - 严禁出现 `as any`；
 *   - 遵循三要素中文注释规范。
 */

import {
  DEFAULT_MOBILE_SECTIONS_COLLAPSED,
  buildMobileHomeModel,
  filterProfilesForGateway,
  inferMobileAppearanceFromTheme,
  mountMobileWorkspaceShell,
  resolveDefaultBotName,
  resolveInitialGatewayId,
  resolveMobileSkinId,
  resolveWorkspaceShellMode,
  t,
  type ConversationToolVM,
  type ConversationOrgPrefs,
  type LeftRailProfile,
  type MediaLightboxItem,
  type MentionReferenceOption,
  type NewChatGatewayOption,
  type MobileActionSheetState,
  type MobileAppearancePreference,
  type MobileBotSubpage,
  type MobileHomeTab,
  type MobileInspectorReaderItem,
  type MobileInspectorTab,
  type MobileMediaLightboxState,
  type MobileNewChatStep,
  type MobilePaneId,
  type MobileSectionCollapsedState,
  type MobileSettingsSubpage,
  type MobileSubagentSheetState,
  type MobileWorkspaceActions,
  type MobileWorkspaceMount,
  type MobileWorkspaceSnapshot,
  type SettingsActions,
  type SettingsSectionId,
  type SettingsSnapshot,
} from '@hermes-flux/ui';
import type { AutomationDashboardActions, AutomationDashboardSnapshot, KanbanWorkspaceActions, KanbanWorkspaceSnapshot } from '@hermes-flux/ui';
import {
  extractPathBasename,
  formatFileSize,
  isImageExtension,
  isVideoExtension,
  normalizeOrgProfileName,
  type DeliverableItem,
} from '@hermes-flux/core';
import type { BackgroundWaitingSummary } from '@hermes-flux/core';
import type { InteractivePromptService } from '../services/interactivePromptService.js';
import type { LeftRailController } from '../events/leftRailController.js';
import { openBrowserAttachmentPicker } from '../events/inputAttachmentPicker.js';
import { resolveActiveWorkspaceCwd, type AppState } from '../state/appState.js';
import { sendNewChatMessage, buildMobileSnapshotModelDetails, createNewChatModels, toggleMobileFavoriteModel } from './mobileModelHelper.js';
import { createMobileComposerCompletionHandlers } from './mobileComposerCompletion.js';
import { buildMobileArtifactsList, formatQuotedComposerDraft, type MobileInspectorStatusBridge } from './mobileInspectorStatusBridge.js';
import type { ActiveViewContext } from '../services/foregroundSyncCoordinator.js';
import { buildOpenFileTabKey } from '../services/mediaScope.js';

export const MOBILE_SECTIONS_STORAGE_KEY = 'hermes_flux_mobile_sections';
export const MOBILE_APPEARANCE_STORAGE_KEY = 'hermes_flux_mobile_appearance';

export interface MobileStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MobileShellCoordinatorDeps {
  getState: () => AppState;
  render: () => void;
  leftRailController: Pick<
    LeftRailController,
    'decorateRailProfiles' | 'decorateRailGroups' | 'decorateRailSessions'
  >;
  resolveAgentAvatar: (name?: string, gatewayId?: string) => string;
  selectSession: (id: string, opts?: { botName?: string; gatewayId?: string }) => Promise<void>;
  openBotChat: (profile: string, gatewayId?: string) => Promise<void>;
  openGroupRoom: (roomId: string, gatewayId?: string) => Promise<void>;
  createNewSession: (opts?: {
    profile?: string;
    projectId?: string;
    containerId?: string;
    title?: string;
    gatewayId?: string;
  }) => Promise<string | null>;
  renameSession: (id: string, currentTitle: string, nextTitleOverride: string, gatewayId?: string) => Promise<void>;
  pinSession: (id: string, gatewayId?: string) => Promise<void>;
  archiveSession: (id: string, explicitProfile?: string, gatewayId?: string) => Promise<void>;
  deleteSession: (id: string, gatewayId?: string, profile?: string) => Promise<void>;
  onToggleContainer?: (containerId: string) => void;
  onRetryDoneSection?: () => void;
  onSearchQueryChanged?: (query: string) => void;
  markDoneConfirmed?: (kind: 'session' | 'group', id: string, profile?: string, gatewayId?: string) => Promise<boolean>;
  restoreDone?: (kind: 'session' | 'group', id: string, profile?: string, gatewayId?: string) => Promise<boolean>;
  moveEntityToFolder?: (kind: 'session' | 'group', id: string, containerId: string | null, profile?: string, gatewayId?: string) => Promise<boolean>;
  createFolder?: (name: string, moveTarget?: { kind: 'session' | 'group'; id: string; profile?: string; gatewayId?: string } | null) => Promise<string | null>;
  renameFolder?: (folderId: string, nextName: string) => Promise<boolean>;
  deleteFolder?: (folderId: string) => Promise<boolean>;
  assignNewEntityContainer?: (
    kind: 'session' | 'group',
    id: string,
    opts: { projectId?: string; containerId?: string },
  ) => Promise<void>;
  setOrgPrefs?: (patch: Partial<ConversationOrgPrefs>) => void;
  createGroupRoom: (
    title: string,
    members: string[],
    gatewayId?: string,
  ) => Promise<{ room_id?: string; room?: { room_id?: string } } | null | undefined>;
  confirmGroupRename: (roomId: string, name: string, gatewayId?: string) => Promise<void>;
  disbandGroupRoom: (roomId: string, gatewayId?: string) => Promise<void>;
  fetchGroupRooms: () => Promise<void>;
  routeSend: (text: string) => Promise<void>;
  requestSlashCompletion?: (prefix: string) => void;
  requestPathCompletion?: (query: string, agentItems: MentionReferenceOption[]) => void;
  cancelPendingCompletions?: () => void;
  sendGroupMessage: (roomId: string, text: string) => Promise<void>;
  interruptTurn: () => Promise<void>;
  switchModel: (model: string, provider?: string) => Promise<boolean>;
  switchReasoning?: (level: AppState['reasoningLevel']) => Promise<void>;
  fetchModelOptions?: () => Promise<void> | void;
  getModelClient?: (gatewayId?: string) => import('@hermes-flux/core').HermesGatewayClient | null;
  fetchProjects?: (gatewayId?: string) => Promise<void>;
  openAttachmentPicker?: () => void;
  onFilesPicked?: (files: FileList | File[]) => Promise<void> | void;
  getSettingsSnapshot: () => SettingsSnapshot;
  createSettingsActions: () => SettingsActions;
  ensureSettingsSectionData: (section: SettingsSectionId, force?: boolean) => void;
  copyText: (text: string) => Promise<boolean>;
  onStageReady?: () => void;
  loadFileTree?: (force?: boolean) => Promise<void> | void;
  toggleFileTreeDir?: (dirPath: string) => Promise<void> | void;
  setFileTreeFilter?: (query: string) => void;
  openWorkspaceFile?: (filePath: string) => Promise<void> | void;
  downloadFile?: (filePath?: string) => Promise<void> | void;
  downloadMediaItem?: (item: MediaLightboxItem) => Promise<void> | void;
  downloadBatch?: (items: readonly { src?: string; path?: string; name?: string }[]) => Promise<void> | void;
  shareFile?: (filePath?: string) => Promise<void> | void;
  shareItems?: (items: readonly { src?: string; path?: string; name?: string }[]) => Promise<void> | void;
  resolveMediaUrl?: (pathOrUrl: string) => Promise<string | null>;
  getVerifiedDeliverablePaths?: () => readonly string[];
  getSubagentWrittenPaths?: () => readonly string[];
  getSessionDeliverables?: () => readonly DeliverableItem[];
  loadLearningGraph?: (
    forceOrOptions?: boolean | { profile?: string; force?: boolean },
    profile?: string,
  ) => Promise<void> | void;
  loadLearningDetail?: (id: string, profile?: string) => Promise<void> | void;
  editLearningNode?: (
    id: string,
    content: string,
    profile?: string,
  ) => Promise<{ ok: boolean; message?: string }>;
  deleteLearningNode?: (
    id: string,
    profile?: string,
  ) => Promise<{ ok: boolean; message?: string }>;
  triggerHapticSelection?: () => void;
  switchApproval?: (mode: 'manual' | 'smart' | 'off') => Promise<void> | void;
  interactivePromptService?: InteractivePromptService;
  openInteractiveExternalUrl?: (url: string) => void;
  onSelectWaitingSummary?: (summary: BackgroundWaitingSummary) => void;
  syncReactMessageList?: (force?: boolean) => void;
  syncAgentPresenceHost?: () => void;
  syncAgentPresence?: () => void;
  onEnterStage?: () => void;
  onRetryConnect?: () => Promise<void> | void;
  onCancelRollback?: () => void;
  syncStatusBarAppearance?: (appearance: 'dark' | 'light') => void;
  getSystemPrefersDark?: () => boolean;
  storage?: MobileStorageLike;
  mountShell?: (
    host: HTMLElement,
    getSnapshot: () => MobileWorkspaceSnapshot,
    actions: MobileWorkspaceActions,
  ) => MobileWorkspaceMount;
  now?: () => number;
  automationBridge?: { getSnapshot: () => AutomationDashboardSnapshot; getActions: () => AutomationDashboardActions; ensureLoaded: () => void; setProfileFilter: (profile: string) => void };
  inspectorStatusBridge?: MobileInspectorStatusBridge;
  kanbanBridge?: { getSnapshot: () => KanbanWorkspaceSnapshot; getActions: () => KanbanWorkspaceActions; ensureLoaded: () => void };
  getRelaySessionOverlay?: () => Pick<MobileWorkspaceSnapshot, 'relaySessionBar' | 'relayLimitModal'>;
}

export interface MobileShellCoordinator {
  renderMobileShell(host: HTMLElement): void;
  buildSnapshot(): MobileWorkspaceSnapshot;
  getActions(): MobileWorkspaceActions;
  refillStageComposer(text: string): void;
  openSubagentDetail(payload: { messageId: string; tools: ConversationToolVM[] }): void;
  openFileInReader(filePath: string, previewUrl?: string): Promise<void>;
  openMediaLightbox(items: readonly MediaLightboxItem[], initialIndex: number): void;
  closeMediaLightbox(): void;
  getActivePane(): MobilePaneId;
  getActiveViewContext(): ActiveViewContext;
  dispose(): void;
}

function readStorage(storage: MobileStorageLike | undefined, key: string): string | null {
  try {
    if (storage) return storage.getItem(key);
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
  // gate-degrade: 隐私模式或无存储环境时返回 null 使用默认值
  } catch {}
  return null;
}

function writeStorage(storage: MobileStorageLike | undefined, key: string, value: string): void {
  try {
    if (storage) {
      storage.setItem(key, value);
      return;
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  // gate-degrade: 存储不可用时本次会话内存保持即可，不得中断 UI 更新
  } catch {}
}

function loadCollapsedSections(storage?: MobileStorageLike): MobileSectionCollapsedState {
  const raw = readStorage(storage, MOBILE_SECTIONS_STORAGE_KEY);
  if (!raw) return { ...DEFAULT_MOBILE_SECTIONS_COLLAPSED };
  try {
    const parsed = JSON.parse(raw) as Partial<MobileSectionCollapsedState>;
    return {
      bots: Boolean(parsed.bots),
      groups: Boolean(parsed.groups),
      sessions: Boolean(parsed.sessions),
    };
  // gate-degrade: 损坏的 JSON 折叠缓存丢弃并回落默认全展开
  } catch {
    return { ...DEFAULT_MOBILE_SECTIONS_COLLAPSED };
  }
}

/**
 * 读取移动端外观偏好，未持久化配置时默认 `'system'`（跟随操作系统深浅色自动切换）。
 */
function loadAppearancePreference(storage: MobileStorageLike | undefined): MobileAppearancePreference {
  const saved = readStorage(storage, MOBILE_APPEARANCE_STORAGE_KEY);
  if (saved === 'dark' || saved === 'light' || saved === 'system') {
    return saved;
  }
  return 'system';
}

export function createMobileShellCoordinator(deps: MobileShellCoordinatorDeps): MobileShellCoordinator {
  const initialState = deps.getState();
  let activePane: MobilePaneId = 'home';
  let homeTab: MobileHomeTab = 'chats';
  let searchOpen = false;
  let collapsed = loadCollapsedSections(deps.storage);
  let appearancePref: MobileAppearancePreference = loadAppearancePreference(deps.storage);
  let newChatOpen = false;
  const newModels = createNewChatModels(deps);
  const gatewayOptions = (state: AppState) => (state.gatewayHealthSummary?.slots ?? []).map((slot): NewChatGatewayOption => ({
    id: slot.gatewayId, label: slot.name || slot.shortLabel || slot.url, connected: slot.connected,
  }));
  let newChatStep: MobileNewChatStep = 'compose';
  let newChatTargetKind: 'bot' | 'group' = 'bot';
  let newChatTargetBot = initialState.profileName || 'default';
  let newChatGroupMembers: string[] = [];
  let newChatGroupName = '';
  let newChatProjectId: string | undefined = undefined;
  let newChatGatewayId = '';
  const selectedNewChatProject = (): string | undefined =>
    deps.getState().projects?.find(p => p.id === newChatProjectId && !p.archived &&
      (!newChatGatewayId || !p.gatewayId || p.gatewayId === newChatGatewayId))?.id;
  let settingsSubpage: MobileSettingsSubpage = null;
  let botSubpage: MobileBotSubpage = null;
  let inspectorTab: MobileInspectorTab = 'subagents';
  let inspectorReaderOpen = false;
  let inspectorReaderItem: MobileInspectorReaderItem | null = null;
  let openFileGen = 0;
  let subagentSheet: MobileSubagentSheetState | null = null;
  let actionSheet: MobileActionSheetState | null = null;
  let mediaLightbox: MobileMediaLightboxState | null = null;
  let stageComposerDraft: { text: string; version: number } | null = null;
  let stageComposerDraftVersion = 0;

  let mountHandle: MobileWorkspaceMount | null = null;
  let mountedHost: HTMLElement | null = null;
  let lastSyncedBarAppearance: 'dark' | 'light' | null = null;

  const getPrefersDark = (): boolean => {
    if (deps.getSystemPrefersDark) return deps.getSystemPrefersDark();
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return true;
  };

  const syncSkinAndStatusBar = (persistTheme = false): void => {
    const state = deps.getState();
    const resolvedSkin = resolveMobileSkinId(appearancePref, getPrefersDark());
    if (state.theme !== resolvedSkin) {
      state.theme = resolvedSkin;
    }
    if (persistTheme) {
      writeStorage(deps.storage, 'hermes_flux_theme', resolvedSkin);
      writeStorage(deps.storage, 'hermes_aura_theme', resolvedSkin);
    }
    const barAppearance = inferMobileAppearanceFromTheme(resolvedSkin) === 'light' ? 'light' : 'dark';
    if (lastSyncedBarAppearance !== barAppearance) {
      lastSyncedBarAppearance = barAppearance;
      if (deps.syncStatusBarAppearance) {
        deps.syncStatusBarAppearance(barAppearance);
      } else if (typeof window !== 'undefined' && window.hermesMobile?.syncStatusBarAppearance) {
        void window.hermesMobile.syncStatusBarAppearance(barAppearance);
      }
    }
  };

  const isMobileModeActive = (): boolean => {
    const state = deps.getState();
    const hasMobileBridge =
      typeof window !== 'undefined' && Boolean((window as { hermesMobile?: unknown }).hermesMobile);
    const search = typeof location !== 'undefined' ? location.search : '';
    return (
      resolveWorkspaceShellMode({
        platform: state.platform,
        hasMobileBridge,
        search,
      }) === 'mobile'
    );
  };

  if (isMobileModeActive()) {
    syncSkinAndStatusBar(false);
  }

  const mediaQueryList =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;

  const handleSystemSchemeChange = (): void => {
    if (appearancePref === 'system' && isMobileModeActive()) {
      syncSkinAndStatusBar(false);
      deps.render();
    }
  };

  if (mediaQueryList) {
    if (typeof mediaQueryList.addEventListener === 'function') {
      mediaQueryList.addEventListener('change', handleSystemSchemeChange);
    } else if (typeof mediaQueryList.addListener === 'function') {
      mediaQueryList.addListener(handleSystemSchemeChange);
    }
  }

  const resolveInspectorBotProfile = (state: AppState): string => {
    const focus = state.activeFocus;
    if (focus.type === 'bot') {
      return focus.botName || state.profileName || 'default';
    }
    if (focus.type === 'session') {
      const targetSession = state.sessions.find(
        (s) => s.id === focus.sessionId && (!focus.gatewayId || !s.gatewayId || s.gatewayId === focus.gatewayId),
      );
      if (targetSession?.botName) return targetSession.botName;
    }
    return state.profileName || 'default';
  };

  const resolveBotHubTargetProfile = (state: AppState): string => {
    const focusedGw = state.activeFocus?.gatewayId || state.activeGatewayId;
    const allowCross = !focusedGw || (state.gatewayCount ?? 1) < 2;
    const scopedDefault = state.profiles.find(
      (p) => p.isDefault && (!focusedGw || !p.gatewayId || p.gatewayId === focusedGw),
    );
    return (
      state.botManagementActiveBotId ||
      scopedDefault?.name ||
      (allowCross ? state.profiles.find((p) => p.isDefault)?.name : undefined) ||
      state.profileName ||
      'default'
    );
  };

  const resolveInspectorGroupMembers = (state: AppState): Array<{ name: string; displayName: string; avatar?: string }> => {
    const focus = state.activeFocus;
    if (focus.type !== 'group') return [];
    const allowCross = !focus.gatewayId || (state.gatewayCount ?? 1) < 2;
    const room =
      state.groupRooms.find(
        (r) => r.roomId === focus.roomId && (!focus.gatewayId || !r.gatewayId || r.gatewayId === focus.gatewayId),
      ) || (allowCross ? state.groupRooms.find((r) => r.roomId === focus.roomId) : undefined);
    if (!room) return [];
    const roomGw = room.gatewayId || focus.gatewayId || state.activeGatewayId;
    return room.members.map((memberName) => {
      const profile = state.profiles.find(
        (p) =>
          (!roomGw || !p.gatewayId || p.gatewayId === roomGw) &&
          (p.name.toLowerCase() === memberName.toLowerCase() || p.displayName?.toLowerCase() === memberName.toLowerCase()),
      );
      return {
        name: profile?.name || memberName,
        displayName: profile?.displayName || memberName,
        avatar: profile?.avatar || deps.resolveAgentAvatar(memberName, roomGw),
      };
    });
  };

  const buildArtifactsList = (state: AppState) => buildMobileArtifactsList(state, deps);

  const resolveNewChatStats = (state: AppState): MobileWorkspaceSnapshot['newChatStats'] => {
    const mcpCount = state.settingsMcp.status === 'ready' ? state.settingsMcp.data.length : undefined;
    const skillsCount = state.settingsSkills.status === 'ready' ? state.settingsSkills.data.length : undefined;
    const detail = state.botManagementDetail;
    const targetDetail =
      detail && detail.id.toLowerCase() === newChatTargetBot.toLowerCase() ? detail : null;
    if (!targetDetail && mcpCount === undefined && skillsCount === undefined) {
      return undefined;
    }
    return {
      pluginsCount: targetDetail ? targetDetail.toolsets.rows.filter((ts) => ts.enabled).length : 0,
      mcpCount: targetDetail ? targetDetail.mcpServers.rows.filter((m) => m.enabled).length : (mcpCount ?? 0),
      skillsCount: targetDetail ? targetDetail.skills.rows.filter((s) => s.enabled).length : (skillsCount ?? 0),
    };
  };

  function buildSnapshot(): MobileWorkspaceSnapshot {
    if (isMobileModeActive()) {
      syncSkinAndStatusBar(false);
    }
    const state = deps.getState();
    const nowMs = deps.now ? deps.now() : Date.now();
    const allProfiles: LeftRailProfile[] = deps.leftRailController.decorateRailProfiles(nowMs);
    const decoratedGroups = deps.leftRailController.decorateRailGroups(nowMs);
    const decoratedSessions = deps.leftRailController.decorateRailSessions(nowMs);

    const homeModel = buildMobileHomeModel({
      activeSessionId: state.activeSessionId,
      activeFocus: state.activeFocus,
      profiles: allProfiles,
      groups: decoratedGroups,
      sessions: decoratedSessions,
      projects: state.projects ?? [],
      folders: state.orgFolders ?? [],
      assignments: state.orgAssignments ?? {},
      doneRoomsMap: state.orgDoneRooms ?? {},
      containerCollapsed: state.orgContainerCollapsed ?? { done: true },
      hiddenProjectIds: state.orgPrefs?.hiddenProjectIds ?? [],
      showDoneSection: state.orgPrefs?.showDoneSection ?? true, showGatewayBadge: state.orgPrefs?.showGatewayBadge ?? false, showRowSubtitle: state.orgPrefs?.showRowSubtitle ?? true,
      doneLoading: state.doneLoading,
      doneError: state.doneError,
      profileName: state.profileName,
      searchQuery: state.sessionSearchQuery,
      gatewayCount: state.gatewayCount,
      collapsed,
      profilesPhase: state.profilesPhase,
      sessionsPhase: state.sessionsPhase,
      nowMs,
    });

    const focusedGw = state.activeFocus.gatewayId || state.activeGatewayId;
    const matchGw = (p: LeftRailProfile): boolean => !focusedGw || !p.gatewayId || p.gatewayId === focusedGw;
    const activeProfile =
      allProfiles.find((p) => matchGw(p) && p.name.toLowerCase() === (state.profileName || 'default').toLowerCase()) ||
      allProfiles.find((p) => p.name.toLowerCase() === (state.profileName || 'default').toLowerCase()) ||
      allProfiles.find((p) => p.isDefault);
    const inspectorBotProfile = resolveInspectorBotProfile(state);
    const inspectorMatched =
      allProfiles.find((p) => matchGw(p) && p.name.toLowerCase() === inspectorBotProfile.toLowerCase()) ||
      allProfiles.find((p) => p.name.toLowerCase() === inspectorBotProfile.toLowerCase());

    const draftModels = newChatOpen && newChatTargetKind === 'bot' ? newModels.snapshot() : undefined;
    const subagentStatus = deps.inspectorStatusBridge?.getSnapshot() ?? null;

    return {
      platform: state.platform,
      appVersion: state.appVersion,
      theme: state.theme,
      appearancePref,
      locale: state.lang,
      gatewayConnected: state.gatewayConnected,
      gatewayConnecting: state.gatewayConnecting,
      gatewayCount: state.gatewayCount,
      activeEntityGatewayOffline: Boolean(state.activeEntityGatewayOffline),
      connectionPhase: state.connectionPhase, connectionReconnectAttempt: state.connectionReconnectAttempt,
      connectionAuthError: state.connectionAuthError, connectionReason: state.connectionReason,
      ...(deps.getRelaySessionOverlay?.() ?? {}),
      homeModel,
      homeTab,
      allProfiles,
      groupAvatars: allProfiles,
      projects: state.projects ?? [],
      folders: state.orgFolders ?? [],
      showDoneSection: state.orgPrefs?.showDoneSection ?? true, showGatewayBadge: state.orgPrefs?.showGatewayBadge ?? false, showRowSubtitle: state.orgPrefs?.showRowSubtitle ?? true,
      doneLoading: state.doneLoading,
      doneError: state.doneError,
      activePane,
      searchOpen,
      searchQuery: state.sessionSearchQuery,
      newChatOpen,
      newChatStep,
      newChatTargetKind,
      newChatTargetBot,
      newChatGroupMembers,
      newChatGroupName,
      newChatProjectId: selectedNewChatProject(),
      newChatGatewayId,
      gateways: gatewayOptions(state),
      newChatStats: resolveNewChatStats(state),
      settingsOpen: state.isSettingsOpen,
      settingsSubpage,
      botSubpage,
      settingsSnapshot: deps.getSettingsSnapshot(),
      activeFocus: state.activeFocus,
      activeSessionId: state.activeSessionId,
      activeBotName: state.profileName || 'default',
      activeBotDisplayName: activeProfile?.displayName || state.profileName || 'default',
      inspectorBotProfile,
      inspectorBotLabel: inspectorMatched?.displayName || inspectorBotProfile,
      isStreaming: state.isStreaming,
      messagesCount: state.messages.length,
      selectedModel: draftModels?.selectedModel ?? state.selectedModel,
      currentProvider: draftModels?.currentProvider ?? state.currentProvider,
      reasoningLevel: draftModels?.reasoningLevel ?? state.reasoningLevel,
      approvalMode: state.approvalMode,
      interactivePrompts: deps.interactivePromptService?.getActivePromptsForCurrentFocus() ?? [],
      activeInteractivePromptKey: deps.interactivePromptService?.getActivePromptKeyForCurrentFocus() ?? null,
      interactiveDockCollapsed: deps.interactivePromptService?.isCollapsedForCurrentFocus() ?? false,
      backgroundWaitingSummaries: deps.interactivePromptService?.getBackgroundWaitingSummaries() ?? [],
      availableModels: draftModels?.availableModels ?? state.availableModels,
      modelDetails: draftModels?.modelDetails ?? buildMobileSnapshotModelDetails(state),
      favoriteModels: state.favoriteModels,
      recentModels: state.recentModels,
      attachments: state.attachments,
      dockNotice: state.dockNotice,
      inspectorTab,
      inspectorSubagentOpen: Boolean(activePane === 'inspector' && inspectorTab === 'subagents' && state.activeFocus.type !== 'group' && subagentStatus?.rightPodMode.kind === 'subagent' && subagentStatus.selectedSubagent),
      subagentStatus,
      inspectorReaderOpen,
      inspectorReaderItem: (() => {
        if (!inspectorReaderItem?.filePath) return inspectorReaderItem;
        const normTarget = inspectorReaderItem.filePath.replace(/\\/g, '/');
        const focusedGw = state.activeFocus?.gatewayId || state.activeGatewayId || '';
        const expectedTabKey = state.activeFileTabKey || buildOpenFileTabKey(focusedGw, inspectorReaderItem.filePath);
        const matched =
          state.openFiles.find((f) => f.tabKey === expectedTabKey) ??
          state.openFiles.find(
            (f) =>
              (!focusedGw || (state.gatewayCount ?? 1) < 2 || !f.origin?.gatewayId || f.origin.gatewayId === focusedGw) &&
              (f.path === inspectorReaderItem!.filePath || f.path.replace(/\\/g, '/') === normTarget),
          );
        if (!matched) return inspectorReaderItem;
        if (matched.preview === inspectorReaderItem.preview && matched.content === inspectorReaderItem.content) {
          return inspectorReaderItem;
        }
        return {
          ...inspectorReaderItem,
          content: matched.isLoading ? inspectorReaderItem.content : matched.content,
          preview: matched.preview,
        };
      })(),
      artifacts: buildArtifactsList(state),
      gitDiffs: state.gitDiffs,
      openFiles: state.openFiles,
      mediaLightbox,
      fileTreeState: state.fileTreeState,
      fileTreeExpandedPaths: Array.from(state.fileTreeExpandedPaths),
      fileTreeFilterQuery: state.fileTreeFilterQuery,
      activeFilePath: state.activeFilePath,
      workspaceRoot:
        resolveActiveWorkspaceCwd(state) ||
        (state.fileTreeState?.status === 'ready' ? state.fileTreeState.rootPath : '') ||
        undefined,
      workspaceRootName:
        extractPathBasename(
          resolveActiveWorkspaceCwd(state) ||
            (state.fileTreeState?.status === 'ready' ? state.fileTreeState.rootPath : '') ||
            '',
        ) || undefined,
      memories: state.memories,
      learningState: state.learningState,
      learningDetail: state.learningDetail,
      groupMembers: resolveInspectorGroupMembers(state),
      subagentSheet,
      actionSheet,
      rollbackBanner:
        state.rollbackArmed && state.rollbackArmed.sessionId === state.activeSessionId
          ? {
              removedCount: state.rollbackArmed.removedCount,
              anchorLabel: state.rollbackArmed.anchorLabel,
            }
          : null,
      stageComposerDraft,
      slashItems: state.slashItems, slashPopperOpen: state.slashPopperOpen,
      mentionItems: state.mentionItems, mentionPopperOpen: state.mentionPopperOpen,
      composerBadges: state.composerBadges,
      sideAgentCapsules: state.sideAgentCapsules.map((c) => ({
        id: c.id,
        kind: c.kind,
        profile: c.profile,
        question: c.question,
        answer: c.answer,
        status: c.status,
      })),
      ...(deps.automationBridge ? { automationSnapshot: deps.automationBridge.getSnapshot() } : {}), ...(deps.kanbanBridge ? { kanbanSnapshot: deps.kanbanBridge.getSnapshot() } : {}),
    };
  }
  const ensureBotHubData = (): void => {
    const shouldRetryList = deps.getState().botManagementStatus?.status === 'list_error';
    deps.ensureSettingsSectionData('agents', shouldRetryList);
  };

  const ensureInspectorTabData = (tab: MobileInspectorTab): void => {
    const state = deps.getState();
    if (tab === 'files') void deps.loadFileTree?.(false);
    else if (tab === 'subagents' && state.activeFocus.type === 'group' && state.activeFocus.roomId) void deps.inspectorStatusBridge?.refreshGroupActivity(state.activeFocus.roomId, state.activeFocus.gatewayId);
  };

  const resolveActiveLearningProfile = (explicitProfile?: string): string => {
    const trimmed = explicitProfile?.trim();
    if (trimmed) return trimmed;
    const state = deps.getState();
    return botSubpage === 'memory'
      ? resolveBotHubTargetProfile(state)
      : resolveInspectorBotProfile(state);
  };

  const baseSettingsActions = deps.createSettingsActions();
  const composerCompletion = createMobileComposerCompletionHandlers({ getState: deps.getState, render: deps.render, requestSlashCompletion: deps.requestSlashCompletion, requestPathCompletion: deps.requestPathCompletion, cancelPendingCompletions: deps.cancelPendingCompletions });

  const actions: MobileWorkspaceActions = {
    onSelectPane: (pane) => {
      const prevPane = activePane; activePane = pane; inspectorReaderOpen = false; openFileGen += 1;
      if (pane === 'inspector') {
        if (prevPane !== 'inspector') { inspectorTab = 'subagents'; deps.inspectorStatusBridge?.closeSubagentDetail(); }
        ensureInspectorTabData(inspectorTab);
      } else {
        if (prevPane === 'inspector') deps.inspectorStatusBridge?.closeSubagentDetail();
        if (pane === 'stage' && prevPane !== 'stage') deps.onEnterStage?.();
      }
      deps.render();
    },
    onSelectHomeTab: (tab) => {
      homeTab = tab;
      botSubpage = null;
      if (tab === 'bots') { searchOpen = false; ensureBotHubData(); }
      else if (tab === 'automation') { searchOpen = false; deps.automationBridge?.ensureLoaded(); } else if (tab === 'kanban') { searchOpen = false; deps.kanbanBridge?.ensureLoaded(); }
      deps.render();
    },
    ...(deps.automationBridge ? {
      automationActions: deps.automationBridge.getActions(),
      onOpenBotAutomation: (botName: string, gatewayId?: string) => {
        if (gatewayId) deps.automationBridge?.getActions().onSelectGateway?.(gatewayId);
        deps.automationBridge?.setProfileFilter(botName); homeTab = 'automation'; botSubpage = null; searchOpen = false; deps.automationBridge?.ensureLoaded(); deps.render(); },
    } : {}), ...(deps.kanbanBridge ? { kanbanActions: deps.kanbanBridge.getActions() } : {}),
    onSelectBotSubpage: (subpage) => {
      botSubpage = subpage;
      if (subpage !== null) {
        ensureBotHubData();
      }
      if (subpage === 'memory') {
        const gwId = deps.getState().settingsGatewayId || undefined;
        void deps.loadLearningGraph?.({
          profile: resolveBotHubTargetProfile(deps.getState()),
          ...(gwId ? { gatewayId: gwId } : {}),
          force: false,
        });
      }
      deps.render();
    },
    onOpenSettingsSubpage: (subpage) => {
      const state = deps.getState();
      state.isSettingsOpen = true;
      settingsSubpage = subpage;
      if (subpage === 'providers' || subpage === 'projects' || subpage === 'gateway') {
        if (subpage === 'gateway') state.settingsSection = 'gateway';
        deps.ensureSettingsSectionData(subpage);
      } else {
        deps.ensureSettingsSectionData(state.settingsSection);
      }
      deps.render();
    },
    onSelectBot: (botName, gatewayId) => {
      stageComposerDraft = null; composerCompletion.clearOnSend(); activePane = 'stage';
      void deps.openBotChat(botName, gatewayId);
      deps.render();
    },
    onSelectGroup: (roomId, gatewayId) => {
      stageComposerDraft = null; composerCompletion.clearOnSend(); activePane = 'stage';
      void deps.openGroupRoom(roomId, gatewayId);
      deps.render();
    },
    onSelectSession: (sessionId, botName, gatewayId) => {
      stageComposerDraft = null; composerCompletion.clearOnSend(); activePane = 'stage';
      void deps.selectSession(sessionId, { botName, gatewayId });
      deps.render();
    },
    onToggleSection: (section) => {
      collapsed = { ...collapsed, [section]: !collapsed[section] };
      writeStorage(deps.storage, MOBILE_SECTIONS_STORAGE_KEY, JSON.stringify(collapsed));
      deps.render();
    },
    onToggleContainer: (containerId) => {
      deps.onToggleContainer?.(containerId);
    },
    onToggleDoneSection: () => {
      deps.onToggleContainer?.('done');
    },
    onRetryDoneSection: () => {
      deps.onRetryDoneSection?.();
    },
    onOpenSearch: () => {
      searchOpen = true;
      deps.render();
    },
    onCloseSearch: () => {
      searchOpen = false;
      deps.getState().sessionSearchQuery = '';
      deps.render();
    },
    onSearchChange: (query) => {
      deps.getState().sessionSearchQuery = query;
      deps.onSearchQueryChanged?.(query);
      deps.render();
    },
    onOpenActionSheet: (sheet) => {
      actionSheet = sheet;
      deps.render();
    },
    onCloseActionSheet: () => {
      actionSheet = null;
      deps.render();
    },
    onActionOpen: (sheet) => {
      actionSheet = null;
      if (sheet.kind === 'bot') {
        stageComposerDraft = null; composerCompletion.clearOnSend(); activePane = 'stage';
        void deps.openBotChat(sheet.id, sheet.gatewayId);
      } else if (sheet.kind === 'group') {
        stageComposerDraft = null; composerCompletion.clearOnSend(); activePane = 'stage';
        void deps.openGroupRoom(sheet.id, sheet.gatewayId);
      } else if (sheet.kind !== 'folder') {
        stageComposerDraft = null; composerCompletion.clearOnSend(); activePane = 'stage';
        const curState = deps.getState();
        const targetProfile = sheet.botName ? normalizeOrgProfileName(sheet.botName) : null;
        const matchGw = (s: { gatewayId?: string }) =>
          !sheet.gatewayId || !s.gatewayId || s.gatewayId === sheet.gatewayId;
        const matchSess = (s: { id: string; botName?: string; gatewayId?: string }) =>
          s.id === sheet.id &&
          (!targetProfile || normalizeOrgProfileName(s.botName) === targetProfile) &&
          matchGw(s);
        const targetSess =
          curState.sessions.find(matchSess) ||
          (curState.archivedSessions || []).find(matchSess) ||
          curState.sessions.find((s) => s.id === sheet.id && matchGw(s)) ||
          (curState.archivedSessions || []).find((s) => s.id === sheet.id && matchGw(s));
        const resolvedBot = sheet.botName || targetSess?.botName;
        const resolvedGw = sheet.gatewayId || targetSess?.gatewayId;
        const opts =
          resolvedBot || resolvedGw
            ? { ...(resolvedBot ? { botName: resolvedBot } : {}), ...(resolvedGw ? { gatewayId: resolvedGw } : {}) }
            : undefined;
        void deps.selectSession(sheet.id, opts);
      }
      deps.render();
    },
    onActionRename: (sheet, nextTitle) => {
      if (sheet.isProtected) return;
      if (sheet.kind === 'group') {
        void deps.confirmGroupRename(sheet.id, nextTitle, sheet.gatewayId);
      } else if (sheet.kind === 'session') {
        void deps.renameSession(sheet.id, sheet.title, nextTitle, sheet.gatewayId);
      }
    },
    onActionPin: (sheet) => {
      if (sheet.isProtected) return;
      if (sheet.kind === 'session') {
        void deps.pinSession(sheet.id, sheet.gatewayId);
      }
    },
    onActionArchive: (sheet) => {
      if (sheet.isProtected) return;
      if (sheet.kind === 'session') {
        void deps.archiveSession(sheet.id, sheet.botName, sheet.gatewayId);
      }
    },
    onActionMarkDone: (sheet) => {
      if (sheet.isProtected || (sheet.kind !== 'session' && sheet.kind !== 'group')) return;
      if (deps.markDoneConfirmed) {
        void deps.markDoneConfirmed(sheet.kind, sheet.id, sheet.botName, sheet.gatewayId);
      } else if (sheet.kind === 'session') {
        void deps.archiveSession(sheet.id, sheet.botName, sheet.gatewayId);
      }
    },
    onActionRestoreDone: (sheet) => {
      if (sheet.isProtected || (sheet.kind !== 'session' && sheet.kind !== 'group')) return;
      if (deps.restoreDone) {
        void deps.restoreDone(sheet.kind, sheet.id, sheet.botName, sheet.gatewayId);
      } else if (sheet.kind === 'session') {
        void deps.archiveSession(sheet.id, sheet.botName, sheet.gatewayId);
      }
    },
    onActionMoveToFolder: (sheet, containerId) => {
      if (sheet.isProtected || (sheet.kind !== 'session' && sheet.kind !== 'group')) return;
      void deps.moveEntityToFolder?.(sheet.kind, sheet.id, containerId, sheet.botName, sheet.gatewayId);
    },
    onActionCreateFolder: (name, moveTarget) => {
      const target =
        moveTarget && !moveTarget.isProtected && (moveTarget.kind === 'session' || moveTarget.kind === 'group')
          ? {
              kind: moveTarget.kind,
              id: moveTarget.id,
              profile: moveTarget.botName,
              ...(moveTarget.gatewayId ? { gatewayId: moveTarget.gatewayId } : {}),
            }
          : null;
      void deps.createFolder?.(name, target);
    },
    onActionRenameFolder: (folderId, nextName) => {
      void deps.renameFolder?.(folderId, nextName);
    },
    onActionDeleteFolder: (folderId) => {
      void deps.deleteFolder?.(folderId);
    },
    onActionDelete: (sheet) => {
      // 三态物理保护：Bot 终身主工位严禁触发删除
      if (sheet.isProtected) return;
      if (sheet.kind === 'session') {
        void deps.deleteSession(sheet.id, sheet.gatewayId, sheet.botName);
      }
    },
    onActionDisband: (sheet) => {
      if (sheet.isProtected) return;
      if (sheet.kind === 'group') {
        const currentFocus = deps.getState().activeFocus;
        const shouldLeaveToHome = (activePane === 'stage' || activePane === 'inspector')
          && currentFocus.type === 'group' && currentFocus.roomId === sheet.id
          && (!sheet.gatewayId || !currentFocus.gatewayId || currentFocus.gatewayId === sheet.gatewayId);
        const promise = deps.disbandGroupRoom(sheet.id, sheet.gatewayId);
        void Promise.resolve(promise).then(() => {
          if (shouldLeaveToHome) {
            activePane = 'home';
          }
          deps.render();
        }).catch((err: unknown) => {
          const errorMessage = err instanceof Error ? err.message : String(err);
          deps.getState().dockNotice = t('ctx.disbandGroupFailed', { error: errorMessage });
          deps.render();
        });
      }
    },
    onOpenNewChat: () => {
      const state = deps.getState();
      const gatewayOpts = gatewayOptions(state);
      newChatGatewayId = resolveInitialGatewayId(gatewayOpts, state.activeFocus?.gatewayId || state.activeGatewayId);
      const railProfiles = deps.leftRailController.decorateRailProfiles(deps.now ? deps.now() : Date.now());
      const scopedProfiles = filterProfilesForGateway(railProfiles, gatewayOpts.length >= 2 ? newChatGatewayId : undefined);
      newChatOpen = true;
      newChatStep = 'compose';
      newChatTargetKind = 'bot';
      newChatTargetBot = resolveDefaultBotName(scopedProfiles, state.profileName);
      newModels.target(newChatTargetBot, newChatGatewayId);
      newChatGroupMembers = [];
      newChatGroupName = '';
      newChatProjectId = undefined;
      if (state.gatewayConnected) deps.ensureSettingsSectionData('extensions');
      deps.render();
    },
    onCloseNewChat: () => {
      newModels.reset();
      newChatOpen = false;
      newChatStep = 'compose';
      newChatProjectId = undefined;
      newChatGatewayId = '';
      deps.render();
    },
    onSelectNewChatGateway: (gatewayId) => {
      const state = deps.getState();
      newChatGatewayId = gatewayId;
      const railProfiles = deps.leftRailController.decorateRailProfiles(deps.now ? deps.now() : Date.now());
      const scopedProfiles = filterProfilesForGateway(railProfiles, gatewayId || undefined);
      newChatTargetBot = resolveDefaultBotName(scopedProfiles, newChatTargetBot);
      newModels.target(newChatTargetBot, newChatGatewayId);
      const validMembers = new Set(scopedProfiles.map((p) => p.name.toLowerCase()));
      newChatGroupMembers = newChatGroupMembers.filter((name) => validMembers.has(name.toLowerCase()));
      if (
        newChatProjectId &&
        !(state.projects ?? []).some(
          (p) => p.id === newChatProjectId && (!gatewayId || !p.gatewayId || p.gatewayId === gatewayId),
        )
      ) {
        newChatProjectId = undefined;
      }
      deps.render();
    },
    onSetNewChatStep: (step) => {
      newChatStep = step;
      if (step === 'group-members' && newChatGroupMembers.length >= 2) {
        newChatTargetKind = 'group';
      }
      deps.render();
    },
    onSelectNewChatBot: (botName, gatewayId) => {
      newChatTargetKind = 'bot';
      newChatTargetBot = botName || 'default';
      if (gatewayId !== undefined && gatewayId !== newChatGatewayId) {
        newChatGatewayId = gatewayId;
        newChatProjectId = undefined;
        // 成员只存名称，切换网关后不能把同名 Agent 当成原来的成员。
        newChatGroupMembers = [];
      }
      newModels.target(newChatTargetBot, newChatGatewayId);
      deps.render();
    },
    onSetNewChatGroupMembers: (members, gatewayId) => {
      newChatGroupMembers = members;
      if (gatewayId && gatewayId !== newChatGatewayId) { newChatGatewayId = gatewayId; newChatProjectId = undefined; }
      if (members.length >= 2) {
        newModels.reset();
        newChatTargetKind = 'group';
      } else {
        newChatTargetKind = 'bot';
        newChatTargetBot = members[0] || newChatTargetBot;
        newModels.target(newChatTargetBot, newChatGatewayId);
      }
      deps.render();
    },
    onSetNewChatGroupName: (name) => {
      newChatGroupName = name;
      deps.render();
    },
    onRefreshNewChatProjects: deps.fetchProjects,
    onSelectNewChatProject: (projectId) => {
      newChatProjectId = projectId || undefined;
      deps.render();
    },
    onSubmitNewChatMessage: (text) => {
      const trimmed = text.trim();
      if (!trimmed && deps.getState().attachments.length === 0) return;
      const targetKind = newChatTargetKind;
      const choice = newModels.take();
      const targetBot = newChatTargetBot;
      const targetProjectId = selectedNewChatProject();
      const targetGatewayId = newChatGatewayId || undefined;
      const members = [...newChatGroupMembers];
      const title = newChatGroupName.trim() || t('mobile.newChat.groupDefaultName');

      newChatOpen = false;
      newChatStep = 'compose';
      newChatProjectId = undefined;
      newChatGatewayId = '';
      stageComposerDraft = null;
      activePane = 'stage';
      deps.render();

      void (async () => {
        try {
          if (targetKind === 'group' && members.length >= 2) {
            const created = await deps.createGroupRoom(title, members, targetGatewayId);
            const roomId = created?.room?.room_id || created?.room_id;
            await deps.fetchGroupRooms();
            if (roomId) {
              if (targetProjectId) {
                await deps.assignNewEntityContainer?.('group', roomId, { projectId: targetProjectId });
              }
              await deps.openGroupRoom(roomId, targetGatewayId);
              if (trimmed || deps.getState().attachments.length > 0) {
                await deps.sendGroupMessage(roomId, trimmed);
              }
            }
            return;
          }
          const createdSessionId = await deps.createNewSession({
            profile: targetBot,
            projectId: targetProjectId,
            ...(targetGatewayId ? { gatewayId: targetGatewayId } : {}),
          });
          if (createdSessionId) await sendNewChatMessage(deps, choice, createdSessionId, targetBot, targetGatewayId, trimmed, refillStageComposer);
        } catch (err) {
          // gate-degrade: 新建会话或群聊异步创建/首句发送失败时记录告警，防止未捕获 Promise 拒绝
          console.warn('[MobileShell] submit new chat failed:', err);
        }
      })();
    },
    onSendMessage: (text) => {
      stageComposerDraft = null;
      composerCompletion.clearOnSend();
      void deps.routeSend(text);
    },
    onComposerDraftChange: composerCompletion.onComposerDraftChange, onSelectComposerSlashItem: composerCompletion.onSelectComposerSlashItem,
    onSelectComposerMentionItem: composerCompletion.onSelectComposerMentionItem, onRemoveComposerBadge: composerCompletion.onRemoveComposerBadge,
    onDismissComposerPoppers: composerCompletion.onDismissComposerPoppers,
    onInterruptTurn: () => {
      void deps.interruptTurn();
    },
    onCancelRollback: () => {
      stageComposerDraft = null;
      deps.onCancelRollback?.();
    },
    onSelectModel: (model, provider) => {
      if (!newChatOpen) void deps.switchModel(model, provider);
      else if (newChatTargetKind === 'bot') newModels.select(model, provider);
    },
    onToggleFavoriteModel: (modelId) => {
      toggleMobileFavoriteModel(deps.getState(), modelId);
      deps.render();
    },
    onSelectReasoning: (level) => { if (newChatOpen) newModels.reasoning(level); else void deps.switchReasoning?.(level); },
    onSelectApprovalMode: (mode) => { void deps.switchApproval?.(mode); },
    onReplyInteractive: async (prompt, payload) => {
      if (deps.interactivePromptService) {
        return await deps.interactivePromptService.submitReply(prompt, payload);
      }
      return false;
    },
    onLockClarifyAnswer: async (prompt, questionId, answer) => {
      if (deps.interactivePromptService) {
        await deps.interactivePromptService.lockClarifyAnswer(prompt, questionId, answer);
      }
    },
    onOpenInteractiveExternalUrl: (url) => {
      deps.openInteractiveExternalUrl?.(url);
    },
    onWakeConnection: async (prompt) => {
      if (deps.interactivePromptService) {
        await deps.interactivePromptService.wakeConnection(prompt);
      }
    },
    onToggleInteractiveDockCollapsed: (collapsed) => {
      deps.interactivePromptService?.setCollapsedForCurrentFocus(collapsed);
    },
    onSelectInteractivePrompt: (canonicalKey) => {
      deps.interactivePromptService?.setActivePromptKeyForCurrentFocus(canonicalKey);
    },
    onSelectWaitingSummary: (summary) => {
      deps.inspectorStatusBridge?.closeSubagentDetail();
      stageComposerDraft = null; composerCompletion.clearOnSend(); activePane = 'stage';
      deps.onSelectWaitingSummary?.(summary);
      deps.render();
    },
    onRefreshModels: () => { void (newChatOpen ? newModels.refresh() : deps.fetchModelOptions?.()); },
    onOpenAttachmentPicker: () => {
      if (deps.openAttachmentPicker) {
        deps.openAttachmentPicker();
        return;
      }
      openBrowserAttachmentPicker((picked) => {
        void deps.onFilesPicked?.(picked);
      });
    },
    onRemoveAttachment: (id) => {
      const state = deps.getState();
      state.attachments = state.attachments.filter((a) => a.id !== id);
      deps.render();
    },
    onOpenSubagentSheet: (sheet) => {
      subagentSheet = sheet;
      deps.render();
    },
    onCloseSubagentSheet: () => {
      subagentSheet = null;
      deps.render();
    },
    onStageReady: () => {
      deps.onStageReady?.();
      deps.syncReactMessageList?.(true);
      deps.syncAgentPresenceHost?.();
      deps.syncAgentPresence?.();
    },
    onSelectInspectorTab: (tab) => {
      openFileGen += 1; inspectorTab = tab; inspectorReaderOpen = false;
      if (tab !== 'subagents') deps.inspectorStatusBridge?.closeSubagentDetail();
      ensureInspectorTabData(tab); deps.render();
    },
    onOpenInspectorSubagent: (subagentId) => { openFileGen += 1; deps.inspectorStatusBridge?.openSubagent(subagentId); deps.render(); },
    onCloseInspectorSubagent: () => { openFileGen += 1; deps.inspectorStatusBridge?.closeSubagentDetail(); deps.render(); },
    onInterruptInspectorSubagent: (subagentId) => { deps.inspectorStatusBridge?.interruptSubagent(subagentId); },
    onSteerInspectorSubagent: (subagentId, instruction) => deps.inspectorStatusBridge?.steerSubagent(subagentId, instruction),
    onCopyInspectorSubagentText: (text) => (deps.inspectorStatusBridge ? deps.inspectorStatusBridge.copyText(text) : deps.copyText(text)),
    onQuoteSubagentToMain: (text) => {
      const liveDraft = typeof document !== 'undefined' ? (document.getElementById('mobile-stage-prompt-input') as HTMLTextAreaElement | null)?.value : undefined;
      const nextDraft = formatQuotedComposerDraft(liveDraft ?? stageComposerDraft?.text ?? '', text);
      if (!nextDraft) return;
      deps.inspectorStatusBridge?.closeSubagentDetail(); refillStageComposer(nextDraft);
    },
    onOpenSubagentFile: (filePath) => {
      const clean = (filePath || '').trim(); if (!clean) return;
      if (isImageExtension(clean)) { const title = extractPathBasename(clean) || clean; openMediaLightbox([{ id: `mobile-img-${clean}`, src: clean, path: clean, name: title, alt: title }], 0); return; }
      void loadAndOpenReader(clean, { switchToInspector: false, allowArtifactsTab: false, allowSubagentsTab: true });
    },
    onOpenInspectorItem: (item) => {
      openFileGen += 1;
      inspectorReaderItem = item;
      inspectorReaderOpen = true;
      deps.render();
    },
    onCloseInspectorReader: () => {
      openFileGen += 1;
      inspectorReaderOpen = false;
      deps.render();
    },
    onCopyInspectorText: (text) => {
      void deps.copyText(text);
    },
    onLoadFileTree: (force) => {
      void deps.loadFileTree?.(force);
    },
    onToggleFileTreeDir: (dirPath) => {
      void deps.toggleFileTreeDir?.(dirPath);
    },
    onFilterFileTree: (query) => {
      deps.setFileTreeFilter?.(query);
    },
    onOpenWorkspaceFile: (filePath) => {
      void loadAndOpenReader(filePath, { switchToInspector: false, allowArtifactsTab: false });
    },
    onOpenArtifactFile: (filePath, previewUrl) => {
      void openFileInReader(filePath, previewUrl);
    },
    onDownloadInspectorFile: () => {
      if (!inspectorReaderItem?.filePath) return;
      const state = deps.getState();
      const focusedGw = state.activeFocus?.gatewayId || state.activeGatewayId || '';
      const tabKey = buildOpenFileTabKey(focusedGw, inspectorReaderItem.filePath);
      const matched = state.openFiles.find((f) => f.tabKey === tabKey);
      void deps.downloadFile?.(matched?.tabKey || inspectorReaderItem.filePath);
    },
    onShareInspectorFile: deps.shareFile
      ? () => {
          const targetPath = inspectorReaderItem?.filePath;
          if (!targetPath) return;
          const state = deps.getState();
          const focusedGw = state.activeFocus?.gatewayId || state.activeGatewayId || '';
          const matched = state.openFiles.find((f) => f.tabKey === buildOpenFileTabKey(focusedGw, targetPath));
          void deps.shareFile?.(matched?.tabKey || targetPath);
        }
      : undefined,
    onDownloadArtifacts: deps.downloadBatch
      ? (items) => {
          void deps.downloadBatch?.(items.map((a) => ({ path: a.path, src: a.previewUrl || a.path, name: a.name })));
        }
      : undefined,
    onShareArtifacts: deps.shareItems
      ? (items) => {
          void deps.shareItems?.(items.map((a) => ({ path: a.path, src: a.previewUrl || a.path, name: a.name })));
        }
      : undefined,
    onOpenMediaLightbox: (items, initialIndex) => {
      openMediaLightbox(items, initialIndex);
    },
    onCloseMediaLightbox: () => {
      closeMediaLightbox();
    },
    onDownloadMediaItem: (item) => {
      if (deps.downloadMediaItem) {
        void deps.downloadMediaItem(item);
        return;
      }
      const target = item.path || item.src;
      if (!target) return;
      const state = deps.getState();
      const focusedGw = state.activeFocus?.gatewayId || state.activeGatewayId || '';
      const tabKey = buildOpenFileTabKey(focusedGw, target);
      const matched = state.openFiles.find((f) => f.tabKey === tabKey);
      void deps.downloadFile?.(matched?.tabKey || target);
    },
    onShareMediaItem: deps.shareItems ? (item) => { void deps.shareItems?.([item]); } : undefined,
    resolveMediaUrl: deps.resolveMediaUrl,
    onEnsureLearning: (profile) => {
      void deps.loadLearningGraph?.({ profile: resolveActiveLearningProfile(profile), force: false });
    },
    onRefreshLearning: (profile) => {
      void deps.loadLearningGraph?.({ profile: resolveActiveLearningProfile(profile), force: true });
    },
    onLoadLearningDetail: (id, profile) => {
      void deps.loadLearningDetail?.(id, resolveActiveLearningProfile(profile));
    },
    onEditLearningNode: deps.editLearningNode
      ? (id, content, profile) => deps.editLearningNode!(id, content, resolveActiveLearningProfile(profile))
      : undefined,
    onDeleteLearningNode: deps.deleteLearningNode
      ? (id, profile) => deps.deleteLearningNode!(id, resolveActiveLearningProfile(profile))
      : undefined,
    onHapticSelection: () => {
      if (deps.triggerHapticSelection) {
        deps.triggerHapticSelection();
        return;
      }
      if (typeof window !== 'undefined' && window.hermesMobile?.hapticSelection) {
        void window.hermesMobile.hapticSelection();
      }
    },
    onOpenSettings: () => {
      const state = deps.getState();
      state.isSettingsOpen = true;
      settingsSubpage = null;
      deps.ensureSettingsSectionData(state.settingsSection);
      if (state.gatewayConnected) {
        deps.ensureSettingsSectionData('providers');
      }
      deps.render();
    },
    onCloseSettings: () => {
      const state = deps.getState();
      state.isSettingsOpen = false;
      settingsSubpage = null;
      if (homeTab === 'bots' && state.gatewayConnected) {
        ensureBotHubData();
      }
      deps.render();
    },
    onSelectSettingsSubpage: (subpage) => {
      settingsSubpage = subpage;
      if (subpage === 'providers' || subpage === 'projects' || subpage === 'gateway' || subpage === 'cloud') {
        deps.ensureSettingsSectionData(subpage);
      }
      deps.render();
    },
    onSetConversationOrgPrefs: (patch) => {
      deps.setOrgPrefs?.(patch);
    },
    onSetAppearancePreference: (pref) => {
      appearancePref = pref;
      writeStorage(deps.storage, MOBILE_APPEARANCE_STORAGE_KEY, pref);
      syncSkinAndStatusBar(true);
      deps.render();
    },
    onRetryConnect: deps.onRetryConnect,
    settingsActions: {
      ...baseSettingsActions,
      onSelectSettingsGateway: (gatewayId) => {
        baseSettingsActions.onSelectSettingsGateway?.(gatewayId);
        const state = deps.getState();
        if (state.isSettingsOpen && (settingsSubpage === 'projects' || settingsSubpage === 'providers')) {
          deps.ensureSettingsSectionData(settingsSubpage, true);
        }
        if (homeTab === 'bots') {
          ensureBotHubData();
        }
        deps.render();
      },
      onSelectBotSettle: (botId, gatewayId) => {
        baseSettingsActions.onSelectBotSettle?.(botId, gatewayId);
        if (botSubpage === 'memory') {
          const gwId = deps.getState().settingsGatewayId || undefined;
          void deps.loadLearningGraph?.({ profile: botId, ...(gwId ? { gatewayId: gwId } : {}), force: false });
        }
      },
    },
  };

  async function loadAndOpenReader(
    filePath: string,
    opts: { switchToInspector: boolean; allowArtifactsTab: boolean; allowSubagentsTab?: boolean },
  ): Promise<void> {
    const cleanPath = (filePath || '').trim();
    if (!cleanPath) return;
    const expectedGen = ++openFileGen;
    const initialState = deps.getState();
    const initialNorm = cleanPath.replace(/\\/g, '/');
    const focusedGw = initialState.activeFocus?.gatewayId || initialState.activeGatewayId || '';
    const expectedTabKey = buildOpenFileTabKey(focusedGw, cleanPath);
    const findTargetFile = (files: AppState['openFiles']) =>
      files.find((f) => f.tabKey === expectedTabKey) ??
      files.find(
        (f) =>
          (!focusedGw || (initialState.gatewayCount ?? 1) < 2 || !f.origin?.gatewayId || f.origin.gatewayId === focusedGw) &&
          (f.path === cleanPath || f.path.replace(/\\/g, '/') === initialNorm),
      );
    const cachedReady = (() => {
      const f = findTargetFile(initialState.openFiles);
      return f &&
        !f.isLoading &&
        f.source !== 'fallback' &&
        (Boolean(f.content) || Boolean(f.isBinary) || Boolean(f.isTooLarge))
        ? f
        : undefined;
    })();
    if (opts.switchToInspector) {
      activePane = 'inspector';
      if (inspectorTab !== 'artifacts' && inspectorTab !== 'files') {
        if (inspectorTab === 'subagents') deps.inspectorStatusBridge?.closeSubagentDetail();
        inspectorTab = 'files';
      }
    }
    const tabAllowedBeforeAwait =
      inspectorTab === 'files' || (opts.allowArtifactsTab && inspectorTab === 'artifacts') || (opts.allowSubagentsTab && inspectorTab === 'subagents');
    if (activePane !== 'inspector' || !tabAllowedBeforeAwait) {
      return;
    }
    const title = extractPathBasename(cleanPath);
    inspectorReaderItem = cachedReady
      ? {
          kind: inspectorTab === 'artifacts' ? 'artifacts' : 'files',
          title: extractPathBasename(cachedReady.path),
          subtitle:
            typeof cachedReady.byteSize === 'number'
              ? formatFileSize(cachedReady.byteSize)
              : cachedReady.path,
          content: cachedReady.content,
          filePath: cachedReady.path,
          isImage: isImageExtension(cachedReady.path),
          isVideo: cachedReady.isVideo ?? isVideoExtension(cachedReady.path),
          isBinary: cachedReady.isBinary,
          isTooLarge: cachedReady.isTooLarge,
          isLoading: false,
          byteSize: cachedReady.byteSize,
          canDownload: true,
          preview: cachedReady.preview,
        }
      : {
          kind: inspectorTab === 'artifacts' ? 'artifacts' : 'files',
          title,
          subtitle: cleanPath,
          content: '',
          filePath: cleanPath,
          isImage: isImageExtension(cleanPath),
          isVideo: isVideoExtension(cleanPath),
          isLoading: true,
          canDownload: true,
        };
    inspectorReaderOpen = true;
    deps.render();

    let openFailed = false;
    try {
      await deps.openWorkspaceFile?.(cleanPath);
    } catch (err) {
      openFailed = true;
      console.warn('[MobileShellCoordinator] openWorkspaceFile failed:', err);
    }
    const tabAllowed = inspectorTab === 'files' || (opts.allowArtifactsTab && inspectorTab === 'artifacts') || (opts.allowSubagentsTab && inspectorTab === 'subagents');
    // 规则: 若异步加载期间离开了检查舱、切换了非授权 Tab 或发起更新的文件请求，丢弃过期结果
    if (expectedGen !== openFileGen || activePane !== 'inspector' || !tabAllowed) {
      return;
    }
    const state = deps.getState();
    const target = findTargetFile(state.openFiles);
    if (target) {
      const targetTitle = extractPathBasename(target.path);
      inspectorReaderItem = {
        kind: inspectorTab === 'artifacts' ? 'artifacts' : 'files',
        title: targetTitle,
        subtitle: typeof target.byteSize === 'number' ? formatFileSize(target.byteSize) : target.path,
        content: target.content,
        filePath: target.path,
        isImage: isImageExtension(target.path),
        isVideo: target.isVideo ?? isVideoExtension(target.path),
        isBinary: target.isBinary,
        isTooLarge: target.isTooLarge,
        isLoading: target.isLoading,
        byteSize: target.byteSize,
        canDownload: true,
        preview: target.preview,
      };
      inspectorReaderOpen = true;
      deps.render();
    } else if (openFailed) {
      const isVideoTarget = isVideoExtension(cleanPath);
      inspectorReaderItem = {
        kind: inspectorTab === 'artifacts' ? 'artifacts' : 'files',
        title,
        subtitle: cleanPath,
        content: isVideoTarget ? '' : `// ${cleanPath}\n\n${t('inspector.remoteNotice')}`,
        filePath: cleanPath,
        isImage: isImageExtension(cleanPath),
        isVideo: isVideoTarget,
        isLoading: false,
        canDownload: true,
      };
      inspectorReaderOpen = true;
      deps.render();
    } else {
      inspectorReaderItem = null;
      inspectorReaderOpen = false;
      deps.render();
    }
  }

  async function openFileInReader(filePath: string, previewUrl?: string): Promise<void> {
    const clean = (filePath || previewUrl || '').trim();
    if (!clean) return;
    if (isImageExtension(clean)) {
      const title = extractPathBasename(clean) || clean;
      openMediaLightbox(
        [{ id: `mobile-img-${clean}`, src: previewUrl || clean, path: clean, name: title, alt: title }],
        0,
      );
      return;
    }
    await loadAndOpenReader(clean, { switchToInspector: true, allowArtifactsTab: true });
  }

  function openMediaLightbox(items: readonly MediaLightboxItem[], initialIndex: number): void {
    if (!items || items.length === 0) return;
    mediaLightbox = { items, initialIndex };
    deps.render();
  }

  function closeMediaLightbox(): void {
    if (!mediaLightbox) return;
    mediaLightbox = null;
    deps.render();
  }

  function renderMobileShell(host: HTMLElement): void {
    const mounter = deps.mountShell ?? mountMobileWorkspaceShell;
    if (!mountHandle || mountedHost !== host) {
      mountHandle?.unmount();
      mountedHost = host;
      mountHandle = mounter(host, buildSnapshot, actions);
      return;
    }
    mountHandle.update();
  }

  function refillStageComposer(text: string): void {
    stageComposerDraftVersion += 1;
    stageComposerDraft = { text, version: stageComposerDraftVersion };
    activePane = 'stage';
    deps.render();
  }

  function openSubagentDetail(payload: { messageId: string; tools: ConversationToolVM[] }): void {
    actions.onOpenSubagentSheet(payload);
  }

  function dispose(): void {
    if (mediaQueryList) {
      if (typeof mediaQueryList.removeEventListener === 'function') {
        mediaQueryList.removeEventListener('change', handleSystemSchemeChange);
      } else if (typeof mediaQueryList.removeListener === 'function') {
        mediaQueryList.removeListener(handleSystemSchemeChange);
      }
    }
    mountHandle?.unmount();
    mountHandle = null;
    mountedHost = null;
  }

  return {
    renderMobileShell,
    buildSnapshot,
    getActions: () => actions,
    refillStageComposer,
    openSubagentDetail,
    openFileInReader,
    openMediaLightbox,
    closeMediaLightbox,
    getActivePane: () => activePane,
    getActiveViewContext: () => ({
      isMobile: true,
      mobilePane: activePane,
      homeTab,
      botSubpage,
      settingsOpen: deps.getState().isSettingsOpen,
      settingsSubpage,
    }),
    dispose,
  };
}
