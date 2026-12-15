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
