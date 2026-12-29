import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildCachedRelayAccountStatus,
  buildFallbackRelayAccountUser,
  buildOfflineRelayAccountStatus,
  buildRelayAccountStatusFromOverview,
  parseRelayAccountCache,
  RELAY_ACCOUNT_CACHE_SECRET_KEY,
  serializeRelayAccountCache,
} from '../../dist/index.js';

const IDENTITY = {
  deviceId: 'dev_abc',
  privKeyHex: '11'.repeat(32),
  pubKeyHex: '22'.repeat(32),
};

const SESSION = {
  controlPlaneUrl: 'https://cloud.hermesflux.com',
  sessionToken: 'tok_1',
  userId: 'u_1',
  email: 'alice@example.com',
  displayName: 'Alice',
  policyId: 'pro',
  expiresAtMs: Date.now() + 60_000,
};

test('accountStatusCache serializes, parses, validates, and rejects malformed payloads', () => {
  assert.equal(RELAY_ACCOUNT_CACHE_SECRET_KEY, 'relay:account-cache:v1');
  assert.equal(parseRelayAccountCache(null), null);
  assert.equal(parseRelayAccountCache('not-json'), null);
  assert.equal(parseRelayAccountCache('[]'), null);
  assert.equal(parseRelayAccountCache('{"controlPlaneUrl":123}'), null);

  const raw = serializeRelayAccountCache({
    controlPlaneUrl: SESSION.controlPlaneUrl,
    userId: SESSION.userId,
    user: buildFallbackRelayAccountUser(SESSION),
    instances: [
      {
        instanceId: 'inst_1',
        hostname: 'mac',
        gwPubKeyHex: '33'.repeat(32),
        activePopId: 'pop-1',
        standbyPopId: null,
        activePopRegion: 'us-west',
        activePopHealthy: true,
        devices: [],
      },
      { bad: true },
    ],
    usage: { monthlyBytes: 100, limitBytes: 1000 },
    devices: [
      {
        deviceId: 'dev_abc',
        userId: 'u_1',
        instanceId: 'inst_1',
        clientPubKeyHex: '22'.repeat(32),
        label: 'MacBook',
        revokedAtMs: null,
        revocationEpoch: 1,
      },
      { missingId: true },
    ],
    updatedAtMs: 1_700_000_000_000,
  });

  const parsed = parseRelayAccountCache(raw);
  assert.ok(parsed);
  assert.equal(parsed.userId, 'u_1');
  assert.equal(parsed.instances.length, 1);
  assert.equal(parsed.devices?.length, 1);
  assert.deepEqual(parsed.usage, { monthlyBytes: 100, limitBytes: 1000 });
  assert.equal(parsed.updatedAtMs, 1_700_000_000_000);

  const minimal = parseRelayAccountCache(
    JSON.stringify({
      controlPlaneUrl: 'https://cp',
      userId: 'u_2',
      instances: [],
      usage: { monthlyBytes: 'bad', limitBytes: 10 },
      updatedAtMs: Number.NaN,
    }),
  );
  assert.ok(minimal);
  assert.equal(minimal.usage, undefined);
  assert.equal(minimal.devices, undefined);
  assert.equal(minimal.updatedAtMs, 0);

  // Serialize without optional user / usage / devices / updatedAtMs
  const sparseParsed = parseRelayAccountCache(
    serializeRelayAccountCache({
      controlPlaneUrl: 'https://cp',
      userId: 'u_sparse',
      instances: [],
    }),
  );
  assert.ok(sparseParsed);
  assert.equal(sparseParsed.user, undefined);
  assert.equal(sparseParsed.usage, undefined);
  assert.equal(sparseParsed.devices, undefined);
  assert.ok(sparseParsed.updatedAtMs > 0);
});

test('buildCachedRelayAccountStatus, buildOfflineRelayAccountStatus, and buildRelayAccountStatusFromOverview', () => {
  const signedOut = buildCachedRelayAccountStatus({
    session: null,
    identity: IDENTITY,
    cache: null,
    defaultControlPlaneUrl: 'https://cloud.hermesflux.com',
  });
  assert.equal(signedOut.loggedIn, false);
  assert.equal(signedOut.instances.length, 0);

  // Session present with cache=null falls back to session user and empty lists
  const sessionNoCache = buildCachedRelayAccountStatus({
    session: SESSION,
    identity: IDENTITY,
    cache: null,
    defaultControlPlaneUrl: 'https://cloud.hermesflux.com',
  });
  assert.equal(sessionNoCache.loggedIn, true);
  assert.equal(sessionNoCache.user?.email, 'alice@example.com');
  assert.equal(sessionNoCache.instances.length, 0);

  // Overview with missing instances falls back cleanly to empty array
  const emptyOverview = buildRelayAccountStatusFromOverview({
    controlPlaneUrl: SESSION.controlPlaneUrl,
    identity: IDENTITY,
    overview: {
      ok: true,
      user: buildFallbackRelayAccountUser(SESSION),
      quotaPolicy: {},
      instances: undefined,
      devices: [],
    },
  });
  assert.deepEqual(emptyOverview.instances, []);

  const overviewView = buildRelayAccountStatusFromOverview({
    controlPlaneUrl: SESSION.controlPlaneUrl,
    identity: IDENTITY,
    overview: {
      ok: true,
      user: {
        userId: 'u_1',
        email: 'alice@example.com',
        displayName: 'Alice',
        policyId: 'pro',
        disabled: false,
        hasPassword: true,
        createdAtMs: 123,
      },
      quotaPolicy: {},
      usage: { monthlyBytes: 50, limitBytes: 500 },
      instances: [
        {
          instanceId: 'inst_1',
          hostname: 'mac',
          gwPubKeyHex: '33'.repeat(32),
          activePopId: 'pop-1',
          standbyPopId: null,
          activePopRegion: 'us-west',
          activePopHealthy: true,
          devices: undefined,
        },
      ],
      devices: undefined,
    },
  });
  assert.equal(overviewView.loggedIn, true);
  assert.deepEqual(overviewView.instances[0].devices, []);
  assert.deepEqual(overviewView.devices, []);

  const cache = parseRelayAccountCache(
    serializeRelayAccountCache({
      controlPlaneUrl: SESSION.controlPlaneUrl,
      userId: SESSION.userId,
      user: overviewView.user,
      instances: overviewView.instances,
      usage: overviewView.usage,
      devices: overviewView.devices,
    }),
  );

  // Matching user + controlPlaneUrl restores cached user, instances, and usage
  const cachedHit = buildCachedRelayAccountStatus({
    session: SESSION,
    identity: IDENTITY,
    cache,
    defaultControlPlaneUrl: 'https://cloud.hermesflux.com',
  });
  assert.equal(cachedHit.loggedIn, true);
  assert.equal(cachedHit.user?.email, 'alice@example.com');
  assert.equal(cachedHit.instances.length, 1);
  assert.deepEqual(cachedHit.usage, { monthlyBytes: 50, limitBytes: 500 });

  // Mismatched userId ignores stale cache and falls back to session user
  const cachedMiss = buildCachedRelayAccountStatus({
    session: { ...SESSION, userId: 'u_other', email: 'other@example.com' },
    identity: IDENTITY,
    cache,
    defaultControlPlaneUrl: 'https://cloud.hermesflux.com',
  });
  assert.equal(cachedMiss.user?.email, 'other@example.com');
  assert.equal(cachedMiss.instances.length, 0);

  // Offline status preserves cached instances while carrying error
  const offline = buildOfflineRelayAccountStatus({
    session: SESSION,
    identity: IDENTITY,
    cache,
    error: 'network down',
  });
  assert.equal(offline.loggedIn, true);
  assert.equal(offline.instances.length, 1);
  assert.equal(offline.error, 'network down');
});

test('TC-RLY-U-06: core deviceIdentity helpers handle instances[*].devices revocation, partial revoke, v1 guard, and reauthorize error branches', async () => {
  const core = await import('../../dist/index.js');
  assert.equal(typeof core.resolveStoredRelayIdentityForOverview, 'function');
  assert.equal(typeof core.authorizeRotatedRelayIdentity, 'function');
  assert.equal(typeof core.isStoredRelayIdentityRevokedInOverview, 'function');
  assert.equal(typeof core.hasActiveRelayIdentityInOverview, 'function');
  assert.equal(typeof core.isSessionDeviceMismatchRelayError, 'function');
  assert.equal(typeof core.isValidStoredRelayIdentity, 'function');

  const v2Old = { deviceId: 'aa'.repeat(12), privKeyHex: '11'.repeat(32), pubKeyHex: '22'.repeat(32) };
  const v1Legacy = { deviceId: 'bb'.repeat(12), privKeyHex: '33'.repeat(32), pubKeyHex: '44'.repeat(32) };
  const rotated = { deviceId: 'cc'.repeat(12), privKeyHex: '55'.repeat(32), pubKeyHex: '66'.repeat(32) };
  assert.equal(core.isValidStoredRelayIdentity(v2Old), true);
  assert.equal(core.isValidStoredRelayIdentity({ deviceId: 'short' }), false);

  // 1) Revoked in overview.devices -> rotates
  let persisted = null;
  const ovTopRev = {
    devices: [{ deviceId: v2Old.deviceId, clientPubKeyHex: v2Old.pubKeyHex, revokedAtMs: 1000 }],
    instances: [],
  };
  assert.equal(core.isStoredRelayIdentityRevokedInOverview(v2Old, ovTopRev), true);
  const r1 = await core.resolveStoredRelayIdentityForOverview({
    existingV2: v2Old,
    legacyV1: null,
    overview: ovTopRev,
    generateFresh: async () => rotated,
    persistV2: async (id) => { persisted = id; },
  });
  assert.deepEqual(r1, rotated);
  assert.deepEqual(persisted, rotated);

  // 2) Revoked ONLY in overview.instances[*].devices (real Control Plane shape where top-level devices is filtered to active-only)
  persisted = null;
  const ovInstRev = {
    devices: [],
    instances: [{
      devices: [{ deviceId: 'other_id', clientPubKeyHex: v2Old.pubKeyHex.toUpperCase(), revokedAtMs: 2000 }],
    }],
  };
  assert.equal(core.isStoredRelayIdentityRevokedInOverview(v2Old, ovInstRev), true);
  const r2 = await core.resolveStoredRelayIdentityForOverview({
    existingV2: v2Old,
    legacyV1: null,
    overview: ovInstRev,
    generateFresh: async () => rotated,
    persistV2: async (id) => { persisted = id; },
  });
  assert.deepEqual(r2, rotated);

  // 3) Partial revoke (revoked on inst_1, active on inst_2) -> preserves v2Old
  persisted = null;
  const ovPartial = {
    devices: [],
    instances: [
      { devices: [{ deviceId: v2Old.deviceId, clientPubKeyHex: v2Old.pubKeyHex, revokedAtMs: 3000 }] },
      { devices: [{ deviceId: v2Old.deviceId, clientPubKeyHex: v2Old.pubKeyHex, revokedAtMs: null }] },
    ],
  };
  assert.equal(core.hasActiveRelayIdentityInOverview(v2Old, ovPartial), true);
  assert.equal(core.isStoredRelayIdentityRevokedInOverview(v2Old, ovPartial), false);
  const r3 = await core.resolveStoredRelayIdentityForOverview({
    existingV2: v2Old,
    legacyV1: null,
    overview: ovPartial,
    generateFresh: async () => rotated,
    persistV2: async (id) => { persisted = id; },
  });
  assert.deepEqual(r3, v2Old);
  assert.equal(persisted, null);

  // 4) Unseen new device -> preserves v2Old
  const r4 = await core.resolveStoredRelayIdentityForOverview({
    existingV2: v2Old,
    legacyV1: null,
    overview: { devices: [], instances: [{ devices: [] }] },
    generateFresh: async () => rotated,
    persistV2: async (id) => { persisted = id; },
  });
  assert.deepEqual(r4, v2Old);

  // 5) Legacy v1: active in instances[*].devices migrates; revoked rejects migration
  const r5Active = await core.resolveStoredRelayIdentityForOverview({
    existingV2: null,
    legacyV1: v1Legacy,
    overview: { devices: [], instances: [{ devices: [{ deviceId: v1Legacy.deviceId, clientPubKeyHex: v1Legacy.pubKeyHex, revokedAtMs: null }] }] },
    generateFresh: async () => rotated,
    persistV2: async (id) => { persisted = id; },
  });
  assert.deepEqual(r5Active, v1Legacy);
  const r5Rev = await core.resolveStoredRelayIdentityForOverview({
    existingV2: null,
    legacyV1: v1Legacy,
    overview: { devices: [], instances: [{ devices: [{ deviceId: v1Legacy.deviceId, clientPubKeyHex: v1Legacy.pubKeyHex, revokedAtMs: 55 }] }] },
    generateFresh: async () => rotated,
    persistV2: async (id) => { persisted = id; },
  });
  assert.deepEqual(r5Rev, rotated);

  // 6) authorizeRotatedRelayIdentity error branches
  assert.equal(core.isSessionDeviceMismatchRelayError(new Error('HTTP 403: SESSION_DEVICE_MISMATCH')), true);
  assert.equal(core.isSessionDeviceMismatchRelayError(new Error('HTTP 403: FORBIDDEN')), false);

  const baseOpts = () => ({
    session: SESSION,
    controlPlaneUrl: SESSION.controlPlaneUrl,
    instances: [{ instanceId: 'inst_1', hasRelay: true }, { instanceId: 'inst_direct', hasRelay: false }],
    generateFresh: async () => rotated,
    persistV2: async () => {},
    authorizeDevice: async () => {},
    logoutRemote: async () => {},
    clearSession: async () => {},
    isUnauthorizedError: (err) => Boolean(err && err.status === 401),
    buildStatusFromSession: async () => buildCachedRelayAccountStatus({ session: SESSION, identity: rotated, cache: null, defaultControlPlaneUrl: SESSION.controlPlaneUrl }),
    buildSignedOutStatus: (id) => buildCachedRelayAccountStatus({ session: null, identity: id, cache: null, defaultControlPlaneUrl: SESSION.controlPlaneUrl }),
  });

  // Partial success returns ok: true
  const pOk = await core.authorizeRotatedRelayIdentity({
    ...baseOpts(),
    instances: [{ instanceId: 'inst_1', hasRelay: true }, { instanceId: 'inst_2', hasRelay: true }],
    authorizeDevice: async (instId) => {
      if (instId === 'inst_1') throw new Error('HTTP 500');
    },
  });
  assert.equal(pOk.ok, true);

  // All relay instances failing returns ok: false
  const allFail = await core.authorizeRotatedRelayIdentity({
    ...baseOpts(),
    authorizeDevice: async () => { throw new Error('HTTP 500: boom'); },
  });
  assert.equal(allFail.ok, false);
  assert.match(allFail.error || '', /HTTP 500/);

  // 403 SESSION_DEVICE_MISMATCH calls logoutRemote + clearSession and returns signedOutStatus with rotated identity preserved
  let loggedOut = 0;
  let cleared = 0;
  const mismatch = await core.authorizeRotatedRelayIdentity({
    ...baseOpts(),
    authorizeDevice: async () => { throw new Error('HTTP 403: SESSION_DEVICE_MISMATCH'); },
    logoutRemote: async () => { loggedOut += 1; },
    clearSession: async () => { cleared += 1; },
  });
  assert.equal(mismatch.ok, false);
  assert.equal(loggedOut, 1);
  assert.equal(cleared, 1);
  assert.equal(mismatch.status?.loggedIn, false);
  assert.equal(mismatch.status?.deviceId, rotated.deviceId);
  assert.match(mismatch.error || '', /SESSION_DEVICE_MISMATCH/);

  // 401 throws to outer handleAuthMutationError
  await assert.rejects(
    () => core.authorizeRotatedRelayIdentity({
      ...baseOpts(),
      authorizeDevice: async () => { throw Object.assign(new Error('HTTP 401'), { status: 401 }); },
    }),
    /401/,
  );

  // buildStatusFromSession returning loggedIn: false / error -> ok: false (both explicit error and empty error fallback)
  const postAuthErr = await core.authorizeRotatedRelayIdentity({
    ...baseOpts(),
    buildStatusFromSession: async () => ({
      ...buildCachedRelayAccountStatus({ session: null, identity: rotated, cache: null, defaultControlPlaneUrl: SESSION.controlPlaneUrl }),
      error: 'Session invalidated',
    }),
  });
  assert.equal(postAuthErr.ok, false);
  assert.match(postAuthErr.error || '', /Session invalidated/);

  const postAuthNoErrMsg = await core.authorizeRotatedRelayIdentity({
    ...baseOpts(),
    instances: [],
    buildStatusFromSession: async () =>
      buildCachedRelayAccountStatus({ session: null, identity: rotated, cache: null, defaultControlPlaneUrl: SESSION.controlPlaneUrl }),
  });
  assert.equal(postAuthNoErrMsg.ok, false);
  assert.equal(postAuthNoErrMsg.error, 'Relay session unavailable');

  // Edge branches: collectOverviewDevices empty/null/dup, missing record fields, raw string mismatch + logout failure, and empty authorizeDevice rejection
  assert.deepEqual(core.collectOverviewDevices(null), []);
  assert.deepEqual(
    core.collectOverviewDevices({
      devices: [null, { deviceId: '', clientPubKeyHex: '' }, { deviceId: 'ee'.repeat(12), clientPubKeyHex: null }],
      instances: [
        { devices: 'bad' },
        {
          devices: [
            { deviceId: v2Old.deviceId, clientPubKeyHex: v2Old.pubKeyHex, revokedAtMs: null },
            { deviceId: v2Old.deviceId, clientPubKeyHex: v2Old.pubKeyHex, revokedAtMs: null },
          ],
        },
      ],
    }).length,
    2,
  );
  assert.equal(
    core.hasActiveRelayIdentityInOverview(v2Old, { devices: [{ deviceId: null, clientPubKeyHex: null, revokedAtMs: null }] }),
    false,
  );
  assert.equal(core.isSessionDeviceMismatchRelayError('SESSION_DEVICE_MISMATCH'), true);
  assert.equal(core.isSessionDeviceMismatchRelayError(undefined), false);

  const rMissingOverview = await core.resolveStoredRelayIdentityForOverview({
    existingV2: null,
    legacyV1: v1Legacy,
    overview: undefined,
    generateFresh: async () => rotated,
    persistV2: async () => {},
  });
  assert.deepEqual(rMissingOverview, rotated);

  const rawMismatch = await core.authorizeRotatedRelayIdentity({
    ...baseOpts(),
    authorizeDevice: async () => { throw 'SESSION_DEVICE_MISMATCH'; },
    logoutRemote: async () => { throw new Error('logout timeout'); },
  });
  assert.equal(rawMismatch.ok, false);
  assert.equal(rawMismatch.error, 'SESSION_DEVICE_MISMATCH');

  const emptyThrow = await core.authorizeRotatedRelayIdentity({
    ...baseOpts(),
    authorizeDevice: async () => { throw ''; },
  });
  assert.equal(emptyThrow.ok, false);
  assert.equal(emptyThrow.error, 'Relay device authorization failed');
});

test('createRelayInstanceAccessLock enforces 4003 revoked and 4009 displaced lock transitions', async () => {
  const core = await import('../../dist/index.js');
  const lock = core.createRelayInstanceAccessLock();
  assert.equal(lock.hasAnyRevoked(), false);
  assert.deepEqual(lock.checkAutoConnectAllowed('inst_1'), { ok: true });

  // Empty instanceId is ignored safely
  lock.markRevoked('   ');
  lock.markDisplaced('   ');
  assert.equal(lock.hasAnyRevoked(), false);

  // 4009 displaced blocks auto-connect and clears on clearDisplaced
  lock.markDisplaced(' INST_1 ');
  assert.equal(lock.isDisplaced('inst_1'), true);
  assert.equal(lock.isRevoked('inst_1'), false);
  assert.deepEqual(lock.checkAutoConnectAllowed('inst_1'), {
    ok: false,
    error: core.RELAY_SESSION_DISPLACED_ERROR,
    code: 'SESSION_DISPLACED',
    closeCode: 4009,
    closeReason: 'SESSION_DISPLACED',
  });
  lock.clearDisplaced('inst_1');
  assert.deepEqual(lock.checkAutoConnectAllowed('inst_1'), { ok: true });

  // 4003 revoked supersedes 4009 displaced and survives client disposal
  lock.markDisplaced('inst_1');
  lock.markRevoked('inst_1');
  assert.equal(lock.hasAnyRevoked(), true);
  assert.equal(lock.isRevoked('inst_1'), true);
  assert.equal(lock.isDisplaced('inst_1'), false);
  assert.deepEqual(lock.revokedConnectResult(), {
    ok: false,
    error: core.RELAY_DEVICE_REVOKED_ERROR,
    code: 'DEVICE_REVOKED',
    status: 403,
  });
  assert.deepEqual(lock.displacedConnectResult(), {
    ok: false,
    error: core.RELAY_SESSION_DISPLACED_ERROR,
    code: 'SESSION_DISPLACED',
    status: 409,
  });
  assert.deepEqual(
    core.findRevokedInstanceIdsInOverview({ deviceId: '', pubKeyHex: '' }, { instances: [{ instanceId: 'a' }] }),
    [],
  );
  assert.deepEqual(
    core.findRevokedInstanceIdsInOverview(
      { deviceId: 'aa'.repeat(12), pubKeyHex: 'bb'.repeat(32) },
      { instances: [] },
    ),
    [],
  );
  const partialRevoked = lock.recordRevocationsFromOverview(
    { deviceId: 'aa'.repeat(12), pubKeyHex: 'bb'.repeat(32) },
    {
      devices: [],
      instances: [
        { instanceId: ' ', devices: [] },
        { instanceId: 'Inst_A', devices: [{ deviceId: 'aa'.repeat(12), clientPubKeyHex: 'bb'.repeat(32), revokedAtMs: 100 }] },
        { instanceId: 'inst_a', devices: [{ deviceId: 'aa'.repeat(12), clientPubKeyHex: 'bb'.repeat(32), revokedAtMs: 100 }] },
        { instanceId: 'Inst_B', devices: [{ deviceId: 'aa'.repeat(12), clientPubKeyHex: 'bb'.repeat(32), revokedAtMs: null }] },
      ],
    },
  );
  assert.deepEqual(partialRevoked, ['inst_a']);
  assert.equal(lock.isRevoked('inst_a'), true);
  assert.equal(lock.isRevoked('inst_b'), false);
  lock.clearInstance('inst_a');
  assert.deepEqual(lock.checkAutoConnectAllowed('inst_1'), {
    ok: false,
    error: core.RELAY_DEVICE_REVOKED_ERROR,
    code: 'DEVICE_REVOKED',
    closeCode: 4003,
    closeReason: 'DEVICE_REVOKED',
  });

  // Client state flags (isRevoked / isDisplaced) also latch into lock tracker
  assert.equal(lock.isRevoked('inst_2', { isRevoked: () => true }), true);
  assert.equal(lock.checkAutoConnectAllowed('inst_2', { isRevoked: () => true }).closeCode, 4003);
  assert.equal(lock.isRevoked('inst_2'), true);
  assert.equal(lock.isDisplaced('inst_3', { isDisplaced: () => true }), true);
  assert.equal(lock.checkAutoConnectAllowed('inst_3', { isDisplaced: () => true }).closeCode, 4009);
  assert.equal(lock.isDisplaced('inst_3'), true);
  assert.equal(lock.checkAutoConnectAllowed('', { isRevoked: () => true }).closeCode, 4003);
  assert.equal(lock.checkAutoConnectAllowed('', { isDisplaced: () => true }).closeCode, 4009);

  // clearInstance removes one instance; clearAll disposes remaining tracked instances
  lock.clearInstance('inst_2');
  assert.equal(lock.isRevoked('inst_2'), false);
  const disposed = [];
  lock.clearAll((id) => disposed.push(id));
  assert.deepEqual(disposed.sort(), ['inst_1', 'inst_3']);
  assert.equal(lock.hasAnyRevoked(), false);
  assert.deepEqual(lock.checkAutoConnectAllowed('inst_1'), { ok: true });
  assert.deepEqual(lock.checkAutoConnectAllowed('inst_3'), { ok: true });

  // Session epoch, instanceEpoch, client ownership & continuation validation + shared pin/storage/error helpers
  const snap = lock.captureContinuation('inst_1');
  assert.equal(lock.validateContinuation('inst_1', snap), null);
  lock.clearInstance('inst_1');
  assert.equal(lock.validateContinuation('inst_1', snap)?.code, 'INSTANCE_INVALIDATED');

  lock.markDisplaced('inst_1');
  const reclaimSnap = lock.captureContinuation('inst_1');
  assert.equal(lock.validateContinuation('inst_1', reclaimSnap, { allowDisplacedReclaim: true }), null);
  assert.equal(lock.validateContinuation('inst_1', reclaimSnap, { allowDisplacedReclaim: false })?.code, 'SESSION_DISPLACED');
  lock.markRevoked('inst_1');
  assert.equal(lock.validateContinuation('inst_1', reclaimSnap, { allowDisplacedReclaim: true })?.code, 'DEVICE_REVOKED');
  const epochBefore = lock.getSessionEpoch();
  const epochAfter = lock.bumpSessionEpoch();
  assert.equal(epochAfter, epochBefore + 1);
  assert.equal(lock.isSessionCurrent(epochBefore), false);
  assert.equal(lock.isSessionCurrent(epochAfter), true);
  assert.equal(lock.validateContinuation('inst_1', reclaimSnap)?.code, 'SESSION_INVALIDATED');
  assert.equal(lock.sessionInvalidatedConnectResult().code, 'SESSION_INVALIDATED');
  assert.equal(lock.instanceInvalidatedConnectResult().code, 'INSTANCE_INVALIDATED');

  // Epoch-bound auth transition barrier defers passive callers via waitForAuthTransition and clears on bump/end
  const tSnap = lock.captureContinuation('inst_t');
  const endT1 = lock.beginAuthTransition(epochAfter);
  assert.equal(lock.isAuthTransitionActive(), true);
  assert.equal(lock.validateContinuation('inst_t', tSnap)?.code, 'SESSION_INVALIDATED');
  let waiterDone = false;
  const waiter = lock.waitForAuthTransition().then(() => { waiterDone = true; });
  await Promise.resolve();
  assert.equal(waiterDone, false);
  lock.bumpSessionEpoch();
  assert.equal(lock.isAuthTransitionActive(), false);
  await waiter;
  assert.equal(waiterDone, true);
  endT1();
  const endT2 = lock.beginAuthTransition();
  assert.equal(lock.isAuthTransitionActive(), true);
  endT2();
  endT2();
  assert.equal(lock.isAuthTransitionActive(), false);
  const op1 = lock.beginAuthOp();
  assert.equal(lock.isAuthOpCurrent(op1), true);
  const op2 = lock.beginAuthOp();
  assert.equal(lock.isAuthOpCurrent(op1), false);
  assert.equal(lock.isAuthOpCurrent(op2), true);

  const currentEpoch = lock.getSessionEpoch();
  const c1 = { id: 'c1' };
  const c2 = { id: 'c2' };
  lock.registerClient('inst_own', c1);
  assert.equal(lock.isClientCurrent('inst_own', currentEpoch, c1, c1, true), true);
  assert.equal(lock.isClientCurrent('inst_own', currentEpoch, c1, c2, true), false);
  assert.equal(lock.isClientCurrent('inst_own', currentEpoch, c1, undefined, false), true);
  assert.equal(lock.isClientCurrent('inst_own', epochBefore, c1, c1, true), false);
  lock.clearClient('inst_own', c2);
  assert.equal(lock.isClientCurrent('inst_own', currentEpoch, c1, c1, true), true);
  lock.clearClient('inst_own', c1);
  assert.equal(lock.isClientCurrent('inst_own', currentEpoch, c1, c1, true), false);
  lock.registerClient('inst_retire', c2);
  const retired = [];
  lock.clearAll((id) => retired.push(id));
  assert.ok(retired.includes('inst_retire'));

  const freshLock = core.createRelayInstanceAccessLock();
  const freshEpoch = freshLock.getSessionEpoch();
  assert.equal(freshLock.terminalConnectFailureForClient('inst_x', { isRevoked: () => false, isDisplaced: () => false }, freshEpoch, 0), null);
  assert.equal(freshLock.terminalConnectFailureForClient('inst_x', { isDisplaced: () => true }, freshEpoch, 0)?.code, 'SESSION_DISPLACED');
  assert.equal(freshLock.terminalConnectFailureForClient('inst_y', { isRevoked: () => true }, freshEpoch, 0)?.code, 'DEVICE_REVOKED');
  // Stale expectedInstanceEpoch after clearInstance leaves instance unlocked and returns INSTANCE_INVALIDATED
  const unbindSnap = freshLock.captureContinuation('inst_u');
  freshLock.clearInstance('inst_u');
  assert.equal(freshLock.terminalConnectFailureForClient('inst_u', { isRevoked: () => true }, freshEpoch, unbindSnap.instanceEpoch)?.code, 'INSTANCE_INVALIDATED');
  assert.equal(freshLock.isRevoked('inst_u'), false);
  assert.equal(freshLock.terminalConnectFailureForClient('inst_y', { isRevoked: () => true }, freshEpoch, 0)?.code, 'DEVICE_REVOKED');
  assert.equal(freshLock.terminalConnectFailureForClient('inst_x', { isDisplaced: () => true }, freshEpoch, 0)?.code, 'SESSION_DISPLACED');
  freshLock.bumpSessionEpoch();
  assert.equal(freshLock.terminalConnectFailureForClient('inst_z', { isRevoked: () => true }, freshEpoch)?.code, 'SESSION_INVALIDATED');
  assert.equal(freshLock.isRevoked('inst_z'), false);

  assert.equal(core.resolveRelayRpcTerminalError(4003, 'DEVICE_REVOKED'), core.RELAY_DEVICE_REVOKED_ERROR);
  assert.equal(core.resolveRelayRpcTerminalError(4009, 'SESSION_DISPLACED'), core.RELAY_SESSION_DISPLACED_ERROR);
  assert.equal(core.resolveRelayRpcTerminalError(1006, 'net'), 'net');
  assert.equal(core.resolveRelayRpcTerminalError(1006, ''), 'Relay tunnel connect failed');
  assert.equal(core.resolveRelayRpcTerminalError(4003, 'DEVICE_REVOKED', 'explicit'), 'explicit');

  const pinDb = new Map();
  const pinStore = core.createPinnedRelayGwKeyStore({
    readSecret: async () => pinDb.get('pins') ?? null,
    writeSecret: async (v) => { pinDb.set('pins', v); },
  });
  assert.deepEqual(await pinStore.readAll(), Object.create(null));
  pinDb.set('pins', '{broken-json');
  assert.deepEqual(await pinStore.readAll(), Object.create(null));
  await pinStore.commit('inst_a', 'aa'.repeat(32), 1);
  assert.equal((await pinStore.readAll()).inst_a.gwPubKeyHex, 'aa'.repeat(32));
  await assert.rejects(() => pinStore.commit('inst_a', 'bb'.repeat(32), 1), /MITM/);
  await pinStore.commit('inst_a', 'bb'.repeat(32), 2);
  assert.equal((await pinStore.readAll()).inst_a.keyEpoch, 2);
  await pinStore.remove('inst_missing');
  await pinStore.remove('inst_a');
  assert.equal((await pinStore.readAll()).inst_a, undefined);

  const secDb = new Map([['sess', '{bad-json']]);
  const storage = core.createRelayAccountStorageAdapter({
    getStore: () => ({
      getSecret: async (k) => secDb.get(k) ?? null,
      setSecret: async (k, v) => { secDb.set(k, v); },
    }),
    generateFreshIdentity: async () => ({ deviceId: 'a'.repeat(24), privKeyHex: '1'.repeat(64), pubKeyHex: '2'.repeat(64) }),
    identityV1Key: 'v1',
    identityV2Prefix: 'v2:',
    sessionKey: 'sess',
    emptyIdentity: { deviceId: '', privKeyHex: '', pubKeyHex: '' },
  });
  assert.equal(await storage.readStoredSession(), null);
  assert.equal((await storage.readIdentityIfPresentForUser(undefined)).deviceId, '');
  const savedSess = await storage.saveAccountSession('https://cp.example', {
    sessionToken: 't1',
    expiresAtMs: 999,
    user: { userId: 'u1', email: 'u@example', displayName: 'U', policyId: 'p' },
  });
  assert.equal(savedSess.sessionToken, 't1');
  assert.equal((await storage.readStoredSession())?.userId, 'u1');
  assert.equal((await storage.ensureClientIdentityForUser('u1')).deviceId, 'a'.repeat(24));
  assert.equal((await storage.readIdentityIfPresentForUser('u1')).deviceId, 'a'.repeat(24));
  assert.equal((await storage.ensureClientIdentityForUser('u2', undefined, { canPersist: () => false })).deviceId, '');
  assert.equal(secDb.has('v2:u2'), false);
  assert.equal(await storage.persistClientIdentityForUser('u2', { deviceId: 'b'.repeat(24), privKeyHex: '1'.repeat(64), pubKeyHex: '2'.repeat(64) }, { canPersist: () => false }), false);
  assert.equal(await storage.persistClientIdentityForUser('u2', { deviceId: 'b'.repeat(24), privKeyHex: '1'.repeat(64), pubKeyHex: '2'.repeat(64) }, { canPersist: () => true }), true);
  assert.equal((await storage.readIdentityIfPresentForUser('u2')).deviceId, 'b'.repeat(24));
  await storage.writeStoredAccountCache({
    loggedIn: true,
    controlPlaneUrl: 'https://cp.example',
    deviceId: 'a'.repeat(24),
    clientPubKeyHex: '2'.repeat(64),
    user: { userId: 'u1', email: 'u@example', displayName: 'U', policyId: 'p', disabled: false, createdAtMs: 1 },
    instances: [],
    devices: [],
  }, 'u1');
  assert.equal((await storage.readStoredAccountCache())?.userId, 'u1');

  assert.deepEqual(core.parsePinnedRelayGwKeys(null), Object.create(null));
  assert.deepEqual(core.parsePinnedRelayGwKeys([]), Object.create(null));
  const pins = core.parsePinnedRelayGwKeys({
    Inst_A: 'aa'.repeat(32),
    Inst_B: { gwPubKeyHex: 'BB'.repeat(32), keyEpoch: 3 },
    Inst_Bad: { gwPubKeyHex: 'not-hex', keyEpoch: Number.NaN },
  });
  assert.deepEqual(pins.inst_a, { gwPubKeyHex: 'aa'.repeat(32), keyEpoch: 1 });
  assert.deepEqual(pins.inst_b, { gwPubKeyHex: 'bb'.repeat(32), keyEpoch: 3 });
  assert.equal(pins.inst_bad, undefined);
  assert.equal(core.isUnauthorizedRelayAccountError({ name: 'RelayAccountError', status: 401, code: 'UNAUTH' }), true);
  assert.deepEqual(core.readRelayAccountErrorMeta(new Error('plain')), {});
});
