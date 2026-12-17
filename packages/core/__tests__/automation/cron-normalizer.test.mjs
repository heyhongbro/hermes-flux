import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeAutomationMetrics,
  filterCronJobs,
  mergeMultiProfileCronJobs,
  normalizeCronJobRow,
  normalizeCronListResult,
  parseTimestampMs,
  sortCronJobs,
  validateCronJobDraft,
} from '../../dist/index.js';

test('normalizeCronJobRow derives status, profile, prompt preview and error fields accurately', () => {
  assert.equal(normalizeCronJobRow(null), null);
  assert.equal(normalizeCronJobRow({}), null);

  const longPrompt = 'a'.repeat(160);
  const activeJob = normalizeCronJobRow(
    {
      job_id: 'job-1',
      name: 'Morning Brief',
      schedule: '0 8 * * 1-5',
      prompt: longPrompt,
      enabled: true,
      skill: 'morning-brief',
      deliver: 'origin',
      continuity: true,
      next_run_at: '2026-12-09T08:00:00Z',
      script: 'brief.py',
      monitor_script: 'watch.sh',
      no_agent: true,
    },
    'researcher',
  );
  assert.equal(activeJob?.status, 'active');
  assert.equal(activeJob?.profile, 'researcher');
  assert.equal(activeJob?.promptPreview.length, 143);
  assert.equal(activeJob?.promptFull, longPrompt);
  assert.equal(activeJob?.continuity, true);
  assert.equal(activeJob?.script, 'brief.py');
  assert.equal(activeJob?.monitorScript, 'watch.sh');
  assert.equal(activeJob?.noAgent, true);

  const errorJob = normalizeCronJobRow({
    job_id: 'job-2',
    name: 'Broken Watcher',
    schedule: '0 * * * *',
    prompt_preview: 'Check endpoint',
    enabled: true,
    last_status: 'failed',
    last_delivery_error: 'Channel timeout',
  });
  assert.equal(errorJob?.status, 'error');
  assert.equal(errorJob?.lastDeliveryError, 'Channel timeout');

  const pausedJob = normalizeCronJobRow({
    id: 'job-3',
    schedule: '0 2 * * *',
    paused_at: '2026-12-08T01:00:00Z',
    paused_reason: 'maintenance',
    skills: ['audit', 42, '  '],
    repeat: 3,
  }, '  ');
  assert.equal(pausedJob?.status, 'paused');
  assert.equal(pausedJob?.enabled, false);
  assert.equal(pausedJob?.name, 'job-3');
  assert.equal(pausedJob?.profile, 'default');
  assert.deepEqual(pausedJob?.skills, ['audit']);
  assert.equal(pausedJob?.repeat, 3);

  const completedJob = normalizeCronJobRow({
    job_id: 'job-4',
    name: '   ',
    state: 'completed',
    profile_name: 'custom-bot',
    skills: 'not-an-array',
    fire_error: 'fire fail',
  });
  assert.equal(completedJob?.status, 'completed');
  assert.equal(completedJob?.name, 'job-4');
  assert.equal(completedJob?.profile, 'custom-bot');
  assert.deepEqual(completedJob?.skills, []);
  assert.equal(completedJob?.lastFireError, null);

  const foreverJob = normalizeCronJobRow({ job_id: 'r-forever', schedule: '0 9 * * *', repeat: 'forever' });
  assert.equal(foreverJob?.repeat, null);
  const unlimitedJob = normalizeCronJobRow({ job_id: 'r-unlim', schedule: '0 9 * * *', repeat: 'unlimited' });
  assert.equal(unlimitedJob?.repeat, null);
  const zeroStrJob = normalizeCronJobRow({ job_id: 'r-zero-s', schedule: '0 9 * * *', repeat: '0' });
  assert.equal(zeroStrJob?.repeat, null);
  const zeroNumJob = normalizeCronJobRow({ job_id: 'r-zero-n', schedule: '0 9 * * *', repeat: 0 });
  assert.equal(zeroNumJob?.repeat, null);
  const onceJob = normalizeCronJobRow({ job_id: 'r-once', schedule: '0 9 * * *', repeat: 'once' });
  assert.equal(onceJob?.repeat, 1);
  const strFiveJob = normalizeCronJobRow({ job_id: 'r-five', schedule: '0 9 * * *', repeat: '5' });
  assert.equal(strFiveJob?.repeat, 5);
  const objNullJob = normalizeCronJobRow({ job_id: 'r-obj-null', schedule: '0 9 * * *', repeat: { times: null, completed: 0 } });
  assert.equal(objNullJob?.repeat, null);
  const objFourJob = normalizeCronJobRow({ job_id: 'r-obj-four', schedule: '0 9 * * *', repeat: { times: 4, completed: 1 } });
  assert.equal(objFourJob?.repeat, 4);
  const fracJob = normalizeCronJobRow({ job_id: 'r-frac', schedule: '0 9 * * *', repeat: '1/5' });
  assert.equal(fracJob?.repeat, '1/5');
});

test('normalizeCronListResult deduplicates by profile+jobId and preserves gatewayRunning/warning', () => {
  assert.deepEqual(normalizeCronListResult(null), { jobs: [] });
  assert.deepEqual(normalizeCronListResult({ items: [{ job_id: 'item-1', schedule: '0 9 * * *' }] }).jobs.length, 1);
  assert.deepEqual(normalizeCronListResult({ jobs: 'bad' }), {
    jobs: [],
    gatewayRunning: undefined,
    warning: undefined,
  });

  const result = normalizeCronListResult(
    {
      gateway_running: false,
      warning: 'Gateway scheduler is stopped',
      jobs: [
        { job_id: 'j1', name: 'Job 1', schedule: '0 9 * * *', enabled: true },
        { job_id: 'j1', name: 'Job 1 dup', schedule: '0 9 * * *', enabled: true },
        { job_id: 'j1', name: 'Job 1 other bot', profile: 'ops', schedule: '0 9 * * *', enabled: false },
        { invalid: true },
      ],
    },
    'default',
  );

  assert.equal(result.gatewayRunning, false);
  assert.equal(result.warning, 'Gateway scheduler is stopped');
  assert.equal(result.jobs.length, 2);
  assert.equal(result.jobs[0].profile, 'default');
  assert.equal(result.jobs[1].profile, 'ops');
});

test('computeAutomationMetrics, filterCronJobs, and sortCronJobs aggregate and order jobs correctly', () => {
  const nowMs = Date.UTC(2026, 11, 8, 10, 0, 0);
  const jobs = normalizeCronListResult({
    jobs: [
      {
        job_id: 'paused-1',
        name: 'Zulu Paused',
        profile: 'default',
        schedule: '0 9 * * *',
        enabled: false,
        next_run_at: '2026-12-08T10:30:00Z',
      },
      {
        job_id: 'active-later',
        name: 'Beta Later',
        profile: 'ops',
        schedule: '0 18 * * *',
        enabled: true,
        next_run_at: '2026-12-08T18:00:00Z',
        prompt_preview: 'Deploy checklist',
      },
      {
        job_id: 'active-soon',
        name: 'Alpha Soon',
        profile: 'default',
        schedule: '0 11 * * *',
        enabled: true,
        next_run_at: '2026-12-08T11:00:00Z',
        skill: 'morning-brief',
      },
      {
        job_id: 'err-1',
        name: 'Gamma Error',
        profile: 'ops',
        schedule: '0 * * * *',
        enabled: true,
        last_error: 'HTTP 500',
        next_run_at: '2026-12-08T12:00:00Z',
      },
    ],
  }).jobs;

  const metrics = computeAutomationMetrics(jobs, nowMs);
  assert.equal(metrics.total, 4);
  assert.equal(metrics.active, 3); // 2 active + 1 enabled error
  assert.equal(metrics.paused, 1);
  assert.equal(metrics.error, 1);
  assert.equal(metrics.nextFireJobId, 'active-soon');
  assert.equal(metrics.nextFireAtMs, Date.UTC(2026, 11, 8, 11, 0, 0));

  assert.equal(filterCronJobs(jobs, { status: 'error' }).map((j) => j.jobId).join(','), 'err-1');
  assert.equal(filterCronJobs(jobs, { status: 'paused' }).map((j) => j.jobId).join(','), 'paused-1');
  assert.equal(filterCronJobs(jobs, { profile: 'ops' }).length, 2);
  assert.equal(filterCronJobs(jobs, { query: 'deploy' }).map((j) => j.jobId).join(','), 'active-later');

  const sortedWithNullCompare = sortCronJobs([
    { ...jobs[0], jobId: 'n1', status: 'paused', nextRunAt: null, name: 'Gamma Null' },
    { ...jobs[0], jobId: 'n2', status: 'paused', nextRunAt: '2026-12-08T09:00:00Z', name: 'Dated B' },
    { ...jobs[0], jobId: 'n3', status: 'paused', nextRunAt: '2026-12-08T09:00:00Z', name: 'Dated A' },
    { ...jobs[0], jobId: 'n4', status: 'paused', nextRunAt: '2026-12-08T09:00:00Z', name: 'Dated A' },
  ]);
  assert.equal(sortedWithNullCompare[0].name, 'Dated A');
  assert.equal(sortedWithNullCompare[2].name, 'Dated B');
  assert.equal(sortedWithNullCompare[3].name, 'Gamma Null');

  const sorted = sortCronJobs([
    ...jobs,
    {
      ...jobs[0],
      jobId: 'paused-null',
      name: 'Alpha Null',
      nextRunAt: null,
    },
    {
      ...jobs[0],
      jobId: 'paused-null-2',
      name: 'Beta Null',
      nextRunAt: null,
    },
  ]);
  assert.equal(sorted[sorted.length - 2].name, 'Alpha Null');
  assert.equal(sorted[sorted.length - 1].name, 'Beta Null');

  assert.equal(parseTimestampMs(Number.POSITIVE_INFINITY), null);
  assert.equal(parseTimestampMs(12345), 12345);
  assert.equal(parseTimestampMs(''), null);
  assert.equal(parseTimestampMs(null), null);
  assert.equal(parseTimestampMs('not-a-date'), null);
  assert.equal(filterCronJobs(jobs, { status: 'active' }).map((j) => j.jobId).includes('active-soon'), true);
  assert.equal(filterCronJobs(jobs, { query: 'morning-brief' }).map((j) => j.jobId).join(','), 'active-soon');
  assert.equal(filterCronJobs(jobs, { profile: 'all', status: 'all' }).length, 4);
});

test('validateCronJobDraft validates name, schedule, prompt, and repeat fields', () => {
  const invalid = validateCronJobDraft({
    name: '  ',
    profile: 'default',
    schedule: 'bad cron',
    prompt: '',
    repeat: '0',
  });
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.errors, {
    name: 'required',
    schedule: 'invalid_syntax',
    prompt: 'required',
    repeat: 'invalid_repeat',
  });

  const rangeErr = validateCronJobDraft({
    name: 'Ok Name',
    profile: 'default',
    schedule: '99 9 * * *',
    prompt: 'Do work',
    repeat: 'abc',
  });
  assert.equal(rangeErr.valid, false);
  assert.equal(rangeErr.errors.schedule, 'out_of_range');
  assert.equal(rangeErr.errors.repeat, 'invalid_repeat');

  const emptySched = validateCronJobDraft({
    name: 'Ok Name',
    profile: 'default',
    schedule: ' ',
    prompt: 'Do work',
  });
  assert.equal(emptySched.errors.schedule, 'empty');

  const valid = validateCronJobDraft({
    name: 'Nightly Check',
    profile: 'default',
    schedule: '0 2 * * *',
    prompt: 'Run tests',
    repeat: '5',
    continuity: true,
  });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.errors, {});
});

test('mergeMultiProfileCronJobs merges batches and deduplicates by case-insensitive profile+jobId', () => {
  const defaultJobs = normalizeCronListResult({
    jobs: [
      { job_id: 'j1', name: 'Default Brief', schedule: '0 8 * * *', enabled: true },
      { job_id: 'j2', name: 'Disk Watch', schedule: '*/5 * * * *', enabled: true, no_agent: true, script: 'disk.py' },
    ],
  }, 'default').jobs;
  const opsJobs = normalizeCronListResult({
    jobs: [
      { job_id: 'j1', name: 'Ops Brief', schedule: '0 9 * * *', enabled: true },
      { job_id: 'j2', name: 'Duplicate Default', profile: 'DEFAULT', schedule: '0 10 * * *', enabled: false },
    ],
  }, 'ops').jobs;
  const blankProfileJob = { ...opsJobs[0], jobId: 'j3', profile: '' };

  const merged = mergeMultiProfileCronJobs([
    { profile: 'default', jobs: defaultJobs },
    { profile: 'ops', jobs: [...opsJobs, blankProfileJob] },
    { profile: '   ', jobs: [{ ...opsJobs[0], jobId: 'j4', profile: '' }] },
  ]);

  assert.equal(merged.length, 5);
  assert.deepEqual(
    merged.map((j) => `${j.profile}:${j.jobId}:${j.name}`),
    [
      'default:j1:Default Brief',
      'default:j2:Disk Watch',
      'ops:j1:Ops Brief',
      'ops:j3:Ops Brief',
      'default:j4:Ops Brief',
    ],
  );
  assert.equal(merged[1].script, 'disk.py');
});
