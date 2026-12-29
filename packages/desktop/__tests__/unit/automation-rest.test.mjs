/**
 * 定时任务与蓝图看板 REST 适配器单元测试
 * (packages/desktop/__tests__/unit/automation-rest.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AutomationRestError,
  createAutomationRestClient,
  describeAutomationRestError,
  isAutomationRestEndpointMissing,
  parseAutomationRestError,
} from '../../dist/renderer/automationRest.mjs';

test('fetchJobs normalizes array and envelope payloads and forwards profile filter', async () => {
  const calls = [];
  const rest = createAutomationRestClient({
    baseUrl: 'https://gw.example.com:8642',
    ticket: 'tk_abc',
    proxy: async (opts) => {
      calls.push(opts);
      if (opts.params?.profile === 'researcher') {
        return { jobs: [{ job_id: 'j2', name: 'R' }], running: false };
      }
      return [{ job_id: 'j1', name: 'Main' }];
    },
  });

  const allRes = await rest.fetchJobs('all');
  assert.equal(allRes.jobs.length, 1);
  assert.equal(calls[0].path, '/api/cron/jobs');
  assert.equal(calls[0].ticket, 'tk_abc');
  assert.equal(calls[0].params, undefined);

  const scopedRes = await rest.fetchJobs(' researcher ');
  assert.equal(scopedRes.jobs.length, 1);
  assert.equal(scopedRes.running, false);
  assert.deepEqual(calls[1].params, { profile: 'researcher' });

  const envelopeRest = createAutomationRestClient({
    baseUrl: 'http://127.0.0.1:8642',
    proxy: async ({ path }) => {
      if (path === '/api/cron/jobs') return { data: { jobs: [{ job_id: 'nested' }], running: true } };
      return { items: [{ slug: 'bp-items' }] };
    },
  });
  const nestedJobs = await envelopeRest.fetchJobs();
  assert.equal(nestedJobs.jobs[0].job_id, 'nested');
  assert.equal(nestedJobs.running, true);
  const bpItems = await envelopeRest.fetchBlueprints();
  assert.equal(bpItems.blueprints[0].slug, 'bp-items');
});

test('runJob posts encoded job id and handles null/non-object envelopes cleanly', async () => {
  const calls = [];
  const rest = createAutomationRestClient({
    baseUrl: 'http://127.0.0.1:8642',
    proxy: async (opts) => {
      calls.push(opts);
      if (opts.path === '/api/cron/jobs') return { items: [{ job_id: 'from-items' }] };
      if (opts.path === '/api/cron/blueprints') return null;
      return { ok: true };
    },
  });

  await rest.runJob('job/with space', 'coder');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/api/cron/jobs/job%2Fwith%20space/trigger');
  assert.deepEqual(calls[0].params, { profile: 'coder' });
  assert.equal(calls[0].body, undefined);

  await rest.runJob('plain-job', 'all');
  assert.equal(calls[1].path, '/api/cron/jobs/plain-job/trigger');
  assert.equal(calls[1].params, undefined);
  assert.equal(calls[1].body, undefined);

  assert.equal((await rest.fetchJobs()).jobs[0].job_id, 'from-items');
  assert.deepEqual((await rest.fetchBlueprints()).blueprints, []);

  const emptyEnvelopeRest = createAutomationRestClient({
    baseUrl: 'http://127.0.0.1:8642',
    proxy: async ({ path }) => {
      if (path === '/api/cron/jobs') return { data: {} };
      return { data: {} };
    },
  });
  assert.deepEqual((await emptyEnvelopeRest.fetchJobs()).jobs, []);
  assert.deepEqual((await emptyEnvelopeRest.fetchBlueprints()).blueprints, []);
});

test('fetchBlueprints falls back from /api/cron/blueprints to /api/blueprints on 404/405/501', async () => {
  const calls = [];
  const rest = createAutomationRestClient({
    baseUrl: 'http://127.0.0.1:8642',
    proxy: async (opts) => {
      calls.push(opts.path);
      if (opts.path === '/api/cron/blueprints') {
        throw new Error('HTTP 404: {"detail":"Not Found"}');
      }
      return { data: { blueprints: [{ slug: 'gw-bp', title: 'GW' }] } };
    },
  });

  const res = await rest.fetchBlueprints('default');
  assert.deepEqual(calls, ['/api/cron/blueprints', '/api/blueprints']);
  assert.equal(res.sourceEndpoint, '/api/blueprints');
  assert.equal(res.blueprints.length, 1);
});

test('fetchBlueprints propagates 500 errors and parses AutomationRestError cleanly', async () => {
  const rest = createAutomationRestClient({
    baseUrl: 'http://127.0.0.1:8642',
    proxy: async () => {
      throw new Error('HTTP 500: {"detail":"Database lock","code":"ERR_DB_LOCK"}');
    },
  });

  await assert.rejects(
    () => rest.fetchBlueprints(),
    (err) => {
      assert.ok(err instanceof AutomationRestError);
      assert.equal(err.status, 500);
      assert.equal(err.code, 'ERR_DB_LOCK');
      assert.equal(err.detail, 'Database lock');
      assert.equal(err.endpoint, '/api/cron/blueprints');
      assert.equal(isAutomationRestEndpointMissing(err), false);
      assert.equal(describeAutomationRestError(err), 'Database lock');
      return true;
    },
  );

  const missing405 = parseAutomationRestError({ statusCode: 405, message: 'Method Not Allowed' }, '/api/cron/blueprints');
  assert.equal(isAutomationRestEndpointMissing(missing405), true);
  assert.equal(isAutomationRestEndpointMissing(new Error('ERR_HTTP_404')), true);
  assert.equal(isAutomationRestEndpointMissing(new Error('HTTP 501 Not Implemented')), true);
  assert.equal(isAutomationRestEndpointMissing(new AutomationRestError({ message: 'x', status: 400, code: 'ERR_HTTP_405', endpoint: '/a' })), true);
  assert.equal(isAutomationRestEndpointMissing(new AutomationRestError({ message: 'x', status: 400, code: 'ERR_HTTP_501', endpoint: '/a' })), true);
  assert.equal(isAutomationRestEndpointMissing(null), false);
  const existingErr = parseAutomationRestError(missing405, '/other');
  assert.equal(existingErr, missing405);
  assert.equal(parseAutomationRestError(new Error('bad json {oops'), '/x').detail, undefined);
  assert.equal(parseAutomationRestError({ error: 'fallback err' }, '/x').message, 'fallback err');
  assert.equal(parseAutomationRestError('raw fail', '/x').message, 'raw fail');
  assert.equal(parseAutomationRestError({ httpStatus: 501, detail: 'Not impl' }, '/x').status, 501);
  assert.equal(describeAutomationRestError(new Error('plain err')), 'plain err');
  assert.equal(describeAutomationRestError(new AutomationRestError({ message: '', status: 0, endpoint: '/x' }), (k) => `tr:${k}`), 'tr:automation.jobsErrorTitle');
  assert.equal(describeAutomationRestError(new AutomationRestError({ message: '', status: 0, endpoint: '/x' })), 'Automation request failed');
});
