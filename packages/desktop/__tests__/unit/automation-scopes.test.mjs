import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutomationService } from '../../dist/renderer/services/automationService.mjs';

function setup(proxy, ids = ['a', 'b'], providers = []) {
  const state = {
    activeGatewayId: 'a',
    profiles: [{ name: 'bot' }],
    automationJobsState: { status: 'idle' },
    automationPendingJobIds: [],
    automationRunStates: {},
  };
  const calls = [];
  const service = createAutomationService({
    getState: () => state,
    getConnectedGatewayIds: () => ids,
    getGatewayClient: () => null,
    getClientForGateway: (id) => ({
      getState: () => 'CONNECTED',
      call: async (method, params) => {
        calls.push([id, method, params]);
        if (method === 'model.options') return { providers };
        return { success: true, jobs: [{ job_id: 'same', name: id, enabled: true }] };
      },
    }),
    getHttpProxy: () => proxy,
    getRestTarget: (id) => ({ baseUrl: 'https://' + id }),
    showToast: () => {},
    render: () => {},
    t: (k) => k,
    describeRpcError: (e) => String(e),
  });
  return { service, state, calls };
}

test('same job on two gateways stays separate and writes use owner, never focused gateway', async () => {
  const { state, service, calls } = setup();
  await service.loadJobs();
  assert.deepEqual(
    state.automationJobsState.data.map((j) => j.gatewayId),
    ['a', 'b'],
  );
  await service.togglePauseJob(state.automationJobsState.data[1]);
  assert.deepEqual(
    calls.filter((c) => c[2].action === 'pause'),
    [['b', 'cron.manage', { action: 'pause', name: 'same', profile: 'bot' }]],
  );
  service.dispose();
});

import { cronOptions, automationJobKey } from '@hermes-flux/core';
import { createAutomationRestClient } from '../../dist/renderer/automationRest.mjs';
const draft = {
  name: 'brief',
  profile: 'bot',
  schedule: 'every 30m',
  prompt: 'brief',
  gatewayId: 'b',
  options: cronOptions(),
};
const row = { id: 'x/y', name: 'brief', profile: 'bot', enabled: true, prompt: 'brief', schedule: 'every 30m' };
test('REST trigger can be cancelled while pending, refusal is not a successful cancel', async () => {
  const gate = Promise.withResolvers();
  let cancel = false;
  const { service, state } = setup(async (req) => {
    if (req.path.endsWith('/trigger')) return gate.promise;
    if (req.path.endsWith('/cancel')) return { cancelled: cancel };
    return [row];
  });
  await service.loadJobs();
  const job = state.automationJobsState.data[1];
  const run = service.runJobNow(job);
  const key = automationJobKey(job);
  assert.equal(state.automationRunStates[key].phase, 'running');
  assert.equal((await service.cancelJobRun(job)).ok, false);
  cancel = true;
  assert.equal((await service.cancelJobRun(job)).ok, true);
  gate.resolve({ ok: true });
  await run;
  assert.equal(state.automationRunStates[key].phase, 'cancelled');
  service.dispose();
});
test('failed scoped advanced create identifies existing paused job; never widen tools or overwrite a preview', async () => {
  const calls = [];
  const { service, state } = setup(async (req) => {
    calls.push(req);
    if (req.method === 'GET') return [row];
    if (req.method === 'POST') return row;
    if (req.method === 'PUT') return { ...row, enabled_toolsets: null };
  });
  await service.loadJobs();
  const job = state.automationJobsState.data[1];
  const restricted = { ...draft, options: cronOptions({ enabled_toolsets: [] }) };
  assert.equal((await service.updateJob(job, restricted)).ok, false);
  assert.equal(
    calls.some((c) => c.method === 'PUT'),
    false,
  );
  const result = await service.createJob({ ...draft, options: cronOptions({ failure_deliver: 'ops' }) });
  assert.equal(result.ok, false);
  assert.equal(result.jobId, row.id);
  assert.ok(calls.find((c) => c.method === 'POST').body.paused);
  assert.equal(
    calls.some((c) => c.path.endsWith('/resume')),
    false,
  );
  service.dispose();
});
test('native template uses scoped instantiate, output-only records cannot open a session', async () => {
  const calls = [];
  const rest = createAutomationRestClient({
    baseUrl: 'https://gw',
    proxy: async (req) => {
      calls.push(req);
      return req.method === 'GET'
        ? { runs: [{ source: 'cron_output', id: 'cron_output:fake', started_at: 1000, ended_at: 1003 }] }
        : row;
    },
  });
  const [log] = await rest.readOptions('runs', 'bot', 'x/y');
  assert.equal(log.sessionId, undefined);
  assert.equal(log.duration, 3000);
  assert.equal(calls[0].path, '/api/cron/jobs/x%2Fy/runs');
  assert.deepEqual(calls[0].params, { profile: 'bot', limit: '20' });
  const blueprint = { blueprint: 'plugin:ops', values: { repo: 'a/b' } };
  assert.equal(await rest.save({ ...draft, blueprint }), row.id);
  assert.equal(calls[1].path, '/api/cron/blueprints/instantiate');
  assert.deepEqual(calls[1].body, blueprint);
});

test('REST edits only changed fields, preserves scope and refuses stale writes after disconnect', async () => {
  const requests = [],
    ids = ['a', 'b'];
  const { service, state } = setup(async (req) => {
    requests.push(req);
    if (req.method === 'GET') return [row];
    return { ok: true };
  }, ids);
  await service.loadJobs();
  const job = state.automationJobsState.data[1];
  const rename = { ...draft, deliver: 'local', name: 'new' };
  assert.equal((await service.updateJob(job, rename)).ok, true);
  const put = requests.find((req) => req.method === 'PUT');
  assert.deepEqual(put.body, { updates: { name: 'new' } });
  assert.equal(put.baseUrl, 'https://b');
  assert.deepEqual(put.params, { profile: 'bot' });
  assert.equal((await service.togglePauseJob(job)).ok, true);
  assert.ok(requests.some((r) => r.path.endsWith('x%2Fy/pause')));
  assert.equal((await service.deleteJob(job)).ok, true);
  assert.ok(requests.some((r) => r.method === 'DELETE' && r.path.endsWith('x%2Fy')));
  ids.pop();
  const total = requests.length;
  for (const call of [service.deleteJob, service.togglePauseJob, service.runJobNow, service.cancelJobRun])
    assert.equal((await call(job)).ok, false);
  assert.equal((await service.updateJob(job, rename)).ok, false);
  assert.equal((await service.createJob(draft)).ok, false);
  await assert.rejects(service.readOptions('skills', 'b', 'bot'));
  assert.equal(requests.length, total);
  service.dispose();
});
test('partial failure preserves other gateways, a stale response cannot replace a newer list', async () => {
  const old = Promise.withResolvers();
  let queued = true;
  const ids = ['a', 'b'];
  const { service, state } = setup(async (req) => {
    if (req.baseUrl === 'https://b') throw new Error('unavailable');
    if (queued) return old.promise;
    return [row, { ...row, profile: 'other' }];
  }, ids);
  const before = service.loadJobs();
  queued = false;
  await service.loadJobs({ force: true });
  old.resolve([]);
  await before;
  assert.equal(state.automationJobsState.data.length, 1);
  assert.match(state.automationJobsState.warning, /unavailable/);
  ids.shift();
  await service.loadJobs();
  assert.equal(state.automationJobsState.status, 'error');
  ids.pop();
  await service.loadJobs();
  assert.equal(state.automationJobsState.status, 'idle');
  service.dispose();
});

test('model picker uses the selected gateway catalog and keeps only selectable models', async () => {
  const { service, calls } = setup(
    null,
    ['a', 'b'],
    [{ slug: 'studio', models: [{ id: 'm1' }, 'm2', 'm1'], unavailable_models: ['m2'] }],
  );
  const models = await service.readOptions('model', 'b', 'ops');
  assert.deepEqual(calls, [['b', 'model.options', { profile: 'ops' }]]);
  assert.deepEqual(
    models.map(({ id, provider }) => [id, provider]),
    [['m1', 'studio']],
  );
  service.dispose();
});

test('plugin catalog is scoped to the profiles that provide it and preserves the submitted task name', async () => {
  const calls = [];
  const { state, service } = setup(
    async (req) => {
      calls.push(req);
      if (req.method === 'GET')
        return {
          blueprints: req.params?.profile === 'ops' ? [{ key: 'demo:reports', source: 'plugin', fields: [] }] : [],
        };
      return row;
    },
    ['b'],
  );
  state.profiles.push({ name: 'ops' });
  await service.loadBlueprints();
  const items = state.automationBlueprintsState.data;
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].availableProfiles, ['ops']);
  assert.equal(items[0].gatewayId, 'b');
  const rest = createAutomationRestClient({
    baseUrl: 'https://b',
    proxy: async (req) => {
      calls.push(req);
      return row;
    },
  });
  const blueprint = { blueprint: items[0].nativeKey, values: {} };
  await rest.save({ ...draft, profile: 'ops', name: 'My report', blueprint });
  assert.equal(calls.at(-1).method, 'PUT');
  assert.deepEqual(calls.at(-1).params, { profile: 'ops' });
  assert.deepEqual(calls.at(-1).body, { updates: { name: 'My report' } });
  service.dispose();
});

test('history reads session end reasons and output ledger labels without inventing an outcome', async () => {
  const runs = [
    { id: 'a', source: 'cron', end_reason: 'cron_complete', started_at: 1700000000, ended_at: 1700000004 },
    { id: 'b', end_reason: 'cron_incomplete_no_output' },
    { id: 'c', title: 'CANCELLED · stopped by user', end_reason: 'cron_complete' },
    { id: 'd', source: 'cron_output', title: 'FAILED · nonzero exit' },
    { id: 'e', source: 'cron_output', title: 'COMPLETED · report' },
    { id: 'f', source: 'cron_output', title: 'MISSED · deadline' },
    { id: 'g', source: 'cron_output', title: 'DELIVERY FAILED' },
    { id: 'h', source: 'cron', title: 'FAILED · task name', ended_at: 1700000004 },
    { id: 'i', scheduler_owned: true },
    { id: 'j', ended_at: null, is_active: false },
    { id: 'k', status: 'error', end_reason: 'cron_complete' },
    { id: 'l', execution_status: 'ok', delivery_error: 'no channel' },
    { id: 'm', stop_reason: 'cron_complete' },
    { id: 'n', source: 'cron_output', title: 'OK' },
    { id: 'o', end_reason: 'cron_complete', error: 'job failed' },
    { id: 'p', source: 'cron', is_active: true },
  ];
  const rest = createAutomationRestClient({ baseUrl: 'https://gw', proxy: async () => ({ runs }) });
  const result = await rest.readOptions('runs', 'bot', 'demo');
  assert.deepEqual(
    result.map((r) => r.status),
    [
      'completed',
      'incomplete',
      'cancelled',
      'failed',
      'completed',
      'missed',
      'delivery_failed',
      'ended',
      'running',
      undefined,
      'error',
      'ok',
      'completed',
      'ok',
      'failed',
      'running',
    ],
  );
  assert.equal(result[0].duration, 4000);
  assert.equal(result[3].sessionId, undefined);
  assert.equal(result[11].delivery, 'delivery_failed');
});

function restFixture(response) {
  const requests = [];
  const client = createAutomationRestClient({
    baseUrl: 'https://gw',
    proxy: async (req) => {
      requests.push(req);
      return response(req);
    },
  });
  return { client, requests };
}

test('history keeps explicit stop reasons, milliseconds and session IDs for legacy responses', async () => {
  const statuses = ['ok', 'success', 'completed', 'cancelled', 'canceled', 'error', 'failed', 'missed', 'blocked_config'];
  const { client } = restFixture(() => statuses.map((status, i) => ({
    session_id: 's' + i, stop_reason: status.toUpperCase(), started_at: 1700000000000, ended_at: 1700000001200,
  })));
  const history = await client.readOptions('runs', 'bot', 'brief');
  assert.deepEqual(history.map((item) => item.status), statuses);
  assert.equal(history[0].sessionId, 's0');
  assert.equal(history[0].duration, 1200);
});

test('catalog normalizes mixed options, sends profile without run limits and rejects malformed data', async () => {
  const { client, requests } = restFixture(() => ({ skills: ['plain', null, { label: 'old' }, { slug: 'a', name: 'A' }] }));
  const skills = await client.readOptions('skills', 'bot');
  assert.deepEqual(skills.map(({ id, name }) => [id, name]), [['plain', 'plain'], ['2', 'old'], ['A', 'A']]);
  assert.equal(skills[1].status, undefined);
  assert.deepEqual(requests[0].params, { profile: 'bot' });
  await assert.rejects(client.readOptions('tools', 'bot'), /toolsets/);
  await assert.rejects(restFixture(() => null).client.readOptions('model', 'bot'), /model\/options/);
});

test('plain create, paused staging and pinning only resume fully configured jobs', async () => {
  const { client, requests } = restFixture((req) => req.method === 'PUT' ? { model: 'saved' } : { job: row });
  assert.equal(await client.save({ ...draft, options: undefined, repeat: '2', paused: true }), row.id);
  assert.equal(requests[0].body.repeat, 2);
  assert.equal(requests[0].body.paused, true);
  assert.equal(await client.save({ ...draft, options: cronOptions({ pinned: true }) }), row.id);
  assert.deepEqual(requests.map((r) => r.method), ['POST', 'POST', 'PUT', 'POST']);
  assert.equal(requests[1].body.paused, true);
  assert.deepEqual(requests[2].body.updates, { pinned: true });
  assert.equal(requests[3].path, '/api/cron/jobs/x%2Fy/resume');
  await assert.rejects(restFixture(() => ({})).client.save(draft), /Missing job id/);
});

test('edit pauses before changes, omits unchanged restrictions, resumes after changes and reports refusal', async () => {
  const { client, requests } = restFixture(() => row);
  const options = cronOptions({ enabled_toolsets: [] });
  const original = { ...row, jobId: row.id, options, promptFull: row.prompt, continuity: false };
  await client.save({ ...draft, options, name: 'changed', paused: true }, original);
  assert.match(requests[0].path, /pause$/);
  assert.equal(requests[1].body.updates.name, 'changed');
  assert.ok(!('enabled_toolsets' in requests[1].body.updates));
  await client.save({ ...draft, options, name: 'another' }, { ...original, enabled: false });
  assert.match(requests.at(-1).path, /resume$/);
  await assert.rejects(client.save({ ...draft, options: cronOptions({ pinned: true, model: 'm' }) }, original), /pinned/);
});

test('blueprint defaults skip overrides and a failed destination override identifies the existing job', async () => {
  const blueprint = { blueprint: 'daily', values: {} };
  const { client, requests } = restFixture((req) => {
    if (req.method === 'PUT') throw new Error('destination rejected');
    return row;
  });
  assert.equal(await client.save({ ...draft, blueprint, deliver: 'local' }), row.id);
  assert.equal(requests.length, 1);
  await assert.rejects(client.save({ ...draft, blueprint, deliver: 'bot-chat' }), { jobId: row.id });
  assert.deepEqual(requests.at(-1).body.updates, { deliver: 'bot-chat' });
});

test('scoped services save through REST and do not send advanced settings via legacy RPC', async () => {
  const rest = setup(async (req) => req.method === 'GET' ? [row] : row);
  await rest.service.loadJobs();
  assert.equal((await rest.service.createJob(draft)).jobId, row.id);
  assert.equal((await rest.service.updateJob(rest.state.automationJobsState.data[1], { ...draft, name: 'updated' })).jobId, row.id);
  assert.deepEqual(rest.state.automationPendingJobIds, []);
  rest.service.dispose();
  const legacy = setup(async () => ({ jobs: [row] }));
  await legacy.service.loadJobs();
  assert.equal((await legacy.service.createJob({ ...draft, paused: true })).ok, false);
  assert.equal((await legacy.service.createJob({ ...draft, options: cronOptions({ skills: ['ops'] }) })).ok, false);
  assert.equal((await legacy.service.createJob(draft)).ok, true);
  assert.equal(legacy.calls.filter(([, , req]) => req.action === 'add').length, 1);
  legacy.service.dispose();
});

test('catalog combines identical profile schemas while isolating failing gateways', async () => {
  const { service, state } = setup(async (req) => {
    if (req.baseUrl === 'https://a') throw new Error('offline');
    return { blueprints: [{ key: 'demo:report', source: 'plugin', fields: [] }] };
  });
  state.profiles.push({ name: 'ops' });
  await service.loadBlueprints();
  assert.deepEqual(state.automationBlueprintsState.data.map((b) => b.availableProfiles), [['bot', 'ops']]);
  assert.match(state.automationBlueprintsState.warning, /offline/);
  service.dispose();
});
