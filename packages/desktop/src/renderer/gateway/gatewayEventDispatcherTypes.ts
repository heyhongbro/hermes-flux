/**
 * 网关事件分发器依赖与对外接口契约定义 (Gateway Event Dispatcher Types)。
 */

import type {
  ActivityTransitionTracker,
  CacheService,
  HermesGatewayClient,
  LiveStreamRegistry,
  NormalizedSession,
  ProbeOrWakeResult,
  SessionHandleRegistry,
  TokenCoalescer,
  TurnAction,
} from '@hermes-flux/core';
import type { I18nKey, MessageViewModel } from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import type { GatewayAuthResponse } from '../gatewayConnection.js';
import type { BotActivityStore } from '../persistence/botActivityStore.js';
import type { ActiveStreamingContext } from '../services/turnExecutionService.js';
import type { AppState } from '../state/appState.js';

export type TurnWatchdogFeeder = () => void;

export interface GatewayEventDispatcherDeps {
  readonly getState: () => AppState;
  readonly getGatewayClient: () => HermesGatewayClient | null;
  readonly getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  readonly setGatewayClient: (client: HermesGatewayClient | null) => void;
  readonly onLegacyClientRetired?: () => void;
  readonly getCurrentTicket: () => string | undefined;
  readonly setCurrentTicket: (ticket: string | undefined) => void;
  readonly getDesktopApi: () => HermesDesktopBridge | undefined;
  readonly getEffectiveUrl: (url?: string) => string;
  readonly testConnection: (url: string, user: string, pass: string) => Promise<GatewayAuthResponse>;
  readonly completeEntityTurn: (
    domain: 'session' | 'bot' | 'group',
    running: Set<string>,
    unread: Set<string>,
    entityId: string,
    focused: boolean
  ) => void;

  readonly getSessionHandleRegistry: () => SessionHandleRegistry;
  readonly getSessionHandleRegistryForGateway?: (gatewayId?: string) => SessionHandleRegistry;
  readonly getLiveStreamRegistry?: () => LiveStreamRegistry;
  readonly getLiveStreamRegistryForGateway?: (gatewayId?: string) => LiveStreamRegistry | undefined;
  readonly resolveBotNameForSession?: (storedSessionId: string, gatewayId?: string) => string | null;
  readonly getSessionMessagesCache: () => Map<string, MessageViewModel[]>;
  readonly getTokenCoalescer: () => TokenCoalescer;
  readonly getActivityTransitionTracker: () => ActivityTransitionTracker;
  readonly getBotActivityStore: () => BotActivityStore;
  readonly getCacheService: () => CacheService;

  readonly getActiveRunningSessionIds: () => Set<string>;
  readonly getUnreadSessionIds: () => Set<string>;
  readonly getActiveRunningBotNames: () => Set<string>;
  readonly getUnreadBotNames: () => Set<string>;
  readonly getActiveRunningGroupRoomIds: () => Set<string>;
  readonly getUnreadGroupRoomIds: () => Set<string>;

  readonly getActiveStreamingContext: () => ActiveStreamingContext;
  readonly setActiveStreamingContext: (ctx: Partial<ActiveStreamingContext>) => void;
  readonly getTurnStartedSessionId: () => string | null;
  readonly setTurnStartedSessionId: (id: string | null) => void;

  readonly stopProfileAutoRefresh: () => void;
  readonly startProfileAutoRefresh: () => void;
  readonly stopAllGroupPollers: () => void;
  readonly clearTransitionRefreshTimer: () => void;
  readonly clearSessionsRefreshTimer: () => void;
  readonly scheduleSessionsRefresh: () => void;

  readonly persistTurnToCache: (targetSessionId: string, botName: string | null, msgs: MessageViewModel[], gatewayId?: string) => void;
  readonly persistSessionsToCache: (sessions: NormalizedSession[]) => void;
  readonly syncProfileLastMessages: () => void;
  readonly syncAgentPresence: () => void;
  readonly scheduleToolPatch: (messageId: string) => void;
  readonly clearToolPatchQueue?: () => void;
  readonly stopRunningToolTimers: () => void;
  readonly setMessageContent: (messageId: string, content: string) => void;
  readonly toStoredSessionId: (id: string | null | undefined) => string | null;

  readonly applyColdStartFocus: () => Promise<void>;
  readonly fetchProfiles: () => Promise<void>;
  readonly fetchSessions: () => Promise<void>;
  readonly fetchGroupRooms: () => Promise<void>;
  readonly fetchModelOptions: () => Promise<void>;
  readonly fetchProjects: () => Promise<void>;
  readonly prefetchSlashCatalog: () => Promise<void>;
  readonly onCronChanged?: (gatewayId?: string) => void;

  readonly armTurnWatchdog: () => void;
  feedTurnWatchdog?: TurnWatchdogFeeder;
  readonly disarmTurnWatchdog: () => void;
  readonly clearPresenceTerminal: () => void;
  readonly armPresenceTerminal: (terminal: NonNullable<AppState['presenceTerminal']>) => void;
  readonly setTimedDockNotice: (msg: string, durationMs?: number, options?: { skipRender?: boolean }) => void;

  readonly isStreamNearBottom?: () => boolean;
  readonly setPendingScrollToBottom?: (val: boolean) => void;
  readonly refreshActiveSession?: (opts?: { forceRefreshAfterReconnect?: boolean; checkLiveTurn?: boolean }) => Promise<void>;
  readonly onForceSyncMessageList?: (force?: boolean) => void;
  readonly ensureMessageWindow?: (totalCount: number) => void;
  readonly setMessageWindowUserExpanded?: (val: boolean) => void;

  readonly render: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly onConnectedSync?: (trigger: 'connected' | 'reconnected') => Promise<void> | void;
  readonly onResumeAliveSync?: () => Promise<void> | void;
  readonly onStatusConnected?: () => void;
  readonly onStatusDisconnected?: (gatewayId?: string) => void;
  readonly onActiveFocusChanged?: () => void;
  readonly onReadyEnsureDoneSessions?: () => void;
  readonly onStatusTurnAction?: (
    action: TurnAction,
    toStoredSessionId: (id?: string | null) => string | null,
    gatewayId?: string,
  ) => void;
  readonly onGatewayClientCreated?: (client: HermesGatewayClient) => void;
  readonly onGatewayDisconnect?: () => void;
  readonly onInteractiveTurnAction?: (action: TurnAction, gatewayId?: string) => void;
  readonly onToolOutputRisk?: (action: Extract<TurnAction, { type: 'tool-output-risk' }>) => boolean;
  readonly onGatewayNotification?: (action: TurnAction) => void;
  readonly onCaptureInteractiveFence?: () => number;
  readonly onInteractiveResumeReconciled?: (input: {
    client: HermesGatewayClient;
    storedSessionId: string;
    liveSessionId: string | null;
    profile?: string;
    resume: Record<string, unknown>;
    fence: number;
  }) => void;
  readonly onSessionTurnStarted?: (storedSessionId: string, gatewayId: string | undefined, userText?: string) => void;
  readonly onSessionTurnCompleted?: (storedSessionId: string, gatewayId: string | undefined, turnStatus?: 'complete' | 'error' | 'interrupted') => void;
  readonly mutateSlotSessions?: (gatewayId: string, updater: (prev: NormalizedSession[]) => NormalizedSession[]) => void;
}

export interface GatewayEventDispatcher {
  connect(targetUrl?: string): Promise<void>;
  disconnect(): void;
  retireLegacyClient(): void;
  wakeOrRetry(reason: string): Promise<ProbeOrWakeResult>;
  retryNow(): Promise<void>;
  markNetworkOffline(): void;
  setSyncHooks(hooks: {
    onConnectedSync?: GatewayEventDispatcherDeps['onConnectedSync'];
    onResumeAliveSync?: GatewayEventDispatcherDeps['onResumeAliveSync'];
  }): void;
  resumeReconnectStreaming(storedSessionId: string, liveSessionId: string, resumeResult?: Record<string, unknown>, gatewayId?: string): void;
  finishReconnectStreaming(storedSessionId: string, gatewayId?: string): void;
  attachLiveTurnFromResume(input: {
    storedSessionId: string;
    liveSessionId: string;
    resumeResult: Record<string, unknown>;
    botName?: string | null;
    gatewayId?: string;
  }): boolean;
  reconcileActiveTurnFromResume(storedSessionId: string, resumeResult: Record<string, unknown>, gatewayId?: string): void;
  syncFocusedStreamingProjection(preferredSessionId?: string, gatewayId?: string): void;
  getConnectionEpoch(): number;
  handleGatewayEvent(params: unknown, sourceGatewayId?: string): void;
  applyTurnActions(actions: TurnAction[], sourceGatewayId?: string): void;
  handleInspectorEvent(params: unknown, sourceGatewayId?: string): void;
}
