/**
 * Subtask 1B Desktop Branch Coverage Supplement:
 * Covers remaining success/fallback branches of automationRest.toggleSkill, searchSkillsHub,
 * and settingsExtensionsActions RPC error handling.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutomationRestClient } from '../../dist/renderer/automationRest.mjs';
import { createSettingsExtensionsActions } from '../../dist/renderer/services/settingsExtensionsActions.mjs';

test('automationRest: toggleSkill & searchSkillsHub success paths and non-409/400 error passthrough', async () => {
  const seen = [];
  const client = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async (opts) => {
      seen.push(opts);
      if (opts.path === '/api/skills/toggle') {
        if (opts.body.name === 'fail-500') throw new Error('HTTP 500: boom');
        return { ok: true, name: opts.body.name, enabled: opts.body.enabled };
      }
      if (opts.path === '/api/skills/hub/search') {
        if (opts.params?.q === 'boom') throw new Error('HTTP 502: bad gateway');
        return { results: [] };
      }
      return {};
    },
  });

  const okToggle = await client.toggleSkill({
    name: 's1',
    enabled: false,
    profile: 'work',
    path: '/skills/s1',
  });
  assert.equal(okToggle.ok, true);
  assert.deepEqual(seen[0].params, { profile: 'work' });
  assert.equal(seen[0].body.path, '/skills/s1');

  await client.toggleSkill({ name: 's2', enabled: true });
  assert.equal(seen[1].params, undefined);

  await assert.rejects(
    () => client.toggleSkill({ name: 'fail-500', enabled: true }),
    (err) => err.status === 500 && err.skillsError?.kind === 'other',
  );

  const okSearch = await client.searchSkillsHub({
    query: 'git',
    source: 'all',
    limit: 10,
    profile: 'work',
  });
  assert.deepEqual(okSearch, { results: [] });
  assert.deepEqual(seen[3].params, { q: 'git', source: 'all', limit: '10', profile: 'work' });

  await client.searchSkillsHub({ query: 'minimal' });
  assert.deepEqual(seen[4].params, { q: 'minimal' });

  await assert.rejects(
    () => client.searchSkillsHub({ query: 'boom' }),
    (err) => err.status === 502 && err.skillsError?.kind === 'other',
  );
});

test('settingsExtensionsActions: generic RPC errors pass through describeRpcError without skillsError', async () => {
  const actions = createSettingsExtensionsActions({
    getGatewayClient: () => ({
      request: async () => {
        throw new Error('ECONNRESET');
      },
    }),
    isConnected: () => true,
    getFallbackProfile: () => 'default',
    getActiveBotDetail: () => undefined,
    getSettingsSkills: () => ({ status: 'idle' }),
    getMcpStatus: () => 'idle',
    getSkillsStatus: () => 'idle',
    getSection: () => 'extensions',
    refreshActiveCapabilities: async () => {},
    loadExtensions: async () => {},
    t: (key) => key,
    describeRpcError: (err) => `described:${err instanceof Error ? err.message : String(err)}`,
    bootLog: { warn: () => {} },
  });

  const s = await actions.onSearchSkillsHub('default', 'q', 1);
  assert.equal(s.ok, false);
  assert.equal(s.message, 'described:ECONNRESET');
  assert.equal(s.skillsError, undefined);

  const i = await actions.onInstallSkill('default', 'demo');
  assert.equal(i.ok, false);
  assert.equal(i.message, 'described:ECONNRESET');
  assert.equal(i.skillsError, undefined);
});
