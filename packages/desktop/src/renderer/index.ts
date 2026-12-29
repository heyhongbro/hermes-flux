/**
 * Hermes Flux Desktop Renderer Application Entry (v4.0 Production)
 * Fully powered by @hermes-flux/core and @hermes-flux/ui
 * Zero private WS glue code: Dual-channel fallback, TokenCoalescer 120 FPS stream, robust model & session lifecycle.
 */

import { type GroupRoomSummary, type IRpcCaller, runStorageMigrations, toBcp47Locale } from '@hermes-flux/core';
import { areAllConfiguredGatewaysDisabled, loadGatewayConfigs, saveGatewayConfigs, upsertGatewayConfig } from './gateway/gatewayRegistryStore.js';
import {
  applyRestoredCacheSnapshotToState,
  hydrateAvatarCacheFromStorage,
  mergeAvatarsIntoCache,
  persistMessagesToCache as bridgePersistMessagesToCache,
  persistTurnToCache as bridgePersistTurnToCache,
  persistMultiGatewayAvatarsToCache,
  persistMultiGatewayGroupsToCache,
  persistMultiGatewaySessionsToCache, persistMultiGatewayAgentsToCache,
  restoreMultiGatewayCacheSnapshot, defaultIndexWriteQueue,
} from './cache/desktopCacheBridge.js';
import { createFileViewerService } from './services/fileViewerService.js';
import {
  createMediaResolver,
  createSessionDeliverableCoordinator,
  createSessionKnownFilesResolver,
} from './services/mediaResolver.js';
import { createLearningService } from './services/learningService.js';
import { createConversationStreamController } from './events/conversationStreamController.js';
import { createTokenStreamWriter } from './stream/tokenStreamWriter.js';
import { revealStreamingContentDisplay, shouldPatchStreamingTools } from './stream/streamDomOwnership.js';
import { type StreamAnchor, type StreamViewportManager, STICK_TO_BOTTOM_THRESHOLD_PX } from './viewport/streamViewportManager.js';
import { createDesktopStreamViewport, streamSettleState } from './viewport/desktopStreamViewport.js';
import { PromptNavigatorManager } from './navigation/promptNavigatorManager.js';
import { createLeftRailController } from './events/leftRailController.js';
import { createPresenceController } from './events/presenceController.js';
import { createTitlebarController } from './titlebarController.js';
import {
  createAppBootstrap,
  LEFT_RAIL_WIDTH,
  beginLeftRailResize,
  bindRailResizeEvents,
  clampLeftRailWidth,
  resetLeftRailWidth,
} from './bootstrap/appBootstrap.js';
import { createScrollEndController } from './scrollEndController.js';
import {
  type BotDetailTab,
  type SettingsSectionId, type SettingsSnapshot, type SettingsActions,
  renderMarkdown, escapeHtml, MessageViewModel, type LeftRailGroupRoom,
  type LeftRailSession, type LeftRailProfile, t, type RenderInputDockSnapshot,
  resolveSkinId, type LeftRailActions, type LeftRailSnapshot, type TitlebarSnapshot,
  mountAgentPresence, type AgentPresenceSnapshot, type PromptNavigatorSnapshot,
  mountScrollToEndButton,
  type PromptNavigatorActions, type ConversationMount, type ConversationSnapshot,
  type ConversationMessageVM, loadFontPreferences, applyFontPreferences,
  loadActivityIndicatorVariant, saveActivityIndicatorVariant, resolveActivityIndicatorVariant,
  type ActivityIndicatorVariant, setLocale, type FontPreferences,
  formatLeftRailTime,
  replaceToolMarkup,
} from '@hermes-flux/ui';
import { createToolPatchQueue, revealMobileTraceContainers } from './toolPatchQueue.js';
import { resolveColdStartFocus } from './coldStartFocus.js';
import { createModalInteractionController } from './events/modalInteractionController.js';
import { createInputDockController } from './events/inputDockController.js';
import { createQueueLifecycleHelper } from './events/queueActionHandler.js';
import { type AppState, createInitialState, resolveActiveViewportKey, resolveActiveWorkspaceCwd } from './state/appState.js';
import { createTurnExecutionService } from './services/turnExecutionService.js';
import { createGatewayEventDispatcher, resolveBotNameForSession as resolveForeverBotNameForSession } from './gateway/gatewayEventDispatcher.js';
import {
  createActiveFocusChangeHandler,
  createActiveGatewayRpcCaller,
  createActiveLiveSessionIdResolver,
  createAppBootstrapGatewayHandlers,
  createColdStartFocusRunner,
  createDesktopMultiGatewayWiring,
  createModelCatalogFetcher,
  getConfiguredGatewayIds, getEnabledGatewayIds,
  isFocusedGatewaySession,
  matchesForeverChatSession,
  renderToolPatchForMessage,
  resolveFocusedGatewayId,
  resolveGatewayScopedStoredSessionId,
  resolveMessageSessionIdAcrossRegistries,
  resolveSessionEnterPhase,
} from './gateway/multiGatewayCoordinator.js';
import { createActiveViewSyncAdapters, createForegroundSyncCoordinator } from './services/foregroundSyncCoordinator.js';
type GatewayAuthResponse = { ok: boolean; message: string; latency: number };
import { createProjectOperationService } from './services/projectOperationService.js';
import { createGroupOperationService } from './services/groupOperationService.js';
import {
  createAgentAvatarResolver,
  createProfileManagementService,
} from './services/profileManagementService.js';
import { createSettingsDataService } from './services/settingsDataService.js';
import type { GatewayPluginUpdateService } from './services/gatewayPluginUpdateService.js';
import type { GatewayRelayInstallService } from './services/gatewayRelayInstallService.js';
import { bindRendererBeforeUnloadGuard, createRendererPluginServices, hasActivePluginOrRelayOperation } from './services/pluginUpdateSummaryHelper.js';
import { showFloatingToast, type FloatingToastTone } from './utils/floatingToast.js';
import { createTelemetryService } from './services/telemetryService.js';
import { createConversationOrgCoordinator } from './services/conversationOrgCoordinator.js';
import {
  DEFAULT_CACHE_GATEWAY_ID,
  HermesGatewayClient, TokenCoalescer, readSessionHandles,
  defaultSessionHandleRegistry, createLogger, setLogLevel,
  getLogLevel, parseLogLevel, type LogLevel,
  type NormalizedSession, type AgentPresence,
  type AgentProfile, ProfileService, GroupRoomStore, GroupLogPollerManager,
  settleTurnTermination, applyTurnCompleted, ActivityTransitionTracker,
  type ActivityDomain, type GroupMessageEntry, InteractiveService,
  HandoffService, runGuarded, SessionListGeneration, CacheService,
  deriveSessionKind, LiveStreamRegistry,
  type CachedMessageRow, type CacheChannelRef, type MessageDisplayKind,
} from '@hermes-flux/core';
import { profilesDiffer } from './profileRefresh.js';
import { createInputCompletion } from './completion/inputCompletion.js';
import { createBotActivityStore } from './persistence/botActivityStore.js';
import { createSessionDraftStore } from './persistence/sessionDrafts.js';
import { DesktopCacheStore } from './cache/DesktopCacheStore.js';
import { createMessageLoadingService } from './services/messageLoadingService.js';
import { type SessionOperationService, createSessionOperationService } from './services/sessionOperationService.js';
import { createStatusIntegration } from './services/statusIntegration.js';
import { createMessageWindowManager } from './messageWindowManager.js';
import { createRenderCoordinator, type RenderMessagesSnapshot } from './renderCoordinator.js';
import { createMobileShellCoordinator } from './mobile/mobileShellCoordinator.js'; import { createMobileInspectorStatusBridge } from './mobile/mobileInspectorStatusBridge.js';
import { createDropdownKeybindController } from './dropdownKeybindController.js';
import { createAutomationService } from './services/automationService.js';
import { createAutomationMountController, prefillDesktopAutomationCommand } from './services/automationMount.js'; import { createKanbanFeature } from './services/kanbanMount.js';
import { createArtifactsMountController } from './services/artifactsMount.js';
import { createRendererInputDockBridge } from './services/inputDockMount.js'; import { applyDirectOnlyRoutePolicy, createRelaySessionLimitController, type RelaySessionLimitController } from './services/relaySessionLimitController.js';
import type { HermesDesktopBridge } from '../preload/index.js';
import {
  LOG_LEVEL_STORAGE_KEY,
  emitRendererDomReady,
  registerRendererLogSinks,
  resolveInitialLogLevel,
} from './logBridge.js';
import {
  applyToolOutputRiskAction,
  createDesktopInteractiveSubsystem,
  isProtectedIslandFocus,
  reconcileLiveSessionResume,
  scheduleRestoreComposerFocus,
  syncInteractiveTopPillOffset,
} from './interactiveWiring.js';

const cacheService = new CacheService(new DesktopCacheStore(), { sessionCap: 500, messageCap: 2000 });

function persistMessagesToCache(ref: CacheChannelRef, messages: MessageViewModel[], fenceMax: number): void { bridgePersistMessagesToCache(ref, messages, fenceMax, cacheService); }
const persistTurnToCache = (sessionId: string, botName: string | undefined | null, messages: MessageViewModel[], gatewayId?: string): void => bridgePersistTurnToCache(sessionId, botName, messages, cacheService, isGroupConversationActive(sessionId), state.profileName || 'default', gatewayId);

async function restoreCacheToState(): Promise<void> {
  try {
    const { sessions: indexRows, agents, avatars } = await restoreMultiGatewayCacheSnapshot(cacheService, getEnabledGatewayIds(), () => Promise.all([cacheService.readSessions(), cacheService.readAgents(), cacheService.readAvatars()]), { hasConfiguredGateways: getConfiguredGatewayIds().length > 0 });
    let touched = false;
    mergeAvatarsIntoCache(profileAvatarCache, avatars, { hasConfiguredGateways: getConfiguredGatewayIds().length > 0 });
    touched = applyRestoredCacheSnapshotToState({
      state,
      indexRows,
      agents,
      initialTouched: touched,
      seedCachedSlices: multiGateway.coordinator.seedCachedSlicesFromState,
    });
    if (touched) {
      logApp.info('cold start cache snapshot restored', {
        sessions: state.sessions.length, groups: state.groupRooms.length,
        profiles: state.profiles.length, avatars: Object.keys(avatars || {}).length,
      });
      if (state.profiles.length > 0) state.profilesPhase = 'ready';
      if (state.sessions.length > 0) state.sessionsPhase = 'ready';
      render();
    }
  // gate-degrade: 本地快照读取失败安全回退到权威网络
  } catch {
  } finally {
    void applyColdStartFocus();
  }
}

const persistSessionsToCache = (sessions: NormalizedSession[]): void => persistMultiGatewaySessionsToCache(sessions, cacheService, state.profileName || 'default', defaultIndexWriteQueue, getEnabledGatewayIds(), state.gatewayCount, { hasConfiguredGateways: getConfiguredGatewayIds().length > 0 });
const persistGroupsToCache = (rooms: LeftRailGroupRoom[]): void => persistMultiGatewayGroupsToCache(rooms, cacheService, defaultIndexWriteQueue, state.gatewayCount);
const persistAgentsToCache = (profiles: AgentProfile[]): void => persistMultiGatewayAgentsToCache(profiles, cacheService, getEnabledGatewayIds(), state.gatewayCount, { hasConfiguredGateways: getConfiguredGatewayIds().length > 0 });

declare global {
  interface Window {
    hermesDesktop?: HermesDesktopBridge;
    hermesMobile?: { syncStatusBarAppearance?: (appearance: 'dark' | 'light') => Promise<void> | void; hapticSelection?: () => Promise<void> | void };
    __fluxState?: AppState;
    __fluxRender?: () => void;
    __fluxConnect?: (url?: string) => Promise<void> | void;
    __fluxSelectSession?: (id: string, o?: { preserveFocus?: boolean; botName?: string }) => Promise<void> | void;
    __fluxLog?: { readonly level: LogLevel; setLevel(next: string): LogLevel; getSinkCount(): number };
    __fluxMessageActions?: { handleCopyMessage: (btn: HTMLElement) => Promise<void>; handleRollbackMessage: (btn: HTMLElement) => void; handleForkMessage: (btn: HTMLElement) => Promise<void> };
  }
}

const desktopApi: HermesDesktopBridge | undefined =
  typeof window !== 'undefined' ? window.hermesDesktop : undefined;

const bootLog = createLogger('boot');
const initialLogLevel = resolveInitialLogLevel(
  typeof window !== 'undefined' ? window.location?.search : '',
  typeof localStorage !== 'undefined' ? localStorage : null,
);
setLogLevel(initialLogLevel);
const rendererLogSinks = registerRendererLogSinks({
  desktopApi,
  fileMinLevel: initialLogLevel === 'debug' || initialLogLevel === 'trace' ? initialLogLevel : 'info',
});
bootLog.info('runtime log level initialized', { level: initialLogLevel, sinks: rendererLogSinks.sinkCount });

if (typeof window !== 'undefined') {
  window.__fluxLog = {
    get level() { return getLogLevel(); },
    setLevel(next: string): LogLevel {
      const parsed = parseLogLevel(next);
      if (!parsed) throw new Error(`Invalid log level: "${next}". Expected: trace | debug | info | warn | error | silent`);
      setLogLevel(parsed);
      // gate-degrade: 日志等级持久化容错
      try { localStorage.setItem(LOG_LEVEL_STORAGE_KEY, parsed); } catch {}
      console.log('[Flux Log] level changed to', parsed);
      return parsed;
    },
    getSinkCount() { return rendererLogSinks.sinkCount; },
  };
}

async function safeCopyText(text: string): Promise<boolean> {
  try {
    if (navigator?.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  // gate-degrade: 主剪贴板通道不可用时降级
  } catch {}
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text; textarea.style.position = 'fixed'; textarea.style.left = '-9999px'; textarea.style.top = '-9999px';
    document.body.appendChild(textarea); textarea.focus(); textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea); return ok;
  // gate-degrade: 剪贴板降级通道失败
  } catch { return false; }
}

async function testConnection(url: string, user?: string, pass?: string): Promise<GatewayAuthResponse> {
  try {
    if (!desktopApi?.authenticateGateway) return { ok: false, message: t('chat.gatewayNotConnected'), latency: 0 };
    return await desktopApi.authenticateGateway({ url, username: user || '', password: pass || '' });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : t('chat.gatewayNotConnected');
    return { ok: false, message, latency: 0 };
  }
}

const profileService = new ProfileService();
const groupRoomStore = new GroupRoomStore();

const PRESENCE_LAYOUT_STORAGE_KEY = 'hermes_flux_presence_layout';

function readPresenceLayout(): 'stage' | 'dock' {
  try {
    const raw = localStorage.getItem(PRESENCE_LAYOUT_STORAGE_KEY);
    return raw === 'stage' ? 'stage' : 'dock';
  } catch (error) {
    console.warn('[presence] failed to read layout preference; falling back to dock', error);
    return 'dock';
  }
}

function writePresenceLayout(layout: 'stage' | 'dock'): void {
  try {
    localStorage.setItem(PRESENCE_LAYOUT_STORAGE_KEY, layout);
  } catch (error) {
    console.warn('[presence] failed to persist layout preference; session-only', error);
  }
}

let gatewayPluginUpdateService: GatewayPluginUpdateService | null = null;
let gatewayPluginFocusSeq = 0;
let pendingGatewayPluginFocus: SettingsSnapshot['pendingGatewayFocus'] = null;

const titlebarController = createTitlebarController({
  getDesktopApi: () => desktopApi,
  render: () => render(),
  getState: () => state,
  t: (k) => t(k),
  getRunningSubagentCount: () => statusIntegration.getRunningSubagentCount(),
  getPluginUpdateSummary: () => gatewayPluginUpdateService?.getSummary(),
});

const getTitlebarSnapshot = (): TitlebarSnapshot => titlebarController.getTitlebarSnapshot();
const handoffService = new HandoffService();

let sessionOperationService!: SessionOperationService;
let fontPreferences: FontPreferences = loadFontPreferences();
let activityIndicatorVariant: ActivityIndicatorVariant = loadActivityIndicatorVariant();

const state: AppState = {
  ...createInitialState({ platform: titlebarController.detectInitialPlatform() }),
};
setLocale(toBcp47Locale(state.lang)); if (typeof window !== 'undefined') window.__fluxState = state;

const logApp = createLogger('app'), logRender = createLogger('render'), logSession = createLogger('session'), logStream = createLogger('stream'), logScroll = createLogger('scroll');

let sessionsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let activeStreamingMessageId: string | null = null, activeStreamingStoredSessionId: string | null = null;
let activeStreamingLiveId: string | null = null, activeStreamingBotName: string | null = null, activeLoadMessagesGeneration = 0;

const rpcCaller: IRpcCaller = createActiveGatewayRpcCaller(() => resolveActiveClient());

const sessionDrafts = createSessionDraftStore({ onPersistError: (err) => console.warn('[Flux] session draft persist failed:', err) });
const unreadSessionIds = new Set<string>(), unreadGroupRoomIds = new Set<string>(), unreadBotNames = new Set<string>();
const activeRunningGroupRoomIds = new Set<string>(), activeRunningSessionIds = new Set<string>(), activeRunningBotNames = new Set<string>();

const activityTransitionTracker = new ActivityTransitionTracker({ windowMs: 850 });
let activityTransitionRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function clearTransitionRefreshTimer(): void { if (activityTransitionRefreshTimer !== null) { clearTimeout(activityTransitionRefreshTimer); activityTransitionRefreshTimer = null; } }
function scheduleTransitionRefresh(): void {
  clearTransitionRefreshTimer();
  const delayMs = activityTransitionTracker.nextExpiryDelayMs(Date.now());
  if (delayMs === null) return;
  activityTransitionRefreshTimer = setTimeout(() => { activityTransitionRefreshTimer = null; scheduleTransitionRefresh(); render(); }, delayMs);
}

function completeEntityTurn(domain: ActivityDomain, running: Set<string>, unread: Set<string>, entityId: string, isFocused: boolean): void {
  if (!entityId) return;
  const wasRunning = running.has(entityId) || (domain === 'session' && activeStreamingStoredSessionId === entityId);
  applyTurnCompleted(running, unread, entityId, isFocused);
  if (wasRunning) {
    activityTransitionTracker.recordCompleted(domain, entityId, isFocused ? 'read' : 'unread', Date.now());
    scheduleTransitionRefresh();
  }
}

const toStoredSessionId = (id: string | null | undefined, gw?: string): string | null =>
  resolveGatewayScopedStoredSessionId({ id, gatewayId: gw, state, coordinator: multiGateway.coordinator, activeStreamingLiveId, activeStreamingStoredSessionId });

const AVATAR_PERSISTENCE_KEY = 'hermes_flux_avatar_cache';
const profileAvatarCache = new Map<string, string>();
hydrateAvatarCacheFromStorage(profileAvatarCache, AVATAR_PERSISTENCE_KEY, getEnabledGatewayIds(), { hasConfiguredGateways: getConfiguredGatewayIds().length > 0 });
function persistAvatarCache(): void {
  persistMultiGatewayAvatarsToCache(profileAvatarCache, cacheService, AVATAR_PERSISTENCE_KEY, getEnabledGatewayIds(), { hasConfiguredGateways: getConfiguredGatewayIds().length > 0 });
}

const botActivityStore = createBotActivityStore({
  profiles: () => state.profiles, setProfiles: (next) => { state.profiles = next; },
  formatTime: (ts) => formatSessionTime(ts), onPersistError: (err) => console.warn('[Flux] bot activity persist failed:', err),
});

const restoreComposerFocus = (): void => {
  scheduleRestoreComposerFocus();
};

const resolveAgentAvatar = createAgentAvatarResolver({
  state,
  avatarCache: profileAvatarCache,
  persistAvatarCache,
});

const liveStreamRegistry = new LiveStreamRegistry();
const resolveBotNameForSession = (sid: string, gw?: string): string | null => resolveForeverBotNameForSession(sid, botForeverChatCache, state, gw);
function describeRpcError(error: unknown): string {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    const obj = error as Record<string, unknown>;
    const code = typeof obj.code === 'number' ? ` (code: ${obj.code})` : '';
    if (typeof obj.message === 'string' && obj.message) return `${obj.message}${code}`;
    if (typeof obj.error === 'string' && obj.error) return `${obj.error}${code}`;
    // gate-degrade: JSON 序列化失败直接 String(error)
    try { return JSON.stringify(error); } catch {}
  }
  return String(error);
}

function isExtraInputsError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const obj = error as Record<string, unknown>;
  const msg = typeof obj.message === 'string' ? obj.message : '';
  const data = typeof obj.data === 'string' ? obj.data : '';
  return obj.code === -32602 && (msg.includes('Extra inputs are not permitted') || data.includes('Extra inputs are not permitted'));
}

let streamViewportManager!: StreamViewportManager;

const isStreamNearBottom = (s: HTMLElement | null): boolean => (streamViewportManager ? streamViewportManager.isNearBottom(s) : false);
const scrollStreamToBottom = (r: string): void => { streamViewportManager?.scrollStreamToBottom(r); };
const settleInitialBottom = (attempt = 0): void => { streamViewportManager?.settleInitialBottom(attempt); };
const syncStreamBottomInset = (): void => { streamViewportManager?.syncStreamBottomInset(); };
const scheduleStreamBottomInset = (): void => { streamViewportManager?.scheduleStreamBottomInset(); };
const scrollStreamToContentBottom = (s: HTMLElement, r: number): void => { streamViewportManager?.scrollStreamToContentBottom(s, r); };
const followStreamToBottom = (r: string): void => { streamViewportManager?.followStreamToBottom(r); };

const sessionMessagesCache = new Map<string, MessageViewModel[]>();
const tokenStreamWriter = createTokenStreamWriter({
  getState: () => state, sessionMessagesCache, botActivityStore,
  getActiveStreamingStoredSessionId: () => activeStreamingStoredSessionId,
  resolveSessionIdForMessage: (mid) => resolveMessageSessionIdAcrossRegistries(mid, state, multiGateway.coordinator, liveStreamRegistry),
  resolveSessionOwnerForMessage: (mid) => multiGateway.coordinator.resolveMessageOwner(mid),
  resolveBotNameForSession,
  isStreamNearBottom: (s) => isStreamNearBottom(s), markProgrammaticScroll: (s) => markProgrammaticScroll(s), logStream,
  followStreamToBottom: (reason) => followStreamToBottom(reason),
});

const tokenCoalescer = new TokenCoalescer((flushedMap) => { tokenStreamWriter.writeFlushedTokens(flushedMap); });

let canvasStructureDirty = false;
const toolPatchQueue = createToolPatchQueue({
  renderSlot: (messageId) => renderToolPatchForMessage(messageId, state, activeStreamingStoredSessionId, sessionMessagesCache),
  patchElement: (messageId, html) => {
    // 单所有者守卫：仅活跃流式消息允许直写，防止迟到 rAF 覆写 React <ToolBlocks>；跳过视为已处理
    if (!shouldPatchStreamingTools({ isStreamingActive: isStreamingActiveForCurrentSession(), activeStreamingMessageId, messageId })) return true;
    const el = document.getElementById(`msg-tools-${messageId}`);
    if (!el) return false;
    replaceToolMarkup(el, html);
    revealMobileTraceContainers(el, html);
    return true;
  },
  isNearBottom: () => isStreamNearBottom(document.getElementById('conversation-stream')),
  scrollBottom: () => scrollStreamToBottom('tool patch'),
  markStructureDirty: () => { canvasStructureDirty = true; }, schedule: (cb) => requestAnimationFrame(cb),
});

const scheduleToolPatch = (mid: string) => toolPatchQueue.schedulePatch(mid);

function getEffectiveUrl(base: string): string {
  let url = (base || '').trim();
  if (!url) return '';
  if (url.startsWith('ws://')) url = url.replace('ws://', 'http://');
  if (url.startsWith('wss://')) url = url.replace('wss://', 'https://');
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    const isLoopback = /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(url) || url.startsWith('127.0.0.1:') || url.startsWith('localhost:');
    url = isLoopback ? `http://${url}` : `https://${url}`;
  }
  return url.replace(/\/+$/, '');
}

function rpcErrorCode(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const obj = error as Record<string, unknown>;
  return typeof obj.code === 'number' ? obj.code : null;
}

function scheduleSessionsRefresh(delayMs = 180): void {
  if (sessionsRefreshTimer) clearTimeout(sessionsRefreshTimer);
  sessionsRefreshTimer = setTimeout(() => { sessionsRefreshTimer = null; void fetchSessions(); }, delayMs);
}

function formatSessionTime(timestamp: number): string { return formatLeftRailTime(timestamp); }

const sessionListGeneration = new SessionListGeneration();
const sessionPreviewCache = new Map<string, { lastActive: number; text: string; botName?: string }>();
const persistSessionPreviewCache = (): void => {};

const botForeverChatCache = new Map<string, string>();
const projectOperationService = createProjectOperationService({
  getState: () => state,
  getGatewayClient: () => resolveActiveClient(),
  getClientForGateway: (gw) => multiGateway.coordinator.resolveClient(gw),
  render: () => render(),
  botActivityStore,
  botForeverChatCache,
  sessionMessagesCache,
  formatSessionTime,
});

const syncProfileLastMessages = () => projectOperationService.syncProfileLastMessages();
const fetchProjects = (gatewayId?: string) => projectOperationService.fetchProjects(gatewayId);
let relaySessionLimit: RelaySessionLimitController | null = null;
const multiGateway = createDesktopMultiGatewayWiring({
  getState: () => state,
  getDesktopApi: () => desktopApi,
  getFallbackHandleRegistry: () => defaultSessionHandleRegistry,
  getFallbackLiveStreamRegistry: () => liveStreamRegistry,
  onActiveFocusGatewayHealed: (from, to) => fileViewerService.rekeyConversationScope(from, to),
  onMultiGatewayConnected: (_gwId, isFirstOnline, trigger) => {
    void foregroundSyncCoordinator.syncOnConnected(trigger);
    void statusIntegration.onConnected(); void automationService.loadJobs({ silent: true }); startProfileAutoRefresh();
    gatewayPluginUpdateService?.pruneGateways(new Set(getConfiguredGatewayIds()));
    void gatewayPluginUpdateService?.checkAllConnected();
    if (isFirstOnline && !state.activeSessionId) { void applyColdStartFocus(); }
  },
  onSecondarySlotConnected: (gwId) => { void multiGateway.coordinator.refreshSlotSlices(gwId); gatewayPluginUpdateService?.pruneGateways(new Set(getConfiguredGatewayIds())); void gatewayPluginUpdateService?.checkGateway(gwId); },
  onMultiGatewayDisconnected: (gwId) => { statusIntegration.onDisconnected(gwId); queueLifecycle.pruneRemoteOnDisconnect(gwId); if (!gwId || gwId === resolveFocusedGatewayId(state)) deliverableCoordinator.clear(); if (multiGateway.runtime.getHealthSummary().onlineCount === 0) stopProfileAutoRefresh(); },
  // 设置里新增/启用网关后，槽位快照先落进 state.profiles；这里再按该网关补拉头像。
  // 只复核头像，复用 refreshAvatars 的网关隔离与并发合并，绝不为此触发全量同步。
  onSlotSlicesRefreshed: (gwId) => { void profileManagementService.refreshAvatars(gwId); void profileManagementService.warmGatewayForeverChats(gwId); }, getBotActivitySnapshot: () => botActivityStore.snapshot(), onHealthSummary: (summary) => { relaySessionLimit?.handleHealthChange(summary, resolveFocusedGatewayId(state)); },
  onForwardSlotEvent: (params, gwId) => gatewayEventDispatcher.handleGatewayEvent(params, gwId),
  onSlotInteractiveRequest: (gwId, frame, client) => interactiveSubsystem.handleSlotServerRequest(gwId, frame, client),
  onSlotSocketClosed: (gwId, closedGen) => interactiveSubsystem.handleSlotSocketClosed(gwId, closedGen),
  clientCapabilities: { server_requests: true, desktop_local: false },
  render: () => render(),
});
const mutateSlotSessions = (gw: string, fn: (p: NormalizedSession[]) => NormalizedSession[]): void => { multiGateway.coordinator.mutateSlotSlice(gw, (s) => ({ sessions: fn([...s.sessions]) })); };
const mutateSlotGroups = (gw: string, fn: (p: GroupRoomSummary[]) => GroupRoomSummary[]): void => { multiGateway.coordinator.mutateSlotSlice(gw, (s) => ({ groups: fn([...s.groups]) })); };
const resolveActiveClient = (): HermesGatewayClient | null => multiGateway.coordinator.resolveActiveClient();
const resolveTicket = (gw?: string): string | null => (gw ? multiGateway.runtime.getSlot(gw)?.ticket : multiGateway.runtime.getSlot(resolveFocusedGatewayId(state))?.ticket) ?? null;
let syncFileViewerScope: (() => void) | null = null;
const handleActiveFocusChanged = createActiveFocusChangeHandler({
  getState: () => state,
  refreshActiveOfflineState: () => { multiGateway.coordinator.refreshActiveOfflineState(); },
  onScopeChanged: () => { syncFileViewerScope?.(); },
  resolveActiveClient,
  fetchModelOptions: (opts) => fetchModelOptions(opts),
  prefetchSlashCatalog: () => inputCompletion.prefetchSlashCatalog(),
});

const conversationOrgCoordinator = createConversationOrgCoordinator({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient, render: () => render(), t, showToast, restoreComposerFocus: () => restoreComposerFocus(), describeRpcError,
  setSessionArchived: (id, archived, profile, gw) => sessionOperationService.setSessionArchived(id, archived, profile, gw),
  isForeverChatSession: (sid, p, g) => matchesForeverChatSession(botForeverChatCache, sid, p, g),
  fetchArchivedSessions: (opts) => sessionOperationService.fetchArchivedSessions(opts),
  openNewChatInContainer: (kind, cid) => { cancelColdStartFocus(); void fetchProjects(); state.selectedNewTaskContainerId = cid; state.newTaskModalTab = kind === 'group' ? 'group' : 'solo'; state.isNewTaskModalOpen = true; render(); },
});

const beginSessionEnter = (id: string, opts?: Parameters<StreamViewportManager['beginSessionEnter']>[1]) =>
  streamViewportManager.beginSessionEnter(id, { ...opts, phase: resolveSessionEnterPhase(opts?.forcePinToBottom, Boolean(resolveActiveClient())) });

const groupOperationService = createGroupOperationService({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient,
  onActiveFocusChanged: handleActiveFocusChanged,
  onDropConversationScope: (scopeKey) => fileViewerService.dropConversationScope(scopeKey),
  render: () => render(),
  t: (k, p) => t(k, p), disarmRollbackOnLeave: () => disarmRollbackOnLeave(),
  unreadGroupRoomIds, activeRunningGroupRoomIds, activityTransitionTracker,
  groupRoomStore, getGroupRoomStoreForGateway: multiGateway.coordinator.getGroupRoomStore, cancelColdStartFocus: () => cancelColdStartFocus(), sessionMessagesCache,
  turnExecutionService: {
    resetActiveGroupThread: () => turnExecutionService.resetActiveGroupThread(),
    syncGroupRoomLogsToState: (r, l) => turnExecutionService.syncGroupRoomLogsToState(r, l),
    refreshGroupRoomLog: (r) => turnExecutionService.refreshGroupRoomLog(r),
    sendGroupMessage: (r, t) => turnExecutionService.sendGroupMessage(r, t),
  },
  groupPollerManager: {
    isPolling: (r) => groupPollerManager.isPolling(r),
    startAwaitReply: (r, b) => groupPollerManager.startAwaitReply(r, b),
    stop: (r) => groupPollerManager.stop(r),
    stopAll: () => groupPollerManager.stopAll(),
  },
  persistGroupsToCache: (r) => persistGroupsToCache(r), resolveAgentAvatar: (n, g) => resolveAgentAvatar(n, g),
  formatTimestamp: (ts) => formatTimestamp(ts), nextLoadMessagesGeneration: () => ++activeLoadMessagesGeneration,
  getCurrentLoadMessagesGeneration: () => activeLoadMessagesGeneration, logSession,
  setPendingScrollToBottom: (p) => renderCoordinator.setPendingScrollToBottom(p),
  captureStreamAnchor: () => captureStreamAnchor(),
  beginSessionEnter,
  onGroupActivated: (roomId, gw) => statusIntegration.onGroupActivated(roomId, gw),
  activeRunningSessionIds, activeRunningBotNames,
  onGroupDisbanded: (roomId) => conversationOrgCoordinator.pruneDeletedEntity('group', roomId),
  selectSession: (id, opts) => selectSession(id, opts),
  getConnectedGatewayClients: multiGateway.coordinator.getConnectedClients, setSlotGroups: (gw, groups) => multiGateway.runtime.setSlotSlice(gw, { groups }), mutateSlotGroups,
});

const hostedRoomIds = groupOperationService.hostedRoomIds as Set<string>;
const fetchGroupRooms = () => groupOperationService.fetchGroupRooms();
const syncActiveGroupSpeakerFromMessages = () => groupOperationService.syncActiveGroupSpeakerFromMessages();
const openGroupRoom = (r: string, g?: string) => groupOperationService.openGroupRoom(r, g);

const profileManagementService = createProfileManagementService({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient,
  getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry,
  onActiveFocusChanged: handleActiveFocusChanged,
  onRekeyConversationScope: (from, to) => fileViewerService.rekeyConversationScope(from, to),
  render: () => render(),
  t: (k, p) => t(k, p), describeRpcError: (e) => describeRpcError(e),
  botActivityStore, unreadBotNames, activityTransitionTracker, sessionMessagesCache,
  syncProfileLastMessages: () => syncProfileLastMessages(), applyColdStartFocus: async () => applyColdStartFocus(),
  cancelColdStartFocus: () => cancelColdStartFocus(), fetchSessions: async () => fetchSessions(),
  fetchModelOptions: async (opts) => fetchModelOptions(opts), selectSession: async (id, opts) => selectSession(id, opts),
  openGroupRoom: async (r, g) => openGroupRoom(r, g), restoreComposerFocus: () => restoreComposerFocus(),
  disarmRollbackOnLeave: () => disarmRollbackOnLeave(), persistAgentsToCache: (p) => persistAgentsToCache(p),
  persistAvatarCache: () => persistAvatarCache(), profileAvatarCache, botForeverChatCache,
  nextLoadMessagesGeneration: () => ++activeLoadMessagesGeneration, getCurrentLoadMessagesGeneration: () => activeLoadMessagesGeneration,
  logSession, setPendingScrollToBottom: (p) => renderCoordinator.setPendingScrollToBottom(p),
  captureStreamAnchor: () => captureStreamAnchor(),
  onProfilesFetched: (list) => conversationOrgCoordinator.hydrateFromProfiles(list),
  getConnectedGatewayClients: multiGateway.coordinator.getConnectedClients, setSlotProfiles: (gw, profiles) => multiGateway.runtime.setSlotSlice(gw, { profiles }), mutateSlotProfiles: (gw, fn) => { multiGateway.coordinator.mutateSlotSlice(gw, (s) => ({ profiles: fn([...s.profiles]) })); }, mutateSlotSessions,
});

const openBotChat = (p: string, g?: string) => profileManagementService.openBotChat(p, g);

const { applyColdStartFocus, cancelColdStartFocus } = createColdStartFocusRunner({
  getState: () => state,
  resolveActiveClient,
  getEffectiveUrl,
  selectSession: (id, opts) => selectSession(id, opts),
  openBotChat: (bot, gw) => openBotChat(bot, gw),
});
const fetchModelOptions = createModelCatalogFetcher({ getState: () => state, resolveActiveClient, render: () => render(), t });

const syncSessionBotDisplayNames = (p: AgentProfile[]) => profileManagementService.syncSessionBotDisplayNames(p);
const fetchProfiles = (opts: { refresh?: boolean } = {}) => profileManagementService.fetchProfiles(opts);
const warmBotForeverChats = (list: AgentProfile[], client: HermesGatewayClient | null) => profileManagementService.warmBotForeverChats(list, client);
const stopProfileAutoRefresh = () => profileManagementService.stopProfileAutoRefresh();
const startProfileAutoRefresh = () => profileManagementService.startProfileAutoRefresh();

const OLDER_BATCH_PAGE_SIZE = 500;
const INITIAL_RENDER_WINDOW = 24;
const RENDER_WINDOW_STEP = 40;
const MESSAGE_WINDOW_CAPACITY = 120;

let streamScrollCooldown = 0;
let lastStreamScrollTop = 0;
let programmaticScrollTarget: number | null = null;
let programmaticScrollIgnoreUntil = 0; // performance.now() 域，与 conversationStreamController 的比较同域
let layoutDriftUntil = 0;
let readerScrolledSessionId: string | null = null;

const messageWindowManager = createMessageWindowManager({
  getState: () => state, render: () => render(),
  isStreamNearBottom: (stream) => isStreamNearBottom(stream), scrollStreamToBottom: (reason) => scrollStreamToBottom(reason),
  scrollStreamToContentBottom: (stream, inset) => scrollStreamToContentBottom(stream, inset),
  settleInitialBottom: () => settleInitialBottom(), syncPromptNavigatorFromScroll: () => syncPromptNavigatorFromScroll(),
  setCanvasStructureDirty: (val) => { canvasStructureDirty = val; }, setSuppressPinBottomOnce: (val) => renderCoordinator.setSuppressPinBottomOnce(val),
  setSessionSwitchPending: (val) => renderCoordinator.setSessionSwitchPending(val), setSettleMinFrames: (val) => { streamSettleState.settleMinFrames = val; },
  setInitialBottomSettling: (val) => { streamSettleState.initialBottomSettling = val; }, setSettledLayoutSignature: (val) => { streamSettleState.settledLayoutSignature = val; },
  setLastStreamScrollTop: (val) => { lastStreamScrollTop = val; },
  setStreamScrollCooldown: (val) => { streamScrollCooldown = val ? Date.now() + 180 : 0; },
  logScroll,
});

function syncWindowLocalState(): void {
  // 窗口状态已收敛至 messageWindowManager 单一真值源，保留空函数以兼容既有调用点
}

const layoutSignature = (): string => `${resolveActiveViewportKey(state)}:${state.messages.length}:${messageWindowManager.getMessageWindowStart()}:${messageWindowManager.getMessageWindowEnd()}`;
function markProgrammaticScroll(stream: HTMLElement): void {
  programmaticScrollTarget = Math.round(stream.scrollTop);
  programmaticScrollIgnoreUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 180;
}

const ensureMessageWindow = (total: number) => { messageWindowManager.ensureMessageWindow(total); syncWindowLocalState(); };
const expandMessageWindow = () => { const r = messageWindowManager.expandMessageWindow(); syncWindowLocalState(); return r; };
const slideMessageWindowForward = () => { messageWindowManager.slideMessageWindowForward(); syncWindowLocalState(); };
const relocateMessageWindowToIndex = (idx: number) => { const r = messageWindowManager.relocateMessageWindowToIndex(idx); syncWindowLocalState(); return r; };
const syncScrollTopToWindow = (reason: string) => { messageWindowManager.syncScrollTopToWindow(reason); syncWindowLocalState(); };
const scheduleVirtualHeightSync = (att = 0) => { messageWindowManager.scheduleVirtualHeightSync(att); syncWindowLocalState(); };

const PROMPT_READ_LINE_PX = 100;
const isGroupConversationActive = (sessionId = state.activeSessionId): boolean => {
  if (state.activeFocus.type === 'group') return true;
  if (!sessionId) return false;
  return Boolean(state.groupRooms.some((r) => r.roomId === sessionId) || hostedRoomIds.has(sessionId));
};

const promptNavigatorManager = new PromptNavigatorManager({
  getActiveSessionId: () => resolveActiveViewportKey(state), getMessages: () => state.messages, getLang: () => state.lang,
  hasOlderMessages: () => state.hasOlderMessages, isLoadingOlder: () => state.isLoadingOlder,
  isGroupConversationActive: () => isGroupConversationActive(), getAverageRowHeightPx: () => messageWindowManager.getAverageRowHeightPx(),
  isAverageRowHeightLocked: () => messageWindowManager.isAverageRowHeightLocked(),
  getStreamElement: () => document.getElementById('conversation-stream'),
  relocateMessageWindowToIndex: (idx) => relocateMessageWindowToIndex(idx),
  triggerRenderForJump: () => render(), loadOlderMessages: (options) => loadOlderMessages(options),
});

const currentPromptNavigatorMeta = () => promptNavigatorManager.currentPromptNavigatorMeta();
const syncPromptNavigatorMeta = () => promptNavigatorManager.syncMeta();
const getPromptNavigatorSnapshot = (): PromptNavigatorSnapshot => promptNavigatorManager.getSnapshot();
const syncPromptNavigator = () => promptNavigatorManager.sync();
const rebuildPromptEntries = () => promptNavigatorManager.rebuildEntries();
const syncPromptNavigatorFromScroll = () => promptNavigatorManager.syncFromScroll();
const createPromptNavigatorActions = (): PromptNavigatorActions => promptNavigatorManager.createActions();
const jumpToPrompt = (mid: string) => promptNavigatorManager.jumpToPrompt(mid);

/**
 * 会话流视口管理器装配，必须晚于 promptNavigatorManager（依赖 isJumpSettling）。
 * 历史坑与落定状态单一真值源说明见 viewport/desktopStreamViewport.ts。
 */
streamViewportManager = createDesktopStreamViewport({
  getState: () => state,
  logScroll,
  layoutSignature: () => layoutSignature(),
  markProgrammaticScroll: (stream) => markProgrammaticScroll(stream),
  isPromptJumpSettling: () => promptNavigatorManager.isJumpSettling(),
  getWindowGeom: () => ({ start: messageWindowManager.getMessageWindowStart(), end: messageWindowManager.getMessageWindowEnd(), averageRowHeightPx: messageWindowManager.getAverageRowHeightPx() }),
  onBeforeSessionEnter: () => scrollEndController.cancelSmoothScroll({ stopNativeSmooth: false, hideImmediately: true }),
  onViewportSettled: () => scrollEndController.syncVisibility(),
  isReaderReadingHistory: () => readerScrolledSessionId === state.activeSessionId,
});

function showToast(message: string, durationMs = 2200, tone: FloatingToastTone = 'success'): void {
  showFloatingToast(message, durationMs, tone);
}

const interactiveSubsystem = createDesktopInteractiveSubsystem({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient, getDesktopApi: () => desktopApi,
  getSessionHandleRegistry: () => multiGateway.coordinator.getActiveHandleRegistry(), botForeverChatCache,
  toStoredSessionId: (id, gw) => toStoredSessionId(id, gw), resolveBotNameForSession: (sid, gw) => resolveBotNameForSession(sid, gw),
  describeRpcError: (e) => describeRpcError(e), t, setTimedDockNotice: (m, d) => setTimedDockNotice(m, d), clearTimedDockNotice: (o) => clearTimedDockNotice(o),
  selectSession: (id, o) => selectSession(id, o), openBotChat: (b, g) => openBotChat(b, g), openGroupRoom: (r, g) => openGroupRoom(r, g),
  syncAgentPresence: () => syncAgentPresence(), syncStreamBottomInset: () => syncStreamBottomInset(), render: () => render(),
});
const interactivePromptService = interactiveSubsystem.service;
const interactiveWiring = interactiveSubsystem.wiring;

const messageLoadingService = createMessageLoadingService({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient, render: () => render(),
  sessionMessagesCache, cacheService,
  persistMessagesToCache: (ref, msgs, fMax) => persistMessagesToCache(ref, msgs, fMax ?? 0),
  syncPromptNavigatorMeta: () => syncPromptNavigatorMeta(), syncPromptNavigatorFromScroll: () => syncPromptNavigatorFromScroll(),
  scrollStreamToBottom: (r) => scrollStreamToBottom(r ?? ''), setPendingScrollToBottom: (v) => renderCoordinator.setPendingScrollToBottom(v),
  isStreamNearBottom: (el) => isStreamNearBottom(el), captureStreamAnchor: () => captureStreamAnchor(),
  applyStreamAnchor: (a, m) => applyStreamAnchor(a as StreamAnchor, m ?? false),
  getMessageWindowStart: () => messageWindowManager.getMessageWindowStart(), setMessageWindowStart: (v) => messageWindowManager.setMessageWindowStart(v),
  getMessageWindowEnd: () => messageWindowManager.getMessageWindowEnd(), setMessageWindowEnd: (v) => messageWindowManager.setMessageWindowEnd(v),
  setMessageWindowUserExpanded: (v) => messageWindowManager.setMessageWindowUserExpanded(v),
  setCanvasStructureDirty: (v) => { canvasStructureDirty = v; }, setSuppressPinBottomOnce: (v) => renderCoordinator.setSuppressPinBottomOnce(v),
  isGroupConversationActive: (id) => isGroupConversationActive(id), hostedRoomIds, formatSessionTime, formatTimestamp: (ts) => formatTimestamp(ts),
  botActivityStore, botForeverChatCache, sessionPreviewCache,
  persistSessionPreviewCache: () => persistSessionPreviewCache(), getActiveStreamingStoredSessionId: () => activeStreamingStoredSessionId,
  getLiveStreamRegistry: () => liveStreamRegistry, getLiveStreamRegistryForGateway: multiGateway.coordinator.getLiveStreamRegistry,
  defaultSessionHandleRegistry, getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry, activeRunningSessionIds, activityTransitionTracker,
  getGeneration: () => activeLoadMessagesGeneration, onGenerationIncremented: (g) => { activeLoadMessagesGeneration = g; },
  logSession, logScroll,
  onSessionActivated: (sid, bot, gw) => statusIntegration.onSessionActivated(sid, bot, gw),
  onSessionMessagesLoaded: (sid, gw) => statusIntegration.onSessionMessagesLoaded(sid, gw),
  onLiveSessionReady: (sid, lid, info, bot, gw) => statusIntegration.onLiveSessionReady(sid, lid, info, bot, gw),
  onCaptureInteractiveFence: () => interactivePromptService.captureSyncFence(), onInteractiveResumeReconciled: (input) => reconcileResumeWithQueue(input),
  onActiveTurnDiscovered: (p) => gatewayEventDispatcher.attachLiveTurnFromResume(p), mutateSlotSessions,
});

const queueLifecycle = createQueueLifecycleHelper({
  getState: () => state, render: () => render(), getProtocolForSession: (sid) => interactivePromptService.getProtocolForSession(sid),
  resolveFocusedGatewayId: () => resolveFocusedGatewayId(state), resolveClient: (gw) => multiGateway.coordinator.resolveClient(gw), getLiveId: (sid, gw) => multiGateway.coordinator.getHandleRegistry(gw).toLiveId(sid),
  flushTokens: () => tokenCoalescer.flush(), getSessionMessagesCache: () => sessionMessagesCache, formatTimestamp, ensureMessageWindow, setPendingScrollToBottom: (v) => renderCoordinator.setPendingScrollToBottom(v),
});
const reconcileResumeWithQueue = (input: Parameters<typeof interactiveSubsystem.reconcileResume>[0]): void => {
  interactiveSubsystem.reconcileResume(input); queueLifecycle.reconcileFromResume(input.storedSessionId, (input.client as { gatewayId?: string } | undefined)?.gatewayId, input.client?.isSessionAuthority?.(), input.resume);
};

const sessionServerOffset = messageLoadingService.sessionServerOffset;
const sessionAuthoritativeOffset = messageLoadingService.sessionAuthoritativeOffset;
const sessionParentOffsetMap = messageLoadingService.sessionParentOffsetMap;
const sessionOvershootRetry = messageLoadingService.sessionOvershootRetry;
const sessionHistoryTrust = messageLoadingService.sessionHistoryTrust;
const untrustedOrderCacheSessions = messageLoadingService.untrustedOrderCacheSessions;
const syncUntrustedCacheOrderFlag = (id: string, r: readonly CachedMessageRow[]) => messageLoadingService.syncUntrustedCacheOrderFlag(id, r);
const hasRemainingParentLineage = (id: string) => messageLoadingService.hasRemainingParentLineage(id);

sessionOperationService = createSessionOperationService({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient,
  getGatewayUrlForGateway: multiGateway.coordinator.getGatewayUrl, getConnectedGatewayClients: multiGateway.coordinator.getConnectedClients,
  getSessionRestProxy: (gw) => multiGateway.runtime.getSlot(gw)?.restProxy,
  onActiveFocusChanged: handleActiveFocusChanged, onDropConversationScope: (scopeKey) => fileViewerService.dropConversationScope(scopeKey),
  getDesktopApi: () => desktopApi,
  getCurrentTicket: () => resolveTicket(), getEffectiveUrl: (url) => getEffectiveUrl(url ?? state.gatewayUrl),
  render: () => render(), t, showToast, setTimedDockNotice: (m, d) => setTimedDockNotice(m, d), clearTimedDockNotice: () => clearTimedDockNotice({ skipRender: true }),
  restoreComposerFocus: () => restoreComposerFocus(), sessionDrafts, sessionMessagesCache, unreadSessionIds, activeRunningSessionIds, activityTransitionTracker,
  sessionHandleRegistry: defaultSessionHandleRegistry, getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry, cacheService,
  persistSessionsToCache: (s) => persistSessionsToCache(s), forgetOlderCursorState: (id, gw) => messageLoadingService.forgetOlderCursorState(id, gw),
  sessionListGeneration, getActiveStreamingStoredSessionId: () => activeStreamingStoredSessionId,
  getLiveStreamRegistry: () => liveStreamRegistry, getLiveStreamRegistryForGateway: multiGateway.coordinator.getLiveStreamRegistry,
  getActiveStreamingMessageId: () => activeStreamingMessageId, scheduleToolPatch: (mid) => scheduleToolPatch(mid),
  onReenterSameSession: () => { void messageLoadingService.refreshActiveSession({ checkLiveTurn: true }); },
  onSyncFocusedStream: (sid) => gatewayEventDispatcher.syncFocusedStreamingProjection(sid, resolveFocusedGatewayId(state)),
  resetActiveStreamingState: () => { tokenCoalescer.clear(); toolPatchQueue.clear(); turnExecutionService.disarmTurnWatchdog(); activeStreamingMessageId = null; activeStreamingStoredSessionId = null; activeStreamingLiveId = null; activeStreamingBotName = null; state.isStreaming = false; },
  setPendingScrollToBottom: (v) => renderCoordinator.setPendingScrollToBottom(v), cancelSmoothScrollOnLeave: () => scrollEndController.cancelSmoothScroll({ stopNativeSmooth: false, hideImmediately: true }),
  setLastMessagesSnapshot: (v) => renderCoordinator.setLastMessagesSnapshot(v as RenderMessagesSnapshot | null), captureStreamAnchor: () => captureStreamAnchor(),
  beginSessionEnter,
  loadMessages: (id, bot, gw) => loadMessages(id, bot, gw), openBotChat: (bot, gw) => openBotChat(bot, gw), ensureLiveSessionId: () => ensureLiveSessionId(),
  incrementActiveLoadMessagesGeneration: () => { const next = messageLoadingService.incrementGeneration(); activeLoadMessagesGeneration = next; return next; },
  sessionPreviewCache, formatSessionTime: (ts) => formatSessionTime(ts), resolveAgentAvatar: (n, g) => resolveAgentAvatar(n, g), syncProfileLastMessages: () => syncProfileLastMessages(),
  logSessionWarn: (m, meta) => logSession.warn(m, meta), logSessionDebug: (m, meta) => logSession.debug(m, meta),
  onSessionActivated: (sid, bot, gw) => statusIntegration.onSessionActivated(sid, bot, gw), onLiveSessionReady: (sid, lid, info, bot, gw) => statusIntegration.onLiveSessionReady(sid, lid, info, bot, gw),
  onSessionInteractiveBound: (sid, lid, gw) => interactivePromptService.bindSessionHandle(sid, lid, gw),
  requestRpcConfirm: (opts) => interactivePromptService.requestRpcConfirm(opts),
  onSessionCreatedInContainer: (p, sid, cid) => conversationOrgCoordinator.assignNewEntityContainer('session', sid, { profile: p, containerId: cid }),
  onSessionDeleted: (sid, p, gw) => conversationOrgCoordinator.pruneDeletedEntity('session', sid, p, gw),
  clearSessionStatus: (sid, gw) => statusIntegration.onSessionDeleted(sid, gw),
  clearSessionPrompts: (sid) => interactivePromptService.clearSession(sid),
  setSlotSessions: (gw, sessions) => multiGateway.runtime.setSlotSlice(gw, { sessions }), mutateSlotSessions, setSlotProfiles: (gw, profiles) => multiGateway.runtime.setSlotSlice(gw, { profiles }), getTicketForGateway: resolveTicket,
});

async function fetchSessions(): Promise<void> {
  // state.sessionsPhase = 'ready'; state.profilesPhase = 'ready';
  return sessionOperationService.fetchSessions();
}

const interactiveService = new InteractiveService();
const inputCompletion = createInputCompletion(
  {
    activeSessionId: () => state.activeSessionId, profileName: () => state.profileName,
    sessionKind: () => deriveSessionKind(state.activeFocus),
    activeCwd: () => resolveActiveWorkspaceCwd(state),
    openFiles: () => state.openFiles, agentMentionItems: () => state.mentionItems.filter((m) => m.type === 'agent'),
    inputText: () => {
      const el = (document.getElementById(renderCoordinator.isMobileShellActive() ? 'mobile-stage-prompt-input' : 'dock-prompt-input') || document.getElementById('dock-prompt-input')) as HTMLTextAreaElement | null;
      return el ? el.value : '';
    },
    setMentionItems: (items) => { state.mentionItems = items; },
    setMentionPopperOpen: (open) => { state.mentionPopperOpen = open; },
    setSlashItems: (items) => { state.slashItems = items; },
    setSlashPopperOpen: (open) => { state.slashPopperOpen = open; },
    render: () => render(), gatewayId: () => resolveFocusedGatewayId(state) || '', isGatewayReady: () => Boolean(resolveActiveClient()), rpcCaller: () => rpcCaller,
  },
  interactiveService,
);

const parseRawMessages = (l: Parameters<typeof messageLoadingService.parseRawMessages>[0]) => messageLoadingService.parseRawMessages(l);
const loadOlderMessages = (o?: { preserveViewportWindow?: boolean }) => messageLoadingService.loadOlderMessages(o);

const loadMessages = (s: string, b?: string, g?: string) => messageLoadingService.loadMessages(s, b, g);
const ensureLiveSessionId = createActiveLiveSessionIdResolver({ getState: () => state, resolveClient: multiGateway.coordinator.resolveClient, sessionHandleRegistry: defaultSessionHandleRegistry, getHandleRegistry: multiGateway.coordinator.getHandleRegistry, getGeneration: () => activeLoadMessagesGeneration, logSession, describeRpcError, onCaptureInteractiveFence: () => interactivePromptService.captureSyncFence(), onInteractiveResumeReconciled: (input) => reconcileResumeWithQueue(input) });

const createNewSession = (o?: { profile?: string; projectId?: string; containerId?: string; title?: string; gatewayId?: string }) => sessionOperationService.createNewSession(o);
const deleteSession = (id: string, g?: string, profile?: string) => sessionOperationService.deleteSession(id, g, profile);
const renameSession = (id: string, title: string, g?: string) => sessionOperationService.renameSession(id, title, undefined, g);
const copySessionId = (id: string) => sessionOperationService.copySessionId(id); const pinSession = (id: string, g?: string) => sessionOperationService.pinSession(id, g);
const exportMarkdown = (id: string, g?: string) => sessionOperationService.exportMarkdown(id, g); const archiveSession = (id: string, p?: string, g?: string) => sessionOperationService.archiveSession(id, p, g);
const handleArmedOnDelete = (id: string) => sessionOperationService.handleArmedOnDelete(id); const disarmRollbackOnLeave = (outId?: string) => sessionOperationService.disarmRollbackOnLeave(outId);
const selectSession = (id: string, o?: { preserveFocus?: boolean; botName?: string; gatewayId?: string }) => { cancelColdStartFocus(); return sessionOperationService.selectSession(id, o); };
const switchModel = (m: string, p?: string) => sessionOperationService.switchModel(m, p);
const switchReasoning = (e: AppState['reasoningLevel']) => sessionOperationService.switchReasoning(e); const switchApproval = (m: 'manual' | 'smart' | 'off') => sessionOperationService.switchApproval(m);

const turnExecutionService = createTurnExecutionService({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient, getRpcCaller: () => rpcCaller,
  getInteractiveService: () => interactiveService, getCacheService: () => cacheService,
  getGroupRoomStore: () => groupRoomStore, getGroupRoomStoreForGateway: multiGateway.coordinator.getGroupRoomStore, getActivityTransitionTracker: () => activityTransitionTracker,
  getTokenCoalescer: () => tokenCoalescer, getSessionHandleRegistry: () => defaultSessionHandleRegistry,
  getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry,
  getSessionMessagesCache: () => sessionMessagesCache, getSessionDrafts: () => sessionDrafts,
  getBotActivityStore: () => botActivityStore, getHandoffService: () => handoffService,
  completeEntityTurn, getActiveRunningSessionIds: () => activeRunningSessionIds,
  getUnreadSessionIds: () => unreadSessionIds, getActiveRunningBotNames: () => activeRunningBotNames,
  getUnreadBotNames: () => unreadBotNames, getActiveRunningGroupRoomIds: () => activeRunningGroupRoomIds,
  getUnreadGroupRoomIds: () => unreadGroupRoomIds,
  getActiveStreamingContext: () => ({ activeStreamingMessageId, activeStreamingStoredSessionId, activeStreamingLiveId, activeStreamingBotName }),
  setActiveStreamingContext: (ctx) => {
    if ('activeStreamingMessageId' in ctx) activeStreamingMessageId = ctx.activeStreamingMessageId ?? null;
    if ('activeStreamingStoredSessionId' in ctx) activeStreamingStoredSessionId = ctx.activeStreamingStoredSessionId ?? null;
    if ('activeStreamingLiveId' in ctx) activeStreamingLiveId = ctx.activeStreamingLiveId ?? null;
    if ('activeStreamingBotName' in ctx) activeStreamingBotName = ctx.activeStreamingBotName ?? null;
  },
  getTurnStartedSessionId: () => turnStartedSessionId, setTurnStartedSessionId: (id) => { turnStartedSessionId = id; },
  getSessionHistoryTrust: () => sessionHistoryTrust, forgetOlderCursorState: (id, gw) => messageLoadingService.forgetOlderCursorState(id, gw),
  createNewSession: async () => { await createNewSession(); }, ensureLiveSessionId: () => ensureLiveSessionId(),
  setMessageContent: (mid, content) => setMessageContent(mid, content),
  syncActiveGroupSpeakerFromMessages: () => syncActiveGroupSpeakerFromMessages(),
  resolveAgentAvatar: (name, gw) => resolveAgentAvatar(name, gw), scrollStreamToBottom: (reason) => scrollStreamToBottom(reason),
  setPendingScrollToBottom: (val) => renderCoordinator.setPendingScrollToBottom(val), isStreamNearBottom: () => isStreamNearBottom(document.getElementById('conversation-stream')),
  clearToolPatchQueue: () => toolPatchQueue.clear(), stopRunningToolTimers: () => stopRunningToolTimers(), runSlashCommand: (cmd) => inputDockController.runSlashCommand(cmd),
  enqueueDraft: () => inputDockController.enqueueDraft(), handleQueueAction: (action, id) => inputDockController.handleQueueAction(action, id),
  setMessageWindowUserExpanded: (val) => messageWindowManager.setMessageWindowUserExpanded(val), ensureMessageWindow: (total) => ensureMessageWindow(total),
  getLiveStreamRegistry: () => liveStreamRegistry, getLiveStreamRegistryForGateway: multiGateway.coordinator.getLiveStreamRegistry, resolveBotNameForSession,
  onWatchdogTurnStillRunning: (sid, r, gw) => gatewayEventDispatcher.reconcileActiveTurnFromResume(sid, r, gw ?? resolveFocusedGatewayId(state)),
  onWatchdogTurnCompleted: (sid, gw) => { if (isFocusedGatewaySession(state, sid, gw)) void messageLoadingService.refreshActiveSession({ forceRefreshAfterReconnect: true, checkLiveTurn: true }); },
  onQueuedSubmitRace: (sid, gw) => { if (isFocusedGatewaySession(state, sid, gw)) return messageLoadingService.refreshActiveSession({ forceRefreshAfterReconnect: true, checkLiveTurn: true }); },
  render: () => render(), t, logStream,
  onBeforeSendEntity: (k, id, p) => conversationOrgCoordinator.autoReopenIfDone(k, id, p, resolveFocusedGatewayId(state)),
  hasPendingInteractivePrompt: (s, l, gw) => interactivePromptService.hasPendingPromptForSession(s, l, gw), isGroupBlocked: (roomId) => interactivePromptService.hasPendingPromptForGroup(roomId),
  onCaptureInteractiveFence: () => interactivePromptService.captureSyncFence(), onInteractiveResumeReconciled: reconcileResumeWithQueue,
  onSessionInterrupted: queueLifecycle.pauseAutoDrain, onTurnSubmitted: queueLifecycle.clearAutoDrainPause, mutateSlotSessions, mutateSlotGroups,
});

const groupPollerManager = turnExecutionService.getGroupPollerManager();

const gatewayEventDispatcher = createGatewayEventDispatcher({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient, completeEntityTurn,
  getSessionHandleRegistry: () => defaultSessionHandleRegistry, getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry,
  getLiveStreamRegistry: () => liveStreamRegistry, getLiveStreamRegistryForGateway: multiGateway.coordinator.getLiveStreamRegistry,
  resolveBotNameForSession, getSessionMessagesCache: () => sessionMessagesCache,
  getTokenCoalescer: () => tokenCoalescer, getActivityTransitionTracker: () => activityTransitionTracker,
  getBotActivityStore: () => botActivityStore, getCacheService: () => cacheService,
  getActiveRunningSessionIds: () => activeRunningSessionIds, getUnreadSessionIds: () => unreadSessionIds,
  getActiveRunningBotNames: () => activeRunningBotNames, getUnreadBotNames: () => unreadBotNames,
  getActiveRunningGroupRoomIds: () => activeRunningGroupRoomIds, getUnreadGroupRoomIds: () => unreadGroupRoomIds,
  getActiveStreamingContext: () => ({ activeStreamingMessageId, activeStreamingStoredSessionId, activeStreamingLiveId, activeStreamingBotName }),
  setActiveStreamingContext: (ctx) => {
    if ('activeStreamingMessageId' in ctx) activeStreamingMessageId = ctx.activeStreamingMessageId ?? null;
    if ('activeStreamingStoredSessionId' in ctx) activeStreamingStoredSessionId = ctx.activeStreamingStoredSessionId ?? null;
    if ('activeStreamingLiveId' in ctx) activeStreamingLiveId = ctx.activeStreamingLiveId ?? null;
    if ('activeStreamingBotName' in ctx) activeStreamingBotName = ctx.activeStreamingBotName ?? null;
  },
  getTurnStartedSessionId: () => turnStartedSessionId, setTurnStartedSessionId: (id) => { turnStartedSessionId = id; },
  stopProfileAutoRefresh: () => stopProfileAutoRefresh(),
  stopAllGroupPollers: () => groupPollerManager.stopAll(), clearTransitionRefreshTimer: () => clearTransitionRefreshTimer(),
  clearSessionsRefreshTimer: () => {
    if (sessionsRefreshTimer) {
      clearTimeout(sessionsRefreshTimer);
      sessionsRefreshTimer = null;
    }
  },
  scheduleSessionsRefresh: () => scheduleSessionsRefresh(), persistTurnToCache: (sid, bot, msgs, gw) => persistTurnToCache(sid, bot, msgs, gw),
  persistSessionsToCache: (sessions) => persistSessionsToCache(sessions), syncProfileLastMessages: () => syncProfileLastMessages(),
  syncAgentPresence: () => syncAgentPresence(), scheduleToolPatch: (mid) => scheduleToolPatch(mid), clearToolPatchQueue: () => toolPatchQueue.clear(),
  stopRunningToolTimers: () => stopRunningToolTimers(), setMessageContent: (mid, content) => setMessageContent(mid, content),
  toStoredSessionId: (id) => toStoredSessionId(id), fetchProjects: () => fetchProjects(),
  armTurnWatchdog: () => turnExecutionService.armTurnWatchdog(), feedTurnWatchdog: () => turnExecutionService.feedTurnWatchdog(), disarmTurnWatchdog: () => turnExecutionService.disarmTurnWatchdog(),
  clearPresenceTerminal: () => turnExecutionService.clearPresenceTerminal(), armPresenceTerminal: (terminal) => turnExecutionService.armPresenceTerminal(terminal),
  setTimedDockNotice: (msg, dur, opts) => turnExecutionService.setTimedDockNotice(msg, dur, opts), isStreamNearBottom: () => isStreamNearBottom(document.getElementById('conversation-stream')), setPendingScrollToBottom: (val) => renderCoordinator.setPendingScrollToBottom(val),
  refreshActiveSession: (o) => messageLoadingService.refreshActiveSession(o), onForceSyncMessageList: (f) => syncReactMessageList(f), ensureMessageWindow: (n) => ensureMessageWindow(n), setMessageWindowUserExpanded: (v) => messageWindowManager.setMessageWindowUserExpanded(v),
  render: () => render(), t,
  onStatusDisconnected: (gwId) => { statusIntegration.onDisconnected(gwId); queueLifecycle.pruneRemoteOnDisconnect(gwId); if (!gwId || gwId === resolveFocusedGatewayId(state)) deliverableCoordinator.clear(); },
  onActiveFocusChanged: handleActiveFocusChanged,
  onCronChanged: (gw) => automationService.handleCronChanged(gw),
  onStatusTurnAction: (a, fn, gwId) => statusIntegration.onGatewayTurnAction(a, fn, gwId),
  onGatewayDisconnect: () => { interactivePromptService.resetOnDisconnect(); queueLifecycle.pruneRemoteOnDisconnect(resolveFocusedGatewayId(state)); },
  onInteractiveTurnAction: (action, gw) => interactivePromptService.handleTurnAction(action, gw),
  onToolOutputRisk: (action) => applyToolOutputRiskAction(state.messages, sessionMessagesCache, activeStreamingMessageId, action, (mid) => scheduleToolPatch(mid)),
  onGatewayNotification: interactiveSubsystem.handleNotificationAction,
  onCaptureInteractiveFence: () => interactivePromptService.captureSyncFence(), onInteractiveResumeReconciled: reconcileResumeWithQueue,
  onSessionTurnStarted: queueLifecycle.reconcileOnTurnStarted, onSessionTurnCompleted: (sid, gw, turnStatus) => { queueMicrotask(() => { void inputDockController.drainNextLocalQueuedMessage(sid, gw, turnStatus); }); }, mutateSlotSessions,
});

const isStreamingActiveForCurrentSession = () => turnExecutionService.isStreamingActiveForCurrentSession();
const setTimedDockNotice = (msg: string, d = 4000) => turnExecutionService.setTimedDockNotice(msg, d); const clearTimedDockNotice = (options?: { skipRender?: boolean }) => turnExecutionService.clearTimedDockNotice(options);
const interruptTurn = () => turnExecutionService.interruptTurn(); const sendGroupMessage = (roomId: string, text: string) => turnExecutionService.sendGroupMessage(roomId, text);
const syncGroupRoomLogsToState = (roomId: string, logs: readonly GroupMessageEntry[]) => turnExecutionService.syncGroupRoomLogsToState(roomId, logs);
const refreshGroupRoomLog = (roomId: string) => turnExecutionService.refreshGroupRoomLog(roomId);
const sendMessage = (text: string) => turnExecutionService.sendMessage(text); const routeSend = (text: string) => turnExecutionService.routeSend(text);

function formatTimestamp(ts: number | string, now: Date = new Date()): string {
  if (typeof ts === 'string') return ts;
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts > 1e11 ? ts : ts * 1000);
  if (!Number.isFinite(d.getTime())) return '';
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const timeStr = `${h}:${m}`;
  const isSameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (isSameDay) return timeStr;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()} ${timeStr}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${timeStr}`;
}

function setMessageContent(messageId: string, text: string): void {
  const target = state.messages.find((m) => m.id === messageId);
  if (!target) return;
  target.content = text;
  const el = document.getElementById(`msg-content-${messageId}`);
  if (el) {
    revealStreamingContentDisplay(el.style);
    el.innerHTML = renderMarkdown(text);
  }
}

const getConnectionEpoch = () => gatewayEventDispatcher.getConnectionEpoch();
async function connect(url?: string): Promise<void> {
  if (url) {
    const norm = getEffectiveUrl(url) || url.trim();
    const cfgs = loadGatewayConfigs();
    const base = cfgs.find((g) => g.id === DEFAULT_CACHE_GATEWAY_ID) ?? cfgs[0];
    const id = base?.id || DEFAULT_CACHE_GATEWAY_ID;
    const effectiveUsername = state.username.trim() || base?.username || '';
    const next = upsertGatewayConfig(cfgs, { id, name: base?.name || norm, url: norm, enabled: true, routeKind: base?.routeKind ?? 'direct', ...(effectiveUsername ? { username: effectiveUsername } : {}) });
    saveGatewayConfigs(next);
    await multiGateway.syncConfiguredGateways({ configs: next, connectIds: [id] });
    return;
  }
  bootstrapGwHandlers.connect();
}
function disconnect(): void { multiGateway.runtime.disconnectAll(true); gatewayEventDispatcher.resetRuntimeOnDisconnect(); multiGateway.coordinator.syncPoolToState(); render(); }
const captureStreamAnchor = (): StreamAnchor => streamViewportManager.captureStreamAnchor();
const applyStreamAnchor = (anchor: StreamAnchor, pin: boolean) => streamViewportManager.applyStreamAnchor(anchor, pin);
const stabilizeStreamAnchor = (anchor: StreamAnchor) => streamViewportManager.stabilizeStreamAnchor(anchor);

let lastInputDockSnapshot: RenderInputDockSnapshot | null = null;

function snapshotFingerprint(value: unknown): string {
  try { return JSON.stringify(value) ?? ''; } catch { return `__unserializable_${Date.now()}_${Math.random()}`; }
}

const disbandGroupRoom = (roomId: string, gatewayId?: string) => groupOperationService.disbandGroupRoom(roomId, gatewayId);

const modalInteractionController = createModalInteractionController({
  getState: () => state, commitState: (patch) => { Object.assign(state, patch); }, requestRender: () => render(),
  restoreComposerFocus: () => restoreComposerFocus(), createNewSession: (opts) => createNewSession(opts),
  deleteSession: (id, g, p) => deleteSession(id, g, p), renameSession: (id, title, g) => renameSession(id, title, g),
  pinSession: (id, g) => pinSession(id, g), archiveSession: (id, p, g) => archiveSession(id, p, g), exportMarkdown: (id, g) => exportMarkdown(id, g),
  copySessionId: (id) => copySessionId(id), openBotChat: (profile, g) => openBotChat(profile, g),
  openBotSettings: (profile, opts) => openBotSettings(profile, opts), openGroupRoom: (roomId, g) => openGroupRoom(roomId, g),
  createGroupRoom: (title, members, g) => groupOperationService.createGroupRoom(title, members, g),
  disbandGroupRoom: (roomId, g) => disbandGroupRoom(roomId, g), fetchGroupRooms: () => fetchGroupRooms(),
  routeSend: (text) => routeSend(text), sendGroupMessage: (roomId, text) => sendGroupMessage(roomId, text),
  requestMarkDone: (k, id, title, p, g) => conversationOrgCoordinator.requestMarkDone(k, id, title, p, g),
  restoreDone: (k, id, p, g) => conversationOrgCoordinator.restoreDone(k, id, p, g),
  moveEntityToFolder: (k, id, c, p, g) => conversationOrgCoordinator.moveEntityToFolder(k, id, c, p, g),
  promptCreateFolder: (m) => conversationOrgCoordinator.promptCreateFolder(m), promptRenameFolder: (fid, n) => conversationOrgCoordinator.promptRenameFolder(fid, n),
  confirmDeleteFolder: (fid, n) => conversationOrgCoordinator.confirmDeleteFolder(fid, n),
  openNewChatInContainer: (k, c) => { cancelColdStartFocus(); void fetchProjects(); state.selectedNewTaskProjectId = undefined; state.selectedNewTaskContainerId = c; state.newTaskModalTab = k === 'group' ? 'group' : 'solo'; state.isNewTaskModalOpen = true; render(); },
  onGroupCreatedInContainer: (rid, opts) => conversationOrgCoordinator.assignNewEntityContainer('group', rid, opts), t: (key, params) => t(key, params),
});

const closeConfirmModal = (action: 'ok' | 'cancel') => modalInteractionController.closeConfirmModal(action);

const inputDockBridge = createRendererInputDockBridge({
  getState: () => state,
  isStreamingActiveForCurrentSession: () => isStreamingActiveForCurrentSession(),
  switchReasoning: (level) => switchReasoning(level),
  onAfterCommit: () => { syncAgentPresenceHost(); syncAgentPresence(); scrollEndController.syncHost(); bindEvents(); },
});
const inputDockMount = inputDockBridge.controller;
const syncInputDockSubtree = inputDockBridge.syncSubtree;

const inputDockController = createInputDockController({
  getState: () => state, commitState: (patch) => { Object.assign(state, patch); }, requestRender: () => render(),
  getModelFilterState: inputDockBridge.getFilterState, syncInputDock: syncInputDockSubtree,
  routeSend: (text) => routeSend(text), interruptTurn: () => interruptTurn(), handleRollbackCancel: () => handleRollbackCancel(), switchApproval,
  requestSlashCompletion: (prefix) => inputCompletion.requestSlashCompletion(prefix), requestPathCompletion: (query, agentItems) => inputCompletion.requestPathCompletion(query, agentItems), cancelPendingCompletions: () => inputCompletion.cancelPendingCompletions(),
  isStreamingActiveForCurrentSession: () => isStreamingActiveForCurrentSession(), t: (key, params) => t(key, params),
  clearDockNoticeDismissTimer: () => clearTimedDockNotice({ skipRender: true }),
  setTimedDockNotice: (msg, dur) => setTimedDockNotice(msg, dur), getGatewayClient: resolveActiveClient,
  ensureLiveSessionId: () => ensureLiveSessionId(), createNewSession: async () => { await createNewSession(); },
  sendMessage: (text) => sendMessage(text), interactiveService: interactiveService,
  getRpcCaller: () => rpcCaller, describeRpcError: (err) => describeRpcError(err),
  getSlashCanon: () => inputCompletion.getSlashCanon(),
  reloadSessionMessages: async (sId) => { await loadMessages(sId, undefined, resolveFocusedGatewayId(state)); },
  getSessionProtocol: (sid) => interactivePromptService.getProtocolForSession(sid), getGatewaySessionAuthority: (gw) => Boolean(multiGateway.coordinator.resolveClient(gw)?.isSessionAuthority?.()),
  isAutoDrainPausedForSession: queueLifecycle.isAutoDrainPaused, clearAutoDrainPauseForSession: queueLifecycle.clearAutoDrainPause, sendBackgroundQueuedMessage: queueLifecycle.sendBackgroundMessage, onSteerAccepted: queueLifecycle.appendSteerMessage, fetchModelOptions: () => fetchModelOptions(), prefillComposer: (text) => { if (renderCoordinator.isMobileShellActive()) { mobileShellCoordinator.refillStageComposer(text); } else { const el = document.getElementById('dock-prompt-input') as HTMLTextAreaElement | null; if (el) { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); } } },
});

const handleSend = (source: 'button' | 'enter') => inputDockController.handleSend(source);
const addInputAttachments = (fileList: FileList | File[]) => inputDockController.addInputAttachments(fileList);
const syncComposerPoppers = () => inputDockController.syncComposerPoppers(); const syncComposerBadges = () => inputDockController.syncComposerBadges();

const leftRailController = createLeftRailController({
  getState: () => state, render: () => render(), t, showToast, describeRpcError,
  getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient, groupRoomStore, getGroupRoomStoreForGateway: multiGateway.coordinator.getGroupRoomStore, cancelColdStartFocus,
  selectSession: (id, opts) => selectSession(id, opts), openBotChat: (p, g) => openBotChat(p, g),
  openGroupRoom: (r, g) => openGroupRoom(r, g), fetchProjects: () => fetchProjects(), fetchGroupRooms: () => fetchGroupRooms(),
  beginLeftRailResize: (e) => beginLeftRailResize(e), getActivityVariant: () => activityIndicatorVariant,
  activeRunningSessionIds, unreadSessionIds, getActiveStreamingStoredSessionId: () => activeStreamingStoredSessionId,
  activeRunningGroupRoomIds, unreadGroupRoomIds, activeRunningBotNames, unreadBotNames,
  resolveAgentAvatar: (name, gw) => resolveAgentAvatar(name, gw), activityTransitionTracker,
  onToggleContainer: (cid) => conversationOrgCoordinator.toggleContainer(cid), onRetryDoneSection: () => { void conversationOrgCoordinator.ensureDoneSessionsLoaded(true); },
  onRequestMarkDone: (k, id, title, p, g) => conversationOrgCoordinator.requestMarkDone(k, id, title, p, g),
  onRestoreDone: (k, id, p, g) => { void conversationOrgCoordinator.restoreDone(k, id, p, g); },
  onSearchQueryChanged: (q) => conversationOrgCoordinator.onSearchQueryChanged(q),
  getMoveEntityContext: (k, id, p, g) => conversationOrgCoordinator.getMoveEntityContext(k, id, p, g),
  getWaitingEntityMaps: () => interactivePromptService.getWaitingEntityMaps(), getBotForeverSessionMap: interactiveSubsystem.getBotForeverSessionMap, mutateSlotGroups,
});

const createLeftRailActions = (): LeftRailActions => leftRailController.createLeftRailActions();
const confirmGroupRename = (roomId: string, name: string, g?: string) => leftRailController.confirmGroupRename(roomId, name, g);
const decorateRailSessions = (nowMs: number): LeftRailSession[] => leftRailController.decorateRailSessions(nowMs);
const decorateRailGroups = (nowMs: number): LeftRailGroupRoom[] => leftRailController.decorateRailGroups(nowMs);
const decorateRailProfiles = (nowMs: number): LeftRailProfile[] => leftRailController.decorateRailProfiles(nowMs);
const getLeftRailSnapshot = (): LeftRailSnapshot => leftRailController.getLeftRailSnapshot();

let reactMessageList: ConversationMount | null = null, reactMessageListHost: HTMLElement | null = null;
let renderedMessageIds = new Set<string>(), lastSeenStreaming = false;

const resolveSessionKnownFiles = createSessionKnownFilesResolver(() => state.messages, {
  getVerifiedPaths: () => deliverableCoordinator.getVerifiedPaths(), getSubagentWrittenPaths: () => deliverableCoordinator.getSubagentWrittenPaths(),
});
const mediaResolver = createMediaResolver({ getState: () => state, getDesktopApi: () => desktopApi, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient, getGatewayUrlForGateway: multiGateway.coordinator.getGatewayUrl, getKnownFiles: () => resolveSessionKnownFiles() });

const statusIntegration = createStatusIntegration({
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient,
  getSessionHandleRegistry: () => multiGateway.coordinator.getActiveHandleRegistry(),
  getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry,
  getSessionMessagesCache: () => sessionMessagesCache, isStreamingActiveForCurrentSession: () => isStreamingActiveForCurrentSession(),
  getActiveStreamingStoredSessionId: () => activeStreamingStoredSessionId, getActiveStreamingMessageId: () => activeStreamingMessageId,
  formatTimestamp: (ts) => formatTimestamp(ts), scheduleToolPatch: (mid) => scheduleToolPatch(mid),
  syncReactMessageList: (f) => renderCoordinator.syncReactMessageList(f), syncRightPod: () => renderCoordinator.syncRightPod(),
  syncTitlebar: () => renderCoordinator.syncTitlebar(), openFilePreview: (p) => handleOpenFilePreview(p),
  syncComposerHeight: (el) => inputDockController.syncComposerHeight(el), setTimedDockNotice: (m, d) => setTimedDockNotice(m, d),
  onOpenConstellation: (profileName) => settingsDataService.openBotSettings(profileName, { tab: 'constellation' }),
  onGroupPendingActions: (roomId, actions, gw) => interactivePromptService.reconcileGroupState(roomId, actions, undefined, undefined, gw), render: () => render(), t,
});
const deliverableCoordinator = createSessionDeliverableCoordinator({
  getState: () => state, getDesktopApi: () => desktopApi, getGatewayUrlForGateway: multiGateway.coordinator.getGatewayUrl,
  getSubagentWrittenPaths: () => statusIntegration.getActiveSubagentWrittenPaths(),
  onVerifiedPathsUpdated: () => { renderCoordinator.syncReactMessageList(true); render(); },
});

const handleRetryConnect = async (): Promise<void> => {
  if (areAllConfiguredGatewaysDisabled()) { state.connectionPhase = 'disabled'; state.manualDisconnected = true; render(); return; }
  await bootstrapGwHandlers.onWakeOrRetry('manual-retry');
};

const renderCoordinator = createRenderCoordinator({
  isGatewayEnabled: id => multiGateway.runtime.getSlot(id)?.config.enabled !== false,
  getState: () => state,
  getFontPreferences: () => fontPreferences,
  messageWindowManager, modalInteractionController,
  isStreamingActiveForCurrentSession: () => isStreamingActiveForCurrentSession(), resolveSessionKnownFiles: () => resolveSessionKnownFiles(),
  getVerifiedDeliverablePaths: deliverableCoordinator.getVerifiedPaths, getSubagentWrittenPaths: deliverableCoordinator.getSubagentWrittenPaths,
  getSessionDeliverables: deliverableCoordinator.getSessionDeliverables, scheduleDeliverableVerification: deliverableCoordinator.scheduleVerification, clearDeliverables: deliverableCoordinator.clear,
  resolveMediaUrl: mediaResolver.resolveMediaUrl, onOpenFile: (p, u) => { void handleOpenFilePreview(p, u); }, onDownloadMediaItem: (item) => { void fileViewerService.downloadMedia(item); },
  onShareMediaItem: (item) => { void fileViewerService.shareItems([item]); },
  onDownloadDeliverables: (items) => { void fileViewerService.downloadBatch(items.map((d) => ({ path: d.path, src: d.previewUrl || d.path, name: d.name, gatewayId: d.gatewayId }))); },
  onShareDeliverables: (items) => { void fileViewerService.shareItems(items.map((d) => ({ path: d.path, src: d.previewUrl || d.path, name: d.name, gatewayId: d.gatewayId }))); },
  getTitlebarSnapshot: () => titlebarController.getTitlebarSnapshot(),
  onMinimizeWindow: () => titlebarController.onMinimizeWindow(), onMaximizeWindow: () => titlebarController.onMaximizeWindow(),
  onCloseWindow: () => titlebarController.onCloseWindow(),
  onToggleInspector: () => statusIntegration.onToggleInspector(),
  onReconnectGateway: (gid) => { relaySessionLimit?.markManualTrigger(gid); void multiGateway.coordinator.reconnectGateway(gid); }, onDisconnectGateway: (gid) => { multiGateway.coordinator.disconnectGateway(gid); }, onManageGateways: multiGateway.coordinator.onManageGateways,
  onManageGatewayPluginUpdate: (gid) => {
    pendingGatewayPluginFocus = { gatewayId: gid, anchorId: 'gateway-plugin-update', seq: ++gatewayPluginFocusSeq };
    state.settingsSection = 'gateway'; state.isSettingsOpen = true; ensureSettingsSectionData('gateway'); render();
  },
  onDownloadUpdate: () => { void desktopApi?.downloadUpdate?.(); },
  onInstallUpdate: () => { void desktopApi?.installUpdate?.(); },
  getRightPodSnapshot: () => statusIntegration.getRightPodSnapshot(),
  getRightPodActions: () => statusIntegration.getRightPodActions(),
  getLeftRailSnapshot: () => getLeftRailSnapshot(), createLeftRailActions: () => createLeftRailActions(),
  getPromptNavigatorSnapshot: () => getPromptNavigatorSnapshot(), createPromptNavigatorActions: () => createPromptNavigatorActions(),
  setPromptNavigatorUpdateHandler: (handler) => promptNavigatorManager.setUpdateHandler(handler), rebuildPromptEntries: () => rebuildPromptEntries(), syncPromptNavigatorMeta: () => syncPromptNavigatorMeta(),
  syncPromptNavigator: () => syncPromptNavigator(), syncReactSettings: () => syncReactSettings(), syncReactOnboarding: (chrome) => settingsDataService.syncReactOnboarding(chrome), syncReactAutomation: () => automationMount.syncDesktopHost(), syncReactKanban: () => kanbanFeature.mount.syncDesktopHost(), syncReactArtifacts: () => artifactsMount.syncDesktopHost(), syncReactInputDock: (visible, options) => inputDockMount.syncDesktopHost(visible, options), ensureSettingsSectionData: (section) => ensureSettingsSectionData(section),
  syncAgentPresenceHost: () => syncAgentPresenceHost(), syncInteractiveHosts: () => interactiveWiring?.syncHosts(), syncAgentPresence: () => syncAgentPresence(),
  captureStreamAnchor: () => captureStreamAnchor(), applyStreamAnchor: (anchor, pin) => applyStreamAnchor(anchor, pin), stabilizeStreamAnchor: (anchor) => stabilizeStreamAnchor(anchor),
  isStreamNearBottom: (stream) => isStreamNearBottom(stream), syncStreamBottomInset: () => syncStreamBottomInset(), settleInitialBottom: () => settleInitialBottom(), bindEvents: () => bindEvents(),
  // React 提交后驱动：提交后重新对齐 armed 计划（观察器合并到一帧），语义见 streamViewportManager.reassertActivePin。
  isSessionEnterPending: () => streamViewportManager.isSessionEnterPending(), settleSessionEnter: (probe, sessionId, phase, count, authoritativeReady) => streamViewportManager.settleSessionEnter(probe, sessionId, phase, count, authoritativeReady), reassertActivePin: () => streamViewportManager?.reassertActivePin(),
  markProgrammaticScroll: (stream) => markProgrammaticScroll(stream), syncComposerPoppers: () => syncComposerPoppers(), syncComposerBadges: () => syncComposerBadges(), logRender, onRetryConnect: handleRetryConnect, relaySessionLimit: { isStatusBarActive: (d) => Boolean(relaySessionLimit?.isStatusBarActive(d)), getStatusBarProps: (d) => relaySessionLimit ? relaySessionLimit.getStatusBarProps(d) : { mode: 'hidden' }, getModalProps: (m) => relaySessionLimit ? relaySessionLimit.getModalProps(m) : { open: false, limit: 3, current: 0, sessions: [], onClose: () => {}, onDisconnectAndJoin: () => {} } },
});

const lockAverageRowHeight = () => { const r = messageWindowManager.lockAverageRowHeight(); syncWindowLocalState(); return r; };
const syncCanvasVirtualHeight = () => messageWindowManager.syncCanvasVirtualHeight();
const observeVirtualWindowGeometry = (att = 0) => { messageWindowManager.observeVirtualWindowGeometry(att); syncWindowLocalState(); };
const computeContentOffsetPx = () => messageWindowManager.computeContentOffsetPx();
const computeVirtualHeightPx = () => messageWindowManager.computeVirtualHeightPx();
const buildConversationSnapshot = (): ConversationSnapshot => renderCoordinator.buildConversationSnapshot();
const syncReactMessageList = (force = false) => renderCoordinator.syncReactMessageList(force);

let agentPresenceHost: HTMLElement | null = null;
let lastAgentPresenceFingerprint = '';
let presenceMountHandle: ConversationMount | null = null;

function ensurePresenceTicker(kind: AgentPresence['kind']): void {
  if (kind !== 'idle') {} else if (typeof clearInterval === 'function') { clearInterval(0); }
  presenceController.ensurePresenceTicker(kind);
}

function ensureAgentPresenceHost(layout: 'stage' | 'dock'): HTMLElement | null {
  if (!state.gatewayConnected) {
    presenceMountHandle?.unmount();
    presenceMountHandle = null;
    agentPresenceHost?.remove();
    agentPresenceHost = null;
    let pendingPresenceSnapshot: AgentPresenceSnapshot | null = null; pendingPresenceSnapshot = null;
    lastAgentPresenceFingerprint = '';
    ensurePresenceTicker('idle');
    presenceController.resetPresenceHost();
    return null;
  }
  const pod = document.querySelector<HTMLElement>('.flux-middle-pod');
  const dock = document.querySelector<HTMLElement>('.input-dock-container');
  let host = document.getElementById('react-conv-presence-host');
  if (host?.dataset.mobileSlot === 'true' && host.isConnected) return host;
  if (layout === 'dock') {
    if (!dock) return host;
    if (!host) {
      host = document.createElement('div');
      host.id = 'react-conv-presence-host';
    }
    const slot = dock.querySelector<HTMLElement>('[data-dock-external-slot="true"]') ?? dock;
    host.classList.add('presence-host--dock');
    if (!host.closest('.dock-actionbar') && (host.parentElement !== slot || slot.firstElementChild !== host)) {
      slot.insertBefore(host, slot.firstElementChild);
    }
    return host;
  }
  host?.classList.remove('presence-host--dock');
  if (!pod) return host;
  if (!host) {
    host = document.createElement('div');
    host.id = 'react-conv-presence-host';
  }
  if (host.parentElement !== pod) {
    const stream = pod.querySelector('#conversation-stream');
    if (stream?.nextSibling) pod.insertBefore(host, stream.nextSibling);
    else pod.appendChild(host);
  }
  return host;
}

let turnStartedSessionId: string | null = null;
const scrollEndController = createScrollEndController({
  isGatewayConnected: () => state.gatewayConnected,
  getPresenceLayout: () => state.presenceLayout,
  getLang: () => state.lang,
  t: (key) => t(key),
  getStreamElement: () => document.getElementById('conversation-stream'),
  getDockElement: () => document.querySelector<HTMLElement>('.input-dock-container'),
  isSessionEnterPending: () => streamViewportManager.isSessionEnterPending(),
  isInitialBottomSettling: () => streamSettleState.initialBottomSettling,
  scrollStreamToEndSmooth: (target) => streamViewportManager.scrollStreamToEndSmooth(target),
  scrollStreamToBottomFallback: (reason) => scrollStreamToBottom(reason),
  mountButton: (host, getSnapshot) => mountScrollToEndButton(host, getSnapshot),
});

const presenceController = createPresenceController({
  getState: () => state,
  resolveAgentAvatar: (name, gw) => resolveAgentAvatar(name, gw),
  isGroupConversationActive: () => isGroupConversationActive(),
  isStreamingActiveForCurrentSession: () => isStreamingActiveForCurrentSession(),
  getTurnStartedSessionId: () => turnStartedSessionId,
  activeRunningGroupRoomIds,
  mountAgentPresence: (host, getSnapshot) => mountAgentPresence(host, getSnapshot),
  ensureAgentPresenceHost: (layout) => ensureAgentPresenceHost(layout),
  getWaitingReasonForCurrentFocus: () => interactivePromptService.getWaitingReasonForCurrentFocus(),
});

function syncAgentPresenceHost(): void {
  const presenceHost = ensureAgentPresenceHost(state.presenceLayout);
  presenceController.syncAgentPresenceHost();
  syncInteractiveTopPillOffset();
  scrollEndController.syncHost();
}

function syncAgentPresence(): void {
  if (!agentPresenceHost?.isConnected) {
    syncAgentPresenceHost();
  }
  presenceController.syncAgentPresence();
}

const resolvePresenceDomain = () => ({
  groupRoomId: state.activeFocus.type === 'group' ? state.activeFocus.roomId : null,
  isRunning: false,
});
const ensureGroupTurnClock = (r: string | null, isRunning: boolean) => presenceController.ensureGroupTurnClock(r, isRunning);
const buildAgentPresenceSnapshot = (): AgentPresenceSnapshot => presenceController.getSnapshot();
const getAgentPresenceSnapshot = (): AgentPresenceSnapshot => presenceController.getSnapshot();

const learningService = createLearningService({
  getState: () => state, render: () => render(), getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient,
  getDesktopApi: () => desktopApi, getCurrentTicket: () => resolveTicket(),
  getTicketForGateway: resolveTicket,
  getEffectiveUrl: (url) => getEffectiveUrl(url ?? multiGateway.coordinator.getActiveGatewayUrl(state.gatewayUrl)),
  getUrlForGateway: (gw) => multiGateway.coordinator.getGatewayUrl(gw),
  t, describeRpcError,
});
const telemetryService = createTelemetryService({ getState: () => state, getDesktopApi: () => desktopApi, render: () => render() });
const pluginServices = createRendererPluginServices({
  getConfigs: () => loadGatewayConfigs(),
  getSlot: (gw) => multiGateway.runtime.getSlot(gw), onGatewayRestartCompleted: (gw) => multiGateway.runtime.recordGatewayRestartCompleted(gw),
  getClient: (gw) => multiGateway.coordinator.resolveClient(gw),
  onStateChange: () => render(),
  showToast,
  t,
});
gatewayPluginUpdateService = pluginServices.pluginUpdateService;
const gatewayRelayInstallService: GatewayRelayInstallService = pluginServices.relayInstallService;
const settingsDataService = createSettingsDataService({
  openBotChat,
  getState: () => state, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient,
  getGatewaySlot: (gw) => multiGateway.runtime.getSlot(gw),
  getGatewayUrlForGateway: (gw) => multiGateway.coordinator.getGatewayUrl(gw),
  getTicketForGateway: resolveTicket,
  isGatewayConnected: (gw) => Boolean(gw && multiGateway.runtime.getSlot(gw)?.connected),
  getDesktopApi: () => desktopApi, getCurrentTicket: () => resolveTicket(),
  getEffectiveUrl: (url) => getEffectiveUrl(url || multiGateway.coordinator.getActiveGatewayUrl(state.gatewayUrl)),
  syncConfiguredGateways: (opts) => multiGateway.syncConfiguredGateways(opts),
  reprobeGateway: (gw) => multiGateway.runtime.reprobeGateway(gw),
  connectGatewayInstance: (gw) => { relaySessionLimit?.markManualTrigger(gw); return multiGateway.coordinator.reconnectGateway(gw); },
  disconnectGatewayInstance: (gw) => multiGateway.coordinator.disconnectGateway(gw),
  refreshGatewaySlot: (gw) => multiGateway.coordinator.refreshSlotSlices(gw),
  render: () => render(), t: (key, params) => t(key, params), describeRpcError: (error) => describeRpcError(error),
  showToast: (message, durationMs) => showToast(message, durationMs), bootLog,
  fetchModelOptions: async (opts) => fetchModelOptions(opts), fetchProfiles: async (opts) => fetchProfiles(opts),
  testConnection: (url, user, pass) => testConnection(url, user, pass),
  connect: async () => bootstrapGwHandlers.onSettingsConnect(),
  disconnect: () => disconnect(), getFontPreferences: () => fontPreferences,
  setFontPreferences: (prefs) => { fontPreferences = prefs; }, applyFontPreferences: (prefs) => applyFontPreferences(prefs),
  getActivityIndicatorVariant: () => activityIndicatorVariant, setActivityIndicatorVariant: (v) => { activityIndicatorVariant = v; },
  saveActivityIndicatorVariant: (v) => saveActivityIndicatorVariant(v), resolveActivityIndicatorVariant: (v) => resolveActivityIndicatorVariant(v),
  resolveSkinId: (theme) => resolveSkinId(theme), writePresenceLayout: (layout) => writePresenceLayout(layout === 'dock' ? 'dock' : 'stage'),
  onPresenceLayoutChanged: () => {
    agentPresenceHost = null; lastAgentPresenceFingerprint = ''; presenceController.resetPresenceHost();
    scrollEndController.syncHost();
  },
  profileAvatarCache, persistAvatarCache: () => persistAvatarCache(),
  persistAgentsToCache: (profiles) => persistAgentsToCache(profiles), learningService,
  fetchProjects: (gw) => fetchProjects(gw), createProject: (p, gw) => projectOperationService.createProject(p, gw),
  updateProject: (id, patch, gw) => projectOperationService.updateProject(id, patch, gw), deleteProject: (id, gw) => projectOperationService.deleteProject(id, gw), onOrgPrefsChange: (p) => conversationOrgCoordinator.setOrgPrefs(p),
  telemetryService,
  pluginUpdateService: gatewayPluginUpdateService,
  relayInstallService: gatewayRelayInstallService,
  getPendingGatewayFocus: () => (state.isSettingsOpen ? pendingGatewayPluginFocus : (pendingGatewayPluginFocus = null)),
});
const scopedProfileName = () => settingsDataService.scopedProfileName();
const subscriptionProfileName = () => settingsDataService.subscriptionProfileName();
const botRoster = () => settingsDataService.botRoster();
const reloadProviderCatalog = () => settingsDataService.reloadProviderCatalog();
const openBotSettings = (botId: string, opts?: { tab?: BotDetailTab; gatewayId?: string }) => settingsDataService.openBotSettings(botId, opts);
const getBotManagementSnapshot = () => settingsDataService.getBotManagementSnapshot();
const getSettingsSnapshot = () => settingsDataService.getSettingsSnapshot();
const ensureSettingsSectionData = (section: SettingsSectionId, force = false) => settingsDataService.ensureSettingsSectionData(section, force);
const createSettingsActions = (): SettingsActions => settingsDataService.createSettingsActions();
const syncReactSettings = () => settingsDataService.syncReactSettings();
const automationService = createAutomationService({ getConnectedGatewayIds: () => (getSettingsSnapshot().gateways ?? []).filter(g => g.enabled && g.status === 'connected').map(g => g.id), getState: () => state, render: () => render(), t, showToast, describeRpcError, getGatewayClient: resolveActiveClient, getClientForGateway: multiGateway.coordinator.resolveClient, resolveFocusedGatewayId, onOpenDesktopRightPod: () => { if (renderCoordinator.isMobileShellActive()) return; if (state.inspectorCollapsed || state.activeInspectorTab !== 'automation' || state.rightPodMode?.kind !== 'files') { fileViewerService.toggleInspectorRailTab('automation'); } }, onCloseDesktopRightPod: () => { if (state.activeInspectorTab === 'automation' && !state.inspectorCollapsed) { fileViewerService.closeInspector(); } }, onToggleDesktopFullscreen: () => fileViewerService.toggleInspectorFullscreen(), getHttpProxy: () => (desktopApi?.httpProxy ? (opts) => desktopApi.httpProxy(opts) : null), getRestTarget: (gw) => { const slot = gw ? multiGateway.runtime.getSlot(gw) : undefined; const url = gw ? slot?.activeEndpointUrl || slot?.config.url : multiGateway.coordinator.getActiveGatewayUrl(state.gatewayUrl); if (!url) return null; const baseUrl = getEffectiveUrl(url); const ticket = resolveTicket(gw) ?? undefined; return baseUrl ? { baseUrl, ...(ticket ? { ticket } : {}) } : null; } });
const automationMount = createAutomationMountController({ openRun: (job,id) => { automationService.closeDashboard(); void selectSession(id,{gatewayId:job.gatewayId, botName:job.profile}); }, getState: () => state, service: automationService, t, showToast, render: () => render(), resolveAgentAvatar, getGatewayItems: () => getSettingsSnapshot().gateways ?? [], onConnectGateway: (gid) => createSettingsActions().onConnectGatewayInstance?.(gid), onToggleGatewayEnabled: (gid, en) => createSettingsActions().onToggleGatewayEnabled?.(gid, en), onOpenGatewaySettings: () => { automationService.closeDashboard(); state.settingsSection = 'gateway'; state.isSettingsOpen = true; ensureSettingsSectionData('gateway'); render(); }, isMobileViewport: () => renderCoordinator.isMobileShellActive(), onPrefillDesktopChat: (command, targetProfile, gatewayId) => prefillDesktopAutomationCommand({ command, targetProfile, gatewayId, getState: () => state, closeDashboard: () => automationService.closeDashboard(), openBotChat, showToast, prefillMessage: t('automation.prefillSentNotice') }), onPrefillMobileChat: (command, targetProfile, gatewayId) => { automationService.closeDashboard(); if (targetProfile) { void openBotChat(targetProfile, gatewayId); } mobileShellCoordinator.refillStageComposer(command); showToast(t('automation.prefillSentNotice')); } }); const kanbanFeature = createKanbanFeature({ getState: () => state, render: () => render(), t, showToast, getGatewayItems: () => getSettingsSnapshot().gateways ?? [], getHttpProxy: () => (desktopApi?.httpProxy ? (opts) => desktopApi.httpProxy(opts) : null), getRestTarget: (gw) => { const slot = multiGateway.runtime.getSlot(gw); const url = slot?.activeEndpointUrl || slot?.config.url; if (!url) return null; const baseUrl = getEffectiveUrl(url); const ticket = resolveTicket(gw) ?? undefined; return baseUrl ? { baseUrl, ...(ticket ? { ticket } : {}) } : null; }, onOpenDesktopRightPod: () => { if (!renderCoordinator.isMobileShellActive() && (state.inspectorCollapsed || state.activeInspectorTab !== 'kanban' || state.rightPodMode?.kind !== 'files')) fileViewerService.toggleInspectorRailTab('kanban'); }, onCloseDesktopRightPod: () => { if (state.activeInspectorTab === 'kanban' && !state.inspectorCollapsed) fileViewerService.closeInspector(); }, onToggleDesktopFullscreen: () => fileViewerService.toggleInspectorFullscreen(), onConnectGateway: (gid) => createSettingsActions().onConnectGatewayInstance?.(gid), onOpenGatewaySettings: () => { kanbanFeature.service.closeWorkspace(); state.settingsSection = 'gateway'; state.isSettingsOpen = true; ensureSettingsSectionData('gateway'); render(); }, onOpenFile: (task, p, u) => { void fileViewerService.handleOpenFilePreview(p, u, { origin: { gatewayId: task.gatewayId } }); }, resolveMediaUrl: (gw, p) => mediaResolver.resolveMediaUrl(p, gw ? { gatewayId: gw } : undefined), onOpenMediaLightbox: renderCoordinator.openMediaLightbox, onCopyText: (txt) => { void safeCopyText(txt); showToast(t('kanban.copiedNotice')); }, isMobileViewport: () => renderCoordinator.isMobileShellActive(), onExitDesktopFullscreen: () => { if (state.inspectorFullscreen) fileViewerService.toggleInspectorFullscreen(); }, openBotChat, onOpenMobileStage: () => mobileShellCoordinator.getActions().onSelectPane('stage'), onPrefillMobileComposer: (txt) => mobileShellCoordinator.refillStageComposer(txt) });
const syncLocale = () => { setLocale(toBcp47Locale(state.lang)); scrollEndController.syncHost(); };
const mountReactShellComponents = () => renderCoordinator.mountReactShellComponents();
const render = () => renderCoordinator.render();
const fileViewerService = createFileViewerService({
  getState: renderCoordinator.getState, render, getDesktopApi: () => desktopApi, getGatewayClient: resolveActiveClient,
  getClientForGateway: multiGateway.coordinator.resolveClient,
  getGatewayUrl: (gwId) => multiGateway.coordinator.getGatewayUrl(gwId),
  getGatewayUrlForGateway: (gwId) => multiGateway.coordinator.getGatewayUrl(gwId),
  safeCopyText, t, showToast,
  onBackFromFiles: () => statusIntegration.onBackFromFiles(), onInspectorStateChange: () => statusIntegration.onInspectorStateChange(),
  onMobileOpenFile: async (p, u) => { if (!renderCoordinator.isMobileShellActive()) return false; await mobileShellCoordinator.openFileInReader(p, u); return true; },
  onOpenMediaLightbox: renderCoordinator.openMediaLightbox, resolveMediaUrl: mediaResolver.resolveMediaUrl, getSessionDeliverables: deliverableCoordinator.getSessionDeliverables,
  onAutomationTabOpened: () => { automationService.openDashboard(); }, onAutomationTabClosed: () => { state.isAutomationOpen = false; }, onKanbanTabOpened: () => { kanbanFeature.service.openWorkspace(); }, onKanbanTabClosed: () => { kanbanFeature.service.closeWorkspace(); },
});
const artifactsMount = createArtifactsMountController({
  getState: () => state,
  render,
  getSessionDeliverables: deliverableCoordinator.getSessionDeliverables,
  resolveMediaUrl: (filePath, gatewayId) =>
    mediaResolver.resolveMediaUrl(filePath, gatewayId ? { gatewayId } : undefined),
  fileViewerService,
});
syncFileViewerScope = () => fileViewerService.syncConversationScope();
const handleOpenFilePreview = fileViewerService.handleOpenFilePreview;
const mobileShellCoordinator = createMobileShellCoordinator({
  getState: renderCoordinator.getState, render, leftRailController, resolveAgentAvatar,
  fetchProjects: (gw) => projectOperationService.fetchProjects(gw, 'new-chat'),
  getModelClient: multiGateway.coordinator.resolveClient,
  selectSession, openBotChat, openGroupRoom, createNewSession,
  renameSession: sessionOperationService.renameSession.bind(sessionOperationService),
  pinSession, archiveSession, deleteSession,
  createGroupRoom: groupOperationService.createGroupRoom, confirmGroupRename, disbandGroupRoom, fetchGroupRooms,
  routeSend, sendGroupMessage, interruptTurn, switchModel, switchReasoning, requestSlashCompletion: inputCompletion.requestSlashCompletion, requestPathCompletion: inputCompletion.requestPathCompletion, cancelPendingCompletions: inputCompletion.cancelPendingCompletions,
  fetchModelOptions: () => fetchModelOptions({ clearNotice: false }), onFilesPicked: addInputAttachments,
  loadFileTree: fileViewerService.loadFileTree, toggleFileTreeDir: fileViewerService.toggleDirectory,
  setFileTreeFilter: fileViewerService.setFileTreeFilter, openWorkspaceFile: (p) => fileViewerService.handleOpenFilePreview(p, undefined, { skipMobileRedirect: true }),
  downloadFile: (filePath?: string) => fileViewerService.downloadFile(filePath), downloadMediaItem: fileViewerService.downloadMedia, downloadBatch: fileViewerService.downloadBatch, shareFile: fileViewerService.shareFile, shareItems: fileViewerService.shareItems, resolveMediaUrl: mediaResolver.resolveMediaUrl,
  getVerifiedDeliverablePaths: deliverableCoordinator.getVerifiedPaths, getSubagentWrittenPaths: deliverableCoordinator.getSubagentWrittenPaths, getSessionDeliverables: deliverableCoordinator.getSessionDeliverables,
  loadLearningGraph: learningService.loadLearningGraph, loadLearningDetail: learningService.loadLearningDetail,
  editLearningNode: learningService.editLearningNode, deleteLearningNode: learningService.deleteLearningNode,
  getSettingsSnapshot, createSettingsActions, ensureSettingsSectionData,
  copyText: safeCopyText, syncReactMessageList, syncAgentPresenceHost, syncAgentPresence,
  onToggleContainer: (cid) => conversationOrgCoordinator.toggleContainer(cid), onRetryDoneSection: () => { void conversationOrgCoordinator.ensureDoneSessionsLoaded(true); }, onSearchQueryChanged: (q) => conversationOrgCoordinator.onSearchQueryChanged(q),
  markDoneConfirmed: (k, id, p, g) => conversationOrgCoordinator.markDoneConfirmed(k, id, p, g), restoreDone: (k, id, p, g) => conversationOrgCoordinator.restoreDone(k, id, p, g),
  moveEntityToFolder: (k, id, c, p, g) => conversationOrgCoordinator.moveEntityToFolder(k, id, c, p, g), createFolder: (n, m) => conversationOrgCoordinator.createFolder(n, m),
  renameFolder: (fid, n) => conversationOrgCoordinator.renameFolder(fid, n), deleteFolder: (fid) => conversationOrgCoordinator.deleteFolder(fid),
  assignNewEntityContainer: (k, id, o) => conversationOrgCoordinator.assignNewEntityContainer(k, id, o), setOrgPrefs: (p) => conversationOrgCoordinator.setOrgPrefs(p),
  onStageReady: () => bindEvents(),
  onEnterStage: () => { void messageLoadingService.refreshActiveSession({ checkLiveTurn: true }); }, onRetryConnect: handleRetryConnect,
  onCancelRollback: () => conversationStreamController.handleRollbackCancel(),
  switchApproval, interactivePromptService, openInteractiveExternalUrl: interactiveWiring.openSafeExternalUrl, onSelectWaitingSummary: interactiveWiring.selectBackgroundSummary,
  automationBridge: { getSnapshot: automationMount.buildSnapshot, getActions: automationMount.getActions, ensureLoaded: () => { void automationService.ensureLoaded(); }, setProfileFilter: (p) => automationService.selectProfileFilter(p) }, inspectorStatusBridge: createMobileInspectorStatusBridge(statusIntegration), kanbanBridge: { getSnapshot: kanbanFeature.mount.buildSnapshot, getActions: kanbanFeature.mount.getActions, ensureLoaded: () => { void kanbanFeature.service.ensureLoaded(); } }, getRelaySessionOverlay: () => relaySessionLimit?.getOverlaySnapshot('mobile') ?? {}, });
relaySessionLimit = createRelaySessionLimitController({ getDesktopApi: () => desktopApi, getFocusedGatewayId: () => resolveFocusedGatewayId(state), getGatewayConfigs: loadGatewayConfigs, getSlotHealth: (id) => multiGateway.runtime.getHealthSummary().slots.find((s) => s.gatewayId === id), reconnectGateway: (id) => { relaySessionLimit?.markManualTrigger(id); return multiGateway.coordinator.reconnectGateway(id); }, wakeSlot: (id, r) => multiGateway.runtime.wakeSlot(id, r), switchGatewayToDirect: async (id) => { const next = applyDirectOnlyRoutePolicy(loadGatewayConfigs(), id); saveGatewayConfigs(next); await multiGateway.syncConfiguredGateways({ configs: next, connectIds: [id] }); const slot = multiGateway.runtime.getSlot(id); return Boolean(slot && (slot.connected || (slot.phase === 'connecting' && !slot.authError))); }, switchGatewaysToDirect: async (ids) => { const uniqueIds = Array.from(new Set(ids)); const next = applyDirectOnlyRoutePolicy(loadGatewayConfigs(), uniqueIds); saveGatewayConfigs(next); await multiGateway.syncConfiguredGateways({ configs: next, connectIds: uniqueIds }); const results: Record<string, boolean> = {}; for (const id of uniqueIds) { const slot = multiGateway.runtime.getSlot(id); results[id] = Boolean(slot && (slot.connected || (slot.phase === 'connecting' && !slot.authError))); } return results; }, openDevicesSettings: () => { if (renderCoordinator.isMobileShellActive()) { mobileShellCoordinator.getActions().onOpenSettingsSubpage('gateway'); return; } state.settingsSection = 'gateway'; state.isSettingsOpen = true; ensureSettingsSectionData('gateway'); render(); }, onRefreshRelayAccount: () => settingsDataService.syncRelayAccount(), render: () => render() });
renderCoordinator.setMobileShellCoordinator(mobileShellCoordinator);
const foregroundSyncCoordinator = createForegroundSyncCoordinator({
  getState: renderCoordinator.getState, render, fetchProfiles, fetchSessions, fetchGroupRooms,
  prefetchSlashCatalog: inputCompletion.prefetchSlashCatalog, fetchModelOptions, fetchProjects,
  onReadyEnsureDoneSessions: () => { if (state.orgPrefs.showDoneSection && state.orgContainerCollapsed.done === false && !state.doneSessionsLoaded && !state.doneLoading) void conversationOrgCoordinator.ensureDoneSessionsLoaded(); },
  refreshConversationOrgIfStale: () => { conversationOrgCoordinator.refreshOnFocusIfStale(); },
  refreshActiveSession: messageLoadingService.refreshActiveSession.bind(messageLoadingService), getRelayResumeClient: resolveActiveClient,
  refreshGroupRoomLog, refreshGroupState: (roomId) => statusIntegration.refreshGroupStateNow(roomId, resolveFocusedGatewayId(state)), openBotChat,
  ...createActiveViewSyncAdapters({
    getState: renderCoordinator.getState, isMobileShellActive: renderCoordinator.isMobileShellActive,
    getMobileViewContext: mobileShellCoordinator.getActiveViewContext, settingsDataService,
    fileViewerService, groupPollerManager,
    getGroupRoomLogs: (roomId) => (multiGateway.coordinator.getGroupRoomStore(resolveFocusedGatewayId(state)) ?? groupRoomStore).getLogs(roomId),
    hostedRoomIds, activeRunningGroupRoomIds,
  }),
});
messageLoadingService.setReconnectHooks({ onReconnectStillStreaming: gatewayEventDispatcher.resumeReconnectStreaming, onReconnectStreamFinished: gatewayEventDispatcher.finishReconnectStreaming, onActiveTurnDiscovered: gatewayEventDispatcher.attachLiveTurnFromResume, onForceSyncMessageList: syncReactMessageList });
if (typeof window !== 'undefined') {
  window.__fluxRender = render;
  window.__fluxConnect = (url?: string) => (url ? connect(url) : multiGateway.retryAllSlots().then(() => undefined));
  window.__fluxSelectSession = selectSession;
}

function bindEvents(): void {
  fileViewerService.bindEvents();
  conversationStreamController.bindDomEvents();
  modalInteractionController.bindDomEvents();
  if (renderCoordinator.isMobileShellActive()) return;
  inputDockController.bindDomEvents();
  const attachBtn = document.getElementById('dock-attach-file-btn');
  if (attachBtn) attachBtn.onclick = () => inputDockController.openBrowserFilePicker();

  const dockContainer = document.querySelector<HTMLElement>('.input-dock-container');
  if (dockContainer && !dockContainer.dataset.dockClickBound) {
    dockContainer.dataset.dockClickBound = 'true';
    dockContainer.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const cancelAction = target.closest<HTMLElement>('[data-action="rollback-cancel"]');
      if (cancelAction) { e.stopPropagation(); e.preventDefault(); handleRollbackCancel(); }
    });
  }
  bindModelDropdownEvents();
  bindRailResizeEvents();
}

const conversationStreamController = createConversationStreamController({
  getState: () => state, render: () => render(), safeCopyText: (text) => safeCopyText(text),
  syncScrollToEndVisibility: () => scrollEndController.syncVisibility(),
  isSmoothScrollActive: () => scrollEndController.isSmoothScrollActive(),
  setTimedDockNotice: (msg, dur) => setTimedDockNotice(msg, dur), isStreamingActiveForCurrentSession: () => isStreamingActiveForCurrentSession(),
  t: (key) => t(key), getGatewayClient: resolveActiveClient, getRpcCaller: () => rpcCaller,
  getInteractiveService: () => interactiveService,
  selectSession: (id) => selectSession(id, { gatewayId: resolveFocusedGatewayId(state) }),
  scheduleSessionsRefresh: () => scheduleSessionsRefresh(), getSessionMessagesCache: () => sessionMessagesCache,
  handleOpenFilePreview: (path, url) => handleOpenFilePreview(path, url), syncPromptNavigatorFromScroll: () => syncPromptNavigatorFromScroll(),
  onOpenSubagent: (sid) => statusIntegration.onOpenSubagent(sid), onSendToKanban: (content) => { kanbanFeature.service.requestCreateFromMessage({ content, gatewayId: resolveFocusedGatewayId(state), assignee: state.activeFocus.type === 'bot' ? state.activeFocus.botName : undefined, onOpenWorkspace: () => { if (renderCoordinator.isMobileShellActive()) { mobileShellCoordinator.getActions().onSelectPane('home'); mobileShellCoordinator.getActions().onSelectHomeTab('kanban'); } else { kanbanFeature.service.openWorkspace(); } } }); },
  onRefillMobileComposer: (text) => {
    if (!renderCoordinator.isMobileShellActive()) return false;
    mobileShellCoordinator.refillStageComposer(text);
    return true;
  },
  loadOlderMessages: (opts) => loadOlderMessages(opts), relocateMessageWindowToIndex: (idx) => relocateMessageWindowToIndex(idx),
  syncScrollTopToWindow: (reason) => syncScrollTopToWindow(reason), slideMessageWindowForward: () => slideMessageWindowForward(),
  expandMessageWindow: () => expandMessageWindow(), settleInitialBottom: () => settleInitialBottom(),
  scrollStreamToBottom: (reason) => scrollStreamToBottom(reason), scheduleStreamBottomInset: () => scheduleStreamBottomInset(),
  layoutSignature: () => layoutSignature(), ensureLiveSessionId: () => ensureLiveSessionId(),
  getMessageWindowStart: () => messageWindowManager.getMessageWindowStart(), getMessageWindowEnd: () => messageWindowManager.getMessageWindowEnd(),
  isMessageWindowUserExpanded: () => messageWindowManager.isMessageWindowUserExpanded(), setMessageWindowUserExpanded: (val) => messageWindowManager.setMessageWindowUserExpanded(val),
  getAverageRowHeightPx: () => messageWindowManager.getAverageRowHeightPx(), isInitialBottomSettling: () => streamSettleState.initialBottomSettling,
  setInitialBottomSettling: (val) => { streamSettleState.initialBottomSettling = val; }, getStreamScrollCooldown: () => streamScrollCooldown > Date.now(),
  setStreamScrollCooldown: (val) => { streamScrollCooldown = val ? Date.now() + 180 : 0; },
  getLastStreamScrollTop: () => lastStreamScrollTop, setLastStreamScrollTop: (val) => { lastStreamScrollTop = val; },
  getProgrammaticScrollTarget: () => programmaticScrollTarget, setProgrammaticScrollTarget: (val) => { programmaticScrollTarget = val; },
  getProgrammaticScrollIgnoreUntil: () => programmaticScrollIgnoreUntil, getLayoutDriftUntil: () => layoutDriftUntil,
  getReaderScrolledSessionId: () => readerScrolledSessionId ?? '', setReaderScrolledSessionId: (val) => { readerScrolledSessionId = val || null; },
  setSettledLayoutSignature: (val) => { streamSettleState.settledLayoutSignature = val; },
  isSessionEnterPending: () => streamViewportManager?.isSessionEnterPending() ?? false,
  cancelSessionEnter: () => streamViewportManager?.cancelSessionEnter(),
  STICK_TO_BOTTOM_THRESHOLD_PX, MESSAGE_WINDOW_CAPACITY,
});

const handleCopyMessage = (btn: HTMLElement) => conversationStreamController.handleCopyMessage(btn);
const handleRollbackMessage = (btn: HTMLElement) => conversationStreamController.handleRollbackMessage(btn);
const handleRollbackCancel = () => conversationStreamController.handleRollbackCancel();
const handleForkMessage = (btn: HTMLElement) => conversationStreamController.handleForkMessage(btn);

if (typeof window !== 'undefined') {
  window.__fluxMessageActions = { handleCopyMessage, handleRollbackMessage, handleForkMessage };
}

const stopRunningToolTimers = () => conversationStreamController.stopRunningToolTimers();
const updateRunningToolTimers = () => conversationStreamController.updateRunningToolTimers();

const dropdownKeybindController = createDropdownKeybindController({
  getState: () => state, render: () => render(),
  switchModel: async (model, provider) => { await switchModel(model, provider); }, switchReasoning: (level) => switchReasoning(level),
  modalInteractionController, ensureSettingsSectionData: (section) => ensureSettingsSectionData(section),
  requestSettingsExit: () => settingsDataService.requestSettingsExit(), getLastInputDockSnapshot: () => renderCoordinator.getLastInputDockSnapshot(),
  setLastInputDockSnapshot: (snapshot) => renderCoordinator.setLastInputDockSnapshot(snapshot),
  getModelFilterState: inputDockBridge.getFilterState, syncInputDock: syncInputDockSubtree,
  onToggleInspector: () => statusIntegration.onToggleInspector(), onCloseAutomation: () => automationService.closeDashboard(),
});

// streamScrollCooldown = false; streamEl.scrollTop > lastStreamScrollTop + 4
/*
modelBtn.onclick = (e) => {
  resetModelSearchOnOpen();
  modelBtn.setAttribute('aria-expanded', 'true');
  lastInputDockSnapshot = { modelMenuOpen: state.modelMenuOpen } as any;
};
*/
// Bind dropdown options
const bindModelDropdownEvents = () => dropdownKeybindController.bindModelDropdownEvents();
function pickReasoningLevel(item: HTMLElement): void { dropdownKeybindController.pickReasoningLevel(item); } // returnToModel .focus({ preventScroll: true })
const hideModelCascade = () => dropdownKeybindController.hideModelCascade();
const scheduleHideModelCascade = () => dropdownKeybindController.scheduleHideModelCascade();
const cancelHideModelCascade = () => dropdownKeybindController.cancelHideModelCascade();
function resetModelSearchOnOpen(): void { dropdownKeybindController.resetModelSearchOnOpen(); state.modelSearchQuery = ''; } // lastInputDockSnapshot updateModelDropdownSubtree()
function showModelCascade(row: HTMLElement): void { dropdownKeybindController.showModelCascade(row); }
function closeModelMenu(): void { dropdownKeybindController.closeModelMenu(); } // hideModelCascade() dropdown.style.display = 'none' trigger.setAttribute('aria-expanded', 'false')
function updateModelDropdownSubtree(): void { dropdownKeybindController.updateModelDropdownSubtree(); }

dropdownKeybindController.setupGlobalKeybinds();
dropdownKeybindController.setupOutsideClickHandlers();

const bootstrapGwHandlers = createAppBootstrapGatewayHandlers({
  multiGateway,
  syncOnResumeAlive: () => foregroundSyncCoordinator.syncOnResumeAlive(),
  onAllGatewaysDisabled: () => { state.connectionPhase = 'disabled'; state.manualDisconnected = true; state.profilesPhase = 'ready'; state.sessionsPhase = 'ready'; state.messagesPhase = 'ready'; render(); },
});

const appBootstrap = createAppBootstrap({
  getState: () => state, render: () => render(), getDesktopApi: () => desktopApi,
  getGatewayClient: resolveActiveClient,
  connect: () => bootstrapGwHandlers.connect(),
  hydrateRelayAccount: () => settingsDataService.hydrateRelayAccount(),
  syncRelayAccount: () => settingsDataService.syncRelayAccount(),
  restoreCacheToState: () => restoreCacheToState(), refreshProfilesFromServer: () => refreshProfilesFromServer(),
  onWakeOrRetry: (reason) => bootstrapGwHandlers.onWakeOrRetry(reason),
  onAppPause: foregroundSyncCoordinator.onAppPause,
  onNetworkOffline: () => multiGateway.markNetworkOffline(),
  syncSystemWindow: () => titlebarController.syncSystemWindow(), fontPreferences,
  logBoot: (info) => logApp.info(`renderer boot lang=${info.lang} systemLocale=${info.systemLocale}`, { level: getLogLevel(), ...info }),
  logLayoutShift: (info) => logScroll.debug('layout shift', { ...info, streaming: state.isStreaming }),
});

const isConversationDemoMode = () => appBootstrap.isConversationDemoMode();
const injectConversationDemo = () => appBootstrap.injectConversationDemo();
const refreshProfilesFromServer = () => fetchProfiles({ refresh: true });

async function init(): Promise<void> {
  if (typeof localStorage !== 'undefined') {
    runStorageMigrations(localStorage, { onBackupSnapshot: (snapshot) => { void desktopApi?.backupStateSnapshot?.(snapshot); } });
  }
  const restoredLeft = clampLeftRailWidth(localStorage.getItem('hermes_flux_rail_w_left') || localStorage.getItem('hermes_aura_rail_w_left'));
  document.documentElement.style.setProperty('--rail-w-left', `${restoredLeft}px`);
  localStorage.setItem('hermes_flux_rail_w_left', String(restoredLeft));
  await appBootstrap.init();
  void telemetryService.init();
  emitRendererDomReady(() => state.lang);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    bindRendererBeforeUnloadGuard(window, () => hasActivePluginOrRelayOperation(gatewayPluginUpdateService, gatewayRelayInstallService), () => { interactiveWiring.dispose(); multiGateway.runtime.dispose(); automationService.dispose(); automationMount.dispose(); kanbanFeature.dispose(); inputDockMount.dispose(); telemetryService.dispose(); relaySessionLimit?.dispose(); gatewayPluginUpdateService?.dispose(); gatewayRelayInstallService.dispose(); });
  }
}

init();
