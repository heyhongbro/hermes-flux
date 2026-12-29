/**
 * 定时任务与蓝图看板 REST 适配器 (automationRest.ts)
 *
 * 【设计意图 (Why)】
 *   网关蓝图目录 (`GET /api/cron/blueprints` / `/api/blueprints`) 与旧版本兼容接口
 *   (`GET /api/cron/jobs`、`POST /api/cron/jobs/:id/trigger`) 走 HTTP REST 通道，
 *   复用宿主提供的 `httpProxy` 传输网关请求与错误拆解。
 *
 * 【约束与规则 (Rules)】
 *   - 保持严格类型校验，严禁类型逃逸；
 *   - 404/405/501 等“端点尚未上线”信号必须由上层识别并平滑降级，不得破坏核心看板。
 */

import {
  classifySkillsRestError,
  cronOptions,
  normalizeModelCatalog,
  type AutomationOption,
  type AutomationResource,
  type ClassifiedSkillsError,
  type CronJobCreateDraft,
  type CronJobItem,
} from '@hermes-flux/core';
import type { t as uiT } from '@hermes-flux/ui';

export interface AutomationHttpProxyOptions {
  baseUrl: string;
  path: string;
  method?: string;
  token?: string;
  ticket?: string;
  body?: unknown;
  params?: Record<string, string>;
  timeoutMs?: number;
  noRetry?: boolean;
}

export type AutomationHttpProxyFn = (options: AutomationHttpProxyOptions) => Promise<unknown>;

export interface AutomationRestDeps {
  baseUrl: string;
  ticket?: string;
  proxy: AutomationHttpProxyFn;
}

export interface AutomationRestJobsResult {
  readonly jobs: unknown[];
  readonly running?: boolean;
  readonly raw: unknown;
}

export interface AutomationRestBlueprintsResult {
  readonly blueprints: unknown[];
  readonly sourceEndpoint: string;
}

export class AutomationRestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly detail?: string;
  readonly endpoint: string;
  readonly skillsError?: ClassifiedSkillsError;

  constructor(options: {
    message: string;
    status: number;
    code?: string;
    detail?: string;
    endpoint: string;
    skillsError?: ClassifiedSkillsError;
  }) {
    super(options.message);
    this.name = 'AutomationRestError';
    this.status = options.status;
    this.code = options.code;
    this.detail = options.detail;
    this.endpoint = options.endpoint;
    this.skillsError = options.skillsError;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readStringProp(record: Record<string, unknown> | null, keys: readonly string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

// /runs merges chat sessions and script output. Sessions use end_reason, while
// the scheduler prefixes output titles with ledger outcomes. A cancellation
// can override the ordinary cron_complete booking on a stopped chat session.
function historyStatus(row: Record<string, unknown>): string | undefined {
  const title = readStringProp(row, ['title']) ?? '';
  const output = row.source === 'cron_output' || row.output_only === true;
  const prefix = /^(COMPLETED|FAILED|CANCELLED|MISSED|ERROR|OK|DELIVERY FAILED|BLOCKED CONFIG)(?: · |$)/.exec(
    title,
  )?.[1];
  const explicit = readStringProp(row, ['execution_status', 'status'])?.toLowerCase();
  if (explicit && explicit !== 'unknown') return explicit;
  if (prefix === 'CANCELLED') return 'cancelled';
  if (output && prefix) return prefix.toLowerCase().replaceAll(' ', '_');
  if (row.scheduler_owned || row.is_active) return 'running';
  if (readStringProp(row, ['error'])) return 'failed';
  const reason = readStringProp(row, ['end_reason', 'stop_reason'])?.toLowerCase();
  switch (reason) {
    case 'cron_complete':
      return 'completed';
    case 'cron_incomplete_no_output':
      return 'incomplete';
    case 'ok':
    case 'success':
    case 'completed':
    case 'cancelled':
    case 'canceled':
    case 'error':
    case 'failed':
    case 'missed':
    case 'blocked_config':
      return reason;
  }
  // A timestamp alone proves the run ended, not that the task succeeded.
  return row.ended_at != null || output ? 'ended' : undefined;
}

function parseJsonBodySuffix(message: string): Record<string, unknown> | null {
  const start = message.indexOf('{');
  const end = message.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return asRecord(JSON.parse(message.slice(start, end + 1)));
    // gate-degrade: 错误消息尾部非标准 JSON 时忽略并保留原文
  } catch {
    return null;
  }
}

export function parseAutomationRestError(err: unknown, endpoint: string): AutomationRestError {
  if (err instanceof AutomationRestError) return err;
  const record = asRecord(err);
  const rawMessage =
    err instanceof Error
      ? err.message
      : readStringProp(record, ['message', 'detail', 'error']) || String(err || 'Request failed');
  const parsedBody = parseJsonBodySuffix(rawMessage);
  const rawStatus = record?.status ?? record?.statusCode ?? record?.httpStatus;
  let status = typeof rawStatus === 'number' && Number.isFinite(rawStatus) ? rawStatus : 0;
  if (status === 0) {
    const match = rawMessage.match(/\b([45]\d{2})\b/);
    if (match) {
      status = Number.parseInt(match[1], 10);
    }
  }
  const code =
    readStringProp(parsedBody, ['code', 'error_code']) ??
    readStringProp(record, ['code']) ??
    (status > 0 ? `ERR_HTTP_${status}` : undefined);
  const detail = readStringProp(parsedBody, ['detail', 'message', 'error']) ?? readStringProp(record, ['detail']);
  return new AutomationRestError({
    message: detail || rawMessage,
    status,
    code,
    detail,
    endpoint,
  });
}

export function isAutomationRestEndpointMissing(err: unknown): boolean {
  if (err instanceof AutomationRestError) {
    if (err.status === 404 || err.status === 405 || err.status === 501) return true;
    if (err.code === 'ERR_HTTP_404' || err.code === 'ERR_HTTP_405' || err.code === 'ERR_HTTP_501') {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(?:404|405|501)\b/.test(msg) || msg.includes('ERR_HTTP_404');
}

export function describeAutomationRestError(
  err: unknown,
  t?: (key: Parameters<typeof uiT>[0], params?: Record<string, string | number>) => string,
): string {
  const parsed = err instanceof AutomationRestError ? err : parseAutomationRestError(err, '');
  if (parsed.detail) return parsed.detail;
  if (parsed.message) return parsed.message;
  return t ? t('automation.jobsErrorTitle') : 'Automation request failed';
}

function normalizeJobsEnvelope(raw: unknown): AutomationRestJobsResult {
  if (Array.isArray(raw)) {
    return { jobs: raw, raw };
  }
  const record = asRecord(raw);
  const nested = asRecord(record?.data);
  const candidate = Array.isArray(record?.jobs)
    ? record.jobs
    : Array.isArray(record?.items)
      ? record.items
      : Array.isArray(nested?.jobs)
        ? nested.jobs
        : [];
  const runningVal = record?.running ?? nested?.running;
  const running = typeof runningVal === 'boolean' ? runningVal : undefined;
  return { jobs: candidate, running, raw };
}

function normalizeBlueprintsEnvelope(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  const record = asRecord(raw);
  if (!record) return [];
  if (Array.isArray(record.blueprints)) return record.blueprints;
  if (Array.isArray(record.items)) return record.items;
  const nested = asRecord(record.data);
  if (nested) {
    if (Array.isArray(nested.blueprints)) return nested.blueprints;
    if (Array.isArray(nested.items)) return nested.items;
  }
  return [];
}

export class PartialCronSave extends Error {
  constructor(
    readonly jobId: string,
    cause: unknown,
  ) {
    super(describeAutomationRestError(cause));
  }
}

export interface AutomationRestClient {
  readOptions(resource: AutomationResource, profile: string, jobId?: string): Promise<AutomationOption[]>;
  save(draft: CronJobCreateDraft, original?: CronJobItem): Promise<string>;
  control(job: CronJobItem, operation: 'pause' | 'resume' | 'trigger' | 'cancel' | 'remove'): Promise<unknown>;
  fetchJobs(profile?: string): Promise<AutomationRestJobsResult>;
  runJob(jobId: string, profile?: string): Promise<unknown>;
  fetchBlueprints(profile?: string): Promise<AutomationRestBlueprintsResult>;
  toggleSkill(options: { name: string; enabled: boolean; profile?: string; path?: string }): Promise<unknown>;
  searchSkillsHub(options: { query: string; source?: string; limit?: number; profile?: string }): Promise<unknown>;
}

export function createAutomationRestClient(deps: AutomationRestDeps): AutomationRestClient {
  const callProxy = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    options?: { params?: Record<string, string>; body?: unknown },
  ): Promise<unknown> => {
    try {
      return await deps.proxy({
        baseUrl: deps.baseUrl,
        path,
        method,
        ...(deps.ticket ? { ticket: deps.ticket } : {}),
        ...(options?.params ? { params: options.params } : {}),
        ...(options?.body !== undefined ? { body: options.body } : {}),
      });
    } catch (err) {
      throw parseAutomationRestError(err, path);
    }
  };

  const jobPath = (id: string) => '/api/cron/jobs/' + encodeURIComponent(id);
  return {
    async control(job, operation) {
      const path = jobPath(job.jobId);
      const result = await callProxy(
        operation === 'remove' ? 'DELETE' : 'POST',
        operation === 'remove' ? path : path + '/' + operation,
        { params: { profile: job.profile } },
      );
      if (operation === 'cancel' && asRecord(result)?.cancelled === false)
        throw new Error(readStringProp(asRecord(result), ['reason', 'message']) || 'cancelled: false');
      return result;
    },
    async readOptions(resource, profile, jobId) {
      const paths = {
        runs: jobPath(jobId ?? '') + '/runs',
        delivery: '/api/cron/delivery-targets',
        skills: '/api/skills',
        tools: '/api/tools/toolsets',
        model: '/api/model/options',
      };
      const raw = await callProxy('GET', paths[resource], {
        params: resource === 'runs' ? { profile, limit: '20' } : { profile },
      });
      if (resource === 'model' && Array.isArray(asRecord(raw)?.providers)) {
        return normalizeModelCatalog(raw).map(({ id, displayName, providerSlug }) => ({
          id,
          name: displayName,
          provider: providerSlug,
        }));
      }
      const key = { runs: 'runs', delivery: 'targets', tools: 'toolsets', skills: 'skills', model: 'models' }[
        resource
      ];
      const items = Array.isArray(raw) ? raw : asRecord(raw)?.[key];
      if (!Array.isArray(items)) throw new Error(paths[resource]);
      return items.flatMap((item, i) => {
        if (typeof item === 'string') return [{ id: item, name: item }];
        const row = asRecord(item);
        if (!row) return [];
        const id = readStringProp(row, ['id', 'name', 'slug', 'session_id']) ?? String(i);
        const timestamp = (value: unknown) =>
          typeof value === 'number' ? value * (value > 1e12 ? 1 : 1000) : Date.parse(String(value));
        const time = timestamp(row.started_at);
        const duration = timestamp(row.ended_at) - time;
        const revokedReason =
          resource === 'skills' && typeof row.revoked === 'string' && row.revoked.trim()
            ? row.revoked.trim()
            : undefined;
        const revoked =
          resource === 'skills' && (row.revoked === true || Boolean(revokedReason))
            ? true
            : undefined;
        return [
          {
            id,
            name: readStringProp(row, ['name', 'title', 'label']) ?? id,
            description: readStringProp(row, ['error', 'preview', 'description', 'summary', 'home_env_var']),
            missingHome: row.home_target_set === false,
            sessionId:
              readStringProp(row, ['session_id']) ??
              (row.id && row.source !== 'cron_output' && !row.output_only ? String(row.id) : undefined),
            time,
            duration: Number(row.duration_ms ?? duration),
            status: resource === 'runs' ? historyStatus(row) : undefined,
            delivery: readStringProp(row, ['delivery_error'])
              ? 'delivery_failed'
              : readStringProp(row, ['delivery_status']),
            ...(revoked ? { revoked } : {}),
            ...(revokedReason ? { revokedReason } : {}),
          },
        ];
      });
    },
    async save(draft, original) {
      const options = draft.options ?? cronOptions();
      const params = { profile: original?.profile ?? draft.profile };
      const body = {
        ...options,
        name: draft.name,
        prompt: draft.prompt,
        deliver: draft.deliver,
        schedule: draft.schedule,
        repeat: draft.repeat ? Number(draft.repeat) : null,
        continuity: Boolean(draft.continuity),
      };
      // Older dashboards ignore advanced fields on POST. Stage those jobs paused,
      // then configure them in place before enabling their first execution.
      const {
        failure_deliver,
        monitor_url,
        monitor_script,
        interpreter,
        reasoning_effort,
        pinned,
        attach_to_session,
        wrap_response,
      } = body;
      const additional = {
        failure_deliver,
        monitor_url,
        monitor_script,
        interpreter,
        reasoning_effort,
        pinned,
        attach_to_session,
        wrap_response,
      };
      const extras = Object.fromEntries(
        Object.entries(additional).filter(([k, v]) => v != null && (v !== false || k === 'wrap_response')),
      );
      // Dashboard versions which collapse [] into null would silently grant all tools.
      // Keep an existing empty restriction by omitting it and reject unsafe transitions.
      if (options.enabled_toolsets?.length === 0 && original?.options?.enabled_toolsets?.length !== 0) {
        throw new Error('Unsupported cron option: enabled_toolsets=[]');
      }
      const staged = Boolean(Object.keys(extras).length);
      let id = original?.jobId;
      if (!original) {
        const raw = asRecord(
          draft.blueprint
            ? await callProxy('POST', '/api/cron/blueprints/instantiate', { params, body: draft.blueprint })
            : await callProxy('POST', '/api/cron/jobs', {
                params,
                body: { ...body, paused: draft.paused || staged },
              }),
        );
        const created = asRecord(raw?.job) ?? raw;
        id = readStringProp(created, ['id', 'job_id']);
        // Native instances take only the schema slots. Apply user overrides to that same job.
        if (id && draft.blueprint) {
          const updates: Record<string, string> = {};
          if (draft.name && draft.name !== created?.name) updates.name = draft.name;
          if (draft.deliver && draft.deliver !== (created?.deliver ?? 'local')) updates.deliver = draft.deliver;
          if (Object.keys(updates).length) {
            try {
              await callProxy('PUT', jobPath(id), { params, body: { updates } });
            } catch (error) {
              throw new PartialCronSave(id, error);
            }
          }
        }
      }
      if (!id) throw new Error('Missing job id');
      if (draft.blueprint) return id;
      const path = jobPath(id);
      try {
        const updates: Record<string, unknown> = original ? { ...body } : extras;
        if (original) {
          // Sending even an unchanged timezone causes the scheduler to reset its pending slot.
          const previous: Record<string, unknown> = {
            ...original.options,
            name: original.name,
            prompt: original.promptFull,
            deliver: original.deliver || 'local',
            repeat: original.repeat,
            schedule: original.schedule,
            continuity: original.continuity,
          };
          for (const [key, value] of Object.entries(updates)) {
            if (JSON.stringify(value) === JSON.stringify(previous[key])) delete updates[key];
          }
          if (draft.paused && original.enabled) await callProxy('POST', path + '/pause', { params });
        }
        if (updates.pinned && !updates.model) {
          delete updates.model;
          delete updates.provider;
        }
        // 上游 _DASHBOARD_UPDATABLE_FIELDS 严格白名单不包含 continuity，PUT 携带会触发 HTTP 400
        delete updates.continuity;
        if (Object.keys(updates).length) {
          const row = asRecord(await callProxy('PUT', path, { params, body: { updates } }));
          for (const [key, value] of Object.entries(updates)) {
            if (key === 'pinned' && row && Boolean(row.model) === value) continue;
            if (key in additional && JSON.stringify(row?.[key] ?? null) !== JSON.stringify(value)) {
              throw new Error('Unsupported cron option: ' + key);
            }
          }
        }
        if (!draft.paused && (original ? !original.enabled : staged))
          await callProxy('POST', path + '/resume', { params });
        return id;
      } catch (error) {
        if (original) throw error;
        throw new PartialCronSave(id, error);
      }
    },
    async fetchJobs(profile?: string): Promise<AutomationRestJobsResult> {
      const cleanProfile = profile && profile !== 'all' ? profile.trim() : '';
      const raw = await callProxy('GET', '/api/cron/jobs', {
        ...(cleanProfile ? { params: { profile: cleanProfile } } : {}),
      });
      return normalizeJobsEnvelope(raw);
    },

    async runJob(jobId: string, profile?: string): Promise<unknown> {
      const cleanId = jobId.trim();
      const cleanProfile = profile && profile !== 'all' ? profile.trim() : '';
      return callProxy('POST', `/api/cron/jobs/${encodeURIComponent(cleanId)}/trigger`, {
        ...(cleanProfile ? { params: { profile: cleanProfile } } : {}),
      });
    },

    async fetchBlueprints(profile?: string): Promise<AutomationRestBlueprintsResult> {
      const cleanProfile = profile && profile !== 'all' ? profile.trim() : '';
      const query = cleanProfile ? { params: { profile: cleanProfile } } : undefined;
      try {
        const raw = await callProxy('GET', '/api/cron/blueprints', query);
        return {
          blueprints: normalizeBlueprintsEnvelope(raw),
          sourceEndpoint: '/api/cron/blueprints',
        };
      } catch (primaryErr) {
        if (!isAutomationRestEndpointMissing(primaryErr)) {
          throw primaryErr;
        }
        const fallbackRaw = await callProxy('GET', '/api/blueprints', query);
        return {
          blueprints: normalizeBlueprintsEnvelope(fallbackRaw),
          sourceEndpoint: '/api/blueprints',
        };
      }
    },

    async toggleSkill(options): Promise<unknown> {
      const cleanProfile = options.profile?.trim() || '';
      const path = '/api/skills/toggle';
      try {
        return await callProxy('PUT', path, {
          ...(cleanProfile ? { params: { profile: cleanProfile } } : {}),
          body: {
            name: options.name,
            enabled: options.enabled,
            ...(cleanProfile ? { profile: cleanProfile } : {}),
            ...(options.path ? { path: options.path } : {}),
          },
        });
      } catch (err) {
        const parsed = parseAutomationRestError(err, path);
        const skillsError = classifySkillsRestError(parsed, path);
        throw new AutomationRestError({
          message: skillsError.kind !== 'other' ? skillsError.userMessage : parsed.message,
          status: parsed.status,
          code: parsed.code,
          detail: parsed.detail,
          endpoint: path,
          skillsError,
        });
      }
    },

    async searchSkillsHub(options): Promise<unknown> {
      const path = '/api/skills/hub/search';
      const params: Record<string, string> = {
        q: options.query,
        ...(options.source ? { source: options.source } : {}),
        ...(options.limit !== undefined ? { limit: String(options.limit) } : {}),
        ...(options.profile?.trim() ? { profile: options.profile.trim() } : {}),
      };
      try {
        return await callProxy('GET', path, { params });
      } catch (err) {
        const parsed = parseAutomationRestError(err, path);
        const skillsError = classifySkillsRestError(parsed, path);
        throw new AutomationRestError({
          message: skillsError.kind !== 'other' ? skillsError.userMessage : parsed.message,
          status: parsed.status,
          code: parsed.code,
          detail: parsed.detail,
          endpoint: path,
          skillsError,
        });
      }
    },
  };
}
