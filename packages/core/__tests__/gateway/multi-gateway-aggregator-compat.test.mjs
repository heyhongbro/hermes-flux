/**
 * MultiGatewayAggregator 缺失 fingerprint 场景克隆隔离矩阵单测
 * (packages/core/__tests__/gateway/multi-gateway-aggregator-compat.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  aggregateMultiGatewaySnapshots,
  detectCloneCollisions,
} from '../../dist/index.js';

function makeSlice({ id, url, installId, fingerprint, routeKind, profileName, sessionId, timestamp }) {
  const ts = timestamp ?? (id === 'gw-a' ? 200 : 100);
  return {
    gatewayId: id,
    name: `GW ${id}`,
    url,
    ...(routeKind !== undefined ? { routeKind } : {}),
    ...(installId !== undefined ? { installId } : {}),
    ...(fingerprint !== undefined ? { fingerprint } : {}),
    connected: true,
    offline: false,
    profiles: [{ name: profileName, displayName: profileName, timestamp: ts }],
    sessions: [{ id: sessionId, title: sessionId, timestamp: ts }],
    groups: [],
  };
}

test('aggregateMultiGatewaySnapshots requires positive fingerprint evidence before merging across distinct origins', () => {
  // 1. Same refreshed install_id, no fingerprints, distinct origins -> 2 active gateways, both visible
  const noFpDistinct = aggregateMultiGatewaySnapshots([
    makeSlice({ id: 'gw-a', url: 'https://a.example', installId: 'cloned-inst', profileName: 'bot-a', sessionId: 'sess-a' }),
    makeSlice({ id: 'gw-b', url: 'https://b.example', installId: 'cloned-inst', profileName: 'bot-b', sessionId: 'sess-b' }),
  ]);
  assert.equal(noFpDistinct.effectiveGatewayCount, 2);
  assert.equal(noFpDistinct.isMultiGateway, true);
  assert.deepEqual(noFpDistinct.collisions, []);
  assert.deepEqual(noFpDistinct.profiles.map((p) => p.name), ['bot-a', 'bot-b']);
  assert.deepEqual(noFpDistinct.sessions.map((s) => s.id), ['sess-a', 'sess-b']);

  // 2. Same refreshed install_id, no fingerprints, same normalized origin -> 1 deduplicated gateway
  const noFpSameOrigin = aggregateMultiGatewaySnapshots([
    makeSlice({ id: 'gw-a', url: 'https://a.example', installId: 'cloned-inst', profileName: 'bot-a', sessionId: 'sess-a' }),
    makeSlice({ id: 'gw-b', url: 'https://a.example/', installId: 'cloned-inst', profileName: 'bot-b', sessionId: 'sess-b' }),
  ]);
  assert.equal(noFpSameOrigin.effectiveGatewayCount, 1);
  assert.equal(noFpSameOrigin.collisions.length, 1);
  assert.equal(noFpSameOrigin.collisions[0].kind, 'duplicate-gateway');
  assert.deepEqual(noFpSameOrigin.profiles.map((p) => p.name), ['bot-a']);
  assert.deepEqual(noFpSameOrigin.sessions.map((s) => s.id), ['sess-a']);

  // 3. Same refreshed install_id, distinct fingerprints -> 2 active gateways + clone-collision
  const distinctFp = aggregateMultiGatewaySnapshots([
    makeSlice({ id: 'gw-a', url: 'https://a.example', installId: 'cloned-inst', fingerprint: 'fp-a', profileName: 'bot-a', sessionId: 'sess-a' }),
    makeSlice({ id: 'gw-b', url: 'https://b.example', installId: 'cloned-inst', fingerprint: 'fp-b', profileName: 'bot-b', sessionId: 'sess-b' }),
  ]);
  assert.equal(distinctFp.effectiveGatewayCount, 2);
  assert.equal(distinctFp.collisions.length, 1);
  assert.equal(distinctFp.collisions[0].kind, 'clone-collision');
  assert.deepEqual(distinctFp.profiles.map((p) => p.name), ['bot-a', 'bot-b']);
  assert.deepEqual(distinctFp.sessions.map((s) => s.id), ['sess-a', 'sess-b']);

  // 4. Same refreshed install_id, equal non-empty fingerprints -> 1 deduplicated gateway + duplicate-gateway
  const equalFp = aggregateMultiGatewaySnapshots([
    makeSlice({ id: 'gw-a', url: 'https://a.example', installId: 'cloned-inst', fingerprint: 'fp-same', profileName: 'bot-a', sessionId: 'sess-a' }),
    makeSlice({ id: 'gw-b', url: 'https://b.example', installId: 'cloned-inst', fingerprint: 'fp-same', profileName: 'bot-b', sessionId: 'sess-b' }),
  ]);
  assert.equal(equalFp.effectiveGatewayCount, 1);
  assert.equal(equalFp.collisions.length, 1);
  assert.equal(equalFp.collisions[0].kind, 'duplicate-gateway');
  assert.deepEqual(equalFp.profiles.map((p) => p.name), ['bot-a']);
  assert.deepEqual(equalFp.sessions.map((s) => s.id), ['sess-a']);

  // 5. Three-way mix: unfingerprinted slice sorted first + two distinct-fingerprinted clones still flags clone-collision
  const threeWayCollisions = detectCloneCollisions([
    makeSlice({ id: 'gw-0', url: 'https://0.example', installId: 'cloned-inst', profileName: 'bot-0', sessionId: 'sess-0' }),
    makeSlice({ id: 'gw-a', url: 'https://a.example', installId: 'cloned-inst', fingerprint: 'fp-a', profileName: 'bot-a', sessionId: 'sess-a' }),
    makeSlice({ id: 'gw-b', url: 'https://b.example', installId: 'cloned-inst', fingerprint: 'fp-b', profileName: 'bot-b', sessionId: 'sess-b' }),
  ]);
  assert.equal(threeWayCollisions.some((c) => c.kind === 'clone-collision'), true);
});

test('three-slot mixed-fingerprint alias deduplicates against unfingerprinted same-origin primary while preserving clone-collision against distinct origin', () => {
  // a (direct, no fp) + b (direct, fp=1) + c (lan same normalized origin as a, fp=2), all sharing install_id
  const mixedThree = aggregateMultiGatewaySnapshots([
    makeSlice({
      id: 'gw-a',
      url: 'https://a.example',
      routeKind: 'direct',
      installId: 'cloned-inst',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 300,
    }),
    makeSlice({
      id: 'gw-b',
      url: 'https://b.example',
      routeKind: 'direct',
      installId: 'cloned-inst',
      fingerprint: '1',
      profileName: 'b',
      sessionId: 'b',
      timestamp: 200,
    }),
    makeSlice({
      id: 'gw-c',
      url: 'https://A.example:443/',
      routeKind: 'lan',
      installId: 'cloned-inst',
      fingerprint: '2',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 100,
    }),
  ]);

  assert.equal(mixedThree.effectiveGatewayCount, 2);
  assert.deepEqual(mixedThree.profiles.map((p) => p.name), ['a', 'b']);
  assert.deepEqual(mixedThree.sessions.map((s) => s.id), ['a', 'b']);
  assert.deepEqual(
    mixedThree.collisions.find((c) => c.kind === 'duplicate-gateway'),
    {
      kind: 'duplicate-gateway',
      installId: 'cloned-inst',
      primaryGatewayId: 'gw-a',
      collidingGatewayId: 'gw-c',
    },
  );
  assert.deepEqual(
    mixedThree.collisions.find((c) => c.kind === 'clone-collision'),
    {
      kind: 'clone-collision',
      installId: 'cloned-inst',
      primaryGatewayId: 'gw-b',
      collidingGatewayId: 'gw-c',
    },
  );

  // Two same-origin slots with distinct non-empty fingerprints must still stay isolated with clone-collision
  const sameOriginDistinctFp = aggregateMultiGatewaySnapshots([
    makeSlice({
      id: 'gw-a',
      url: 'https://a.example',
      routeKind: 'direct',
      installId: 'cloned-inst',
      fingerprint: 'fp-a',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 200,
    }),
    makeSlice({
      id: 'gw-b',
      url: 'https://A.example:443/',
      routeKind: 'lan',
      installId: 'cloned-inst',
      fingerprint: 'fp-b',
      profileName: 'b',
      sessionId: 'b',
      timestamp: 100,
    }),
  ]);
  assert.equal(sameOriginDistinctFp.effectiveGatewayCount, 2);
  assert.deepEqual(sameOriginDistinctFp.profiles.map((p) => p.name), ['a', 'b']);
  assert.deepEqual(sameOriginDistinctFp.sessions.map((s) => s.id), ['a', 'b']);
  assert.deepEqual(sameOriginDistinctFp.collisions, [
    {
      kind: 'clone-collision',
      installId: 'cloned-inst',
      primaryGatewayId: 'gw-a',
      collidingGatewayId: 'gw-b',
    },
  ]);
});

test('three-slot and four-slot same-origin cases preserve observed alias fingerprint evidence without hiding conflicting clones', () => {
  // 1. Placement [absent, 1, 2]: unfingerprinted primary absorbs fp=1, must NOT absorb conflicting fp=2
  const absentFirst = [
    makeSlice({ id: 'gw-a', url: 'https://a.example', routeKind: 'direct', installId: 'cloned-inst', profileName: 'a', sessionId: 'a', timestamp: 300 }),
    makeSlice({ id: 'gw-b', url: 'https://A.example:443/', routeKind: 'lan', installId: 'cloned-inst', fingerprint: '1', profileName: 'a', sessionId: 'a', timestamp: 200 }),
    makeSlice({ id: 'gw-c', url: 'https://a.example', routeKind: 'lan', installId: 'cloned-inst', fingerprint: '2', profileName: 'b', sessionId: 'b', timestamp: 100 }),
  ];
  // Verify all 6 input permutations yield identical deterministic results
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  for (const order of perms) {
    const view = aggregateMultiGatewaySnapshots(order.map((idx) => absentFirst[idx]));
    assert.equal(view.effectiveGatewayCount, 2);
    assert.deepEqual(view.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(view.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(
      view.collisions.find((c) => c.kind === 'duplicate-gateway'),
      { kind: 'duplicate-gateway', installId: 'cloned-inst', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-b' },
    );
    assert.deepEqual(
      view.collisions.find((c) => c.kind === 'clone-collision'),
      { kind: 'clone-collision', installId: 'cloned-inst', primaryGatewayId: 'gw-b', collidingGatewayId: 'gw-c' },
    );
  }

  // 2. Placement [1, absent, 2]
  const absentMiddle = aggregateMultiGatewaySnapshots([
    makeSlice({ id: 'gw-a', url: 'https://a.example', routeKind: 'direct', installId: 'cloned-inst', fingerprint: '1', profileName: 'a', sessionId: 'a', timestamp: 300 }),
    makeSlice({ id: 'gw-b', url: 'https://A.example:443/', routeKind: 'lan', installId: 'cloned-inst', profileName: 'a', sessionId: 'a', timestamp: 200 }),
    makeSlice({ id: 'gw-c', url: 'https://a.example', routeKind: 'lan', installId: 'cloned-inst', fingerprint: '2', profileName: 'b', sessionId: 'b', timestamp: 100 }),
  ]);
  assert.equal(absentMiddle.effectiveGatewayCount, 2);
  assert.deepEqual(absentMiddle.profiles.map((p) => p.name), ['a', 'b']);
  assert.deepEqual(absentMiddle.sessions.map((s) => s.id), ['a', 'b']);
  assert.deepEqual(
    absentMiddle.collisions.find((c) => c.kind === 'duplicate-gateway'),
    { kind: 'duplicate-gateway', installId: 'cloned-inst', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-b' },
  );
  assert.deepEqual(
    absentMiddle.collisions.find((c) => c.kind === 'clone-collision'),
    { kind: 'clone-collision', installId: 'cloned-inst', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-c' },
  );

  // 3. Placement [1, 2, absent]
  const absentLast = aggregateMultiGatewaySnapshots([
    makeSlice({ id: 'gw-a', url: 'https://a.example', routeKind: 'direct', installId: 'cloned-inst', fingerprint: '1', profileName: 'a', sessionId: 'a', timestamp: 300 }),
    makeSlice({ id: 'gw-b', url: 'https://A.example:443/', routeKind: 'direct', installId: 'cloned-inst', fingerprint: '2', profileName: 'b', sessionId: 'b', timestamp: 200 }),
    makeSlice({ id: 'gw-c', url: 'https://a.example', routeKind: 'lan', installId: 'cloned-inst', profileName: 'a', sessionId: 'a', timestamp: 100 }),
  ]);
  assert.equal(absentLast.effectiveGatewayCount, 2);
  assert.deepEqual(absentLast.profiles.map((p) => p.name), ['a', 'b']);
  assert.deepEqual(absentLast.sessions.map((s) => s.id), ['a', 'b']);
  assert.deepEqual(
    absentLast.collisions.find((c) => c.kind === 'clone-collision'),
    { kind: 'clone-collision', installId: 'cloned-inst', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-b' },
  );
  assert.deepEqual(
    absentLast.collisions.find((c) => c.kind === 'duplicate-gateway'),
    { kind: 'duplicate-gateway', installId: 'cloned-inst', primaryGatewayId: 'gw-a', collidingGatewayId: 'gw-c' },
  );

  // 4. Four-slot [absent, 1, 2, 1]: 4th slot with fp=1 deduplicates against primary gw-a
  const fourRepeat1 = aggregateMultiGatewaySnapshots([
    ...absentFirst,
    makeSlice({ id: 'gw-d', url: 'https://a.example/', routeKind: 'relay', installId: 'cloned-inst', fingerprint: '1', profileName: 'd', sessionId: 'd', timestamp: 50 }),
  ]);
  assert.equal(fourRepeat1.effectiveGatewayCount, 2);
  assert.deepEqual(fourRepeat1.profiles.map((p) => p.name), ['a', 'b']);
  assert.deepEqual(fourRepeat1.sessions.map((s) => s.id), ['a', 'b']);
  assert.equal(
    fourRepeat1.collisions.some((c) => c.kind === 'duplicate-gateway' && c.primaryGatewayId === 'gw-a' && c.collidingGatewayId === 'gw-d'),
    true,
  );

  // 5. Four-slot [absent, 1, 2, 2]: 4th slot with fp=2 deduplicates against gw-c
  const fourRepeat2 = aggregateMultiGatewaySnapshots([
    ...absentFirst,
    makeSlice({ id: 'gw-d', url: 'https://a.example/', routeKind: 'relay', installId: 'cloned-inst', fingerprint: '2', profileName: 'd', sessionId: 'd', timestamp: 50 }),
  ]);
  assert.equal(fourRepeat2.effectiveGatewayCount, 2);
  assert.deepEqual(fourRepeat2.profiles.map((p) => p.name), ['a', 'b']);
  assert.deepEqual(fourRepeat2.sessions.map((s) => s.id), ['a', 'b']);
  assert.equal(
    fourRepeat2.collisions.some((c) => c.kind === 'duplicate-gateway' && c.primaryGatewayId === 'gw-c' && c.collidingGatewayId === 'gw-d'),
    true,
  );

  // 6. Four-slot [absent, 1, 2, 3]: 4th slot with third distinct fp=3 stays isolated
  const fourThirdFp = aggregateMultiGatewaySnapshots([
    ...absentFirst,
    makeSlice({ id: 'gw-d', url: 'https://a.example/', routeKind: 'relay', installId: 'cloned-inst', fingerprint: '3', profileName: 'd', sessionId: 'd', timestamp: 50 }),
  ]);
  assert.equal(fourThirdFp.effectiveGatewayCount, 3);
  assert.deepEqual(fourThirdFp.profiles.map((p) => p.name), ['a', 'b', 'd']);
  assert.deepEqual(fourThirdFp.sessions.map((s) => s.id), ['a', 'b', 'd']);
  assert.equal(
    fourThirdFp.collisions.some((c) => c.kind === 'clone-collision' && c.primaryGatewayId === 'gw-b' && c.collidingGatewayId === 'gw-d'),
    true,
  );

  // 7. Four-slot [absent, 1, 2, absent]: 4th unfingerprinted slot deduplicates against gw-a
  const fourAbsent = aggregateMultiGatewaySnapshots([
    ...absentFirst,
    makeSlice({ id: 'gw-d', url: 'https://a.example/', routeKind: 'relay', installId: 'cloned-inst', profileName: 'd', sessionId: 'd', timestamp: 50 }),
  ]);
  assert.equal(fourAbsent.effectiveGatewayCount, 2);
  assert.deepEqual(fourAbsent.profiles.map((p) => p.name), ['a', 'b']);
  assert.deepEqual(fourAbsent.sessions.map((s) => s.id), ['a', 'b']);
  assert.equal(
    fourAbsent.collisions.some((c) => c.kind === 'duplicate-gateway' && c.primaryGatewayId === 'gw-a' && c.collidingGatewayId === 'gw-d'),
    true,
  );
});

test('same-origin alias with different or missing install_id never transfers fingerprint identity onto origin primary', () => {
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];

  // 1. Address reused by new-install while a stale LAN alias retains cached previous-install + fp=1
  const mixedInstallSlices = [
    makeSlice({
      id: 'gw-a',
      url: 'https://a.example',
      routeKind: 'direct',
      installId: 'new-install',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 300,
    }),
    makeSlice({
      id: 'gw-b',
      url: 'https://A.example:443/',
      routeKind: 'lan',
      installId: 'previous-install',
      fingerprint: '1',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 200,
    }),
    makeSlice({
      id: 'gw-c',
      url: 'https://b.example',
      routeKind: 'lan',
      installId: 'previous-install',
      fingerprint: '1',
      profileName: 'b',
      sessionId: 'b',
      timestamp: 100,
    }),
  ];

  for (const order of perms) {
    const view = aggregateMultiGatewaySnapshots(order.map((idx) => mixedInstallSlices[idx]));
    assert.equal(view.effectiveGatewayCount, 2);
    assert.deepEqual(view.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(view.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(view.collisions, [
      {
        kind: 'duplicate-gateway',
        installId: 'new-install',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
    ]);
  }

  // 2. Variant where origin primary gw-a has an empty installId
  const emptyPrimaryInstallSlices = [
    makeSlice({
      id: 'gw-a',
      url: 'https://a.example',
      routeKind: 'direct',
      installId: '',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 300,
    }),
    makeSlice({
      id: 'gw-b',
      url: 'https://A.example:443/',
      routeKind: 'lan',
      installId: 'previous-install',
      fingerprint: '1',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 200,
    }),
    makeSlice({
      id: 'gw-c',
      url: 'https://b.example',
      routeKind: 'lan',
      installId: 'previous-install',
      fingerprint: '1',
      profileName: 'b',
      sessionId: 'b',
      timestamp: 100,
    }),
  ];

  for (const order of perms) {
    const view = aggregateMultiGatewaySnapshots(order.map((idx) => emptyPrimaryInstallSlices[idx]));
    assert.equal(view.effectiveGatewayCount, 2);
    assert.deepEqual(view.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(view.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(view.collisions, [
      {
        kind: 'duplicate-gateway',
        installId: 'previous-install',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
    ]);
  }
});

test('same-origin clones remain isolated even when display primary has missing or different install_id', () => {
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];

  // 1. Primary gw-a has missing install_id (e.g., 503 status refresh), same-origin clones gw-b (fp=1) and gw-c (fp=2) share previous-install
  const missingPrimaryInstallSlices = [
    makeSlice({
      id: 'gw-a',
      url: 'https://a.example',
      routeKind: 'direct',
      installId: '',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 300,
    }),
    makeSlice({
      id: 'gw-b',
      url: 'https://A.example:443/',
      routeKind: 'lan',
      installId: 'previous-install',
      fingerprint: '1',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 200,
    }),
    makeSlice({
      id: 'gw-c',
      url: 'https://a.example',
      routeKind: 'lan',
      installId: 'previous-install',
      fingerprint: '2',
      profileName: 'b',
      sessionId: 'b',
      timestamp: 100,
    }),
  ];

  for (const order of perms) {
    const view = aggregateMultiGatewaySnapshots(order.map((idx) => missingPrimaryInstallSlices[idx]));
    assert.equal(view.effectiveGatewayCount, 2);
    assert.deepEqual(view.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(view.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(view.collisions, [
      {
        kind: 'duplicate-gateway',
        installId: 'previous-install',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
      {
        kind: 'clone-collision',
        installId: 'previous-install',
        primaryGatewayId: 'gw-b',
        collidingGatewayId: 'gw-c',
      },
    ]);
  }

  // 2. Primary gw-a has different install_id (new-install), same-origin clones gw-b (fp=1) and gw-c (fp=2) share previous-install
  const differentPrimaryInstallSlices = [
    makeSlice({
      id: 'gw-a',
      url: 'https://a.example',
      routeKind: 'direct',
      installId: 'new-install',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 300,
    }),
    makeSlice({
      id: 'gw-b',
      url: 'https://A.example:443/',
      routeKind: 'lan',
      installId: 'previous-install',
      fingerprint: '1',
      profileName: 'a',
      sessionId: 'a',
      timestamp: 200,
    }),
    makeSlice({
      id: 'gw-c',
      url: 'https://a.example',
      routeKind: 'lan',
      installId: 'previous-install',
      fingerprint: '2',
      profileName: 'b',
      sessionId: 'b',
      timestamp: 100,
    }),
  ];

  for (const order of perms) {
    const view = aggregateMultiGatewaySnapshots(order.map((idx) => differentPrimaryInstallSlices[idx]));
    assert.equal(view.effectiveGatewayCount, 2);
    assert.deepEqual(view.profiles.map((p) => p.name), ['a', 'b']);
    assert.deepEqual(view.sessions.map((s) => s.id), ['a', 'b']);
    assert.deepEqual(view.collisions, [
      {
        kind: 'duplicate-gateway',
        installId: 'new-install',
        primaryGatewayId: 'gw-a',
        collidingGatewayId: 'gw-b',
      },
      {
        kind: 'clone-collision',
        installId: 'previous-install',
        primaryGatewayId: 'gw-b',
        collidingGatewayId: 'gw-c',
      },
    ]);
  }
});
