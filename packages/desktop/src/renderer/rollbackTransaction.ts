/**
 * 回滚事务纯逻辑（packages/desktop/src/renderer/rollbackTransaction.ts）
 *
 * 【设计意图 (Why)】
 * 回滚 UX 必须“点击即消失”：本地立即裁撤目标提问及其后续消息，同时保留完整快照，
 * 供取消回滚、发送失败、切换会话三条路径原子恢复。删除与恢复的分解律在这里一次定义，
 * 渲染层只做编排，单测/CDP 与生产共享同一实现。
 *
 * 【防范的历史坑 (Pitfall)】
 * - 只删不备：截断失败后消息永久丢失（上一版的真实事故）；
 * - 用旧下标当切点：armed 之后消息列表可能因流式追加/持久化对账变化，必须按锚点重算；
 * - 恢复写回时把快照与新行混插：恢复即“整体替换为该时刻快照 + 追加期间不动”，
 *   快照捕获的就是删除瞬间的完整列表。
 *
 * 【约束与规则 (Rules)】
 * - 纯函数零变异；wire 载荷字段绝不在此文件出现（截断参数由 core InteractiveService 构造）。
 */

import type { MessageViewModel } from '@hermes-flux/ui';
import {
  resolveCutIndexByAnchor,
  splitAt,
  type TruncateAnchor,
} from '@hermes-flux/core';

/**
 * 进入回滚：按锚点重算切点并乐观裁撤。
 * 锚点在列表中消失（被压缩/外部客户端删除）时返回 null，调用方必须放弃截断保持原状。
 */
export function applyOptimisticCut(
  messages: MessageViewModel[],
  anchor: TruncateAnchor
): { kept: MessageViewModel[]; removed: MessageViewModel[] } | null {
  const cut = resolveCutIndexByAnchor(messages, anchor);
  if (cut < 0) return null;
  return splitAt(messages, cut);
}

/**
 * 消费并清除某会话的 server-priority 权威标记（截断成功后的防复活一次性开关）。
 * 抽出为纯函数以便对"读取即删除"接线本身做落盘证伪（否则删掉接线两行测试仍全绿）。
 */
export function takeServerPriority(
  trust: Map<string, 'server-priority'>,
  sessionId: string
): boolean {
  const isPriority = trust.get(sessionId) === 'server-priority';
  if (isPriority) trust.delete(sessionId);
  return isPriority;
}

/**
 * 逆序查找列表中最后一条已落盘消息的索引与正数持久化 rowId。
 * 忽略末尾尚无 rowId 的乐观气泡与系统分隔行，避免断连跨越窗口时因尾部存在临时行而漏判断层。
 */
export function findLastDurableRow<T extends { rowId?: number }>(
  messages: readonly T[],
): { index: number; rowId: number } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const rid = messages[i]?.rowId;
    if (typeof rid === 'number' && rid > 0) {
      return { index: i, rowId: rid };
    }
  }
  return undefined;
}

export function findLastDurableRowId<T extends { rowId?: number }>(
  messages: readonly T[],
): number | undefined {
  return findLastDurableRow(messages)?.rowId;
}

/**
 * 权威加载合并决策（P0-1 防复活核心不变量的唯一裁决点）。
 * 语义：
 * - serverPriority=true（刚发生历史截断成功）：无条件以服务端为准，绝不"保留更长本地"，
 *   否则会把被有意删除的消息复活；
 * - 否则维持 Failure-Is-Not-Empty：本地比权威长且能对齐服务端末尾时，保留本地未落盘尾部；
 *   无法对齐（不同源）则整体保留本地更长列表，等待后续对账。
 * 纯函数、零变异，供单测正向/负向/慢响应竞态穷尽证伪。
 */
/**
 * 取列表中最后一条可解析的时间戳（毫秒），用于判断哪一侧是更新的快照。
 *
 * 【约束与规则 (Rules)】只读 `rawTimestamp` / `timestamp`，绝不使用 `Date.now()` 兜底：
 *   兜底会把旧缓存伪装成「最新」，正是「只显示昨天对话」的成因之一。
 */
function newestTimestampMs(
  messages: readonly { rawTimestamp?: number; timestamp?: number | string }[],
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    const raw = m.rawTimestamp ?? m.timestamp;
    const ms = typeof raw === 'number'
      ? (raw > 1e12 ? raw : raw * 1000)
      : typeof raw === 'string' ? Date.parse(raw) : Number.NaN;
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

function isBoundarySynthesizedToolRow<
  T extends { role?: string; content?: string; thought?: string; toolCalls?: readonly unknown[] },
>(msg: T): boolean {
  if (msg.role !== 'assistant') return false;
  if (msg.content && msg.content.trim()) return false;
  if (msg.thought && msg.thought.trim()) return false;
  return Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0;
}

function resolveMergedHead<
  T extends {
    id: string;
    rowId?: number;
    role?: string;
    content?: string;
    thought?: string;
    toolCalls?: readonly unknown[];
  },
>(
  existing: readonly T[],
  parsed: readonly T[],
  matchKey: (a: T, b: T) => boolean,
): { head: T[]; body: T[] } {
  const firstParsed = parsed[0];
  const firstMatchIdx = firstParsed ? existing.findIndex((m) => matchKey(m, firstParsed)) : -1;
  if (firstMatchIdx > 0) {
    return { head: existing.slice(0, firstMatchIdx), body: [...parsed] };
  }
  if (firstMatchIdx === 0) {
    return { head: [], body: [...parsed] };
  }
  if (parsed.length >= 2 && isBoundarySynthesizedToolRow(parsed[0])) {
    const secondMatchIdx = existing.findIndex((m) => matchKey(m, parsed[1]));
    if (secondMatchIdx > 0) {
      return { head: existing.slice(0, secondMatchIdx), body: parsed.slice(1) };
    }
  }
  return { head: [], body: [...parsed] };
}

/**
 * 判定持久化通道是否已被权威窗口淘汰了既有持久行，从而需要清理翻页游标（或空持久行时 dropChannel）。
 */
export function shouldResetPersistentChannelCache<T extends { rowId?: number }>(
  existing: readonly T[] | undefined,
  parsed: readonly T[],
  merged: readonly T[],
): boolean {
  if (!existing || existing.length === 0 || parsed.length === 0) return false;
  if (merged.length !== parsed.length) return false;
  const mergedRowIds = new Set<number>();
  for (const m of merged) {
    if (typeof m.rowId === 'number' && m.rowId > 0) mergedRowIds.add(m.rowId);
  }
  return existing.some(
    (m) => typeof m.rowId === 'number' && m.rowId > 0 && !mergedRowIds.has(m.rowId),
  );
}

function dedupeCommittedOptimisticTail<
  T extends {
    rowId?: number;
    role?: string;
    displayKind?: string;
    content?: string;
    thought?: string;
    toolCalls?: readonly unknown[];
  },
>(committedSlice: readonly T[], uncommittedTail: readonly T[]): T[] {
  if (committedSlice.length === 0 || uncommittedTail.length === 0) return [...uncommittedTail];
  const committedUserTexts = new Set<string>();
  let hasCommittedAssistant = false;
  for (const m of committedSlice) {
    if (m.role === 'user' && (m.displayKind ?? 'user') === 'user' && typeof m.content === 'string') {
      const trimmed = m.content.trim();
      if (trimmed) committedUserTexts.add(trimmed);
    } else if (m.role === 'assistant') {
      hasCommittedAssistant = true;
    }
  }
  if (committedUserTexts.size === 0) return [...uncommittedTail];
  return uncommittedTail.filter((m) => {
    const isUncommitted = typeof m.rowId !== 'number' || m.rowId <= 0;
    if (!isUncommitted) return true;
    if (
      m.role === 'user' &&
      (m.displayKind ?? 'user') === 'user' &&
      typeof m.content === 'string' &&
      committedUserTexts.has(m.content.trim())
    ) {
      return false;
    }
    const isEmptyAssistant =
      m.role === 'assistant' &&
      !(m.content && m.content.trim()) &&
      !(m.thought && m.thought.trim()) &&
      !(Array.isArray(m.toolCalls) && m.toolCalls.length > 0);
    if (isEmptyAssistant && hasCommittedAssistant) return false;
    return true;
  });
}

export function planSessionLoadMerge<
  T extends {
    id: string;
    rowId?: number;
    rawTimestamp?: number;
    timestamp?: number | string;
    role?: string;
    displayKind?: string;
    content?: string;
    thought?: string;
    toolCalls?: readonly unknown[];
  },
>(
  parsed: readonly T[],
  existing: readonly T[] | undefined,
  serverPriority: boolean,
  options?: { dropStaleUncommittedTail?: boolean; fromPersistentCache?: boolean },
): T[] {
  if (serverPriority) return [...parsed];
  if (!existing || existing.length === 0) return [...parsed];
  if (parsed.length === 0) return [...existing];

  const matchKey = (a: T, b: T): boolean => {
    if (a.id === b.id) return true;
    if (typeof a.rowId === 'number' && typeof b.rowId === 'number' && a.rowId > 0 && b.rowId > 0) {
      return a.rowId === b.rowId;
    }
    return false;
  };

  /**
   * 逆序定位最后一个具备持久化正数 rowId 的消息索引与 rowId，忽略末尾未落盘乐观气泡或系统提示。
   */
  const lastDurable = findLastDurableRow(existing);
  const lastParsedDurable = findLastDurableRow(parsed);

  const lastParsed = parsed[parsed.length - 1];
  const matchIdx = lastParsed ? existing.findIndex((m) => matchKey(m, lastParsed)) : -1;

  if (existing.length > parsed.length) {
    if (matchIdx < 0) {
      // 检查 parsed 是否整体是 existing 之后的新消息（按持久化 rowId 单调递增判定）
      const firstParsed = parsed[0];
      if (
        firstParsed &&
        lastDurable &&
        typeof firstParsed.rowId === 'number' &&
        firstParsed.rowId > lastDurable.rowId
      ) {
        // 仅当 rowId 严格紧邻连续 (+1) 时追加；一旦存在 >1 行断层（休眠/后台期间跨越 >50 条），
        // 采用最新权威窗口防止两段拼出永久静音断层空洞；重连静默合并同时清掉末尾过期未落盘行。
        if (firstParsed.rowId === lastDurable.rowId + 1) {
          const head = options?.dropStaleUncommittedTail
            ? existing.slice(0, lastDurable.index + 1)
            : existing;
          return [...head, ...parsed];
        }
        return [...parsed];
      }
      // 检查 parsed 内部是否存在任何消息能够对齐 existing（向前兼容循环查找，避免调用 ES2023 findLastIndex）
      let anyMatchExistingIdx = -1;
      for (let i = existing.length - 1; i >= 0; i--) {
        if (parsed.some((p) => matchKey(p, existing[i]))) {
          anyMatchExistingIdx = i;
          break;
        }
      }
      if (anyMatchExistingIdx >= 0) {
        const matchedItem = existing[anyMatchExistingIdx];
        const matchedParsedIdx = parsed.findIndex((p) => matchKey(p, matchedItem));
        const head = existing.slice(0, anyMatchExistingIdx + 1);
        const middle = parsed.slice(matchedParsedIdx + 1);
        // 若断连重连后服务端已经持久化新行（middle.length > 0）且调用方确认当前无活跃流式回合，
        // 丢弃本地残留的无 rowId 临时行，避免同义消息双重气泡。
        const rawUncommittedTail =
          options?.dropStaleUncommittedTail && middle.length > 0
            ? []
            : existing.slice(anyMatchExistingIdx + 1).filter((m) => typeof m.rowId !== 'number' || m.rowId <= 0);
        const uncommittedTail = dedupeCommittedOptimisticTail(middle, rawUncommittedTail);
        return [...head, ...middle, ...uncommittedTail];
      }
      // 既无重合项且服务端末条持久行号严格高于本地缓存末尾，说明服务端已进入更新窗口
      if (lastDurable && lastParsedDurable && lastParsedDurable.rowId > lastDurable.rowId) {
        return [...parsed];
      }
      // 冷启动自浏览器持久缓存加载的历史与今日权威响应完全无重合时（含 session.resume 无 rowId），采用权威列表
      if (options?.fromPersistentCache) {
        return [...parsed];
      }
      // 新旧判据：本地缓存可能停在昨天，权威窗口已经推进到今天。
      // 只按 rowId 判新旧不够，因为持久缓存行可能没有 rowId；
      // 只要本次权威窗口的最后一条比本地缓存更新，就必须采用权威窗口，
      // 否则今天整段对话会被永久压在旧缓存下面（实测「BOT 只显示昨天的对话」）。
      const parsedNewest = newestTimestampMs(parsed);
      const existingNewest = newestTimestampMs(existing);
      if (parsedNewest > 0 && parsedNewest > existingNewest) {
        return [...parsed];
      }
      return [...existing];
    }
    // 能对齐末尾且本地末尾还有未落盘尾部（例如刚发出的提问）
    if (matchIdx < existing.length - 1) {
      // 检查 parsed 前面是否有更早历史需要拼接，并对已落盘的同文本乐观提问去重
      const { head, body } = resolveMergedHead(existing, parsed, matchKey);
      let lastBodyUserIdx = -1;
      for (let i = body.length - 1; i >= 0; i--) {
        if (body[i]?.role === 'user' && (body[i]?.displayKind ?? 'user') === 'user') {
          lastBodyUserIdx = i;
          break;
        }
      }
      const trailingTurn = lastBodyUserIdx >= 0 ? body.slice(lastBodyUserIdx) : [];
      const tail = dedupeCommittedOptimisticTail(trailingTurn, existing.slice(matchIdx + 1));
      return [...head, ...body, ...tail];
    }
    // 能对齐末尾且 matchIdx === existing.length - 1：
    //   - firstMatchIdx > 0：existing 保留了更早头部历史，拼接 head + parsed；
    //   - firstMatchIdx === 0 或缺少窗口开头（中段空洞）：采用权威 parsed（边界合成工具行除外）。
    const { head, body } = resolveMergedHead(existing, parsed, matchKey);
    return [...head, ...body];
  }

  // parsed.length >= existing.length：检查本地是否有更早历史
  const firstParsed = parsed[0];
  const firstMatchIdx = firstParsed ? existing.findIndex((m) => matchKey(m, firstParsed)) : -1;
  const head = firstMatchIdx > 0 ? existing.slice(0, firstMatchIdx) : [];
  return [...head, ...parsed];
}

/**
 * 离开会话时对挂起回滚的恢复决策（P0-2 防跨会话泄漏的唯一裁决点）。
 * armed 为空或 sessionId 不匹配当前会话时不动消息，只丢弃 armed。
 */
export function planRollbackLeaveRestore(
  armed: { sessionId: string; snapshot: MessageViewModel[] } | null,
  outgoingSessionId: string | null
): { restoreSessionId: string; restore: MessageViewModel[] } | null {
  if (!armed) return null;
  if (outgoingSessionId && armed.sessionId !== outgoingSessionId) {
    // armed 不属于正在离开的会话：仅丢弃，绝不把它的快照写进别的会话缓存
    return null;
  }
  return {
    restoreSessionId: armed.sessionId,
    restore: armed.snapshot.map((m) => ({ ...m })),
  };
}

/**
 * 权威持久行号提取纯函数
 *
 * 【设计意图 (Why)】
 * 统一网关持久行地址的解析规范。网关 REST、WS 与历史会话协议在不同版本与序列化场景下，
 * 持久行地址可能落在 row_id、_row_id、id（当其为有限正整数时）或已存在的 rowId 字段；
 * 统一收敛解析，杜绝各消费点因字段名假设不全导致持久锚点丢失。
 *
 * 【防范的历史坑 (Pitfall)】
 * - 历史上仅读取 m.row_id，而网关 /api/sessions/:id/messages 返回主键名是 id (数字)，
 *   导致拉取历史消息后提问行号全部变为 undefined，回滚被迫降级为 refill-only；
 * - 前端自造的临时主键（usr- / ast- 等前缀）绝不可误判为行号，必须返回 undefined 拦截。
 *
 * 【约束与规则 (Rules)】
 * - 必须是有限正整数（Number.isInteger(v) && v > 0）；
 * - 零与负数均不是合法持久行号；
 * - 纯 TypeScript，零外部副作用。
 */
export function extractDurableRowId(raw: unknown): number | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;

  const candidates = [record.row_id, record._row_id, record.rowId, record.id];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return undefined;
}

export interface BindTurnRowIdsParams {
  messages: MessageViewModel[];
  assistantMessageId: string;
  userRowId?: number | null;
  assistantRowId?: number | null;
  rowIds?: readonly number[];
}

/**
 * 消息轮次持久行号绑定纯函数
 *
 * 【设计意图 (Why)】
 * 在网关 message.complete 下行事件推送 persisted_turn 权威行地址时，
 * 无论当前用户焦点是否停留在该会话，均对传入的目标消息列表精准绑定 assistant 与 user 行号。
 *
 * 【防范的历史坑 (Pitfall)】
 * - 历史上依赖 state.messages.findIndex 查找助手行，用户若在生成期间切走，
 *   当前视口变为其他会话，导致 asstIdx 为 -1 并彻底跳过绑定，会话缓存中的 userMsg 永远缺失锚点；
 * - 当 userRowId 缺失或为 null 但 rowIds 数组非空时，以 rowIds[0] 兜底提取用户行锚点。
 *
 * 【约束与规则 (Rules)】
 * - 原地更新匹配项的 rowId 字段；
 * - 逆序寻回 assistantMessageId 之前最近的一条 user 消息进行绑定；
 * - 若成功更新任何行号返回 true，否则返回 false。
 */
export function bindTurnRowIds(params: BindTurnRowIdsParams): boolean {
  const { messages, assistantMessageId, assistantRowId } = params;
  if (!messages || messages.length === 0 || !assistantMessageId) return false;

  const resolvedUserRowId =
    typeof params.userRowId === 'number' && Number.isInteger(params.userRowId) && params.userRowId > 0
      ? params.userRowId
      : Array.isArray(params.rowIds) && params.rowIds.length > 0 && typeof params.rowIds[0] === 'number' && params.rowIds[0] > 0
      ? params.rowIds[0]
      : null;

  let changed = false;
  const asstIdx = messages.findIndex((m) => m.id === assistantMessageId);

  // 1. 绑定 assistant 消息行号
  if (asstIdx >= 0 && typeof assistantRowId === 'number' && assistantRowId > 0) {
    if (messages[asstIdx].rowId !== assistantRowId) {
      messages[asstIdx].rowId = assistantRowId;
      changed = true;
    }
  }

  // 2. 绑定前序最近 user 消息行号
  // 【规则】必须只匹配真实人类正文：steer 与 [System: 行的 role 同样是 user，
  // 绑到它们会让下一次回滚截断在错误的行上。
  if (asstIdx > 0 && resolvedUserRowId !== null) {
    for (let i = asstIdx - 1; i >= 0; i--) {
      if (messages[i].role === 'user' && (messages[i].displayKind ?? 'user') === 'user') {
        if (messages[i].rowId !== resolvedUserRowId) {
          messages[i].rowId = resolvedUserRowId;
          changed = true;
        }
        break;
      }
    }
  }

  return changed;
}

export interface ResolveRollbackTargetParams {
  messages: readonly MessageViewModel[];
  msgId: string;
  btnRowId?: number | null;
}

/**
 * 回滚目标定位与自愈纯函数
 *
 * 【设计意图 (Why)】
 * 用户点击回滚按钮时，精准寻回目标提问行。若目标存在但缺少 rowId，而 DOM 按钮上持有合法的
 * data-row-id（例如由消息初始渲染或后续补丁写入），安全自愈回填目标 rowId，避免误判降级。
 *
 * 【防范的历史坑 (Pitfall)】
 * - 历史上仅凭 state.messages 对象的内部字段判定，一旦缓存合并或异步刷新存在微秒级竞态，
 *   即使 DOM 按钮已持有持久行号，也会被误判为 no-anchor；
 * - 若 msgId 经由对账变化，允许通过 btnRowId 重新对齐找到目标行。
 *
 * 【约束与规则 (Rules)】
 * - 只有当 btnRowId 为有限正整数时才允许自愈，绝不接受非数字或临时 id。
 */
export function resolveRollbackTarget(
  params: ResolveRollbackTargetParams
): { targetMsg: MessageViewModel; durableRowId?: number } | null {
  const { messages, msgId, btnRowId } = params;
  if (!messages || messages.length === 0) return null;

  const validBtnRowId =
    typeof btnRowId === 'number' && Number.isInteger(btnRowId) && btnRowId > 0 ? btnRowId : undefined;

  let target = msgId ? messages.find((m) => m.id === msgId) : undefined;
  if (!target && validBtnRowId !== undefined) {
    target = messages.find((m) => m.rowId === validBtnRowId);
  }

  if (!target) return null;

  // 自愈：若内存中缺失 rowId 但按钮携带合法持久行号，安全回填
  if ((target.rowId === undefined || target.rowId === null) && validBtnRowId !== undefined) {
    target.rowId = validBtnRowId;
  }

  return {
    targetMsg: target,
    durableRowId: target.rowId,
  };
}
