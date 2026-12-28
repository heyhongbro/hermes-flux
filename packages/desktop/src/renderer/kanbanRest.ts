/**
 * Hermes Gateway Kanban 插件 REST 适配器 (kanbanRest.ts)
 * 复用 `AutomationHttpProxyFn` 通道与错误解析，不引入额外后端依赖。
 */

import {
  extractKanbanBoardAssignees,
  normalizeKanbanBoardTasks,
  normalizeKanbanBoards,
  normalizeKanbanDecomposeResult,
  normalizeKanbanOrchestration,
  normalizeKanbanProfileRoster,
  normalizeKanbanTaskDetail,
  normalizeKanbanWorkerLog,
  toGatewayKanbanStatus,
  type KanbanBoardMeta,
  type KanbanColumnId,
  type KanbanCreateDraft,
  type KanbanDecomposeResult,
  type KanbanOrchestrationSettings,
  type KanbanProfileRosterItem,
  type KanbanTaskDetail,
  type KanbanTaskItem,
  type KanbanWorkerLog,
} from '@hermes-flux/core';
import {
  isAutomationRestEndpointMissing,
  parseAutomationRestError,
  type AutomationHttpProxyFn,
} from './automationRest.js';

export interface KanbanRestDeps {
  readonly baseUrl: string;
  readonly gatewayId: string;
  readonly ticket?: string;
  readonly proxy: AutomationHttpProxyFn;
}

export interface KanbanAutoDescribeResult {
  readonly ok: boolean;
  readonly profile: string;
  readonly reason?: string;
  readonly description?: string;
}

export interface KanbanRestClient {
  fetchBoards(): Promise<{ boards: KanbanBoardMeta[]; current: string }>;
  fetchBoardSnapshot(boardSlug: string, boardName: string): Promise<{ tasks: KanbanTaskItem[]; assignees: string[] }>;
  fetchBoardTasks(boardSlug: string, boardName: string): Promise<KanbanTaskItem[]>;
  fetchTaskDetail(boardSlug: string, boardName: string, taskId: string): Promise<KanbanTaskDetail | null>;
  fetchTaskLog(boardSlug: string, taskId: string): Promise<KanbanWorkerLog>;
  createTask(boardSlug: string, draft: KanbanCreateDraft): Promise<{ raw: unknown; taskId?: string; warning?: string }>;
  decomposeTask(boardSlug: string, taskId: string, author?: string): Promise<KanbanDecomposeResult>;
  abortTask(boardSlug: string, taskId: string, reason?: string): Promise<unknown>;
  patchTask(boardSlug: string, taskId: string, patch: Record<string, unknown>): Promise<unknown>;
  assignTask(boardSlug: string, taskId: string, assignee: string, ensureReady?: boolean): Promise<unknown>;
  moveTaskStatus(boardSlug: string, taskId: string, nextStatus: KanbanColumnId): Promise<unknown>;
  addComment(boardSlug: string, taskId: string, body: string): Promise<unknown>;
  reclaimTask(boardSlug: string, taskId: string): Promise<unknown>;
  fetchOrchestration(): Promise<KanbanOrchestrationSettings>;
  saveOrchestration(patch: { orchestratorProfile?: string; defaultAssignee?: string }): Promise<KanbanOrchestrationSettings>;
  fetchProfileRoster(): Promise<KanbanProfileRosterItem[]>;
  saveProfileDescription(profileName: string, description: string): Promise<unknown>;
  autoDescribeProfile(profileName: string, overwrite?: boolean): Promise<KanbanAutoDescribeResult>;
  nudgeDispatcher(boardSlug: string): Promise<void>;
}

const KANBAN_API_BASE = '/api/plugins/kanban';
const KANBAN_LLM_TIMEOUT_MS = 120_000;

function extractCreatedTaskId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as { id?: unknown; task?: { id?: unknown } };
  if (typeof rec.task?.id === 'string' && rec.task.id.trim()) return rec.task.id.trim();
  if (typeof rec.id === 'string' && rec.id.trim()) return rec.id.trim();
  return undefined;
}

function withBoardQuery(path: string, boardSlug: string, extra?: Record<string, string>): Record<string, string> {
  const params: Record<string, string> = {};
  if (boardSlug) params.board = boardSlug;
  if (extra) {
    for (const [k, v] of Object.entries(extra)) params[k] = v;
  }
  return params;
}

export function isKanbanPluginMissingError(err: unknown): boolean {
  return isAutomationRestEndpointMissing(err);
}

export function createKanbanRestClient(deps: KanbanRestDeps): KanbanRestClient {
  const request = async (
    path: string,
    options: { method?: string; params?: Record<string, string>; body?: unknown; timeoutMs?: number; noRetry?: boolean } = {},
  ): Promise<unknown> => {
    const endpoint = `${KANBAN_API_BASE}${path}`;
    try {
      return await deps.proxy({
        baseUrl: deps.baseUrl,
        path: endpoint,
        method: options.method ?? 'GET',
        ...(deps.ticket ? { ticket: deps.ticket } : {}),
        ...(options.params && Object.keys(options.params).length > 0 ? { params: options.params } : {}),
        ...(options.body !== undefined ? { body: options.body } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.noRetry !== undefined ? { noRetry: options.noRetry } : {}),
      });
    } catch (err) {
      throw parseAutomationRestError(err, endpoint);
    }
  };

  const nudgeDispatcher = async (boardSlug: string): Promise<void> => {
    try {
      await request('/dispatch', {
        method: 'POST',
        params: withBoardQuery('/dispatch', boardSlug),
        body: {},
      });
      // gate-degrade: dispatch 唤醒为尽力而为操作，周期调度器仍会兜底推进
    } catch {
      return;
    }
  };

  return {
    async fetchBoards() {
      const raw = await request('/boards');
      return normalizeKanbanBoards(raw, deps.gatewayId);
    },
    async fetchBoardSnapshot(boardSlug, boardName) {
      const raw = await request('/board', {
        params: withBoardQuery('/board', boardSlug, { include_archived: 'true' }),
      });
      return {
        tasks: normalizeKanbanBoardTasks(raw, deps.gatewayId, boardSlug, boardName),
        assignees: extractKanbanBoardAssignees(raw),
      };
    },
    async fetchBoardTasks(boardSlug, boardName) {
      const snap = await this.fetchBoardSnapshot(boardSlug, boardName);
      return snap.tasks;
    },
    async fetchTaskDetail(boardSlug, boardName, taskId) {
      const raw = await request(`/tasks/${encodeURIComponent(taskId)}`, {
        params: withBoardQuery(`/tasks/${taskId}`, boardSlug),
      });
      return normalizeKanbanTaskDetail(raw, deps.gatewayId, boardSlug, boardName);
    },
    async fetchTaskLog(boardSlug, taskId) {
      const raw = await request(`/tasks/${encodeURIComponent(taskId)}/log`, {
        params: withBoardQuery(`/tasks/${taskId}/log`, boardSlug, { tail: '16384' }),
      });
      return normalizeKanbanWorkerLog(raw);
    },
    async createTask(boardSlug, draft) {
      const isDecompose = draft.mode === 'decompose';
      const triage = isDecompose ? true : draft.autoStart === false;
      const body: Record<string, unknown> = {
        title: draft.title,
        triage,
        ...(draft.body ? { body: draft.body } : {}),
        ...(!isDecompose && draft.assignee ? { assignee: draft.assignee } : {}),
      };
      const raw = await request('/tasks', {
        method: 'POST',
        params: withBoardQuery('/tasks', boardSlug),
        body,
      });
      if (!triage) {
        void nudgeDispatcher(boardSlug);
      }
      const taskId = extractCreatedTaskId(raw);
      const warning =
        raw && typeof raw === 'object' && !Array.isArray(raw) && typeof (raw as { warning?: unknown }).warning === 'string'
          ? (raw as { warning: string }).warning.trim() || undefined
          : undefined;
      return {
        raw,
        ...(taskId ? { taskId } : {}),
        ...(warning ? { warning } : {}),
      };
    },
    async decomposeTask(boardSlug, taskId, author) {
      const raw = await request(`/tasks/${encodeURIComponent(taskId)}/decompose`, {
        method: 'POST',
        params: withBoardQuery(`/tasks/${taskId}/decompose`, boardSlug),
        body: author ? { author } : {},
        timeoutMs: KANBAN_LLM_TIMEOUT_MS,
        noRetry: true,
      });
      return normalizeKanbanDecomposeResult(raw, taskId);
    },
    async abortTask(boardSlug, taskId, reason) {
      try {
        await request(`/tasks/${encodeURIComponent(taskId)}/reclaim`, {
          method: 'POST',
          params: withBoardQuery(`/tasks/${taskId}/reclaim`, boardSlug),
          body: reason ? { reason } : {},
        });
      } catch (err) {
        // gate-degrade: 仅当老版本插件缺少 reclaim 端点（404/405/501）时降级为直接 PATCH blocked
        if (!isKanbanPluginMissingError(err)) throw err;
      }
      return request(`/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        params: withBoardQuery(`/tasks/${taskId}`, boardSlug),
        body: {
          status: 'blocked',
          ...(reason ? { block_reason: reason } : {}),
        },
      });
    },
    async patchTask(boardSlug, taskId, patch) {
      const res = await request(`/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        params: withBoardQuery(`/tasks/${taskId}`, boardSlug),
        body: patch,
      });
      void nudgeDispatcher(boardSlug);
      return res;
    },
    async assignTask(boardSlug, taskId, assignee, ensureReady = false) {
      return this.patchTask(boardSlug, taskId, {
        assignee,
        ...(ensureReady ? { status: 'ready' } : {}),
      });
    },
    async moveTaskStatus(boardSlug, taskId, nextStatus) {
      return this.patchTask(boardSlug, taskId, { status: toGatewayKanbanStatus(nextStatus) });
    },
    async addComment(boardSlug, taskId, body) {
      return request(`/tasks/${encodeURIComponent(taskId)}/comments`, {
        method: 'POST',
        params: withBoardQuery(`/tasks/${taskId}/comments`, boardSlug),
        body: { body },
      });
    },
    async reclaimTask(boardSlug, taskId) {
      const res = await request(`/tasks/${encodeURIComponent(taskId)}/reclaim`, {
        method: 'POST',
        params: withBoardQuery(`/tasks/${taskId}/reclaim`, boardSlug),
        body: {},
      });
      void nudgeDispatcher(boardSlug);
      return res;
    },
    async fetchOrchestration() {
      const raw = await request('/orchestration');
      return normalizeKanbanOrchestration(raw, deps.gatewayId);
    },
    async saveOrchestration(patch) {
      const raw = await request('/orchestration', {
        method: 'PUT',
        body: {
          orchestrator_profile: patch.orchestratorProfile ?? '',
          default_assignee: patch.defaultAssignee ?? '',
        },
      });
      return normalizeKanbanOrchestration(raw, deps.gatewayId);
    },
    async fetchProfileRoster() {
      const raw = await request('/profiles');
      return normalizeKanbanProfileRoster(raw);
    },
    async saveProfileDescription(profileName, description) {
      return request(`/profiles/${encodeURIComponent(profileName)}`, {
        method: 'PATCH',
        body: { description },
      });
    },
    async autoDescribeProfile(profileName, overwrite = false) {
      const raw = await request(`/profiles/${encodeURIComponent(profileName)}/describe-auto`, {
        method: 'POST',
        body: { overwrite: Boolean(overwrite) },
        timeoutMs: KANBAN_LLM_TIMEOUT_MS,
        noRetry: true,
      });
      const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      const reason = typeof rec.reason === 'string' && rec.reason.trim() ? rec.reason.trim() : undefined;
      const description = typeof rec.description === 'string' ? rec.description.trim() : undefined;
      return {
        ok: Boolean(rec.ok),
        profile: typeof rec.profile === 'string' && rec.profile.trim() ? rec.profile.trim() : profileName,
        ...(reason ? { reason } : {}),
        ...(description ? { description } : {}),
      };
    },
    nudgeDispatcher,
  };
}
