/**
 * 数字员工与 Profile 管理服务（Profile Management Service · D12）纯逻辑单测
 * (packages/desktop/__tests__/unit/profileManagementService.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { syncBotProfiles } from '@hermes-flux/core';
import { createProfileManagementService } from '../../dist/renderer/services/profileManagementService.mjs';
import { extractWarmMessageSummary } from '../../dist/renderer/services/botWarmHistoryHelper.mjs';

function createMockProfileDeps(overrides = {}) {
  let renderCount = 0;
  let generation = 1;
  let disarmCount = 0;
  const unreadBotNames = new Set();
  const sessionMessagesCache = new Map();
  const botForeverChatCache = new Map();
  const profileAvatarCache = new Map();

  const state = {
    profileName: 'default',
    profiles: [],
    profilesPhase: 'loading',
    activeSessionId: 'sess-1',
    activeLiveSessionId: 'sess-1',
    activeFocus: { type: 'session', sessionId: 'sess-1' },
    sessions: [
      { id: 'sess-1', botName: 'bot-1', botDisplayName: 'Old Display Name' },
    ],
    messages: [
      { id: 'm1', role: 'user', content: 'hello' },
    ],
    messagesPhase: 'ready',
    gatewayConnected: true,
    ...(overrides.state || {}),
  };

  const gatewayClient = overrides.gatewayClient ?? {
    listProfiles: async () => [
      { name: 'bot-1', displayName: 'New Display Name', avatar: 'data:image/avatar1' },
      { name: 'bot-2', displayName: 'Bot Two' },
    ],
    call: async (method, params) => {
      if (method === 'sessions.list') {
        return { sessions: [{ id: 'fc-bot-1', title: 'Forever Chat' }] };
      }
      return null;
    },
    request: async () => null,
    fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
  };

  let selectedSessionId = null;

  return {
    getState: () => state,
    getGatewayClient: () => gatewayClient,
    render: () => { renderCount++; },
    getRenderCount: () => renderCount,
    t: (key, params) => `${key}:${JSON.stringify(params ?? {})}`,
    describeRpcError: (err) => String(err),
    botActivityStore: {
      updateLatestActivity: () => {},
      withActivityMap: (fn) => fn(new Map()),
    },
    unreadBotNames,
    activityTransitionTracker: { clear: () => {} },
    sessionMessagesCache,
    syncProfileLastMessages: () => {},
    applyColdStartFocus: async () => {},
    cancelColdStartFocus: () => {},
    fetchSessions: async () => {},
    fetchModelOptions: async () => {},
    selectSession: async (id) => { selectedSessionId = id; },
    getSelectedSessionId: () => selectedSessionId,
    openGroupRoom: async () => {},
    restoreComposerFocus: () => {},
    disarmRollbackOnLeave: () => { disarmCount++; },
    getDisarmCount: () => disarmCount,
    persistAgentsToCache: () => {},
    persistAvatarCache: () => {},
    profileAvatarCache,
    botForeverChatCache,
    nextLoadMessagesGeneration: () => ++generation,
    getCurrentLoadMessagesGeneration: () => generation,
    logSession: () => {},
  };
}

test('profileManagementService: fetchProfiles fetches profiles and syncs session botDisplayNames', async () => {
  const deps = createMockProfileDeps();
  const service = createProfileManagementService(deps);

  await service.fetchProfiles();

  const state = deps.getState();
  assert.equal(state.profiles.length, 2);
  assert.equal(state.profilesPhase, 'ready');
  assert.equal(state.sessions[0].botDisplayName, 'New Display Name');
  assert.equal(deps.getRenderCount() > 0, true);
});

test('profileManagementService: openBotChat hits 0ms instant cache when foreverChatCache exists', async () => {
  const deps = createMockProfileDeps();
  deps.botForeverChatCache.set('bot-1', 'cached-forever-id');
  const service = createProfileManagementService(deps);

  await service.openBotChat('bot-1');

  const state = deps.getState();
  assert.equal(state.profileName, 'bot-1');
  assert.equal(state.activeFocus.type, 'bot');
  assert.equal(state.activeFocus.botName, 'bot-1');
  assert.equal(deps.getSelectedSessionId(), 'cached-forever-id');
  assert.equal(deps.getDisarmCount(), 1);
});

test('profileManagementService: openBotChat captures stream anchor when injected', async () => {
  let captured = 0;
  const deps = createMockProfileDeps();
  deps.captureStreamAnchor = () => { captured++; };
  deps.botForeverChatCache.set('bot-1', 'cached-forever-id');
  const service = createProfileManagementService(deps);

  await service.openBotChat('bot-1');
  assert.equal(captured, 1, '切入数字员工前必须调用 captureStreamAnchor 捕获前序视口');
});

test('profileManagementService: switchProfile updates profileName and invokes fetchSessions', async () => {
  const deps = createMockProfileDeps();
  const service = createProfileManagementService(deps);

  await service.switchProfile('bot-2');

  assert.equal(deps.getState().profileName, 'bot-2');
  assert.equal(deps.getRenderCount() > 0, true);
});

test('profileManagementService: 过期代际的 getAsset 迟到响应不得污染最新 profiles 与头像缓存', async () => {
  let resolveStaleAsset;
  const stalePromise = new Promise((resolve) => {
    resolveStaleAsset = resolve;
  });
  let persistAvatarCount = 0;
  let fetchCount = 0;

  const deps = createMockProfileDeps({
    state: {
      profiles: [],
      sessions: [{ id: 'sess-1', botName: 'bot-1', botDisplayName: 'Old', botAvatar: undefined }],
    },
    gatewayClient: {
      listProfiles: async () => {
        fetchCount += 1;
        if (fetchCount === 1) return [{ name: 'bot-1', displayName: 'Bot One' }];
        return [{ name: 'bot-2', displayName: 'Bot Two' }];
      },
      call: async () => ({ sessions: [] }),
      request: async (method, params) => {
        if (method === 'profiles.get_asset' && params?.name === 'bot-1') {
          return { found: true, data: await stalePromise };
        }
        if (method === 'profiles.get_asset' && params?.name === 'bot-2') {
          return { found: false, data: '' };
        }
        return null;
      },
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    },
  });
  deps.persistAvatarCache = () => {
    persistAvatarCount += 1;
  };

  const service = createProfileManagementService(deps);
  const firstFetch = service.fetchProfiles();
  await new Promise((r) => setTimeout(r, 10));

  // 第二代拉取先完成（无 bot-1，且此时 bot-1 的 getAsset 仍在途）
  await service.fetchProfiles();
  assert.equal(deps.getState().profiles.map((p) => p.name).join(','), 'bot-2');

  // 现在让第一代迟到的 getAsset 返回头像；必须被 generation !== profileFetchGeneration 丢弃
  resolveStaleAsset('STALE_AVATAR_BASE64');
  await firstFetch;

  assert.equal(deps.profileAvatarCache.size, 0, '迟到 getAsset 不得污染头像缓存');
  assert.equal(deps.getState().sessions[0].botAvatar, undefined, '迟到 getAsset 不得篡改会话头像');
  assert.equal(persistAvatarCount, 0, '迟到 getAsset 不得触发缓存写盘');
});

test('profileManagementService: openBotChat rekeyScope 与异常回滚恢复 activeFocus/activeSessionId', async () => {
  const rekeys = [];
  const focusChanges = [];
  const deps = createMockProfileDeps({
    state: {
      activeGatewayId: 'gw-1',
      activeFocus: { type: 'session', sessionId: 'sess-orig', gatewayId: 'gw-1' },
      activeSessionId: 'sess-orig',
      profiles: [{ name: 'bot-new', displayName: 'New Bot', gatewayId: 'gw-1' }],
    },
    gatewayClient: {
      listProfiles: async () => [],
      call: async (method) => {
        if (method === 'session.list') {
          return { sessions: [{ id: 'fc-bot-1', title: 'Bot Chat', hidden: true, created_at: 1000 }] };
        }
        return {};
      },
      request: async (method) => {
        if (method === 'session.list') {
          return { sessions: [{ id: 'fc-bot-1', title: 'Bot Chat', hidden: true, created_at: 1000 }] };
        }
        return null;
      },
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    },
  });
  deps.onActiveFocusChanged = () => focusChanges.push(deps.getState().activeSessionId);
  deps.onRekeyConversationScope = (fromKey, toKey) => rekeys.push([fromKey, toKey]);
  const service = createProfileManagementService(deps);

  await service.openBotChat('bot-new', 'gw-1');
  assert.deepEqual(rekeys, [['gw-1::bot:bot-new', 'gw-1::session:fc-bot-1']]);
  assert.equal(focusChanges.length >= 1, true);

  // session.list 抛出异常时进入 catch 回滚原 activeFocus / activeSessionId（bot 无缓存路径）
  const rollbackFocus = [];
  const emptyDeps = createMockProfileDeps({
    state: {
      activeGatewayId: 'gw-1',
      activeFocus: { type: 'bot', botName: 'bot-prev', gatewayId: 'gw-1' },
      activeSessionId: 'prev-bot-sid',
      profiles: [{ name: 'bot-empty', displayName: 'Empty', gatewayId: 'gw-1' }],
    },
    gatewayClient: {
      listProfiles: async () => [],
      call: async () => ({ sessions: [] }),
      request: async (method) => {
        if (method === 'session.list') throw new Error('rpc failed');
        return null;
      },
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    },
  });
  emptyDeps.onActiveFocusChanged = () => rollbackFocus.push({ ...emptyDeps.getState().activeFocus });
  const emptySvc = createProfileManagementService(emptyDeps);
  await emptySvc.openBotChat('bot-empty', 'gw-1');
  assert.deepEqual(emptyDeps.getState().activeFocus, { type: 'bot', botName: 'bot-prev', gatewayId: 'gw-1' });
  assert.equal(emptyDeps.getState().activeSessionId, 'prev-bot-sid');
  assert.equal(rollbackFocus.length >= 2, true);
});

test('profileManagementService: 多网关下冷启动无显式 gatewayId 时 openBotChat 从 gatewayHealthSummary.slots[0] 补全归属网关', async () => {
  const selectedCalls = [];
  const deps = createMockProfileDeps({
    state: {
      gatewayCount: 2,
      activeGatewayId: '',
      gatewayHealthSummary: { slots: [{ gatewayId: '__default__', connected: true }, { gatewayId: 'gw-2', connected: true }] },
      profiles: [{ name: 'newmediaboy', displayName: 'NewMedia' }],
      activeFocus: { type: 'session', sessionId: 'init' },
      activeSessionId: 'init',
    },
  });
  deps.botForeverChatCache.set('__default__:newmediaboy', 'fc-nmb-1');
  deps.selectSession = async (id, opts) => {
    selectedCalls.push({ id, gatewayId: opts?.gatewayId });
  };
  const service = createProfileManagementService(deps);

  await service.openBotChat('newmediaboy');

  assert.equal(deps.getState().activeGatewayId, '__default__');
  assert.deepEqual(deps.getState().activeFocus, { type: 'bot', botName: 'newmediaboy', gatewayId: '__default__' });
  assert.deepEqual(selectedCalls, [{ id: 'fc-nmb-1', gatewayId: '__default__' }]);
});

test('profileManagementService: warmBotForeverChats 优先使用 canonical_session.resolved_id 并自愈被污染的活动缓存', async () => {
  const actMap = new Map([
    ['default', { lastMessage: '先纠正一个判断：普通会话污染文案', timestamp: 1796313139778 }],
  ]);
  const updatedCalls = [];
  const fetchedSessionIds = [];
  const deps = createMockProfileDeps({
    gatewayClient: {
      listProfiles: async () => [],
      call: async () => ({ sessions: [] }),
      request: async (method, params) => {
        if (method === 'session.list' && params?.profile === 'bot-missing') {
          return { sessions: [{ id: '', title: 'Bot Chat' }] };
        }
        throw new Error('不应回退调用 session.list');
      },
      fetchSessionMessages: async (sid) => {
        fetchedSessionIds.push(sid);
        return {
          status: 'success',
          messages: [{ id: 1, role: 'assistant', content: 'OK', created_at: 1796135213 }],
        };
      },
    },
  });
  deps.botActivityStore = {
    updateLatestActivity: (botName, text, ts, gw) => {
      updatedCalls.push({ botName, text, ts, gw });
      actMap.set(botName, { lastMessage: text, timestamp: ts });
    },
    withActivityMap: (fn) => fn(actMap),
  };

  const service = createProfileManagementService(deps);
  await service.warmBotForeverChats(
    [
      {
        name: 'default',
        displayName: '大总管',
        last_session: {
          title: '普通会话',
          preview: '先纠正一个判断：普通会话污染文案',
          last_active: 1796313139.778,
        },
        canonical_session: {
          id: '20261011_145658_fd12d2',
          resolved_id: '20261011_145658_fd12d2-tip',
          title: 'Bot Chat',
          preview: 'OK',
          last_active: 1796135199,
        },
      },
    ],
    deps.getGatewayClient(),
  );

  assert.deepEqual(fetchedSessionIds, ['20261011_145658_fd12d2-tip']);
  assert.equal(deps.botForeverChatCache.get('default'), '20261011_145658_fd12d2-tip');
  assert.equal(updatedCalls.length, 1);
  assert.equal(updatedCalls[0].text, 'OK');
  assert.equal(updatedCalls[0].ts, 1796135213000);

  // 覆盖 canonical_session 仅带 id（无 resolved_id）以及无任何 foreverSessionId 时的安全跳过分支
  await service.warmBotForeverChats(
    [
      {
        name: 'bot-id-only',
        displayName: 'IdOnly',
        canonical_session: { id: 'fc-id-only', title: 'Bot Chat', preview: 'hi', last_active: 1796135200 },
      },
      { name: 'bot-missing', displayName: 'Missing' },
    ],
    deps.getGatewayClient(),
  );
  assert.equal(deps.botForeverChatCache.get('bot-id-only'), 'fc-id-only');
  assert.equal(deps.botForeverChatCache.get('bot-missing'), undefined);
});

test('profileManagementService: startAvatarRefresh caps concurrent profiles.get_asset calls at 2', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let completed = 0;
  const fetched = [];
  let resolveAll = () => {};
  const allDone = new Promise((resolve) => {
    resolveAll = resolve;
  });
  const bots = ['b1', 'b2', 'b3', 'b4', 'b5'].map((name) => ({ name, displayName: name }));
  const deps = createMockProfileDeps({
    state: { profiles: bots, sessions: [] },
    gatewayClient: {
      listProfiles: async () => bots,
      call: async () => ({ sessions: [] }),
      request: async (method, params) => {
        if (method === 'profiles.get_asset') {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          fetched.push(params.name);
          await Promise.resolve();
          await Promise.resolve();
          inFlight -= 1;
          completed += 1;
          if (completed === 5) resolveAll();
          return { data: 'YWJj' };
        }
        return null;
      },
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    },
  });

  const service = createProfileManagementService(deps);
  await service.fetchProfiles();
  await allDone;

  assert.equal(fetched.length, 5);
  assert.equal(maxInFlight <= 2, true, `expected <=2 concurrent avatar fetches, got ${maxInFlight}`);
});

test('profileManagementService: fetchProfiles aligns default profileName to gateway.ready skinProfile', async () => {
  const deps = createMockProfileDeps({
    state: { profileName: 'default', profiles: [], sessions: [] },
    gatewayClient: {
      getGatewayReadyState: () => ({
        replayEpoch: 'ep-1',
        sessionAuthority: true,
        heartbeat: true,
        changeEvents: true,
        skinProfile: 'e2e-local',
      }),
      listProfiles: async () => [
        { name: 'e2e-local', displayName: 'e2e-local' },
        { name: 'default', displayName: 'default', isDefault: true },
      ],
      call: async () => ({ sessions: [] }),
      request: async () => null,
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    },
  });

  const service = createProfileManagementService(deps);
  await service.fetchProfiles();

  assert.equal(deps.getState().profileName, 'e2e-local');
});

test('profileManagementService: multi-gateway offline gw1:default is never poisoned by online gw2:default, heals pre-poisoned cache, and filters internal_notification', async () => {
  const T_REAL_1128 = Date.UTC(2026, 10, 28, 12, 0, 0);
  const T_GW1_REAL = Date.UTC(2026, 11, 20, 8, 0, 0);
  const T_CRON_0903 = Date.UTC(2026, 11, 26, 1, 3, 0);
  const gw1Calls = [];
  const gw2Calls = [];
  const selectedCalls = [];
  const actMap = new Map();
  const botForeverChatCache = new Map();
  let gw1Online = false;

  const gw1Client = {
    listProfiles: async () => [
      {
        name: 'default',
        displayName: '大总管',
        gatewayId: 'gw1',
        canonical_session: { id: 'S_GW1', resolved_id: 'S_GW1', title: 'Bot Chat', preview: '大总管真实对话', last_active: T_GW1_REAL / 1000, message_count: 12 },
      },
    ],
    request: async (m, params) => {
      gw1Calls.push({ m, params });
      return m === 'session.list' ? { sessions: [{ id: 'S_GW1', title: 'Bot Chat' }] } : null;
    },
    fetchSessionMessages: async (sid, opts) => {
      gw1Calls.push({ sid, opts });
      return {
        status: 'success',
        messages: [{ role: 'assistant', display_kind: 'user', content: '大总管真实对话', created_at: T_GW1_REAL / 1000 }],
      };
    },
  };
  const gw2Client = {
    listProfiles: async () => [
      {
        name: 'default',
        displayName: '纯牛马',
        gatewayId: 'gw2',
        canonical_session: { id: 'S_FN2', resolved_id: 'S_FN2', title: 'Bot Chat', preview: '一、本期新增（与我们直接相关）', last_active: T_CRON_0903 / 1000, message_count: 20 },
      },
    ],
    request: async (m, params) => {
      gw2Calls.push({ m, params });
      return m === 'session.list' ? { sessions: [{ id: 'S_FN2', title: 'Bot Chat' }] } : null;
    },
    fetchSessionMessages: async (sid, opts) => {
      gw2Calls.push({ sid, opts });
      // Chronological oldest-to-newest (matching Hermes GET /api/sessions/:id/messages?order=latest)
      return {
        status: 'success',
        messages: [
          { role: 'user', display_kind: 'user', content: '很早的消息', created_at: (T_REAL_1128 - 10_000) / 1000 },
          { role: 'assistant', display_kind: 'user', parts: [{ type: 'text', text: '已生成并校验：120×80' }], created_at: T_REAL_1128 / 1000 },
          { role: 'tool', content: 'tool noise', created_at: (T_REAL_1128 + 1_000) / 1000 },
          { role: 'user', display_kind: 'compaction', content: 'compacted summary', created_at: (T_REAL_1128 + 2_000) / 1000 },
          { role: 'user', display_kind: 'internal_notification', content: '一、本期新增（与我们直接相关）', created_at: T_CRON_0903 / 1000 },
        ],
      };
    },
  };

  const state = {
    gatewayCount: 2,
    gatewayConnected: true,
    activeGatewayId: 'gw2',
    profileName: 'default',
    activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw2' },
    activeSessionId: '',
    activeLiveSessionId: '',
    messages: [],
    profilesPhase: 'loading',
    sessions: [],
    profiles: [
      { name: 'default', displayName: '大总管', gatewayId: 'gw1', gatewayOffline: true },
      { name: 'default', displayName: '纯牛马', gatewayId: 'gw2', gatewayOffline: false },
    ],
  };

  const deps = createMockProfileDeps({
    state,
    gatewayClient: gw2Client,
  });
  deps.botForeverChatCache = botForeverChatCache;
  deps.getClientForGateway = (gw) => (gw === 'gw1' ? (gw1Online ? gw1Client : null) : gw === 'gw2' ? gw2Client : null);
  deps.getConnectedGatewayClients = () =>
    gw1Online
      ? [
          { gatewayId: 'gw1', client: gw1Client },
          { gatewayId: 'gw2', client: gw2Client },
        ]
      : [{ gatewayId: 'gw2', client: gw2Client }];
  deps.setSlotProfiles = (gw, list) => {
    const s = deps.getState();
    s.profiles = s.profiles.filter((p) => p.gatewayId !== gw).concat(list.map((p) => ({ ...p, gatewayId: gw, gatewayOffline: false })));
  };
  deps.selectSession = async (sid, opts) => {
    selectedCalls.push({ sid, opts });
  };
  deps.botActivityStore = {
    updateLatestActivity: (botName, text, ts, gw, options) => {
      const k = gw ? `${gw}:${botName.toLowerCase()}` : botName;
      actMap.set(k, {
        lastMessage: text,
        timestamp: ts,
        ...(options?.verifiedCanonicalTs !== undefined ? { verifiedCanonicalTs: options.verifiedCanonicalTs } : {}),
      });
    },
    clearActivity: (botName, gw) => {
      const k = gw ? `${gw}:${botName.toLowerCase()}` : botName;
      return actMap.delete(k);
    },
    withActivityMap: (fn) => fn(actMap),
  };

  const service = createProfileManagementService(deps);
  // Stage 1: gw1 offline, gw2 online
  await service.fetchProfiles();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(botForeverChatCache.has('gw1:default'), false, 'offline gw1:default must NOT be cached from gw2');
  assert.equal(actMap.has('gw1:default'), false, 'offline gw1:default must NOT be poisoned with gw2 activity');
  assert.equal(botForeverChatCache.get('gw2:default'), 'S_FN2');
  assert.equal(actMap.get('gw2:default')?.lastMessage, '已生成并校验：120×80', 'must pick latest real user message via reverse scan + parts[]');
  assert.equal(actMap.get('gw2:default')?.timestamp, T_REAL_1128);
  assert.equal(actMap.get('gw2:default')?.verifiedCanonicalTs, T_CRON_0903);
  assert.equal(gw2Calls.some((c) => c.sid === 'S_GW1'), false);

  // Stage 2: simulate pre-existing poisoned cache from old version, then gw1 comes online
  botForeverChatCache.set('gw1:default', 'S_FN2');
  actMap.set('gw1:default', { lastMessage: '一、本期新增（与我们直接相关）', timestamp: T_CRON_0903 });
  gw1Online = true;
  deps.setSlotProfiles('gw1', await gw1Client.listProfiles());
  await service.warmGatewayForeverChats('gw1'); // explicit secondary-slot warmup
  assert.equal(botForeverChatCache.get('gw1:default'), 'S_GW1', 'authoritative canonical_session must heal poisoned cache');
  assert.equal(actMap.get('gw1:default')?.lastMessage, '大总管真实对话');
  assert.equal(actMap.get('gw1:default')?.timestamp, T_GW1_REAL);

  // Also ensure openBotChat heals stale cache even if called directly before warm completes
  botForeverChatCache.set('gw1:default', 'S_FN2');
  await service.openBotChat('default', 'gw1');
  assert.equal(botForeverChatCache.get('gw1:default'), 'S_GW1');
  assert.deepEqual(selectedCalls[0], {
    sid: 'S_GW1',
    opts: { preserveFocus: true, botName: 'default', gatewayId: 'gw1' },
  });
});

test('profileManagementService: openBotChat never borrows another gateway matchedProfile & warmBotForeverChats clears poisoned all-notification chat & preserves legacy single-gw fallback', async () => {
  const T_CRON_0903 = Date.UTC(2026, 11, 26, 1, 3, 0);
  const selected = [];
  const actMap = new Map([
    ['gw1:default', { lastMessage: '一、本期新增（与我们直接相关）', timestamp: T_CRON_0903 }],
  ]);
  const state = {
    gatewayCount: 2,
    gatewayConnected: true,
    activeGatewayId: 'gw2',
    profileName: 'default',
    activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw2' },
    activeSessionId: '',
    activeLiveSessionId: '',
    messages: [],
    profilesPhase: 'ready',
    sessions: [],
    profiles: [
      {
        name: 'default',
        displayName: '纯牛马',
        gatewayId: 'gw2',
        canonical_session: { id: 'S_FN2', title: 'Bot Chat', preview: 'fn2', last_active: T_CRON_0903 / 1000 },
      },
    ],
  };

  // 1. openBotChat('default', 'gw1') when gw1 is missing from state.profiles must NOT borrow gw2's S_FN2
  const deps = createMockProfileDeps({
    state,
  });
  deps.botForeverChatCache = new Map([['gw1:default', 'S_OLD_LOCAL']]);
  deps.getClientForGateway = () => null;
  deps.selectSession = async (sid, opts) => selected.push({ sid, opts });
  let clearedKey = null;
  deps.botActivityStore = {
    updateLatestActivity: (botName, text, ts, gw, options) => {
      const k = gw ? `${gw}:${botName.toLowerCase()}` : botName;
      actMap.set(k, {
        lastMessage: text,
        timestamp: ts,
        ...(options?.verifiedCanonicalTs !== undefined ? { verifiedCanonicalTs: options.verifiedCanonicalTs } : {}),
      });
    },
    clearActivity: (botName, gw) => {
      clearedKey = `${gw}:${botName}`;
      return actMap.delete(`${gw}:${botName.toLowerCase()}`);
    },
    withActivityMap: (fn) => fn(actMap),
  };
  const svc = createProfileManagementService(deps);
  await svc.openBotChat('default', 'gw1');
  assert.equal(selected[0]?.sid, 'S_OLD_LOCAL', 'must NOT borrow gw2 canonical_session S_FN2');

  // 2. All-notification Forever Chat clears poisoned botActivityStore record and persists empty watermark
  const allNoticeClient = {
    fetchSessionMessages: async () => ({
      status: 'success',
      messages: [
        { role: 'user', display_kind: 'internal_notification', content: '一、本期新增（与我们直接相关）', created_at: T_CRON_0903 / 1000 },
      ],
    }),
  };
  deps.getClientForGateway = (gw) => (gw === 'gw1' ? allNoticeClient : null);
  const emptyNoticeProfile = {
    name: 'default',
    displayName: '大总管',
    description: '总控助手',
    gatewayId: 'gw1',
    canonical_session: { id: 'S_GW1_EMPTY', title: 'Bot Chat', preview: '一、本期新增（与我们直接相关）', last_active: T_CRON_0903 / 1000 },
  };
  await svc.warmBotForeverChats([emptyNoticeProfile], allNoticeClient);
  assert.equal(clearedKey, 'gw1:default');
  assert.deepEqual(actMap.get('gw1:default'), {
    lastMessage: '',
    timestamp: 0,
    verifiedCanonicalTs: T_CRON_0903,
  });
  const syncedAfterClear = syncBotProfiles({
    profiles: [emptyNoticeProfile],
    activityMap: actMap,
    foreverChatCache: new Map([['gw1:default', 'S_GW1_EMPTY']]),
    sessionMessagesCache: new Map(),
    formatTime: (ts) => `t:${ts}`,
  });
  assert.equal(syncedAfterClear[0].lastMessage, '总控助手');
  assert.equal(syncedAfterClear[0].timestamp, 0);
  assert.equal(syncedAfterClear[0].lastTime, '');

  // 3. Old-behavior guard: single-gateway profile without gatewayId still uses fallbackClient
  const legacyFetched = [];
  const legacyCache = new Map();
  const legacyDeps = createMockProfileDeps({
    state: { ...state, gatewayCount: 1, activeGatewayId: undefined },
    gatewayClient: {
      fetchSessionMessages: async (sid) => {
        legacyFetched.push(sid);
        return { status: 'success', messages: [{ role: 'assistant', content: 'legacy ok', created_at: 1700000000 }] };
      },
    },
  });
  legacyDeps.botForeverChatCache = legacyCache;
  legacyDeps.getClientForGateway = () => null;
  const legacySvc = createProfileManagementService(legacyDeps);
  await legacySvc.warmBotForeverChats(
    [{ name: 'solo', displayName: 'Solo', canonical_session: { id: 'fc-solo', title: 'Bot Chat' } }],
    legacyDeps.getGatewayClient(),
  );
  assert.deepEqual(legacyFetched, ['fc-solo']);
  assert.equal(legacyCache.get('solo'), 'fc-solo');
});

test('profileManagementService: live newer local activity is NOT rewound when staleCachedId is false', async () => {
  const T_OLDER = Date.UTC(2026, 10, 28, 12, 0, 0);
  const T_CANON = T_OLDER + 5_000;
  const T_LIVE_NEWER = T_CANON + 30_000;
  const actMap = new Map([
    ['gw2:default', { lastMessage: '实时刚发出的新消息', timestamp: T_LIVE_NEWER }],
  ]);
  const client = {
    fetchSessionMessages: async () => ({
      status: 'success',
      messages: [
        { role: 'assistant', content: '较旧的历史消息', created_at: T_OLDER / 1000 },
      ],
    }),
  };
  const deps = createMockProfileDeps({
    state: {
      gatewayCount: 2,
      gatewayConnected: true,
      activeGatewayId: 'gw2',
      profileName: 'default',
      activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw2' },
      activeSessionId: '',
      activeLiveSessionId: '',
      messages: [],
      profilesPhase: 'ready',
      sessions: [],
      profiles: [],
    },
    gatewayClient: client,
  });
  deps.botForeverChatCache = new Map([['gw2:default', 'S_FN2']]);
  deps.getClientForGateway = (gw) => (gw === 'gw2' ? client : null);
  deps.botActivityStore = {
    updateLatestActivity: (botName, text, ts, gw) => {
      actMap.set(`${gw}:${botName.toLowerCase()}`, { lastMessage: text, timestamp: ts });
    },
    clearActivity: (botName, gw) => actMap.delete(`${gw}:${botName.toLowerCase()}`),
    withActivityMap: (fn) => fn(actMap),
  };

  const svc = createProfileManagementService(deps);
  await svc.warmBotForeverChats(
    [
      {
        name: 'default',
        displayName: '纯牛马',
        gatewayId: 'gw2',
        canonical_session: { id: 'S_FN2', title: 'Bot Chat', preview: 'older', last_active: T_CANON / 1000 },
      },
    ],
    client,
  );
  assert.equal(actMap.get('gw2:default')?.lastMessage, '实时刚发出的新消息');
  assert.equal(actMap.get('gw2:default')?.timestamp, T_LIVE_NEWER);
});

test('extractWarmMessageSummary & 30-row all-notice clear: filters system role, future-skewed timestamps, and created_at: 0 fallback', async () => {
  const T_VALID = Date.UTC(2026, 10, 28, 12, 0, 0);
  const T_FUTURE_SKEW = Date.now() + 72 * 60 * 60 * 1000;
  const summary = extractWarmMessageSummary([
    { role: 'user', content: '有效历史', created_at: 0, timestamp: T_VALID / 1000 },
    { role: 'system', content: '系统提示词', created_at: (T_VALID + 1000) / 1000 },
    { role: 'assistant', content: '超前时钟消息', created_at: T_FUTURE_SKEW / 1000 },
    { role: 'user', display_kind: 'internal_notification', content: '定时通知', created_at: (T_VALID + 5000) / 1000 },
  ]);
  assert.equal(summary.latestVisible?.preview, '有效历史');
  assert.equal(summary.latestVisible?.timestamp, T_VALID);
  assert.equal(summary.nonUserPreviews.has('系统提示词'), true);
  assert.equal(summary.nonUserPreviews.has('定时通知'), true);
  assert.equal(summary.maxRawTs, T_VALID + 5000, 'future-skewed timestamp >24h must be ignored');

  // 30-row (full WARM_FETCH_LIMIT) all-notice response still clears poisoned record via isPoisonedByNonUserRow
  const T_NOTICE = Date.UTC(2026, 11, 26, 1, 3, 0);
  const thirtyNotices = Array.from({ length: 30 }, (_, idx) => ({
    role: 'user',
    display_kind: 'internal_notification',
    content: idx === 29 ? '第30条通知' : `通知-${idx}`,
    created_at: (T_NOTICE + idx * 1000) / 1000,
  }));
  const actMap = new Map([['gw1:default', { lastMessage: '第30条通知', timestamp: T_NOTICE + 29_000 }]]);
  const client = {
    fetchSessionMessages: async () => ({ status: 'success', messages: thirtyNotices }),
  };
  const deps = createMockProfileDeps({
    state: {
      gatewayCount: 2,
      gatewayConnected: true,
      activeGatewayId: 'gw1',
      profileName: 'default',
      activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw1' },
      activeSessionId: '',
      activeLiveSessionId: '',
      messages: [],
      profilesPhase: 'ready',
      sessions: [],
      profiles: [],
    },
    gatewayClient: client,
  });
  deps.botForeverChatCache = new Map();
  deps.getClientForGateway = (gw) => (gw === 'gw1' ? client : null);
  let cleared = false;
  deps.botActivityStore = {
    updateLatestActivity: (botName, text, ts, gw, options) => {
      actMap.set(`${gw}:${botName.toLowerCase()}`, {
        lastMessage: text,
        timestamp: ts,
        ...(options?.verifiedCanonicalTs !== undefined ? { verifiedCanonicalTs: options.verifiedCanonicalTs } : {}),
      });
    },
    clearActivity: (botName, gw) => {
      cleared = true;
      return actMap.delete(`${gw}:${botName.toLowerCase()}`);
    },
    withActivityMap: (fn) => fn(actMap),
  };
  const svc = createProfileManagementService(deps);
  await svc.warmBotForeverChats(
    [
      {
        name: 'default',
        displayName: '大总管',
        gatewayId: 'gw1',
        canonical_session: { id: 'S_GW1_30', title: 'Bot Chat', preview: '第30条通知', last_active: (T_NOTICE + 29_000) / 1000 },
      },
    ],
    client,
  );
  assert.equal(cleared, true);
  assert.deepEqual(actMap.get('gw1:default'), {
    lastMessage: '',
    timestamp: 0,
    verifiedCanonicalTs: T_NOTICE + 29_000,
  });

  // Cover remaining extractWarmMessageSummary branches: null row, display_content, text, array content, thought, tool/compaction, blank text
  const richSummary = extractWarmMessageSummary([
    null,
    { role: 'user', text: '纯 text 字段', created_at: T_VALID / 1000 },
    { role: 'assistant', content: [{ type: 'text', text: '数组 content' }], display_content: '展示覆写', created_at: (T_VALID + 100) / 1000 },
    { role: 'assistant', content: '', thinking: '思考片段', created_at: (T_VALID + 200) / 1000 },
    { role: 'tool', content: '工具输出', created_at: (T_VALID + 300) / 1000 },
    { role: 'assistant', row_kind: 'compaction', content: '压缩摘要', created_at: (T_VALID + 400) / 1000 },
    { role: 'user', content: '   ', created_at: (T_VALID + 500) / 1000 },
  ]);
  assert.equal(richSummary.latestVisible?.preview, '思考片段');
  assert.equal(richSummary.nonUserPreviews.has('工具输出'), true);
  assert.equal(richSummary.nonUserPreviews.has('压缩摘要'), true);

  // Cover warmGatewayForeverChats early-return guards (empty gwId, offline client, empty matching profiles)
  await svc.warmGatewayForeverChats('');
  deps.getClientForGateway = () => null;
  await svc.warmGatewayForeverChats('gw-offline');
  deps.getClientForGateway = () => client;
  await svc.warmGatewayForeverChats('gw-empty-profiles');
});
