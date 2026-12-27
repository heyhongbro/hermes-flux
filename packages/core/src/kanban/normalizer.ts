/**
 * Hermes Gateway Kanban REST 负载归一化与纯函数筛选/计数工具。
 * 严格保持类型健全；对老版本或字段扩展做防御性解析。
 */

import type {
  KanbanAttachmentItem,
  KanbanBoardMeta,
  KanbanBucketId,
  KanbanChildResult,
  KanbanColumnId,
  KanbanCommentItem,
  KanbanCounts,
  KanbanDecomposeResult,
  KanbanEventItem,
  KanbanLinkTask,
  KanbanOrchestrationSettings,
  KanbanProfileRosterItem,
  KanbanRunItem,
  KanbanTaskDetail,
  KanbanTaskFilter,
  KanbanTaskItem,
  KanbanTaskProgress,
  KanbanWorkerLog,
} from './types.js';

export const KANBAN_COLUMN_ORDER: readonly KanbanColumnId[] = [
  'backlog',
  'ready',
  'running',
  'review',
  'blocked',
  'done',
  'archived',
];

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

function asTimestampMs(value: unknown): number | undefined {
  const num = asNumber(value);
  if (num !== undefined) {
    return num > 0 && num < 10_000_000_000 ? num * 1000 : num;
  }
  const str = asString(value);
  if (!str) return undefined;
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function normalizeKanbanStatus(raw: unknown): KanbanColumnId {
  const normalized = (asString(raw) ?? '').toLowerCase();
  switch (normalized) {
    case 'backlog':
    case 'triage':
    case 'inbox':
    case 'draft':
      return 'backlog';
    case 'todo':
    case 'ready':
    case 'queued':
    case 'open':
    case 'scheduled':
      return 'ready';
    case 'in_progress':
    case 'running':
    case 'active':
    case 'claimed':
    case 'working':
      return 'running';
    case 'in_review':
    case 'review':
    case 'needs_review':
    case 'awaiting_review':
      return 'review';
    case 'blocked':
    case 'failed':
    case 'stalled':
    case 'paused':
      return 'blocked';
    case 'done':
    case 'completed':
    case 'closed':
      return 'done';
    case 'archived':
    case 'archive':
      return 'archived';
    default:
      return 'ready';
  }
}

export function toGatewayKanbanStatus(col: KanbanColumnId): string {
  switch (col) {
    case 'backlog':
      return 'triage';
    case 'ready':
      return 'ready';
    case 'running':
      return 'running';
    case 'review':
      return 'review';
    default:
      return col;
  }
}

export function kanbanBoardKey(gatewayId: string, boardSlug: string): string {
  return `${gatewayId}::${boardSlug}`;
}

export function parseKanbanBoardKey(key: string): { gatewayId: string; boardSlug: string } | null {
  const idx = key.indexOf('::');
  if (idx <= 0 || idx + 2 >= key.length) return null;
  return { gatewayId: key.slice(0, idx), boardSlug: key.slice(idx + 2) };
}

export function kanbanTaskKey(task: Pick<KanbanTaskItem, 'gatewayId' | 'boardSlug' | 'id'>): string {
  return `${task.gatewayId}::${task.boardSlug}::${task.id}`;
}

export function kanbanBucketOf(status: KanbanColumnId): Exclude<KanbanBucketId, 'all'> {
  if (status === 'review' || status === 'blocked') return 'todo';
  if (status === 'done' || status === 'archived') return 'done';
  return 'active';
}

function normalizeProgress(raw: unknown): KanbanTaskProgress | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const done = asNumber(rec.done);
  const total = asNumber(rec.total);
  if (done === undefined || total === undefined || total <= 0) return null;
  return { done: Math.max(0, Math.min(done, total)), total };
}

function asIdArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const id = asString(item) ?? asString(asRecord(item)?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function normalizeTaskRow(
  raw: unknown,
  gatewayId: string,
  boardSlug: string,
  boardName: string,
  fallbackStatus?: string,
): KanbanTaskItem | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = asString(rec.id);
  const title = asString(rec.title);
  if (!id || !title) return null;
  const rawStatus = asString(rec.status) ?? fallbackStatus ?? 'todo';
  const status = normalizeKanbanStatus(rawStatus);
  const startedAt = asTimestampMs(rec.current_run_started_at ?? rec.started_at);
  const createdAt = asTimestampMs(rec.created_at);
  const completedAt = asTimestampMs(rec.completed_at);
  const updatedAt = asTimestampMs(rec.updated_at ?? rec.completed_at ?? rec.last_heartbeat_at ?? rec.started_at ?? rec.created_at);
  const commentCount = Math.max(0, Math.floor(asNumber(rec.comment_count) ?? 0));
  const blockRecurrences = asNumber(rec.block_recurrences);
  const consecutiveFailures = asNumber(rec.consecutive_failures);
  const parentIds = asIdArray(rec.parent_ids ?? rec.parents);
  const childIds = asIdArray(rec.child_ids ?? rec.children);
  return {
    id,
    gatewayId,
    boardSlug,
    boardName,
    title,
    ...(asString(rec.body) ? { body: asString(rec.body) } : {}),
    status,
    rawStatus,
    ...(asString(rec.assignee) ? { assignee: asString(rec.assignee) } : {}),
    ...(asNumber(rec.priority) !== undefined ? { priority: asNumber(rec.priority) } : {}),
    ...(asString(rec.latest_summary) ? { latestSummary: asString(rec.latest_summary) } : {}),
    commentCount,
    progress: normalizeProgress(rec.progress),
    ...(asString(rec.block_kind) ? { blockKind: asString(rec.block_kind) } : {}),
    ...(blockRecurrences !== undefined ? { blockRecurrences } : {}),
    ...(consecutiveFailures !== undefined ? { consecutiveFailures } : {}),
    ...(asString(rec.last_failure_error) ? { lastFailureError: asString(rec.last_failure_error) } : {}),
    ...(asString(rec.workspace_kind) ? { workspaceKind: asString(rec.workspace_kind) } : {}),
    ...(asString(rec.workspace_path) ? { workspacePath: asString(rec.workspace_path) } : {}),
    ...(asString(rec.branch_name) ? { branchName: asString(rec.branch_name) } : {}),
    ...(parentIds.length > 0 ? { parentIds } : {}),
    ...(childIds.length > 0 ? { childIds } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(completedAt !== undefined ? { completedAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

export function normalizeKanbanBoards(
  raw: unknown,
  gatewayId: string,
): { boards: KanbanBoardMeta[]; current: string } {
  const rec = asRecord(raw);
  const current = asString(rec?.current) ?? '';
  const list = Array.isArray(rec?.boards) ? rec.boards : Array.isArray(raw) ? raw : [];
  const boards: KanbanBoardMeta[] = [];
  for (const item of list) {
    const row = asRecord(item);
    const slug = asString(row?.slug);
    if (!slug) continue;
    const name = asString(row?.name) ?? slug;
    const description = asString(row?.description);
    const total = asNumber(row?.total);
    boards.push({
      gatewayId,
      slug,
      name,
      ...(description ? { description } : {}),
      isCurrent: Boolean(row?.is_current) || (current !== '' && slug === current),
      ...(total !== undefined ? { total: Math.max(0, Math.floor(total)) } : {}),
    });
  }
  return { boards, current };
}

export function extractKanbanBoardAssignees(raw: unknown): string[] {
  const rec = asRecord(raw);
  const list = Array.isArray(rec?.assignees) ? rec.assignees : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const name = asString(item) ?? asString(asRecord(item)?.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

export function normalizeKanbanBoardTasks(
  raw: unknown,
  gatewayId: string,
  boardSlug: string,
  boardName: string,
): KanbanTaskItem[] {
  const rec = asRecord(raw);
  const cols = Array.isArray(rec?.columns) ? rec.columns : [];
  const tasks: KanbanTaskItem[] = [];
  for (const col of cols) {
    const colRec = asRecord(col);
    const colName = asString(colRec?.name);
    const rows = Array.isArray(colRec?.tasks) ? colRec.tasks : [];
    for (const row of rows) {
      const item = normalizeTaskRow(row, gatewayId, boardSlug, boardName, colName);
      if (item) tasks.push(item);
    }
  }
  if (tasks.length === 0 && Array.isArray(rec?.tasks)) {
    for (const row of rec.tasks) {
      const item = normalizeTaskRow(row, gatewayId, boardSlug, boardName);
      if (item) tasks.push(item);
    }
  }
  return tasks;
}

export function normalizeKanbanTaskDetail(
  raw: unknown,
  gatewayId: string,
  boardSlug: string,
  boardName: string,
): KanbanTaskDetail | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const taskRaw = rec.task ?? rec;
  const task = normalizeTaskRow(taskRaw, gatewayId, boardSlug, boardName);
  if (!task) return null;

  const comments: KanbanCommentItem[] = [];
  if (Array.isArray(rec.comments)) {
    for (const c of rec.comments) {
      const cRec = asRecord(c);
      const body = asString(cRec?.body);
      if (!body) continue;
      comments.push({
        id: String(cRec?.id ?? comments.length),
        author: asString(cRec?.author) ?? '',
        body,
        ...(asTimestampMs(cRec?.created_at) !== undefined ? { createdAt: asTimestampMs(cRec?.created_at) } : {}),
      });
    }
  }

  const runs: KanbanRunItem[] = [];
  if (Array.isArray(rec.runs)) {
    for (const r of rec.runs) {
      const rRec = asRecord(r);
      if (!rRec) continue;
      runs.push({
        id: String(rRec.id ?? runs.length),
        ...(asString(rRec.profile) ? { profile: asString(rRec.profile) } : {}),
        status: asString(rRec.status) ?? 'unknown',
        ...(asString(rRec.outcome) ? { outcome: asString(rRec.outcome) } : {}),
        ...(asString(rRec.summary) ? { summary: asString(rRec.summary) } : {}),
        ...(asString(rRec.error) ? { error: asString(rRec.error) } : {}),
        ...(asTimestampMs(rRec.started_at) !== undefined ? { startedAt: asTimestampMs(rRec.started_at) } : {}),
        ...(asTimestampMs(rRec.ended_at) !== undefined ? { endedAt: asTimestampMs(rRec.ended_at) } : {}),
      });
    }
  }

  const linkById = new Map<string, KanbanLinkTask>();
  if (Array.isArray(rec.link_tasks)) {
    for (const l of rec.link_tasks) {
      const lRec = asRecord(l);
      const id = asString(lRec?.id);
      if (!id) continue;
      linkById.set(id, {
        id,
        title: asString(lRec?.title) ?? id,
        status: normalizeKanbanStatus(lRec?.status),
      });
    }
  }

  const linksRec = asRecord(rec.links);
  const mapIds = (arr: unknown): KanbanLinkTask[] => {
    if (!Array.isArray(arr)) return [];
    const out: KanbanLinkTask[] = [];
    for (const idRaw of arr) {
      const id = asString(idRaw);
      if (!id) continue;
      out.push(linkById.get(id) ?? { id, title: id, status: 'ready' });
    }
    return out;
  };

  const attachments: KanbanAttachmentItem[] = [];
  if (Array.isArray(rec.attachments)) {
    for (const a of rec.attachments) {
      const aRec = asRecord(a);
      const filename = asString(aRec?.filename);
      if (!filename) continue;
      const storedPath = asString(aRec?.stored_path);
      const size = asNumber(aRec?.size);
      attachments.push({
        id: String(aRec?.id ?? attachments.length),
        filename,
        ...(storedPath ? { storedPath } : {}),
        ...(size !== undefined && size >= 0 ? { size: Math.floor(size) } : {}),
      });
    }
  }

  const childResults: KanbanChildResult[] = [];
  if (Array.isArray(rec.child_results)) {
    for (const cr of rec.child_results) {
      const crRec = asRecord(cr);
      const id = asString(crRec?.id);
      if (!id) continue;
      const latestSummary = asString(crRec?.latest_summary);
      const crResult = asString(crRec?.result);
      childResults.push({
        id,
        title: asString(crRec?.title) ?? id,
        status: normalizeKanbanStatus(crRec?.status),
        ...(latestSummary ? { latestSummary } : {}),
        ...(crResult ? { result: crResult } : {}),
      });
    }
  }

  const events: KanbanEventItem[] = [];
  if (Array.isArray(rec.events)) {
    for (const ev of rec.events) {
      const evRec = asRecord(ev);
      const kind = asString(evRec?.kind);
      if (!kind) continue;
      let detail: string | undefined;
      if (typeof evRec?.payload === 'string' && evRec.payload.trim()) {
        detail = evRec.payload.trim();
      } else if (evRec?.payload && typeof evRec.payload === 'object') {
        const pRec = asRecord(evRec.payload);
        if (pRec) {
          detail =
            asString(pRec.reason) ??
            asString(pRec.summary) ??
            asString(pRec.author) ??
            asString(pRec.assignee);
        }
      }
      const createdAt = asTimestampMs(evRec?.created_at);
      events.push({
        id: String(evRec?.id ?? events.length),
        kind,
        ...(detail ? { detail } : {}),
        ...(createdAt !== undefined ? { createdAt } : {}),
      });
    }
  }

  const taskRec = asRecord(taskRaw);
  const result = asString(taskRec?.result);
  return {
    task,
    comments,
    runs,
    children: mapIds(linksRec?.children),
    parents: mapIds(linksRec?.parents),
    attachments,
    childResults,
    events,
    ...(result ? { result } : {}),
  };
}

const KNOWN_RESULT_FILE_EXT_RE = /\.(?:md|markdown|txt|json|ya?ml|toml|csv|tsv|pdf|docx?|xlsx?|pptx?|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|py|go|rs|java|kt|swift|c|cpp|h|hpp|sh|ps1|sql|xml|svg|png|jpe?g|gif|webp|avif|mp4|webm|mov|mp3|wav|zip|tar|gz)$/i;

/**
 * 从执行结果 Markdown 与任务附件中提取可预览的文件路径列表，供 MarkdownBlock 与成果物列表复用。
 */
export function extractKanbanResultFilePaths(
  markdown: string,
  attachments?: readonly KanbanAttachmentItem[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string | undefined): void => {
    if (!raw) return;
    const cleaned = raw.trim().replace(/^file:\/\//i, '').replace(/#L\d+(?:-L?\d+)?$/i, '');
    if (!cleaned || /^https?:\/\//i.test(cleaned) || /^data:/i.test(cleaned)) return;
    if (/^mailto:/i.test(cleaned) || cleaned.includes('\n') || cleaned.length > 260) return;
    if (seen.has(cleaned)) return;
    seen.add(cleaned);
    out.push(cleaned);
  };

  for (const att of attachments ?? []) {
    push(att.storedPath || att.filename);
  }

  if (markdown) {
    const mdLinkRe = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let m: RegExpExecArray | null;
    while ((m = mdLinkRe.exec(markdown)) !== null) {
      const candidate = m[1];
      if (candidate && KNOWN_RESULT_FILE_EXT_RE.test(candidate)) push(candidate);
    }
    const codeRe = /`([^`\r\n]+)`/g;
    while ((m = codeRe.exec(markdown)) !== null) {
      const candidate = m[1]?.trim() ?? '';
      if (!candidate || /\s/.test(candidate)) continue;
      if ((candidate.includes('/') || candidate.includes('\\')) && KNOWN_RESULT_FILE_EXT_RE.test(candidate)) {
        push(candidate);
      }
    }
  }
  return out;
}

export function normalizeKanbanWorkerLog(raw: unknown): KanbanWorkerLog {
  const rec = asRecord(raw);
  return {
    exists: Boolean(rec?.exists),
    sizeBytes: Math.max(0, Math.floor(asNumber(rec?.size_bytes) ?? 0)),
    content: typeof rec?.content === 'string' ? rec.content : '',
    truncated: Boolean(rec?.truncated),
  };
}

export function computeKanbanCounts(tasks: readonly KanbanTaskItem[]): KanbanCounts {
  let active = 0;
  let review = 0;
  let blocked = 0;
  let done = 0;
  for (const task of tasks) {
    if (task.status === 'review') {
      review += 1;
    } else if (task.status === 'blocked') {
      blocked += 1;
    } else if (task.status === 'done' || task.status === 'archived') {
      done += 1;
    } else {
      active += 1;
    }
  }
  return {
    active,
    review,
    blocked,
    todo: review + blocked,
    done,
    all: tasks.length,
  };
}

export function filterKanbanTasks(
  tasks: readonly KanbanTaskItem[],
  filter: KanbanTaskFilter,
): KanbanTaskItem[] {
  const needle = (filter.query ?? '').trim().toLowerCase();
  const gwFilter = filter.gatewayId && filter.gatewayId !== 'all' ? filter.gatewayId : undefined;
  const assigneeFilter = filter.assignee && filter.assignee !== 'all' ? filter.assignee.toLowerCase() : undefined;
  return tasks.filter((task) => {
    if (filter.bucket !== 'all' && kanbanBucketOf(task.status) !== filter.bucket) return false;
    if (gwFilter && task.gatewayId !== gwFilter) return false;
    if (assigneeFilter && (task.assignee ?? '').toLowerCase() !== assigneeFilter) return false;
    if (needle) {
      const hay = [
        task.title,
        task.latestSummary ?? '',
        task.body ?? '',
        task.assignee ?? '',
        task.boardName,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function normalizeKanbanOrchestration(
  raw: unknown,
  gatewayId: string,
): KanbanOrchestrationSettings {
  const rec = asRecord(raw);
  const explicit = asRecord(rec?.explicit);
  const resolved = asRecord(rec?.resolved);
  const orchestratorProfile = asString(explicit?.orchestrator_profile ?? rec?.orchestrator_profile);
  const defaultAssignee = asString(explicit?.default_assignee ?? rec?.default_assignee);
  const resolvedOrchestrator = asString(resolved?.orchestrator_profile ?? rec?.resolved_orchestrator_profile ?? rec?.resolved_orchestrator);
  const resolvedDefaultAssignee = asString(resolved?.default_assignee ?? rec?.resolved_default_assignee);
  const autoDecomposeRaw = explicit?.auto_decompose ?? rec?.auto_decompose;
  const autoDecompose = typeof autoDecomposeRaw === 'boolean' ? autoDecomposeRaw : undefined;
  return {
    gatewayId,
    ...(orchestratorProfile ? { orchestratorProfile } : {}),
    ...(defaultAssignee ? { defaultAssignee } : {}),
    ...(resolvedOrchestrator ? { resolvedOrchestrator } : {}),
    ...(resolvedDefaultAssignee ? { resolvedDefaultAssignee } : {}),
    ...(autoDecompose !== undefined ? { autoDecompose } : {}),
  };
}

export function normalizeKanbanProfileRoster(raw: unknown): KanbanProfileRosterItem[] {
  const rec = asRecord(raw);
  const list = Array.isArray(rec?.profiles) ? rec.profiles : Array.isArray(raw) ? raw : [];
  const out: KanbanProfileRosterItem[] = [];
  for (const item of list) {
    const row = asRecord(item);
    const name = asString(row?.name);
    if (!name) continue;
    const model = asString(row?.model);
    const provider = asString(row?.provider);
    const description = typeof row?.description === 'string' ? row.description.trim() : '';
    const skillCount = Math.max(0, Math.floor(asNumber(row?.skill_count) ?? 0));
    out.push({
      name,
      isDefault: Boolean(row?.is_default),
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
      description,
      descriptionAuto: Boolean(row?.description_auto),
      skillCount,
    });
  }
  return out;
}

export function normalizeKanbanDecomposeResult(
  raw: unknown,
  fallbackTaskId: string,
): KanbanDecomposeResult {
  const rec = asRecord(raw);
  const childIds = asIdArray(rec?.child_ids ?? rec?.children);
  const fanout = Math.max(0, Math.floor(asNumber(rec?.fanout) ?? childIds.length));
  const reason = asString(rec?.reason);
  const newTitle = asString(rec?.new_title);
  return {
    ok: Boolean(rec?.ok),
    taskId: asString(rec?.task_id) ?? fallbackTaskId,
    ...(reason ? { reason } : {}),
    fanout,
    childIds,
    ...(newTitle ? { newTitle } : {}),
  };
}

function stripMarkdownPrefix(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/^>\s+/, '')
    .replace(/[*_`~]/g, '')
    .trim();
}

export function buildKanbanDraftFromMessage(content: string): {
  title: string;
  body: string;
  mode: 'direct' | 'decompose';
} {
  const body = (content ?? '').trim();
  if (!body) return { title: '', body: '', mode: 'direct' };
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const headingLine = lines.find((line) => /^#{1,6}\s+\S/.test(line));
  const rawTitle = stripMarkdownPrefix(headingLine ?? lines[0] ?? body);
  const firstSentence = (rawTitle.split(/[。！？!?\n]|\.(?=\s|$)/)[0] ?? rawTitle).trim();
  const title = firstSentence.length > 48 ? `${firstSentence.slice(0, 47).trim()}…` : firstSentence;

  const listMatches = body.match(/^(?:[-*+]\s+|\d+[.)]\s+)\S/gm)?.length ?? 0;
  const headingMatches = body.match(/^#{1,6}\s+\S/gm)?.length ?? 0;
  const mode: 'direct' | 'decompose' =
    listMatches >= 2 || headingMatches >= 2 || body.length >= 220 ? 'decompose' : 'direct';
  return { title, body, mode };
}
