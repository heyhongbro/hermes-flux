import * as React from 'react';
import { cronWallClock, previewCronTimes, validateCronSchedule } from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';
import { Input } from '../primitives/Input.js';
import { Button } from '../primitives/Button.js';
import { Select } from '../primitives/Select.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { formatCompactTimestamp, formatScheduleHuman } from './scheduleLabels.js';
import { tr, type Density } from './workspaceModel.js';

const modes = ['interval', 'daily', 'weekly', 'monthly', 'once', 'custom'] as const;
type Mode = (typeof modes)[number];
export function validPlan(expr: string) {
  return /^\d{4}-\d\d-\d\dT/.test(expr) ? Number.isFinite(Date.parse(expr)) : validateCronSchedule(expr).valid;
}

function decode(expr: string) {
  const interval = /^every (\d+)\s*([mhd])$/.exec(expr);
  const cron = /^(\d+) (\d+) (\*|\d+) \* (\*|1-5|[0-6](?:,[0-6])*)$/.exec(expr);
  const once = /^\d{4}-\d\d-\d\dT/.test(expr);
  const mode: Mode = interval
    ? 'interval'
    : once
      ? 'once'
      : !cron
        ? 'custom'
        : cron[3] !== '*'
          ? cron[4] === '*'
            ? 'monthly'
            : 'custom'
          : cron[4] === '*'
            ? 'daily'
            : 'weekly';
  return {
    mode,
    count: interval?.[1] ?? '30',
    unit: interval?.[2] ?? 'm',
    day: cron && cron[3] !== '*' ? cron[3] : '1',
    time: cron ? cron[2].padStart(2, '0') + ':' + cron[1].padStart(2, '0') : '08:00',
    days: cron && !['*', '1-5'].includes(cron[4]) ? cron[4].split(',').map(Number) : [1, 2, 3, 4, 5],
    once: once ? expr.slice(0, 16) : '',
    custom: mode === 'custom' ? expr : '0 8 * * 1-5',
  };
}
function encode(plan: ReturnType<typeof decode>) {
  const { mode, count, unit, once, custom, day, time, days } = plan;
  if (mode === 'interval') return `every ${count}${unit}`;
  if (mode === 'once') return once;
  if (mode === 'custom') return custom;
  const [h, m] = time.split(':');
  const dow = days.join(',') === '1,2,3,4,5' ? '1-5' : days.join(',');
  return time
    ? `${Number(m)} ${Number(h)} ${mode === 'monthly' ? day : '*'} * ${mode === 'weekly' ? dow : '*'}`
    : '';
}

export function PlanPreview({ expr, zone }: { expr: string; zone?: string | null }) {
  const times = previewCronTimes(expr, Date.now(), zone);
  return (
    <div className="plan-preview">
      <strong>{validPlan(expr) ? formatScheduleHuman(expr) : tr('scheduleMissing')}</strong>
      <code>{expr}</code>
      {!!times.length && (
        <div>
          {tr('nextThree')} ·{' '}
          {times
            .map((ms) => formatCompactTimestamp(zone ? cronWallClock(ms, zone) : ms, { utc: !!zone }))
            .join(' · ')}
        </div>
      )}
    </div>
  );
}
export function ScheduleBuilder({
  density,
  expr,
  zone,
  onChange,
}: {
  density: Density;
  expr: string;
  zone: string | null;
  onChange: (expr: string, zone: string | null) => void;
}) {
  const [p, set] = React.useState(() => decode(expr));
  function patch(next: Partial<typeof p>) {
    const plan = { ...p, ...next };
    set(plan);
    onChange(encode(plan), zone);
  }
  const input = (key: 'time' | 'count' | 'day' | 'once' | 'custom', type: string, label: string) => (
    <label className="field">
      {label}
      <Input
        density={density}
        aria-label={label}
        type={type}
        value={p[key]}
        min={type === 'number' ? 1 : undefined}
        max={key === 'day' ? 31 : undefined}
        data-testid={'automation-schedule-' + key}
        onChange={(e) => patch({ [key]: e.target.value })}
      />
    </label>
  );
  return (
    <>
      <SegmentedControl
        className="plan-modes"
        ariaLabel={tr('scheduleLabel')}
        density={density}
        value={p.mode}
        options={modes.map((value) => ({ value, label: tr(value), testId: 'schedule-' + value }))}
        onChange={(mode) => patch({ mode })}
      />
      {p.mode === 'interval' && (
        <div className="field-row">
          {input('count', 'number', tr('every'))}
          <div className="field">
            {tr('unit')}
            <Select
              value={p.unit}
              density={density}
              ariaLabel={tr('unit')}
              groups={[
                { label: '', options: (['m', 'h', 'd'] as const).map((value) => ({ value, label: tr(value) })) },
              ]}
              onChange={(unit) => patch({ unit })}
            />
          </div>
        </div>
      )}
      {p.mode === 'weekly' && (
        <div className="field">
          {tr('chooseDay')}
          <div className="plan-days">
            {[1, 2, 3, 4, 5, 6, 0].map((day) => {
              const yes = p.days.includes(day);
              return (
                <Button
                  key={day}
                  density={density}
                  size="icon"
                  variant={yes ? 'default' : 'outline'}
                  aria-pressed={yes}
                  disabled={yes && p.days.length === 1}
                  onClick={() => patch({ days: yes ? p.days.filter((x) => x !== day) : [...p.days, day].sort() })}
                >
                  {t(`automation.weekday${day}` as I18nKey)}
                </Button>
              );
            })}
          </div>
        </div>
      )}
      {p.mode === 'monthly' && input('day', 'number', tr('day'))}
      {['daily', 'weekly', 'monthly'].includes(p.mode) && input('time', 'time', tr('time'))}
      {p.mode === 'once' && input('once', 'datetime-local', tr('once'))}
      {p.mode === 'custom' && (
        <>
          <div className="plan-presets">
            {['0 * * * *', '0 8 * * 1-5', '0 9 * * *', '0 2 * * *'].map((cron) => (
              <Button
                key={cron}
                density={density}
                size="sm"
                variant="outline"
                onClick={() => patch({ custom: cron })}
              >
                {formatScheduleHuman(cron)}
              </Button>
            ))}
          </div>
          {input('custom', 'text', tr('cronLabel'))}
        </>
      )}
      <div className="field">
        {tr('zoneLabel')}
        <Select
          ariaLabel={tr('zoneLabel')}
          value={zone ?? ''}
          density={density}
          groups={[
            {
              label: '',
              options: [
                ...new Set([
                  '',
                  'Asia/Shanghai',
                  'UTC',
                  'America/New_York',
                  'America/Los_Angeles',
                  'Europe/London',
                  'Asia/Tokyo',
                  zone || '',
                ]),
              ].map((value) => ({ value, label: value || tr('clockDefault') })),
            },
          ]}
          onChange={(value) => onChange(expr, value || null)}
        />
      </div>
      <PlanPreview expr={expr} zone={zone} />
    </>
  );
}
