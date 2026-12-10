/**
 * BOT 会话头像：多网关切换与隔离回归。
 *
 * 【断言与杀伤力】
 *   1. 单网关：持久缓存回填只是首帧占位，权威 profiles.get_asset 必须复核，且结果落到当前 state.profiles；
 *   2. A 聚焦、B 未聚焦且已进入聚合列表：B 的头像只能向 B 网关拉取，A 的头像与缓存不受影响；
 *   3. B 离线：严禁回退到聚焦网关 A 求证，必须保留 B 的缓存占位；
 *   4. 慢头像 RPC：不得阻塞 fetchProfiles 返回与会话列表拓扑对账；
 *   5. 等值刷新：网关返回与缓存相同的数据时不重复渲染、不重复落盘；
 *   6. 相同 botName 隔离：B 明确无头像时只清 B 的键，不得误删 A 的同名缓存与头像。
 *
 * 【为什么不能只断言"最后头像对了"】
 *   真实故障是跨网关回退与跨网关覆盖：A 在线且被聚焦，B 离线或未被聚焦时，
 *   旧实现把 A 的客户端当作 B 的权威来源，结果 B 被写成 A 的资产；
 *   只断言"launch 后能看到头像"的测试对该回归恒绿。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { ActivityTransitionTracker } from '@hermes-flux/core';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import {
  createAgentAvatarResolver,
  createProfileManagementService,
} from '../../dist/renderer/services/profileManagementService.mjs';
import { resolveProfileAvatarFromState } from '../../dist/renderer/services/settingsStorageHelpers.mjs';

const AVATAR_A = 'data:image/png;base64,OLD-A';
const AVATAR_B = 'data:image/png;base64,NEW-B';

/** 纯微任务刷新：后台头像链路不含定时器，固定轮数即可确定地等到收敛。 */
async function flushMicrotasks(rounds = 60) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

function createCounters() {
  return { render: 0, persistAgents: 0, persistAvatars: 0, fetchSessions: 0 };
}

function createDeps(state, options = {}) {
  const {
    client = null,
    getClientForGateway,
    avatarCache = new Map(),
    persistedAgents = [],
    counters = createCounters(),
    onMultiGatewayRefresh,
  } = options;
  const noop = () => {};
  return {
    getState: () => state,
    getGatewayClient: () => client,
    ...(getClientForGateway ? { getClientForGateway } : {}),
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
    fetchSessions: async () => { counters.fetchSessions += 1; },
    fetchModelOptions: async () => {},
    selectSession: async () => {},
    openGroupRoom: async () => {},
    restoreComposerFocus: noop,
    disarmRollbackOnLeave: noop,
    persistAgentsToCache: (profiles) => {
      counters.persistAgents += 1;
      persistedAgents.push(profiles.map((p) => ({ name: p.name, avatar: p.avatar })));
    },
    persistAvatarCache: () => { counters.persistAvatars += 1; },
    profileAvatarCache: avatarCache,
    nextLoadMessagesGeneration: () => 1,
    getCurrentLoadMessagesGeneration: () => 1,
    ...(onMultiGatewayRefresh ? { onMultiGatewayRefresh } : {}),
  };
}

function createGatewayClient({ profiles = [], onGetAsset, assetCalls } = {}) {
  return {
    async listProfiles() {
      return profiles.map((p) => ({ ...p }));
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

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function bot(name, displayName, gatewayId, extra = {}) {
  return { name, displayName, ...(gatewayId ? { gatewayId } : {}), ...extra };
}

test('single gateway: cached placeholder is refreshed from the gateway and lands on the current profiles list', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = undefined;
  state.profiles = [bot('default', 'Beta Bot', undefined, { avatar: AVATAR_A })];
  state.sessions = [{ id: 's-beta', title: 'Beta chat', botName: 'default', botDisplayName: 'Beta Bot', botAvatar: AVATAR_A }];

  const avatarCache = new Map([
    ['default', AVATAR_A],
    ['beta bot', AVATAR_A],
  ]);
  const persistedAgents = [];
  const counters = createCounters();
  const list = [bot('default', 'Beta Bot', undefined, { isDefault: true, hasAvatar: true })];
  let assetCalls = 0;

  const client = createGatewayClient({
    profiles: list,
    onGetAsset: () => ({ found: true, data: AVATAR_B }),
  });
  const originalRequest = client.request;
  client.request = async (method, params) => {
    if (method === 'profiles.get_asset') {
      assetCalls += 1;
      // 会话预览同步会在头像 RPC 期间复制并替换 state.profiles（真实运行路径会丢闭包引用）。
      state.profiles = state.profiles.map((p) => ({ ...p, avatar: AVATAR_A, preview: 'new turn' }));
    }
    return originalRequest(method, params);
  };

  const service = createProfileManagementService(createDeps(state, { client, avatarCache, persistedAgents, counters }));

  await service.fetchProfiles();
  await flushMicrotasks();

  assert.equal(assetCalls, 1, '缓存回填过的头像仍必须向网关做权威拉取');
  assert.equal(state.profiles[0].avatar, AVATAR_B, '新头像必须落到当前 state.profiles，而不是被替换掉的旧数组');
  assert.equal(avatarCache.get('default'), AVATAR_B, '单网关全局缓存键必须被权威头像覆盖');
  assert.equal(avatarCache.get('beta bot'), AVATAR_B, 'displayName 键也必须同步');
  assert.equal(state.sessions[0].botAvatar, AVATAR_B, '会话行头像必须同步刷新');
  assert.deepEqual(persistedAgents.at(-1), [{ name: 'default', avatar: AVATAR_B }], '磁盘 Agent 快照必须持久化新头像');
});

test('single gateway with scoped profile: gateway without avatar clears scoped and legacy keys', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = 'gw-a';
  state.profiles = [bot('default', 'Beta Bot', 'gw-a', { avatar: AVATAR_B })];
  state.sessions = [{ id: 's-gamma', title: 'Gamma chat', botName: 'default', botDisplayName: 'Gamma Bot', botAvatar: AVATAR_B }];

  const avatarCache = new Map([
    ['gw-a:default', AVATAR_B],
    ['gw-a:gamma bot', AVATAR_B],
    ['default', 'legacy-global'],
  ]);
  const list = [bot('default', 'Gamma Bot', 'gw-a', { isDefault: true, hasAvatar: false })];
  const client = createGatewayClient({ profiles: list, onGetAsset: () => ({ found: false }) });
  const service = createProfileManagementService(createDeps(state, {
    client,
    getClientForGateway: () => client,
    avatarCache,
    persistedAgents: [],
  }));

  await service.fetchProfiles();
  await flushMicrotasks();

  assert.equal(state.profiles[0].avatar, '', '网关明确无头像时必须清掉缓存占位');
  assert.equal(avatarCache.has('gw-a:default'), false, '网关作用域缓存必须删除');
  assert.equal(avatarCache.has('gw-a:gamma bot'), false, 'displayName 作用域键也必须删除');
  assert.equal(avatarCache.has('default'), false, '单网关解析器会回退全局键，必须一并清理');
  assert.equal(state.sessions[0].botAvatar, '', '会话行不得继续显示旧头像');
});

// 本用例只验证服务在给定聚合列表下的网关归属；真实槽位链路见 bot-avatar-slot-connect-wiring.test.mjs。
test('A focused, B unfocused in the aggregated list: B avatar is fetched from B itself, A stays untouched', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 2;
  state.activeGatewayId = 'gw-a';
  state.profiles = [bot('default', 'Alpha', 'gw-a', { avatar: AVATAR_A })];
  state.sessions = [
    { id: 's-a', title: 'A', botName: 'default', botDisplayName: 'Alpha', gatewayId: 'gw-a', botAvatar: AVATAR_A },
    { id: 's-b', title: 'B', botName: 'default', botDisplayName: 'Beta', gatewayId: 'gw-b', botAvatar: '' },
  ];

  const combined = [
    bot('default', 'Alpha', 'gw-a', { isDefault: true, avatar: AVATAR_A }),
    bot('default', 'Beta', 'gw-b', { isDefault: true }),
  ];
  const avatarCache = new Map([['gw-a:default', AVATAR_A]]);
  const aAssetCalls = [];
  const bAssetCalls = [];
  const clientA = createGatewayClient({ onGetAsset: () => ({ found: true, data: 'A' }), assetCalls: aAssetCalls });
  const clientB = createGatewayClient({ onGetAsset: () => ({ found: true, data: 'NEW-B' }), assetCalls: bAssetCalls });

  const service = createProfileManagementService(createDeps(state, {
    client: clientA,
    getClientForGateway: (gw) => (gw === 'gw-b' ? clientB : clientA),
    avatarCache,
    persistedAgents: [],
    onMultiGatewayRefresh: async () => { state.profiles = combined.map((p) => ({ ...p })); },
  }));

  await service.fetchProfiles();
  await flushMicrotasks();

  assert.deepEqual(aAssetCalls, [], 'A 已有头像，不得被无关刷新打扰');
  assert.deepEqual(bAssetCalls, ['default'], '未聚焦的 B 必须由 B 网关自行拉取头像');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-a').avatar, AVATAR_A, 'A 的头像不得被 B 的结果覆盖');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, AVATAR_B, 'B 的头像必须落到 B 的行');
  assert.equal(state.sessions[0].botAvatar, AVATAR_A, 'A 的会话行保持不变');
  assert.equal(state.sessions[1].botAvatar, AVATAR_B, 'B 的会话行必须拿到 B 的头像');
  assert.equal(avatarCache.get('gw-b:default'), AVATAR_B, 'B 的缓存按 B 的作用域写入');
});

test('offline target gateway: no fallback to the focused gateway and cache is preserved', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 2;
  state.activeGatewayId = 'gw-a';
  state.profiles = [
    bot('default', 'Alpha', 'gw-a', { avatar: AVATAR_A }),
    bot('default', 'Beta', 'gw-b', { gatewayOffline: true }),
  ];
  state.sessions = [
    { id: 's-a', title: 'A', botName: 'default', botDisplayName: 'Alpha', gatewayId: 'gw-a', botAvatar: AVATAR_A },
    { id: 's-b', title: 'B', botName: 'default', botDisplayName: 'Beta', gatewayId: 'gw-b', botAvatar: '' },
  ];

  const avatarCache = new Map([
    ['gw-a:default', AVATAR_A],
    ['gw-b:default', AVATAR_B],
  ]);
  const aAssetCalls = [];
  const clientA = createGatewayClient({ onGetAsset: () => ({ found: true, data: 'A' }), assetCalls: aAssetCalls });

  const service = createProfileManagementService(createDeps(state, {
    client: clientA,
    getClientForGateway: (gw) => (gw === 'gw-b' ? null : clientA),
    avatarCache,
    persistedAgents: [],
    onMultiGatewayRefresh: async () => {},
  }));

  await service.fetchProfiles();
  await flushMicrotasks();

  assert.deepEqual(aAssetCalls, [], 'B 离线时严禁借用 A 的客户端求证 B 的头像');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, AVATAR_B, '离线网关必须保留缓存头像');
  assert.notEqual(state.sessions[1].botAvatar, AVATAR_A, '离线网关的会话行不得被聚焦网关的资产污染');
  assert.equal(avatarCache.get('gw-b:default'), AVATAR_B, '缓存不得被其他网关的答复覆盖或删除');
});

test('slow avatar RPC must not block fetchProfiles or the session list reconciliation', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 2;
  state.activeGatewayId = 'gw-a';
  state.profiles = [bot('default', 'Alpha', 'gw-a', { avatar: AVATAR_A })];

  const slow = deferred();
  let assetStarted = false;
  const clientB = createGatewayClient({
    onGetAsset: () => {
      assetStarted = true;
      return slow.promise;
    },
  });
  const clientA = createGatewayClient({ onGetAsset: () => ({ found: false }) });
  const counters = createCounters();
  const combined = [
    bot('default', 'Alpha', 'gw-a', { avatar: AVATAR_A }),
    bot('default', 'Beta', 'gw-b'),
  ];

  const service = createProfileManagementService(createDeps(state, {
    client: clientA,
    getClientForGateway: (gw) => (gw === 'gw-b' ? clientB : clientA),
    avatarCache: new Map(),
    persistedAgents: [],
    counters,
    onMultiGatewayRefresh: async () => { state.profiles = combined.map((p) => ({ ...p })); },
  }));

  let settled = false;
  const pending = service.fetchProfiles({ refresh: true });
  void pending.then(() => { settled = true; });
  await flushMicrotasks();

  assert.equal(assetStarted, true, '头像补拉应已发起');
  assert.equal(counters.fetchSessions, 1, '会话拓扑对账不得排在被挂起的头像 RPC 之后');
  assert.equal(settled, true, 'fetchProfiles 不得 await 头像补拉');

  slow.resolve({ found: true, data: 'NEW-B' });
  await flushMicrotasks();
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, AVATAR_B, '迟到的头像仍要落到正确的行');
});

test('equal-value refresh does not re-render or rewrite the cache', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = undefined;
  state.profiles = [bot('default', 'Old subtitle')];

  const avatarCache = new Map([['default', AVATAR_A]]);
  const counters = createCounters();
  const list = [bot('default', 'New subtitle')];
  const assetCalls = [];
  const client = createGatewayClient({
    profiles: list,
    onGetAsset: () => ({ found: true, data: 'OLD-A' }),
    assetCalls,
  });
  const service = createProfileManagementService(createDeps(state, { client, avatarCache, counters }));

  await service.fetchProfiles({ refresh: true });
  await flushMicrotasks();

  assert.deepEqual(assetCalls, ['default'], '缓存已填且待复核时，请求必须真实发出，不能被缓存短路');
  assert.equal(state.profiles[0].avatar, AVATAR_A, '权威答复与缓存等值时保持头像不变');
  assert.equal(counters.render, 1, '等值刷新不得额外 render');
  assert.equal(counters.persistAgents, 1, '等值刷新不得重复写 Agent 快照');
  assert.equal(counters.persistAvatars, 0, '等值刷新不得重复落盘头像缓存');
});

test('same botName on two gateways: B without avatar only clears B keys and B rows', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 2;
  state.activeGatewayId = 'gw-a';
  state.profiles = [
    bot('default', undefined, 'gw-a'),
    bot('default', 'Beta', 'gw-b'),
  ];
  state.sessions = [
    { id: 's-a', title: 'A', botName: 'default', botDisplayName: 'Alpha', gatewayId: 'gw-a', botAvatar: '' },
    { id: 's-b', title: 'B', botName: 'default', botDisplayName: 'Beta', gatewayId: 'gw-b', botAvatar: '' },
  ];

  const avatarCache = new Map([
    ['gw-a:default', AVATAR_A],
    ['gw-b:default', AVATAR_B],
    ['default', 'legacy-unscoped'],
  ]);
  const clientA = createGatewayClient({ onGetAsset: () => ({ found: true, data: 'OLD-A' }) });
  const clientB = createGatewayClient({ onGetAsset: () => ({ found: false }) });

  const service = createProfileManagementService(createDeps(state, {
    client: clientA,
    getClientForGateway: (gw) => (gw === 'gw-b' ? clientB : clientA),
    avatarCache,
    persistedAgents: [],
    onMultiGatewayRefresh: async () => {},
  }));

  await service.fetchProfiles();
  await flushMicrotasks();

  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-a').avatar, AVATAR_A, 'A 的头像必须先被权威拉取');
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-b').avatar, '', 'B 无头像时必须清空 B 的行');
  assert.equal(state.sessions[0].botAvatar, AVATAR_A, 'A 的会话行不得被 B 的清空动作波及');
  assert.equal(state.sessions[1].botAvatar, '', 'B 的会话行必须清空');
  assert.equal(avatarCache.get('gw-a:default'), AVATAR_A, 'A 的网关缓存不得被删除');
  assert.equal(avatarCache.has('gw-b:default'), false, 'B 的网关缓存必须删除');
  assert.equal(avatarCache.get('default'), 'legacy-unscoped', '无作用域键归属不明，多网关下不得误删');
});

test('avatar RPC failure keeps the cached placeholder and does not break the list', async (t) => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = undefined;
  state.profiles = [bot('default', 'Beta Bot', undefined, { avatar: AVATAR_A })];
  state.sessions = [{ id: 's-beta', title: 'Beta', botName: 'default', botAvatar: AVATAR_A }];

  const avatarCache = new Map([['default', AVATAR_A]]);
  const counters = createCounters();
  const client = createGatewayClient({
    profiles: [bot('default', 'Beta Bot', undefined)],
    onGetAsset: () => { throw new Error('rpc down'); },
  });
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args.join(' ')); };
  t.after(() => { console.warn = originalWarn; });

  const service = createProfileManagementService(createDeps(state, { client, avatarCache, counters }));
  await service.fetchProfiles();
  await flushMicrotasks();

  assert.equal(state.profiles[0].avatar, AVATAR_A, '请求失败时保留缓存占位');
  assert.equal(avatarCache.get('default'), AVATAR_A, '失败不得清掉缓存');
  assert.equal(counters.render, 1, '失败不得额外 render');
  assert.ok(warnings.some((line) => line.includes('profiles.get_asset failed')), '失败必须留下可诊断日志');
});

test('late avatar result from a superseded profile fetch still lands by identity', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = undefined;
  state.profiles = [bot('default', 'Beta Bot')];

  const slow = deferred();
  let call = 0;
  const client = createGatewayClient({ profiles: [bot('default', 'Beta Bot')] });
  client.request = async (method) => {
    if (method === 'profiles.get_asset') {
      call += 1;
      return slow.promise;
    }
    return { ok: true };
  };
  const service = createProfileManagementService(createDeps(state, {
    client,
    avatarCache: new Map(),
    counters: createCounters(),
  }));

  const first = service.fetchProfiles();
  await flushMicrotasks();
  assert.equal(call, 1, '第一次刷新应已发起头像请求');

  const second = service.fetchProfiles();
  await flushMicrotasks();
  assert.equal(call, 1, '同一 Bot 的并发复核必须合并，不能双开 RPC');

  slow.resolve({ found: true, data: 'OLD-A' });
  await flushMicrotasks();
  assert.equal(state.profiles[0].avatar, AVATAR_A, '迟到结果必须按 gatewayId + name 落到当前列表');
  await Promise.all([first, second]);
});

test('gateway reports no asset with no cache: no phantom avatar and no render churn', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = undefined;
  state.profiles = [bot('default', 'Beta Bot')];

  const counters = createCounters();
  const service = createProfileManagementService(createDeps(state, {
    client: createGatewayClient({
      profiles: [bot('default', 'Beta Bot')],
      onGetAsset: () => ({ found: false }),
    }),
    avatarCache: new Map(),
    counters,
  }));

  await service.fetchProfiles();
  await flushMicrotasks();

  assert.equal(state.profiles[0].avatar, undefined, '无缓存且网关无资产时不得写入空头像');
  assert.equal(counters.render, 1, '无变化不得额外 render');
  assert.equal(counters.persistAvatars, 0, '无变化不得写头像缓存');
});

test('refreshAvatars without a gateway id resolves the active gateway and name cache', async () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = 'gw-a';
  state.profiles = [{ name: 'solo' }];
  state.sessions = [{ id: 's1', title: 'Solo', botName: 'solo', gatewayId: 'gw-a', botAvatar: '' }];

  const avatarCache = new Map([['gw-a:solo', AVATAR_A]]);
  const calls = [];
  const counters = createCounters();
  const client = createGatewayClient({
    onGetAsset: () => ({ found: true, data: 'NEW-B' }),
    assetCalls: calls,
  });
  const service = createProfileManagementService(createDeps(state, {
    client,
    getClientForGateway: () => client,
    avatarCache,
    counters,
  }));

  await service.refreshAvatars('gw-missing');
  assert.deepEqual(calls, [], '未知网关不得发起请求');
  assert.equal(counters.render, 0, '未知网关不得 render');

  await service.refreshAvatars();
  await flushMicrotasks();

  assert.deepEqual(calls, ['solo'], '无 gatewayId 时按 activeGatewayId 复核');
  assert.equal(state.profiles[0].avatar, AVATAR_B, '新头像必须落到无作用域的 Profile');
  assert.equal(state.sessions[0].botAvatar, AVATAR_B, '作用域会话行也必须回填同一头像');
  assert.equal(avatarCache.get('gw-a:solo'), AVATAR_B, '缓存必须按网关作用域更新');
});

test('单启用的新网关（gatewayCount=1）不得借用无前缀 default 头像也不得反写回作用域键', async () => {
  const relayGw = 'relay_UsVpcDebug';
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = relayGw;
  state.profiles = [{ name: 'default', displayName: 'Default', gatewayId: relayGw }];

  const avatarCache = new Map([
    ['default', AVATAR_A],
    ['gw-other:default', AVATAR_A],
  ]);
  const counters = createCounters();
  const client = createGatewayClient({
    profiles: [{ name: 'default', displayName: 'Default', gatewayId: relayGw }],
    onGetAsset: () => ({ found: false }),
  });
  const resolveAvatar = createAgentAvatarResolver({
    state,
    avatarCache,
    persistAvatarCache: () => { counters.persistAvatars += 1; },
  });
  assert.equal(resolveAvatar('default', relayGw), '', '带 gatewayId 时不得从无前缀 default 借头像');
  assert.equal(resolveAvatar('default'), '', 'activeGatewayId 指向新网关时不得回退无前缀 default');

  const service = createProfileManagementService(createDeps(state, {
    client,
    getClientForGateway: () => client,
    avatarCache,
    counters,
  }));
  await service.fetchProfiles();
  await flushMicrotasks();

  assert.equal(state.profiles[0].avatar, undefined, '无资产的新网关 default 不得显示旧网关头像');
  assert.equal(avatarCache.has(`${relayGw}:default`), false, '不得把借来的旧头像复制写入新网关作用域键');

  await service.refreshAvatars(relayGw);
  await flushMicrotasks();
  assert.equal(state.profiles[0].avatar, undefined);
  assert.equal(avatarCache.has(`${relayGw}:default`), false);
});

test('resolveProfileAvatarFromState 拒绝读取属于另一网关的 settingsProfiles 头像', () => {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 1;
  state.activeGatewayId = 'relay_UsVpcDebug';
  state.settingsGatewayId = 'gw-other';
  state.settingsProfiles = {
    status: 'ready',
    data: [{ name: 'default', displayName: 'Other Default', avatar: AVATAR_A, isDefault: true, hasAvatar: true }],
  };
  const cache = new Map([['gw-other:default', AVATAR_A]]);
  assert.equal(resolveProfileAvatarFromState(state, cache, 'default', 'relay_UsVpcDebug'), undefined);

  state.settingsGatewayId = 'relay_UsVpcDebug';
  assert.equal(resolveProfileAvatarFromState(state, cache, 'default', 'relay_UsVpcDebug'), AVATAR_A);
});
