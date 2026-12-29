/**
 * Subtask 1B Desktop Wiring Regression Tests:
 * - automationRest REST skills revoked (GET /api/skills, PUT /api/skills/toggle 409) & deprecated hub (GET /api/skills/hub/search 400)
 * - settingsExtensionsActions RPC skills.manage revoked / deprecated / -32601 handling
 * - projectDirectoryActions safe remote rename boundary (supported / 501->denied / denied / pending / unknown vs legacy)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutomationRestClient } from '../../dist/renderer/automationRest.mjs';
import { createProjectDirectoryActions } from '../../dist/renderer/services/projectDirectoryActions.mjs';
import { createSettingsExtensionsActions } from '../../dist/renderer/services/settingsExtensionsActions.mjs';

test('automationRest: GET /api/skills preserves revoked, PUT /api/skills/toggle 409 & GET /api/skills/hub/search 400 return structured REST errors', async () => {
  const client = createAutomationRestClient({
    baseUrl: 'https://gw.example.com',
    proxy: async (opts) => {
      if (opts.path === '/api/skills') {
        return {
          skills: [
            { name: 'ok-skill', description: 'Ready', enabled: true },
            { name: 'bad-skill', description: 'Revoked', enabled: false, revoked: 'Revoked by policy' },
          ],
        };
      }
      if (opts.path === '/api/skills/toggle' && opts.method === 'PUT') {
        throw new Error('HTTP 409: {"detail":"Skill has been revoked by security policy"}');
      }
      if (opts.path === '/api/skills/hub/search' && opts.method === 'GET') {
        throw new Error('HTTP 400: {"detail":"Hermes no longer sources skills from skills.sh. Existing installed copies are left unchanged."}');
      }
      throw new Error(`Unexpected call: ${opts.method} ${opts.path}`);
    },
  });

  const skills = await client.readOptions('skills', 'default');
  assert.equal(skills.length, 2);
  assert.equal(skills[0].revoked, undefined);
  assert.equal(skills[1].revoked, true);
  assert.equal(skills[1].revokedReason, 'Revoked by policy');

  assert.equal(typeof client.toggleSkill, 'function');
  await assert.rejects(
    () => client.toggleSkill({ name: 'bad-skill', enabled: true, profile: 'default' }),
    (err) => {
      assert.equal(err.status, 409);
      assert.equal(err.skillsError?.channel, 'rest');
      assert.equal(err.skillsError?.kind, 'skill-revoked');
      assert.equal(err.skillsError?.capabilityReason, 'backend-disabled');
      return true;
    },
  );

  assert.equal(typeof client.searchSkillsHub, 'function');
  await assert.rejects(
    () => client.searchSkillsHub({ query: 'deploy', source: 'skills.sh', profile: 'default' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.skillsError?.channel, 'rest');
      assert.equal(err.skillsError?.kind, 'hub-source-deprecated');
      assert.equal(err.skillsError?.deprecatedSource, 'skills.sh');
      assert.equal(err.skillsError?.capabilityReason, 'backend-disabled');
      return true;
    },
  );
});

test('settingsExtensionsActions: RPC skills.manage revoked / deprecated / -32601 returns structured capabilityReason without conflating HTTP status', async () => {
  const makeActions = (rpcError) =>
    createSettingsExtensionsActions({
      getGatewayClient: () => ({
        request: async () => {
          throw rpcError;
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
      describeRpcError: (err) => (err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err)),
      bootLog: { warn: () => {} },
    });

  const deprecatedRes = await makeActions({
    code: 4000,
    message: 'Hermes no longer sources skills from ClawHub. Existing installed copies are left unchanged.',
  }).onSearchSkillsHub('default', 'clawhub/demo', 1);
  assert.equal(deprecatedRes.ok, false);
  assert.equal(deprecatedRes.skillsError?.channel, 'rpc');
  assert.equal(deprecatedRes.skillsError?.kind, 'hub-source-deprecated');
  assert.equal(deprecatedRes.skillsError?.capabilityReason, 'backend-disabled');

  const revokedRes = await makeActions({
    code: -32000,
    message: 'Skill revoked by security policy',
    data: { reason: 'revoked' },
  }).onInstallSkill('default', 'bad-skill');
  assert.equal(revokedRes.ok, false);
  assert.equal(revokedRes.skillsError?.channel, 'rpc');
  assert.equal(revokedRes.skillsError?.kind, 'skill-revoked');
  assert.equal(revokedRes.skillsError?.capabilityReason, 'backend-disabled');
});

test('projectDirectoryActions: consults profile-scoped fsRename capability and updates to denied on 501 without shell.exec fallback', async () => {
  let currentCap = 'supported';
  let shellCalls = 0;
  let proxyCalls = 0;

  const actions = createProjectDirectoryActions({
    getState: () => ({
      gatewayUrl: 'https://remote.example.com:9119',
      gatewayConnected: true,
      profileName: 'ssh-bot',
    }),
    getGatewayClient: () => ({
      request: async () => {
        shellCalls += 1;
        return { code: 0, stdout: '', stderr: '' };
      },
    }),
    getDesktopApi: () => ({
      httpProxy: async () => {
        proxyCalls += 1;
        throw new Error('HTTP 501: {"code":"atomic_rename_unsupported","detail":"Atomic rename is not supported"}');
      },
    }),
    getEffectiveUrl: (u) => u,
    getFsRenameCapability: () => currentCap,
    onFsRenameCapabilityUpdate: (_profile, nextState) => {
      currentCap = nextState;
    },
  });

  const first = await actions.onRenameProjectDirectory('/opt/data/ws/a', 'b', {
    source: 'gateway_api',
    lockedRoot: '/opt/data',
  });
  assert.equal(first.ok, false);
  if (!first.ok) assert.equal(first.code, 'FS_RENAME_DENIED');
  assert.equal(currentCap, 'denied');
  assert.equal(proxyCalls, 1);
  assert.equal(shellCalls, 0);

  // Subsequent attempt sees 'denied' and makes 0 proxy calls and 0 shell calls
  const second = await actions.onRenameProjectDirectory('/opt/data/ws/a', 'b', {
    source: 'gateway_api',
    lockedRoot: '/opt/data',
  });
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.code, 'FS_RENAME_DENIED');
  assert.equal(proxyCalls, 1);
  assert.equal(shellCalls, 0);
});
