/**
 * Cron 表达式解析、校验与下一次触发时间推算 (packages/core/src/automation/cronSchedule.ts)
 *
 * 【设计意图 (Why)】
 *   纯函数校验标准 5 段式 Cron 与 Hermes 常见简写（`@daily`/`@hourly`/`every Nm`），
 *   产出结构化语义描述与未来 N 次触发时间，杜绝界面直接拼接不可读的原始表达式。
 *
 * 【约束与规则 (Rules)】
 *   - 严禁在 core 中硬编码自然语言文案；语义由 `CronScheduleDescriptor` 结构输出，UI 侧走 `t()`；
 *   - 推算未来触发时间设有确定性步进上限，防止非法组合（如 2 月 31 日）死循环。
 */

import type { CronScheduleDescriptor, RelativeFireDelta, SchedulePreset } from './types.js';

export const CRON_SCHEDULE_PRESETS: readonly SchedulePreset[] = Object.freeze([
  { id: 'hourly', cron: '0 * * * *', labelKey: 'automation.presetHourly' },
  { id: 'weekdays_morning', cron: '0 8 * * 1-5', labelKey: 'automation.presetWeekdaysMorning' },
  { id: 'daily_morning', cron: '0 9 * * *', labelKey: 'automation.presetDailyMorning' },
  { id: 'nightly', cron: '0 2 * * *', labelKey: 'automation.presetNightly' },
  { id: 'weekly_monday', cron: '0 9 * * 1', labelKey: 'automation.presetWeeklyMonday' },
  { id: 'weekly_friday', cron: '0 17 * * 5', labelKey: 'automation.presetWeeklyFriday' },
]);

const ALIAS_TO_CRON: Readonly<Record<string, string>> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
};

const EVERY_RE = /^every\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i;

interface FieldBounds {
  readonly min: number;
  readonly max: number;
  readonly wrapSevenToZero?: boolean;
}

const CRON_FIELD_BOUNDS: readonly FieldBounds[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7, wrapSevenToZero: true },
];

type FieldValidation =
  | { readonly ok: true; readonly values: Set<number> }
  | { readonly ok: false; readonly reason: 'invalid_syntax' | 'out_of_range' };

function parseCronNumber(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseCronField(field: string, bounds: FieldBounds): FieldValidation {
  const parts = field.split(',');
  if (parts.length === 0) return { ok: false, reason: 'invalid_syntax' };
  const values = new Set<number>();

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) return { ok: false, reason: 'invalid_syntax' };

    const slashSegments = part.split('/');
    if (slashSegments.length > 2) return { ok: false, reason: 'invalid_syntax' };
    const rangeToken = slashSegments[0];
    let step = 1;
    if (slashSegments.length === 2) {
      const parsedStep = parseCronNumber(slashSegments[1]);
      if (parsedStep === null || parsedStep <= 0) {
        return { ok: false, reason: parsedStep === 0 ? 'out_of_range' : 'invalid_syntax' };
      }
      step = parsedStep;
    }

    let start: number;
    let end: number;
    if (rangeToken === '*') {
      start = bounds.min;
      end = bounds.max;
    } else if (rangeToken.includes('-')) {
      const rangeParts = rangeToken.split('-');
      if (rangeParts.length !== 2) return { ok: false, reason: 'invalid_syntax' };
      const lo = parseCronNumber(rangeParts[0]);
      const hi = parseCronNumber(rangeParts[1]);
      if (lo === null || hi === null) return { ok: false, reason: 'invalid_syntax' };
      if (lo < bounds.min || hi > bounds.max || lo > hi) {
        return { ok: false, reason: 'out_of_range' };
      }
      start = lo;
      end = hi;
    } else {
      const single = parseCronNumber(rangeToken);
      if (single === null) return { ok: false, reason: 'invalid_syntax' };
      if (single < bounds.min || single > bounds.max) {
        return { ok: false, reason: 'out_of_range' };
      }
      start = single;
      end = slashSegments.length === 2 ? bounds.max : single;
    }

    for (let v = start; v <= end; v += step) {
      values.add(bounds.wrapSevenToZero && v === 7 ? 0 : v);
    }
  }

  return values.size > 0 ? { ok: true, values } : { ok: false, reason: 'invalid_syntax' };
}

interface ParsedSchedule {
  readonly normalizedExpr: string;
  readonly intervalMs?: number;
  readonly minuteSet?: Set<number>;
  readonly hourSet?: Set<number>;
  readonly domSet?: Set<number>;
  readonly monthSet?: Set<number>;
  readonly dowSet?: Set<number>;
  readonly domWildcard?: boolean;
  readonly dowWildcard?: boolean;
  readonly fields?: readonly string[];
}

function parseScheduleInternal(
  expr: string,
):
  | { readonly ok: true; readonly parsed: ParsedSchedule }
  | { readonly ok: false; readonly reason: 'empty' | 'invalid_syntax' | 'out_of_range' } {
  const trimmed = expr.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };

  const everyMatch = EVERY_RE.exec(trimmed);
  if (everyMatch) {
    const qty = Number.parseInt(everyMatch[1], 10);
    if (!Number.isSafeInteger(qty) || qty <= 0) {
      return { ok: false, reason: 'out_of_range' };
    }
    const unit = everyMatch[2].toLowerCase();
    const mult = unit.startsWith('m') ? 60_000 : unit.startsWith('h') ? 3_600_000 : 86_400_000;
    return {
      ok: true,
      parsed: {
        normalizedExpr: trimmed,
        intervalMs: qty * mult,
      },
    };
  }

  const lower = trimmed.toLowerCase();
  const resolved = ALIAS_TO_CRON[lower] ?? trimmed;
  const fields = resolved.split(/\s+/);
  if (fields.length !== 5) {
    return { ok: false, reason: 'invalid_syntax' };
  }

  const parsedFields: Set<number>[] = [];
  for (let i = 0; i < 5; i += 1) {
    const res = parseCronField(fields[i], CRON_FIELD_BOUNDS[i]);
    if (!res.ok) return { ok: false, reason: res.reason };
    parsedFields.push(res.values);
  }

  return {
    ok: true,
    parsed: {
      normalizedExpr: resolved,
      minuteSet: parsedFields[0],
      hourSet: parsedFields[1],
      domSet: parsedFields[2],
      monthSet: parsedFields[3],
      dowSet: parsedFields[4],
      domWildcard: fields[2] === '*',
      dowWildcard: fields[4] === '*',
      fields,
    },
  };
}

export function validateCronSchedule(expr: string): {
  readonly valid: boolean;
  readonly reason?: 'empty' | 'invalid_syntax' | 'out_of_range';
} {
  const res = parseScheduleInternal(expr);
  return res.ok ? { valid: true } : { valid: false, reason: res.reason };
}

export function describeCronSchedule(expr: string): CronScheduleDescriptor {
  const raw = expr.trim();
  const everyMatch = EVERY_RE.exec(raw);
  if (everyMatch) {
    const interval = Number.parseInt(everyMatch[1], 10);
    const unit = everyMatch[2].toLowerCase();
    if (unit.startsWith('m')) return { kind: 'interval_minutes', interval, raw };
    if (unit.startsWith('h')) return { kind: 'interval_hours', interval, raw };
    return { kind: 'interval_days', interval, raw };
  }

  const lower = raw.toLowerCase();
  const normalized = ALIAS_TO_CRON[lower] ?? raw;
  const parts = normalized.split(/\s+/);
  if (parts.length !== 5) {
    return { kind: 'custom', raw };
  }

  const [minPart, hourPart, domPart, monthPart, dowPart] = parts;
  const stepMin = /^\*\/(\d+)$/.exec(minPart);
  if (stepMin && hourPart === '*' && domPart === '*' && monthPart === '*' && dowPart === '*') {
    return { kind: 'interval_minutes', interval: Number.parseInt(stepMin[1], 10), raw };
  }

  const stepHour = /^\*\/(\d+)$/.exec(hourPart);
  if (/^\d+$/.test(minPart) && stepHour && domPart === '*' && monthPart === '*' && dowPart === '*') {
    return {
      kind: 'interval_hours',
      minute: Number.parseInt(minPart, 10),
      interval: Number.parseInt(stepHour[1], 10),
      raw,
    };
  }

  const minNum = parseCronNumber(minPart);
  const hourNum = parseCronNumber(hourPart);
  if (minNum === null) {
    return { kind: 'custom', raw };
  }

  if (hourPart === '*' && domPart === '*' && monthPart === '*' && dowPart === '*') {
    return { kind: 'hourly', minute: minNum, raw };
  }

  if (hourNum !== null && monthPart === '*') {
    if (domPart === '*' && dowPart === '*') {
      return { kind: 'daily', minute: minNum, hour: hourNum, raw };
    }
    if (domPart === '*' && dowPart === '1-5') {
      return { kind: 'weekdays', minute: minNum, hour: hourNum, raw };
    }
    const dowNum = parseCronNumber(dowPart);
    if (domPart === '*' && dowNum !== null && dowNum >= 0 && dowNum <= 7) {
      return {
        kind: 'weekly',
        minute: minNum,
        hour: hourNum,
        weekday: dowNum === 7 ? 0 : dowNum,
        raw,
      };
    }
    const domNum = parseCronNumber(domPart);
    if (domNum !== null && domNum >= 1 && domNum <= 31 && dowPart === '*') {
      return {
        kind: 'monthly',
        minute: minNum,
        hour: hourNum,
        dayOfMonth: domNum,
        raw,
      };
    }
  }

  return { kind: 'custom', raw };
}

function matchesCronMoment(parsed: ParsedSchedule, date: Date, utc: boolean): boolean {
  const minute = utc ? date.getUTCMinutes() : date.getMinutes();
  const hour = utc ? date.getUTCHours() : date.getHours();
  const dom = utc ? date.getUTCDate() : date.getDate();
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1;
  const dow = utc ? date.getUTCDay() : date.getDay();

  if (!parsed.minuteSet?.has(minute)) return false;
  if (!parsed.hourSet?.has(hour)) return false;
  if (!parsed.monthSet?.has(month)) return false;

  const domMatch = parsed.domSet?.has(dom) ?? false;
  const dowMatch = parsed.dowSet?.has(dow) ?? false;
  if (parsed.domWildcard && parsed.dowWildcard) return true;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  return domMatch || dowMatch;
}

export function computeNextCronRuns(
  expr: string,
  fromMs: number,
  count = 3,
  options?: { readonly utc?: boolean },
): number[] {
  const safeCount = Math.max(0, Math.min(20, Math.floor(count)));
  if (safeCount === 0 || !Number.isFinite(fromMs)) return [];

  const validation = parseScheduleInternal(expr);
  if (!validation.ok) return [];
  const { parsed } = validation;

  if (parsed.intervalMs && parsed.intervalMs > 0) {
    const results: number[] = [];
    for (let i = 1; i <= safeCount; i += 1) {
      results.push(fromMs + parsed.intervalMs * i);
    }
    return results;
  }

  const utc = Boolean(options?.utc);
  const results: number[] = [];
  const cursorMs = Math.floor(fromMs / 60_000) * 60_000 + 60_000;
  // 最多扫描 400 天（含闰年跨度），保证月/日极端组合有确定边界且不会死循环
  const maxSteps = 400 * 24 * 60;
  const cursor = new Date(cursorMs);

  for (let step = 0; step < maxSteps && results.length < safeCount; step += 1) {
    const month = (utc ? cursor.getUTCMonth() : cursor.getMonth()) + 1;
    if (!parsed.monthSet?.has(month)) {
      if (utc) {
        cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
        cursor.setUTCHours(0, 0, 0, 0);
      } else {
        cursor.setMonth(cursor.getMonth() + 1, 1);
        cursor.setHours(0, 0, 0, 0);
      }
      continue;
    }

    if (matchesCronMoment(parsed, cursor, utc)) {
      results.push(cursor.getTime());
    }
    cursor.setTime(cursor.getTime() + 60_000);
  }

  return results;
}

export function computeRelativeFireDelta(targetMs: number, nowMs: number): RelativeFireDelta {
  const diffMs = targetMs - nowMs;
  const absMin = Math.round(Math.abs(diffMs) / 60_000);
  if (absMin < 1) {
    return { direction: 'now', unit: 'minute', value: 0 };
  }
  const direction = diffMs >= 0 ? 'future' : 'past';
  if (absMin < 60) {
    return { direction, unit: 'minute', value: absMin };
  }
  const absHours = Math.round(absMin / 60);
  if (absHours < 24) {
    return { direction, unit: 'hour', value: absHours };
  }
  const absDays = Math.round(absHours / 24);
  return { direction, unit: 'day', value: absDays };
}

/** Wall clock encoded as UTC fields, so calendar arithmetic is independent of the host. */
const clocks = new Map<string, Intl.DateTimeFormat>();
export function cronWallClock(ms: number, zone: string): number {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clocks.set(zone, clock);
  }
  const part = Object.fromEntries(clock.formatToParts(ms).map((p) => [p.type, Number(p.value)]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute);
}

export function previewCronTimes(expr: string, from: number, zone?: string | null, count = 3): number[] {
  const once = /^\d{4}-\d\d-\d\dT/.test(expr);
  if (!zone || (once && /(?:Z|[+-]\d\d:\d\d)$/.test(expr))) {
    if (once) return Date.parse(expr) > from ? [Date.parse(expr)] : [];
    return computeNextCronRuns(expr, from, count);
  }
  if (/^every /i.test(expr)) return computeNextCronRuns(expr, from, count);
  try {
    const wall = cronWallClock(from, zone);
    const candidates = once ? [Date.parse(expr + 'Z')] : computeNextCronRuns(expr, wall, count + 1, { utc: true });
    const results: number[] = [];
    for (const local of candidates) {
      if (!Number.isFinite(local)) continue;
      let instant = local;
      for (let pass = 0; pass < 3; pass++) {
        const delta = local - cronWallClock(instant, zone);
        if (!delta) break;
        instant += delta;
      }
      if (instant > from && cronWallClock(instant, zone) === local) results.push(instant);
    }
    return results.slice(0, count);
  } catch (error) {
    // gate-degrade: An unknown zone from an older gateway has no reliable preview.
    if (error instanceof RangeError) return [];
    throw error;
  }
}
