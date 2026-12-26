/**
 * Subagent Delegation State Controller & Stream Runtime
 * (packages/core/src/subagent/subagentStore.ts)
 *
 * 【设计意图 (Why)】
 *   统一沉淀多源（WS 实时事件 + `subagent.list` + `spawn_tree.load` + 主对话工具扫描）的子 Agent
 *   状态单调格、1:1 无歧义别名并入、`session.transcript` 分页排空及 `-32601 -> degraded_tail` 自愈降级，
 *   并与 `subagent.steer` / `subagent.interrupt` 控制契约对齐，零 DOM / React / Electron 依赖。
 *   多网关并发下全部索引与伴生容器按 `gatewayId` 隔离，单网关断线仅清退该网关状态。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. `SubagentSnapshot` 不含 `task_index`：缺失 `task_index` 时多子任务并发下严禁盲并，仅 1:1 唯一匹配时并入。
 *   2. 乱序帧与切会话串台：使用终态吸收单调格 `mergeSubagentRecord` 与会话级代际栅栏（`sessionGeneration`）。
 *   3. 乐观谎言：调用 `interruptSubagent` 只置 `interruptPending`，必须等网关 `{ found: true }` 才落定终态。
 *   4. 时间戳混算：所有网关秒级时间统一经 `normalizeEpochMs` 转为毫秒。
 *   5. 跨网关串味：内部主键与伴生容器均纳入 `gatewayId`，禁止跨网关互相覆盖/吸收或 `clearAll()` 误清。
 */

import type {
  FailedDelegation,
  SessionLiveInfo,
  StoredTranscriptRow,
  SubagentInterruptParams,
  SubagentInterruptResult,
  SubagentListResult,
  SubagentLogEntry,
  SubagentSnapshot,
  SubagentSpawnParams,
  SubagentSteerParams,
  SubagentSteerResult,
  SubagentTailResult,
  SubagentTaskState,
} from '../rpc/types.js';
import type { SubagentUpdateAction } from '../session/eventReducer.js';
import { normalizeEpochMs } from '../session/eventReducer.js';
import {
  defaultProgressForLifecycle,
  extractDelegationsFromMessages,
  isSyntheticSubagentId,
  isTerminalLifecycleStatus,
  matchSubagentForToolCall,
  normalizeGoalKey,
  normalizeStatusToLifecycleAndHint,
  type DelegationScanMessageInput,
} from './subagentDelegationScan.js';
export {
  extractDelegationsFromMessages,
  isSyntheticSubagentId,
  isTerminalLifecycleStatus,
  matchSubagentForToolCall,
  normalizeGoalKey,
  type DelegationScanMessageInput,
} from './subagentDelegationScan.js';
import { coreT } from '../i18n/coreMessages.js';
import { mergeSubagentRecord, reconcileSubagentRecords } from './subagentReconcile.js';
export { mergeSubagentRecord, reconcileSubagentRecords } from './subagentReconcile.js';
import { executeSubagentTranscriptLoad } from './subagentTranscriptLog.js';
export { parseLiveTranscriptLogRows } from './subagentTranscriptLog.js';
import { RingBuffer } from './ringBuffer.js';
import { createLogger } from '../log/logger.js';
import { UnsupportedCapabilityError } from '../rpc/errors.js';

const log = createLogger('subagent');
const DEFAULT_GATEWAY_SCOPE = 'default';

function normalizeGatewayScope(gatewayId?: string): string {
  const trimmed = (gatewayId || '').trim();
  return trimmed || DEFAULT_GATEWAY_SCOPE;
}

function buildTaskCompositeKey(
  gatewayId: string | undefined,
  parentSessionId: string | undefined,
  subagentId: string,
): string {
  return `${normalizeGatewayScope(gatewayId)}::${parentSessionId || ''}::${subagentId}`;
}

function buildScopedSubagentKey(gatewayId: string | undefined, subagentId: string): string {
  return `${normalizeGatewayScope(gatewayId)}::${subagentId}`;
}

function buildScopedSessionKey(gatewayId: string | undefined, sessionId: string): string {
  return `${normalizeGatewayScope(gatewayId)}::${sessionId}`;
}

function deleteByPrefix<T>(map: Map<string, T>, prefix: string): number {
  let removed = 0;
  for (const key of Array.from(map.keys())) {
    if (key.startsWith(prefix)) {
      map.delete(key);
      removed += 1;
    }
  }
  return removed;
}

function deleteSetByPrefix(set: Set<string>, prefix: string): number {
  let removed = 0;
  for (const key of Array.from(set.values())) {
    if (key.startsWith(prefix)) {
      set.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export interface ISubagentRpcBridge {
  request<TResult = unknown, TParams = unknown>(method: string, params?: TParams): Promise<TResult>;
}

export type SubagentStateListener = (tasks: ReadonlyMap<string, SubagentTaskState>) => void;
export type SubagentTailListener = (entry: SubagentLogEntry) => void;
export type SubagentAliasResolvedListener = (
  oldId: string,
  newId: string,
  parentSessionId: string,
  gatewayId?: string,
) => void;

export type SubagentTranscriptStatus = 'idle' | 'loading' | 'ready' | 'degraded_tail' | 'error';

export interface SubagentTranscriptState {
  status: SubagentTranscriptStatus;
  rows: StoredTranscriptRow[];
  nextCursor: string | null;
  running: boolean;
  available: boolean;
  childSessionId?: string;
  transcriptUnsupported: boolean;
  error?: string;
  isIncrementalError?: boolean;
  updatedAt: number;
}

export interface SubagentInterruptOutcome {
  ok: boolean;
  reason?: 'not_found' | 'already_ended' | 'synthetic_id' | 'rpc_error';
  error?: string;
}

export type SubagentSteerOutcome =
  | { ok: true; status: 'queued' | 'rejected'; text: string }
  | { ok: false; error: string };

export { RingBuffer };

export class SubagentStore {
  private tasks = new Map<string, SubagentTaskState>();
  private tailBuffers = new Map<string, RingBuffer<SubagentLogEntry>>();
  private listeners = new Set<SubagentStateListener>();
  private tailListeners = new Map<string, Set<SubagentTailListener>>();
  private aliasListeners = new Set<SubagentAliasResolvedListener>();
  private activeTailTarget: { gatewayId: string; subagentId: string } | null = null;
  private readonly subagentAliasMap = new Map<string, string>();
  private readonly transcriptStates = new Map<string, SubagentTranscriptState>();
  private readonly transcriptUnsupported = new Set<string>();
  private readonly sessionGenerations = new Map<string, number>();
  private readonly lastListSyncError = new Map<string, string>();
  private readonly seenTailSeqs = new Map<string, Set<number>>();
  private readonly lastTailSnapshotText = new Map<string, string>();
  private readonly pendingInterrupts = new Set<string>();
  private readonly gatewayClearEpochs = new Map<string, number>();
  private clearEpoch = 0;

  constructor(private readonly maxLogCapacity = 1000) {}

  private getGatewayClearEpoch(gatewayId?: string): number {
    return this.gatewayClearEpochs.get(normalizeGatewayScope(gatewayId)) ?? 0;
  }

  private isEpochStale(expectedGlobalEpoch: number, gatewayId?: string, expectedGwEpoch?: number): boolean {
    if (this.clearEpoch !== expectedGlobalEpoch) return true;
    if (expectedGwEpoch !== undefined && this.getGatewayClearEpoch(gatewayId) !== expectedGwEpoch) {
      return true;
    }
    return false;
  }

  private findTaskEntry(
    subagentId: string,
    gatewayId?: string,
    parentSessionId?: string,
  ): { key: string; task: SubagentTaskState; gatewayScope: string } | undefined {
    const searchInScope = (scope: string) => {
      const canonical = this.resolveSubagentId(subagentId, scope);
      if (parentSessionId !== undefined) {
        const exactKey = buildTaskCompositeKey(scope, parentSessionId, canonical);
        const exact = this.tasks.get(exactKey);
        if (exact) return { key: exactKey, task: exact, gatewayScope: scope };
      }
      for (const [key, task] of this.tasks.entries()) {
        if (normalizeGatewayScope(task.gatewayId) === scope && task.subagentId === canonical) {
          return { key, task, gatewayScope: scope };
        }
      }
      return undefined;
    };

    if (gatewayId !== undefined) {
      return searchInScope(normalizeGatewayScope(gatewayId));
    }

    const defaultHit = searchInScope(DEFAULT_GATEWAY_SCOPE);
    if (defaultHit) return defaultHit;

    for (const [key, task] of this.tasks.entries()) {
      const scope = normalizeGatewayScope(task.gatewayId);
      const canonical = this.resolveSubagentId(subagentId, scope);
      if (task.subagentId === canonical) {
        return { key, task, gatewayScope: scope };
      }
    }
    return undefined;
  }

  private resolveGatewayScopeForSubagent(subagentId: string, explicitGatewayId?: string): string {
    if (explicitGatewayId !== undefined) {
      return normalizeGatewayScope(explicitGatewayId);
    }
    const found = this.findTaskEntry(subagentId);
    return found ? found.gatewayScope : DEFAULT_GATEWAY_SCOPE;
  }

  public subscribe(listener: SubagentStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeAliasResolved(listener: SubagentAliasResolvedListener): () => void {
    this.aliasListeners.add(listener);
    return () => {
      this.aliasListeners.delete(listener);
    };
  }

  public subscribeTail(subagentId: string, listener: SubagentTailListener, gatewayId?: string): () => void {
    const gwScope = this.resolveGatewayScopeForSubagent(subagentId, gatewayId);
    const canonicalId = this.resolveSubagentId(subagentId, gwScope);
    const scopedKey = buildScopedSubagentKey(gwScope, canonicalId);
    let set = this.tailListeners.get(scopedKey);
    if (!set) {
      set = new Set();
      this.tailListeners.set(scopedKey, set);
    }
    set.add(listener);

    return () => {
      const currentSet = this.tailListeners.get(scopedKey);
      if (currentSet) {
        currentSet.delete(listener);
        if (currentSet.size === 0) {
          this.tailListeners.delete(scopedKey);
        }
      }
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.tasks);
    }
  }

  public resolveSubagentId(id: string, gatewayId?: string): string {
    const gwScope = normalizeGatewayScope(gatewayId);
    let cur = id;
    const seen = new Set<string>();
    while (!seen.has(cur)) {
      const next = this.subagentAliasMap.get(buildScopedSubagentKey(gwScope, cur));
      if (!next) break;
      seen.add(cur);
      cur = next;
    }
    return cur;
  }

  public getSessionGeneration(sessionId: string, gatewayId?: string): number {
    return this.sessionGenerations.get(buildScopedSessionKey(gatewayId, sessionId)) ?? 0;
  }

  public advanceSessionGeneration(sessionId: string, gatewayId?: string): number {
    const key = buildScopedSessionKey(gatewayId, sessionId);
    const next = (this.sessionGenerations.get(key) ?? 0) + 1;
    this.sessionGenerations.set(key, next);
    return next;
  }

  public getListSyncError(sessionId: string, gatewayId?: string): string | undefined {
    return this.lastListSyncError.get(buildScopedSessionKey(gatewayId, sessionId));
  }

  public getTasksBySession(sessionId: string, gatewayId?: string): SubagentTaskState[] {
    const list: SubagentTaskState[] = [];
    const targetScope = gatewayId !== undefined ? normalizeGatewayScope(gatewayId) : null;
    for (const task of this.tasks.values()) {
      if (task.parentSessionId !== sessionId) continue;
      if (targetScope !== null && normalizeGatewayScope(task.gatewayId) !== targetScope) continue;
      list.push({ ...task });
    }
    return list.sort((a, b) => b.startedAt - a.startedAt);
  }

  public getRunningCount(gatewayId?: string): number {
    let count = 0;
    const targetScope = gatewayId !== undefined ? normalizeGatewayScope(gatewayId) : null;
    for (const task of this.tasks.values()) {
      if (targetScope !== null && normalizeGatewayScope(task.gatewayId) !== targetScope) continue;
      if (task.lifecycleStatus === 'queued' || task.lifecycleStatus === 'running') {
        count++;
      }
    }
    return count;
  }

  public getTask(subagentId: string, gatewayId?: string): SubagentTaskState | undefined {
    const found = this.findTaskEntry(subagentId, gatewayId);
    return found ? { ...found.task } : undefined;
  }

  public getLogs(subagentId: string, gatewayId?: string): SubagentLogEntry[] {
    const gwScope = this.resolveGatewayScopeForSubagent(subagentId, gatewayId);
    const canonical = this.resolveSubagentId(subagentId, gwScope);
    const buffer = this.tailBuffers.get(buildScopedSubagentKey(gwScope, canonical));
    return buffer ? buffer.toArray() : [];
  }

  public getTranscriptState(subagentId: string, gatewayId?: string): SubagentTranscriptState {
    const gwScope = this.resolveGatewayScopeForSubagent(subagentId, gatewayId);
    const canonical = this.resolveSubagentId(subagentId, gwScope);
    const scopedKey = buildScopedSubagentKey(gwScope, canonical);
    const state = this.transcriptStates.get(scopedKey);
    if (!state) {
      return {
        status: 'idle',
        rows: [],
        nextCursor: null,
        running: false,
        available: false,
        transcriptUnsupported: this.transcriptUnsupported.has(scopedKey),
        updatedAt: 0,
      };
    }
    return { ...state, rows: state.rows.slice() };
  }

  public setActiveTailTarget(subagentId: string | null, gatewayId?: string): void {
    if (!subagentId) {
      this.activeTailTarget = null;
      return;
    }
    const gwScope = this.resolveGatewayScopeForSubagent(subagentId, gatewayId);
    this.activeTailTarget = {
      gatewayId: gwScope,
      subagentId: this.resolveSubagentId(subagentId, gwScope),
    };
  }

  public getActiveTailTarget(): string | null {
    return this.activeTailTarget?.subagentId ?? null;
  }

  private migrateSubagentId(
    oldId: string,
    newId: string,
    parentSessionId: string,
    gatewayId?: string,
  ): void {
    if (!oldId || !newId || oldId === newId) return;
    const gwScope = normalizeGatewayScope(gatewayId);
    const oldKey = buildScopedSubagentKey(gwScope, oldId);
    const newKey = buildScopedSubagentKey(gwScope, newId);
    this.subagentAliasMap.set(oldKey, newId);

    const oldBuffer = this.tailBuffers.get(oldKey);
    if (oldBuffer) {
      let targetBuffer = this.tailBuffers.get(newKey);
      if (!targetBuffer) {
        targetBuffer = new RingBuffer<SubagentLogEntry>(this.maxLogCapacity);
        this.tailBuffers.set(newKey, targetBuffer);
      }
      for (const entry of oldBuffer.toArray()) {
        targetBuffer.push(entry);
      }
      this.tailBuffers.delete(oldKey);
    }

    const oldTranscript = this.transcriptStates.get(oldKey);
    if (oldTranscript && !this.transcriptStates.has(newKey)) {
      this.transcriptStates.set(newKey, oldTranscript);
    }
    this.transcriptStates.delete(oldKey);

    if (this.transcriptUnsupported.has(oldKey)) {
      this.transcriptUnsupported.delete(oldKey);
      this.transcriptUnsupported.add(newKey);
    }

    if (this.pendingInterrupts.has(oldKey)) {
      this.pendingInterrupts.delete(oldKey);
      this.pendingInterrupts.add(newKey);
    }

    const oldSeqs = this.seenTailSeqs.get(oldKey);
    if (oldSeqs) {
      let targetSeqs = this.seenTailSeqs.get(newKey);
      if (!targetSeqs) {
        targetSeqs = new Set<number>();
        this.seenTailSeqs.set(newKey, targetSeqs);
      }
      for (const s of oldSeqs) {
        targetSeqs.add(s);
      }
      this.seenTailSeqs.delete(oldKey);
    }
    const oldText = this.lastTailSnapshotText.get(oldKey);
    if (oldText && !this.lastTailSnapshotText.has(newKey)) {
      this.lastTailSnapshotText.set(newKey, oldText);
    }
    this.lastTailSnapshotText.delete(oldKey);

    const oldTailListeners = this.tailListeners.get(oldKey);
    if (oldTailListeners) {
      let targetSet = this.tailListeners.get(newKey);
      if (!targetSet) {
        targetSet = new Set();
        this.tailListeners.set(newKey, targetSet);
      }
      for (const listener of oldTailListeners) {
        targetSet.add(listener);
      }
      this.tailListeners.delete(oldKey);
    }

    if (this.activeTailTarget && this.activeTailTarget.gatewayId === gwScope && this.activeTailTarget.subagentId === oldId) {
      this.activeTailTarget = { gatewayId: gwScope, subagentId: newId };
    }

    const explicitGw = gatewayId && gatewayId !== DEFAULT_GATEWAY_SCOPE ? gatewayId : undefined;
    for (const listener of this.aliasListeners) {
      listener(oldId, newId, parentSessionId, explicitGw);
    }
  }

  private collectGatewayAliasView(gatewayId?: string): Map<string, string> {
    const prefix = `${normalizeGatewayScope(gatewayId)}::`;
    const view = new Map<string, string>();
    for (const [k, v] of this.subagentAliasMap.entries()) {
      if (k.startsWith(prefix)) {
        view.set(k.slice(prefix.length), v);
      }
    }
    return view;
  }

  private mergeSessionRecords(
    sessionId: string,
    incomingRecords: SubagentTaskState[],
    gatewayId?: string,
  ): void {
    const gwScope = normalizeGatewayScope(gatewayId);
    const existingForSession: SubagentTaskState[] = [];
    for (const t of this.tasks.values()) {
      if (normalizeGatewayScope(t.gatewayId) === gwScope && t.parentSessionId === sessionId) {
        existingForSession.push(t);
      }
    }

    const { merged, resolvedAliases } = reconcileSubagentRecords(
      existingForSession,
      incomingRecords,
      this.collectGatewayAliasView(gwScope),
    );

    for (const { oldId, newId } of resolvedAliases) {
      this.tasks.delete(buildTaskCompositeKey(gwScope, sessionId, oldId));
      this.migrateSubagentId(oldId, newId, sessionId, gatewayId ?? gwScope);
    }

    for (const item of merged) {
      const finalItem =
        gatewayId && gatewayId !== DEFAULT_GATEWAY_SCOPE && !item.gatewayId
          ? { ...item, gatewayId }
          : item;
      this.tasks.set(buildTaskCompositeKey(gwScope, sessionId, finalItem.subagentId), finalItem);
    }
    this.notify();
  }

  /**
   * 写入或更新单个子代理记录（通过单调格 `mergeSubagentRecord` 保护终态不可倒退）。
   */
  public upsertTask(taskPatch: Partial<SubagentTaskState> & { subagentId: string }): SubagentTaskState {
    const now = Date.now();
    const gw = taskPatch.gatewayId;
    const gwScope = normalizeGatewayScope(gw);
    const canonicalId = this.resolveSubagentId(taskPatch.subagentId, gwScope);
    const existingEntry = this.findTaskEntry(canonicalId, gw, taskPatch.parentSessionId);
    const existing = existingEntry?.task;
    const effectiveGw = gw ?? existing?.gatewayId;
    const effectiveScope = normalizeGatewayScope(effectiveGw);

    const norm = normalizeStatusToLifecycleAndHint(
      taskPatch.lifecycleStatus ?? taskPatch.status ?? existing?.lifecycleStatus ?? existing?.status ?? 'running',
    );
    const goal =
      taskPatch.goal ?? taskPatch.taskTitle ?? existing?.goal ?? existing?.taskTitle ?? coreT('subagent.runningTask');
    const lastTool = taskPatch.lastTool ?? (taskPatch.phaseHint === 'tool' ? taskPatch.currentActionText : existing?.lastTool);
    const summary = taskPatch.summary ?? taskPatch.resultSummary ?? existing?.summary ?? existing?.resultSummary;
    const parentSessionId = taskPatch.parentSessionId || existing?.parentSessionId || '';

    const incoming: SubagentTaskState = {
      subagentId: canonicalId,
      parentSessionId,
      ...(effectiveGw ? { gatewayId: effectiveGw } : {}),
      goal,
      lifecycleStatus: taskPatch.lifecycleStatus ?? norm.lifecycle,
      phaseHint: taskPatch.phaseHint ?? existing?.phaseHint ?? norm.phaseHint,
      source: taskPatch.source ?? existing?.source ?? 'live_event',
      ...(taskPatch.delegationId ?? existing?.delegationId ? { delegationId: taskPatch.delegationId ?? existing?.delegationId } : {}),
      ...(taskPatch.taskIndex !== undefined ? { taskIndex: taskPatch.taskIndex } : existing?.taskIndex !== undefined ? { taskIndex: existing.taskIndex } : {}),
      ...(taskPatch.toolCallId ?? existing?.toolCallId ? { toolCallId: taskPatch.toolCallId ?? existing?.toolCallId } : {}),
      ...(taskPatch.childSessionId ?? existing?.childSessionId ? { childSessionId: taskPatch.childSessionId ?? existing?.childSessionId } : {}),
      ...(taskPatch.model ?? existing?.model ? { model: taskPatch.model ?? existing?.model } : {}),
      ...(taskPatch.depth !== undefined ? { depth: taskPatch.depth } : existing?.depth !== undefined ? { depth: existing.depth } : {}),
      ...(taskPatch.parentId ?? existing?.parentId ? { parentId: taskPatch.parentId ?? existing?.parentId } : {}),
      toolCount: taskPatch.toolCount ?? existing?.toolCount ?? 0,
      ...(lastTool ? { lastTool } : {}),
      ...(taskPatch.toolNames ?? existing?.toolNames ? { toolNames: taskPatch.toolNames ?? existing?.toolNames } : {}),
      ...(taskPatch.filesRead ?? existing?.filesRead ? { filesRead: taskPatch.filesRead ?? existing?.filesRead } : {}),
      ...(taskPatch.filesWritten ?? existing?.filesWritten ? { filesWritten: taskPatch.filesWritten ?? existing?.filesWritten } : {}),
      ...(taskPatch.tokensInput !== undefined ? { tokensInput: taskPatch.tokensInput } : existing?.tokensInput !== undefined ? { tokensInput: existing.tokensInput } : {}),
      ...(taskPatch.tokensOutput !== undefined ? { tokensOutput: taskPatch.tokensOutput } : existing?.tokensOutput !== undefined ? { tokensOutput: existing.tokensOutput } : {}),
      ...(taskPatch.tokensReasoning !== undefined ? { tokensReasoning: taskPatch.tokensReasoning } : existing?.tokensReasoning !== undefined ? { tokensReasoning: existing.tokensReasoning } : {}),
      ...(typeof taskPatch.acceptingSteer === 'boolean' ? { acceptingSteer: taskPatch.acceptingSteer } : typeof existing?.acceptingSteer === 'boolean' ? { acceptingSteer: existing.acceptingSteer } : {}),
      interruptPending: taskPatch.interruptPending ?? existing?.interruptPending ?? false,
      ...(taskPatch.durationSeconds !== undefined ? { durationSeconds: taskPatch.durationSeconds } : existing?.durationSeconds !== undefined ? { durationSeconds: existing.durationSeconds } : {}),
      ...(summary !== undefined ? { summary, resultSummary: summary } : {}),
      ...(taskPatch.error !== undefined ? { error: taskPatch.error } : existing?.error !== undefined ? { error: existing.error } : {}),
      startedAt: normalizeEpochMs(taskPatch.startedAt) ?? existing?.startedAt ?? now,
      updatedAt: normalizeEpochMs(taskPatch.updatedAt) ?? now,
      ...(normalizeEpochMs(taskPatch.completedAt) ?? existing?.completedAt
        ? { completedAt: normalizeEpochMs(taskPatch.completedAt) ?? existing?.completedAt }
        : {}),
      targetProfile: taskPatch.targetProfile || taskPatch.model || existing?.targetProfile || 'default',
      taskTitle: goal,
      status: taskPatch.status ?? norm.compatStatus,
      progressPercent:
        taskPatch.progressPercent !== undefined
          ? taskPatch.progressPercent
          : existing?.progressPercent ?? defaultProgressForLifecycle(taskPatch.lifecycleStatus ?? norm.lifecycle),
      currentActionText:
        taskPatch.currentActionText ?? existing?.currentActionText ?? lastTool ?? '',
    };

    if (parentSessionId) {
      const orphanKey = buildTaskCompositeKey(effectiveScope, '', canonicalId);
      if (this.tasks.has(orphanKey)) {
        this.tasks.delete(orphanKey);
      }
      this.mergeSessionRecords(parentSessionId, [incoming], effectiveGw);
      return this.tasks.get(buildTaskCompositeKey(effectiveScope, parentSessionId, canonicalId)) ?? incoming;
    }

    const updated = mergeSubagentRecord(existing, incoming);
    this.tasks.set(buildTaskCompositeKey(effectiveScope, '', canonicalId), updated);
    this.notify();
    return updated;
  }

  public applyEventUpdate(update: SubagentUpdateAction & { gatewayId?: string }, gatewayId?: string): SubagentTaskState {
    const effectiveGw = gatewayId ?? update.gatewayId;
    const resolvedId =
      update.subagentId ||
      (update.delegationId
        ? `deleg:${update.delegationId}:${update.taskIndex ?? 0}`
        : `deleg:goal:${normalizeGoalKey(update.goal) || 'unknown'}:${update.taskIndex ?? 0}`);
    const currentText =
      update.toolPreview || update.toolName || update.text || update.summary || update.error || '';
    const updated = this.upsertTask({
      subagentId: resolvedId,
      parentSessionId: update.sessionId,
      ...(effectiveGw ? { gatewayId: effectiveGw } : {}),
      ...(update.delegationId ? { delegationId: update.delegationId } : {}),
      ...(update.taskIndex !== undefined ? { taskIndex: update.taskIndex } : {}),
      ...(update.childSessionId ? { childSessionId: update.childSessionId } : {}),
      ...(update.goal ? { goal: update.goal, taskTitle: update.goal } : {}),
      ...(update.lifecycleStatus ? { lifecycleStatus: update.lifecycleStatus, status: update.lifecycleStatus } : {}),
      ...(update.phaseHint ? { phaseHint: update.phaseHint } : {}),
      source: 'live_event',
      ...(update.model ? { model: update.model, targetProfile: update.model } : {}),
      ...(update.depth !== undefined ? { depth: update.depth } : {}),
      ...(update.parentId ? { parentId: update.parentId } : {}),
      ...(update.toolCount !== undefined ? { toolCount: update.toolCount } : {}),
      ...(update.toolName ? { lastTool: update.toolName, toolNames: [update.toolName] } : {}),
      ...(update.filesRead ? { filesRead: update.filesRead } : {}),
      ...(update.filesWritten ? { filesWritten: update.filesWritten } : {}),
      ...(update.tokensInput !== undefined ? { tokensInput: update.tokensInput } : {}),
      ...(update.tokensOutput !== undefined ? { tokensOutput: update.tokensOutput } : {}),
      ...(update.tokensReasoning !== undefined ? { tokensReasoning: update.tokensReasoning } : {}),
      ...(typeof update.acceptingSteer === 'boolean' ? { acceptingSteer: update.acceptingSteer } : {}),
      ...(update.durationSeconds !== undefined ? { durationSeconds: update.durationSeconds } : {}),
      ...(update.summary ? { summary: update.summary, resultSummary: update.summary } : {}),
      ...(update.error ? { error: update.error } : {}),
      ...(currentText ? { currentActionText: currentText } : {}),
      ...(update.lifecycleStatus && isTerminalLifecycleStatus(update.lifecycleStatus)
        ? { completedAt: update.timestamp }
        : {}),
      updatedAt: update.timestamp,
    });

    if (update.outputTail && update.outputTail.length > 0) {
      for (const row of update.outputTail) {
        this.appendLog(
          updated.subagentId,
          {
            seq: Date.now(),
            timestamp: update.timestamp,
            kind: row.is_error ? 'stderr' : 'tool_call',
            text: `${row.tool}: ${row.preview}`,
          },
          effectiveGw,
        );
      }
    }
    return updated;
  }

  public reconcileFromMessages(
    sessionId: string,
    messages: readonly DelegationScanMessageInput[],
    gatewayId?: string,
  ): SubagentTaskState[] {
    const records = extractDelegationsFromMessages(messages, sessionId).map((rec) =>
      gatewayId ? { ...rec, gatewayId } : rec,
    );
    if (records.length > 0) {
      this.mergeSessionRecords(sessionId, records, gatewayId);
    }
    return this.getTasksBySession(sessionId, gatewayId);
  }

  public reconcileFromSpawnTree(
    sessionId: string,
    loadedSubagents: ReadonlyArray<Record<string, unknown>>,
    gatewayId?: string,
  ): SubagentTaskState[] {
    if (!sessionId || !Array.isArray(loadedSubagents) || loadedSubagents.length === 0) {
      return this.getTasksBySession(sessionId, gatewayId);
    }
    const records: SubagentTaskState[] = [];
    for (const raw of loadedSubagents) {
      const id = typeof raw.subagent_id === 'string' && raw.subagent_id ? raw.subagent_id : '';
      const delegId = typeof raw.delegation_id === 'string' && raw.delegation_id ? raw.delegation_id : undefined;
      const taskIdx = typeof raw.task_index === 'number' ? raw.task_index : undefined;
      const goal = typeof raw.goal === 'string' ? raw.goal : typeof raw.title === 'string' ? raw.title : coreT('subagent.genericTask');
      const subagentId = id || (delegId ? `deleg:${delegId}:${taskIdx ?? normalizeGoalKey(goal)}` : '');
      if (!subagentId) continue;

      const norm = normalizeStatusToLifecycleAndHint(typeof raw.status === 'string' ? raw.status : 'completed');
      const startedAt = normalizeEpochMs(raw.started_at) ?? Date.now();
      const updatedAt = normalizeEpochMs(raw.updated_at) ?? normalizeEpochMs(raw.completed_at) ?? startedAt;
      const completedAt = normalizeEpochMs(raw.completed_at);

      records.push({
        subagentId,
        parentSessionId: sessionId,
        ...(gatewayId ? { gatewayId } : {}),
        goal,
        lifecycleStatus: norm.lifecycle,
        phaseHint: norm.phaseHint,
        source: 'spawn_tree',
        ...(delegId ? { delegationId: delegId } : {}),
        ...(taskIdx !== undefined ? { taskIndex: taskIdx } : {}),
        ...(typeof raw.child_session_id === 'string' ? { childSessionId: raw.child_session_id } : {}),
        ...(typeof raw.model === 'string' ? { model: raw.model } : {}),
        ...(typeof raw.depth === 'number' ? { depth: raw.depth } : {}),
        ...(typeof raw.parent_id === 'string' ? { parentId: raw.parent_id } : {}),
        toolCount: typeof raw.tool_count === 'number' ? raw.tool_count : 0,
        ...(typeof raw.last_tool === 'string' ? { lastTool: raw.last_tool } : {}),
        ...(Array.isArray(raw.files_read) ? { filesRead: raw.files_read.filter((x: unknown): x is string => typeof x === 'string') } : {}),
        ...(Array.isArray(raw.files_written) ? { filesWritten: raw.files_written.filter((x: unknown): x is string => typeof x === 'string') } : {}),
        ...(typeof raw.summary === 'string' ? { summary: raw.summary, resultSummary: raw.summary } : {}),
        ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
        startedAt,
        updatedAt,
        ...(completedAt !== undefined ? { completedAt } : isTerminalLifecycleStatus(norm.lifecycle) ? { completedAt: updatedAt } : {}),
        targetProfile: (typeof raw.model === 'string' && raw.model) || 'subagent',
        taskTitle: goal,
        status: norm.compatStatus,
        progressPercent: defaultProgressForLifecycle(norm.lifecycle),
        currentActionText: (typeof raw.summary === 'string' && raw.summary) || (typeof raw.last_tool === 'string' ? raw.last_tool : ''),
      });
    }

    if (records.length > 0) {
      this.mergeSessionRecords(sessionId, records, gatewayId);
    }
    return this.getTasksBySession(sessionId, gatewayId);
  }

  public appendLog(subagentId: string, entry: SubagentLogEntry, gatewayId?: string): void {
    const gwScope = this.resolveGatewayScopeForSubagent(subagentId, gatewayId);
    const canonical = this.resolveSubagentId(subagentId, gwScope);
    const scopedKey = buildScopedSubagentKey(gwScope, canonical);
    let buffer = this.tailBuffers.get(scopedKey);
    if (!buffer) {
      buffer = new RingBuffer<SubagentLogEntry>(this.maxLogCapacity);
      this.tailBuffers.set(scopedKey, buffer);
    }
    buffer.push(entry);

    const listeners = this.tailListeners.get(scopedKey);
    if (listeners) {
      for (const listener of listeners) {
        listener(entry);
      }
    }
  }

  public async spawnSubagent(
    params: SubagentSpawnParams,
    bridge: ISubagentRpcBridge,
  ): Promise<SubagentTaskState> {
    void bridge;
    log.error('subagent.spawn is not an RPC on this gateway', {
      parentSessionId: params.parent_session_id,
      targetProfile: params.target_profile,
      hint: '子代理由 Agent 通过 delegate_task 工具派生，客户端仅有 list/steer/interrupt/tail',
    });
    throw new UnsupportedCapabilityError(
      'subagent.spawn',
      coreT('subagent.spawnUnsupported'),
    );
  }

  /**
   * 向运行中的子代理发送干预纠偏指令 (subagent.steer)
   */
  public async steerSubagent(
    subagentId: string,
    instruction: string,
    bridge: ISubagentRpcBridge,
    options?: { sessionId?: string; profile?: string; gatewayId?: string },
  ): Promise<SubagentSteerOutcome> {
    const found = this.findTaskEntry(subagentId, options?.gatewayId);
    const gwScope = options?.gatewayId ? normalizeGatewayScope(options.gatewayId) : found?.gatewayScope ?? DEFAULT_GATEWAY_SCOPE;
    const expectedEpoch = this.clearEpoch;
    const expectedGwEpoch = this.getGatewayClearEpoch(gwScope);
    const canonical = this.resolveSubagentId(subagentId, gwScope);
    if (isSyntheticSubagentId(canonical)) {
      return { ok: false, error: `Subagent ID not yet assigned: ${canonical}` };
    }
    const task = found?.task;
    if (!task) {
      return { ok: false, error: `Subagent task not found: ${subagentId}` };
    }
    if (isTerminalLifecycleStatus(task.lifecycleStatus)) {
      return { ok: false, error: `Subagent task already ended: ${canonical}` };
    }
    const sessionId = options?.sessionId || task.parentSessionId;
    if (!sessionId) {
      return { ok: false, error: `Subagent session not found: ${subagentId}` };
    }

    this.appendLog(
      canonical,
      {
        seq: Date.now(),
        timestamp: Date.now(),
        kind: 'status_change',
        text: coreT('subagent.userSteerLine', { instruction }),
      },
      gwScope,
    );

    try {
      const res = await bridge.request<SubagentSteerResult, SubagentSteerParams>('subagent.steer', {
        subagent_id: canonical,
        session_id: sessionId,
        ...(options?.profile ? { profile: options.profile } : {}),
        text: instruction,
      });

      if (this.isEpochStale(expectedEpoch, gwScope, expectedGwEpoch)) {
        return { ok: false, error: 'Subagent store cleared' };
      }

      const status: 'queued' | 'rejected' =
        res.status === 'rejected'
          ? 'rejected'
          : res.accepted || res.status === 'queued'
          ? 'queued'
          : 'rejected';
      const echoedText = typeof res.text === 'string' && res.text ? res.text : instruction;

      if (status === 'queued' && this.findTaskEntry(canonical, gwScope)) {
        this.upsertTask({
          subagentId: canonical,
          ...(task.gatewayId || options?.gatewayId ? { gatewayId: task.gatewayId ?? options?.gatewayId } : {}),
          currentActionText: coreT('subagent.steerSent', { text: echoedText.slice(0, 30) }),
        });
      }

      return { ok: true, status, text: echoedText };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      if (this.isEpochStale(expectedEpoch, gwScope, expectedGwEpoch)) {
        return { ok: false, error: errorMsg };
      }
      this.appendLog(
        canonical,
        {
          seq: Date.now(),
          timestamp: Date.now(),
          kind: 'stderr',
          text: coreT('subagent.steerFailed', { error: errorMsg }),
        },
        gwScope,
      );
      return { ok: false, error: errorMsg };
    }
  }

  /**
   * 中断终止正在执行的子代理 (subagent.interrupt)
   */
  public async interruptSubagent(
    subagentId: string,
    bridge: ISubagentRpcBridge,
    options?: { sessionId?: string; profile?: string; gatewayId?: string },
  ): Promise<SubagentInterruptOutcome> {
    const foundEntry = this.findTaskEntry(subagentId, options?.gatewayId);
    const gwScope = options?.gatewayId ? normalizeGatewayScope(options.gatewayId) : foundEntry?.gatewayScope ?? DEFAULT_GATEWAY_SCOPE;
    const expectedEpoch = this.clearEpoch;
    const expectedGwEpoch = this.getGatewayClearEpoch(gwScope);
    const canonical = this.resolveSubagentId(subagentId, gwScope);
    if (isSyntheticSubagentId(canonical)) {
      return { ok: false, reason: 'synthetic_id' };
    }
    const task = foundEntry?.task;
    const sessionId = options?.sessionId || task?.parentSessionId;
    if (!task || !sessionId || !foundEntry) {
      return { ok: false, reason: 'not_found' };
    }
    if (isTerminalLifecycleStatus(task.lifecycleStatus)) {
      return { ok: false, reason: 'already_ended' };
    }

    const scopedKey = buildScopedSubagentKey(gwScope, canonical);
    this.pendingInterrupts.add(scopedKey);
    this.tasks.set(foundEntry.key, { ...task, interruptPending: true, updatedAt: Date.now() });
    this.notify();

    try {
      const res = await bridge.request<SubagentInterruptResult, SubagentInterruptParams>('subagent.interrupt', {
        subagent_id: canonical,
        session_id: sessionId,
        ...(options?.profile ? { profile: options.profile } : {}),
      });

      if (this.isEpochStale(expectedEpoch, gwScope, expectedGwEpoch)) {
        return { ok: false, reason: 'not_found' };
      }

      const found = typeof res?.found === 'boolean' ? res.found : Boolean(res?.interrupted);
      if (found) {
        this.pendingInterrupts.delete(scopedKey);
        const now = Date.now();
        this.upsertTask({
          subagentId: canonical,
          ...(task.gatewayId || options?.gatewayId ? { gatewayId: task.gatewayId ?? options?.gatewayId } : {}),
          lifecycleStatus: 'interrupted',
          status: 'interrupted',
          phaseHint: 'idle',
          interruptPending: false,
          completedAt: now,
          currentActionText: coreT('subagent.userInterrupted'),
          updatedAt: now,
        });
        return { ok: true };
      }

      this.pendingInterrupts.delete(scopedKey);
      const currentEntry = this.findTaskEntry(canonical, gwScope, task.parentSessionId);
      if (currentEntry) {
        this.tasks.set(currentEntry.key, { ...currentEntry.task, interruptPending: false, updatedAt: Date.now() });
        this.notify();
      }
      void this.syncSessionSubagents(sessionId, bridge, {
        ...options,
        gatewayId: task.gatewayId ?? options?.gatewayId,
        storedSessionId: task.parentSessionId,
      });
      return { ok: false, reason: 'not_found' };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (this.isEpochStale(expectedEpoch, gwScope, expectedGwEpoch)) {
        return { ok: false, reason: 'rpc_error', error: errMsg };
      }
      this.pendingInterrupts.delete(scopedKey);
      const currentEntry = this.findTaskEntry(canonical, gwScope, task.parentSessionId);
      if (currentEntry) {
        this.tasks.set(currentEntry.key, { ...currentEntry.task, interruptPending: false, updatedAt: Date.now() });
        this.notify();
      }
      this.appendLog(
        canonical,
        {
          seq: Date.now(),
          timestamp: Date.now(),
          kind: 'stderr',
          text: coreT('subagent.interruptFailed', { error: errMsg }),
        },
        gwScope,
      );
      return { ok: false, reason: 'rpc_error', error: errMsg };
    }
  }

  /**
   * 同步列表失败处理（INV-SUBAGENT-07）：保留既有已观察子任务，不致空。
   */
  public applyListSyncError(sessionId: string, errorMessage: string, gatewayId?: string): void {
    if (!sessionId) return;
    this.lastListSyncError.set(buildScopedSessionKey(gatewayId, sessionId), errorMessage || 'subagent.list failed');
    this.notify();
  }

  /**
   * 从网关拉取并同步指定会话的子代理列表（受 `sessionGeneration` 代际围栏保护，INV-SUBAGENT-01）
   */
  public async syncSessionSubagents(
    sessionId: string,
    bridge: ISubagentRpcBridge,
    options?: { storedSessionId?: string; profile?: string; expectedGeneration?: number; gatewayId?: string },
  ): Promise<void> {
    if (!sessionId) return;
    const storedSessionId = options?.storedSessionId || sessionId;
    const gwScope = normalizeGatewayScope(options?.gatewayId);
    const expectedEpoch = this.clearEpoch;
    const expectedGwEpoch = this.getGatewayClearEpoch(gwScope);
    const expectedGen = options?.expectedGeneration ?? this.getSessionGeneration(storedSessionId, gwScope);

    try {
      const params: { session_id: string; profile?: string } = { session_id: sessionId };
      if (options?.profile) params.profile = options.profile;
      const res = await bridge.request<SubagentListResult>('subagent.list', params);

      if (
        this.isEpochStale(expectedEpoch, gwScope, expectedGwEpoch) ||
        this.getSessionGeneration(storedSessionId, gwScope) !== expectedGen
      ) {
        return;
      }

      this.lastListSyncError.delete(buildScopedSessionKey(gwScope, storedSessionId));
      const batch: SubagentTaskState[] = [];
      const now = Date.now();

      if (res && Array.isArray(res.subagents)) {
        for (const item of res.subagents) {
          const snap = item as SubagentSnapshot & {
            parent_session_id?: string;
            task_index?: number;
            profile?: string;
            title?: string;
            progress?: number;
            current_action?: string;
            updated_at?: number;
          };
          const norm = normalizeStatusToLifecycleAndHint(snap.status ?? 'running');
          const goal = snap.goal || snap.title || coreT('subagent.genericTask');
          const startedAt = normalizeEpochMs(snap.started_at) ?? now;
          const updatedAt = normalizeEpochMs(snap.updated_at) ?? now;
          const parentSessionId =
            !snap.parent_session_id || snap.parent_session_id === sessionId
              ? storedSessionId
              : snap.parent_session_id;
          batch.push({
            subagentId: snap.subagent_id,
            parentSessionId,
            ...(options?.gatewayId ? { gatewayId: options.gatewayId } : {}),
            goal,
            lifecycleStatus: norm.lifecycle,
            phaseHint: norm.phaseHint,
            source: 'subagent_list',
            ...(snap.delegation_id ? { delegationId: snap.delegation_id } : {}),
            ...(typeof snap.task_index === 'number' ? { taskIndex: snap.task_index } : {}),
            ...(snap.child_session_id ? { childSessionId: snap.child_session_id } : {}),
            ...(snap.model ? { model: snap.model } : {}),
            ...(typeof snap.depth === 'number' ? { depth: snap.depth } : {}),
            ...(snap.parent_id ? { parentId: snap.parent_id } : {}),
            toolCount: typeof snap.tool_count === 'number' ? snap.tool_count : 0,
            ...(snap.last_tool ? { lastTool: snap.last_tool, toolNames: [snap.last_tool] } : {}),
            ...(typeof snap.accepting_steer === 'boolean' ? { acceptingSteer: snap.accepting_steer } : {}),
            startedAt,
            updatedAt,
            ...(isTerminalLifecycleStatus(norm.lifecycle) ? { completedAt: updatedAt } : {}),
            targetProfile: snap.profile || snap.model || 'default',
            taskTitle: goal,
            status: norm.compatStatus,
            progressPercent: typeof snap.progress === 'number' ? snap.progress : defaultProgressForLifecycle(norm.lifecycle),
            currentActionText: snap.current_action || snap.last_tool || '',
          });
        }
      }

      if (res && Array.isArray(res.delegations)) {
        for (const failed of res.delegations as FailedDelegation[]) {
          const synthId = `deleg:${failed.delegation_id}:${failed.task_index ?? normalizeGoalKey(failed.goal)}`;
          const norm = normalizeStatusToLifecycleAndHint(failed.status || 'failed');
          const startedAt = normalizeEpochMs(failed.dispatched_at) ?? now;
          const completedAt = normalizeEpochMs(failed.completed_at) ?? startedAt;
          batch.push({
            subagentId: synthId,
            parentSessionId: storedSessionId,
            ...(options?.gatewayId ? { gatewayId: options.gatewayId } : {}),
            goal: failed.goal || coreT('subagent.taskFailed'),
            lifecycleStatus: norm.lifecycle === 'running' || norm.lifecycle === 'queued' ? 'failed' : norm.lifecycle,
            phaseHint: 'idle',
            source: 'subagent_list',
            delegationId: failed.delegation_id,
            ...(typeof failed.task_index === 'number' ? { taskIndex: failed.task_index } : {}),
            toolCount: 0,
            ...(failed.error ? { error: failed.error } : {}),
            startedAt,
            updatedAt: completedAt,
            completedAt,
            targetProfile: 'subagent',
            taskTitle: failed.goal || coreT('subagent.taskFailed'),
            status: 'failed',
            progressPercent: 100,
            currentActionText: failed.error || '',
          });
        }
      }

      if (batch.length > 0) {
        this.mergeSessionRecords(storedSessionId, batch, options?.gatewayId);
      }
    } catch (err) {
      if (
        this.isEpochStale(expectedEpoch, gwScope, expectedGwEpoch) ||
        this.getSessionGeneration(storedSessionId, gwScope) !== expectedGen
      ) {
        return;
      }
      this.applyListSyncError(storedSessionId, err instanceof Error ? err.message : String(err), options?.gatewayId);
      log.debug('subagent.list sync failed (keeping cached tasks)', err);
    }
  }

  /**
   * 穿透加载子代理对话流（`session.transcript` 20 页游标排空 + `-32601` 降级与自愈升级）
   */
  public async loadSubagentTranscript(options: {
    subagentId: string;
    storedSessionId: string;
    liveSessionId?: string | null;
    profile?: string;
    gatewayId?: string;
    bridge: ISubagentRpcBridge;
    childSessionId?: string;
    fetchChildMessages?: (childSessionId: string, profile?: string) => Promise<StoredTranscriptRow[] | null>;
    fetchTranscriptLogText?: (logPath: string, profile?: string) => Promise<string | null>;
    maxPages?: number;
  }): Promise<SubagentTranscriptState> {
    const found = this.findTaskEntry(options.subagentId, options.gatewayId);
    const gwScope = options.gatewayId ? normalizeGatewayScope(options.gatewayId) : found?.gatewayScope ?? DEFAULT_GATEWAY_SCOPE;
    const canonicalId = this.resolveSubagentId(options.subagentId, gwScope);
    const scopedKey = buildScopedSubagentKey(gwScope, canonicalId);
    const task = found?.task;
    const parentSessionId = task?.parentSessionId || options.storedSessionId;
    const expectedEpoch = this.clearEpoch;
    const expectedGwEpoch = this.getGatewayClearEpoch(gwScope);
    const expectedGen = this.getSessionGeneration(parentSessionId, gwScope);
    const isStale = (): boolean =>
      this.isEpochStale(expectedEpoch, gwScope, expectedGwEpoch) ||
      this.getSessionGeneration(parentSessionId, gwScope) !== expectedGen;

    return executeSubagentTranscriptLoad({
      canonicalId,
      scopedKey,
      gwScope,
      task,
      options,
      transcriptStates: this.transcriptStates,
      transcriptUnsupported: this.transcriptUnsupported,
      isStale,
      getTranscriptState: () => this.getTranscriptState(canonicalId, gwScope),
      loadTail: async () => {
        if (options.liveSessionId) {
          await this.loadSubagentTail(canonicalId, options.bridge, 100, {
            sessionId: options.liveSessionId,
            profile: options.profile,
            gatewayId: gwScope,
          });
        }
      },
      onChildSessionId: (childSessionId) => {
        this.upsertTask({
          subagentId: canonicalId,
          ...(task?.gatewayId || options.gatewayId ? { gatewayId: task?.gatewayId ?? options.gatewayId } : {}),
          childSessionId,
        });
      },
      notify: () => this.notify(),
    });
  }

  /**
   * 穿透加载子代理的历史日志 (subagent.tail)
   */
  public async loadSubagentTail(
    subagentId: string,
    bridge: ISubagentRpcBridge,
    limit = 100,
    options?: { sessionId?: string; profile?: string; gatewayId?: string },
  ): Promise<SubagentLogEntry[]> {
    const found = this.findTaskEntry(subagentId, options?.gatewayId);
    const gwScope = options?.gatewayId ? normalizeGatewayScope(options.gatewayId) : found?.gatewayScope ?? DEFAULT_GATEWAY_SCOPE;
    const canonical = this.resolveSubagentId(subagentId, gwScope);
    const scopedKey = buildScopedSubagentKey(gwScope, canonical);
    const task = found?.task;
    const expectedEpoch = this.clearEpoch;
    const expectedGwEpoch = this.getGatewayClearEpoch(gwScope);
    const parentSessionId = task?.parentSessionId;
    const expectedGen = parentSessionId ? this.getSessionGeneration(parentSessionId, gwScope) : undefined;
    try {
      const res = await bridge.request<SubagentTailResult>('subagent.tail', {
        subagent_id: canonical,
        session_id: options?.sessionId || task?.parentSessionId,
        ...(options?.profile ? { profile: options.profile } : {}),
      });
      if (
        this.isEpochStale(expectedEpoch, gwScope, expectedGwEpoch) ||
        (parentSessionId && this.getSessionGeneration(parentSessionId, gwScope) !== expectedGen)
      ) {
        return this.getLogs(canonical, gwScope);
      }
      if (res && Array.isArray(res.entries)) {
        let seen = this.seenTailSeqs.get(scopedKey);
        if (!seen) {
          seen = new Set(this.getLogs(canonical, gwScope).map((e) => e.seq));
          this.seenTailSeqs.set(scopedKey, seen);
        }
        for (const entry of res.entries) {
          if (seen.has(entry.seq)) continue;
          seen.add(entry.seq);
          this.appendLog(canonical, entry, gwScope);
        }
      } else if (res && typeof res.text === 'string' && res.text) {
        const prevText = this.lastTailSnapshotText.get(scopedKey);
        if (res.text !== prevText) {
          const delta =
            prevText && res.text.startsWith(prevText)
              ? res.text.slice(prevText.length).trim()
              : res.text;
          this.lastTailSnapshotText.set(scopedKey, res.text);
          if (delta) {
            this.appendLog(
              canonical,
              {
                seq: Date.now(),
                timestamp: Date.now(),
                kind: 'stdout',
                text: delta,
              },
              gwScope,
            );
          }
        }
      }
    } catch (err) {
      log.warn('subagent.tail failed', { subagentId: canonical, limit, err });
    }
    return this.getLogs(canonical, gwScope);
  }

  public clearSession(sessionId: string, gatewayId?: string): void {
    const targetScope = gatewayId !== undefined ? normalizeGatewayScope(gatewayId) : null;
    const touchedScopes = new Set<string>();
    if (targetScope !== null) {
      touchedScopes.add(targetScope);
    } else {
      touchedScopes.add(DEFAULT_GATEWAY_SCOPE);
      for (const task of this.tasks.values()) {
        if (task.parentSessionId === sessionId) {
          touchedScopes.add(normalizeGatewayScope(task.gatewayId));
        }
      }
    }
    for (const scope of touchedScopes) {
      this.advanceSessionGeneration(sessionId, scope);
      this.lastListSyncError.delete(buildScopedSessionKey(scope, sessionId));
    }

    const entriesToDelete: Array<{ key: string; id: string; scope: string }> = [];
    for (const [key, task] of this.tasks.entries()) {
      if (task.parentSessionId !== sessionId) continue;
      const scope = normalizeGatewayScope(task.gatewayId);
      if (targetScope !== null && scope !== targetScope) continue;
      entriesToDelete.push({ key, id: task.subagentId, scope });
    }
    for (const { key, id, scope } of entriesToDelete) {
      const scopedKey = buildScopedSubagentKey(scope, id);
      this.tasks.delete(key);
      this.tailBuffers.delete(scopedKey);
      this.tailListeners.delete(scopedKey);
      this.transcriptStates.delete(scopedKey);
      this.transcriptUnsupported.delete(scopedKey);
      this.seenTailSeqs.delete(scopedKey);
      this.lastTailSnapshotText.delete(scopedKey);
      this.pendingInterrupts.delete(scopedKey);
      if (this.activeTailTarget && this.activeTailTarget.gatewayId === scope && this.activeTailTarget.subagentId === id) {
        this.activeTailTarget = null;
      }
    }
    for (const scope of touchedScopes) {
      const scopePrefix = `${scope}::`;
      const deletedIds = new Set(entriesToDelete.filter((e) => e.scope === scope).map((e) => e.id));
      for (const [aliasKey, canonical] of Array.from(this.subagentAliasMap.entries())) {
        if (!aliasKey.startsWith(scopePrefix)) continue;
        const rawAlias = aliasKey.slice(scopePrefix.length);
        if (deletedIds.has(canonical) || deletedIds.has(rawAlias)) {
          this.subagentAliasMap.delete(aliasKey);
        }
      }
    }
    if (entriesToDelete.length > 0) {
      this.notify();
    }
  }

  /**
   * 仅清空指定网关实例的子 Agent 缓存与伴生容器（单网关断线专用，不得影响其他在线网关）。
   */
  public clearGateway(gatewayId: string): void {
    const scope = normalizeGatewayScope(gatewayId);
    const prefix = `${scope}::`;
    this.gatewayClearEpochs.set(scope, this.getGatewayClearEpoch(scope) + 1);

    const sessionsToBump = new Set<string>();
    for (const key of this.sessionGenerations.keys()) {
      if (key.startsWith(prefix)) {
        sessionsToBump.add(key.slice(prefix.length));
      }
    }
    for (const task of this.tasks.values()) {
      if (normalizeGatewayScope(task.gatewayId) === scope && task.parentSessionId) {
        sessionsToBump.add(task.parentSessionId);
      }
    }
    for (const sid of sessionsToBump) {
      this.advanceSessionGeneration(sid, scope);
    }

    let removedCount = 0;
    removedCount += deleteByPrefix(this.tasks, prefix);
    removedCount += deleteByPrefix(this.tailBuffers, prefix);
    removedCount += deleteByPrefix(this.tailListeners, prefix);
    removedCount += deleteByPrefix(this.transcriptStates, prefix);
    removedCount += deleteSetByPrefix(this.transcriptUnsupported, prefix);
    removedCount += deleteByPrefix(this.seenTailSeqs, prefix);
    removedCount += deleteByPrefix(this.lastTailSnapshotText, prefix);
    removedCount += deleteByPrefix(this.subagentAliasMap, prefix);
    removedCount += deleteSetByPrefix(this.pendingInterrupts, prefix);
    removedCount += deleteByPrefix(this.lastListSyncError, prefix);

    if (this.activeTailTarget?.gatewayId === scope) {
      this.activeTailTarget = null;
      removedCount += 1;
    }

    if (removedCount > 0) {
      this.notify();
    }
  }

  /** 清空全部会话子 Agent 缓存（全局重置/测试使用；单网关断线请调用 `clearGateway`） */
  public clearAll(): void {
    this.clearEpoch += 1;
    for (const [gw, epoch] of Array.from(this.gatewayClearEpochs.entries())) {
      this.gatewayClearEpochs.set(gw, epoch + 1);
    }
    const sessionsToBump: Array<{ scope: string; sid: string }> = [];
    for (const key of this.sessionGenerations.keys()) {
      const idx = key.indexOf('::');
      if (idx >= 0) {
        sessionsToBump.push({ scope: key.slice(0, idx), sid: key.slice(idx + 2) });
      }
    }
    for (const task of this.tasks.values()) {
      if (task.parentSessionId) {
        sessionsToBump.push({ scope: normalizeGatewayScope(task.gatewayId), sid: task.parentSessionId });
      }
    }
    for (const { scope, sid } of sessionsToBump) {
      this.advanceSessionGeneration(sid, scope);
    }

    const hadState =
      this.tasks.size > 0 ||
      this.lastListSyncError.size > 0 ||
      this.pendingInterrupts.size > 0 ||
      this.activeTailTarget !== null;

    this.tasks.clear();
    this.tailBuffers.clear();
    this.tailListeners.clear();
    this.transcriptStates.clear();
    this.transcriptUnsupported.clear();
    this.seenTailSeqs.clear();
    this.lastTailSnapshotText.clear();
    this.subagentAliasMap.clear();
    this.pendingInterrupts.clear();
    this.lastListSyncError.clear();
    this.activeTailTarget = null;

    if (hadState) {
      this.notify();
    }
  }
}

export type { SessionLiveInfo };
