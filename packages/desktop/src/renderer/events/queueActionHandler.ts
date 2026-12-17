/**
 * 输入舱追问与队列动作执行器（Steer / Classic Local Queue / Canonical Server Queue）
 *
 * 【设计意图 (Why)】
 *   将追问入队（Steer 直接引导 vs Queue 入队）、队列行三动作（编辑/打断发送/取消）
 *   与回合结束后本地队列自动出队逻辑从 `inputDockController.ts` / `index.ts` 抽离，
 *   保持单文件体积可控并提高边界分支的独立可测性。
 */

import type { I18nKey, MessageViewModel } from '@hermes-flux/ui';
import type { IRpcCaller, InteractiveService } from '@hermes-flux/core';
import { resolveScopedEntityRuntimeKey, type AppState } from '../state/appState.js';
import {
  applyEnqueueReceipt,
  buildLocalQueueEntry,
  clearRemoteQueueForGateway,
  insertSteerUserMessage,
  planEnqueue,
  planQueueAction,
  popNextLocalQueueEntry,
  queuedAfterAction,
  reconcileQueueFromResume,
  reconcileQueueOnTurnStarted,
  resolveQueueProtocol,
  selectQueuedMessagesForFocus,
} from '../queueControl.js';

export interface QueueActionHandlerDeps {
  readonly getState: () => AppState;
  readonly commitState: (patch: Partial<AppState>) => void;
  readonly requestRender: () => void;
  readonly assembleDraftText: (inputValue: string) => string;
  readonly syncComposerBadges: () => void;
  readonly interruptTurn: () => Promise<void>;
  readonly isStreamingActiveForCurrentSession: () => boolean;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly setTimedDockNotice?: (msg: string, durationMs?: number) => void;
  readonly getGatewayClient?: () => {
    call: <TResult = unknown, TParams = unknown>(method: string, params?: TParams) => Promise<TResult>;
    isSessionAuthority?: () => boolean;
    getSessionAuthority?: () => boolean;
  } | null;
  readonly ensureLiveSessionId?: () => Promise<string | null>;
  readonly createNewSession?: () => Promise<void>;
  readonly sendMessage?: (text: string) => Promise<void>;
  readonly interactiveService?: InteractiveService;
  readonly getRpcCaller?: () => IRpcCaller;
  readonly describeRpcError?: (err: unknown) => string;
  readonly getSessionProtocol?: (sessionId?: string | null) => 'classic' | 'canonical';
  readonly getGatewaySessionAuthority?: (gatewayId?: string) => boolean;
  readonly sendBackgroundQueuedMessage?: (sessionId: string, gatewayId: string | undefined, text: string) => Promise<boolean>;
  readonly isAutoDrainPausedForSession?: (sessionId: string, gatewayId?: string) => boolean;
  readonly clearAutoDrainPauseForSession?: (sessionId: string, gatewayId?: string) => void;
  readonly onSteerAccepted?: (input: { sessionId: string; gatewayId?: string; text: string }) => void;
  readonly nextLocalSeq: () => number;
}

function getComposerInputEl(): HTMLTextAreaElement | null {
  return typeof document !== 'undefined'
    ? (document.getElementById('dock-prompt-input') as HTMLTextAreaElement | null)
    : null;
}

function restoreComposerInput(text: string): void {
  const inputEl = getComposerInputEl();
  if (inputEl) {
    inputEl.value = text;
    inputEl.focus({ preventScroll: true });
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

export async function executeEnqueueDraft(deps: QueueActionHandlerDeps): Promise<void> {
  const notify = (msg: string, dur?: number): void => {
    deps.setTimedDockNotice?.(msg, dur);
  };
  const formatErr = (err: unknown): string =>
    deps.describeRpcError ? deps.describeRpcError(err) : String(err);

  const state = deps.getState();
  if (state.attachments.length > 0) {
    notify(deps.t('dock.queueAttachmentsUnsupported'), 4000);
    deps.requestRender();
    return;
  }
  const gatewayClient = deps.getGatewayClient ? deps.getGatewayClient() : null;
  const el = getComposerInputEl();
  const fullText = deps.assembleDraftText(el?.value ?? '');
  const draft = planEnqueue({ text: fullText, hasGateway: Boolean(gatewayClient), hasLiveSession: true });

  if (draft.kind === 'skip') return;
  if (draft.kind === 'fail') {
    notify(deps.t(draft.reasonKey as I18nKey));
    deps.requestRender();
    return;
  }
  if (state.activeFocus.type === 'group') {
    notify(deps.t('dock.cmdNotSupportedInGroup'), 4000);
    deps.requestRender();
    return;
  }
  if (!state.activeSessionId && deps.createNewSession) {
    await deps.createNewSession();
  }

  const latestState = deps.getState();
  const sessionId = latestState.activeSessionId;
  const gatewayId = latestState.activeFocus?.gatewayId || latestState.activeGatewayId;
  const followUpMode = latestState.followUpMode ?? 'steer';

  if (followUpMode === 'steer') {
    const liveId = deps.ensureLiveSessionId ? await deps.ensureLiveSessionId() : null;
    if (!liveId) {
      notify(deps.t('dock.queueNoLive'));
      deps.requestRender();
      return;
    }
    const interactive = deps.interactiveService;
    const rpc = deps.getRpcCaller ? deps.getRpcCaller() : null;
    if (!interactive || !rpc) return;
    try {
      const steerRes = await interactive.steerSession(rpc, liveId, draft.text, latestState.profileName || undefined);
      if (steerRes?.status === 'rejected') {
        notify(deps.t('dock.steerFailed'));
        deps.requestRender();
        return;
      }
      deps.commitState({ composerBadges: [] });
      deps.syncComposerBadges();
      if (el) {
        el.value = '';
        el.style.height = '';
        if (typeof Event !== 'undefined' && typeof el.dispatchEvent === 'function') {
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      notify('');
      deps.onSteerAccepted?.({ sessionId, gatewayId, text: draft.text });
      deps.requestRender();
    } catch (err) {
      notify(`${deps.t('dock.steerFailed')}: ${formatErr(err)}`);
      deps.requestRender();
    }
    return;
  }

  const protocol = resolveQueueProtocol({
    sessionProtocol: deps.getSessionProtocol?.(sessionId),
    gatewaySessionAuthority:
      deps.getGatewaySessionAuthority?.(gatewayId) ??
      gatewayClient?.isSessionAuthority?.() ??
      gatewayClient?.getSessionAuthority?.(),
  });
  deps.clearAutoDrainPauseForSession?.(sessionId, gatewayId);

  if (protocol === 'classic') {
    if (!sessionId) {
      notify(deps.t('dock.queueNoLive'));
      deps.requestRender();
      return;
    }
    const entry = buildLocalQueueEntry({ sessionId, gatewayId, text: draft.text, seq: deps.nextLocalSeq() });
    deps.commitState({ queuedMessages: [...latestState.queuedMessages, entry], composerBadges: [] });
    deps.syncComposerBadges();
    if (el) {
      el.value = '';
      el.style.height = '';
    }
    notify('');
    deps.requestRender();
    return;
  }

  const liveId = deps.ensureLiveSessionId ? await deps.ensureLiveSessionId() : null;
  if (!liveId) {
    notify(deps.t('dock.queueNoLive'));
    deps.requestRender();
    return;
  }

  try {
    const receipt = await gatewayClient!.call<{ admission_id?: string | null; status?: string | null; user_row_id?: number | null }>(
      'prompt.submit',
      {
        session_id: liveId,
        text: draft.text,
        queued: true,
        ...(latestState.profileName ? { profile: latestState.profileName } : {}),
      },
    );
    const outcome = applyEnqueueReceipt(receipt, draft.text, { sessionId, gatewayId });
    if (outcome.kind === 'failed') {
      notify(deps.t(outcome.reasonKey as I18nKey));
      deps.requestRender();
      return;
    }
    const afterState = deps.getState();
    deps.commitState({
      ...(outcome.kind === 'queued' ? { queuedMessages: [...afterState.queuedMessages, outcome.entry] } : {}),
      composerBadges: [],
    });
    deps.syncComposerBadges();
    if (el) {
      el.value = '';
      el.style.height = '';
    }
    notify('');
    deps.requestRender();
  } catch (err) {
    notify(`${deps.t('dock.queueFailed')}: ${formatErr(err)}`);
    deps.requestRender();
  }
}

export async function executeQueueAction(
  deps: QueueActionHandlerDeps,
  action: string,
  targetId: string,
): Promise<void> {
  const notify = (msg: string): void => {
    deps.setTimedDockNotice?.(msg);
  };
  const formatErr = (err: unknown): string =>
    deps.describeRpcError ? deps.describeRpcError(err) : String(err);

  const state = deps.getState();
  const visible = selectQueuedMessagesForFocus(state.queuedMessages, {
    activeFocusType: state.activeFocus.type,
    activeSessionId: state.activeSessionId,
    activeGatewayId: state.activeFocus?.gatewayId || state.activeGatewayId,
  });
  const entry = visible.find((q) => q.id === targetId || q.admissionId === targetId);
  if (!entry) return;

  const plan = planQueueAction(action, entry, { isStreaming: deps.isStreamingActiveForCurrentSession() });
  if (plan.kind === 'unknown' || plan.kind === 'unsupported') return;

  if (plan.kind === 'local-cancel') {
    deps.commitState({ queuedMessages: queuedAfterAction(state.queuedMessages, entry.id) });
    deps.requestRender();
    return;
  }
  if (plan.kind === 'local-replace') {
    deps.commitState({ queuedMessages: queuedAfterAction(state.queuedMessages, entry.id) });
    restoreComposerInput(plan.restoreText);
    deps.requestRender();
    return;
  }
  if (plan.kind === 'local-send') {
    deps.commitState({ queuedMessages: queuedAfterAction(state.queuedMessages, entry.id) });
    deps.requestRender();
    if (deps.sendMessage) await deps.sendMessage(plan.text);
    return;
  }
  if (plan.kind === 'local-interrupt-and-send') {
    deps.commitState({ queuedMessages: queuedAfterAction(state.queuedMessages, entry.id) });
    deps.requestRender();
    try {
      await deps.interruptTurn();
      if (deps.sendMessage) await deps.sendMessage(plan.text);
    } catch (err) {
      const cur = deps.getState().queuedMessages;
      deps.commitState({ queuedMessages: [entry, ...cur] });
      notify(`${deps.t('dock.queueActionFailed')}: ${formatErr(err)}`);
      deps.requestRender();
    }
    return;
  }

  const liveId = deps.ensureLiveSessionId ? await deps.ensureLiveSessionId() : null;
  if (!liveId) {
    notify(deps.t('chat.forkNoLive'));
    deps.requestRender();
    return;
  }
  const interactive = deps.interactiveService;
  const rpc = deps.getRpcCaller ? deps.getRpcCaller() : null;
  if (!interactive || !rpc) return;

  try {
    if (plan.kind === 'canonical-steer') {
      await interactive.steerQueued(rpc, liveId, entry.admissionId, state.profileName || undefined);
    } else {
      await interactive.cancelQueued(rpc, liveId, entry.admissionId);
    }
    const latestState = deps.getState();
    deps.commitState({ queuedMessages: queuedAfterAction(latestState.queuedMessages, entry.id) });
    if (plan.kind === 'canonical-replace') restoreComposerInput(plan.restoreText);
    deps.requestRender();
  } catch (err) {
    notify(`${deps.t('dock.queueActionFailed')}: ${formatErr(err)}`);
    deps.requestRender();
  }
}

export async function drainNextLocalQueueItem(
  deps: QueueActionHandlerDeps,
  sessionId: string,
  gatewayId?: string,
  turnStatus?: 'complete' | 'error' | 'interrupted',
): Promise<void> {
  if (!sessionId) return;
  if (turnStatus === 'interrupted' || turnStatus === 'error' || deps.isAutoDrainPausedForSession?.(sessionId, gatewayId)) {
    deps.clearAutoDrainPauseForSession?.(sessionId, gatewayId);
    return;
  }
  const state = deps.getState();
  const { entry, remaining } = popNextLocalQueueEntry(state.queuedMessages, { sessionId, gatewayId });
  if (!entry) return;
  deps.commitState({ queuedMessages: remaining });
  deps.requestRender();

  const activeGw = state.activeFocus?.gatewayId || state.activeGatewayId;
  const isFocused =
    state.activeFocus.type !== 'group' &&
    state.activeSessionId === sessionId &&
    (!gatewayId || !activeGw || gatewayId === activeGw);

  if (isFocused && deps.sendMessage) {
    try {
      await deps.sendMessage(entry.text);
    } catch (err) {
      // gate-degrade: 发送失败时把条目回退到队首，防止用户排队消息丢失
      const cur = deps.getState().queuedMessages;
      deps.commitState({ queuedMessages: [entry, ...cur] });
      const msg = deps.describeRpcError ? deps.describeRpcError(err) : String(err);
      deps.setTimedDockNotice?.(`${deps.t('dock.queueActionFailed')}: ${msg}`);
      deps.requestRender();
    }
    return;
  }

  if (deps.sendBackgroundQueuedMessage) {
    const sent = await deps.sendBackgroundQueuedMessage(sessionId, gatewayId, entry.text);
    if (!sent) {
      const cur = deps.getState().queuedMessages;
      deps.commitState({ queuedMessages: [entry, ...cur] });
      deps.requestRender();
    }
  }
}

export function createQueueLifecycleHelper(opts: {
  getState: () => AppState;
  render: () => void;
  getProtocolForSession: (sid: string) => 'classic' | 'canonical';
  resolveFocusedGatewayId: () => string | undefined;
  resolveClient: (gwId?: string) => {
    isSessionAuthority?: () => boolean;
    call: <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;
  } | null;
  getLiveId: (sid: string, gwId?: string) => string | null;
  flushTokens?: () => void;
  getSessionMessagesCache?: () => Map<string, MessageViewModel[]>;
  formatTimestamp?: (ts: number) => string;
  ensureMessageWindow?: (total: number) => void;
  setPendingScrollToBottom?: (val: boolean) => void;
}) {
  const pausedAutoDrainSessions = new Set<string>();
  let steerSeq = 0;
  const keyOf = (sid: string, gw?: string) =>
    resolveScopedEntityRuntimeKey(sid, gw, opts.getState().gatewayCount);

  return {
    appendSteerMessage: (input: { sessionId: string; gatewayId?: string; text: string }) => {
      const state = opts.getState();
      opts.flushTokens?.();
      const nowMs = Date.now();
      const steerMsg: MessageViewModel = {
        id: `usr-steer-${nowMs}-${++steerSeq}`,
        ...(input.gatewayId ? { gatewayId: input.gatewayId } : {}),
        role: 'user',
        content: input.text,
        displayKind: 'steer',
        timestamp: opts.formatTimestamp ? opts.formatTimestamp(nowMs) : '',
      };
      const nextMsgs = insertSteerUserMessage(state.messages, steerMsg);
      state.messages = nextMsgs;
      if (input.sessionId) {
        opts.getSessionMessagesCache?.().set(keyOf(input.sessionId, input.gatewayId), [...nextMsgs]);
      }
      opts.ensureMessageWindow?.(nextMsgs.length);
      opts.setPendingScrollToBottom?.(true);
    },
    pauseAutoDrain: (sid: string, gw?: string) => { pausedAutoDrainSessions.add(keyOf(sid, gw)); },
    clearAutoDrainPause: (sid: string, gw?: string) => { pausedAutoDrainSessions.delete(keyOf(sid, gw)); },
    isAutoDrainPaused: (sid: string, gw?: string) => pausedAutoDrainSessions.has(keyOf(sid, gw)),
    pruneRemoteOnDisconnect: (gwId?: string) => {
      const state = opts.getState();
      const next = clearRemoteQueueForGateway(state.queuedMessages, gwId);
      if (next.length !== state.queuedMessages.length) state.queuedMessages = next;
    },
    reconcileFromResume: (storedSessionId: string, gatewayId: string | undefined, sessionAuthority: boolean | undefined, resume: Record<string, unknown>) => {
      const state = opts.getState();
      const protocol = resolveQueueProtocol({
        sessionProtocol: opts.getProtocolForSession(storedSessionId),
        gatewaySessionAuthority: sessionAuthority,
      });
      const next = reconcileQueueFromResume(state.queuedMessages, {
        sessionId: storedSessionId,
        gatewayId: gatewayId ?? opts.resolveFocusedGatewayId(),
        protocol,
        resumeResult: resume,
      });
      if (next.length !== state.queuedMessages.length || next.some((q, idx) => q !== state.queuedMessages[idx])) {
        state.queuedMessages = next;
        opts.render();
      }
    },
    reconcileOnTurnStarted: (sid: string, gw: string | undefined, userText?: string) => {
      const state = opts.getState();
      const next = reconcileQueueOnTurnStarted(state.queuedMessages, { sessionId: sid, gatewayId: gw, startedText: userText });
      if (next.length !== state.queuedMessages.length) {
        state.queuedMessages = next;
        opts.render();
      }
    },
    sendBackgroundMessage: async (sid: string, gw: string | undefined, text: string): Promise<boolean> => {
      const client = opts.resolveClient(gw);
      const liveId = opts.getLiveId(sid, gw);
      if (!client || !liveId) return false;
      try {
        const sess = opts.getState().sessions.find((s) => s.id === sid && (!gw || !s.gatewayId || s.gatewayId === gw));
        const res = await client.call<{ status?: string }>('prompt.submit', {
          session_id: liveId,
          text,
          ...(sess?.botName ? { profile: sess.botName } : {}),
        });
        return Boolean(res?.status && new Set(['streaming', 'queued', 'steered', 'redirected']).has(res.status));
      } catch (err) {
        // gate-degrade: 后台自动出队失败时返回 false，由调用方把条目保留回队首
        console.warn('[queue] background drain submit failed:', err);
        return false;
      }
    },
  };
}
