/**
 * Hermes Flux 会话生命周期与设置切换服务（Session Operation Service）
 *
 * 【设计意图 (Why)】
 *   将会话 CRUD（新建、删除、重命名）、列表状态切换（置顶、归档、导出、复制 ID）、
 *   激活会话切换与焦点移交（selectSession，含草稿暂存/恢复与挂起回滚安全解除）、
 *   模型与思考级别切换（switchModel, switchReasoning, switchApproval）及
 *   会话列表刷新防抖调度彻底从 index.ts 中解耦。
 *   使得复杂的会话生命周期与 RPC 调度逻辑能够脱离 DOM 运行，具备可单测性与单向依赖纯度。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. deleteSession 必须在改写 activeSessionId 之前触发 handleArmedOnDelete 与
 *      sessionListGeneration.invalidateForDelete，防止删除在途的迟滞快照复活已删会话，
 *      且防范挂起回滚快照泄漏或跨会话污染；
 *   2. createNewSession 创建成功前必须先行调用 disarmRollbackOnLeave(state.activeSessionId)，
 *      解除当前挂起回滚，并在切入后设置 isStreaming = activeStreamingStoredSessionId === handles.storedId；
 *   3. selectSession 必须在离开前保存草稿，切入后仅当用户尚未输入新文字时（Non-Destructive）
 *      才恢复旧草稿，等待消息返回后若用户已切走，坚决丢弃迟到的焦点与草稿；
 *   4. switchModel / switchReasoning 在群聊视口（activeFocus.type === 'group'）时绝对禁止向
 *      不存在的 session 发送 config.set，群聊模型由网关调度，否则网关返回 4001 session not found；
 *   5. exportMarkdown 必须过滤掉 displayKind === 'hidden' 的行，避免机器事件和交接文本被导出为用户发言。
 *
 * 【约束与规则 (Rules)】
 *   1. 单向依赖：严禁反向 import index.js，所有外部状态读写与 UI 渲染通过 SessionOperationDeps 注入；
 *   2. 严格类型约束：0 TS 报错，严禁使用 `as any`；
 *   3. 零文本写死：通知、错误与占位提示优先经由 `deps.t` 国际化字典输出。
 */

import { resolveScopedEntityRuntimeKey, type AppState } from '../state/appState.js';
import { clearQueueForSession } from '../queueControl.js';
import type { HermesDesktopBridge } from '../../preload/index.js';
import {
  type HermesGatewayClient,
  type GatewayRestProxy,
  type NormalizedSession,
  type SessionHandleRegistry,
  type CacheChannelRef,
  type CacheService,
  type AgentProfile,
  type LiveStreamRegistry,
  RpcErrorCode,
  normalizeWorkspacePath,
  readSessionHandles,
  toPendingSession,
  upsertSession,
  applyEnteredRead,
  SessionListGeneration,
  normalizeOrgProfileName,
} from '@hermes-flux/core';
import { fetchSlotSessionsReconciled } from './sessionListSyncHelper.js';
import { deleteRemoteSession, isFocusedSession } from './sessionDeletion.js';
import type { ConfigSetResult } from '@hermes-flux/core';
import type { RpcConfirmRequestOptions } from './interactivePromptService.js';
import type { I18nKey, MessageViewModel } from '@hermes-flux/ui';
import {
  GATEWAY_REASONING_EFFORT_MAP,
  applyModelReasoningSelection,
  displaySessionModel,
  readBotModel,
  SessionModelRequests,
  persistStorageKeyValue,
  resolveSwitchModelReasoning,
} from './modelReasoningHelper.js';
import { planRollbackLeaveRestore } from '../rollbackTransaction.js';
import { isCorruptedSystemErrorDraft, type SessionDraftStore } from '../persistence/sessionDrafts.js';
import {
  describeRpcError,
  executeSessionCreateRpc,
  isExtraInputsError,
  resolveNewSessionProfile,
  rpcErrorCode,
} from './sessionCreatePayload.js';

export { rpcErrorCode, describeRpcError, isExtraInputsError };

function matchesSessionTarget(
  session: NormalizedSession,
  id: string,
  gatewayId?: string,
  normalizedProfile?: string | null,
): boolean {
  if (session.id !== id) return false;
  if (normalizedProfile && normalizeOrgProfileName(session.botName) !== normalizedProfile) return false;
  if (gatewayId && session.gatewayId && session.gatewayId !== gatewayId) return false;
  return true;
}

function sessionCompositeKey(session: { id: string; botName?: string }): string {
  return `${normalizeOrgProfileName(session.botName)}::${session.id}`;
}

function upsertSessionByCompositeKey(
  list: NormalizedSession[],
  session: NormalizedSession,
  gatewayId?: string,
): NormalizedSession[] {
  const key = sessionCompositeKey(session);
  const index = list.findIndex(
    (item) =>
      sessionCompositeKey(item) === key &&
      (!gatewayId || !item.gatewayId || item.gatewayId === gatewayId),
  );
  if (index === -1) return [session, ...list];
  const next = list.slice();
  next[index] = { ...next[index], ...session };
  return next;
}

export type SessionAnchorCapturer = () => unknown;

export type SessionEnterBeginHook = (sessionId: string, options?: { forcePinToBottom?: boolean }) => void;

export interface SessionOperationDeps {
  readonly getState: () => AppState;
  readonly getGatewayClient: () => HermesGatewayClient | null;
  readonly getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  readonly getGatewayUrlForGateway?: (gatewayId?: string) => string;
  readonly getSessionRestProxy?: (gatewayId: string) => GatewayRestProxy | undefined;
  readonly onActiveFocusChanged?: () => void;
  readonly onDropConversationScope?: (scopeKey: string) => void;
  readonly getDesktopApi?: () => HermesDesktopBridge | undefined;
  readonly getCurrentTicket: () => string | null;
  readonly getEffectiveUrl: (url?: string) => string;
  readonly render: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly showToast: (message: string, durationMs?: number) => void;
  readonly setTimedDockNotice: (notice: string, durationMs?: number) => void;
  readonly clearTimedDockNotice?: () => void;
  readonly restoreComposerFocus: () => void;

  readonly sessionDrafts: SessionDraftStore;
  readonly sessionMessagesCache: Map<string, MessageViewModel[]>;
  readonly unreadSessionIds: Set<string>;
  readonly activeRunningSessionIds: Set<string>;
  readonly activityTransitionTracker: { clear: (type: 'session' | 'group' | 'bot', id: string) => void };
  readonly sessionHandleRegistry: SessionHandleRegistry;
  readonly getSessionHandleRegistryForGateway?: (gatewayId?: string) => SessionHandleRegistry;
  readonly cacheService: CacheService;
  readonly persistSessionsToCache: (sessions: NormalizedSession[]) => void;
  readonly forgetOlderCursorState: (sessionId: string, gatewayId?: string) => void;
  readonly onMultiGatewayRefresh?: () => Promise<boolean>;
  readonly getConnectedGatewayClients?: () => Array<{ gatewayId: string; client: HermesGatewayClient }>;
  readonly setSlotSessions?: (gatewayId: string, sessions: NormalizedSession[]) => void;
  readonly mutateSlotSessions?: (
    gatewayId: string,
    updater: (prev: NormalizedSession[]) => NormalizedSession[],
  ) => void;
  readonly setSlotProfiles?: (gatewayId: string, profiles: AgentProfile[]) => void;
  readonly getTicketForGateway?: (gatewayId?: string) => string | null;
  readonly sessionListGeneration: { invalidateForDelete: () => void };

  // 流式管理相关
  readonly getActiveStreamingStoredSessionId: () => string | null;
  readonly getActiveStreamingMessageId?: () => string | null;
  readonly getLiveStreamRegistry?: () => LiveStreamRegistry;
  readonly getLiveStreamRegistryForGateway?: (gatewayId?: string) => LiveStreamRegistry | undefined;
  readonly scheduleToolPatch?: (messageId: string) => void;
  readonly resetActiveStreamingState: () => void;
  readonly onReenterSameSession?: (sessionId: string) => void;
  readonly onSyncFocusedStream?: (sessionId: string) => void;

  // 视口与滚动控制
  readonly setPendingScrollToBottom: (val: boolean) => void;
  beginSessionEnter?: SessionEnterBeginHook;
  readonly setLastMessagesSnapshot: (val: unknown) => void;
  captureStreamAnchor?: SessionAnchorCapturer;
  /** 切会话离开时、captureStreamAnchor 之前调用：取消平滑回底且禁写 instant */
  readonly cancelSmoothScrollOnLeave?: () => void;

  // 跨服务联动
  readonly loadMessages: (sessionId: string, targetBotName?: string, gatewayId?: string) => Promise<void>;
  readonly openBotChat: (botName: string, gatewayId?: string) => Promise<void>;
  readonly ensureLiveSessionId: () => Promise<string>;
  readonly fetchSessions?: () => Promise<void>;
  readonly incrementActiveLoadMessagesGeneration?: () => number;
  readonly sessionPreviewCache?: Map<string, { lastActive: number; text: string; botName?: string }>;
  readonly formatSessionTime?: (ts: number) => string;
  readonly resolveAgentAvatar?: (name?: string, gatewayId?: string) => string;
  readonly syncProfileLastMessages?: () => void;
  readonly logSessionWarn?: (msg: string, meta?: Record<string, unknown>) => void;
  readonly logSessionDebug?: (msg: string, meta?: Record<string, unknown>) => void;
  readonly onSessionActivated?: (storedSessionId: string, profile?: string, gatewayId?: string) => void;
  readonly onLiveSessionReady?: (
    storedSessionId: string,
    liveSessionId: string,
    info?: Record<string, unknown> | null,
    profile?: string,
    gatewayId?: string,
  ) => void;
  readonly onSessionCreatedInContainer?: (
    profile: string,
    storedSessionId: string,
    containerId: string,
  ) => Promise<void> | void;
  readonly onSessionDeleted?: (storedSessionId: string, profile?: string, gatewayId?: string) => void;
  readonly clearSessionStatus?: (storedSessionId: string, gatewayId?: string) => void;
  readonly clearSessionPrompts?: (storedSessionId: string) => void;
  readonly onSessionInteractiveBound?: (storedSessionId: string, liveSessionId: string, gatewayId?: string) => void;
  readonly requestRpcConfirm?: (
    options: RpcConfirmRequestOptions,
  ) => Promise<'confirm' | 'confirm_always' | 'cancel'>;

  // 可选 DOM/环境抽象（便于脱离 DOM 纯逻辑单测）
  readonly getPromptInputValue?: () => string;
  readonly setPromptInputValue?: (val: string) => void;
  readonly focusPromptInput?: () => void;
  readonly promptDialog?: (title: string, defaultVal: string) => string | null;
  readonly writeClipboardText?: (text: string) => Promise<void>;
  readonly storage?: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  };
}

export class SessionOperationService {
  private sessionsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly modelRequests = new SessionModelRequests();

  constructor(private readonly deps: SessionOperationDeps) {}

  private resolveTargetClient(gatewayId?: string): HermesGatewayClient | null {
    return this.deps.getClientForGateway
      ? (this.deps.getClientForGateway(gatewayId) ?? (!gatewayId && (this.deps.getState().gatewayCount ?? 1) < 2 ? this.deps.getGatewayClient() : null))
      : this.deps.getGatewayClient();
  }

  private resolveStreamRegistry(gatewayId?: string): LiveStreamRegistry | undefined {
    return this.deps.getLiveStreamRegistryForGateway?.(gatewayId) ?? this.deps.getLiveStreamRegistry?.();
  }

  /** 离开当前会话前解除挂起回滚：把被乐观裁撤的历史恢复到该会话缓存，防止横幅跨会话泄漏与快照污染 */
  disarmRollbackOnLeave(outgoingSessionId?: string): void {
    const state = this.deps.getState();
    const armed = state.rollbackArmed;
    if (!armed) return;
    const plan = planRollbackLeaveRestore(armed, outgoingSessionId ?? state.activeSessionId);
    state.rollbackArmed = null;
    if (plan) {
      const targetGw = state.activeFocus?.gatewayId || state.activeGatewayId;
      const cacheKey = resolveScopedEntityRuntimeKey(plan.restoreSessionId, targetGw, state.gatewayCount);
      this.deps.sessionMessagesCache.set(cacheKey, plan.restore);
    }
  }

  /**
   * 删除会话时的挂起回滚处置（主路径与 4007 快速清理分支共用）。
   * 被删会话正是持有 armed 的会话：会话将消失，直接丢弃 armed，不往被删缓存回写；
   * 否则按离开语义处理（armed 属于别的会话时 planRollbackLeaveRestore 返回 null，仅丢弃）。
   */
  handleArmedOnDelete(id: string): void {
    const state = this.deps.getState();
    if (state.rollbackArmed && state.rollbackArmed.sessionId === id) {
      state.rollbackArmed = null;
      return;
    }
    this.disarmRollbackOnLeave(id);
  }

  /** 创建新会话，成功返回持久化会话 ID，失败或未连接返回 null */
  async createNewSession(options?: {
    profile?: string;
    projectId?: string;
    containerId?: string;
    title?: string;
    gatewayId?: string;
  }): Promise<string | null> {
    const state = this.deps.getState();
    const targetGw = options?.gatewayId || state.activeFocus?.gatewayId || state.activeGatewayId;
    const gatewayClient = this.resolveTargetClient(targetGw);

    if (!gatewayClient) {
      this.deps.setTimedDockNotice('Gateway not connected, cannot create session');
      this.deps.render();
      return null;
    }

    const targetProfile = resolveNewSessionProfile({
      explicitProfile: options?.profile, stateProfileName: state.profileName, gatewaySkinProfile: gatewayClient.getGatewayReadyState?.().skinProfile, gatewayProfiles: state.profiles, targetGatewayId: targetGw,
    });
    const targetTitle = options?.title || this.deps.t('chat.defaultTaskTitle');
    const targetProjectId = options?.projectId;
    const targetContainerId = options?.containerId;

    let targetCwd: string | undefined;
    if (targetProjectId) {
      const proj =
        state.projects.find(
          (p) => p.id === targetProjectId && !p.archived && (!targetGw || !p.gatewayId || p.gatewayId === targetGw),
        ) ?? state.projects.find((p) => p.id === targetProjectId && !p.archived);
      if (proj?.path) targetCwd = proj.path;
    }

    // Preserve draft for current session before creating new
    const currentInputVal = this.getInputValue();
    if (state.activeSessionId && currentInputVal !== undefined) {
      const outgoingGw = state.activeFocus?.gatewayId || state.activeGatewayId;
      const draftKey = resolveScopedEntityRuntimeKey(state.activeSessionId, outgoingGw, state.gatewayCount);
      this.deps.sessionDrafts.set(draftKey, currentInputVal);
    }

    try {
      const res = await executeSessionCreateRpc(gatewayClient, {
        title: targetTitle,
        profile: targetProfile,
        ...(targetCwd ? { cwd: targetCwd } : {}),
      });

      const handles = readSessionHandles(res);
      if (!handles) {
        this.deps.setTimedDockNotice('Gateway did not return new session handle');
        this.deps.render();
        return null;
      }
      (this.deps.getSessionHandleRegistryForGateway?.(targetGw) ?? this.deps.sessionHandleRegistry).register(handles);

      // 切到新会话前解除旧会话挂起回滚（P0-2 防横幅泄漏与快照丢失），必须在改写 activeSessionId 之前
      this.disarmRollbackOnLeave(state.activeSessionId);
      state.profileName = targetProfile;
      state.activeSessionId = handles.storedId;
      state.activeGatewayId = targetGw;
      state.activeLiveSessionId = handles.liveId;
      // 新建会话必须强制贴底：它没有历史记忆，且首条消息到达后要自动跟到最新。
      this.deps.beginSessionEnter?.(handles.storedId, { forcePinToBottom: true });
      state.activeFocus = targetGw
        ? { type: 'session', sessionId: handles.storedId, gatewayId: targetGw }
        : { type: 'session', sessionId: handles.storedId };
      const rawInfo = res?.info && typeof res.info === 'object' ? { ...res.info } : res;
      displaySessionModel(state, rawInfo, readBotModel(state, targetProfile, targetGw));
      this.deps.onActiveFocusChanged?.();
      state.messages = [];
      const createdCacheKey = resolveScopedEntityRuntimeKey(handles.storedId, targetGw, state.gatewayCount);
      this.deps.sessionMessagesCache.set(createdCacheKey, []);
      state.dockNotice = '';
      state.modelMenuOpen = false;

      // Reset streaming indicators for the newly focused session
      state.isStreaming = this.deps.getActiveStreamingStoredSessionId() === handles.storedId;

      // session.list does not expose a brand-new session until its first turn is persisted
      if (!state.pendingSessionIds.includes(handles.storedId)) {
        state.pendingSessionIds = [handles.storedId, ...state.pendingSessionIds];
      }
      const matchingProfile =
        state.profiles.find(
          (p) => p.name === targetProfile && (!targetGw || !p.gatewayId || p.gatewayId === targetGw),
        ) ?? (!targetGw ? state.profiles.find((p) => p.name === targetProfile) : undefined);
      const normTargetCwd = targetCwd ? normalizeWorkspacePath(targetCwd) : '';
      if (normTargetCwd) {
        state.sessionCwds = { ...(state.sessionCwds ?? {}), [createdCacheKey]: normTargetCwd };
      }
      const newSessionEntry: NormalizedSession = {
        ...toPendingSession(handles, targetTitle),
        model: state.selectedModel,
        botName: targetProfile,
        botDisplayName: matchingProfile?.displayName || targetProfile,
        botAvatar: matchingProfile?.avatar || '',
        projectId: targetProjectId,
        cwd: normTargetCwd || targetCwd,
        ...(targetGw ? { gatewayId: targetGw } : {}),
      };
      state.sessions = upsertSession(state.sessions, newSessionEntry);
      if (targetGw && this.deps.mutateSlotSessions) {
        this.deps.mutateSlotSessions(targetGw, (prev) => upsertSession([...prev], newSessionEntry));
      }
      this.deps.onSessionActivated?.(handles.storedId, targetProfile, targetGw);
      this.deps.onLiveSessionReady?.(handles.storedId, handles.liveId, rawInfo, targetProfile, targetGw);
      this.deps.onSessionInteractiveBound?.(handles.storedId, handles.liveId, targetGw);
      if (targetContainerId) {
        void this.deps.onSessionCreatedInContainer?.(targetProfile, handles.storedId, targetContainerId);
      }

      this.deps.render();

      // Clear input for the new clean session
      this.setInputValue('');
      this.focusInput();

      return handles.storedId;
    } catch (e) {
      console.error('[Hermes Gateway] Create session failed:', e);
      this.deps.setTimedDockNotice(`Create session failed: ${describeRpcError(e)}`);
      this.deps.render();
      return null;
    }
  }

  private async finalizeDeletedSession(
    id: string,
    targetGw: string | undefined,
    targetSession: NormalizedSession | undefined,
    pruneIds: readonly string[],
    options: { dropPersistentCache: boolean },
  ): Promise<void> {
    const state = this.deps.getState();
    const owner = targetSession && normalizeOrgProfileName(targetSession.botName);
    const shouldPrune = (s: NormalizedSession): boolean =>
      pruneIds.includes(s.id) && matchesSessionTarget(s, id, targetGw, owner);
    state.sessions = state.sessions.filter((s) => !shouldPrune(s));
    if (targetGw && this.deps.mutateSlotSessions) {
      this.deps.mutateSlotSessions(targetGw, (prev) => prev.filter((s) => !shouldPrune(s)));
    }
    state.archivedSessions = (state.archivedSessions || []).filter((s) => !shouldPrune(s));
    const remaining = [...state.sessions, ...state.archivedSessions].filter(s => s.id === id);
    if (!remaining.length) state.pendingSessionIds = state.pendingSessionIds.filter((pid) => pid !== id);
    const shared = remaining.some(s => matchesSessionTarget(s, id, targetGw));
    const isFocusedDeleted = isFocusedSession(state, id, targetGw, shared ? owner : undefined);
    this.deps.onSessionDeleted?.(id, targetSession?.botName, targetGw);

    if (options.dropPersistentCache) {
      const deleteCacheRef: CacheChannelRef = {
        ...(targetGw ? { gatewayId: targetGw } : {}),
        profile: targetSession?.botName || state.profileName || 'default',
        channel: 'session',
        channelId: id,
      };
      void this.deps.cacheService.dropChannel(deleteCacheRef).catch(() => undefined);
      this.deps.persistSessionsToCache(state.sessions);
    }

    if (shared && !isFocusedDeleted) {
      this.deps.render();
      this.deps.restoreComposerFocus();
      return;
    }
    const scopedKey = resolveScopedEntityRuntimeKey(id, targetGw, state.gatewayCount);
    this.deps.sessionMessagesCache.delete(scopedKey);
    this.deps.forgetOlderCursorState(id, targetGw);
    this.deps.sessionDrafts.delete(scopedKey);
    this.deps.unreadSessionIds.delete(scopedKey);
    this.deps.activeRunningSessionIds.delete(scopedKey);
    this.deps.activityTransitionTracker.clear('session', scopedKey);
    state.queuedMessages = clearQueueForSession(state.queuedMessages, { sessionId: id, gatewayId: targetGw });
    this.deps.clearSessionStatus?.(id, targetGw);
    if (!remaining.length) this.deps.clearSessionPrompts?.(id);
    const activeGw = state.activeFocus?.gatewayId || state.activeGatewayId;
    const matchesActiveStreamGw =
      (state.gatewayCount ?? 1) < 2 || !targetGw || !activeGw || targetGw === activeGw;
    const handles = this.deps.getSessionHandleRegistryForGateway?.(targetGw) ??
      (matchesActiveStreamGw ? this.deps.sessionHandleRegistry : undefined);
    const streams = this.deps.getLiveStreamRegistryForGateway?.(targetGw) ??
      (matchesActiveStreamGw ? this.deps.getLiveStreamRegistry?.() : undefined);
    handles?.unregister(id);
    streams?.removeSession(id);
    if (matchesActiveStreamGw && this.deps.getActiveStreamingStoredSessionId() === id) {
      this.deps.resetActiveStreamingState();
    }

    this.deps.onDropConversationScope?.(`${targetGw || ''}::session:${id}`);
    if (isFocusedDeleted) {
      this.handleArmedOnDelete(id);
      const nextSession = targetGw
        ? state.sessions.find((s) => !s.gatewayId || s.gatewayId === targetGw) || state.sessions[0]
        : state.sessions[0];
      state.activeSessionId = nextSession?.id || '';
      state.activeLiveSessionId = '';
      if (state.activeSessionId) {
        await this.selectSession(
          state.activeSessionId,
          nextSession?.gatewayId ? { gatewayId: nextSession.gatewayId } : undefined,
        );
      } else {
        // 当删除最后一条会话导致会话池为空时，干净平滑回退至默认智能体工位，拉取并激活 Forever Chat 终身会话通道
        const targetBot = state.profileName || 'default';
        await this.deps.openBotChat(targetBot, targetGw);
      }
    } else {
      this.deps.render();
    }

    // 焦点重连保护：强力恢复输入舱光标与焦点，确保键盘可立即键入
    this.deps.restoreComposerFocus();
  }

  /** 删除会话 */
  async deleteSession(id: string, gatewayId?: string, profile?: string): Promise<void> {
    const state = this.deps.getState();
    const rows = [...state.sessions, ...(state.archivedSessions || [])].filter(s => matchesSessionTarget(s, id, gatewayId));
    const candidates = profile ? rows.filter(s => normalizeOrgProfileName(s.botName) === normalizeOrgProfileName(profile)) : rows;
    const targetSession = candidates[0];
    if ((profile && !targetSession) || candidates.some(s => s.gatewayId !== targetSession.gatewayId ||
        sessionCompositeKey(s) !== sessionCompositeKey(targetSession))) {
      this.deps.setTimedDockNotice(this.deps.t('ctx.deleteSessionStale'));
      return;
    }
    const targetGw = gatewayId || targetSession?.gatewayId || state.activeGatewayId;
    const gatewayClient = this.resolveTargetClient(targetGw);
    if (!gatewayClient || !id) return;

    this.deps.sessionListGeneration.invalidateForDelete();

    try {
      const outcome = await deleteRemoteSession(this.deps, gatewayClient, id, targetGw,
        targetSession?.botName || profile, candidates.length !== rows.length);
      for (const failedProfile of outcome.failedProfiles) {
        console.warn('[Flux] Session deletion failed for profile:', failedProfile);
      }
      if (outcome.status === 'failed') {
        const detail = outcome.errorDetail ? ` (${outcome.errorDetail})` : '';
        throw new Error(`Delete failed for profiles: ${outcome.failedProfiles.join(', ')}${detail}`);
      }

      await this.finalizeDeletedSession(id, targetGw, targetSession, outcome.pruneIds, { dropPersistentCache: true });
    } catch (e: unknown) {
      console.error('[Hermes Gateway] Delete session failed:', e);
      const msg = describeRpcError(e);
      if (rpcErrorCode(e) === RpcErrorCode.SessionMissing) {
        await this.finalizeDeletedSession(id, targetGw, targetSession, [id], { dropPersistentCache: false });
        return;
      }
      state.dockNotice = `Delete session failed: ${msg}`;
      this.deps.render();
      this.deps.restoreComposerFocus();
    }
  }

  /** 重命名会话 */
  async renameSession(
    id: string,
    currentTitle: string,
    nextTitleOverride?: string,
    gatewayId?: string,
  ): Promise<void> {
    const state = this.deps.getState();
    const targetSession =
      state.sessions.find((s) => matchesSessionTarget(s, id, gatewayId)) ||
      (state.archivedSessions || []).find((s) => matchesSessionTarget(s, id, gatewayId));
    const targetGw = gatewayId || targetSession?.gatewayId || state.activeGatewayId;
    const gatewayClient = this.resolveTargetClient(targetGw);

    let newTitle: string | null = nextTitleOverride !== undefined ? nextTitleOverride : null;
    if (newTitle === null && this.deps.promptDialog) {
      newTitle = this.deps.promptDialog('Rename session', currentTitle);
    } else if (newTitle === null && typeof window !== 'undefined' && typeof window.prompt === 'function') {
      newTitle = window.prompt('Rename session', currentTitle);
    }

    if (!newTitle || newTitle.trim() === '' || newTitle.trim() === currentTitle) return;
    const trimmed = newTitle.trim();

    try {
      if (gatewayClient) {
        await gatewayClient.call('session.title', { session_id: id, title: trimmed });
      }
      state.sessions = state.sessions.map((s) => (matchesSessionTarget(s, id, targetGw) ? { ...s, title: trimmed } : s));
      if (targetGw && this.deps.mutateSlotSessions) {
        this.deps.mutateSlotSessions(targetGw, (prev) =>
          prev.map((s) => (matchesSessionTarget(s, id, targetGw) ? { ...s, title: trimmed } : s)),
        );
      }
      state.archivedSessions = (state.archivedSessions || []).map((s) =>
        matchesSessionTarget(s, id, targetGw) ? { ...s, title: trimmed } : s,
      );
      this.deps.render();
    } catch {
      // Optimistically update locally even if server returns error
      state.sessions = state.sessions.map((s) => (matchesSessionTarget(s, id, targetGw) ? { ...s, title: trimmed } : s));
      if (targetGw && this.deps.mutateSlotSessions) {
        this.deps.mutateSlotSessions(targetGw, (prev) =>
          prev.map((s) => (matchesSessionTarget(s, id, targetGw) ? { ...s, title: trimmed } : s)),
        );
      }
      state.archivedSessions = (state.archivedSessions || []).map((s) =>
        matchesSessionTarget(s, id, targetGw) ? { ...s, title: trimmed } : s,
      );
      this.deps.render();
    }
  }

  /** 复制会话 ID */
  async copySessionId(id: string): Promise<void> {
    try {
      if (this.deps.writeClipboardText) {
        await this.deps.writeClipboardText(id);
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(id);
      } else {
        throw new Error('Clipboard not supported');
      }
      this.deps.showToast(this.deps.t('toast.copied'));
    } catch {
      this.deps.showToast(id);
    }
  }

  /** 置顶 / 取消置顶会话（同步切换 pinned 状态并持久化排序） */
  async pinSession(id: string, gatewayId?: string): Promise<void> {
    const state = this.deps.getState();
    const target =
      state.sessions.find((s) => matchesSessionTarget(s, id, gatewayId)) ||
      state.sessions.find((s) => s.id === id);
    if (!target) return;
    const targetGw = gatewayId || target.gatewayId;
    const nextPinned = !target.pinned;
    const updated: NormalizedSession = { ...target, pinned: nextPinned };
    const rest = state.sessions.filter((s) => !matchesSessionTarget(s, id, targetGw));
    state.sessions = nextPinned ? [updated, ...rest] : [...rest, updated];
    if (targetGw && this.deps.mutateSlotSessions) {
      this.deps.mutateSlotSessions(targetGw, (prev) => {
        const slotRest = prev.filter((s) => !matchesSessionTarget(s, id, targetGw));
        return nextPinned ? [updated, ...slotRest] : [...slotRest, updated];
      });
    }
    this.deps.persistSessionsToCache(state.sessions);
    this.deps.showToast(this.deps.t('toast.pinned', { title: target.title }));
    this.deps.render();
  }

  /** 导出会话 Markdown 历史 */
  async exportMarkdown(id: string, gatewayId?: string): Promise<void> {
    const state = this.deps.getState();
    const target =
      state.sessions.find((s) => matchesSessionTarget(s, id, gatewayId)) ||
      state.sessions.find((s) => s.id === id);
    const activeTitle = target?.title || 'session';
    const mdContent = state.messages
      // 【规则】导出口径与视图一致：hidden 行不导出，时间线事件单独标注
      .filter((m) => (m.displayKind ?? 'user') !== 'hidden')
      .map((m) => {
        const kind = m.displayKind ?? 'user';
        const header = kind !== 'user'
          ? `### Event (${kind})`
          : m.role === 'user' ? '### User' : `### Assistant (${state.profileName || 'Agent'})`;
        return `${header} - ${m.timestamp}\n\n${m.thought ? `> Thought:\n> ${m.thought.replace(/\n/g, '\n> ')}\n\n` : ''}${m.content}\n`;
      })
      .join('\n---\n\n');

    try {
      if (this.deps.writeClipboardText) {
        await this.deps.writeClipboardText(mdContent);
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(mdContent);
      } else {
        throw new Error('Clipboard not supported');
      }
      this.deps.showToast(this.deps.t('toast.exported', { title: activeTitle }));
    } catch {
      this.deps.showToast(this.deps.t('toast.exportFailed'));
    }
  }

  /** 显式设置会话「已完成（归档）/ 进行中（恢复）」；Bot 主工位免疫，RPC 失败绝不伪造本地状态 */
  async setSessionArchived(
    id: string,
    archived: boolean,
    explicitProfile?: string,
    gatewayId?: string,
  ): Promise<boolean> {
    const state = this.deps.getState();
    const normalizedExplicit = explicitProfile ? normalizeOrgProfileName(explicitProfile) : null;
    const matchesTarget = (s: NormalizedSession): boolean =>
      matchesSessionTarget(s, id, gatewayId, normalizedExplicit);
    const target =
      state.sessions.find(matchesTarget) ||
      (state.archivedSessions || []).find(matchesTarget);
    if (!target || target.hidden) return false;
    const targetGw = gatewayId || target.gatewayId || state.activeGatewayId;
    const gatewayClient = this.resolveTargetClient(targetGw);
    if (!gatewayClient) {
      this.deps.showToast(this.deps.t('rail.orgSyncFailed', { detail: 'Gateway not connected' }));
      return false;
    }

    const profile = target.botName || explicitProfile || 'default';
    try {
      try {
        await gatewayClient.call('session.archive', { session_id: id, archived, profile });
      } catch (firstErr) {
        if (isExtraInputsError(firstErr)) {
          await gatewayClient.call('session.archive', { session_id: id, archived });
        } else {
          throw firstErr;
        }
      }
    } catch (archiveErr) {
      this.deps.showToast(this.deps.t('rail.orgSyncFailed', { detail: describeRpcError(archiveErr) }));
      this.deps.render();
      return false;
    }

    const targetKey = sessionCompositeKey({ id, botName: target.botName || explicitProfile });
    const isSameArchiveEntity = (s: NormalizedSession): boolean =>
      sessionCompositeKey(s) === targetKey && (!targetGw || !s.gatewayId || s.gatewayId === targetGw);
    const updated: NormalizedSession = { ...target, isArchived: archived };
    if (archived) {
      state.sessions = state.sessions.filter((s) => !isSameArchiveEntity(s));
      if (targetGw && this.deps.mutateSlotSessions) {
        this.deps.mutateSlotSessions(targetGw, (prev) => prev.filter((s) => !isSameArchiveEntity(s)));
      }
      state.archivedSessions = upsertSessionByCompositeKey(state.archivedSessions || [], updated, targetGw);
    } else {
      state.archivedSessions = (state.archivedSessions || []).filter((s) => !isSameArchiveEntity(s));
      state.sessions = upsertSessionByCompositeKey(state.sessions, updated, targetGw);
      if (targetGw && this.deps.mutateSlotSessions) {
        this.deps.mutateSlotSessions(targetGw, (prev) => upsertSessionByCompositeKey([...prev], updated, targetGw));
      }
    }
    this.deps.persistSessionsToCache(state.sessions);
    this.deps.render();
    return true;
  }

  /** 归档或恢复会话 */
  async archiveSession(id: string, explicitProfile?: string, gatewayId?: string): Promise<void> {
    const state = this.deps.getState();
    const normalizedExplicit = explicitProfile ? normalizeOrgProfileName(explicitProfile) : null;
    const matchesTarget = (s: NormalizedSession): boolean =>
      matchesSessionTarget(s, id, gatewayId, normalizedExplicit);
    const isCurrentlyArchived =
      (state.archivedSessions || []).some(matchesTarget) ||
      state.sessions.some((s) => matchesTarget(s) && Boolean(s.isArchived));
    await this.setSessionArchived(id, !isCurrentlyArchived, explicitProfile, gatewayId);
  }

  /** 拉取跨 Profile 已归档（已完成）会话列表，独立保存在 archivedSessions 中避免与活跃列表重调互相冲刷 */
  async fetchArchivedSessions(_options?: { force?: boolean }): Promise<void> {
    const state = this.deps.getState();
    const connectedEntries = this.deps.getConnectedGatewayClients
      ? this.deps.getConnectedGatewayClients()
      : [];
    const fallbackClient = connectedEntries.length > 0 ? null : this.deps.getGatewayClient();
    const gatewayTargets: Array<{ gatewayId?: string; client: HermesGatewayClient }> =
      connectedEntries.length > 0
        ? connectedEntries
        : fallbackClient
          ? [{ client: fallbackClient }]
          : [];
    if (gatewayTargets.length === 0) return;

    state.doneLoading = true;
    state.doneError = '';
    this.deps.render();

    const perGatewayResults = await Promise.all(
      gatewayTargets.map(async ({ gatewayId, client }) => {
        const gwProfiles = gatewayId
          ? state.profiles.filter((p) => !p.gatewayId || p.gatewayId === gatewayId)
          : state.profiles;
        const targetProfiles = new Set<string>(['default']);
        if (!gatewayId || state.activeGatewayId === gatewayId) {
          if (state.profileName) targetProfiles.add(state.profileName);
        }
        for (const p of gwProfiles) {
          if (p.name) targetProfiles.add(p.name);
        }
        const profileMap = new Map<string, AgentProfile>();
        for (const p of gwProfiles) profileMap.set(p.name, p);

        const settledBatches = await Promise.allSettled(
          Array.from(targetProfiles).map(async (profName) => {
            const outcome = await client.listArchivedSessions(profName, 100);
            if (!outcome.ok || !outcome.sessions) {
              return { ok: false, profile: profName, error: outcome.error ?? 'unknown error', sessions: [] as NormalizedSession[] };
            }
            const prof = profileMap.get(profName);
            const mapped = outcome.sessions.map((s) => {
              const botName = s.botName || profName;
              const matchingProfile = profileMap.get(botName) || prof;
              const timeWithDate = (this.deps.formatSessionTime ? this.deps.formatSessionTime(s.timestamp) : '') || s.time;
              const resolvedAvatar =
                matchingProfile?.avatar ||
                (this.deps.resolveAgentAvatar ? this.deps.resolveAgentAvatar(botName, gatewayId) || this.deps.resolveAgentAvatar(profName, gatewayId) : '') ||
                '';
              return {
                ...s,
                ...(gatewayId ? { gatewayId } : {}),
                isArchived: true,
                time: timeWithDate,
                botName,
                botDisplayName: matchingProfile?.displayName || botName,
                botAvatar: resolvedAvatar,
              };
            });
            return { ok: true, profile: profName, error: '', sessions: mapped };
          }),
        );
        return { gatewayId, targetProfiles: Array.from(targetProfiles), settledBatches };
      }),
    );

    const settled: Array<{ ok: boolean; gatewayId?: string; profile: string; error: string; sessions: NormalizedSession[] }> = [];
    for (const gwGroup of perGatewayResults) {
      gwGroup.settledBatches.forEach((r, idx) => {
        settled.push(
          r.status === 'fulfilled'
            ? { ...r.value, gatewayId: gwGroup.gatewayId }
            : {
                ok: false,
                gatewayId: gwGroup.gatewayId,
                profile: gwGroup.targetProfiles[idx] ?? 'unknown',
                error: String(r.reason),
                sessions: [] as NormalizedSession[],
              },
        );
      });
    }
    const allOk = settled.every((r) => r.ok);
    const anyOk = settled.some((r) => r.ok);
    const scopedArchivedKey = (s: { gatewayId?: string; botName?: string; id: string }): string =>
      `${s.gatewayId || ''}::${sessionCompositeKey(s)}`;
    const activeKeys = new Set(state.sessions.filter((s) => !s.isArchived).map(scopedArchivedKey));

    if (anyOk) {
      const succeededProfiles = new Set(
        settled
          .filter((r) => r.ok)
          .map((r) => `${r.gatewayId || ''}::${normalizeOrgProfileName(r.profile)}`),
      );
      const deduped = new Map<string, NormalizedSession>();
      if (!allOk) {
        // 部分 Profile 失败时保留失败 Profile 既有缓存，且绝不标记 doneSessionsLoaded = true（防止误触发 pruneStale）
        for (const prevItem of state.archivedSessions || []) {
          if (prevItem.hidden || prevItem.isSubagent) continue;
          const key = scopedArchivedKey(prevItem);
          if (activeKeys.has(key)) continue;
          const profKey = `${prevItem.gatewayId || ''}::${normalizeOrgProfileName(prevItem.botName)}`;
          if (!succeededProfiles.has(profKey)) {
            deduped.set(key, prevItem);
          }
        }
      }
      for (const batch of settled) {
        if (!batch.ok) continue;
        for (const item of batch.sessions) {
          const key = scopedArchivedKey(item);
          if (item.hidden || item.isSubagent || activeKeys.has(key)) continue;
          const prev = deduped.get(key);
          if (!prev || (item.timestamp || 0) >= (prev.timestamp || 0)) {
            deduped.set(key, item);
          }
        }
      }
      state.archivedSessions = Array.from(deduped.values()).sort(
        (a, b) => (b.timestamp || 0) - (a.timestamp || 0),
      );
      if (allOk) {
        state.doneSessionsLoaded = true;
        state.doneError = '';
      } else {
        state.doneSessionsLoaded = false;
        state.doneError = settled.find((r) => !r.ok)?.error || this.deps.t('rail.errorSub');
      }
    } else {
      state.doneSessionsLoaded = false;
      state.doneError = settled.find((r) => !r.ok)?.error || this.deps.t('rail.errorSub');
    }

    state.doneLoading = false;
    this.deps.render();
  }

  /** 激活选中会话并加载消息 */
  async selectSession(
    id: string,
    options?: { preserveFocus?: boolean; botName?: string; gatewayId?: string },
  ): Promise<void> {
    if (!id) return;
    const state = this.deps.getState();
    const outgoingGw = state.activeFocus?.gatewayId || state.activeGatewayId;
    const normalizedOptBot = options?.botName ? normalizeOrgProfileName(options.botName) : null;
    const targetSession =
      state.sessions.find((s) => matchesSessionTarget(s, id, options?.gatewayId, normalizedOptBot)) ||
      (state.archivedSessions || []).find((s) => matchesSessionTarget(s, id, options?.gatewayId, normalizedOptBot)) ||
      state.sessions.find((s) => matchesSessionTarget(s, id, options?.gatewayId)) ||
      (state.archivedSessions || []).find((s) => matchesSessionTarget(s, id, options?.gatewayId));
    const targetGw = options?.gatewayId || targetSession?.gatewayId || state.activeGatewayId;
    const switchingGateway = Boolean(targetGw && outgoingGw && targetGw !== outgoingGw);
    const switchingProfile = Boolean(
      normalizedOptBot && normalizedOptBot !== normalizeOrgProfileName(state.profileName),
    );
    if (
      state.activeSessionId === id &&
      !switchingProfile &&
      !switchingGateway &&
      state.activeLiveSessionId &&
      state.messages.length > 0
    ) {
      this.deps.onActiveFocusChanged?.();
      this.deps.onReenterSameSession?.(id);
      return;
    }

    // Preserve draft & message snapshot for outgoing session
    const currentInputVal = this.getInputValue();
    const isDifferentId = Boolean(state.activeSessionId && state.activeSessionId !== id);
    if (isDifferentId || (state.activeSessionId && (switchingProfile || switchingGateway))) {
      this.deps.cancelSmoothScrollOnLeave?.();
      this.deps.captureStreamAnchor?.();
      const outgoingKey = resolveScopedEntityRuntimeKey(state.activeSessionId, outgoingGw, state.gatewayCount);
      if ((isDifferentId || switchingGateway) && currentInputVal !== undefined) {
        if (!isCorruptedSystemErrorDraft(currentInputVal)) {
          this.deps.sessionDrafts.set(outgoingKey, currentInputVal);
        } else {
          this.deps.sessionDrafts.delete(outgoingKey);
        }
      }
      // 【关键隔离 1】：离开旧会话时立即清空 DOM 输入框，绝不将旧会话文本残留带入切换期
      this.setInputValue('');

      // 【关键隔离 2】：旧会话遗留的临时通知横幅绝不带到新会话
      state.dockNotice = '';
      this.deps.clearTimedDockNotice?.();

      if (state.rollbackArmed && state.rollbackArmed.sessionId === state.activeSessionId) {
        this.disarmRollbackOnLeave();
      } else if ((isDifferentId || switchingGateway) && state.messages.length > 0) {
        this.deps.sessionMessagesCache.set(outgoingKey, [...state.messages]);
      }
    }

    const scopedSessionKey = resolveScopedEntityRuntimeKey(id, targetGw, state.gatewayCount);
    const streamRegistry = this.resolveStreamRegistry(targetGw);
    const existingLiveStream = streamRegistry?.getBySession(id);
    state.activeSessionId = id;
    state.activeGatewayId = targetGw;
    state.activeLiveSessionId = existingLiveStream?.liveSessionId || ''; // must be re-resolved through session.resume
    // 【规则】进入计划必须在 activeSessionId 已切、DOM 尚未替换时锁存：
    // 它只读 SessionScrollMemory，不读 DOM，因此不受 React 异步提交时序影响。
    this.deps.beginSessionEnter?.(id);
    this.deps.incrementActiveLoadMessagesGeneration?.();
    applyEnteredRead(this.deps.unreadSessionIds, scopedSessionKey);
    this.deps.activityTransitionTracker.clear('session', scopedSessionKey);
    state.modelMenuOpen = false;

    const targetBotName = options?.botName || targetSession?.botName;
    if (targetBotName) {
      state.profileName = targetBotName;
    } else if (!options?.preserveFocus) {
      // 切回无 Bot 归属的普通会话时，离开 Bot 焦点、跨网关或当前 profile 在目标网关无效，均重置为 default，避免带入他网关 Bot Profile 触发 404
      const targetProfiles =
        targetGw && state.gatewayCount > 1
          ? state.profiles.filter((p) => !p.gatewayId || p.gatewayId === targetGw)
          : state.profiles;
      const validOnTarget =
        state.profileName === 'default' ||
        targetProfiles.some(
          (p) => normalizeOrgProfileName(p.name) === normalizeOrgProfileName(state.profileName),
        );
      if (switchingGateway || state.activeFocus?.type === 'bot' || !validOnTarget) {
        state.profileName = 'default';
      }
    }

    // 严格更新互斥单焦点：未要求保持焦点时切为普通会话焦点；Bot 主工位切换通过 preserveFocus + botName 原子同步
    if (!options?.preserveFocus) {
      state.activeFocus = targetGw
        ? { type: 'session', sessionId: id, gatewayId: targetGw }
        : { type: 'session', sessionId: id };
    } else if (options.botName) {
      state.activeFocus = targetGw
        ? { type: 'bot', botName: options.botName, gatewayId: targetGw }
        : { type: 'bot', botName: options.botName };
    }
    displaySessionModel(state, null, targetSession?.model || readBotModel(state, state.profileName, targetGw));
    this.deps.onActiveFocusChanged?.();

    // Sync isStreaming with the target session
    state.isStreaming =
      Boolean(existingLiveStream) ||
      (!switchingGateway && this.deps.getActiveStreamingStoredSessionId() === id);

    // Force reset messages snapshot to re-bind reactive DOM for streaming
    this.deps.setLastMessagesSnapshot(null);

    await this.deps.loadMessages(id, targetBotName, targetGw);

    // 【竞态守卫 (Rules)】等待历史期间用户可能已经切走：迟到的会话绝对不得把草稿与焦点写进新会话的输入框。
    if (
      state.activeSessionId !== id ||
      (normalizedOptBot && normalizeOrgProfileName(state.profileName) !== normalizedOptBot) ||
      (targetGw && state.activeGatewayId && state.activeGatewayId !== targetGw)
    ) {
      return;
    }

    // 【流式切回工具补刷 (Why)】流式态的 ToolSection 渲染空壳把 DOM 所有权交给 toolPatchQueue；
    // 若用户切离后再切回仍在流式运行的会话，需要补排一次 toolPatch，把已存在的 toolCalls 刷进新挂载的空壳。
    if (state.isStreaming) {
      if (streamRegistry?.hasSession(id)) {
        this.deps.onSyncFocusedStream?.(id);
      }
      const streamingMsgId =
        streamRegistry?.getBySession(id)?.messageId ??
        this.deps.getActiveStreamingMessageId?.();
      if (streamingMsgId) {
        const streamingMsg = state.messages.find((m) => m.id === streamingMsgId);
        if (streamingMsg?.toolCalls && streamingMsg.toolCalls.length > 0) {
          this.deps.scheduleToolPatch?.(streamingMsgId);
        }
      }
    }

    // Restore draft for incoming session without clobbering live typing during network load
    const incomingDraft = this.deps.sessionDrafts.get(scopedSessionKey) || '';
    const restoredCurrent = this.getInputValue();
    if (isCorruptedSystemErrorDraft(incomingDraft)) {
      this.deps.sessionDrafts.delete(scopedSessionKey);
      this.setInputValue('');
    } else if (restoredCurrent !== undefined) {
      // 若在网络加载期间用户在空白框里已敲入了非报错文字，保留实时输入；否则权威恢复目标草稿或置空
      if (restoredCurrent.trim() && !isCorruptedSystemErrorDraft(restoredCurrent)) {
        // 用户在加载期间敲字，保留它
      } else {
        this.setInputValue(incomingDraft);
      }
    }

    // 会话切换完成且未处于流式态时恢复输入舱光标与焦点
    if (!state.isStreaming) {
      this.deps.restoreComposerFocus();
    }
  }

  private async applyModelConfigSet(
    gatewayClient: HermesGatewayClient,
    liveId: string,
    model: string,
    storedSessionId: string,
    profile?: string,
    isCurrent?: () => boolean,
  ): Promise<{ applied: boolean; cancelled: boolean; error?: string }> {
    const state = this.deps.getState();
    try {
      // 【网关契约约束】config.set 只接受 [profile, key, value, session_id, scope, confirm_expensive_model]
      // 严禁附加顶层 provider 字段
      const res = await gatewayClient.call<ConfigSetResult>('config.set', {
        session_id: liveId,
        scope: 'session',
        key: 'model',
        value: model,
      });
      if (res?.confirm_required) {
        if (!this.deps.requestRpcConfirm || (isCurrent && !isCurrent())) {
          return { applied: false, cancelled: true };
        }
        const scope =
          state.activeFocus.type === 'group'
            ? ({ kind: 'group', roomId: state.activeFocus.roomId || '' } as const)
            : ({
                kind: 'session',
                storedSessionId,
                liveSessionId: liveId,
                ...(profile ? { profile } : {}),
              } as const);
        const outcome = await this.deps.requestRpcConfirm({
          scope,
          confirmKind: 'expensive_model',
          key: `rpc_confirm:model:${storedSessionId || liveId}:${model}`,
          title: this.deps.t('interactive.confirm.expensiveModelTitle'),
          message:
            res.confirm_message ||
            this.deps.t('interactive.confirm.expensiveModelMessage', { model }),
          confirmLabel: this.deps.t('interactive.confirm.confirmBtn'),
          cancelLabel: this.deps.t('interactive.confirm.cancelBtn'),
        });
        if (outcome === 'cancel' || (isCurrent && !isCurrent())) {
          return { applied: false, cancelled: true };
        }
        const confirmed = await gatewayClient.call<ConfigSetResult>('config.set', {
          session_id: liveId,
          scope: 'session',
          key: 'model',
          value: model,
          confirm_expensive_model: true,
        });
        if (confirmed?.warning) {
          this.deps.setTimedDockNotice(confirmed.warning, 5000);
        }
        return { applied: true, cancelled: false };
      }
      if (res?.warning) {
        this.deps.setTimedDockNotice(res.warning, 5000);
      }
      return { applied: true, cancelled: false };
    } catch (e) {
      return { applied: false, cancelled: false, error: describeRpcError(e) };
    }
  }

  /** 将所选模型推送到活动实时会话 */
  async applyModelToLiveSession(model: string, _provider?: string): Promise<void> {
    const state = this.deps.getState();
    const gatewayClient = this.resolveTargetClient(state.activeFocus?.gatewayId || state.activeGatewayId);
    if (!gatewayClient || !model) return;

    const liveId = await this.deps.ensureLiveSessionId();
    if (!liveId) return;

    const outcome = await this.applyModelConfigSet(
      gatewayClient,
      liveId,
      model,
      state.activeSessionId,
      state.profileName,
    );
    if (outcome.error) {
      state.dockNotice = `Switch model failed: ${outcome.error}`;
      this.deps.render();
    }
  }

  /** 切换全局/当前会话模型 */
  async switchModel(model: string, provider?: string): Promise<boolean> {
    if (!model) return false;
    const state = this.deps.getState();
    const gatewayClient = this.resolveTargetClient(state.activeFocus?.gatewayId || state.activeGatewayId);
    if (!gatewayClient && state.activeSessionId && state.activeFocus?.type === 'session') {
      this.deps.setTimedDockNotice(this.deps.t('chat.gatewayNotConnected'));
      return false;
    }

    const previous = state.selectedModel;
    const previousProvider = state.currentProvider;
    const previousReasoning = state.reasoningLevel;
    const { effectiveProvider, capability, savedReasoning, nextReasoning } = resolveSwitchModelReasoning(
      state,
      model,
      provider,
    );

    state.selectedModel = model;
    if (effectiveProvider) state.currentProvider = effectiveProvider;
    state.reasoningLevel = nextReasoning;
    state.modelMenuOpen = false;
    state.dockNotice = '';

    state.recentModels = [model, ...state.recentModels.filter((m) => m !== model)].slice(0, 8);
    persistStorageKeyValue(
      ['hermes_flux_recent_models', 'hermes_aura_recent_models'],
      JSON.stringify(state.recentModels),
      'recent models',
      this.deps.storage,
      this.deps.logSessionWarn,
    );

    this.deps.render();

    if (!gatewayClient || !state.activeSessionId || state.activeFocus.type === 'group') return false;
    if (previous === model && !provider) return true;

    const storedId = state.activeSessionId;
    const profile = state.profileName;
    const gatewayId = state.activeFocus.gatewayId || state.activeGatewayId;
    return this.modelRequests.run(state, async latest => {
      const stillSelected = () => latest() && state.selectedModel === model && state.activeFocus.type !== 'group' &&
        isFocusedSession(state, storedId, gatewayId, profile);
      const liveId = await this.deps.ensureLiveSessionId();
      if (!stillSelected()) return false;
      const outcome = liveId
        ? await this.applyModelConfigSet(gatewayClient, liveId, model, storedId, profile, stillSelected)
        : { applied: false, error: 'live session channel unavailable' };
      if (outcome.applied && latest()) {
        const row = state.sessions?.find(s => matchesSessionTarget(s, storedId, gatewayId, normalizeOrgProfileName(profile)));
        if (row) row.model = model;
      }
      if (!stillSelected()) return false;
      if (!outcome.applied) {
        state.selectedModel = previous;
        state.currentProvider = previousProvider;
        state.reasoningLevel = previousReasoning;
        if (outcome.error) {
          state.dockNotice = liveId ? `Switch model failed: ${outcome.error}` : 'Cannot switch model: live session channel unavailable';
        }
        this.deps.render();
        return false;
      }

      const baselineReasoning = previousReasoning ?? 'default';
      if (capability.supported && (savedReasoning !== undefined || nextReasoning !== baselineReasoning)) {
        try {
          await gatewayClient.call('config.set', {
            session_id: liveId,
            key: 'reasoning',
            value: GATEWAY_REASONING_EFFORT_MAP[nextReasoning] || 'default',
          });
        } catch (e) {
          state.dockNotice = `Set reasoning failed: ${describeRpcError(e)}`;
          this.deps.render();
        }
      }
      return stillSelected();
    });
  }

  /** 切换思考级别 */
  async switchReasoning(effort: AppState['reasoningLevel']): Promise<void> {
    const state = this.deps.getState();
    const gatewayClient = this.resolveTargetClient(state.activeFocus?.gatewayId || state.activeGatewayId);
    const { supported, resolved } = applyModelReasoningSelection(
      state,
      effort,
      this.deps.storage,
      this.deps.logSessionWarn,
    );
    this.deps.render();

    if (!supported || !gatewayClient || !state.activeSessionId || state.activeFocus.type === 'group') return;

    const liveId = await this.deps.ensureLiveSessionId();
    if (!liveId) {
      state.dockNotice = 'Cannot set reasoning: live session channel unavailable';
      this.deps.render();
      return;
    }

    try {
      await gatewayClient.call('config.set', {
        session_id: liveId,
        key: 'reasoning',
        value: GATEWAY_REASONING_EFFORT_MAP[resolved] || 'default',
      });
      state.dockNotice = '';
    } catch (e) {
      state.dockNotice = `Set reasoning failed: ${describeRpcError(e)}`;
    }
    this.deps.render();
  }

  /** 切换工具审批策略 */
  async switchApproval(mode: 'manual' | 'smart' | 'off'): Promise<void> {
    const state = this.deps.getState();
    const gatewayClient = this.resolveTargetClient(state.activeFocus.gatewayId || state.activeGatewayId);

    const previous = state.approvalMode;
    state.approvalMode = mode;
    this.deps.render();

    if (!gatewayClient || !state.activeSessionId || state.activeFocus.type === 'group') return;

    const liveId = await this.deps.ensureLiveSessionId();
    if (!liveId) {
      state.approvalMode = previous;
      state.dockNotice = 'Cannot set approval mode: live session channel unavailable';
      this.deps.render();
      return;
    }

    try {
      await gatewayClient.call('config.set', {
        session_id: liveId,
        key: 'approval_mode',
        value: mode,
      });
      state.dockNotice = '';
    } catch (e) {
      state.approvalMode = previous;
      state.dockNotice = `Set approval mode failed: ${describeRpcError(e)}`;
    }
    this.deps.render();
  }

  /** 会话变更防抖聚合刷新调度 */
  scheduleSessionsRefresh(delayMs = 180): void {
    if (this.sessionsRefreshTimer) clearTimeout(this.sessionsRefreshTimer);
    this.sessionsRefreshTimer = setTimeout(() => {
      this.sessionsRefreshTimer = null;
      void this.fetchSessions();
    }, delayMs);
  }

  private enrichPreviewGeneration = 0;

  persistSessionPreviewCache(): void {
    try {
      const storage = this.getStorage();
      if (!storage || !this.deps.sessionPreviewCache) return;
      const obj: Record<string, { lastActive: number; text: string; botName?: string }> = {};
      for (const [k, v] of this.deps.sessionPreviewCache.entries()) {
        obj[k] = v;
      }
      storage.setItem('hermes_flux_session_preview_cache', JSON.stringify(obj));
    // gate-degrade: 会话副标题持久化失败可降级
    } catch {}
  }

  async enrichVisibleSessionPreviews(): Promise<void> {
    if (!this.deps.sessionPreviewCache) return;
    const gen = ++this.enrichPreviewGeneration;
    const state = this.deps.getState();
    const targets = state.sessions
      .filter(
        (s) =>
          !s.isArchived &&
          !s.hidden &&
          !s.isSubagent &&
          s.source !== 'subagent',
      )
      .filter((s) => {
        const key = resolveScopedEntityRuntimeKey(s.id, s.gatewayId, state.gatewayCount);
        const cached = this.deps.sessionPreviewCache!.get(key);
        return !cached || Math.abs((s.timestamp || 0) - cached.lastActive) >= 1000;
      })
      .sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        return (b.timestamp || 0) - (a.timestamp || 0);
      })
      .slice(0, 10);

    if (targets.length === 0) return;

    const updates = new Map<string, { text: string; ts: number }>();
    await Promise.all(
      targets.map(async (t) => {
        const client = this.resolveTargetClient(t.gatewayId);
        if (!client) return;
        try {
          const last = await client.fetchLastMessage(t.id, { profile: t.botName || 'default' });
          if (last && last.text) {
            const key = resolveScopedEntityRuntimeKey(t.id, t.gatewayId, state.gatewayCount);
            updates.set(key, { text: last.text, ts: last.timestamp || t.timestamp });
            this.deps.sessionPreviewCache!.set(key, {
              lastActive: t.timestamp,
              text: last.text,
              botName: t.botName,
            });
          }
        // gate-degrade: 会话预览单条拉取失败平滑跳过
        } catch {}
      })
    );

    if (gen !== this.enrichPreviewGeneration || updates.size === 0) return;
    this.persistSessionPreviewCache();

    let changed = false;
    const affectedGateways = new Set<string>();
    state.sessions = state.sessions.map((s) => {
      const key = resolveScopedEntityRuntimeKey(s.id, s.gatewayId, state.gatewayCount);
      const upd = updates.get(key);
      if (upd && s.preview !== upd.text) {
        changed = true;
        if (s.gatewayId) affectedGateways.add(s.gatewayId);
        return { ...s, preview: upd.text };
      }
      return s;
    });

    if (changed && gen === this.enrichPreviewGeneration) {
      if (this.deps.mutateSlotSessions) {
        for (const gwId of affectedGateways) {
          this.deps.mutateSlotSessions(gwId, (prev) =>
            prev.map((s) => {
              const key = resolveScopedEntityRuntimeKey(s.id, gwId, state.gatewayCount);
              const upd = updates.get(key);
              return upd && s.preview !== upd.text ? { ...s, preview: upd.text } : s;
            }),
          );
        }
      }
      this.deps.syncProfileLastMessages?.();
      this.deps.persistSessionsToCache(state.sessions);
      this.deps.render();
    }
  }

  async fetchSessions(): Promise<void> {
    if (this.deps.fetchSessions) {
      return this.deps.fetchSessions();
    }
    const state = this.deps.getState();
    if (this.deps.getConnectedGatewayClients && this.deps.setSlotSessions) {
      const connectedSlots = this.deps.getConnectedGatewayClients();
      if (connectedSlots.length === 0) return;
      const currentGen = this.deps.sessionListGeneration instanceof SessionListGeneration
        ? this.deps.sessionListGeneration.beginFetch()
        : 0;
      const previousAll = state.sessions;
      const slotOutcomes = await Promise.all(
        connectedSlots.map(async ({ gatewayId, client }) => {
          const prevSlot = previousAll.filter((s) => !s.gatewayId || s.gatewayId === gatewayId);
          const res = await fetchSlotSessionsReconciled(this.deps, client, state, gatewayId, prevSlot, currentGen);
          return { gatewayId, res };
        }),
      );
      if (slotOutcomes.some((o) => o.res.aborted)) return;
      if (this.deps.sessionListGeneration instanceof SessionListGeneration && !this.deps.sessionListGeneration.mayCommit(currentGen)) {
        return;
      }
      let allAuthoritative = true;
      let anyAuthoritative = false;
      const retainedPending = new Set<string>();
      for (const { gatewayId, res } of slotOutcomes) {
        this.deps.setSlotSessions(gatewayId, res.sessions);
        if (res.authoritative) anyAuthoritative = true;
        else allAuthoritative = false;
        for (const pid of res.pendingIds) retainedPending.add(pid);
      }
      const liveActiveKeys = new Set(
        state.sessions.filter((s) => !s.isArchived).map((s) => sessionCompositeKey(s)),
      );
      if (liveActiveKeys.size > 0 && (state.archivedSessions || []).length > 0) {
        state.archivedSessions = (state.archivedSessions || []).filter(
          (s) => !liveActiveKeys.has(sessionCompositeKey(s)),
        );
      }
      state.pendingSessionIds = state.pendingSessionIds.filter((pid) => retainedPending.has(pid));
      state.sessionsPhase = 'ready';
      if (anyAuthoritative) this.deps.persistSessionsToCache(state.sessions);
      if (allAuthoritative) {
        state.sessionListError = '';
      } else if (!state.sessionListError) {
        state.sessionListError = this.deps.t('rail.errorSub');
      }
      this.deps.render();
      void this.enrichVisibleSessionPreviews();
      return;
    }

    if (this.deps.onMultiGatewayRefresh && (await this.deps.onMultiGatewayRefresh())) {
      return;
    }
    const client = this.deps.getGatewayClient();
    if (!client) return;

    const currentGen = this.deps.sessionListGeneration instanceof SessionListGeneration
      ? this.deps.sessionListGeneration.beginFetch()
      : 0;

    const res = await fetchSlotSessionsReconciled(this.deps, client, state, state.activeGatewayId, state.sessions, currentGen);
    if (res.aborted) return;

    state.sessions = res.sessions;
    const liveActiveKeys = new Set(
      res.sessions.filter((s) => !s.isArchived).map((s) => sessionCompositeKey(s)),
    );
    if (liveActiveKeys.size > 0 && (state.archivedSessions || []).length > 0) {
      state.archivedSessions = (state.archivedSessions || []).filter(
        (s) => !liveActiveKeys.has(sessionCompositeKey(s)),
      );
    }
    state.pendingSessionIds = res.pendingIds;
    state.sessionsPhase = 'ready';
    if (res.authoritative) this.deps.persistSessionsToCache(res.sessions);

    if (res.authoritative) {
      state.sessionListError = '';
    } else if (!state.sessionListError) {
      state.sessionListError = this.deps.t('rail.errorSub');
    }

    this.deps.render();
    void this.enrichVisibleSessionPreviews();
  }

  /** 获取当前输入框内容（支持纯单测 mock） */
  private getInputValue(): string | undefined {
    if (this.deps.getPromptInputValue) {
      return this.deps.getPromptInputValue();
    }
    if (typeof document !== 'undefined') {
      const el = document.getElementById('dock-prompt-input') as HTMLTextAreaElement | null;
      return el ? el.value : undefined;
    }
    return undefined;
  }

  /** 设置输入框内容（支持纯单测 mock） */
  private setInputValue(val: string): void {
    if (this.deps.setPromptInputValue) {
      this.deps.setPromptInputValue(val);
      return;
    }
    if (typeof document !== 'undefined') {
      const el = document.getElementById('dock-prompt-input') as HTMLTextAreaElement | null;
      if (el) {
        el.value = val;
        if (typeof Event !== 'undefined' && typeof el.dispatchEvent === 'function') {
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    }
  }

  /** 聚焦输入框（支持纯单测 mock） */
  private focusInput(): void {
    if (this.deps.focusPromptInput) {
      this.deps.focusPromptInput();
      return;
    }
    if (typeof document !== 'undefined') {
      const el = document.getElementById('dock-prompt-input') as HTMLTextAreaElement | null;
      el?.focus();
    }
  }

  /** 获取 LocalStorage 引用（支持纯单测 mock） */
  private getStorage(): { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void } | null {
    if (this.deps.storage) return this.deps.storage;
    if (typeof localStorage !== 'undefined') return localStorage;
    return null;
  }
}

export function createSessionOperationService(deps: SessionOperationDeps): SessionOperationService {
  return new SessionOperationService(deps);
}
