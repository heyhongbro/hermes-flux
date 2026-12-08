/**
 * 定时任务时间与蓝图文案本地化格式化辅助 (packages/ui/src/components-react/automation/scheduleLabels.ts)
 */

import {
  computeRelativeFireDelta,
  describeCronSchedule,
  parseTimestampMs,
  type BlueprintItem,
  type BlueprintSlotDef,
} from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

const WEEKDAY_KEYS: readonly I18nKey[] = [
  'automation.weekday0',
  'automation.weekday1',
  'automation.weekday2',
  'automation.weekday3',
  'automation.weekday4',
  'automation.weekday5',
  'automation.weekday6',
];

export function formatScheduleHuman(expr: string): string {
  const desc = describeCronSchedule(expr);
  switch (desc.kind) {
    case 'interval_minutes':
      return t('automation.schedEveryMinutes', { interval: String(desc.interval ?? 1) });
    case 'interval_hours':
      return t('automation.schedEveryHours', { interval: String(desc.interval ?? 1) });
    case 'interval_days':
      return t('automation.schedEveryDays', { interval: String(desc.interval ?? 1) });
    case 'hourly':
      return t('automation.schedHourly', { minute: pad2(desc.minute ?? 0) });
    case 'daily':
      return t('automation.schedDaily', { time: `${pad2(desc.hour ?? 0)}:${pad2(desc.minute ?? 0)}` });
    case 'weekdays':
      return t('automation.schedWeekdays', { time: `${pad2(desc.hour ?? 0)}:${pad2(desc.minute ?? 0)}` });
    case 'weekly': {
      const weekdayKey = WEEKDAY_KEYS[desc.weekday ?? 0] ?? 'automation.weekday0';
      return t('automation.schedWeekly', {
        weekday: t(weekdayKey),
        time: `${pad2(desc.hour ?? 0)}:${pad2(desc.minute ?? 0)}`,
      });
    }
    case 'monthly':
      return t('automation.schedMonthly', {
        day: String(desc.dayOfMonth ?? 1),
        time: `${pad2(desc.hour ?? 0)}:${pad2(desc.minute ?? 0)}`,
      });
    default:
      return t('automation.schedCustom');
  }
}

export function formatCompactTimestamp(
  msOrIso: string | number | null | undefined,
  options?: { readonly utc?: boolean },
): string {
  const ms = parseTimestampMs(msOrIso);
  if (ms === null) return '—';
  const d = new Date(ms);
  const utc = Boolean(options?.utc);
  const month = pad2((utc ? d.getUTCMonth() : d.getMonth()) + 1);
  const day = pad2(utc ? d.getUTCDate() : d.getDate());
  const hour = pad2(utc ? d.getUTCHours() : d.getHours());
  const minute = pad2(utc ? d.getUTCMinutes() : d.getMinutes());
  return `${month}-${day} ${hour}:${minute}`;
}

export function formatRelativeFireLabel(
  msOrIso: string | number | null | undefined,
  nowMs: number = Date.now(),
): string {
  const ms = parseTimestampMs(msOrIso);
  if (ms === null) return '';
  const delta = computeRelativeFireDelta(ms, nowMs);
  if (delta.direction === 'now') return t('automation.relativeNow');
  if (delta.direction === 'future') {
    if (delta.unit === 'minute') return t('automation.relativeFutureMin', { value: String(delta.value) });
    if (delta.unit === 'hour') return t('automation.relativeFutureHour', { value: String(delta.value) });
    return t('automation.relativeFutureDay', { value: String(delta.value) });
  }
  if (delta.unit === 'minute') return t('automation.relativePastMin', { value: String(delta.value) });
  if (delta.unit === 'hour') return t('automation.relativePastHour', { value: String(delta.value) });
  return t('automation.relativePastDay', { value: String(delta.value) });
}

function tryTranslateKey(key: string | undefined, fallback: string): string {
  if (!key) return fallback;
  const resolved = t(key as I18nKey);
  return resolved === key ? fallback || key : resolved;
}

export function resolveBlueprintText(item: BlueprintItem): {
  readonly title: string;
  readonly description: string;
  readonly promptTemplate: string;
} {
  return {
    title: tryTranslateKey(item.titleKey, item.title || item.slug),
    description: tryTranslateKey(item.descriptionKey, item.description || ''),
    promptTemplate: tryTranslateKey(item.promptTemplateKey, item.promptTemplate || ''),
  };
}

export function resolveBlueprintSlotText(slot: BlueprintSlotDef): {
  readonly label: string;
  readonly placeholder: string;
  readonly description: string;
} {
  return {
    label: tryTranslateKey(slot.labelKey, slot.label || slot.key),
    placeholder: tryTranslateKey(slot.placeholderKey, slot.placeholder || ''),
    description: tryTranslateKey(slot.descriptionKey, slot.description || ''),
  };
}

export function resolveBlueprintOptionLabel(
  opt: { readonly value: string; readonly label?: string; readonly labelKey?: string },
): string {
  return tryTranslateKey(opt.labelKey, opt.label || opt.value);
}
