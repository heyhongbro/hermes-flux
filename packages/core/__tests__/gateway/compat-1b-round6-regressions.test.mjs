/**
 * Subtask 1B Round 6 regression tests (Core) —
 * R5-P1-1 (monotonic per-(gatewayId, profile) status-write ordering rejecting superseded status responses),
 * R5-P2-3 (redacting space-containing Windows & POSIX paths and residual path fragments across zh & en while preserving 1.1.2).
 * (packages/core/__tests__/gateway/compat-1b-round6-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifySkillsRestError,
  classifySkillsRpcError,
  createGatewayCapabilityStore,
  sanitizeCapabilityNoticeText,
} from '../../dist/index.js';

test('R5-P1-1 (Core Store): monotonic per-(gatewayId, profile) statusSeq rejects superseded status write before mutating store', () => {
  const store = createGatewayCapabilityStore();
  assert.equal(
    typeof store.allocateStatusRequestSeq,
    'function',
    'GatewayCapabilityStore must expose allocateStatusRequestSeq for monotonic status ordering',
  );
  assert.equal(
    typeof store.getLatestAppliedStatusSeq,
    'function',
    'GatewayCapabilityStore must expose getLatestAppliedStatusSeq',
  );

  // Two concurrent status lookups on the same (gw-a, work) share the same valid fence
  const fence1 = store.captureWriteFence('gw-a', 'work');
  const seq1 = store.allocateStatusRequestSeq('gw-a', 'work');
  const fence2 = store.captureWriteFence('gw-a', 'work');
  const seq2 = store.allocateStatusRequestSeq('gw-a', 'work');
  assert.ok(seq2 > seq1, 'statusSeq must be strictly increasing');

  // Newer lookup (#2) arrives first with explicit denial (0.22.5 + fs_rename: false)
  store.applyStatusSnapshot(
    'gw-a',
    {
      verified: true,
      rawVersion: '0.22.5',
      authRequired: false,
      fsRename: false,
      profile: 'work',
      statusSeq: seq2,
    },
    fence2,
  );
  assert.equal(store.getProfileCapabilities('gw-a', 'work').fsRename, 'denied');
  assert.equal(store.getLatestAppliedStatusSeq('gw-a', 'work'), seq2);

  // Older lookup (#1) arrives later with same version 0.22.5 and no fs_rename flag -> MUST be rejected!
  store.applyStatusSnapshot(
    'gw-a',
    {
      verified: true,
      rawVersion: '0.22.5',
      authRequired: false,
      profile: 'work',
      statusSeq: seq1,
    },
    fence1,
  );
  assert.equal(
    store.getProfileCapabilities('gw-a', 'work').fsRename,
    'denied',
    'superseded statusSeq must NOT overwrite explicit denied back to legacy',
  );
  assert.equal(store.getLatestAppliedStatusSeq('gw-a', 'work'), seq2);

  // Different profile on the same gateway is independently ordered
  const otherSeq = store.allocateStatusRequestSeq('gw-a', 'other');
  const otherFence = store.captureWriteFence('gw-a', 'other');
  store.applyStatusSnapshot(
    'gw-a',
    {
      verified: true,
      rawVersion: '0.22.5',
      authRequired: false,
      profile: 'other',
      statusSeq: otherSeq,
    },
    otherFence,
  );
  assert.equal(store.getProfileCapabilities('gw-a', 'other').fsRename, 'legacy');
  assert.equal(store.getProfileCapabilities('gw-a', 'work').fsRename, 'denied');

  // Invalidation advances status floor so pre-invalidation seq is rejected even without fence
  const preRestartSeq = store.allocateStatusRequestSeq('gw-a', 'work');
  store.recordGatewayRestartCompleted('gw-a');
  store.applyStatusSnapshot('gw-a', {
    verified: true,
    rawVersion: '0.22.5',
    authRequired: false,
    profile: 'work',
    statusSeq: preRestartSeq,
  });
  assert.equal(
    store.getProfileCapabilities('gw-a', 'work').fsRename,
    'unknown',
    'pre-invalidation statusSeq must be rejected after gateway restart',
  );
});

test('R5-P2-3 (Core Sanitization): redacts space-containing Windows and POSIX paths and fragments across zh & en while preserving 1.1.2', () => {
  const cases = [
    {
      input: 'Revoked at C:\\Users\\Sample User\\private\\skills by policy',
      forbidden: ['C:\\Users', 'Sample User', 'Sample', 'User\\private\\skills', '\\private\\skills'],
    },
    {
      input: 'Revoked at /home/Sample User/private/skills due to security advisory',
      forbidden: ['/home/', 'Sample User', 'Sample', 'User/private/skills', '/private/skills'],
    },
    {
      input: 'Blocked in /Users/Jane Doe/My Skills/alpha for safety',
      forbidden: ['/Users/', 'Jane Doe', 'My Skills', 'Skills/alpha'],
    },
    {
      input: 'Residual fragments User\\private\\skills and User/private/skills',
      forbidden: ['User\\private\\skills', 'User/private/skills', '\\private\\skills', '/private/skills'],
    },
  ];

  for (const c of cases) {
    const cleaned = sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(!cleaned.includes(bad), `sanitizeCapabilityNoticeText leaked "${bad}" in "${cleaned}"`);
    }

    for (const lang of ['zh', 'en']) {
      const restErr = classifySkillsRestError({ status: 409, detail: c.input }, '/api/skills/toggle', lang);
      const rpcErr = classifySkillsRpcError({ code: -32000, message: c.input }, lang);
      for (const bad of c.forbidden) {
        assert.ok(
          !restErr.userMessage.includes(bad),
          `REST(${lang}) leaked "${bad}" in "${restErr.userMessage}"`,
        );
        assert.ok(
          !rpcErr.userMessage.includes(bad),
          `RPC(${lang}) leaked "${bad}" in "${rpcErr.userMessage}"`,
        );
      }
    }
  }

  assert.ok(
    sanitizeCapabilityNoticeText('Requires Hermes Gateway 1.1.2 or higher').includes('1.1.2'),
    'SemVer 1.1.2 must remain visible',
  );
});
