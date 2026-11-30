import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CACHE_SCHEMA_VERSION,
  CacheService,
  MemoryCacheStore,
  ROOM_CACHE_GATEWAY_ID,
} from '../../dist/index.js';

function makeMsg(gatewayId, channel, channelId, orderKey, text) {
  return {
    gatewayId,
    profile: channel === 'room' ? '' : 'default',
    channel,
    channelId,
    orderKey,
    role: 'user',
    text,
    timestamp: 1000 + orderKey,
    status: 'complete',
  };
}

test('ICacheStore.dropGateway & CacheService.dropGateway isolate gateways and preserve __room__ (INV-CACHE-11)', async () => {
  const store = new MemoryCacheStore();
  const service = new CacheService(store, { sessionCap: 50, messageCap: 100 });

  // Guard empty / whitespace / __room__ inputs
  assert.equal(await store.dropGateway(''), 0);
  assert.equal(await store.dropGateway('  '), 0);
  assert.equal(await store.dropGateway(ROOM_CACHE_GATEWAY_ID), 0);
  assert.equal(await service.dropGateway(''), 0);
  assert.equal(await service.dropGateway(ROOM_CACHE_GATEWAY_ID), 0);

  // Seed messages across gw-a, gw-b, and __room__
  await store.putMessages([
    makeMsg('gw-a', 'session', 's1', 1, 'a-1'),
    makeMsg('gw-a', 'session', 's2', 2, 'a-2'),
    makeMsg('gw-b', 'session', 's1', 1, 'b-1'),
    makeMsg(ROOM_CACHE_GATEWAY_ID, 'room', 'rm-1', 1, 'room-msg'),
  ]);

  // Seed scoped indexes + __room__ groups + legacy unscoped indexes
  await service.writeSessions(
    [{ id: 's1', gatewayId: 'gw-a', profile: 'default', kind: 'session', title: 'A1', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false }],
    'gw-a',
  );
  await service.writeSessions(
    [{ id: 's1', gatewayId: 'gw-b', profile: 'default', kind: 'session', title: 'B1', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false }],
    'gw-b',
  );
  await service.writeAgents([{ gatewayId: 'gw-a', name: 'bot-a', displayName: 'A', hasAvatar: false }], 'gw-a');
  await service.writeAvatars({ 'gw-a:bot': 'data:image/png;base64,AA==' }, 'gw-a');
  await store.writeIndex('sync-meta:gw-a', { v: CACHE_SCHEMA_VERSION, items: {} });

  await service.writeSessions(
    [
      { id: 'rm-a', gatewayId: ROOM_CACHE_GATEWAY_ID, ownerGatewayId: 'gw-a', profile: '', kind: 'group', title: 'Room A', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false, members: ['default'] },
      { id: 'rm-b', gatewayId: ROOM_CACHE_GATEWAY_ID, ownerGatewayId: 'gw-b', profile: '', kind: 'group', title: 'Room B', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false, members: ['default'] },
    ],
    ROOM_CACHE_GATEWAY_ID,
  );

  // Legacy unscoped indexes
  await service.writeSessions([{ id: 'leg', gatewayId: '__default__', profile: 'default', kind: 'session', title: 'L', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false }]);
  await service.writeAgents([{ name: 'leg-bot', displayName: 'L', hasAvatar: false }]);
  await service.writeAvatars({ leg: 'data:image/png;base64,AA==' });

  // Drop gw-a
  const dropped = await service.dropGateway('gw-a');
  assert.equal(dropped, 2);

  // gw-a messages and scoped indexes are gone
  assert.equal(await store.countMessages({ gatewayId: 'gw-a', profile: 'default', channel: 'session', channelId: 's1' }), 0);
  assert.equal(await store.countMessages({ gatewayId: 'gw-a', profile: 'default', channel: 'session', channelId: 's2' }), 0);
  assert.deepEqual(await service.readSessions('gw-a'), []);
  assert.deepEqual(await service.readAgents('gw-a'), []);
  assert.deepEqual(await service.readAvatars('gw-a'), {});
  assert.equal(await store.readIndex('sync-meta:gw-a'), null);

  // gw-b messages & indexes stay intact
  assert.equal(await store.countMessages({ gatewayId: 'gw-b', profile: 'default', channel: 'session', channelId: 's1' }), 1);
  assert.equal((await service.readSessions('gw-b')).length, 1);

  // INV-CACHE-11: __room__ message partition is preserved; only gw-a owned group row is pruned from sessions:__room__
  assert.equal(await store.countMessages({ gatewayId: ROOM_CACHE_GATEWAY_ID, profile: '', channel: 'room', channelId: 'rm-1' }), 1);
  const remainingRooms = await service.readSessions(ROOM_CACHE_GATEWAY_ID);
  assert.deepEqual(remainingRooms.map((r) => r.id), ['rm-b']);

  // Dropping gw-a again returns 0 and leaves rooms untouched
  assert.equal(await service.dropGateway('gw-a'), 0);

  // clearLegacyUnscopedIndexes removes legacy unprefixed indexes without touching gw-b
  await service.clearLegacyUnscopedIndexes();
  assert.equal(await store.readIndex('sessions'), null);
  assert.equal(await store.readIndex('agents'), null);
  assert.equal(await store.readIndex('avatars'), null);
  assert.equal((await service.readSessions('gw-b')).length, 1);
});
