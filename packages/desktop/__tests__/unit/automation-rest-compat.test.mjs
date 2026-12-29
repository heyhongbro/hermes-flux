/**
 * automationRest 上游兼容性修复单元测试
 * (packages/desktop/__tests__/unit/automation-rest-compat.test.mjs)
 *
 * 覆盖三项既有 REST 契约缺陷：
 * 1. PUT /api/cron/jobs/:id 剔除 continuity，避免触发上游 _DASHBOARD_UPDATABLE_FIELDS HTTP 400；
 * 2. readOptions('model') 切换为 GET /api/model/options 并复用 normalizeModelCatalog 解析 providers[].models，
 *    同时兼容历史顶层 models / 数组载荷；
 * 3. runJob() 切换为 POST /api/cron/jobs/:id/trigger（消除命中 SPA GET 兜底导致的 405）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { cronOptions } from '@hermes-flux/core';
import { createAutomationRestClient } from '../../dist/renderer/automationRest.mjs';

const baseDraft = {
  name: 'nightly-audit',
  profile: 'ops',
  schedule: '0 2 * * *',
  prompt: 'Run nightly audit',
  deliver: 'local',
  gatewayId: 'gw-1',
  options: cronOptions(),
};

test('save() strips continuity from PUT /api/cron/jobs/:id on both create and edit while preserving POST continuity', async () => {
  const calls = [];
  const row = {
    id: 'job-cont-1',
    name: 'nightly-audit',
    profile: 'ops',
    enabled: true,
    prompt: 'Run nightly audit',
    schedule: '0 2 * * *',
    deliver: 'local',
    continuity: true,
  };

  const client = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async (req) => {
      calls.push(req);
      if (req.method === 'PUT') {
        const updates = req.body?.updates ?? {};
        if ('continuity' in updates) {
          throw new Error('HTTP 400: {"detail":"Field not updatable: continuity"}');
        }
        return { ...row, ...updates };
      }
      if (req.method === 'POST' && req.path === '/api/cron/jobs') {
        return { job: row };
      }
      return { ok: true };
    },
  });

  // 1. Create with continuity: true only -> POST carries continuity: true, NO PUT with continuity
  const createdId = await client.save({ ...baseDraft, continuity: true });
  assert.equal(createdId, 'job-cont-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/api/cron/jobs');
  assert.equal(calls[0].body.continuity, true);
  assert.equal(calls[0].body.paused, false);

  // 2. Create with continuity: true + failure_deliver -> staged PUT must NOT include continuity
  calls.length = 0;
  const createdWithExtra = await client.save({
    ...baseDraft,
    continuity: true,
    options: cronOptions({ failure_deliver: 'alerts' }),
  });
  assert.equal(createdWithExtra, 'job-cont-1');
  const createPut = calls.find((c) => c.method === 'PUT');
  assert.ok(createPut, 'expected follow-up PUT for failure_deliver');
  assert.deepEqual(createPut.body, { updates: { failure_deliver: 'alerts' } });
  assert.equal('continuity' in createPut.body.updates, false);

  // 3. Edit toggling continuity alongside name -> PUT sends only name, strips continuity
  calls.length = 0;
  const original = {
    jobId: 'job-cont-1',
    name: 'nightly-audit',
    profile: 'ops',
    enabled: true,
    promptFull: 'Run nightly audit',
    schedule: '0 2 * * *',
    deliver: 'local',
    repeat: null,
    continuity: false,
    options: cronOptions(),
  };
  const editedId = await client.save({ ...baseDraft, name: 'nightly-audit-v2', continuity: true }, original);
  assert.equal(editedId, 'job-cont-1');
  const editPut = calls.find((c) => c.method === 'PUT');
  assert.ok(editPut);
  assert.deepEqual(editPut.body, { updates: { name: 'nightly-audit-v2' } });
  assert.equal('continuity' in editPut.body.updates, false);

  // 4. Edit changing ONLY continuity -> no invalid PUT sent
  calls.length = 0;
  const contOnlyId = await client.save({ ...baseDraft, continuity: true }, original);
  assert.equal(contOnlyId, 'job-cont-1');
  assert.equal(calls.some((c) => c.method === 'PUT'), false);
});

test('readOptions("model") uses GET /api/model/options with normalizeModelCatalog and preserves legacy models payloads', async () => {
  const calls = [];
  const modernClient = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async (req) => {
      calls.push(req);
      if (req.path === '/api/models') {
        throw new Error('HTTP 404: {"detail":"Not Found"}');
      }
      assert.equal(req.path, '/api/model/options');
      return {
        model: 'gpt-4o',
        provider: 'openai',
        providers: [
          {
            slug: 'openai',
            name: 'OpenAI',
            configured: true,
            models: ['gpt-4o', 'gpt-4o-mini', 'o1-locked'],
            unavailable_models: ['o1-locked'],
          },
          {
            slug: 'anthropic',
            name: 'Anthropic',
            configured: false,
            models: ['claude-sonnet-4'],
          },
        ],
      };
    },
  });

  const modernModels = await modernClient.readOptions('model', 'ops');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].path, '/api/model/options');
  assert.deepEqual(calls[0].params, { profile: 'ops' });
  assert.deepEqual(
    modernModels.map(({ id, provider }) => [id, provider]),
    [
      ['gpt-4o', 'openai'],
      ['gpt-4o-mini', 'openai'],
    ],
  );
  assert.ok(modernModels.every((m) => typeof m.name === 'string' && m.name.length > 0));

  // Empty providers array returns [] without throwing
  const emptyProvidersClient = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async () => ({ providers: [] }),
  });
  assert.deepEqual(await emptyProvidersClient.readOptions('model', 'ops'), []);

  // Legacy top-level { models: [...] } shape remains compatible
  const legacyObjClient = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async (req) => {
      assert.equal(req.path, '/api/model/options');
      return { models: ['legacy-a', { id: 'legacy-b', name: 'Legacy B' }] };
    },
  });
  const legacyObjModels = await legacyObjClient.readOptions('model', 'ops');
  assert.deepEqual(
    legacyObjModels.map(({ id, name }) => [id, name]),
    [
      ['legacy-a', 'legacy-a'],
      ['legacy-b', 'Legacy B'],
    ],
  );

  // Legacy bare array shape remains compatible
  const legacyArrClient = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async () => ['bare-model'],
  });
  const legacyArrModels = await legacyArrClient.readOptions('model', 'ops');
  assert.deepEqual(
    legacyArrModels.map(({ id, name }) => [id, name]),
    [['bare-model', 'bare-model']],
  );

  // Malformed payload still rejects with endpoint path
  const badClient = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async () => ({ unexpected: true }),
  });
  await assert.rejects(() => badClient.readOptions('model', 'ops'), /\/api\/model\/options/);
});

test('runJob() posts to POST /api/cron/jobs/:id/trigger instead of /run (405 SPA fallback)', async () => {
  const calls = [];
  const client = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async (req) => {
      calls.push(req);
      if (req.path.endsWith('/run')) {
        throw new Error('HTTP 405: {"detail":"Method Not Allowed"}');
      }
      return { ok: true, triggered: true };
    },
  });

  const resScoped = await client.runJob('job/with space', 'coder');
  assert.deepEqual(resScoped, { ok: true, triggered: true });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/api/cron/jobs/job%2Fwith%20space/trigger');
  assert.deepEqual(calls[0].params, { profile: 'coder' });

  await client.runJob('plain-job', 'all');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].path, '/api/cron/jobs/plain-job/trigger');
  assert.equal(calls[1].params, undefined);
});
