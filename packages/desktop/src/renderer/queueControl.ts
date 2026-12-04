/**
 * 输入舱队列控制与高度自适应的纯决策层
 *
 * 【设计意图 (Why)】
 *   这些规则原本散在 `renderer/index.ts` 的事件回调里，只能靠手点浏览器验证。
 *   抽成纯函数后，每个分支都能用单测穷举：高度 clamp 的边界、队列三动作的
 *   调用顺序与状态迁移、入队成功/失败的草稿归属。
 *
 * 【约束与规则 (Rules)】
 *   1. 零 DOM、零网络、零副作用：只做决策，不执行；
 *   2. 入参是"已经读到的事实"（草稿文本、网关 id、回执），出参是"接下来做什么"；
 *   3. 任何失败路径都必须给出显式的用户可见原因，不允许返回空。
 */

/** 输入区高度边界，与 `conversation.css` 的 min-height / max-height 必须一致。 */
export const COMPOSER_MIN_HEIGHT = 66;
export const COMPOSER_MAX_HEIGHT = 220;

/**
 * 由 scrollHeight 算出应写入的高度。
 *
 * 【防范的历史坑 (Pitfall)】调用方必须先 `style.height = 'auto'` 再读 scrollHeight，
 *   否则回删时读到的是被旧高度撑住的滚动高度，高度会永久卡在上限。
 */
export function clampComposerHeight(scrollHeight: number): number {
  // NaN 意味着"没量到"，回落到下界；±Infinity 仍是单调的，按方向夹到两端。
  if (Number.isNaN(scrollHeight)) return COMPOSER_MIN_HEIGHT;
  return Math.min(Math.max(Math.round(scrollHeight), COMPOSER_MIN_HEIGHT), COMPOSER_MAX_HEIGHT);
}

/** 入队请求的决策结果。 */
export type EnqueuePlan =
  | { kind: 'skip' }
  | { kind: 'fail'; reasonKey: string }
  | { kind: 'submit'; text: string };

/**
 * 决定是否把当前草稿送进队列。
 *
 * 【规则】空草稿直接跳过（不是错误）；网关不可用与无实时通道是两种不同的失败，
 *   必须给出不同文案，否则用户无法判断该重连还是该切会话。
 */
export function planEnqueue(input: {
  text: string;
  hasGateway: boolean;
  hasLiveSession: boolean;
}): EnqueuePlan {
  const text = input.text.trim();
  if (!text) return { kind: 'skip' };
  if (!input.hasGateway) return { kind: 'fail', reasonKey: 'chat.gatewayNotConnected' };
  if (!input.hasLiveSession) return { kind: 'fail', reasonKey: 'dock.queueNoLive' };
  return { kind: 'submit', text };
}

/** 队列协议模式：Classic 走前端会话级本地队列，Canonical 走服务端权威准入队列。 */
export type QueueProtocolMode = 'classic' | 'canonical';
export type QueueEntrySource = 'local' | 'canonical' | 'remote-readonly';
export type QueueEntryControl = 'edit' | 'steer' | 'cancel';

export interface QueueScope {
  sessionId: string;
  gatewayId?: string;
}

export interface QueuedPromptEntry {
  id: string;
  admissionId: string;
  text: string;
  sessionId: string;
  gatewayId?: string;
  source: QueueEntrySource;
  controls: QueueEntryControl[];
  steering?: boolean;
}

/**
 * 判定当前会话/网关应使用的队列协议模式。
 */
export function resolveQueueProtocol(input: {
  sessionProtocol?: 'classic' | 'canonical' | null;
  gatewaySessionAuthority?: boolean | null;
}): QueueProtocolMode {
  return input.sessionProtocol === 'canonical' || input.gatewaySessionAuthority === true
    ? 'canonical'
    : 'classic';
}

/**
 * 判断一条队列项是否归属给定 `(sessionId, gatewayId)` 作用域。
 */
export function matchesQueueScope(
  entry: Pick<QueuedPromptEntry, 'sessionId' | 'gatewayId'>,
  scope: { sessionId?: string | null; gatewayId?: string | null },
): boolean {
  if (!entry.sessionId || !scope.sessionId) return false;
  if (entry.sessionId !== scope.sessionId) return false;
  if (scope.gatewayId && entry.gatewayId && entry.gatewayId !== scope.gatewayId) return false;
  return true;
}

/**
 * 按当前聚焦焦点筛选可见队列项（群聊或无会话时不展示任何待发送队列）。
 */
export function selectQueuedMessagesForFocus(
  queued: ReadonlyArray<QueuedPromptEntry> | undefined,
  focus: {
    activeFocusType: string;
    activeSessionId?: string | null;
    activeGatewayId?: string | null;
  },
): QueuedPromptEntry[] {
  if (!queued || queued.length === 0) return [];
  if (focus.activeFocusType === 'group' || !focus.activeSessionId) return [];
  return queued.filter((q) =>
    matchesQueueScope(q, {
      sessionId: focus.activeSessionId,
      gatewayId: focus.activeGatewayId,
    }),
  );
}

/**
 * 生成输入舱增量渲染对比用的队列摘要哈希。
 */
export function buildQueuedDockHash(visible: ReadonlyArray<QueuedPromptEntry>): string {
  return visible
    .map((q) => `${q.id}:${q.source}:${q.controls.join(',')}:${q.steering ? '1' : '0'}:${q.text}`)
    .join('|');
}

/**
 * 一次性投影当前聚焦会话的可见队列视图数据与增量对比哈希。
 */
export function projectVisibleQueueForDock(
  queued: ReadonlyArray<QueuedPromptEntry> | undefined,
  focus: { activeFocusType: string; activeSessionId?: string | null; activeGatewayId?: string | null },
): {
  items: Array<{ id: string; text: string; controls: QueueEntryControl[]; readOnly: boolean; steering?: boolean }>;
  hash: string;
} {
  const visible = selectQueuedMessagesForFocus(queued, focus);
  return {
    items: visible.map((q) => ({
      id: q.id,
      text: q.text,
      controls: q.controls,
      readOnly: q.source === 'remote-readonly',
      steering: q.steering,
    })),
    hash: buildQueuedDockHash(visible),
  };
}

/**
 * 构造 Classic 本地队列项。
 */
export function buildLocalQueueEntry(input: {
  sessionId: string;
  gatewayId?: string;
  text: string;
  seq: number;
  nowMs?: number;
}): QueuedPromptEntry {
  const ts = input.nowMs ?? Date.now();
  const id = `local-q-${ts}-${input.seq}`;
  return {
    id,
    admissionId: id,
    text: input.text,
    sessionId: input.sessionId,
    ...(input.gatewayId ? { gatewayId: input.gatewayId } : {}),
    source: 'local',
    controls: ['edit', 'steer', 'cancel'],
  };
}

/**
 * Canonical `prompt.submit({ queued: true })` 回执落地。
 *
 * 【规则】
 *   1. `streaming` / `started` 说明网关已直接开始执行该回合，绝不能再往排队托盘里塞一条僵尸行；
 *   2. 只有 `status === 'queued'` 才落地为队列行：带真实 `admission_id` 时为 `'canonical'`，
 *      缺少 `admission_id`（例如 Classic 并发竞态）时降级为 `'remote-readonly'`（禁用远端控制按钮）。
 */
export function applyEnqueueReceipt(
  receipt: { admission_id?: string | null; status?: string | null; user_row_id?: number | null } | null | undefined,
  text: string,
  scope: QueueScope = { sessionId: '' },
): | { kind: 'queued'; entry: QueuedPromptEntry }
  | { kind: 'started' }
  | { kind: 'failed'; reasonKey: string } {
  if (!receipt) return { kind: 'failed', reasonKey: 'dock.queueFailed' };

  const status = typeof receipt.status === 'string' ? receipt.status.trim().toLowerCase() : '';
  if (status === 'streaming' || status === 'started') {
    return { kind: 'started' };
  }
  if (status !== 'queued') {
    return { kind: 'failed', reasonKey: 'dock.queueFailed' };
  }

  const rawAdmId = typeof receipt.admission_id === 'string' ? receipt.admission_id.trim() : '';
  if (rawAdmId) {
    return {
      kind: 'queued',
      entry: {
        id: rawAdmId,
        admissionId: rawAdmId,
        text,
        sessionId: scope.sessionId,
        ...(scope.gatewayId ? { gatewayId: scope.gatewayId } : {}),
        source: 'canonical',
        controls: ['edit', 'steer', 'cancel'],
      },
    };
  }

  const fallbackId = `remote-${typeof receipt.user_row_id === 'number' ? receipt.user_row_id : Date.now()}-${text.length}`;
  return {
    kind: 'queued',
    entry: {
      id: fallbackId,
      admissionId: fallbackId,
      text,
      sessionId: scope.sessionId,
      ...(scope.gatewayId ? { gatewayId: scope.gatewayId } : {}),
      source: 'remote-readonly',
      controls: [],
    },
  };
}

/** 队列三动作的调用计划（按来源区分本地与 Canonical 远端执行路径）。 */
export type QueueActionPlan =
  | { kind: 'local-cancel' }
  | { kind: 'local-replace'; restoreText: string }
  | { kind: 'local-interrupt-and-send'; text: string }
  | { kind: 'local-send'; text: string }
  | { kind: 'canonical-steer'; method: 'prompt.steer_queued' }
  | { kind: 'canonical-cancel'; method: 'prompt.cancel' }
  | { kind: 'canonical-replace'; method: 'prompt.cancel'; restoreText: string }
  | { kind: 'unsupported' }
  | { kind: 'unknown' };

/**
 * 把 `data-action` 翻译成可执行计划。
 *
 * 【规则】
 *   1. `remote-readonly` 项不具备任何远端控制接口，一律返回 `unsupported`；
 *   2. 未知 action 必须显式返回 `unknown`，绝不默认落到取消；
 *   3. `controls` 未授权该动作时返回 `unsupported`，防止越权发包。
 */
export function planQueueAction(
  action: string,
  entry: Pick<QueuedPromptEntry, 'text' | 'source' | 'controls'>,
  context?: { isStreaming?: boolean },
): QueueActionPlan {
  if (action !== 'queue-steer' && action !== 'queue-cancel' && action !== 'queue-replace') {
    return { kind: 'unknown' };
  }
  if (entry.source === 'remote-readonly') {
    return { kind: 'unsupported' };
  }
  const requiredControl: QueueEntryControl =
    action === 'queue-steer' ? 'steer' : action === 'queue-cancel' ? 'cancel' : 'edit';
  if (!entry.controls.includes(requiredControl)) {
    return { kind: 'unsupported' };
  }

  if (entry.source === 'local') {
    if (action === 'queue-cancel') return { kind: 'local-cancel' };
    if (action === 'queue-replace') return { kind: 'local-replace', restoreText: entry.text };
    return context?.isStreaming === false
      ? { kind: 'local-send', text: entry.text }
      : { kind: 'local-interrupt-and-send', text: entry.text };
  }

  if (action === 'queue-steer') return { kind: 'canonical-steer', method: 'prompt.steer_queued' };
  if (action === 'queue-cancel') return { kind: 'canonical-cancel', method: 'prompt.cancel' };
  return { kind: 'canonical-replace', method: 'prompt.cancel', restoreText: entry.text };
}

/**
 * 动作成功后从队列移除目标条目。
 */
export function queuedAfterAction<T extends { id?: string; admissionId: string }>(
  queued: ReadonlyArray<T>,
  targetId: string,
): T[] {
  return queued.filter((q) => q.id !== targetId && q.admissionId !== targetId);
}

/**
 * 从当前会话的本地队列弹出第一条待发送消息（FIFO）。
 */
export function popNextLocalQueueEntry(
  queued: ReadonlyArray<QueuedPromptEntry>,
  scope: QueueScope,
): { entry: QueuedPromptEntry | null; remaining: QueuedPromptEntry[] } {
  const idx = queued.findIndex((q) => q.source === 'local' && matchesQueueScope(q, scope));
  if (idx < 0) return { entry: null, remaining: [...queued] };
  const entry = queued[idx];
  const remaining = [...queued.slice(0, idx), ...queued.slice(idx + 1)];
  return { entry, remaining };
}

/**
 * 用 `session.resume` 返回的权威状态同步当前会话的远端队列项，同时保留本地队列项与其他会话的队列。
 */
export function reconcileQueueFromResume(
  queued: ReadonlyArray<QueuedPromptEntry>,
  input: {
    sessionId: string;
    gatewayId?: string;
    protocol: QueueProtocolMode;
    resumeResult: Record<string, unknown> | null | undefined;
  },
): QueuedPromptEntry[] {
  const scope: QueueScope = { sessionId: input.sessionId, gatewayId: input.gatewayId };
  const preserved = queued.filter(
    (q) => !matchesQueueScope(q, scope) || q.source === 'local',
  );
  const res = input.resumeResult;
  if (!res || typeof res !== 'object') return preserved;

  const nextRemote: QueuedPromptEntry[] = [];
  if (Array.isArray(res.pending)) {
    for (const raw of res.pending) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const status = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
      const admissionId = typeof item.admission_id === 'string' ? item.admission_id.trim() : '';
      const text = typeof item.text === 'string' ? item.text : '';
      if (status !== 'queued' || !admissionId) continue;

      const steering = Boolean(item.steering);
      const rawControls = Array.isArray(item.controls) ? item.controls : null;
      const controls: QueueEntryControl[] = [];
      if (rawControls) {
        if (rawControls.includes('replace') && !steering) controls.push('edit');
        if (rawControls.includes('steer') && !steering) controls.push('steer');
        controls.push('cancel');
      } else if (steering) {
        controls.push('cancel');
      } else {
        controls.push('edit', 'steer', 'cancel');
      }

      nextRemote.push({
        id: admissionId,
        admissionId,
        text,
        sessionId: input.sessionId,
        ...(input.gatewayId ? { gatewayId: input.gatewayId } : {}),
        source: 'canonical',
        controls,
        ...(steering ? { steering: true } : {}),
      });
    }
  } else if (res.queued && typeof res.queued === 'object') {
    const queuedRec = res.queued as Record<string, unknown>;
    const queuedText = typeof queuedRec.user === 'string' ? queuedRec.user.trim() : '';
    if (queuedText) {
      const id = `remote-resume-${input.sessionId}`;
      nextRemote.push({
        id,
        admissionId: id,
        text: queuedText,
        sessionId: input.sessionId,
        ...(input.gatewayId ? { gatewayId: input.gatewayId } : {}),
        source: 'remote-readonly',
        controls: [],
      });
    }
  }

  return [...preserved, ...nextRemote];
}

/**
 * 收到 `message.start` 时清理对应会话已被网关取走执行的远端队列项。
 */
export function reconcileQueueOnTurnStarted(
  queued: ReadonlyArray<QueuedPromptEntry>,
  input: { sessionId: string; gatewayId?: string; startedText?: string },
): QueuedPromptEntry[] {
  const scope: QueueScope = { sessionId: input.sessionId, gatewayId: input.gatewayId };
  const trimmed = (input.startedText || '').trim();
  if (trimmed) {
    const matchIdx = queued.findIndex(
      (q) => q.source !== 'local' && matchesQueueScope(q, scope) && q.text.trim() === trimmed,
    );
    if (matchIdx >= 0) {
      return [...queued.slice(0, matchIdx), ...queued.slice(matchIdx + 1)];
    }
  }
  const readonlyIdx = queued.findIndex(
    (q) => q.source === 'remote-readonly' && matchesQueueScope(q, scope),
  );
  if (readonlyIdx >= 0) {
    return [...queued.slice(0, readonlyIdx), ...queued.slice(readonlyIdx + 1)];
  }
  return [...queued];
}

/**
 * 断连或重连前清理指定网关上过期的远端队列项（保留本地队列）。
 */
export function clearRemoteQueueForGateway(
  queued: ReadonlyArray<QueuedPromptEntry>,
  gatewayId?: string,
): QueuedPromptEntry[] {
  return queued.filter((q) => {
    if (q.source === 'local') return true;
    if (!gatewayId || !q.gatewayId) return false;
    return q.gatewayId !== gatewayId;
  });
}

/**
 * 删除会话时彻底清空该会话的所有队列项（含本地与远端）。
 */
export function clearQueueForSession(
  queued: ReadonlyArray<QueuedPromptEntry> | undefined,
  scope: QueueScope,
): QueuedPromptEntry[] {
  if (!queued || queued.length === 0) return [];
  return queued.filter((q) => !matchesQueueScope(q, scope));
}

/**
 * 将 Steer 插话用户气泡插入消息流：若末尾为正在流式输出的 assistant 气泡，则插在其前方，
 * 既保证用户立即可见自己发送的插话内容，又保持末行流式锚点与 TurnGroup 尾回合活跃态不被打断。
 */
export function insertSteerUserMessage<T extends { role: string }>(
  messages: ReadonlyArray<T>,
  steerMessage: T,
): T[] {
  if (messages.length > 0 && messages[messages.length - 1].role === 'assistant') {
    return [...messages.slice(0, -1), steerMessage, messages[messages.length - 1]];
  }
  return [...messages, steerMessage];
}

/** 运行态主按钮列里「入队」是否可见。 */
export function shouldShowQueueButton(input: { text: string; attachmentCount: number }): boolean {
  return input.text.trim().length > 0 || input.attachmentCount > 0;
}

/** 空闲态发送是否可用。 */
export function canSendDraft(input: { text: string; attachmentCount: number }): boolean {
  return input.text.trim().length > 0 || input.attachmentCount > 0;
}

/**
 * 主按钮相位。
 *
 * 【设计意图 (Why)】
 *   `state.isStreaming` 与「本会话是否有活跃回合」是两个真值：前者只反映最近一次写入，
 *   切换会话后不会跟着变。渲染曾用后者、回车判定用前者，于是出现
 *   「界面是发送按钮，回车却弹回合进行中」的错位。
 *   把相位收成一个纯函数，渲染与按键读同一份输入，这类分歧在类型上就无法再写出来。
 */
export function resolveComposerPhase(input: {
  /** 本会话是否有活跃回合（isStreamingActiveForCurrentSession 的结果） */
  activeTurn: boolean;
}): 'idle' | 'running' {
  return input.activeTurn ? 'running' : 'idle';
}

/** 回车在给定相位下该做什么。 */
export type EnterAction =
  | { kind: 'submit' }
  | { kind: 'enqueue' }
  | { kind: 'ignore' };

/**
 * 回车分派。
 *
 * 【规则】运行态回车必须入队而不是弹阻断提示：停止是主按钮的职责，回车不承担中断。
 *   空草稿时不入队也不报错（跳过不是失败）。
 */
export function planEnterAction(input: {
  phase: 'idle' | 'running';
  text: string;
  attachmentCount: number;
}): EnterAction {
  const hasDraft = input.text.trim().length > 0 || input.attachmentCount > 0;
  if (input.phase === 'idle') return { kind: 'submit' };
  return hasDraft ? { kind: 'enqueue' } : { kind: 'ignore' };
}
