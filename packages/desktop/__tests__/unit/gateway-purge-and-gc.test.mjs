import test from 'node:test';
import assert from 'node:assert/strict';
import { CacheService, MemoryCacheStore, ROOM_CACHE_GATEWAY_ID, SubagentStore } from '@hermes-flux/core';
import {
  clearRuntimeGatewaySecrets,
  resolveGatewayPassword,
  saveGatewayPassword,
} from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import {
  gcOrphanGatewayCredentials,
  purgeGateway,
} from '../../dist/renderer/gateway/gatewayPurgeService.mjs';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';

test('purgeGateway enforces strict disconnect -> 13-layer memory/disk cleanup -> remove-config order & shared-origin cookie guard', async () => {
  clearRuntimeGatewaySecrets();
  const events = [];
  const store = new MemoryCacheStore();
  const cacheService = new CacheService(store, { sessionCap: 50, messageCap: 100 });
  const subagentStore = new SubagentStore(100);

  const secretVault = new Map();
  const clearedCookies = [];
  const desktopApi = {
    setGatewaySecret: async (k, v) => {
      secretVault.set(k, v);
      return true;
    },
    getGatewaySecret: async (k) => secretVault.get(k) ?? null,
    deleteGatewaySecret: async (k) => {
      events.push(`deleteSecret:${k}`);
      return secretVault.delete(k);
    },
    clearGatewayCookie: async (url) => {
      events.push(`clearCookie:${url}`);
      clearedCookies.push(url);
      return true;
    },
  };

  const gwA = { id: 'gw_alpha', name: 'Alpha', url: 'http://127.0.0.1:9119', username: 'alice', enabled: true, routeKind: 'direct' };
  const gwB = { id: 'gw_beta', name: 'Beta', url: 'http://127.0.0.1:9120', username: 'bob', enabled: true, routeKind: 'direct' };

  const savedA = await saveGatewayPassword(gwA, 'pw-a', desktopApi);
  const savedB = await saveGatewayPassword(gwB, 'pw-b', desktopApi);
  const targetA = { ...gwA, credentialRef: savedA.credentialRef };
  const remainingB = { ...gwB, credentialRef: savedB.credentialRef };

  // Seed persistent messages & room rows
  await store.putMessages([
    { gatewayId: 'gw_alpha', profile: 'default', channel: 'session', channelId: 's1', orderKey: 1, role: 'user', text: 'a', timestamp: 1, status: 'complete' },
    { gatewayId: 'gw_beta', profile: 'default', channel: 'session', channelId: 's1', orderKey: 1, role: 'user', text: 'b', timestamp: 1, status: 'complete' },
    { gatewayId: ROOM_CACHE_GATEWAY_ID, profile: '', channel: 'room', channelId: 'rm1', orderKey: 1, role: 'user', text: 'rm', timestamp: 1, status: 'complete' },
  ]);
  await cacheService.writeSessions(
    [
      { id: 'rm-a', gatewayId: ROOM_CACHE_GATEWAY_ID, ownerGatewayId: 'gw_alpha', profile: '', kind: 'group', title: 'GA', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false, members: ['default'] },
      { id: 'rm-b', gatewayId: ROOM_CACHE_GATEWAY_ID, ownerGatewayId: 'gw_beta', profile: '', kind: 'group', title: 'GB', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false, members: ['default'] },
    ],
    ROOM_CACHE_GATEWAY_ID,
  );

  // Seed subagents
  subagentStore.upsertTask({ subagentId: 'sub-a', gatewayId: 'gw_alpha', parentSessionId: 's1', goal: 'A', status: 'running' });
  subagentStore.upsertTask({ subagentId: 'sub-b', gatewayId: 'gw_beta', parentSessionId: 's1', goal: 'B', status: 'running' });

  // Seed memory caches, drafts, botActivity, avatars, unread, activeRunning
  const sessionMessagesCache = new Map([
    ['gw_alpha::s1', [{ id: 'm1' }]],
    ['gw_beta::s1', [{ id: 'm2' }]],
  ]);
  const sessionPreviewCache = new Map([
    ['gw_alpha::s1', { lastActive: 1, text: 'pa' }],
    ['gw_beta::s1', { lastActive: 1, text: 'pb' }],
  ]);
  const sessionCwds = {
    'gw_alpha::s1': '/repo/a',
    'gw_beta::s1': '/repo/b',
  };
  const draftsMap = new Map([
    ['gw_alpha::s1', 'draft-a'],
    ['gw_beta::s1', 'draft-b'],
  ]);
  const sessionDrafts = {
    snapshot: () => draftsMap,
    delete: (k) => draftsMap.delete(k),
  };
  const activityMap = new Map([
    ['gw_alpha:default', { lastMessage: 'hi-a', timestamp: 1 }],
    ['gw_beta:default', { lastMessage: 'hi-b', timestamp: 1 }],
  ]);
  let activityPersisted = 0;
  const botActivityStore = {
    withActivityMap: (fn) => fn(activityMap),
    persist: () => { activityPersisted += 1; },
  };
  const botForeverChatCache = new Map([
    ['gw_alpha:default', 's-fc-a'],
    ['gw_beta:default', 's-fc-b'],
  ]);
  const profileAvatarCache = new Map([
    ['gw_alpha:default', 'data:image/png;base64,AA=='],
    ['gw_beta:default', 'data:image/png;base64,BB=='],
  ]);
  let avatarsPersisted = 0;
  const unreadSessionIds = new Set(['gw_alpha::s1', 'gw_beta::s1']);
  const activeRunningSessionIds = new Set(['gw_alpha::s1', 'gw_beta::s1']);

  const result = await purgeGateway({
    gatewayId: 'gw_alpha',
    target: targetA,
    remainingConfigs: [remainingB],
    desktopApi,
    disconnectGateway: (id) => events.push(`disconnect:${id}`),
    clearGatewayRegistries: (id) => events.push(`clearRegistries:${id}`),
    cacheService,
    subagentStore,
    sessionMessagesCache,
    sessionPreviewCache,
    sessionCwds,
    sessionDrafts,
    botActivityStore,
    botForeverChatCache,
    profileAvatarCache,
    persistAvatarCache: () => { avatarsPersisted += 1; },
    unreadSessionIds,
    activeRunningSessionIds,
    saveGatewayConfigs: () => events.push('saveConfigs'),
    syncConfiguredGateways: () => events.push('syncGateways'),
  });

  assert.equal(result.droppedPersistentRows, 1);
  assert.equal(result.clearedOriginCookie, true);
  assert.deepEqual(clearedCookies, ['http://127.0.0.1:9119']);

  // Verify strict ordering: disconnect first -> purge layers -> saveConfigs last
  assert.equal(events[0], 'disconnect:gw_alpha');
  assert.ok(events.indexOf('clearRegistries:gw_alpha') > 0);
  assert.ok(events.indexOf('saveConfigs') > events.indexOf(`deleteSecret:${savedA.credentialRef}`));
  assert.ok(events.indexOf('syncGateways') > events.indexOf('saveConfigs'));

  // Verify all 13 layers cleared for gw_alpha and preserved for gw_beta
  assert.equal(secretVault.has(savedA.credentialRef), false);
  assert.equal(secretVault.has(savedB.credentialRef), true);
  // Esbuild bundles gatewayRegistryStore.mjs separately from gatewayPurgeService.mjs in unit tests,
  // so clear the gatewayRegistryStore bundle's in-memory cache before verifying secretVault resolution.
  clearRuntimeGatewaySecrets();
  assert.equal(await resolveGatewayPassword(targetA, desktopApi, ''), '');
  assert.equal(await resolveGatewayPassword(remainingB, desktopApi, ''), 'pw-b');
  assert.equal(sessionMessagesCache.has('gw_alpha::s1'), false);
  assert.equal(sessionMessagesCache.has('gw_beta::s1'), true);
  assert.equal(sessionPreviewCache.has('gw_alpha::s1'), false);
  assert.equal(sessionPreviewCache.has('gw_beta::s1'), true);
  assert.equal('gw_alpha::s1' in sessionCwds, false);
  assert.equal(sessionCwds['gw_beta::s1'], '/repo/b');
  assert.equal(draftsMap.has('gw_alpha::s1'), false);
  assert.equal(draftsMap.get('gw_beta::s1'), 'draft-b');
  assert.equal(activityMap.has('gw_alpha:default'), false);
  assert.equal(activityMap.has('gw_beta:default'), true);
  assert.equal(activityPersisted, 1);
  assert.equal(botForeverChatCache.has('gw_alpha:default'), false);
  assert.equal(botForeverChatCache.has('gw_beta:default'), true);
  assert.equal(profileAvatarCache.has('gw_alpha:default'), false);
  assert.equal(profileAvatarCache.has('gw_beta:default'), true);
  assert.equal(avatarsPersisted, 1);
  assert.equal(unreadSessionIds.has('gw_alpha::s1'), false);
  assert.equal(unreadSessionIds.has('gw_beta::s1'), true);
  assert.equal(activeRunningSessionIds.has('gw_alpha::s1'), false);
  assert.equal(activeRunningSessionIds.has('gw_beta::s1'), true);
  assert.equal(subagentStore.getTasksBySession('s1', 'gw_alpha').length, 0);
  assert.equal(subagentStore.getTasksBySession('s1', 'gw_beta').length, 1);
  assert.equal(await store.countMessages({ gatewayId: 'gw_alpha', profile: 'default', channel: 'session', channelId: 's1' }), 0);
  assert.equal(await store.countMessages({ gatewayId: 'gw_beta', profile: 'default', channel: 'session', channelId: 's1' }), 1);
  assert.equal(await store.countMessages({ gatewayId: ROOM_CACHE_GATEWAY_ID, profile: '', channel: 'room', channelId: 'rm1' }), 1);
  assert.deepEqual((await cacheService.readSessions(ROOM_CACHE_GATEWAY_ID)).map((r) => r.id), ['rm-b']);

  // Shared-origin cookie guard: when another config shares the same normalized origin, do NOT clear origin cookie
  const gwSameOrigin = { id: 'gw_alpha2', name: 'Alpha2', url: 'https://shared.example:8443/a', enabled: true, routeKind: 'direct' };
  const gwSameOriginSibling = { id: 'gw_beta2', name: 'Beta2', url: 'https://shared.example:8443/b', enabled: true, routeKind: 'direct' };
  const sharedRes = await purgeGateway({
    gatewayId: 'gw_alpha2',
    target: gwSameOrigin,
    remainingConfigs: [gwSameOriginSibling],
    desktopApi,
  });
  assert.equal(sharedRes.clearedOriginCookie, false);
  assert.equal(clearedCookies.length, 1);
});

test('gcOrphanGatewayCredentials deletes only unreferenced cred1_* entries and preserves active/legacy keys', async () => {
  assert.deepEqual(await gcOrphanGatewayCredentials([], null), { scanned: 0, deleted: [] });
  assert.deepEqual(
    await gcOrphanGatewayCredentials([], { listGatewaySecretKeys: async () => [] }),
    { scanned: 0, deleted: [] },
  );

  const vault = new Map([
    ['cred1_active1111', 'enc1'],
    ['cred1_orphan2222', 'enc2'],
    ['cred1_orphan_fail', 'enc3'],
    ['gw:http://127.0.0.1:9119', 'legacy-origin'],
    ['gw-id:__default__', 'legacy-id'],
  ]);
  const res = await gcOrphanGatewayCredentials(
    [{ credentialRef: 'cred1_active1111' }, {}],
    {
      listGatewaySecretKeys: async () => Array.from(vault.keys()),
      deleteGatewaySecret: async (key) => {
        if (key === 'cred1_orphan_fail') return false;
        return vault.delete(key);
      },
    },
  );
  assert.equal(res.scanned, 5);
  assert.deepEqual(res.deleted, ['cred1_orphan2222']);
  assert.equal(vault.has('cred1_active1111'), true);
  assert.equal(vault.has('cred1_orphan2222'), false);
  assert.equal(vault.has('gw:http://127.0.0.1:9119'), true);
  assert.equal(vault.has('gw-id:__default__'), true);
});

test('settingsGatewayActions.onRemoveGateway enforces disconnect -> purge -> saveConfigs order & shared-origin fallback', async () => {
  const ops = [];
  let configs = [
    { id: 'gw_1', name: 'One', url: 'http://127.0.0.1:9119', enabled: true, routeKind: 'direct', credentialRef: 'cred1_one11111' },
    { id: 'gw_2', name: 'Two', url: 'http://127.0.0.1:9120', enabled: true, routeKind: 'direct', credentialRef: 'cred1_two22222' },
    { id: 'gw_3', name: 'Three', url: 'http://127.0.0.1:9120', enabled: true, routeKind: 'direct', credentialRef: 'cred1_three333' },
  ];
  const state = createInitialState({ platform: 'windows' });
  state.settingsGatewayId = 'gw_2';

  const clearedCookies = [];
  const deletedSecrets = [];
  const desktopApi = {
    deleteGatewaySecret: async (k) => {
      ops.push(`delSecret:${k}`);
      deletedSecrets.push(k);
      return true;
    },
    clearGatewayCookie: async (u) => {
      ops.push(`clearCookie:${u}`);
      clearedCookies.push(u);
      return true;
    },
  };

  // Fallback path (no deps.purgeGateway) respects shared origin between gw_2 and gw_3
  const ctrlFallback = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      ops.push('saveConfigs');
      configs = [...next];
      return { ok: true };
    },
    getDesktopApi: () => desktopApi,
    testConnection: async () => ({ ok: true }),
    connect: async () => {},
    disconnect: () => {},
    disconnectGatewayInstance: (id) => {
      ops.push(`disconnect:${id}`);
      return true;
    },
    syncConfiguredGateways: async () => {
      ops.push('syncGateways');
    },
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (fn) => { await fn(); },
    applyLegacyGatewayDraft: () => {},
  });

  await ctrlFallback.actions.onRemoveGateway('gw_2');
  assert.equal(ops[0], 'disconnect:gw_2');
  assert.ok(ops.indexOf('saveConfigs') > ops.indexOf('delSecret:cred1_two22222'));
  assert.deepEqual(clearedCookies, [], 'gw_3 共享同 origin 时不得清理 Cookie');

  // Now remove gw_3 (last owner of :9120) -> cookie MUST be cleared
  await ctrlFallback.actions.onRemoveGateway('gw_3');
  assert.deepEqual(clearedCookies, ['http://127.0.0.1:9120']);

  // Custom deps.purgeGateway path
  ops.length = 0;
  configs = [
    { id: 'gw_1', name: 'One', url: 'http://127.0.0.1:9119', enabled: true, routeKind: 'direct' },
    { id: 'gw_4', name: 'Four', url: 'http://127.0.0.1:9124', enabled: true, routeKind: 'direct' },
  ];
  const ctrlPurge = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      ops.push('saveConfigs');
      configs = [...next];
      return { ok: true };
    },
    disconnectGatewayInstance: (id) => {
      ops.push(`disconnect:${id}`);
      return true;
    },
    purgeGateway: async (id) => {
      ops.push(`purge:${id}`);
    },
    testConnection: async () => ({ ok: true }),
    connect: async () => {},
    disconnect: () => {},
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (fn) => { await fn(); },
    applyLegacyGatewayDraft: () => {},
  });
  await ctrlPurge.actions.onRemoveGateway('gw_4');
  assert.deepEqual(ops, ['disconnect:gw_4', 'purge:gw_4', 'saveConfigs']);
});
