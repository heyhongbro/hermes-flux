import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CRON_SCHEDULE_PRESETS,
  computeNextCronRuns,
  computeRelativeFireDelta,
  describeCronSchedule,
  validateCronSchedule,
} from '../../dist/index.js';

test('validateCronSchedule accepts standard cron, aliases, intervals and rejects malformed inputs', () => {
  assert.deepEqual(validateCronSchedule(''), { valid: false, reason: 'empty' });
  assert.deepEqual(validateCronSchedule('   '), { valid: false, reason: 'empty' });
  assert.deepEqual(validateCronSchedule('0 9 * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('60 9 * * *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0 24 * * *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0 9 32 * *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0 9 1 13 *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0 9 * * 8'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0 9 5-2 * *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('*/0 * * * *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0 9 * * mon'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('every 0m'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0/1/2 * * * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('0,,2 * * * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('*/abc * * * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('99999999999999999999 0 * * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('999999999999999999999999999999 0 * * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('0 0 1,15-20 * *'), { valid: true });
  assert.deepEqual(validateCronSchedule('every 0h'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('every 0d'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0-100 * * * *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0-10/0 * * * *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('1-2-3 * * * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('abc-2 * * * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('1-abc * * * *'), { valid: false, reason: 'invalid_syntax' });
  assert.deepEqual(validateCronSchedule('99 * * * *'), { valid: false, reason: 'out_of_range' });
  assert.deepEqual(validateCronSchedule('0 8 * * abc'), { valid: false, reason: 'invalid_syntax' });

  assert.equal(validateCronSchedule('0 8 * * 1-5').valid, true);
  assert.equal(validateCronSchedule('*/15 9-18 * * 0,7').valid, true);
  assert.equal(validateCronSchedule('15/30 * * * *').valid, true);
  assert.equal(validateCronSchedule('@daily').valid, true);
  assert.equal(validateCronSchedule('@weekly').valid, true);
  assert.equal(validateCronSchedule('every 15m').valid, true);
  assert.equal(validateCronSchedule('every 2h').valid, true);
  assert.equal(validateCronSchedule('every 1d').valid, true);

  for (const preset of CRON_SCHEDULE_PRESETS) {
    assert.equal(validateCronSchedule(preset.cron).valid, true, `preset ${preset.id} must be valid`);
  }
});

test('describeCronSchedule classifies common cron patterns and shorthands into structured descriptors', () => {
  assert.deepEqual(describeCronSchedule('every 15m'), {
    kind: 'interval_minutes',
    interval: 15,
    raw: 'every 15m',
  });
  assert.deepEqual(describeCronSchedule('every 3h'), {
    kind: 'interval_hours',
    interval: 3,
    raw: 'every 3h',
  });
  assert.deepEqual(describeCronSchedule('every 2d'), {
    kind: 'interval_days',
    interval: 2,
    raw: 'every 2d',
  });
  assert.deepEqual(describeCronSchedule('*/10 * * * *'), {
    kind: 'interval_minutes',
    interval: 10,
    raw: '*/10 * * * *',
  });
  assert.deepEqual(describeCronSchedule('30 */4 * * *'), {
    kind: 'interval_hours',
    minute: 30,
    interval: 4,
    raw: '30 */4 * * *',
  });
  assert.deepEqual(describeCronSchedule('0 * * * *'), {
    kind: 'hourly',
    minute: 0,
    raw: '0 * * * *',
  });
  assert.deepEqual(describeCronSchedule('15 9 * * *'), {
    kind: 'daily',
    minute: 15,
    hour: 9,
    raw: '15 9 * * *',
  });
  assert.deepEqual(describeCronSchedule('0 8 * * 1-5'), {
    kind: 'weekdays',
    minute: 0,
    hour: 8,
    raw: '0 8 * * 1-5',
  });
  assert.deepEqual(describeCronSchedule('30 17 * * 7'), {
    kind: 'weekly',
    minute: 30,
    hour: 17,
    weekday: 0,
    raw: '30 17 * * 7',
  });
  assert.deepEqual(describeCronSchedule('@monthly'), {
    kind: 'monthly',
    minute: 0,
    hour: 0,
    dayOfMonth: 1,
    raw: '@monthly',
  });
  assert.deepEqual(describeCronSchedule('0 9,18 * * 1-5'), {
    kind: 'custom',
    raw: '0 9,18 * * 1-5',
  });
  assert.deepEqual(describeCronSchedule(''), { kind: 'custom', raw: '' });
  assert.deepEqual(describeCronSchedule('not-five-parts'), { kind: 'custom', raw: 'not-five-parts' });
  assert.deepEqual(describeCronSchedule('*/5 9 * * *'), { kind: 'custom', raw: '*/5 9 * * *' });
  assert.deepEqual(describeCronSchedule('15 9 1-5 * *'), { kind: 'custom', raw: '15 9 1-5 * *' });
});

test('computeNextCronRuns computes deterministic UTC runs and terminates cleanly on impossible dates', () => {
  // Friday 2026-12-04T07:30:00Z
  const baseMs = Date.UTC(2026, 11, 4, 7, 30, 0);
  const weekdayRuns = computeNextCronRuns('0 8 * * 1-5', baseMs, 3, { utc: true });
  assert.equal(weekdayRuns.length, 3);
  assert.equal(new Date(weekdayRuns[0]).toISOString(), '2026-12-04T08:00:00.000Z');
  // Skips Sat Dec 5 & Sun Dec 6, lands on Mon Dec 7
  assert.equal(new Date(weekdayRuns[1]).toISOString(), '2026-12-07T08:00:00.000Z');
  assert.equal(new Date(weekdayRuns[2]).toISOString(), '2026-12-08T08:00:00.000Z');

  // Month skipping + dom matching
  const febRuns = computeNextCronRuns('0 12 31 2 *', baseMs, 2, { utc: true });
  assert.deepEqual(febRuns, []);

  // Interval shorthand
  const intervalRuns = computeNextCronRuns('every 30m', baseMs, 2, { utc: true });
  assert.deepEqual(intervalRuns, [baseMs + 30 * 60_000, baseMs + 60 * 60_000]);

  // DOM + DOW OR semantics when both are non-wildcard
  const orRuns = computeNextCronRuns('0 10 15 * 6', Date.UTC(2026, 11, 4, 0, 0, 0), 2, { utc: true });
  assert.equal(new Date(orRuns[0]).toISOString(), '2026-12-05T10:00:00.000Z'); // Saturday Dec 5
  assert.equal(new Date(orRuns[1]).toISOString(), '2026-12-12T10:00:00.000Z'); // Saturday Dec 12

  // DOM matching first before DOW in OR semantics + day-only wildcard
  const domFirst = computeNextCronRuns('0 10 5 * 1', Date.UTC(2026, 11, 4, 0, 0, 0), 1, { utc: true });
  assert.equal(new Date(domFirst[0]).toISOString(), '2026-12-05T10:00:00.000Z');
  const domOnly = computeNextCronRuns('0 10 6 * *', Date.UTC(2026, 11, 4, 0, 0, 0), 1, { utc: true });
  assert.equal(new Date(domOnly[0]).toISOString(), '2026-12-06T10:00:00.000Z');

  // Invalid inputs & count=0
  assert.deepEqual(computeNextCronRuns('invalid', baseMs, 3, { utc: true }), []);
  assert.deepEqual(computeNextCronRuns('0 9 * * *', baseMs, 0, { utc: true }), []);
  assert.deepEqual(computeNextCronRuns('0 9 * * *', Number.NaN, 1, { utc: true }), []);

  // Local-mode default (monotonicity + non-empty result)
  const localDaily = computeNextCronRuns('0 9 * * *', baseMs, 2);
  assert.equal(localDaily.length, 2);
  assert.ok(localDaily[0] > baseMs && localDaily[1] > localDaily[0]);

  // Hourly interval & day interval & specific month + dom wildcard dow
  const hrRuns = computeNextCronRuns('every 2h', baseMs, 2, { utc: true });
  assert.deepEqual(hrRuns, [baseMs + 7_200_000, baseMs + 14_400_000]);
  const dayRuns = computeNextCronRuns('every 1d', baseMs, 2, { utc: true });
  assert.deepEqual(dayRuns, [baseMs + 86_400_000, baseMs + 172_800_000]);
  const monthRuns = computeNextCronRuns('0 9 15 1 *', Date.UTC(2026, 11, 4, 0, 0, 0), 1, { utc: true });
  assert.equal(new Date(monthRuns[0]).toISOString(), '2027-01-15T09:00:00.000Z');
});

test('computeRelativeFireDelta returns past, future, and now deltas across units', () => {
  const now = Date.UTC(2026, 11, 8, 12, 0, 0);
  assert.deepEqual(computeRelativeFireDelta(now + 10_000, now), {
    direction: 'now',
    unit: 'minute',
    value: 0,
  });
  assert.deepEqual(computeRelativeFireDelta(now - 5 * 60_000, now), {
    direction: 'past',
    unit: 'minute',
    value: 5,
  });
  assert.deepEqual(computeRelativeFireDelta(now + 12 * 60_000, now), {
    direction: 'future',
    unit: 'minute',
    value: 12,
  });
  assert.deepEqual(computeRelativeFireDelta(now - 3 * 3_600_000, now), {
    direction: 'past',
    unit: 'hour',
    value: 3,
  });
  assert.deepEqual(computeRelativeFireDelta(now + 3 * 3_600_000, now), {
    direction: 'future',
    unit: 'hour',
    value: 3,
  });
  assert.deepEqual(computeRelativeFireDelta(now - 48 * 3_600_000, now), {
    direction: 'past',
    unit: 'day',
    value: 2,
  });
  assert.deepEqual(computeRelativeFireDelta(now + 48 * 3_600_000, now), {
    direction: 'future',
    unit: 'day',
    value: 2,
  });

  // Weekdays & specific month mismatch branches + count clamping
  const monthMiss = computeNextCronRuns('0 9 10 3 *', Date.UTC(2026, 11, 4, 0, 0, 0), 1, { utc: true });
  assert.equal(new Date(monthMiss[0]).toISOString(), '2027-03-10T09:00:00.000Z');
  assert.equal(computeNextCronRuns('0 9 * * *', Date.UTC(2026, 11, 4, 7, 30, 0), 25, { utc: true }).length, 20);
});
