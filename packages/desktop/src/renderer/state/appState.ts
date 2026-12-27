/**
 * Hermes Flux 全局桌面渲染层状态模型（App State Domain）
 *
 * 【设计意图 (Why)】
 *   将整座工作台 60+ 字段的宏观状态机契约、持久化恢复、冷启动推导
 *   与初始状态工厂从 `index.ts` 中彻底剥离。
 *   使状态契约作为底层单一真值源，被各 Service 切片安全导入，
 *   避免在庞大的入口文件中堆叠数百行类型声明与配置。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. `PRESENCE_LAYOUT_STORAGE_KEY` 必须先于状态读取声明，防止打包提升时产生 `undefined`；
 *   2. 骨架屏相位必须按三域独立 (`profilesPhase`, `sessionsPhase`, `messagesPhase`)；
 *   3. 敏感字段禁止明文逃逸，所有草稿与持久化需使用 safeParseJson 校验。
 *
 * 【约束与规则 (Rules)】
 *   1. 纯数据模型与无副作用工厂，保持 100% 类型健全，严禁 `as any`；
 *   2. 不依赖任何 DOM 节点渲染逻辑。
 */

import {
  type SettingsSectionId,
  type SettingsLoadable,
  type SettingsProjectRow,
  type McpServerRow as SettingsMcpRow,
  type SkillRow as SettingsSkillRow,
  type SettingsProfileRow,
  type AppUpdateSnapshot,
  type ProviderView as SettingsProviderView,
  type CustomEndpointRow as SettingsCustomEndpointRow,
  type OauthProviderRow as SettingsOauthProviderRow,
  type InspectorTab,
  type LeftRailGroupRoom,
  type LeftRailActiveFocus,
  type LeftRailFolder,
  type LeftRailProfile,
  type LeftRailProject,
  type ContextMenuProps,
  type InputAttachmentItem,
  type SlashCommandOption,
  type MentionReferenceOption,
  type ComposerBadgeItem,
  type ConversationOrgPrefs,
  type OrgContainerCollapseState,
  type DataPhase,
  MessageViewModel,
  resolveSkinId,
  loadConversationWidthMode,
  loadGroupedRailSections,
  loadConversationOrgPrefs,
  loadOrgContainerCollapseState,
  loadFollowUpMode,
  type FollowUpMode,
} from '@hermes-flux/ui';
import type { AutomationViewTab, ConversationWidthMode, KanbanViewMode, OpenFilePreviewProjection } from '@hermes-flux/ui';

import {
  normalizeWorkspacePath,
  resolveInitialLang as resolveCoreInitialLang,
  scopedBotKey,
  scopedEntityKey,
  type AppLang,
  type AutomationLoadState,
  type BlueprintItem,
  type CronJobItem,
  type CronRunState,
  type FileTreeLoadState,
  type KanbanBoardMeta,
  type KanbanBucketId,
  type KanbanGatewayCapabilities,
  type KanbanLoadState,
  type KanbanOrchestrationSettings,
  type KanbanPendingCreateDraft,
  type KanbanProfileRosterItem,
  type KanbanTaskDetail,
  type KanbanTaskItem,
  type KanbanWorkerLog,
  type LearningDetailState,
  type LearningLoadState,
  type NormalizedSession,
  type ModelDetail,
  type ModelCatalogEntry,
  type AgentProfile,
  type BotDetailData,
  type BotDraftState,
  type BotManagementStatus,
  type GatewayConnectionPhase,
  type GatewayPoolHealthSummary,
  type RightPodMode,
} from '@hermes-flux/core';

import { isStringArray, safeParseJson } from '../persistence/persistedJson.js';
import { loadGatewayConfigs } from '../gateway/gatewayRegistryStore.js';
import type { QueuedPromptEntry } from '../queueControl.js';

const VALID_REASONING_LEVELS: ReadonlySet<string> = new Set(['default', 'none', 'low', 'high', 'max', 'off', 'medium', 'minimal', 'xhigh']);

function isReasoningLevelRecord(raw: unknown): raw is Record<string, AppState['reasoningLevel']> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  return Object.values(raw).every((val) => typeof val === 'string' && VALID_REASONING_LEVELS.has(val));
}

export interface AppState {
  platform: 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'web';
  theme: ReturnType<typeof resolveSkinId>;
  lang: AppLang;
  isMaximized: boolean;
  isFullScreen?: boolean;
  leftRailCollapsed: boolean;
  inspectorCollapsed: boolean;
  rightPodMode: RightPodMode;
  activeInspectorTab: InspectorTab;
  activeSessionId: string;
  activeLiveSessionId: string;
  selectedModel: string;
  /** 仅手选模型时更新，区分用户操作与后台目录刷新。 */
  modelSelectionRequest?: { key: string; pending: boolean };
  availableModels: string[];
  modelDetails: ModelDetail[];
  modelCatalog: ModelCatalogEntry[];
  modelCatalogHash: string;
  currentProvider: string;
  profiles: AgentProfile[];
  profileName: string;
  projects: LeftRailProject[];
  groupRooms: LeftRailGroupRoom[];
  activeFocus: LeftRailActiveFocus;
  sessionSearchQuery: string;
  isBotsGroupExpanded: boolean;
  isSessionsGroupExpanded: boolean;
  isGroupsGroupExpanded: boolean;
  isMoreSessionsExpanded: boolean;
  isNewTaskModalOpen: boolean;
  newTaskModalTab: 'solo' | 'group';
  selectedNewTaskProjectId?: string;
  selectedNewTaskContainerId?: string;
  orgPrefs: ConversationOrgPrefs;
  orgContainerCollapsed: OrgContainerCollapseState;
  orgFolders: LeftRailFolder[];
  orgAssignments: Record<string, string>;
  orgDoneRooms: Record<string, number>;
  archivedSessions: NormalizedSession[];
  doneSessionsLoaded: boolean;
  doneLoading: boolean;
  doneError: string;
  editingGroupRoomId?: string;
  editingGroupGatewayId?: string;
  modelMenuOpen: boolean;
  modelCascadeModel?: string;
  collapsedProviders: string[];
  sessionContextMenu?: ContextMenuProps;
  confirmModal?: {
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    isDanger?: boolean;
    inputPlaceholder?: string;
    inputDefaultValue?: string;
    inputLabel?: string;
    onConfirm: (inputValue?: string) => void | Promise<void>;
    onCancel?: () => void;
  };
  dockNotice: string;
  sessionListError: string;
  profilesPhase: DataPhase;
  sessionsPhase: DataPhase;
  messagesPhase: DataPhase;
  pendingSessionIds: string[];
  reasoningLevel: 'default' | 'none' | 'minimal' | 'low' | 'high' | 'xhigh' | 'max' | 'off' | 'medium';
  modelReasoningMap?: Record<string, AppState['reasoningLevel']>;
  approvalMode: 'manual' | 'smart' | 'off';
  isStreaming: boolean;
  gatewayConnected: boolean;
  gatewayConnecting: boolean;
  connectionPhase: GatewayConnectionPhase;
  connectionReconnectAttempt: number;
  connectionAuthError: boolean;
  connectionReason: string;
  manualDisconnected: boolean;
  gatewayLatencyMs: number;
  gatewayUrl: string;
  activeGatewayId?: string;
  gatewayCount: number;
  gatewayHealthSummary?: GatewayPoolHealthSummary;
  activeEntityGatewayOffline: boolean;
  username: string;
  password: string;
  isSettingsOpen: boolean;
  settingsSection: SettingsSectionId;
  settingsGatewayId: string;
  presenceLayout: 'stage' | 'dock';
  conversationWidth: ConversationWidthMode;
  settingsProjects: SettingsLoadable<SettingsProjectRow[]>;
  settingsProfiles: SettingsLoadable<SettingsProfileRow[]>;
  botManagementStatus: BotManagementStatus;
  botManagementActiveBotId: string;
  botManagementDetail?: BotDetailData;
  botDrafts: Record<string, BotDraftState>;
  botManagementError?: string;
  botManagementConfirm?: { message: string };
  botManagementBusy: boolean;
  settingsScopedProfile: string;
  settingsProviderViews: SettingsLoadable<SettingsProviderView[]>;
  settingsProviderFailures: Array<{ profile: string; displayName: string; message: string }>;
  settingsSubscriptionCatalog: SettingsLoadable<SettingsOauthProviderRow[]>;
  settingsCustomEndpoints: SettingsLoadable<SettingsCustomEndpointRow[]>;
  settingsEndpointProfiles: Record<string, string[]>;
  settingsEndpointFailures: Array<{ profile: string; displayName: string; message: string }>;
  settingsProviderAdminBusy: boolean;
  settingsMcp: SettingsLoadable<SettingsMcpRow[]>;
  settingsSkills: SettingsLoadable<SettingsSkillRow[]>;
  settingsBusy: boolean;
  appVersion?: string;
  appUpdate?: AppUpdateSnapshot;
  sessions: NormalizedSession[];
  messages: MessageViewModel[];
  hasOlderMessages: boolean;
  isLoadingOlder: boolean;
  favoriteModels: string[];
  recentModels: string[];
  modelSearchQuery: string;
  testStatus?: { ok?: boolean; message?: string; latency?: number };
  artifacts: Array<{
    id: string;
    name: string;
    type: string;
    size: string;
    preview?: string;
    gatewayId?: string;
    sessionId?: string;
  }>;
  browserFrame?: { url: string; title: string; screenshotUrl?: string };
  gitDiffs: Array<{ file: string; additions: number; deletions: number; patch?: string }>;
  memories: Array<{ category: string; content: string; updated?: string }>;
  learningState: LearningLoadState;
  learningDetail: LearningDetailState;
  turnStartedAt?: number;
  presenceTerminal?: { kind: 'failed'; message: string } | { kind: 'interrupted' };
  activeGroupSpeaker?: string | null;
  inspectorFullscreen?: boolean;
  sessionCwds: Record<string, string>;
  openFiles: Array<{
    id?: string;
    path: string;
    tabKey?: string;
    origin?: {
      gatewayId: string;
      gatewayUrl: string;
      profile: string;
      sessionId?: string;
    };
    content: string;
    language?: string;
    isDiff?: boolean;
    isVideo?: boolean;
    isBinary?: boolean;
    isTooLarge?: boolean;
    isLoading?: boolean;
    byteSize?: number;
    source?: 'session_tool' | 'local_fs' | 'remote_http' | 'gateway_api' | 'fallback';
    preview?: OpenFilePreviewProjection;
  }>;
  activeFilePath: string;
  activeFileTabKey?: string;
  fileViewMode: 'rendered' | 'raw';
  fileShowLineNumbers: boolean;
  fileWordWrap: boolean;
  fileSearchOpen: boolean;
  fileSearchQuery: string;
  fileTreeState: FileTreeLoadState;
  fileTreeExpandedPaths: string[];
  fileTreeFilterQuery: string;
  artifactsFilterQuery: string;
  artifactsCategoryFilter: 'all' | 'image' | 'doc' | 'video';
  artifactsViewMode: 'list' | 'grid';
  artifactsSelectMode: boolean;
  artifactsSelectedPaths: string[];
  fileTreeCollapsed: boolean;
  fileTreeLoadedCwd: string;
  attachments: InputAttachmentItem[];
  queuedMessages: QueuedPromptEntry[];
  followUpMode: FollowUpMode;
  slashPopperOpen: boolean;
  slashItems: SlashCommandOption[];
  mentionPopperOpen: boolean;
  mentionItems: MentionReferenceOption[];
  composerBadges: ComposerBadgeItem[];
  rollbackArmed: {
    sessionId: string;
    targetId: string;
    anchor: { kind: 'row'; rowId: number };
    snapshot: MessageViewModel[];
    removedCount: number;
    anchorLabel: string;
  } | null;
  sideAgentCapsules: Array<{
    id: string;
    kind: 'btw' | 'delegation';
    profile: string;
    question: string;
    answer?: string;
    status: 'pending' | 'done' | 'failed' | 'expired';
    startedAt: number;
    notice?: string;
    hintTimer?: ReturnType<typeof setTimeout>;
    expireTimer?: ReturnType<typeof setTimeout>;
  }>;
  pickedMention: { profile: string; token: string } | null;
  isAutomationOpen: boolean;
  automationTab: AutomationViewTab;
  automationProfileFilter: string;
  automationGatewayId: string;
  automationJobsState: AutomationLoadState<readonly CronJobItem[]>;
  automationBlueprintsState: AutomationLoadState<readonly BlueprintItem[]>;
  automationRunStates: Record<string, CronRunState>;
  automationPendingJobIds: string[];
  automationGatewayRunning: boolean | undefined;
  isKanbanOpen: boolean;
  kanbanViewMode: KanbanViewMode;
  kanbanBucket: KanbanBucketId;
  kanbanGatewayFilter: string;
  kanbanSelectedBoardKey: string;
  kanbanSelectedTaskKey: string | null;
  kanbanBoards: KanbanBoardMeta[];
  kanbanTasksState: KanbanLoadState<readonly KanbanTaskItem[]>;
  kanbanDetailState: KanbanLoadState<KanbanTaskDetail | null>;
  kanbanLogState: KanbanLoadState<KanbanWorkerLog | null>;
  kanbanPendingTaskKeys: string[];
  kanbanDecomposingTaskKeys: string[];
  kanbanPluginUnavailableGatewayIds: string[];
  kanbanOrchestrationByGateway: Record<string, KanbanLoadState<KanbanOrchestrationSettings>>;
  kanbanRosterByGateway: Record<string, KanbanLoadState<readonly KanbanProfileRosterItem[]>>;
  kanbanCapabilitiesByGateway: Record<string, KanbanGatewayCapabilities>;
  kanbanPendingCreateDraft: KanbanPendingCreateDraft | null;
}

export const PRESENCE_LAYOUT_STORAGE_KEY = 'hermes_flux_presence_layout';

export function readPresenceLayout(): 'stage' | 'dock' {
  if (typeof localStorage === 'undefined') return 'dock';
  try {
    const raw = localStorage.getItem(PRESENCE_LAYOUT_STORAGE_KEY);
    return raw === 'stage' ? 'stage' : 'dock';
  } catch (error) {
    console.warn('[presence] failed to read layout preference; falling back to dock', error);
    return 'dock';
  }
}

export interface InitialStateParams {
  platform: 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'web';
  leftRailCollapsedDefault?: boolean;
}

export function readSystemLocaleCandidates(): string[] {
  const candidates: string[] = [];
  const pushAll = (items: readonly string[] | undefined): void => {
    if (!items) return;
    for (const item of items) {
      if (typeof item === 'string' && item.trim().length > 0) {
        candidates.push(item.trim());
      }
    }
  };
  const win =
    typeof window !== 'undefined'
      ? (window as {
        hermesDesktop?: { getSystemLocaleInfo?: () => { explicitArg?: boolean; locales?: readonly string[] } };
        __hermesNativeSystemLocales?: readonly string[];
      })
      : undefined;
  let nativeInfo: { explicitArg?: boolean; locales?: readonly string[] } | undefined;
  try {
    nativeInfo = win?.hermesDesktop?.getSystemLocaleInfo?.();
  // gate-degrade: preload bridge may be absent in browser/unit-test environments
  } catch {}
  if (Array.isArray(nativeInfo?.locales) && nativeInfo.locales.length > 0) {
    pushAll(nativeInfo.locales);
    if (candidates.length > 0) return candidates;
  }
  if (Array.isArray(win?.__hermesNativeSystemLocales) && win.__hermesNativeSystemLocales.length > 0) {
    pushAll(win.__hermesNativeSystemLocales);
    if (candidates.length > 0) return candidates;
  }
  if (typeof navigator !== 'undefined') {
    const uaMatch = /HermesLocales\/([^\s]+)/.exec(navigator.userAgent || '');
    if (uaMatch) {
      try {
        pushAll(decodeURIComponent(uaMatch[1]).split(','));
        if (candidates.length > 0) return candidates;
      // gate-degrade: malformed UA locale token falls back to navigator.languages
      } catch {}
    }
    if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
      pushAll(navigator.languages);
    } else if (navigator.language) {
      pushAll([navigator.language]);
    }
  }
  return candidates;
}

export function readSystemLocaleTag(): string {
  return readSystemLocaleCandidates()[0] || '';
}

/**
 * Resolve initial UI language:
 *   1. Saved user preference (`hermes_flux_lang`)
 *   2. OS / browser preferred locales (`systemLocales` or `readSystemLocaleCandidates()`)
 *   3. Matched supported `AppLang` (17 locales), or `'en'` fallback when none match
 */
export function resolveInitialLang(
  savedLang: string | null | undefined,
  systemLocales?: readonly string[] | string | null,
): AppLang {
  if (systemLocales !== undefined) {
    return resolveCoreInitialLang(savedLang, systemLocales);
  }
  return resolveCoreInitialLang(savedLang, readSystemLocaleCandidates());
}

export function createInitialState(params: InitialStateParams): AppState {
  // 【设计意图】冷启动读取外观/网关偏好，任何单键失败都必须降级为默认值而非中断初始化。
  // 【防范历史坑】Chromium/Electron 在站点数据被禁用或 opaque origin 下访问 localStorage 会抛
  //   SecurityError；原实现把 typeof 判断也放在 try 之外，导致整个 App 白屏。
  // 【约束】catch 必须记录日志（Failure Is Not Empty），不得静默吞成空值。
  function getStorage(k: string): string | null {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage.getItem(k);
    // gate-degrade: 存储被策略禁用时读取抛错，偏好回落默认值属可选增强失败，不得阻塞启动
    } catch (error) {
      console.warn('[app-state] failed to read storage preference; falling back to default', k, error);
      return null;
    }
  }

  const savedTheme = getStorage('hermes_flux_theme') || getStorage('hermes_aura_theme');
  const savedLang = getStorage('hermes_flux_lang') || getStorage('hermes_aura_lang');
  const savedProfile = getStorage('hermes_flux_profile') || getStorage('hermes_aura_profile') || 'default';
  const savedUrl = getStorage('hermes_flux_gateway_url') || getStorage('hermes_aura_gateway_url') || '';
  const savedUser = getStorage('hermes_flux_username') || getStorage('hermes_aura_username') || '';
  const savedPass = getStorage('hermes_flux_password') || getStorage('hermes_aura_password') || '';
  const groupedSections = loadGroupedRailSections();
  const configs = loadGatewayConfigs();
  const enabledConfigs = configs.filter((c) => c.enabled !== false);
  const primaryCfg = enabledConfigs[0] ?? configs[0];
  const allDisabled = configs.length > 0 && enabledConfigs.length === 0;
  const initialUrl = primaryCfg ? primaryCfg.url : (getStorage('hermes_flux_gateways_v1') === null ? savedUrl : '');
  const initialUser = primaryCfg?.username || savedUser;
  const initialActiveGatewayId = primaryCfg?.id;
  const initialGatewayCount = configs.length === 0 ? 0 : enabledConfigs.length;
  const initialPhase: GatewayConnectionPhase =
    allDisabled
      ? 'disabled'
      : initialUrl.trim()
        ? 'connecting'
        : 'unconfigured';

  return {
    platform: params.platform,
    theme: resolveSkinId(savedTheme),
    lang: resolveInitialLang(savedLang),
    isMaximized: false,
    isFullScreen: false,
    leftRailCollapsed: params.leftRailCollapsedDefault ?? false,
    inspectorCollapsed: true,
    rightPodMode: { kind: 'closed' },
    activeInspectorTab: 'preview',
    activeSessionId: '',
    activeLiveSessionId: '',
    selectedModel: '',
    availableModels: [],
    modelDetails: [],
    modelCatalog: [],
    modelCatalogHash: '',
    currentProvider: '',
    profiles: [],
    projects: [],
    groupRooms: [],
    activeFocus: { type: 'bot', botName: savedProfile },
    sessionSearchQuery: '',
    isBotsGroupExpanded: groupedSections.bots,
    isSessionsGroupExpanded: groupedSections.sessions,
    isGroupsGroupExpanded: groupedSections.groups,
    isMoreSessionsExpanded: false,
    isNewTaskModalOpen: false,
    newTaskModalTab: 'solo',
    selectedNewTaskContainerId: undefined,
    orgPrefs: loadConversationOrgPrefs(),
    orgContainerCollapsed: loadOrgContainerCollapseState(),
    orgFolders: [],
    orgAssignments: {},
    orgDoneRooms: {},
    archivedSessions: [],
    doneSessionsLoaded: false,
    doneLoading: false,
    doneError: '',
    editingGroupRoomId: undefined,
    editingGroupGatewayId: undefined,
    profileName: savedProfile,
    modelMenuOpen: false,
    modelCascadeModel: undefined,
    collapsedProviders: [],
    dockNotice: '',
    sessionListError: '',
    profilesPhase: 'loading',
    sessionsPhase: 'loading',
    messagesPhase: 'loading',
    pendingSessionIds: [],
    favoriteModels: safeParseJson<string[]>(
      getStorage('hermes_flux_fav_models') || getStorage('hermes_aura_fav_models'),
      [],
      isStringArray
    ),
    recentModels: safeParseJson<string[]>(
      getStorage('hermes_flux_recent_models') || getStorage('hermes_aura_recent_models'),
      [],
      isStringArray
    ),
    modelSearchQuery: '',
    reasoningLevel: 'high',
    modelReasoningMap: safeParseJson<Record<string, AppState['reasoningLevel']>>(
      getStorage('hermes_flux_model_reasoning'),
      {},
      isReasoningLevelRecord,
    ),
    approvalMode: 'smart',
    isStreaming: false,
    gatewayConnected: false,
    gatewayConnecting: !allDisabled && Boolean(initialUrl.trim()),
    connectionPhase: initialPhase,
    connectionReconnectAttempt: 0,
    connectionAuthError: false,
    connectionReason: '',
    manualDisconnected: allDisabled,
    gatewayLatencyMs: 0,
    gatewayUrl: initialUrl,
    activeGatewayId: initialActiveGatewayId,
    gatewayCount: initialGatewayCount,
    gatewayHealthSummary: undefined,
    activeEntityGatewayOffline: false,
    username: initialUser,
    password: savedPass,
    isSettingsOpen: false,
    settingsSection: 'general',
    settingsGatewayId: '',
    presenceLayout: readPresenceLayout(),
    conversationWidth: loadConversationWidthMode(),
    settingsProjects: { status: 'idle' },
    settingsProfiles: { status: 'idle' },
    botManagementStatus: { status: 'uninitialized' },
    botManagementActiveBotId: '',
    botManagementDetail: undefined,
    botDrafts: {},
    botManagementError: undefined,
    botManagementConfirm: undefined,
    botManagementBusy: false,
    settingsScopedProfile: '',
    settingsProviderViews: { status: 'idle' },
    settingsProviderFailures: [],
    settingsSubscriptionCatalog: { status: 'idle' },
    settingsCustomEndpoints: { status: 'idle' },
    settingsEndpointProfiles: {},
    settingsEndpointFailures: [],
    settingsProviderAdminBusy: false,
    settingsMcp: { status: 'idle' },
    settingsSkills: { status: 'idle' },
    settingsBusy: false,
    appVersion: undefined,
    appUpdate: undefined,
    sessions: [],
    messages: [],
    hasOlderMessages: false,
    isLoadingOlder: false,
    inspectorFullscreen: false,
    openFiles: [],
    activeFilePath: '',
    fileViewMode: 'rendered',
    fileShowLineNumbers: true,
    fileWordWrap: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    fileTreeState: { status: 'idle' },
    fileTreeExpandedPaths: [],
    fileTreeFilterQuery: '',
    artifactsFilterQuery: '',
    artifactsCategoryFilter: 'all',
    artifactsViewMode: 'list',
    artifactsSelectMode: false,
    artifactsSelectedPaths: [],
    fileTreeCollapsed: false,
    fileTreeLoadedCwd: '',
    sessionCwds: {},
    testStatus: undefined,
    artifacts: [],
    browserFrame: undefined,
    gitDiffs: [],
    memories: [],
    learningState: { status: 'idle' },
    learningDetail: { status: 'idle' },
    attachments: [],
    queuedMessages: [],
    followUpMode: loadFollowUpMode(),
    slashPopperOpen: false,
    slashItems: [],
    mentionPopperOpen: false,
    mentionItems: [],
    composerBadges: [],
    rollbackArmed: null,
    sideAgentCapsules: [],
    pickedMention: null,
    isAutomationOpen: false,
    automationTab: 'jobs',
    automationProfileFilter: 'all',
    automationGatewayId: '',
    automationJobsState: { status: 'idle' },
    automationBlueprintsState: { status: 'idle' },
    automationRunStates: {},
    automationPendingJobIds: [],
    automationGatewayRunning: undefined,
    isKanbanOpen: false,
    kanbanViewMode: 'tasks',
    kanbanBucket: 'active',
    kanbanGatewayFilter: 'all',
    kanbanSelectedBoardKey: '',
    kanbanSelectedTaskKey: null,
    kanbanBoards: [],
    kanbanTasksState: { status: 'idle' },
    kanbanDetailState: { status: 'idle' },
    kanbanLogState: { status: 'idle' },
    kanbanPendingTaskKeys: [],
    kanbanDecomposingTaskKeys: [],
    kanbanPluginUnavailableGatewayIds: [],
    kanbanOrchestrationByGateway: {},
    kanbanRosterByGateway: {},
    kanbanCapabilitiesByGateway: {},
    kanbanPendingCreateDraft: null,
  };
}

/**
 * 解析当前视口承载实体的唯一作用域键（Viewport Scope Key）。
 *
 * 【设计意图 (Why)】
 *   网关会话主键 (`state.activeSessionId`) 仅属于 `state.db` 中的普通会话与 Bot 主工位；
 *   群聊房间物理存储于 `hosted_rooms`，此时 `activeSessionId` 必须为空串 `''` 以阻断任何 `session.*` RPC。
 *   但视口滚动记忆、消息窗口管理器、渲染快照比对与提示词导航轨需要区分「群 A ➔ 群 B」的视口切换，
 *   因此通过本函数提供正交的视口作用域键。
 *
 * 【约束与规则 (Rules)】
 *   1. 群聊视口统一返回 `group:${roomId}`（若尚未选定 roomId 则为空串）；
 *   2. 非群聊视口统一返回 `state.activeSessionId`。
 */
export function resolveActiveViewportKey(
  state: Pick<AppState, 'activeFocus' | 'activeSessionId'> | { activeSessionId?: string; activeFocus?: LeftRailActiveFocus } | undefined | null
): string {
  if (state?.activeFocus?.type === 'group') {
    return state.activeFocus.roomId ? `group:${state.activeFocus.roomId}` : '';
  }
  return state?.activeSessionId ?? '';
}

/**
 * 推导当前激活会话或工程所属的工作区根目录路径（作为文件树加载的单一真值口径）。
 *
 * @why 解析当前激活会话/Bot 的真实工作区 CWD；用于文件树浏览与本地相对路径解析。
 * @pitfall 历史上 fallback 到 selectedNewTaskProjectId 和 projects[0]，导致新建了任意本地 Project 后，
 *          打开无 CWD 的普通会话或专职 Bot Forever Chat 的文件树被劫持显示成该 Project 目录。
 * @rules 1) 群聊 focus 无单一工作区，直接返回空；2) 仅查当前激活 session 的 sessionCwds / session.cwd / 归属 project.path；
 *        3) 严禁跨会话 fallback 到新建任务选中的项目或项目列表首项。
 */
export function resolveActiveWorkspaceCwd(
  state:
    | (Pick<AppState, 'activeSessionId' | 'activeFocus' | 'sessions' | 'archivedSessions' | 'sessionCwds' | 'projects'> &
        Partial<Pick<AppState, 'activeGatewayId' | 'gatewayCount'>>)
    | {
        activeSessionId?: string;
        activeGatewayId?: string;
        gatewayCount?: number;
        activeFocus?: AppState['activeFocus'];
        sessions?: AppState['sessions'];
        archivedSessions?: AppState['archivedSessions'];
        sessionCwds?: AppState['sessionCwds'];
        projects?: AppState['projects'];
        selectedNewTaskProjectId?: string;
      }
    | undefined
    | null,
): string {
  if (state?.activeFocus?.type === 'group') {
    return '';
  }
  const activeSessionId = (state?.activeSessionId || '').trim();
  if (!activeSessionId) {
    return '';
  }
  const activeGw = state?.activeFocus?.gatewayId || state?.activeGatewayId;
  const allowCrossGw = !activeGw || (state?.gatewayCount ?? 1) < 2;
  const scopedSessionId = resolveScopedEntityRuntimeKey(activeSessionId, activeGw, state?.gatewayCount ?? 1);
  const recordedCwd = allowCrossGw
    ? (state?.sessionCwds?.[scopedSessionId] ?? state?.sessionCwds?.[activeSessionId])
    : state?.sessionCwds?.[scopedSessionId];
  if (recordedCwd) {
    return normalizeWorkspacePath(recordedCwd);
  }
  const sessions = state?.sessions ?? [];
  const archivedSessions = state?.archivedSessions ?? [];
  const projects = state?.projects ?? [];
  const matchSession = (list: typeof sessions) =>
    (activeGw
      ? list.find((s) => s.id === activeSessionId && (!s.gatewayId || s.gatewayId === activeGw))
      : undefined) ?? (allowCrossGw ? list.find((s) => s.id === activeSessionId) : undefined);
  const activeSession = matchSession(sessions) ?? matchSession(archivedSessions);
  if (activeSession?.cwd) {
    return normalizeWorkspacePath(activeSession.cwd);
  }
  const matchedProject = activeSession
    ? projects.find(
        (p) =>
          (allowCrossGw || !p.gatewayId || p.gatewayId === activeGw) &&
          (p.id === activeSession.projectId ||
            (Boolean(activeSession.projectName) && p.name === activeSession.projectName)),
      )
    : undefined;
  if (matchedProject?.path) {
    return normalizeWorkspacePath(matchedProject.path);
  }
  return '';
}

/** 按 `gatewayId` 无条件隔离实体运行/缓存键（单网关与多网关共享同一键空间，避免 `1↔2` 切换撕裂）。 */
export function resolveScopedEntityRuntimeKey(
  entityId: string,
  gatewayId?: string,
  _gatewayCount = 1,
): string {
  const cleanGw = gatewayId ? gatewayId.trim() : '';
  return cleanGw ? scopedEntityKey(cleanGw, entityId) : entityId;
}

/** 按 `gatewayId` 无条件隔离 Bot 运行/主工位键（单网关与多网关共享同一键空间）。 */
export function resolveScopedBotRuntimeKey(
  botName: string,
  gatewayId?: string,
  _gatewayCount = 1,
): string {
  const cleanGw = gatewayId ? gatewayId.trim() : '';
  return cleanGw ? scopedBotKey(cleanGw, botName) : botName;
}

