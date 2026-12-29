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

function makeSlice({ id, url, installId, fingerprint, profileName, sessionId }) {
  return {
    gatewayId: id,
    name: `GW ${id}`,
    url,
    ...(installId !== undefined ? { installId } : {}),
    ...(fingerprint !== undefined ? { fingerprint } : {}),
    connected: true,
    offline: false,
    profiles: [{ name: profileName, displayName: profileName, timestamp: id === 'gw-a' ? 200 : 100 }],
    sessions: [{ id: sessionId, title: sessionId, timestamp: id === 'gw-a' ? 200 : 100 }],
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
