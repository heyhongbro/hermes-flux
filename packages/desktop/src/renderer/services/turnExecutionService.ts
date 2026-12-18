/**
 * Hermes Flux 回合执行与队列控制服务（Turn Execution Service · D5）
 *
 * 【设计意图 (Why)】
 *   将消息发送路由分派（单聊、群聊、@提及外援/BTW、斜杠命令）、待发送队列提交与处理、
 *   回合超时看门狗定时器、多模态图片附件 Base64 挂载、回合用户主动中断与在场终态指示器管理
 *   从 index.ts 中彻底解耦。
 *   使得核心回合执行逻辑具备独立的生命周期管理与单向依赖注入纯度，可脱离 DOM 与全量工作台独立测试。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 看门狗解除锁定后必须清空 turnStartedAt 与 turnStartedSessionId，否则在场指示器会携带超时的旧锚点算出虚高语气；
 *   2. 终态指示器写入前必须先清旧定时器；到期回调使用引用比较，避免并发或连续终态被提前抹掉；
 *   3. interruptTurn 必须向网关发送 session.interrupt，同时乐观清理客户端流式与超时定时器；
 *   4. sendGroupMessage 必须调用 groupRoomStore.sendMessage (groups.send)，严禁走 prompt.submit 触发 4001 session not found；
 *   5. sendMessage 中若挂起回滚提交失败，必须原子恢复 armedSnapshotForRestore，绝不让用户草稿与历史丢失。
 *
 * 【约束与规则 (Rules)】
 *   1. 严格单向依赖：严禁反向 import index.js，所有状态读写与宿主副作用一律经由 TurnExecutionDeps 注入；
 *   2. 严格类型约束：0 TS 报错，严禁使用 as any；
 *   3. 零文本写死：所有面向用户的提示与错误通知均经由 deps.t 国际化输出。
 */

import {
  resolveScopedBotRuntimeKey,
  resolveScopedEntityRuntimeKey,
  type AppState,
} from '../state/appState.js';
import { resolveGroupSenderPresentation } from './groupSenderHelper.js';
import {
  type HermesGatewayClient,
  type IRpcCaller,
  type InteractiveService,
  type CacheService,
  type CacheChannelRef,
  type GroupRoomStore,
  type GroupMessageEntry,
  type GroupRoomSummary,
  type NormalizedSession,
  type ActivityTransitionTracker,
  type TokenCoalescer,
  type SessionHandleRegistry,
  type HandoffService,
  type PromptSubmitResult,
  type LiveStreamRegistry,
  type WatchdogTimeoutReason,
  extractMessageAttachments,
  formatAttachmentPromptText,
  extractResumeInflightState,
  decideWatchdogProbeAction,
  GroupLogPollerManager,
  deriveSessionKind,
  planSendRoute,
  captureGroupLogBaseline,
  applyTurnStarted,
  applyTurnFailed,
  settleTurnTermination,
  resolveCutIndexByAnchor,
  scopedEntityKey,
  scopedBotKey,
  SlidingActiveWatchdog,
} from '@hermes-flux/core';
import { isFocusedGatewaySession } from '../gateway/multiGatewayCoordinator.js';
import {
  armSideAgentCapsuleTimers,
  collectKnownSendProfiles,
  describeRpcError,
  executeAskSideAgent,
  formatClockTime,
  formatTimestamp,
  safeUnrefTimer as safeUnref,
} from './turnSideAgentHelper.js';

export { formatTimestamp };
import { uploadTurnAttachments } from './turnAttachmentUploader.js';
export { describeRpcError };
import type { I18nKey, MessageViewModel } from '@hermes-flux/ui';
import type { SessionDraftStore } from '../persistence/sessionDrafts.js';
import type { BotActivityStore } from '../persistence/botActivityStore.js';


export interface ActiveStreamingContext {
  activeStreamingMessageId: string | null;
  activeStreamingStoredSessionId: string | null;
  activeStreamingLiveId: string | null;
  activeStreamingBotName: string | null;
}

export type TurnWatchdogTimeoutMs = number;

export interface TurnExecutionDeps {
  readonly getState: () => AppState;
  readonly getGatewayClient: () => HermesGatewayClient | null;
  readonly getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  readonly getRpcCaller: () => IRpcCaller;
  readonly getInteractiveService: () => InteractiveService;
  readonly getCacheService: () => CacheService;
  readonly getGroupRoomStore: () => GroupRoomStore;
  readonly getGroupRoomStoreForGateway?: (gatewayId?: string) => GroupRoomStore | undefined;
  readonly getActivityTransitionTracker: () => ActivityTransitionTracker;
  readonly getTokenCoalescer: () => TokenCoalescer;
  readonly getSessionHandleRegistry: () => SessionHandleRegistry;
  readonly getSessionHandleRegistryForGateway?: (gatewayId?: string) => SessionHandleRegistry;
  readonly getSessionMessagesCache: () => Map<string, MessageViewModel[]>;
  readonly getSessionDrafts: () => SessionDraftStore;
  readonly getBotActivityStore: () => BotActivityStore;
  readonly getHandoffService: () => HandoffService;
  readonly completeEntityTurn: (
    domain: 'session' | 'bot' | 'group',
    running: Set<string>,
    unread: Set<string>,
    entityId: string,
    focused: boolean
  ) => void;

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
  readonly getLiveStreamRegistry?: () => LiveStreamRegistry;
  readonly getLiveStreamRegistryForGateway?: (gatewayId?: string) => LiveStreamRegistry | undefined;
  readonly resolveBotNameForSession?: (storedSessionId: string, gatewayId?: string) => string | null;
  readonly onWatchdogTurnStillRunning?: (
    storedSessionId: string,
    resumeResult: Record<string, unknown>,
    gatewayId?: string,
  ) => void;
  readonly hasPendingInteractivePrompt?: (
    storedSessionId: string,
    liveSessionId?: string | null,
    gatewayId?: string,
  ) => boolean;
  readonly onCaptureInteractiveFence?: () => number;
  readonly onInteractiveResumeReconciled?: (input: {
    client: HermesGatewayClient;
    storedSessionId: string;
    liveSessionId: string | null;
    profile?: string;
    resume: Record<string, unknown>;
    fence: number;
  }) => void;
  readonly onWatchdogTurnCompleted?: (storedSessionId: string, gatewayId?: string) => Promise<void> | void;
  readonly onQueuedSubmitRace?: (storedSessionId: string, gatewayId?: string) => Promise<void> | void;
  readonly onSessionInterrupted?: (sessionId: string, gatewayId?: string) => void;
  readonly onTurnSubmitted?: (sessionId: string, gatewayId?: string) => void;
  readonly watchdogHardLimitMs?: number;

  readonly getSessionHistoryTrust: () => Map<string, 'server-priority' | 'client-priority'>;
  readonly forgetOlderCursorState: (sessionId: string, gatewayId?: string) => void;
  readonly createNewSession: () => Promise<void>;
  readonly ensureLiveSessionId: () => Promise<string | null>;
  readonly setMessageContent: (messageId: string, content: string) => void;
  readonly syncActiveGroupSpeakerFromMessages: () => void;
  readonly resolveAgentAvatar: (nameOrDisplayName?: string, gatewayId?: string) => string;
  readonly scrollStreamToBottom: (reason: string) => void;
  readonly setPendingScrollToBottom: (val: boolean) => void;
  readonly isStreamNearBottom?: () => boolean;
  readonly clearToolPatchQueue?: () => void;
  readonly stopRunningToolTimers?: () => void;

  readonly runSlashCommand: (command: string) => Promise<void>;
  readonly enqueueDraft: () => Promise<void>;
  readonly handleQueueAction: (action: string, admissionId: string) => Promise<void>;

  readonly setMessageWindowUserExpanded?: (val: boolean) => void;
  readonly ensureMessageWindow?: (total: number) => void;

  readonly render: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly logStream?: {
    info?: (msg: string, meta?: Record<string, unknown>) => void;
    warn?: (msg: string, meta?: Record<string, unknown>) => void;
    error?: (msg: string, meta?: Record<string, unknown>) => void;
  };
  watchdogIdleTimeoutMs?: TurnWatchdogTimeoutMs;
  readonly onBeforeSendEntity?: (kind: 'session' | 'group', id: string, profile?: string) => void;
  readonly isGroupBlocked?: (roomId: string) => boolean;
  readonly mutateSlotSessions?: (gatewayId: string, updater: (prev: NormalizedSession[]) => NormalizedSession[]) => void;
  readonly mutateSlotGroups?: (gatewayId: string, updater: (prev: GroupRoomSummary[]) => GroupRoomSummary[]) => void;
}

export type TurnExecutionWatchdogFeeder = () => void;

export interface TurnExecutionService {
  armTurnWatchdog(): void;
  feedTurnWatchdog: TurnExecutionWatchdogFeeder;
  disarmTurnWatchdog(force?: boolean): void;
  isStreamingActiveForCurrentSession(): boolean;
  clearPresenceTerminal(): void;
  armPresenceTerminal(terminal: NonNullable<AppState['presenceTerminal']>): void;
  setTimedDockNotice(msg: string, durationMs?: number, options?: { skipRender?: boolean }): void;
  clearTimedDockNotice(options?: { skipRender?: boolean }): void;
  interruptTurn(): Promise<void>;
  sendGroupMessage(roomId: string, text: string): Promise<void>;
  syncGroupRoomLogsToState(roomId: string, logs: readonly GroupMessageEntry[]): void;
  refreshGroupRoomLog(roomId: string): Promise<number>;
  resetActiveGroupThread(): void;
  getGroupPollerManager(): GroupLogPollerManager<GroupMessageEntry>;
  sendMessage(text: string): Promise<void>;
  routeSend(text: string): Promise<void>;
  enqueueDraft(): Promise<void>;
  handleQueueAction(action: string, admissionId: string): Promise<void>;
  askSideAgent(kind: 'btw' | 'delegation', targetProfile: string, question: string): Promise<void>;
  armCapsuleTimers(taskId: string): void;
}

export function createTurnExecutionService(deps: TurnExecutionDeps): TurnExecutionService {
  const PRESENCE_TERMINAL_TTL_MS = 8_000;
  const GROUP_THREAD_GAP_MS = 15 * 60 * 1000;

  let presenceTerminalTimer: ReturnType<typeof setTimeout> | null = null;
  let dockNoticeDismissTimer: ReturnType<typeof setTimeout> | null = null;

  let activeGroupThreadId: string | null = null;
  let activeGroupThreadAt = 0;
  let nextTurnSeq = 0;
  const sessionTurnOwner = new Map<string, string>();
  const botTurnOwner = new Map<string, string>();
  const groupRoomGatewayMap = new Map<string, string>();

  const resolveTargetClient = (gatewayId?: string): HermesGatewayClient | null =>
    deps.getClientForGateway
      ? (deps.getClientForGateway(gatewayId) ?? (!gatewayId && (deps.getState().gatewayCount ?? 1) < 2 ? deps.getGatewayClient() : null))
      : deps.getGatewayClient();
  const promoteSlotGroup = (slotGw: string | undefined, match: (r: AppState['groupRooms'][number]) => boolean, lastMessage: string | undefined, updatedAt: number): void => {
    if (!slotGw || !deps.mutateSlotGroups) return;
    deps.mutateSlotGroups(slotGw, (prev) => { const h = prev.find(match); return h ? [{ ...h, lastMessage, updatedAt }, ...prev.filter((r) => !match(r))] : prev; });
  };

  const resolveStreamReg = (gatewayId?: string): LiveStreamRegistry | undefined =>
    deps.getLiveStreamRegistryForGateway?.(gatewayId) ?? deps.getLiveStreamRegistry?.();

  const resolveHandleReg = (gatewayId?: string): SessionHandleRegistry =>
    deps.getSessionHandleRegistryForGateway?.(gatewayId) ?? deps.getSessionHandleRegistry();

  const resolveGroupStore = (gatewayId?: string): GroupRoomStore =>
    deps.getGroupRoomStoreForGateway?.(gatewayId) ?? deps.getGroupRoomStore();

  const resolveTargetRpcCaller = (client: HermesGatewayClient): IRpcCaller =>
    client === deps.getGatewayClient()
      ? deps.getRpcCaller()
      : {
          request: <TResult = unknown, TParams = unknown>(
            method: string,
            params?: TParams,
            timeoutMs?: number,
          ): Promise<TResult> => client.call<TResult>(method, params, timeoutMs),
        };

  const resolveGroupGatewayId = (roomId: string): string | undefined => {
    const state = deps.getState();
    if (state.activeFocus.type === 'group' && state.activeFocus.roomId === roomId && state.activeFocus.gatewayId) {
      return state.activeFocus.gatewayId;
    }
    const allowCross = (state.gatewayCount ?? 1) < 2;
    const matchingRooms = state.groupRooms.filter((r) => r.roomId === roomId && Boolean(r.gatewayId));
    const resolvedRoomGw =
      matchingRooms.find((r) => r.gatewayId === state.activeGatewayId)?.gatewayId ??
      (matchingRooms.length === 1 ? matchingRooms[0].gatewayId : undefined);
    return groupRoomGatewayMap.get(roomId) || resolvedRoomGw || (allowCross ? state.activeGatewayId : undefined);
  };

  const releaseTurnOwnership = (
    msgId: string | null | undefined,
    _sessionId?: string | null,
    _botName?: string | null,
  ): void => {
    if (!msgId) return;
    for (const [key, owner] of sessionTurnOwner) {
      if (owner === msgId) sessionTurnOwner.delete(key);
    }
    for (const [key, owner] of botTurnOwner) {
      if (owner === msgId) botTurnOwner.delete(key);
    }
  };

  // 【动态滑动看门狗】双层时序 + 权威探活续期：空闲静默先询问网关是否仍在运行，避免长耗时工具/深思考误杀
  let watchdogProbeGeneration = 0;
  let consecutiveProbeFailures = 0;
  let activeWatchdogGatewayId: string | undefined = undefined;

  function settleWatchdogTimeout(targetSessionOverride?: string | null, targetGatewayOverride?: string): void {
    const state = deps.getState();
    const activeGw = targetGatewayOverride ?? activeWatchdogGatewayId ?? (state.activeFocus?.gatewayId || state.activeGatewayId);
    const ctx = deps.getActiveStreamingContext();
    const streamRegistry = resolveStreamReg(activeGw);
    const timedOutSessionId = targetSessionOverride ?? ctx.activeStreamingStoredSessionId;
    const streamEntry = timedOutSessionId ? streamRegistry?.getBySession(timedOutSessionId) : undefined;
    const timedOutBotName =
      streamEntry?.botName ??
      (ctx.activeStreamingStoredSessionId === timedOutSessionId ? ctx.activeStreamingBotName : null) ??
      (timedOutSessionId ? (deps.resolveBotNameForSession?.(timedOutSessionId, activeGw) ?? null) : null);

    // 【贴底意图必须在 flush 改写 DOM 前捕获 (Why)】避免 flush 撑高容器后误判为非贴底，
    // 导致超时收口 render 把视口锁回上方。
    const wasNearBottomBeforeTimeout = deps.isStreamNearBottom?.() ?? false;
    deps.getTokenCoalescer().flush();
    deps.clearToolPatchQueue?.();
    deps.stopRunningToolTimers?.();
    if (timedOutSessionId && isFocusedGatewaySession(state, timedOutSessionId, activeGw) && wasNearBottomBeforeTimeout) {
      deps.setPendingScrollToBottom(true);
    }
    const scopedSessionId = timedOutSessionId
      ? resolveScopedEntityRuntimeKey(timedOutSessionId, activeGw, state.gatewayCount)
      : null;
    const scopedBotName = timedOutBotName
      ? resolveScopedBotRuntimeKey(timedOutBotName, activeGw, state.gatewayCount)
      : null;
    settleTurnTermination({
      runningSessionIds: deps.getActiveRunningSessionIds(),
      runningBotNames: deps.getActiveRunningBotNames(),
      sessionId: scopedSessionId,
      botName: scopedBotName,
    });
    const timedOutMsgId =
      streamEntry?.messageId ??
      (!timedOutSessionId || timedOutSessionId === ctx.activeStreamingStoredSessionId ? ctx.activeStreamingMessageId : null);
    releaseTurnOwnership(timedOutMsgId, timedOutSessionId, timedOutBotName);
    if (timedOutSessionId) {
      streamRegistry?.removeSession(timedOutSessionId);
    }
    const tracker = deps.getActivityTransitionTracker();
    if (scopedSessionId) tracker.clear('session', scopedSessionId);
    if (scopedBotName) tracker.clear('bot', scopedBotName);

    const remainingStreams = streamRegistry?.listSessionIds() ?? [];
    if (!timedOutSessionId || timedOutSessionId === ctx.activeStreamingStoredSessionId) {
      deps.setActiveStreamingContext({
        activeStreamingMessageId: null,
        activeStreamingStoredSessionId: null,
        activeStreamingLiveId: null,
        activeStreamingBotName: null,
      });
    }
    const isFocusedTimeout = !timedOutSessionId
      ? state.activeFocus.type !== 'group' && (!activeGw || (state.gatewayCount ?? 1) < 2 || (state.activeFocus?.gatewayId || state.activeGatewayId) === activeGw)
      : isFocusedGatewaySession(state, timedOutSessionId, activeGw) ||
        (!streamRegistry && timedOutSessionId === ctx.activeStreamingStoredSessionId && state.activeFocus.type !== 'group' && (!activeGw || (state.gatewayCount ?? 1) < 2 || (state.activeFocus?.gatewayId || state.activeGatewayId) === activeGw));
    if (isFocusedTimeout && (remainingStreams.length === 0 || !streamRegistry?.hasSession(state.activeSessionId))) {
      state.isStreaming = false;
      // 【在场指示器】看门狗解除锁定后回合已不在运行：时长锚点必须一并清空，
      // 否则指示器会拿着一个早已超时的锚点算出虚高的语气档。
      state.turnStartedAt = undefined;
      deps.setTurnStartedSessionId(null);
      state.dockNotice = deps.t('chat.watchdogTimeoutNotice');
    }
    deps.render();
    if (remainingStreams.length > 0) {
      slidingWatchdog.arm();
    } else {
      activeWatchdogGatewayId = undefined;
    }
  }

  async function callSessionResumeForProbe(
    client: NonNullable<ReturnType<TurnExecutionDeps['getGatewayClient']>>,
    storedSessionId: string,
    profile: string,
  ): Promise<Record<string, unknown>> {
    try {
      return await client.call<Record<string, unknown>>('session.resume', {
        session_id: storedSessionId,
        profile,
        omit_messages: true,
      });
    } catch (firstErr: unknown) {
      if (!describeRpcError(firstErr).includes('Extra inputs')) {
        throw firstErr;
      }
      try {
        return await client.call<Record<string, unknown>>('session.resume', {
          session_id: storedSessionId,
          profile,
        });
      } catch (secondErr: unknown) {
        if (!describeRpcError(secondErr).includes('Extra inputs')) {
          throw secondErr;
        }
        return await client.call<Record<string, unknown>>('session.resume', {
          session_id: storedSessionId,
        });
      }
    }
  }

  async function probeWatchdogAuthority(probeGen: number, targetStoredId: string, owningGw?: string): Promise<void> {
    const state = deps.getState();
    const activeGw = owningGw ?? activeWatchdogGatewayId ?? (state.activeFocus?.gatewayId || state.activeGatewayId);
    const client = resolveTargetClient(activeGw);
    const streamBotName = resolveStreamReg(activeGw)?.getBySession(targetStoredId)?.botName;
    const allowCross = !activeGw || (state.gatewayCount ?? 1) < 2;
    const resolvedProfile =
      streamBotName ||
      (state.activeFocus?.type === 'bot' && isFocusedGatewaySession(state, targetStoredId, activeGw)
        ? state.activeFocus?.botName
        : (state.sessions.find((s) => s.id === targetStoredId && (!activeGw || !s.gatewayId || s.gatewayId === activeGw)) ??
            (allowCross ? state.sessions.find((s) => s.id === targetStoredId) : undefined))?.botName) ||
      deps.resolveBotNameForSession?.(targetStoredId, activeGw) ||
      state.profileName ||
      'default';
    const owningLiveId =
      resolveHandleReg(activeGw).getRegisteredLiveId?.(targetStoredId) ||
      (isFocusedGatewaySession(state, targetStoredId, activeGw) ? state.activeLiveSessionId || null : null);

    let resumeRes: Record<string, unknown> | null = null;
    let probeError = false;
    const interactiveFence = deps.onCaptureInteractiveFence?.() ?? 0;
    try {
      if (client && state.gatewayConnected !== false) {
        resumeRes = await callSessionResumeForProbe(client, targetStoredId, resolvedProfile);
        if (resumeRes) {
          deps.onInteractiveResumeReconciled?.({
            client,
            storedSessionId: targetStoredId,
            liveSessionId: owningLiveId,
            profile: resolvedProfile,
            resume: resumeRes,
            fence: interactiveFence,
          });
        }
      }
    } catch (err) {
      probeError = true;
      deps.logStream?.warn?.('watchdog authority probe failed', { sessionId: targetStoredId, error: describeRpcError(err) });
    }

    if (probeGen !== watchdogProbeGeneration) return;

    const latestState = deps.getState();
    const inflight = extractResumeInflightState(resumeRes);
    const decision = decideWatchdogProbeAction({
      reason: 'inactivity',
      isGatewayConnected: Boolean(resolveTargetClient(activeGw)) && latestState.gatewayConnected !== false,
      probeResult: resumeRes ? { isRunning: inflight.isRunning } : null,
      probeError,
      consecutiveProbeFailures,
      hasPendingInteractivePrompt: deps.hasPendingInteractivePrompt?.(targetStoredId, owningLiveId, activeGw) ?? false,
    });

    if (decision === 'renew' || decision === 'defer-offline') {
      consecutiveProbeFailures = probeError || decision === 'defer-offline' ? consecutiveProbeFailures + 1 : 0;
      if (resumeRes && inflight.isRunning) {
        deps.onWatchdogTurnStillRunning?.(targetStoredId, resumeRes, activeGw);
      }
      if (!slidingWatchdog.renewIdle()) {
        settleWatchdogTimeout(targetStoredId, activeGw);
      }
      return;
    }

    consecutiveProbeFailures = 0;
    settleWatchdogTimeout(targetStoredId, activeGw);
    if (decision === 'settle-completed') {
      void deps.onWatchdogTurnCompleted?.(targetStoredId, activeGw);
    }
  }

  function pickLeastRecentlyActiveStreamId(gatewayId?: string): string | null {
    const state = deps.getState();
    const streamRegistry = resolveStreamReg(gatewayId ?? (state.activeFocus?.gatewayId || state.activeGatewayId));
    if (!streamRegistry) return null;
    let oldestSid: string | null = null;
    let oldestAt = Infinity;
    for (const sid of streamRegistry.listSessionIds()) {
      const entry = streamRegistry.getBySession(sid);
      if (entry && entry.lastActivityAt < oldestAt) {
        oldestAt = entry.lastActivityAt;
        oldestSid = sid;
      }
    }
    return oldestSid;
  }

  function handleWatchdogTimeout(reason: WatchdogTimeoutReason): void {
    const state = deps.getState();
    const activeGw = activeWatchdogGatewayId ?? (state.activeFocus?.gatewayId || state.activeGatewayId);
    const streamIds = resolveStreamReg(activeGw)?.listSessionIds() ?? [];
    if (!state.isStreaming && streamIds.length === 0) return;

    const ctx = deps.getActiveStreamingContext();
    const targetStoredId =
      pickLeastRecentlyActiveStreamId(activeGw) ||
      ctx.activeStreamingStoredSessionId ||
      (state.isStreaming ? state.activeSessionId : null) ||
      streamIds[0] ||
      null;
    const client = resolveTargetClient(activeGw);
    const probeGen = ++watchdogProbeGeneration;

    if (reason === 'hard-limit' || !targetStoredId) {
      settleWatchdogTimeout(targetStoredId, activeGw);
      return;
    }

    if (!client || state.gatewayConnected === false) {
      const offlineDecision = decideWatchdogProbeAction({
        reason,
        isGatewayConnected: false,
        consecutiveProbeFailures,
      });
      if (offlineDecision === 'defer-offline') {
        consecutiveProbeFailures += 1;
        if (slidingWatchdog.renewIdle()) return;
      }
      settleWatchdogTimeout(targetStoredId, activeGw);
      return;
    }

    void probeWatchdogAuthority(probeGen, targetStoredId, activeGw);
  }

  const slidingWatchdog = new SlidingActiveWatchdog({
    idleTimeoutMs: deps.watchdogIdleTimeoutMs ?? 60_000,
    hardLimitMs: deps.watchdogHardLimitMs ?? 120 * 60_000,
    throttleMs: 500,
    // 【显式注入系统时钟 (Rules)】生产构造必须走「时钟是函数」这条契约路径：
    //   留空会让同一份 core 源码在入口 bundle 里只走到回落分支，
    //   而增量覆盖率按源文件累加分支，另一条契约路径的缺席会把已测分支压成未覆盖。
    now: () => Date.now(),
    onTimeout: handleWatchdogTimeout,
  });

  function armTurnWatchdog(): void {
    const state = deps.getState();
    activeWatchdogGatewayId = state.activeFocus?.gatewayId || state.activeGatewayId;
    watchdogProbeGeneration += 1;
    consecutiveProbeFailures = 0;
    slidingWatchdog.arm();
  }

  function feedTurnWatchdog(): void {
    consecutiveProbeFailures = 0;
    if (slidingWatchdog.getState() === 'expired') {
      watchdogProbeGeneration += 1;
      slidingWatchdog.renewIdle();
      return;
    }
    slidingWatchdog.feed();
  }

  function disarmTurnWatchdog(force = false): void {
    // 【多流并发守卫 (Why)】删除/中断某个会话时若 LiveStreamRegistry 中仍有其他后台活跃流，
    // 不得误关共享看门狗，否则后台流永久丧失探活与兜底能力；仅在无活跃流或显式 force 时撤防。
    const state = deps.getState();
    const activeGw = activeWatchdogGatewayId ?? (state.activeFocus?.gatewayId || state.activeGatewayId);
    if (!force && (resolveStreamReg(activeGw)?.size() ?? 0) > 0) {
      return;
    }
    activeWatchdogGatewayId = undefined;
    watchdogProbeGeneration += 1;
    consecutiveProbeFailures = 0;
    slidingWatchdog.disarm();
  }

  function isStreamingActiveForCurrentSession(): boolean {
    const state = deps.getState();
    if (!state.activeSessionId) return false;
    const activeGw = state.activeFocus?.gatewayId || state.activeGatewayId;
    if (resolveStreamReg(activeGw)?.hasSession(state.activeSessionId)) return true;
    const ctx = deps.getActiveStreamingContext();
    if (ctx.activeStreamingStoredSessionId !== state.activeSessionId || !state.isStreaming) return false;
    if ((state.gatewayCount ?? 1) < 2 || !activeGw || !ctx.activeStreamingMessageId) return true;
    return sessionTurnOwner.get(scopedEntityKey(activeGw, state.activeSessionId)) === ctx.activeStreamingMessageId;
  }

  function clearPresenceTerminal(): void {
    if (presenceTerminalTimer) {
      clearTimeout(presenceTerminalTimer);
      presenceTerminalTimer = null;
    }
    deps.getState().presenceTerminal = undefined;
  }

  function armPresenceTerminal(terminal: NonNullable<AppState['presenceTerminal']>): void {
    if (presenceTerminalTimer) {
      clearTimeout(presenceTerminalTimer);
      presenceTerminalTimer = null;
    }
    const state = deps.getState();
    state.presenceTerminal = terminal;
    presenceTerminalTimer = setTimeout(() => {
      presenceTerminalTimer = null;
      if (state.presenceTerminal !== terminal) return;
      state.presenceTerminal = undefined;
      deps.render();
    }, PRESENCE_TERMINAL_TTL_MS);
    safeUnref(presenceTerminalTimer);
  }

  function setTimedDockNotice(msg: string, durationMs = 4000, options?: { skipRender?: boolean }): void {
    const state = deps.getState();
    state.dockNotice = msg;
    if (!options?.skipRender) {
      deps.render();
    }
    if (dockNoticeDismissTimer) {
      clearTimeout(dockNoticeDismissTimer);
      dockNoticeDismissTimer = null;
    }
    if (msg && durationMs > 0) {
      dockNoticeDismissTimer = setTimeout(() => {
        dockNoticeDismissTimer = null;
        if (state.dockNotice === msg) {
          state.dockNotice = '';
          deps.render();
        }
      }, durationMs);
      safeUnref(dockNoticeDismissTimer);
    }
  }

  function clearTimedDockNotice(options?: { skipRender?: boolean }): void {
    const state = deps.getState();
    state.dockNotice = '';
    if (dockNoticeDismissTimer) {
      clearTimeout(dockNoticeDismissTimer);
      dockNoticeDismissTimer = null;
    }
    if (!options?.skipRender) {
      deps.render();
    }
  }

  function syncGroupRoomLogsToState(roomId: string, logs: readonly GroupMessageEntry[]): void {
    if (!logs || logs.length === 0) return;
    const state = deps.getState();
    const activeGw = state.activeFocus.type === 'group' ? state.activeFocus.gatewayId : resolveGroupGatewayId(roomId);
    const allowCross = !activeGw || (state.gatewayCount ?? 1) < 2;
    const matchesTargetRoom = (r: AppState['groupRooms'][number]): boolean =>
      r.roomId === roomId && (!activeGw || !r.gatewayId || r.gatewayId === activeGw);
    const lastEntry = logs[logs.length - 1];
    const targetRoom =
      state.groupRooms.find(matchesTargetRoom) || (allowCross ? state.groupRooms.find((r) => r.roomId === roomId) : undefined);
    if (targetRoom && lastEntry) {
      targetRoom.lastMessage = lastEntry.text;
      const rawEntryTs = lastEntry.timestamp || Date.now();
      targetRoom.updatedAt = typeof rawEntryTs === 'number'
        ? (rawEntryTs > 1e11 ? rawEntryTs : rawEntryTs * 1000)
        : Date.now();
      state.groupRooms = [targetRoom, ...state.groupRooms.filter((r) => !matchesTargetRoom(r))];
      promoteSlotGroup(activeGw || targetRoom.gatewayId, matchesTargetRoom, targetRoom.lastMessage, targetRoom.updatedAt ?? Date.now());
    }
    if (state.activeFocus.type === 'group' && state.activeFocus.roomId === roomId) {
      state.messages = logs.map((entry, idx) => {
        const targetGw = state.activeFocus?.gatewayId || state.activeGatewayId;
        const resolved = resolveGroupSenderPresentation({
          rawSenderProfile: entry.senderProfile,
          actorKind: entry.actorKind,
          profiles: state.profiles,
          gatewayId: targetGw,
          gatewayCount: state.gatewayCount,
          resolveAgentAvatar: deps.resolveAgentAvatar,
        });
        const parsed = resolved.role === 'user' ? extractMessageAttachments(entry.text) : null;
        return {
          id: entry.messageId || `g_msg_${idx}`,
          ...(activeGw ? { gatewayId: activeGw } : {}),
          role: resolved.role,
          content: parsed ? parsed.cleanText : entry.text,
          ...(parsed && parsed.attachments.length > 0 ? { attachments: parsed.attachments } : {}),
          sender: resolved.sender,
          senderProfile: resolved.senderProfile,
          senderAvatar: resolved.senderAvatar,
          timestamp: formatTimestamp(entry.timestamp || Date.now()),
        };
      });
      // 【跟随语义】后台轮询到新日志时只在用户本就贴底的情况下跟随；
      // 这里不再强置待贴底，交由 render 的 wasNearBottom（48px 安全区）自然判定，
      // 否则用户上翻阅读历史时会被每条新消息拽回底部。
      deps.syncActiveGroupSpeakerFromMessages();
      deps.render();
    }
  }

  const groupPollerManager = new GroupLogPollerManager<GroupMessageEntry>({
    fetchLogs: (roomId) => {
      const targetGw = resolveGroupGatewayId(roomId);
      const client = resolveTargetClient(targetGw);
      if (!client) {
        return Promise.reject(new Error('Gateway not connected'));
      }
      return resolveGroupStore(targetGw).fetchLogs(roomId, client);
    },
    isFocused: (roomId) => {
      const state = deps.getState();
      return state.activeFocus.type === 'group' && state.activeFocus.roomId === roomId;
    },
    isBlocked: (roomId) => Boolean(deps.isGroupBlocked?.(roomId)),
    onSyncLogs: (roomId, logs) => {
      syncGroupRoomLogsToState(roomId, logs);
    },
    onCompleted: (roomId, focused) => {
      const state = deps.getState();
      const scopedRoomId = resolveScopedEntityRuntimeKey(roomId, resolveGroupGatewayId(roomId), state.gatewayCount);
      deps.completeEntityTurn('group', deps.getActiveRunningGroupRoomIds(), deps.getUnreadGroupRoomIds(), scopedRoomId, focused);
      deps.render();
    },
    onFailed: (roomId) => {
      const state = deps.getState();
      const scopedRoomId = resolveScopedEntityRuntimeKey(roomId, resolveGroupGatewayId(roomId), state.gatewayCount);
      applyTurnFailed(deps.getActiveRunningGroupRoomIds(), scopedRoomId);
      deps.getActivityTransitionTracker().clear('group', scopedRoomId);
      deps.render();
    },
    maxRounds: 60,
    maxStagnantRounds: 45,
    intervalMs: 1500,
  });

  async function refreshGroupRoomLog(roomId: string): Promise<number> {
    const targetGw = resolveGroupGatewayId(roomId);
    const client = resolveTargetClient(targetGw);
    if (!client) return 0;
    try {
      const logs = await resolveGroupStore(targetGw).fetchLogs(roomId, client);
      syncGroupRoomLogsToState(roomId, logs);
      return logs.length;
    } catch (e) {
      console.warn('[Flux] refreshGroupRoomLog failed:', e);
      return 0;
    }
  }

  function toMessageAttachments(
    items: readonly AppState['attachments'][number][],
  ): MessageViewModel['attachments'] {
    if (items.length === 0) return undefined;
    return items.map(({ id, name, label, type, previewUrl, sizeBytes }) => ({
      id,
      name,
      label,
      type,
      previewUrl,
      sizeBytes,
    }));
  }

  async function sendGroupMessage(roomId: string, text: string): Promise<void> {
    const state = deps.getState();
    if (state.activeEntityGatewayOffline) {
      setTimedDockNotice(deps.t('gateway.offlineReadOnlyNotice'));
      deps.render();
      return;
    }
    const targetGw =
      state.activeFocus.type === 'group' && state.activeFocus.roomId === roomId
        ? (state.activeFocus.gatewayId || state.activeGatewayId)
        : resolveGroupGatewayId(roomId);
    if (targetGw) {
      groupRoomGatewayMap.set(roomId, targetGw);
    }
    const client = resolveTargetClient(targetGw);
    if (!client) return;
    const scopedRoomKey = resolveScopedEntityRuntimeKey(roomId, targetGw, state.gatewayCount);

    deps.onBeforeSendEntity?.('group', roomId);
    const currentAttachments = [...state.attachments];
    state.attachments = [];
    const trimmed = text.trim();
    const finalText = formatAttachmentPromptText(trimmed, currentAttachments, deps.t('dock.attachmentHeader'));
    if (!finalText) return;

    const sentAttachments = toMessageAttachments(currentAttachments);
    const previewText = trimmed || currentAttachments.map((a) => a.name).join(', ');
    const now = Date.now();
    const threadId = activeGroupThreadId && now - activeGroupThreadAt < GROUP_THREAD_GAP_MS
      ? activeGroupThreadId
      : undefined;
    const groupRoomStore = resolveGroupStore(targetGw);
    const baseline = captureGroupLogBaseline(groupRoomStore.getLogs(roomId));

    const userMsgId = `grp-usr-${now}`;
    state.messages.push({
      id: userMsgId,
      ...(targetGw ? { gatewayId: targetGw } : {}),
      role: 'user',
      content: trimmed,
      attachments: sentAttachments,
      timestamp: formatTimestamp(now),
    });
    deps.setPendingScrollToBottom(true);

    // 即时更新该群聊最新消息副标题与时间戳，并排在列表最前
    const allowCross = !targetGw || (state.gatewayCount ?? 1) < 2;
    const matchesTargetRoom = (r: AppState['groupRooms'][number]): boolean =>
      r.roomId === roomId && (!targetGw || !r.gatewayId || r.gatewayId === targetGw);
    const targetRoom =
      state.groupRooms.find(matchesTargetRoom) || (allowCross ? state.groupRooms.find((r) => r.roomId === roomId) : undefined);
    if (targetRoom) {
      targetRoom.lastMessage = previewText;
      targetRoom.updatedAt = now;
      state.groupRooms = [targetRoom, ...state.groupRooms.filter((r) => !matchesTargetRoom(r))];
      promoteSlotGroup(targetGw || targetRoom.gatewayId, matchesTargetRoom, previewText, now);
    }
    applyTurnStarted(deps.getActiveRunningGroupRoomIds(), deps.getUnreadGroupRoomIds(), scopedRoomKey);
    deps.syncActiveGroupSpeakerFromMessages();
    deps.getActivityTransitionTracker().clear('group', scopedRoomKey);

    deps.render();
    deps.scrollStreamToBottom('group message sent');

    try {
      const res = await groupRoomStore.sendMessage(roomId, finalText, 'user', client, { threadId });
      activeGroupThreadId = res.event?.payload?.thread_id || threadId || null;
      activeGroupThreadAt = now;

      void refreshGroupRoomLog(roomId);
      groupPollerManager.startAwaitReply(roomId, baseline);
    } catch (err) {
      applyTurnFailed(deps.getActiveRunningGroupRoomIds(), scopedRoomKey);
      deps.getActivityTransitionTracker().clear('group', scopedRoomKey);
      console.error('[Flux] groups.send failed:', err);
      setTimedDockNotice(deps.t('group.sendFailed', { error: describeRpcError(err) }));
      deps.render();
    }
  }

  async function interruptTurn(): Promise<void> {
    const state = deps.getState();
    const activeGw = state.activeFocus?.gatewayId || state.activeGatewayId;
    const ctx = deps.getActiveStreamingContext();
    const targetLiveId = ctx.activeStreamingLiveId || state.activeLiveSessionId;
    const targetStoredId = ctx.activeStreamingStoredSessionId || state.activeSessionId;
    const scopedStoredId = targetStoredId
      ? resolveScopedEntityRuntimeKey(targetStoredId, activeGw, state.gatewayCount)
      : '';

    // 【贴底意图必须在 flush / setMessageContent 改写 DOM 之前捕获 (Why)】
    //   避免冲刷残留 token 或追加中断文案撑高容器后误判为非贴底，同时清理未执行的工具补丁队列与计时器。
    const wasNearBottomBeforeInterrupt = deps.isStreamNearBottom?.() ?? false;
    deps.getTokenCoalescer().flush();
    deps.clearToolPatchQueue?.();
    deps.stopRunningToolTimers?.();

    const isCurrent = isFocusedGatewaySession(state, ctx.activeStreamingStoredSessionId ?? '', activeGw);
    if (isCurrent && ctx.activeStreamingMessageId) {
      const target = state.messages.find((m) => m.id === ctx.activeStreamingMessageId);
      if (target) {
        if (!target.content) {
          target.content = deps.t('chat.interruptedEmpty');
        } else {
          target.content += deps.t('chat.interruptedSuffix');
        }
        deps.setMessageContent(ctx.activeStreamingMessageId, target.content);
      }
    } else if (scopedStoredId && ctx.activeStreamingMessageId) {
      const cached = deps.getSessionMessagesCache().get(scopedStoredId);
      const target = cached?.find((m) => m.id === ctx.activeStreamingMessageId);
      if (target) {
        target.content = target.content ? target.content + deps.t('chat.interruptedSuffix') : deps.t('chat.interruptedEmpty');
      }
    }

    // 【收敛运行中工具态 (Pitfall)】中断后若 toolCall 仍停留在 running，ToolBlocks 会持续空转 useNow 秒脉冲与旋转指示器。
    const settleRunningTools = (msgs: MessageViewModel[]): void => {
      const now = Date.now();
      for (const msg of msgs) {
        if (!msg.toolCalls) continue;
        for (const tc of msg.toolCalls) {
          if (tc.status === 'running') {
            tc.status = 'completed';
            if (tc.startTime && !tc.durationMs) {
              tc.durationMs = Math.max(100, now - tc.startTime);
            }
          }
        }
      }
    };
    if (isCurrent) {
      settleRunningTools(state.messages);
    }
    if (scopedStoredId) {
      const cached = deps.getSessionMessagesCache().get(scopedStoredId);
      if (cached && cached !== state.messages) {
        settleRunningTools(cached);
      }
    }

    if (isCurrent && wasNearBottomBeforeInterrupt) {
      deps.setPendingScrollToBottom(true);
    }

    const interruptedSessionId = ctx.activeStreamingStoredSessionId;
    const interruptedBotName = ctx.activeStreamingBotName;
    const interruptedGroupRoomId =
      !interruptedSessionId && !interruptedBotName && state.activeFocus.type === 'group'
        ? state.activeFocus.roomId
        : null;
    const interruptedSessionKey = interruptedSessionId
      ? resolveScopedEntityRuntimeKey(interruptedSessionId, activeGw, state.gatewayCount)
      : null;
    if (targetStoredId) {
      deps.onSessionInterrupted?.(targetStoredId, activeGw);
    }
    const interruptedBotKey = interruptedBotName
      ? resolveScopedBotRuntimeKey(interruptedBotName, activeGw, state.gatewayCount)
      : null;
    const interruptedGroupKey = interruptedGroupRoomId
      ? resolveScopedEntityRuntimeKey(interruptedGroupRoomId, activeGw, state.gatewayCount)
      : null;

    settleTurnTermination({
      runningSessionIds: deps.getActiveRunningSessionIds(),
      runningBotNames: deps.getActiveRunningBotNames(),
      runningGroupRoomIds: deps.getActiveRunningGroupRoomIds(),
      sessionId: interruptedSessionKey,
      botName: interruptedBotKey,
      groupRoomId: interruptedGroupKey,
    });
    releaseTurnOwnership(ctx.activeStreamingMessageId, interruptedSessionId, interruptedBotName);
    if (interruptedSessionId) {
      resolveStreamReg(activeGw)?.removeSession(interruptedSessionId);
    }
    disarmTurnWatchdog();
    const tracker = deps.getActivityTransitionTracker();
    if (interruptedSessionKey) tracker.clear('session', interruptedSessionKey);
    if (interruptedBotKey) tracker.clear('bot', interruptedBotKey);
    if (interruptedGroupRoomId) {
      groupPollerManager.stop(interruptedGroupRoomId);
      if (interruptedGroupKey) tracker.clear('group', interruptedGroupKey);
    }

    state.isStreaming = false;
    state.turnStartedAt = undefined;
    deps.setTurnStartedSessionId(null);
    // 【在场指示器】用户主动中断：落中断终态（TTL 8s 自动退场），让「已停手」被看见一次
    armPresenceTerminal({ kind: 'interrupted' });
    deps.setActiveStreamingContext({
      activeStreamingMessageId: null,
      activeStreamingStoredSessionId: null,
      activeStreamingLiveId: null,
      activeStreamingBotName: null,
    });

    // setTimedDockNotice 内部已同步触发一次 render()，避免重复调用二次 render 提前消费贴底标记
    setTimedDockNotice(deps.t('chat.turnInterruptedNotice'));

    // 2. Notify remote gateway
    const client = resolveTargetClient(activeGw);
    if (client && targetLiveId) {
      try {
        await client.call('session.interrupt', { session_id: targetLiveId });
      } catch (e) {
        console.warn('[Hermes Gateway] Remote interrupt notification ignored:', e);
      }
    }
  }

  async function sendMessage(text: string): Promise<void> {
    const state = deps.getState();
    const trimmed = text.trim();
    if (!trimmed && state.attachments.length === 0) return;

    if (state.activeEntityGatewayOffline) {
      setTimedDockNotice(deps.t('gateway.offlineReadOnlyNotice'));
      deps.render();
      return;
    }

    const turnGatewayId = state.activeFocus?.gatewayId || state.activeGatewayId;
    const client = resolveTargetClient(turnGatewayId);
    if (!client) {
      setTimedDockNotice(deps.t('chat.sendGatewayNotConnected'));
      deps.render();
      return;
    }

    // 群聊房间必须走官方 groups.send
    if (state.activeFocus.type === 'group') {
      await sendGroupMessage(state.activeFocus.roomId, trimmed);
      return;
    }

    if (state.isStreaming) {
      setTimedDockNotice(deps.t('chat.turnGeneratingNotice'));
      deps.render();
      return;
    }

    if (!state.activeSessionId) {
      await deps.createNewSession();
    }
    if (state.activeFocus.type === 'session' && state.activeSessionId) {
      deps.onBeforeSendEntity?.('session', state.activeSessionId, state.profileName || undefined);
    }

    const liveId = await deps.ensureLiveSessionId();
    if (resolveTargetClient(turnGatewayId) !== client) {
      return;
    }
    if (!liveId) {
      setTimedDockNotice(deps.t('chat.noLiveChannelNotice'));
      deps.render();
      return;
    }

    state.dockNotice = '';
    if (state.activeSessionId) {
      deps.onTurnSubmitted?.(state.activeSessionId, turnGatewayId);
    }

    // 挂起回滚事务处理
    const armed =
      state.rollbackArmed && state.rollbackArmed.sessionId === state.activeSessionId
        ? state.rollbackArmed
        : null;
    let armedSnapshotForRestore: MessageViewModel[] | null = null;
    let armedRowId: number | null = null;
    if (armed && armed.anchor.kind === 'row') {
      armedRowId = armed.anchor.rowId;
      armedSnapshotForRestore = armed.snapshot.map((m) => ({ ...m }));
      const cut = resolveCutIndexByAnchor(state.messages, armed.anchor);
      if (cut >= 0) {
        state.messages = state.messages.slice(0, cut);
      }
    }
    state.rollbackArmed = null;

    // 处理附件
    const currentAttachments = [...state.attachments];
    state.attachments = [];
    const previewText = trimmed || currentAttachments.map((a) => a.name).join(', ');
    const sentAttachments = toMessageAttachments(currentAttachments);

    const scopedSessionKey = state.activeSessionId
      ? resolveScopedEntityRuntimeKey(state.activeSessionId, turnGatewayId, state.gatewayCount)
      : '';
    if (scopedSessionKey) {
      deps.getSessionDrafts().delete(scopedSessionKey);
    }

    const turnSeq = ++nextTurnSeq;
    const nowMs = Date.now();
    const userMsgId = `usr-${nowMs}-${turnSeq}`;
    const userMsg: MessageViewModel = {
      id: userMsgId,
      ...(turnGatewayId ? { gatewayId: turnGatewayId } : {}),
      role: 'user',
      content: trimmed,
      attachments: sentAttachments,
      timestamp: formatClockTime(new Date(), true),
    };
    state.messages.push(userMsg);

    const assistantMsgId = `ast-${nowMs}-${turnSeq}`;
    const targetStoredSessionId = state.activeSessionId;
    deps.setActiveStreamingContext({
      activeStreamingMessageId: assistantMsgId,
      activeStreamingStoredSessionId: targetStoredSessionId,
      activeStreamingLiveId: liveId,
    });
    if (liveId && state.activeSessionId) {
      resolveHandleReg(turnGatewayId).register({ liveId, storedId: state.activeSessionId });
    }
    const ownerSessionKey = state.activeSessionId
      ? scopedEntityKey(turnGatewayId, state.activeSessionId)
      : '';
    const allowCrossSess = !turnGatewayId || (state.gatewayCount ?? 1) < 2;
    const activeSess = state.activeSessionId
      ? state.sessions.find(
          (s) => s.id === state.activeSessionId && (!turnGatewayId || !s.gatewayId || s.gatewayId === turnGatewayId),
        ) || (allowCrossSess ? state.sessions.find((s) => s.id === state.activeSessionId) : undefined)
      : undefined;
    if (state.activeSessionId) {
      sessionTurnOwner.set(ownerSessionKey, assistantMsgId);
      applyTurnStarted(deps.getActiveRunningSessionIds(), deps.getUnreadSessionIds(), scopedSessionKey);
      deps.getActivityTransitionTracker().clear('session', scopedSessionKey);
      if (activeSess) {
        activeSess.preview = previewText;
        activeSess.timestamp = Date.now();
        activeSess.time = formatTimestamp(Date.now());
        state.sessions = [activeSess, ...state.sessions.filter((s) => s !== activeSess)];
        const slotGw = turnGatewayId || activeSess.gatewayId;
        if (slotGw && deps.mutateSlotSessions) deps.mutateSlotSessions(slotGw, (prev) => { const h = prev.find((s) => s.id === activeSess.id && (!slotGw || !s.gatewayId || s.gatewayId === slotGw)); return h ? [{ ...h, preview: previewText, timestamp: activeSess.timestamp, time: activeSess.time }, ...prev.filter((s) => s !== h)] : prev; });
      }
    }

    const currentFocus = state.activeFocus;
    const focusBotName = currentFocus.type === 'bot' ? currentFocus.botName : null;
    const ownerBotKey = focusBotName ? scopedBotKey(turnGatewayId, focusBotName) : '';
    const scopedBotKeyVal = focusBotName ? resolveScopedBotRuntimeKey(focusBotName, turnGatewayId, state.gatewayCount) : '';
    const submittedSessionBot = activeSess?.botName || '';
    const submittedProfile = focusBotName || submittedSessionBot || state.profileName || '';
    const submittedProfileName = submittedProfile || 'default';
    deps.setActiveStreamingContext({ activeStreamingBotName: focusBotName });
    if (currentFocus.type === 'bot') {
      botTurnOwner.set(ownerBotKey, assistantMsgId);
      applyTurnStarted(deps.getActiveRunningBotNames(), deps.getUnreadBotNames(), scopedBotKeyVal);
      deps.getActivityTransitionTracker().clear('bot', scopedBotKeyVal);
      deps.getBotActivityStore().updateLatestActivity(currentFocus.botName, previewText, Date.now(), turnGatewayId);
    }

    const assistantMsg: MessageViewModel = {
      id: assistantMsgId,
      ...(turnGatewayId ? { gatewayId: turnGatewayId } : {}),
      role: 'assistant',
      content: '',
      thought: '',
      timestamp: formatClockTime(new Date(), true),
    };
    state.messages.push(assistantMsg);

    resolveStreamReg(turnGatewayId)?.registerStream({
      storedSessionId: targetStoredSessionId,
      liveSessionId: liveId,
      messageId: assistantMsgId,
      botName: focusBotName,
      origin: 'local',
      startedAt: nowMs,
      userMessageSynced: true,
      nowMs,
    });

    deps.getSessionMessagesCache().set(scopedSessionKey, [...state.messages]);

    // 【主动意图对齐 (Why)】用户发出新 Prompt，明确要求观察最新回合。
    //   解除历史回溯冻结并强制将窗口对齐到尾部，保证新消息在 DOM 中存在，流式直写锚点可用。
    deps.setMessageWindowUserExpanded?.(false);
    deps.ensureMessageWindow?.(state.messages.length);

    state.isStreaming = true;
    state.turnStartedAt = Date.now();
    deps.setTurnStartedSessionId(state.activeSessionId);
    clearPresenceTerminal();
    deps.getTokenCoalescer().flush();
    deps.getTokenCoalescer().clear();
    armTurnWatchdog();
    deps.setPendingScrollToBottom(true);
    deps.render();
    deps.scrollStreamToBottom('message sent');
    deps.logStream?.info?.('turn started', { session: state.activeLiveSessionId, chars: trimmed.length });

    const getOwnedSessionId = (): string =>
      targetStoredSessionId &&
      ownerSessionKey &&
      sessionTurnOwner.get(ownerSessionKey) === assistantMsgId &&
      deps.getActiveRunningSessionIds().has(scopedSessionKey)
        ? targetStoredSessionId
        : '';

    const getOwnedBotName = (): string =>
      focusBotName &&
      ownerBotKey &&
      botTurnOwner.get(ownerBotKey) === assistantMsgId &&
      deps.getActiveRunningBotNames().has(scopedBotKeyVal)
        ? focusBotName
        : '';

    const failSubmittedTurn = (assistantContent: string, terminalReason: string, rollbackReason: string): void => {
      if (resolveTargetClient(turnGatewayId) !== client) return;
      const ctxNow = deps.getActiveStreamingContext();
      const ownsStreamCtx = ctxNow.activeStreamingMessageId === assistantMsgId;
      const ownedSessionId = getOwnedSessionId();
      const ownedBotName = getOwnedBotName();
      if (!ownsStreamCtx && !ownedSessionId && !ownedBotName) return;

      assistantMsg.content = assistantContent;
      const focusCheckState = state.activeSessionId ? state : { ...state, activeSessionId: '__draft__' };
      const isFocused = isFocusedGatewaySession(focusCheckState, targetStoredSessionId || '__draft__', turnGatewayId);
      if (ownedSessionId) {
        sessionTurnOwner.delete(ownerSessionKey);
        resolveStreamReg(turnGatewayId)?.removeSession(ownedSessionId);
        applyTurnFailed(deps.getActiveRunningSessionIds(), scopedSessionKey);
        deps.getActivityTransitionTracker().clear('session', scopedSessionKey);
      }
      if (ownsStreamCtx) {
        if (isFocused) {
          state.isStreaming = false;
          armPresenceTerminal({ kind: 'failed', message: terminalReason });
        }
        deps.setActiveStreamingContext({
          activeStreamingMessageId: null,
          activeStreamingStoredSessionId: null,
          activeStreamingLiveId: null,
          activeStreamingBotName: null,
        });
        disarmTurnWatchdog();
      }
      if (ownedBotName) {
        botTurnOwner.delete(ownerBotKey);
        applyTurnFailed(deps.getActiveRunningBotNames(), scopedBotKeyVal);
        deps.getActivityTransitionTracker().clear('bot', scopedBotKeyVal);
      }
      if (armedSnapshotForRestore && (ownsStreamCtx || ownedSessionId)) {
        if (scopedSessionKey) {
          deps.getSessionMessagesCache().set(scopedSessionKey, [...armedSnapshotForRestore]);
        }
        if (isFocused) {
          state.messages = armedSnapshotForRestore;
          setTimedDockNotice(deps.t('chat.rollbackFailed', { reason: rollbackReason }));
        }
      }
      deps.render();
    };

    try {
      const uploadOutcome = await uploadTurnAttachments({
        attachments: currentAttachments,
        client,
        liveId,
        profile: submittedProfile || undefined,
        shouldAbort: () =>
          resolveTargetClient(turnGatewayId) !== client ||
          deps.getActiveStreamingContext().activeStreamingMessageId !== assistantMsgId,
        onFileUploaded: () => feedTurnWatchdog(),
      });

      if (resolveTargetClient(turnGatewayId) !== client) {
        return;
      }
      const ctxAfterUpload = deps.getActiveStreamingContext();
      if (ctxAfterUpload.activeStreamingMessageId !== assistantMsgId || uploadOutcome.status === 'aborted') {
        if (getOwnedSessionId() || getOwnedBotName()) {
          failSubmittedTurn(deps.t('chat.interruptedEmpty'), 'superseded', 'superseded');
        }
        return;
      }
      if (uploadOutcome.status === 'failed') {
        const reason = describeRpcError(uploadOutcome.error);
        const errMsg = deps.t('chat.attachmentUploadFailed', {
          name: uploadOutcome.failedName,
          reason,
        });
        deps.logStream?.warn?.('attachment upload failed', {
          name: uploadOutcome.failedName,
          error: reason,
        });
        const focusCheckState = state.activeSessionId ? state : { ...state, activeSessionId: '__draft__' };
        if (
          isFocusedGatewaySession(focusCheckState, targetStoredSessionId || '__draft__', turnGatewayId) &&
          state.attachments.length === 0
        ) {
          state.attachments = currentAttachments;
        }
        setTimedDockNotice(errMsg, 6000, { skipRender: true });
        failSubmittedTurn(errMsg, reason, reason);
        return;
      }

      const finalText = formatAttachmentPromptText(
        trimmed,
        uploadOutcome.manifestAttachments,
        deps.t('dock.attachmentHeader'),
      );

      let submitResult: PromptSubmitResult;
      if (armedRowId !== null) {
        submitResult = await deps.getInteractiveService().truncateAndSubmit(resolveTargetRpcCaller(client), {
          sessionId: liveId,
          text: finalText,
          rowId: armedRowId,
        });
      } else {
        submitResult = await client.call<PromptSubmitResult>('prompt.submit', {
          session_id: liveId,
          text: finalText,
        });
      }

      if (resolveTargetClient(turnGatewayId) !== client) {
        return;
      }

      const acceptedStatuses = new Set(['streaming', 'queued', 'steered', 'redirected']);
      if (submitResult?.status && !acceptedStatuses.has(submitResult.status)) {
        const rejectedStatus = String(submitResult.status);
        failSubmittedTurn(
          deps.t('chat.gatewayNotAccepted', { status: rejectedStatus }),
          `status=${rejectedStatus}`,
          rejectedStatus,
        );
        return;
      }

      if (typeof submitResult?.user_row_id === 'number' && submitResult.user_row_id > 0) {
        userMsg.rowId = submitResult.user_row_id;
        if (scopedSessionKey) {
          const cached = deps.getSessionMessagesCache().get(scopedSessionKey);
          const cachedUser = cached?.find((m) => m.id === userMsg.id);
          if (cachedUser) cachedUser.rowId = submitResult.user_row_id;
        }
      }

      // 多端并发提交竞态收敛：另一端已先开启当前回合，网关把本次提交入队（queued）或注入（steered/redirected）。
      // 此时立即撤下本地误创建的空助手占位行（queued 连同用户行进 queuedMessages），并触发附着远端真实在途流。
      if (
        (submitResult?.status === 'queued' || submitResult?.status === 'steered' || submitResult?.status === 'redirected') &&
        targetStoredSessionId
      ) {
        const isQueuedRace = submitResult.status === 'queued';
        const isRaceFocused = isFocusedGatewaySession(state, targetStoredSessionId, turnGatewayId);
        const stripIds = isQueuedRace ? new Set([userMsgId, assistantMsgId]) : new Set([assistantMsgId]);
        if (isRaceFocused) state.messages = state.messages.filter((m) => !stripIds.has(m.id));
        const cached = deps.getSessionMessagesCache().get(scopedSessionKey);
        if (cached && cached !== state.messages) {
          deps.getSessionMessagesCache().set(
            scopedSessionKey,
            cached.filter((m) => !stripIds.has(m.id)),
          );
        }
        releaseTurnOwnership(assistantMsgId, targetStoredSessionId, focusBotName);
        const registry = resolveStreamReg(turnGatewayId);
        if (registry?.getBySession(targetStoredSessionId)?.messageId === assistantMsgId) {
          registry.removeSession(targetStoredSessionId);
        }
        if (focusBotName && !registry?.hasSession(targetStoredSessionId)) {
          deps.getActiveRunningBotNames().delete(scopedBotKeyVal);
          deps.getActivityTransitionTracker().clear('bot', scopedBotKeyVal);
        }
        if (deps.getActiveStreamingContext().activeStreamingMessageId === assistantMsgId) {
          deps.setActiveStreamingContext({
            activeStreamingMessageId: null,
            activeStreamingStoredSessionId: null,
            activeStreamingLiveId: null,
            activeStreamingBotName: null,
          });
        }
        if (!registry?.hasSession(targetStoredSessionId)) {
          if (isRaceFocused) {
            state.isStreaming = false;
            state.turnStartedAt = undefined;
            deps.setTurnStartedSessionId(null);
          }
          disarmTurnWatchdog();
        }
        if (isQueuedRace && isRaceFocused) {
          const hasRealAdmission =
            typeof submitResult.admission_id === 'string' && submitResult.admission_id.trim().length > 0;
          const admissionId = hasRealAdmission
            ? submitResult.admission_id!.trim()
            : `queued-${nowMs}-${turnSeq}`;
          const existingQueue = Array.isArray(state.queuedMessages) ? state.queuedMessages : [];
          if (!existingQueue.some((q) => q.admissionId === admissionId)) {
            state.queuedMessages = [
              ...existingQueue,
              {
                id: admissionId,
                admissionId,
                text: finalText,
                sessionId: targetStoredSessionId,
                ...(turnGatewayId ? { gatewayId: turnGatewayId } : {}),
                source: hasRealAdmission ? 'canonical' : 'remote-readonly',
                controls: hasRealAdmission ? ['edit', 'steer', 'cancel'] : [],
              },
            ];
          }
        }
        deps.render();
        void deps.onQueuedSubmitRace?.(targetStoredSessionId, turnGatewayId);
        return;
      }

      if (armedRowId !== null && targetStoredSessionId) {
        deps.getSessionHistoryTrust().set(scopedSessionKey, 'server-priority');
        deps.forgetOlderCursorState(targetStoredSessionId, turnGatewayId);
        if (isFocusedGatewaySession(state, targetStoredSessionId, turnGatewayId)) state.hasOlderMessages = false;

        let survivorMap: Map<number, number | null> | null = null;
        if (submitResult?.survivor_row_id_map && typeof submitResult.survivor_row_id_map === 'object') {
          survivorMap = new Map();
          for (const [k, v] of Object.entries(submitResult.survivor_row_id_map)) {
            const numKey = Number(k);
            if (Number.isFinite(numKey)) {
              survivorMap.set(numKey, typeof v === 'number' && Number.isFinite(v) ? v : null);
            }
          }
        }
        const truncateCacheRef: CacheChannelRef = {
          ...(turnGatewayId ? { gatewayId: turnGatewayId } : {}),
          profile: submittedProfileName,
          channel: 'session',
          channelId: targetStoredSessionId,
        };
        const cacheService = deps.getCacheService();
        void cacheService.truncate(truncateCacheRef, armedRowId, survivorMap).catch((e) => {
          console.warn('[Flux:cache] truncate cache failed:', e);
        });
      }
    } catch (err) {
      console.error('[Hermes Gateway] prompt.submit failed:', err);
      const errMsg = describeRpcError(err);
      failSubmittedTurn(
        deps.t('chat.submitFailed', { error: errMsg }),
        errMsg,
        errMsg,
      );
    }
  }

  function armCapsuleTimers(taskId: string): void {
    armSideAgentCapsuleTimers({
      taskId,
      getState: deps.getState,
      render: deps.render,
      t: deps.t,
    });
  }

  async function askSideAgent(
    kind: 'btw' | 'delegation',
    targetProfile: string,
    question: string,
  ): Promise<void> {
    await executeAskSideAgent({
      kind,
      targetProfile,
      question,
      getState: deps.getState,
      resolveTargetClient,
      resolveTargetRpcCaller,
      ensureLiveSessionId: deps.ensureLiveSessionId,
      getHandoffService: deps.getHandoffService,
      setTimedDockNotice,
      render: deps.render,
      t: deps.t,
    });
  }

  async function routeSend(text: string): Promise<void> {
    const state = deps.getState();
    const sessionKind = deriveSessionKind(state.activeFocus);
    const knownProfiles = collectKnownSendProfiles(state);
    const route = planSendRoute({
      text,
      sessionKind,
      knownProfiles,
      pickedMentionToken: state.pickedMention?.profile ?? null,
    });
    state.pickedMention = null;

    switch (route.kind) {
      case 'plain':
        if (route.text.startsWith('/') && resolveTargetClient(state.activeFocus.gatewayId || state.activeGatewayId)) {
          await deps.runSlashCommand(route.text);
          return;
        }
        await sendMessage(route.text);
        return;
      case 'group-message':
      case 'mention-group':
        if (route.text.trim().startsWith('/') && resolveTargetClient(state.activeFocus.gatewayId || state.activeGatewayId)) { await deps.runSlashCommand(route.text.trim()); return; }
        if (state.activeFocus.type === 'group' && state.activeFocus.roomId) {
          await sendGroupMessage(state.activeFocus.roomId, route.text);
        } else {
          setTimedDockNotice(deps.t('group.sendFailed', { error: 'Active group room focus lost' }));
          deps.render();
        }
        return;
      case 'mention-btw':
        await askSideAgent('btw', route.targetProfile, route.cleanText);
        return;
      case 'mention-subagent':
        await askSideAgent('delegation', route.targetProfile, route.cleanText);
        return;
      default: {
        const exhaustive: never = route;
        void exhaustive;
        return;
      }
    }
  }

  function resetActiveGroupThread(): void {
    activeGroupThreadId = null;
    activeGroupThreadAt = 0;
  }

  return {
    armTurnWatchdog,
    feedTurnWatchdog,
    disarmTurnWatchdog,
    isStreamingActiveForCurrentSession,
    clearPresenceTerminal,
    armPresenceTerminal,
    setTimedDockNotice,
    clearTimedDockNotice,
    interruptTurn,
    sendGroupMessage,
    syncGroupRoomLogsToState,
    refreshGroupRoomLog,
    resetActiveGroupThread,
    getGroupPollerManager: () => groupPollerManager,
    sendMessage,
    routeSend,
    enqueueDraft: () => deps.enqueueDraft(),
    handleQueueAction: (action, admissionId) => deps.handleQueueAction(action, admissionId),
    askSideAgent,
    armCapsuleTimers,
  };
}
