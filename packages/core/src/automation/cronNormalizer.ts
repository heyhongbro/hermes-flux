/**
 * 定时任务数据归一化、筛选排序与表单校验 (packages/core/src/automation/cronNormalizer.ts)
 *
 * 【设计意图 (Why)】
 *   将网关 `cron.manage` 返回的弱约束 JSON 统一收敛为强类型 `CronJobItem`，
 *   提取统计指标、状态筛选与新建草稿校验，使桌面端与移动端零分歧复用同一套状态判定。
 *
 * 【约束与规则 (Rules)】
 *   - 在边界做完宽松类型收窄后，内部只消费 `CronJobItem`；
 *   - 绝不在本模块硬编码自然语言提示。
 */

import { validateCronSchedule } from './cronSchedule.js';
import type {
  AutomationSummaryMetrics,
  CronJobCreateDraft,
  CronJobItem,
  CronJobStatus,
  CronJobValidationErrors,
} from './types.js';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    }
  }
  return out;
}

function deriveJobStatus(
  enabled: boolean,
  stateStr: string | null,
  lastStatus: string | null,
  lastError: string | null,
  lastFireError: string | null,
  lastDeliveryError: string | null,
  pausedAt: string | null,
): CronJobStatus {
  const lowerState = (stateStr || '').toLowerCase();
  const lowerLast = (lastStatus || '').toLowerCase();
  if (lowerState === 'completed' || lowerState === 'done') return 'completed';
  if (!enabled || lowerState === 'paused' || lowerState === 'disabled' || Boolean(pausedAt)) {
    return 'paused';
  }
  if (
    Boolean(lastError) ||
    Boolean(lastFireError) ||
    Boolean(lastDeliveryError) ||
    lowerLast === 'error' ||
    lowerLast === 'failed'
  ) {
    return 'error';
  }
  return 'active';
}

const NON_NUMERIC_UNLIMITED_REPEATS = new Set(['forever', 'unlimited', 'none', 'infinite', 'null', '0']);

/**
 * 规范化网关返回的重复次数上限字段：
 * 真实 Hermes 网关可能下发 `'forever'` / `'0'` / `{ times: null }` 等哨兵值，
 * 非正整数语义统一收口为 `null`（不限次），仅保留正整数次数或进度比值字符串（如 `'1/5'`）。
 */
function normalizeCronRepeat(raw: unknown): number | string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const lower = trimmed.toLowerCase();
    if (NON_NUMERIC_UNLIMITED_REPEATS.has(lower)) return null;
    if (lower === 'once') return 1;
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
    }
    return trimmed;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const times = (raw as Record<string, unknown>).times;
    if (typeof times === 'number' && Number.isInteger(times) && times >= 1) {
      return times;
    }
    if (typeof times === 'string' && /^\d+$/.test(times.trim())) {
      const parsed = Number(times.trim());
      return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
    }
    return null;
  }
  return null;
}

export function automationJobKey(job: Pick<CronJobItem, 'gatewayId' | 'profile' | 'jobId'>): string {
  return job.gatewayId ? JSON.stringify([job.gatewayId, job.profile, job.jobId]) : job.jobId;
}

export function cronOptions(row: Record<string, unknown> = {}) {
  const skills = readStringArray(row.skills);
  const single = readOptionalString(row.skill);
  return {
    timezone: readOptionalString(row.timezone),
    skills: skills.length || !single ? skills : [single],
    failure_deliver: readOptionalString(row.failure_deliver),
    enabled_toolsets: Array.isArray(row.enabled_toolsets) ? readStringArray(row.enabled_toolsets) : null,
    context_from: readStringArray(row.context_from),
    no_agent: Boolean(row.no_agent),
    script: readOptionalString(row.script),
    interpreter: readOptionalString(row.interpreter),
    monitor_script: readOptionalString(row.monitor_script),
    monitor_url: readOptionalString(row.monitor_url),
    model: readOptionalString(row.model),
    provider: readOptionalString(row.provider),
    pinned: Boolean(row.pinned ?? row.model),
    base_url: readOptionalString(row.base_url),
    reasoning_effort: readOptionalString(row.reasoning_effort),
    workdir: readOptionalString(row.workdir),
    attach_to_session: Boolean(row.attach_to_session),
    catch_up: typeof row.catch_up === 'boolean' ? row.catch_up : null,
    wrap_response: typeof row.wrap_response === 'boolean' ? row.wrap_response : null,
    grace_minutes: typeof row.grace_minutes === 'number' ? row.grace_minutes : null,
    paused_reason: readOptionalString(row.paused_reason),
  };
}

export function normalizeCronJobRow(raw: unknown, fallbackProfile = 'default'): CronJobItem | null {
  const row = asRecord(raw);
  if (!row) return null;

  const jobId = readOptionalString(row.job_id) ?? readOptionalString(row.id) ?? readOptionalString(row.name);
  if (!jobId) return null;

  const name = readOptionalString(row.name) ?? jobId;
  const profile =
    readOptionalString(row.profile) ??
    readOptionalString(row.profile_name) ??
    (fallbackProfile.trim() || 'default');
  const spec = asRecord(row.schedule);
  const schedule =
    readOptionalString(row.schedule) ??
    readOptionalString(spec?.expr) ??
    readOptionalString(spec?.run_at) ??
    (spec?.minutes ? `every ${spec.minutes}m` : (readOptionalString(spec?.display) ?? ''));
  const promptFull = readOptionalString(row.prompt) ?? readOptionalString(row.prompt_preview) ?? '';
  const promptPreview =
    readOptionalString(row.prompt_preview) ??
    (promptFull.length > 140 ? `${promptFull.slice(0, 140)}...` : promptFull);

  const stateStr = readOptionalString(row.state);
  const pausedAt = readOptionalString(row.paused_at);
  const enabled =
    typeof row.enabled === 'boolean'
      ? row.enabled
      : stateStr?.toLowerCase() !== 'paused' && stateStr?.toLowerCase() !== 'disabled' && !pausedAt;

  const lastStatus = readOptionalString(row.last_status);
  const lastError = readOptionalString(row.last_error);
  const lastFireError = readOptionalString(row.last_fire_error);
  const lastDeliveryError = readOptionalString(row.last_delivery_error);

  const status = deriveJobStatus(
    enabled,
    stateStr,
    lastStatus,
    lastError,
    lastFireError,
    lastDeliveryError,
    pausedAt,
  );

  const repeat = normalizeCronRepeat(row.repeat);

  return {
    jobId,
    ...(readOptionalString(row.icon) ? { icon: String(row.icon).trim() } : {}),
    options: cronOptions(row),
    previewOnly: typeof row.prompt !== 'string' && Boolean(promptPreview),
    live: readOptionalString(asRecord(row.live_execution)?.status) ?? undefined,
    externalScheduler: Boolean(row.external_scheduler),
    overdue: Boolean(row.overdue),
    heartbeatAge: Number(row.scheduler_heartbeat_age_s ?? 0),
    failureStreak: Number(row.failure_streak ?? 0),
    completedRuns: Number(asRecord(row.repeat)?.completed ?? 0),
    name,
    profile,
    schedule,
    promptPreview,
    promptFull,
    enabled,
    status,
    skill: readOptionalString(row.skill),
    skills: readStringArray(row.skills),
    model: readOptionalString(row.model),
    provider: readOptionalString(row.provider),
    deliver: readOptionalString(row.deliver),
    repeat,
    continuity: Boolean(row.continuity),
    workdir: readOptionalString(row.workdir),
    nextRunAt: readOptionalString(row.next_run_at),
    lastRunAt: readOptionalString(row.last_run_at),
    lastStatus,
    lastError,
    lastFireError,
    lastDeliveryError,
    pausedAt,
    pausedReason: readOptionalString(row.paused_reason),
    noAgent: Boolean(row.no_agent),
    attachToSession: Boolean(row.attach_to_session),
    script: readOptionalString(row.script),
    monitorScript: readOptionalString(row.monitor_script),
  };
}

export function normalizeCronListResult(
  raw: unknown,
  fallbackProfile = 'default',
): {
  readonly jobs: CronJobItem[];
  readonly gatewayRunning?: boolean;
  readonly warning?: string;
} {
  const root = asRecord(raw);
  if (!root) {
    return { jobs: [] };
  }
  const rawJobs = Array.isArray(root.jobs) ? root.jobs : Array.isArray(root.items) ? root.items : [];
  const jobs: CronJobItem[] = [];
  const seen = new Set<string>();
  for (const entry of rawJobs) {
    const normalized = normalizeCronJobRow(entry, fallbackProfile);
    if (!normalized) continue;
    const key = `${normalized.profile.toLowerCase()}::${normalized.jobId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    jobs.push(normalized);
  }
  return {
    jobs,
    gatewayRunning: typeof root.gateway_running === 'boolean' ? root.gateway_running : undefined,
    warning: readOptionalString(root.warning) ?? undefined,
  };
}

/** 跨 Profile 聚合并按 profile+jobId 大小写不敏感去重，缺省 profile 时回填所属批次名。 */
export function mergeMultiProfileCronJobs(
  batches: readonly { readonly profile: string; readonly jobs: readonly CronJobItem[] }[],
): CronJobItem[] {
  const merged: CronJobItem[] = [];
  const seen = new Set<string>();
  for (const batch of batches) {
    const batchProfile = batch.profile.trim() || 'default';
    for (const job of batch.jobs) {
      const resolvedProfile = job.profile.trim() || batchProfile;
      const key = `${resolvedProfile.toLowerCase()}::${job.jobId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(resolvedProfile === job.profile ? job : { ...job, profile: resolvedProfile });
    }
  }
  return merged;
}

export function parseTimestampMs(isoOrNum: string | number | null | undefined): number | null {
  if (typeof isoOrNum === 'number') {
    return Number.isFinite(isoOrNum) ? isoOrNum : null;
  }
  if (typeof isoOrNum !== 'string' || !isoOrNum.trim()) return null;
  const parsed = Date.parse(isoOrNum);
  return Number.isFinite(parsed) ? parsed : null;
}

export function computeAutomationMetrics(jobs: readonly CronJobItem[], nowMs?: number): AutomationSummaryMetrics {
  let active = 0;
  let paused = 0;
  let error = 0;
  let nextFireJobId: string | null = null;
  let nextFireJobName: string | null = null;
  let nextFireAtMs: number | null = null;

  for (const job of jobs) {
    if (job.status === 'error') {
      error += 1;
      active += 1;
    } else if (job.status === 'active') {
      active += 1;
    } else if (job.status === 'paused') {
      paused += 1;
    }

    if (job.enabled && job.nextRunAt) {
      const candidateMs = parseTimestampMs(job.nextRunAt);
      if (candidateMs !== null && (nowMs === undefined || candidateMs >= nowMs - 60_000)) {
        if (nextFireAtMs === null || candidateMs < nextFireAtMs) {
          nextFireAtMs = candidateMs;
          nextFireJobId = job.jobId;
          nextFireJobName = job.name;
        }
      }
    }
  }

  return {
    total: jobs.length,
    active,
    paused,
    error,
    nextFireJobId,
    nextFireJobName,
    nextFireAtMs,
  };
}

export function filterCronJobs(
  jobs: readonly CronJobItem[],
  filter: {
    readonly query?: string;
    readonly status?: 'all' | 'active' | 'paused' | 'error';
    readonly profile?: string;
  },
): CronJobItem[] {
  const needle = (filter.query || '').trim().toLowerCase();
  const profileNeedle = (filter.profile || '').trim().toLowerCase();
  const statusFilter = filter.status ?? 'all';

  return jobs.filter((job) => {
    if (profileNeedle && profileNeedle !== 'all' && job.profile.toLowerCase() !== profileNeedle) {
      return false;
    }
    if (statusFilter === 'active' && job.status !== 'active' && job.status !== 'error') {
      return false;
    }
    if (statusFilter === 'paused' && job.status !== 'paused') {
      return false;
    }
    if (statusFilter === 'error' && job.status !== 'error') {
      return false;
    }
    if (!needle) return true;
    const haystack = [
      job.name,
      job.jobId,
      job.profile,
      job.schedule,
      job.promptPreview,
      job.promptFull,
      job.skill ?? '',
      ...job.skills,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(needle);
  });
}

const STATUS_PRIORITY: Readonly<Record<CronJobStatus, number>> = {
  error: 0,
  active: 1,
  paused: 2,
  completed: 3,
};

export function sortCronJobs(jobs: readonly CronJobItem[]): CronJobItem[] {
  return [...jobs].sort((a, b) => {
    const statusDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
    if (statusDiff !== 0) return statusDiff;
    const nextA = parseTimestampMs(a.nextRunAt);
    const nextB = parseTimestampMs(b.nextRunAt);
    if (nextA !== null && nextB !== null && nextA !== nextB) {
      return nextA - nextB;
    }
    if (nextA !== null && nextB === null) return -1;
    if (nextA === null && nextB !== null) return 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

export function validateCronJobDraft(draft: CronJobCreateDraft): {
  readonly valid: boolean;
  readonly errors: CronJobValidationErrors;
} {
  const errors: CronJobValidationErrors = {};
  if (!draft.name.trim()) {
    errors.name = 'required';
  }
  const scheduleCheck = validateCronSchedule(draft.schedule);
  if (!scheduleCheck.valid) {
    errors.schedule = scheduleCheck.reason ?? 'invalid_syntax';
  }
  if (!draft.prompt.trim() && !draft.options?.script && !draft.options?.skills.length) {
    errors.prompt = 'required';
  }
  if (draft.repeat !== undefined && draft.repeat.trim() !== '') {
    const parsed = Number(draft.repeat.trim());
    if (!Number.isInteger(parsed) || parsed < 1) {
      errors.repeat = 'invalid_repeat';
    }
  }
  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}
