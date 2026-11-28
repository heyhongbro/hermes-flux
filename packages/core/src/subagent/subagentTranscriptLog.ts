/**
 * Subagent Live Transcript Log Parser & Terminal Summary Rows Helper
 * (packages/core/src/subagent/subagentTranscriptLog.ts)
 */

import type { StoredTranscriptResult, StoredTranscriptRow, SubagentTaskState } from '../rpc/types.js';
import { isSyntheticSubagentId, isTerminalLifecycleStatus } from './subagentDelegationScan.js';
import type { ISubagentRpcBridge, SubagentTranscriptState } from './subagentStore.js';
import { createLogger } from '../log/logger.js';

const log = createLogger('subagent');

interface ParsedTranscriptToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  output?: string;
  status: 'completed' | 'failed';
}

const LOG_ENTRY_LINE_RE = /^(\d{2}:\d{2}:\d{2})\s+([a-z_]+)\s*\|\s?(.*)$/i;
const LOG_STARTED_DATE_RE = /^started:\s*(\d{4}-\d{2}-\d{2})\b/m;
const LOG_TOOL_CALL_RE = /^->\s*([^\s(]+)(?:\(([\s\S]*)\))?$/;
const LOG_TOOL_RESULT_RE = /^([^\s]+)\s+(ok|err(?:or)?|failed)\b[^:]*:\s*([\s\S]*)$/i;
const LOG_TRUNCATION_MARKER_RE = /…\(\+\d+\s+chars\)$/;

function parseLogEntryEpochSeconds(datePrefix: string, clock: string): number | undefined {
  if (!datePrefix || !clock) return undefined;
  const ms = Date.parse(`${datePrefix}T${clock}Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

/**
 * 将网关持久化子 Agent 日志 (`/opt/data/cache/delegation/live/<delegationId>/task-N.log`)
 * 解析为与 `session.transcript` 同构的 `StoredTranscriptRow[]`，供子 Agent 详情页复用 `parseTranscriptRows` 渲染。
 */
export function parseLiveTranscriptLogRows(logText: string, taskSummary?: string): StoredTranscriptRow[] {
  if (!logText || typeof logText !== 'string') return [];
  const startedDate = LOG_STARTED_DATE_RE.exec(logText)?.[1] || '';
  const lines = logText.split(/\r?\n/);
  const sepIdx = lines.findIndex((line) => /^={10,}$/.test(line.trim()));
  const bodyLines = sepIdx >= 0 ? lines.slice(sepIdx + 1) : lines;

  const rawEntries: Array<{ clock: string; kind: string; text: string }> = [];
  for (const line of bodyLines) {
    const match = LOG_ENTRY_LINE_RE.exec(line);
    if (match) {
      rawEntries.push({
        clock: match[1],
        kind: match[2].toLowerCase(),
        text: match[3] ?? '',
      });
    } else if (rawEntries.length > 0) {
      rawEntries[rawEntries.length - 1].text += `\n${line}`;
    }
  }

  const rows: StoredTranscriptRow[] = [];
  let rowId = 1;
  let toolSeq = 1;
  let pendingThought = '';
  type AssistantAcc = {
    row: StoredTranscriptRow;
    tools: ParsedTranscriptToolCall[];
    lastTextTruncated: boolean;
  };
  let activeAssistant: AssistantAcc | null = null;

  const peekAssistant = (): AssistantAcc | null => activeAssistant;

  const flushAssistant = (): void => {
    const target = activeAssistant;
    if (!target) return;
    if (target.tools.length > 0) {
      target.row.tool_calls = target.tools;
    }
    if (
      (typeof target.row.content === 'string' && target.row.content.trim()) ||
      (typeof target.row.reasoning === 'string' && target.row.reasoning.trim()) ||
      target.tools.length > 0
    ) {
      rows.push(target.row);
    }
    activeAssistant = null;
  };

  const ensureAssistant = (ts?: number): AssistantAcc => {
    if (!activeAssistant) {
      activeAssistant = {
        row: {
          row_id: rowId++,
          role: 'assistant',
          row_kind: 'message',
          content: '',
          ...(ts !== undefined ? { timestamp: ts } : {}),
          ...(pendingThought ? { reasoning: pendingThought } : {}),
        },
        tools: [],
        lastTextTruncated: false,
      };
      pendingThought = '';
    } else if (pendingThought) {
      activeAssistant.row.reasoning = activeAssistant.row.reasoning
        ? `${activeAssistant.row.reasoning}\n${pendingThought}`
        : pendingThought;
      pendingThought = '';
    }
    return activeAssistant;
  };

  for (const entry of rawEntries) {
    const text = entry.text.trim();
    const ts = parseLogEntryEpochSeconds(startedDate, entry.clock);
    if (entry.kind === 'user') {
      flushAssistant();
      let cleanUser = text.replace(/^kickoff:\s*/i, '');
      const ctxSplit = cleanUser.indexOf(' | context: ');
      if (ctxSplit > 0) {
        cleanUser = cleanUser.slice(0, ctxSplit).trim();
      }
      if (cleanUser) {
        rows.push({
          row_id: rowId++,
          role: 'user',
          row_kind: 'message',
          content: cleanUser,
          ...(ts !== undefined ? { timestamp: ts } : {}),
        });
      }
      continue;
    }
    if (entry.kind === 'start') continue;
    if (entry.kind === 'think') {
      if (text) {
        pendingThought = pendingThought ? `${pendingThought}\n${text}` : text;
      }
      continue;
    }
    if (entry.kind === 'tool') {
      const m = LOG_TOOL_CALL_RE.exec(text);
      const name = m?.[1] || 'tool';
      const arg = (m?.[2] || '').trim();
      const cur = ensureAssistant(ts);
      if (typeof cur.row.content === 'string' && cur.row.content.trim()) {
        flushAssistant();
      }
      const targetAssistant = ensureAssistant(ts);
      targetAssistant.tools.push({
        id: `log-tc-${toolSeq++}`,
        name,
        args: arg ? { command: arg } : {},
        status: 'completed',
      });
      continue;
    }
    if (entry.kind === 'result') {
      const cur = ensureAssistant(ts);
      const resMatch = LOG_TOOL_RESULT_RE.exec(text);
      const resultStatus: 'completed' | 'failed' =
        resMatch && !/^ok$/i.test(resMatch[2]) ? 'failed' : 'completed';
      const resultBody = resMatch ? resMatch[3].trim() : text;
      if (cur.tools.length > 0) {
        const lastTool = cur.tools[cur.tools.length - 1];
        lastTool.status = resultStatus;
        lastTool.output = resultBody;
      }
      continue;
    }
    if (entry.kind === 'assistant') {
      flushAssistant();
      const cur = ensureAssistant(ts);
      cur.row.content = text;
      cur.lastTextTruncated = LOG_TRUNCATION_MARKER_RE.test(text);
      continue;
    }
    if (entry.kind === 'final') {
      const trimmedSummary = taskSummary?.trim() || '';
      const curAcc = peekAssistant();
      if (trimmedSummary && curAcc?.row.role === 'assistant' && curAcc.lastTextTruncated) {
        curAcc.row.content = trimmedSummary;
        curAcc.lastTextTruncated = false;
      }
      flushAssistant();
      const hasAssistantText = rows.some(
        (r) => r.role === 'assistant' && typeof r.content === 'string' && r.content.trim().length > 0
      );
      if (!hasAssistantText) {
        const finalSummaryMatch = /\bsummary:\s*([\s\S]+)$/i.exec(text);
        const finalBody = trimmedSummary || (finalSummaryMatch?.[1]?.trim() || '');
        if (finalBody && !/^end status=/i.test(text)) {
          rows.push({
            row_id: rowId++,
            role: 'assistant',
            row_kind: 'message',
            content: finalBody,
            ...(ts !== undefined ? { timestamp: ts } : {}),
          });
        }
      }
    }
  }
  flushAssistant();

  const trimmedSummary = taskSummary?.trim() || '';
  if (trimmedSummary) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const r = rows[i];
      if (r.role === 'assistant' && typeof r.content === 'string' && LOG_TRUNCATION_MARKER_RE.test(r.content)) {
        r.content = trimmedSummary;
        break;
      }
    }
  }
  return rows;
}

export function buildTerminalSummaryTranscriptRows(task: SubagentTaskState): StoredTranscriptRow[] {
  const body = (task.summary || task.resultSummary || task.error || '').trim();
  if (!body) return [];
  const rows: StoredTranscriptRow[] = [];
  if (task.goal) {
    rows.push({
      row_id: 1,
      role: 'user',
      row_kind: 'message',
      content: task.goal,
      ...(task.startedAt > 0 ? { timestamp: Math.floor(task.startedAt / 1000) } : {}),
    });
  }
  rows.push({
    row_id: rows.length + 1,
    role: 'assistant',
    row_kind: 'message',
    content: body,
    ...(task.completedAt && task.completedAt > 0
      ? { timestamp: Math.floor(task.completedAt / 1000) }
      : {}),
  });
  return rows;
}

function buildRowDedupKey(row: StoredTranscriptRow, index: number): string {
  if (typeof row.row_id === 'number' && Number.isFinite(row.row_id)) {
    return `id:${row.row_id}`;
  }
  const textHead = typeof row.content === 'string' ? row.content.slice(0, 80) : '';
  return `fp:${index}:${row.role}:${row.timestamp ?? ''}:${row.row_kind}:${row.tool_call_id ?? ''}:${textHead}`;
}

function isMethodUnsupportedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; message?: unknown };
  if (rec.code === -32601) return true;
  if (typeof rec.message === 'string' && rec.message.includes('-32601')) return true;
  return false;
}

export interface SubagentTranscriptLoadContext {
  canonicalId: string;
  scopedKey: string;
  gwScope: string;
  task: SubagentTaskState | undefined;
  options: {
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
  };
  transcriptStates: Map<string, SubagentTranscriptState>;
  transcriptUnsupported: Set<string>;
  isStale: () => boolean;
  getTranscriptState: () => SubagentTranscriptState;
  loadTail: () => Promise<void>;
  onChildSessionId: (childSessionId: string) => void;
  notify: () => void;
}

export async function executeSubagentTranscriptLoad(
  ctx: SubagentTranscriptLoadContext,
): Promise<SubagentTranscriptState> {
  const {
    canonicalId,
    scopedKey,
    task,
    options,
    transcriptStates,
    transcriptUnsupported,
    isStale,
    getTranscriptState,
    loadTail,
    onChildSessionId,
    notify,
  } = ctx;
  const prevState = transcriptStates.get(scopedKey);
  const knownChildId = options.childSessionId || task?.childSessionId || prevState?.childSessionId;

  const tryChildRestAndDegrade = async (
    running: boolean,
    errorMessage?: string,
  ): Promise<SubagentTranscriptState> => {
    if (knownChildId && options.fetchChildMessages) {
      try {
        const restRows = await options.fetchChildMessages(knownChildId, options.profile);
        if (isStale()) return getTranscriptState();
        if (Array.isArray(restRows) && restRows.length > 0) {
          const readyState: SubagentTranscriptState = {
            status: 'ready',
            rows: restRows,
            nextCursor: null,
            running,
            available: true,
            childSessionId: knownChildId,
            transcriptUnsupported: true,
            updatedAt: Date.now(),
          };
          transcriptStates.set(scopedKey, readyState);
          notify();
          return readyState;
        }
      } catch (restErr) {
        log.debug('child session REST fallback unavailable', restErr);
      }
    }

    if (task?.transcriptLogPath && options.fetchTranscriptLogText) {
      try {
        const logText = await options.fetchTranscriptLogText(task.transcriptLogPath, options.profile);
        if (isStale()) return getTranscriptState();
        if (typeof logText === 'string' && logText.trim()) {
          const parsedLogRows = parseLiveTranscriptLogRows(
            logText,
            task.summary || task.resultSummary || undefined,
          );
          if (parsedLogRows.length > 0) {
            const readyFromLog: SubagentTranscriptState = {
              status: 'ready',
              rows: parsedLogRows,
              nextCursor: null,
              running,
              available: true,
              ...(knownChildId ? { childSessionId: knownChildId } : {}),
              transcriptUnsupported: true,
              updatedAt: Date.now(),
            };
            transcriptStates.set(scopedKey, readyFromLog);
            notify();
            return readyFromLog;
          }
        }
      } catch (logErr) {
        log.debug('subagent live transcript log fallback unavailable', logErr);
      }
    }

    if (!running && task && isTerminalLifecycleStatus(task.lifecycleStatus)) {
      const summaryRows = buildTerminalSummaryTranscriptRows(task);
      if (summaryRows.length > 0) {
        const readyFromSummary: SubagentTranscriptState = {
          status: 'ready',
          rows: summaryRows,
          nextCursor: null,
          running: false,
          available: true,
          ...(knownChildId ? { childSessionId: knownChildId } : {}),
          transcriptUnsupported: true,
          updatedAt: Date.now(),
        };
        transcriptStates.set(scopedKey, readyFromSummary);
        notify();
        return readyFromSummary;
      }
    }

    if (options.liveSessionId && !isSyntheticSubagentId(canonicalId)) {
      await loadTail();
      if (isStale()) return getTranscriptState();
    }

    const degraded: SubagentTranscriptState = {
      status: 'degraded_tail',
      rows: prevState?.rows ?? [],
      nextCursor: null,
      running,
      available: false,
      ...(knownChildId ? { childSessionId: knownChildId } : {}),
      transcriptUnsupported: transcriptUnsupported.has(scopedKey),
      ...(errorMessage ? { error: errorMessage } : {}),
      updatedAt: Date.now(),
    };
    transcriptStates.set(scopedKey, degraded);
    notify();
    return degraded;
  };

  if (transcriptUnsupported.has(scopedKey) || isSyntheticSubagentId(canonicalId)) {
    const running = task ? task.lifecycleStatus === 'queued' || task.lifecycleStatus === 'running' : false;
    return tryChildRestAndDegrade(running);
  }

  transcriptStates.set(scopedKey, {
    status: prevState?.status === 'ready' ? 'ready' : 'loading',
    rows: prevState?.rows ?? [],
    nextCursor: prevState?.nextCursor ?? null,
    running: prevState?.running ?? false,
    available: prevState?.available ?? false,
    ...(knownChildId ? { childSessionId: knownChildId } : {}),
    transcriptUnsupported: false,
    updatedAt: Date.now(),
  });
  notify();

  const maxPages = Math.max(1, Math.min(20, options.maxPages ?? 20));
  let cursor: string | null = prevState?.nextCursor ?? null;
  let accumulated: StoredTranscriptRow[] = prevState?.rows ? prevState.rows.slice() : [];
  const seenKeys = new Set<string>(accumulated.map((row, i) => buildRowDedupKey(row, i)));
  const seenCursors = new Set<string>();
  let pageBaseIndex = cursor === null ? 0 : accumulated.length;
  let lastResult: StoredTranscriptResult | null = null;

  for (let page = 0; page < maxPages; page++) {
    try {
      const res = await options.bridge.request<StoredTranscriptResult>('session.transcript', {
        session_id: options.storedSessionId,
        subagent_id: canonicalId,
        order: 'oldest',
        ...(options.profile ? { profile: options.profile } : {}),
        ...(cursor ? { cursor } : {}),
      });

      if (isStale()) return getTranscriptState();

      lastResult = res;
      if (res.child_session_id) {
        onChildSessionId(res.child_session_id);
      }

      if (res.reset) {
        accumulated = [];
        seenKeys.clear();
        pageBaseIndex = 0;
      }

      const pageRows = Array.isArray(res.rows) ? res.rows : [];
      for (let i = 0; i < pageRows.length; i++) {
        const key = buildRowDedupKey(pageRows[i], pageBaseIndex + i);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          accumulated.push(pageRows[i]);
        }
      }
      pageBaseIndex += pageRows.length;

      if (res.available === false && accumulated.length === 0) {
        return tryChildRestAndDegrade(Boolean(res.running));
      }

      const nextCursor = typeof res.next_cursor === 'string' && res.next_cursor ? res.next_cursor : null;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        cursor = null;
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    } catch (err) {
      if (isStale()) return getTranscriptState();

      if (isMethodUnsupportedError(err)) {
        transcriptUnsupported.add(scopedKey);
        const running = task ? task.lifecycleStatus === 'queued' || task.lifecycleStatus === 'running' : false;
        return tryChildRestAndDegrade(running, err instanceof Error ? err.message : String(err));
      }

      const msg = err instanceof Error ? err.message : String(err);
      if (accumulated.length > 0) {
        const partialState: SubagentTranscriptState = {
          status: 'ready',
          rows: accumulated,
          nextCursor: cursor,
          running: Boolean(lastResult?.running),
          available: true,
          ...(knownChildId || lastResult?.child_session_id ? { childSessionId: lastResult?.child_session_id || knownChildId } : {}),
          transcriptUnsupported: false,
          error: msg,
          isIncrementalError: true,
          updatedAt: Date.now(),
        };
        transcriptStates.set(scopedKey, partialState);
        notify();
        return partialState;
      }

      const errState: SubagentTranscriptState = {
        status: 'error',
        rows: [],
        nextCursor: null,
        running: false,
        available: false,
        ...(knownChildId ? { childSessionId: knownChildId } : {}),
        transcriptUnsupported: false,
        error: msg,
        updatedAt: Date.now(),
      };
      transcriptStates.set(scopedKey, errState);
      notify();
      return errState;
    }
  }

  const ready: SubagentTranscriptState = {
    status: 'ready',
    rows: accumulated,
    nextCursor: cursor,
    running: Boolean(lastResult?.running),
    available: lastResult?.available !== false,
    ...(knownChildId || lastResult?.child_session_id ? { childSessionId: lastResult?.child_session_id || knownChildId } : {}),
    transcriptUnsupported: false,
    updatedAt: Date.now(),
  };
  transcriptStates.set(scopedKey, ready);
  notify();
  return ready;
}
