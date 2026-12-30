/**
 * Subtask 1B Deliverable 4: Skills Revoked & Deprecated Hub Handling
 * Strictly separated REST (HTTP 409/400 + GET /api/skills revoked field) vs RPC (skills.manage JSON-RPC errors).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../dist/index.js';

test('REST channel: normalizeRestSkillsList preserves optional revoked and revokedReason fields', () => {
  assert.equal(typeof core.normalizeRestSkillsList, 'function');
  const rows = core.normalizeRestSkillsList({
    skills: [
      { name: 'safe-skill', description: 'Normal skill', enabled: true },
      {
        name: 'revoked-skill',
        description: 'Revoked for security reasons',
        enabled: false,
        revoked: 'Revoked by security policy CVE-2026-0001',
      },
      {
        name: 'bool-revoked',
        description: 'Blocked skill',
        enabled: false,
        revoked: true,
      },
    ],
  });

  assert.equal(rows.length, 3);
  assert.equal(rows[0].revoked, false);
  assert.equal(rows[0].revokedReason, undefined);
  assert.equal(rows[1].revoked, true);
  assert.equal(rows[1].revokedReason, 'Revoked by security policy CVE-2026-0001');
  assert.equal(rows[2].revoked, true);
});

test('REST channel: classifySkillsRestError maps PUT /api/skills/toggle 409 and GET /api/skills/hub/search 400 without blaming low gateway version', () => {
  assert.equal(typeof core.classifySkillsRestError, 'function');

  // PUT /api/skills/toggle HTTP 409 -> skill-revoked (backend-disabled, never low-gateway-version)
  const toggle409 = core.classifySkillsRestError(
    {
      status: 409,
      detail: 'Skill revoked by registry security advisory',
      endpoint: '/api/skills/toggle',
    },
    '/api/skills/toggle',
    'zh',
  );
  assert.equal(toggle409.channel, 'rest');
  assert.equal(toggle409.kind, 'skill-revoked');
  assert.equal(toggle409.status, 409);
  assert.equal(toggle409.capabilityReason, 'backend-disabled');
  assert.ok(toggle409.userMessage.length > 0);
  assert.doesNotMatch(toggle409.userMessage, /版本过低|version/i);

  // GET /api/skills/hub/search HTTP 400 (skills.sh / ClawHub) -> hub-source-deprecated (backend-disabled)
  const search400SkillsSh = core.classifySkillsRestError(
    new Error('HTTP 400: {"detail":"Hermes no longer sources skills from skills.sh. Existing installed copies are left unchanged."}'),
    '/api/skills/hub/search',
    'en',
  );
  assert.equal(search400SkillsSh.channel, 'rest');
  assert.equal(search400SkillsSh.kind, 'hub-source-deprecated');
  assert.equal(search400SkillsSh.status, 400);
  assert.equal(search400SkillsSh.deprecatedSource, 'skills.sh');
  assert.equal(search400SkillsSh.capabilityReason, 'backend-disabled');
  assert.doesNotMatch(search400SkillsSh.userMessage, /upgrade|too low|version/i);

  const search400ClawHub = core.classifySkillsRestError(
    {
      status: 400,
      detail: 'Hermes no longer sources skills from ClawHub. Existing installed copies are left unchanged.',
    },
    '/api/skills/hub/search',
    'zh',
  );
  assert.equal(search400ClawHub.kind, 'hub-source-deprecated');
  assert.equal(search400ClawHub.deprecatedSource, 'clawhub');
  assert.equal(search400ClawHub.capabilityReason, 'backend-disabled');

  // Ordinary 404 or 500 must NOT be misclassified as revoked or deprecated
  const err500 = core.classifySkillsRestError({ status: 500, detail: 'Internal error' }, '/api/skills/toggle', 'en');
  assert.equal(err500.kind, 'other');
});

test('RPC channel (skills.manage): classifySkillsRpcError parses JSON-RPC errors without conflating HTTP status codes', () => {
  assert.equal(typeof core.classifySkillsRpcError, 'function');

  // JSON-RPC error with revoked skill payload
  const rpcRevoked = core.classifySkillsRpcError(
    {
      code: -32000,
      message: 'Skill "bad-skill" has been revoked and cannot be enabled or installed',
      data: { reason: 'revoked', code: 'SKILL_REVOKED' },
    },
    'en',
  );
  assert.equal(rpcRevoked.channel, 'rpc');
  assert.equal(rpcRevoked.kind, 'skill-revoked');
  assert.equal(rpcRevoked.rpcCode, -32000);
  assert.equal(rpcRevoked.capabilityReason, 'backend-disabled');

  // JSON-RPC error with deprecated hub source
  const rpcDeprecated = core.classifySkillsRpcError(
    {
      code: 4000,
      message: 'Hermes no longer sources skills from skills.sh. Existing installed copies are left unchanged.',
    },
    'zh',
  );
  assert.equal(rpcDeprecated.channel, 'rpc');
  assert.equal(rpcDeprecated.kind, 'hub-source-deprecated');
  assert.equal(rpcDeprecated.deprecatedSource, 'skills.sh');
  assert.equal(rpcDeprecated.capabilityReason, 'backend-disabled');

  // JSON-RPC -32601 -> method-unsupported (backend-disabled; skills.manage existed since 0.21.6, never claim v1.1.2+)
  const rpcUnsupported = core.classifySkillsRpcError(
    { code: -32601, message: 'Method not found: skills.manage' },
    'en',
  );
  assert.equal(rpcUnsupported.channel, 'rpc');
  assert.equal(rpcUnsupported.kind, 'method-unsupported');
  assert.equal(rpcUnsupported.capabilityReason, 'backend-disabled');

  // Pure numeric code 409 or 400 on RPC without revoked/deprecated semantics must NOT be treated as REST 409/400!
  const rpcGeneric400 = core.classifySkillsRpcError(
    { code: 400, message: 'Generic validation failure' },
    'en',
  );
  assert.equal(rpcGeneric400.kind, 'other');
});
