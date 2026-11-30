/**
 * 真实多网关槽位链路下的头像补拉入口证据。
 *
 * 【为什么需要这个文件】
 *   早先的头像测试用 `onMultiGatewayRefresh` 替身直接驱动 fetchProfiles，
 *   只能证明服务内部分支，不能证明「A 已在线、未聚焦的 B 首次连接」这条生产链路
 *   会不会启动头像补拉。本文件使用生产 `createMultiGatewayCoordinator` 的真实
 *   `refreshSlotSlices` 与 `syncPoolToState`，并让运行时在 `setSlotSlice` 后回调
 *   `syncPoolToState`，复刻 `multiGatewayRuntime` 的 `onSlicesUpdated`。
 *
 * 【已确认的生产事实】
 *   `multiGatewayCoordinator.ts` 的 onHealthChange 只在「此前没有任何网关在线」或
 *   「聚焦网关刚上线」时调用 onMultiGatewayConnected。A 已在线、B 未聚焦时，
 *   独立槽位只走 `refreshSlotSlices` 与 `syncPoolToState`，没有任何头像 RPC。
 *   因此槽位更新后必须由接线显式调用 `refreshAvatars(gatewayId)`。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateMultiGatewaySnapshots, ActivityTransitionTracker } from '@hermes-flux/core';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import {
  createDesktopMultiGatewayWiring,
  createMultiGatewayCoordinator,
} from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';
import { createProfileManagementService } from '../../dist/renderer/services/profileManagementService.mjs';

const AVATAR_A = 'data:image/png;base64,OLD-A';
const AVATAR_B = 'data:image/png;base64,NEW-B';

async function flushMicrotasks(rounds = 60) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function gatewayClient({ profiles = [], onGetAsset, assetCalls } = {}) {
  return {
    async listProfiles() {
      return profiles.map((p) => ({ ...p }));
    },
    async listSessions() {
      return { ok: true, sessions: [] };
    },
    async request(method, params) {
      if (method === 'profiles.get_asset') {
        if (assetCalls) assetCalls.push(params.name);
        return onGetAsset ? onGetAsset(params) : { found: false };
      }
      return { ok: true };
    },
  };
}

/**
 * 复刻生产 `createMultiGatewayRuntime` 的槽位存储与 `onSlicesUpdated` 回调。
 * 聚合视图直接用 core 的真实 `aggregateMultiGatewaySnapshots`。
 */
function createSlotRuntime(clients, onSlicesUpdated) {
  const slices = new Map([
    ['gw-a', { profiles: [], sessions: [], groups: [] }],
    ['gw-b', { profiles: [], sessions: [], groups: [] }],
  ]);
  const runtime = {
    getSlot(gatewayId) {
      const slice = slices.get(gatewayId);
      if (!slice) return undefined;
      return {
        gatewayId,
        connected: true,
        client: clients[gatewayId],
        groupRoomStore: { listRooms: async () => [] },
      };
    },
    getClient(gatewayId) {
      return clients[gatewayId || 'gw-a'] ?? null;
    },
    getHealthSummary: () => ({
      totalCount: 2,
      onlineCount: 2,
      allConnected: true,
      anyConnected: true,
      slots: [
        { gatewayId: 'gw-a', connected: true },
        { gatewayId: 'gw-b', connected: true },
      ],
    }),
    buildAggregatedView: () => aggregateMultiGatewaySnapshots(
      Array.from(slices.entries()).map(([gatewayId, slice]) => ({
        gatewayId,
        name: gatewayId,
        url: `http://${gatewayId}`,
        connected: true,
        profiles: slice.profiles,
        sessions: slice.sessions,
        groups: slice.groups,
      })),
    ),
    seedSlotSliceIfEmpty: () => false,
    setSlotSlice(gatewayId, patch) {
      const current = slices.get(gatewayId) ?? { profiles: [], sessions: [], groups: [] };
      slices.set(gatewayId, { ...current, ...patch });
      const view = runtime.buildAggregatedView();
      onSlicesUpdated();
      return view;
    },
    setLocalSlice(gatewayId, slice) {
      slices.set(gatewayId, slice);
    },
  };
  return runtime;
}

function bot(name, displayName, gatewayId) {
  return { name, displayName, gatewayId };
}

function createDeps(state, clients, coordinator, counters) {
  const noop = () => {};
  return {
    getState: () => state,
    getGatewayClient: () => clients['gw-a'],
    getClientForGateway: (gw) => clients[gw] ?? null,
    render: () => { counters.render += 1; },
    t: (key) => key,
    describeRpcError: (error) => String(error),
    botActivityStore: { updateLatestActivity: noop },
    unreadBotNames: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
    sessionMessagesCache: new Map(),
    syncProfileLastMessages: noop,
    applyColdStartFocus: async () => {},
    cancelColdStartFocus: noop,
    fetchSessions: async () => {},
    fetchModelOptions: async () => {},
    selectSession: async () => {},
    openGroupRoom: async () => {},
    restoreComposerFocus: noop,
    disarmRollbackOnLeave: noop,
    persistAgentsToCache: () => { counters.persistAgents += 1; },
    persistAvatarCache: () => { counters.persistAvatars += 1; },
    nextLoadMessagesGeneration: () => 1,
    getCurrentLoadMessagesGeneration: () => 1,
    onMultiGatewayRefresh: () => coordinator.refreshAllSlots(),
  };
}

function createHarness({ avatarCache } = {}) {
  const counters = { render: 0, persistAgents: 0, persistAvatars: 0 };
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 2;
  state.gatewayConnected = true;
  state.activeGatewayId = 'gw-a';
  state.activeFocus = { type: 'bot', botName: 'default', gatewayId: 'gw-a' };
  state.profiles = [];

  const aAssetCalls = [];
  const bAssetCalls = [];
  const clientA = gatewayClient({
    profiles: [bot('default', 'Alpha', 'gw-a')],
    assetCalls: aAssetCalls,
    onGetAsset: () => ({ found: true, data: 'OLD-A' }),
  });
  const clientB = gatewayClient({
    profiles: [bot('default', undefined, 'gw-b')],
    assetCalls: bAssetCalls,
    onGetAsset: () => ({ found: true, data: 'NEW-B' }),
  });
  const clients = { 'gw-a': clientA, 'gw-b': clientB };

  let coordinator;
  let service;
  const runtime = createSlotRuntime(clients, () => { coordinator.syncPoolToState(); });
  runtime.setLocalSlice('gw-a', { profiles: [bot('default', 'Alpha', 'gw-a')], sessions: [], groups: [] });
  coordinator = createMultiGatewayCoordinator({
    runtime,
    getState: () => state,
    render: () => { counters.render += 1; },
    // 与 renderer/index.ts 的生产接线一致：槽位快照更新后复核该网关的头像。
    onSlotSlicesRefreshed: (gatewayId) => { void service.refreshAvatars(gatewayId); },
  });
  coordinator.syncPoolToState();

  const deps = createDeps(state, clients, coordinator, counters);
  if (avatarCache) deps.profileAvatarCache = avatarCache;
  service = createProfileManagementService(deps);
  return { state, coordinator, service, counters, clientA, clientB, aAssetCalls, bAssetCalls };
}

test('production slot update: A online, unfocused B first connect pulls B avatar from B only', async () => {
  const harness = createHarness();
  const { state, coordinator, aAssetCalls, bAssetCalls } = harness;

  // 生产 onHealthChange 的等价序列：先 syncPoolToState，再 refreshSlotSlices(B)。
  await coordinator.refreshSlotSlices('gw-b');
  await flushMicrotasks();

  assert.ok(
    state.profiles.some((p) => p.gatewayId === 'gw-b' && p.name === 'default'),
    'B 的 Profile 必须已进入聚合列表，证明真实槽位链路已跑通',
  );
  assert.deepEqual(bAssetCalls, ['default'], '槽位更新必须触发 B 网关的头像请求');
  assert.deepEqual(aAssetCalls, [], '聚焦网关 A 的头像请求不得被 B 的连接触发');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, AVATAR_B, 'B 的头像必须落到 B 的行');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-a').avatar, undefined, 'A 的行保持原状');
});

test('slot update for the focused gateway only refreshes that gateway', async () => {
  const harness = createHarness();
  const { state, coordinator, aAssetCalls, bAssetCalls } = harness;

  await coordinator.refreshSlotSlices('gw-a');
  await flushMicrotasks();

  assert.deepEqual(aAssetCalls, ['default'], 'A 的槽位更新必须复核 A 的头像');
  assert.deepEqual(bAssetCalls, [], 'B 不得被 A 的槽位更新打扰');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-a').avatar, AVATAR_A);
  assert.equal(state.profiles.some((p) => p.gatewayId === 'gw-b'), false, 'A 的槽位更新不得凭空生成 B 行');
});

test('avatar RPC must not block the slot update that triggered it', async () => {
  const harness = createHarness();
  const slow = deferred();
  harness.clientB.request = async (method, params) => {
    if (method === 'profiles.get_asset') {
      harness.bAssetCalls.push(params.name);
      return slow.promise;
    }
    return { ok: true };
  };
  const { state, coordinator } = harness;

  await coordinator.refreshSlotSlices('gw-b');
  assert.deepEqual(harness.bAssetCalls, ['default'], '请求必须在槽位更新返回前已经发出');
  assert.ok(
    state.profiles.some((p) => p.gatewayId === 'gw-b' && p.name === 'default'),
    '槽位更新不得被头像 RPC 卡住',
  );
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, undefined, '挂起的头像请求尚未落值');

  slow.resolve({ found: true, data: 'NEW-B' });
  await flushMicrotasks();
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, AVATAR_B, '迟到答复仍必须落到 B 的行');
});

test('concurrent slot updates for the same bot collapse into one asset request', async () => {
  const harness = createHarness();
  const slow = deferred();
  harness.clientB.request = async (method, params) => {
    if (method === 'profiles.get_asset') {
      harness.bAssetCalls.push(params.name);
      return slow.promise;
    }
    return { ok: true };
  };
  const { coordinator } = harness;

  await Promise.all([
    coordinator.refreshSlotSlices('gw-b'),
    coordinator.refreshSlotSlices('gw-b'),
  ]);
  await flushMicrotasks();
  assert.deepEqual(harness.bAssetCalls, ['default'], '同一 Bot 的并发复核必须合并成一次 RPC');

  slow.resolve({ found: true, data: 'NEW-B' });
  await flushMicrotasks();
});

test('cache-filled equal-value refresh still issues the authoritative request', async () => {
  const cache = new Map([['gw-b:default', AVATAR_B]]);
  const harness = createHarness({ avatarCache: cache });
  const { state, coordinator, counters } = harness;
  const rendersBefore = counters.render;
  const persistsBefore = counters.persistAvatars;

  await coordinator.refreshSlotSlices('gw-b');
  await flushMicrotasks();

  assert.deepEqual(harness.bAssetCalls, ['default'], '缓存已填也必须发起一次权威复核请求');
  assert.equal(cache.get('gw-b:default'), AVATAR_B, '等值答复不改变缓存内容');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, AVATAR_B);
  assert.equal(counters.render, rendersBefore, '等值答复不得额外 render');
  assert.equal(counters.persistAvatars, persistsBefore, '等值答复不得重复落盘');
});

test('pool re-aggregation keeps already fetched avatars per gateway identity', async () => {
  const harness = createHarness();
  const { state, coordinator } = harness;

  await coordinator.refreshSlotSlices('gw-b');
  await flushMicrotasks();
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, AVATAR_B);

  // 生产健康变化会再次 syncPoolToState；原始 profiles.list 不带 avatar。
  coordinator.syncPoolToState();
  assert.equal(
    state.profiles.find((p) => p.gatewayId === 'gw-b').avatar,
    AVATAR_B,
    '重新聚合不得把已拉到的头像覆盖回空值',
  );
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-a')?.avatar, undefined, '不得把 B 的头像串给 A');
});

test('composition root: settings-driven slot update reaches the avatar service through real wiring', async () => {
  const counters = { render: 0, persistAgents: 0, persistAvatars: 0 };
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 2;
  state.gatewayConnected = true;
  state.activeGatewayId = 'gw-a';
  state.activeFocus = { type: 'bot', botName: 'default', gatewayId: 'gw-a' };
  state.profiles = [];

  const aAssetCalls = [];
  const bAssetCalls = [];
  const clients = {
    'gw-a': gatewayClient({
      profiles: [bot('default', 'Alpha', 'gw-a')],
      assetCalls: aAssetCalls,
      onGetAsset: () => ({ found: true, data: 'OLD-A' }),
    }),
    'gw-b': gatewayClient({
      profiles: [bot('default', undefined, 'gw-b')],
      assetCalls: bAssetCalls,
      onGetAsset: () => ({ found: true, data: 'NEW-B' }),
    }),
  };

  let service;
  const wiring = createDesktopMultiGatewayWiring({
    getState: () => state,
    getDesktopApi: () => undefined,
    render: () => { counters.render += 1; },
    onSlotSlicesRefreshed: (gatewayId) => { void service.refreshAvatars(gatewayId); },
  });
  const configs = [
    { id: 'gw-a', name: 'Alpha', url: 'http://127.0.0.1:18642', enabled: true, routeKind: 'direct' },
    { id: 'gw-b', name: 'Beta', url: 'http://127.0.0.1:18643', enabled: true, routeKind: 'direct' },
  ];
  await wiring.syncConfiguredGateways({ configs, connectIds: [] });
  const slotA = wiring.runtime.getSlot('gw-a');
  const slotB = wiring.runtime.getSlot('gw-b');
  slotA.connected = true;
  slotA.client = clients['gw-a'];
  slotB.connected = true;
  slotB.client = clients['gw-b'];
  wiring.runtime.setSlotSlice('gw-a', { profiles: [bot('default', 'Alpha', 'gw-a')], sessions: [], groups: [] });
  wiring.coordinator.syncPoolToState();

  service = createProfileManagementService(createDeps(state, clients, wiring.coordinator, counters));

  await wiring.coordinator.refreshSlotSlices('gw-b');
  await flushMicrotasks();

  assert.deepEqual(bAssetCalls, ['default'], '组合根必须把槽位刷新转给头像服务');
  assert.deepEqual(aAssetCalls, [], 'A 不得被 B 的槽位刷新打扰');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, AVATAR_B);
});
