/**
 * Skills Revoked & Deprecated Hub Source Compatibility Layer
 * (packages/core/src/settings/skillsCompat.ts)
 *
 * 【设计意图 (Why)】
 *   上游 Hermes Agent v1.1.2 在 REST 与 RPC 两条通道上语义完全独立：
 *     - REST: `GET /api/skills` 携带可选 `revoked` 字符串/布尔；`PUT /api/skills/toggle`
 *       对已撤回技能返回 HTTP `409`；`GET /api/skills/hub/search` 对已下线源
 *       (`skills.sh` / `clawhub`) 返回 HTTP `400`。
 *     - RPC (`skills.manage`): 通过 JSON-RPC error 载荷返回撤回/下线拒绝或 `-32601`，
 *       绝不可把 JSON-RPC 错误码与 HTTP 409/400 状态码混为一谈。
 */

import { coreT } from '../i18n/coreMessages.js';
import type { AppLang } from '../i18n/locales.js';
import {
  sanitizeCapabilityNoticeText,
  type CapabilityUnavailableReason,
} from '../gateway/capabilityFeedback.js';

export type SkillsErrorChannel = 'rest' | 'rpc';

export type SkillsErrorKind =
  | 'skill-revoked'
  | 'hub-source-deprecated'
  | 'method-unsupported'
  | 'other';

export interface RestSkillRow {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly enabled: boolean;
  readonly revoked: boolean;
  readonly revokedReason?: string;
}

export interface ClassifiedSkillsError {
  readonly channel: SkillsErrorChannel;
  readonly kind: SkillsErrorKind;
  readonly status?: number;
  readonly rpcCode?: number;
  readonly deprecatedSource?: 'skills.sh' | 'clawhub';
  readonly detail: string;
  readonly userMessage: string;
  readonly capabilityReason?: CapabilityUnavailableReason;
}

const DEPRECATED_SKILLS_SH_RE = /\bskills\.sh\b|\bskills-sh\b/i;
const DEPRECATED_CLAWHUB_RE = /\bclawhub\b/i;
const DEPRECATED_HUB_NOTICE_RE =
  /no longer sources skills from|deprecated|excluded registry|unsearched/i;
const REVOKED_TEXT_RE = /\brevoked\b|\bskill_revoked\b/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readTrimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseJsonDetailFromMessage(raw: string): string {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return '';
  try {
    const parsed = asRecord(JSON.parse(raw.slice(start, end + 1)));
    return (
      readTrimmed(parsed?.detail) ||
      readTrimmed(parsed?.message) ||
      readTrimmed(parsed?.error)
    );
    // gate-degrade: 非 JSON 尾缀按原文保留，不抛出解析异常
  } catch {
    return '';
  }
}

function detectDeprecatedSource(text: string): 'skills.sh' | 'clawhub' | undefined {
  if (DEPRECATED_SKILLS_SH_RE.test(text)) return 'skills.sh';
  if (DEPRECATED_CLAWHUB_RE.test(text)) return 'clawhub';
  return undefined;
}

/**
 * 归一化 REST `GET /api/skills` 响应，保留可选 `revoked` 布尔态与 `revokedReason` 撤回原因。
 */
export function normalizeRestSkillsList(raw: unknown): RestSkillRow[] {
  const root = asRecord(raw);
  const list = Array.isArray(raw) ? raw : Array.isArray(root?.skills) ? root.skills : [];
  const rows: RestSkillRow[] = [];

  for (const item of list) {
    if (typeof item === 'string') {
      const name = item.trim();
      if (name) {
        rows.push({ id: name, name, enabled: true, revoked: false });
      }
      continue;
    }
    const row = asRecord(item);
    if (!row) continue;
    const name = readTrimmed(row.name) || readTrimmed(row.id) || readTrimmed(row.slug);
    if (!name) continue;
    const id = readTrimmed(row.id) || name;
    const rawRevoked = row.revoked;
    const revokedReason = typeof rawRevoked === 'string' ? rawRevoked.trim() : '';
    const revoked = rawRevoked === true || revokedReason.length > 0;
    const description = readTrimmed(row.description) || undefined;
    rows.push({
      id,
      name,
      ...(description ? { description } : {}),
      enabled: revoked ? false : row.enabled !== false,
      revoked,
      ...(revokedReason ? { revokedReason } : {}),
    });
  }

  return rows;
}

/**
 * REST 通道技能错误分类：
 * 精确识别 `PUT /api/skills/toggle` HTTP 409（技能已撤回）与
 * `GET /api/skills/hub/search` HTTP 400（已下线 skills.sh / ClawHub），
 * 绝不归因于网关版本过低。
 */
export function classifySkillsRestError(
  err: unknown,
  endpoint = '',
  lang?: AppLang,
): ClassifiedSkillsError {
  const rec = asRecord(err);
  const rawMessage =
    err instanceof Error
      ? err.message
      : readTrimmed(rec?.detail) || readTrimmed(rec?.message) || readTrimmed(rec?.error) || String(err ?? '');
  const jsonDetail = parseJsonDetailFromMessage(rawMessage);
  const detail = readTrimmed(rec?.detail) || jsonDetail || rawMessage;

  let status =
    typeof rec?.status === 'number' && Number.isFinite(rec.status)
      ? rec.status
      : typeof rec?.statusCode === 'number' && Number.isFinite(rec.statusCode)
        ? rec.statusCode
        : 0;
  if (status === 0) {
    const match = /\b([45]\d{2})\b/.exec(rawMessage);
    if (match) status = Number.parseInt(match[1]!, 10);
  }

  const targetPath = (endpoint || readTrimmed(rec?.endpoint)).toLowerCase();
  const isTogglePath = !targetPath || targetPath.includes('/skills/toggle');
  const isHubSearchPath = !targetPath || targetPath.includes('/skills/hub');

  if (status === 409 && isTogglePath) {
    const safeReason = sanitizeCapabilityNoticeText(detail);
    return {
      channel: 'rest',
      kind: 'skill-revoked',
      status,
      detail,
      userMessage: safeReason
        ? coreT('skills.revokedWithReason', { reason: safeReason }, lang)
        : coreT('skills.revokedGeneric', undefined, lang),
      capabilityReason: 'backend-disabled',
    };
  }

  const deprecatedSource = detectDeprecatedSource(detail);
  if (status === 400 && isHubSearchPath && (deprecatedSource || DEPRECATED_HUB_NOTICE_RE.test(detail))) {
    const sourceLabel = deprecatedSource === 'clawhub' ? 'ClawHub' : deprecatedSource ?? 'hub';
    return {
      channel: 'rest',
      kind: 'hub-source-deprecated',
      status,
      ...(deprecatedSource ? { deprecatedSource } : {}),
      detail,
      userMessage: coreT('skills.hubDeprecated', { source: sourceLabel }, lang),
      capabilityReason: 'backend-disabled',
    };
  }

  const safeOther = sanitizeCapabilityNoticeText(detail);
  return {
    channel: 'rest',
    kind: 'other',
    ...(status > 0 ? { status } : {}),
    detail,
    userMessage: safeOther || coreT('rpc.unknownError', undefined, lang),
  };
}

/**
 * RPC 通道（`skills.manage`）错误分类：
 * 严格按 JSON-RPC `code` / `message` / `data` 解析撤回与下线拒绝，
 * 绝不将 HTTP 409/400 状态码语义混用到 JSON-RPC 错误码。
 */
export function classifySkillsRpcError(err: unknown, lang?: AppLang): ClassifiedSkillsError {
  const rec = asRecord(err);
  const data = asRecord(rec?.data);
  const rpcCode =
    typeof rec?.code === 'number' && Number.isFinite(rec.code) ? rec.code : undefined;
  const detail =
    readTrimmed(data?.detail) ||
    readTrimmed(data?.message) ||
    readTrimmed(rec?.message) ||
    (err instanceof Error ? err.message : String(err ?? ''));
  const dataReason = `${readTrimmed(data?.reason)} ${readTrimmed(data?.code)}`;

  if (rpcCode === -32601) {
    return {
      channel: 'rpc',
      kind: 'method-unsupported',
      rpcCode,
      detail,
      userMessage: coreT('skills.rpcUnsupported', undefined, lang),
      capabilityReason: 'backend-disabled',
    };
  }

  if (REVOKED_TEXT_RE.test(dataReason) || REVOKED_TEXT_RE.test(detail)) {
    const safeReason = sanitizeCapabilityNoticeText(detail);
    return {
      channel: 'rpc',
      kind: 'skill-revoked',
      ...(rpcCode !== undefined ? { rpcCode } : {}),
      detail,
      userMessage: safeReason
        ? coreT('skills.revokedWithReason', { reason: safeReason }, lang)
        : coreT('skills.revokedGeneric', undefined, lang),
      capabilityReason: 'backend-disabled',
    };
  }

  const deprecatedSource = detectDeprecatedSource(`${dataReason} ${detail}`);
  if (
    deprecatedSource ||
    /HUB_SOURCE_DEPRECATED/i.test(dataReason) ||
    DEPRECATED_HUB_NOTICE_RE.test(detail)
  ) {
    const sourceLabel = deprecatedSource === 'clawhub' ? 'ClawHub' : deprecatedSource ?? 'hub';
    return {
      channel: 'rpc',
      kind: 'hub-source-deprecated',
      ...(rpcCode !== undefined ? { rpcCode } : {}),
      ...(deprecatedSource ? { deprecatedSource } : {}),
      detail,
      userMessage: coreT('skills.hubDeprecated', { source: sourceLabel }, lang),
      capabilityReason: 'backend-disabled',
    };
  }

  const safeOther = sanitizeCapabilityNoticeText(detail);
  return {
    channel: 'rpc',
    kind: 'other',
    ...(rpcCode !== undefined ? { rpcCode } : {}),
    detail,
    userMessage: safeOther || coreT('rpc.unknownError', undefined, lang),
  };
}
