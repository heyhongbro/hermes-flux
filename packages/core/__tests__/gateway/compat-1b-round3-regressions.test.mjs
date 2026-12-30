/**
 * Subtask 1B Round 3 regression tests — Core capabilities, semver, monotonic removal fence,
 * rename non-501/timeout boundary, and IPv4/IPv6 sanitization (R2-3, R2-5, R2-6, R2-7)
 * (packages/core/__tests__/gateway/compat-1b-round3-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifySkillsRestError,
  classifySkillsRpcError,
  compareGatewaySemver,
  createGatewayCapabilityStore,
  renameProjectDirectory,
  sanitizeCapabilityNoticeText,
} from '../../dist/index.js';

test('R2-3: malformed semver (0.22.5junk, 0.22.5.99) and cleared version:null NEVER authorize legacy shell rename', async () => {
  // 1. Exact semver anchor rejects trailing junk and 4-segment versions while accepting valid prerelease/build
  assert.equal(compareGatewaySemver('0.22.5junk', '1.0.7'), null);
  assert.equal(compareGatewaySemver('0.22.5.99', '1.0.7'), null);
  assert.equal(compareGatewaySemver('0.22.5-rc.1', '1.0.7'), -1);
  assert.equal(compareGatewaySemver('0.22.5+build.7', '1.0.7'), -1);

  const store = createGatewayCapabilityStore();
  let shellCalls = 0;
  const execShell = async () => {
    shellCalls += 1;
    return { code: 0, stdout: '', stderr: '' };
  };

  for (const badVersion of ['0.22.5junk', '0.22.5.99']) {
    const gwId = `gw-malformed-${badVersion}`;
    store.applyStatusSnapshot(gwId, {
      verified: true,
      rawVersion: badVersion,
      profile: 'default',
    });
    const cap = store.getProfileCapabilities(gwId, 'default');
    assert.equal(cap.fsRename, 'unknown', `${badVersion} must resolve to unknown, never legacy`);
    const res = await renameProjectDirectory('/srv/ws/a', 'b', {
      gatewayUrl: 'https://gw.example',
      profile: 'default',
      fsRenameCapability: cap.fsRename,
      execShell,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'FS_RENAME_UNKNOWN');
    assert.equal(shellCalls, 0, `${badVersion} must NEVER invoke shell.exec`);
  }

  // 2. Previously verified 0.22.5 legacy gateway receiving cleared version: null MUST demote from legacy -> unknown
  store.applyStatusSnapshot('gw-clear-ver', {
    verified: true,
    rawVersion: '0.22.5',
    profile: 'default',
  });
  assert.equal(store.getProfileCapabilities('gw-clear-ver', 'default').fsRename, 'legacy');

  // Case A: verified omitted + rawVersion: null
  store.applyStatusSnapshot('gw-clear-ver', {
    rawVersion: null,
    profile: 'default',
  });
  assert.equal(
    store.getProfileCapabilities('gw-clear-ver', 'default').fsRename,
    'unknown',
    'clearing rawVersion to null must immediately demote legacy -> unknown even without verified:false',
  );
  const resClearedA = await renameProjectDirectory('/srv/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    profile: 'default',
    fsRenameCapability: store.getProfileCapabilities('gw-clear-ver', 'default').fsRename,
    execShell,
  });
  assert.equal(resClearedA.ok, false);
  assert.equal(shellCalls, 0);

  // Case B: verified: true + rawVersion: null
  store.applyStatusSnapshot('gw-clear-ver-2', {
    verified: true,
    rawVersion: '0.22.5',
    profile: 'default',
  });
  assert.equal(store.getProfileCapabilities('gw-clear-ver-2', 'default').fsRename, 'legacy');
  store.applyStatusSnapshot('gw-clear-ver-2', {
    verified: true,
    rawVersion: null,
    profile: 'default',
  });
  assert.equal(
    store.getProfileCapabilities('gw-clear-ver-2', 'default').fsRename,
    'unknown',
    'verified status with rawVersion: null must demote legacy -> unknown',
  );
});

test('R2-5: removeGateway + re-add same gatewayId advances store-wide invalidationVersion so pre-removal fences stay invalid', () => {
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-readd', {
    verified: true,
    rawVersion: '1.1.2',
    fsRename: true,
    profile: 'default',
  });
  const preRemovalFence = store.captureWriteFence('gw-readd', 'default');
  assert.equal(store.isFenceValid(preRemovalFence), true);

  store.removeGateway('gw-readd');
  assert.equal(store.isFenceValid(preRemovalFence), false);

  // Re-add the exact same gatewayId with matching clientInstanceId/socketGeneration/transportKind
  store.applyStatusSnapshot('gw-readd', {
    verified: true,
    rawVersion: '1.1.2',
    fsRename: true,
    profile: 'default',
    clientInstanceId: preRemovalFence.clientInstanceId,
    socketGeneration: preRemovalFence.socketGeneration,
    transportKind: preRemovalFence.transportKind,
  });

  assert.equal(
    store.isFenceValid(preRemovalFence),
    false,
    'pre-removal fence MUST remain invalid after removeGateway + re-add',
  );
  const wrote = store.recordProbeResult(preRemovalFence, {
    capability: 'fsRename',
    ok: false,
    fsRenameState: 'denied',
    error: { status: 501, detail: 'late pre-removal 501' },
  });
  assert.equal(wrote, false);
  assert.equal(store.getProfileCapabilities('gw-readd', 'default').fsRename, 'supported');
});

test('R2-6: non-501 HTTP statuses (404, 507) and timeouts NEVER mark fsRename denied or backend-disabled', async () => {
  const non501Cases = [
    {
      label: 'HTTP 404 with atomic_rename_unsupported',
      err: Object.assign(new Error('HTTP 404 {"code":"atomic_rename_unsupported"}'), { status: 404 }),
    },
    {
      label: 'HTTP 507 with rename_backend_unsupported',
      err: Object.assign(new Error('HTTP 507 {"code":"rename_backend_unsupported"}'), { status: 507 }),
    },
    {
      label: 'Timeout error mentioning atomic_rename_unsupported path',
      err: new Error('request timed out at /x/atomic_rename_unsupported'),
    },
  ];

  for (const c of non501Cases) {
    let capabilityUpdateCalled = 0;
    const res = await renameProjectDirectory('/srv/ws/a', 'b', {
      gatewayUrl: 'https://gw.example',
      profile: 'default',
      fsRenameCapability: 'supported',
      platformBridge: {
        httpProxy: async () => {
          throw c.err;
        },
      },
      onFsRenameCapabilityUpdate: () => {
        capabilityUpdateCalled += 1;
      },
    });
    assert.equal(res.ok, false, `${c.label}: must fail`);
    assert.equal(capabilityUpdateCalled, 0, `${c.label}: must NOT mark fsRename denied`);
    assert.notEqual(res.code, 'FS_RENAME_DENIED', `${c.label}: must NOT return FS_RENAME_DENIED`);
    assert.notEqual(
      res.capabilityReason,
      'backend-disabled',
      `${c.label}: must NOT classify as backend-disabled`,
    );
  }

  // Positive control: actual HTTP 501 DOES mark fsRename denied
  let deniedState = null;
  const res501 = await renameProjectDirectory('/srv/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    profile: 'default',
    fsRenameCapability: 'supported',
    platformBridge: {
      httpProxy: async () => {
        throw Object.assign(new Error('HTTP 501 {"code":"atomic_rename_unsupported"}'), { status: 501 });
      },
    },
    onFsRenameCapabilityUpdate: (state) => {
      deniedState = state;
    },
  });
  assert.equal(res501.ok, false);
  assert.equal(deniedState, 'denied');
  assert.equal(res501.capabilityReason, 'backend-disabled');
});

test('R2-7: sanitizeCapabilityNoticeText and skills classifiers strip bare IPv4 and IPv6 addresses in zh-CN & en-US', () => {
  const ipv4Clean = sanitizeCapabilityNoticeText('Revoked by 10.12.13.14');
  assert.ok(!ipv4Clean.includes('10.12.13.14'), `IPv4 leaked: ${ipv4Clean}`);

  const ipv4PortClean = sanitizeCapabilityNoticeText('Blocked at 192.168.10.20:9119 policy');
  assert.ok(!ipv4PortClean.includes('192.168.10.20'), `IPv4:port leaked: ${ipv4PortClean}`);

  const ipv6Clean = sanitizeCapabilityNoticeText('Revoked by 2001:db8::1 and [::1]:8080');
  assert.ok(!ipv6Clean.includes('2001:db8::1'), `IPv6 leaked: ${ipv6Clean}`);
  assert.ok(!ipv6Clean.includes('::1'), `bracketed IPv6 leaked: ${ipv6Clean}`);

  // 3-segment semver remains intact
  const semverClean = sanitizeCapabilityNoticeText('Requires 1.1.2 gateway');
  assert.ok(semverClean.includes('1.1.2'), `semver should be preserved: ${semverClean}`);

  for (const lang of ['zh', 'en']) {
    const rpcErr = classifySkillsRpcError({ code: -32000, message: 'Revoked by 10.12.13.14' }, lang);
    assert.equal(rpcErr.kind, 'skill-revoked');
    assert.ok(!rpcErr.userMessage.includes('10.12.13.14'), `${lang} RPC leaked IPv4: ${rpcErr.userMessage}`);

    const restErr = classifySkillsRestError(
      { status: 409, detail: 'Revoked by 2001:db8::42' },
      '/api/skills/toggle',
      lang,
    );
    assert.equal(restErr.kind, 'skill-revoked');
    assert.ok(!restErr.userMessage.includes('2001:db8::42'), `${lang} REST leaked IPv6: ${restErr.userMessage}`);
  }
});
