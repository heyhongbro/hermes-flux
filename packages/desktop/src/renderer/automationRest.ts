/**
 * 定时任务与蓝图看板 REST 适配器 (automationRest.ts)
 *
 * 【设计意图 (Why)】
 *   网关蓝图目录 (`GET /api/cron/blueprints` / `/api/blueprints`) 与旧版本兼容接口
 *   (`GET /api/cron/jobs`、`POST /api/cron/jobs/:id/run`) 走 HTTP REST 通道，
 *   复用宿主提供的 `httpProxy` 传输网关请求与错误拆解。
 *
 * 【约束与规则 (Rules)】
 *   - 保持严格类型校验，严禁类型逃逸；
 *   - 404/405/501 等“端点尚未上线”信号必须由上层识别并平滑降级，不得破坏核心看板。
 */

import type { t as uiT } from '@hermes-flux/ui';

export interface AutomationHttpProxyOptions {
  baseUrl: string;
  path: string;
  method?: string;
  token?: string;
  ticket?: string;
  body?: unknown;
  params?: Record<string, string>;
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

  constructor(options: {
    message: string;
    status: number;
    code?: string;
    detail?: string;
    endpoint: string;
  }) {
    super(options.message);
    this.name = 'AutomationRestError';
    this.status = options.status;
    this.code = options.code;
    this.detail = options.detail;
    this.endpoint = options.endpoint;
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
  const detail =
    readStringProp(parsedBody, ['detail', 'message', 'error']) ??
    readStringProp(record, ['detail']);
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

export interface AutomationRestClient {
  fetchJobs(profile?: string): Promise<AutomationRestJobsResult>;
  runJob(jobId: string, profile?: string): Promise<unknown>;
  fetchBlueprints(profile?: string): Promise<AutomationRestBlueprintsResult>;
}

export function createAutomationRestClient(deps: AutomationRestDeps): AutomationRestClient {
  const callProxy = async (
    method: 'GET' | 'POST',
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

  return {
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
      return callProxy('POST', `/api/cron/jobs/${encodeURIComponent(cleanId)}/run`, {
        ...(cleanProfile ? { body: { profile: cleanProfile } } : {}),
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
  };
}
