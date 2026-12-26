/**
 * 多网关列表 BOT 行「最近对话 + 右侧时间」稳定性回归
 * (packages/desktop/__tests__/unit/bot-row-activity-stability.test.mjs)
 *
 * 【设计意图 (Why)】
 *   分组/移动端 BOT 行的副标题与右侧时间来自 Bot 主工位派生字段
 *   （lastMessage / lastTime / timestamp）。多网关运行时在窗口聚焦、重连、
 *   休眠唤醒等异步刷新中会用聚合快照整体替换 state.profiles；网关原始载荷只带
 *   last_session。若直接替换，行内时间消失、副标题退回人设描述；若只沿用上一轮，
 *   网关侧的新活动又永远进不来。协调器必须走活动投影而不是字段拷贝。
 *
 * 【约束与规则 (Rules)】
 *   1. 断言只落在用户可观察的派生结果（行副标题、时间、profile 显示字段）；
 *   2. 首次接入即带历史、或网关带来更新活动时，摘要与时间必须一起推进到 UI；
 *   3. 空闲刷新不回退，且普通旁聊会话绝不能充当 BOT 行的来源；
 *   4. 同名 Bot 必须按 gatewayId + name 身份各自保留，禁止互相串台；
 *   5. 无历史对话的 Bot 不得凭空获得时间。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMultiGatewayCoordinator } from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';
import { persistAgentsToCache } from '../../dist/renderer/cache/desktopCacheBridge.mjs';
import { aggregateMultiGatewaySnapshots, applyBotActivity, projectProfileActivity, syncActiveSessionToBot, syncBotProfiles } from '@hermes-flux/core';
import { profilesDiffer } from '../../dist/renderer/profileRefresh.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { buildGroupedLeftRailModel, formatLeftRailTime } from '@hermes-flux/ui';

const NOW = 1_760_000_000_000;

function createStubRuntime(view) {
  return {
    getSlot: () => undefined,
    getClient: () => null,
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
    buildAggregatedView: () => view,
  };
}

/**
 * 复刻生产 `createMultiGatewayRuntime` 的槽位存储与 `onSlicesUpdated` 回调，
 * 与 bot-avatar-slot-connect-wiring 使用同一套生产夹具。
 * `setSlotSlice` 写入槽位后立即触发组合根的 `onSlicesUpdated`（生产里即 syncPoolToState），
 * 这样断言覆盖的是 refreshSlotSlices → setSlotSlice → onSlicesUpdated → syncPoolToState 全链路。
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
    setSlotSlice(gatewayId, patch) {
      const current = slices.get(gatewayId) ?? { profiles: [], sessions: [], groups: [] };
      slices.set(gatewayId, { ...current, ...patch });
      onSlicesUpdated();
      return runtime.buildAggregatedView();
    },
    setLocalSlice(gatewayId, slice) {
      slices.set(gatewayId, slice);
    },
  };
  return runtime;
}

function slotGatewayClient(profiles) {
  return {
    async listProfiles() {
      return profiles.map((p) => ({ ...p }));
    },
    async listSessions() {
      return { ok: true, sessions: [] };
    },
    async request() {
      return { ok: true };
    },
  };
}

function createCoordinatorState() {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayCount = 2;
  state.gatewayConnected = true;
  state.activeFocus = { type: 'bot', botName: 'default', gatewayId: 'gw-a' };
  state.activeGatewayId = 'gw-a';
  return state;
}

test('syncPoolToState 替换网关原始 Profile 时必须保留同名 Bot 的最近对话与时间', () => {
  const rawView = {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [
      {
        name: 'default',
        displayName: '中枢助手（新头像）',
        avatar: 'data:image/svg+xml;utf8,<svg/>',
        gatewayId: 'gw-a',
        gatewayLabel: 'Office',
      },
      {
        name: 'default',
        displayName: '中枢助手',
        gatewayId: 'gw-b',
        gatewayLabel: 'Home',
      },
      {
        name: 'fresh-bot',
        displayName: '新接入 Bot',
        gatewayId: 'gw-b',
        gatewayLabel: 'Home',
      },
    ],
    sessions: [],
    groups: [],
  };

  const state = createCoordinatorState();
  state.profiles = [
    {
      name: 'default',
      displayName: '中枢助手',
      gatewayId: 'gw-a',
      gatewayLabel: 'Office',
      lastMessage: 'Office 网最近一次对话',
      lastTime: '10:05',
      timestamp: NOW,
    },
    {
      name: 'default',
      displayName: '中枢助手',
      gatewayId: 'gw-b',
      gatewayLabel: 'Home',
      lastMessage: 'Home 网最近一次对话',
      lastTime: '09:15',
      timestamp: NOW - 3_600_000,
    },
  ];

  const coordinator = createMultiGatewayCoordinator({
    runtime: createStubRuntime(rawView),
    getState: () => state,
    render: () => {},
  });
  coordinator.syncPoolToState();

  const office = state.profiles.find((p) => p.gatewayId === 'gw-a');
  const home = state.profiles.find((p) => p.gatewayId === 'gw-b');
  assert.equal(office?.lastMessage, 'Office 网最近一次对话');
  assert.equal(office?.lastTime, formatLeftRailTime(NOW));
  assert.equal(office?.timestamp, NOW);
  assert.equal(home?.lastMessage, 'Home 网最近一次对话');
  assert.equal(home?.lastTime, formatLeftRailTime(NOW - 3_600_000));
  assert.equal(home?.timestamp, NOW - 3_600_000);

  // 网关新到达的非派生字段仍以原始载荷为准
  assert.equal(office?.displayName, '中枢助手（新头像）');
  assert.ok(office?.avatar?.startsWith('data:image/svg+xml'));

  // 新 Bot 从未有过对话，不得凭空获得时间或副标题
  const fresh = state.profiles.find((p) => p.gatewayId === 'gw-b' && p.name === 'fresh-bot');
  assert.equal(fresh?.lastMessage, undefined);
  assert.equal(fresh?.lastTime, undefined);
  assert.equal(fresh?.timestamp, undefined);
});

test('projectProfileActivity: 摘要与时间分别取最新来源，无历史不伪造时间', () => {
  const formatTime = (ts) => `T${ts}`;
  const project = (incoming, previous) => projectProfileActivity({ incoming, previous, formatTime });

  // 空输入：返回空数组且不复用入参
  const empty = project([], [{ name: 'solo', displayName: 'Solo' }]);
  assert.deepEqual(empty, []);

  // 身份不存在：原对象直接透传
  const stranger = { name: 'stranger', displayName: 'Stranger' };
  assert.equal(project([stranger], [{ name: 'solo', displayName: 'Solo' }])[0], stranger);

  // 无历史：上一轮只有「人设描述」替身，不得当成活动继承，也不得写时间键
  const bare = { name: 'blank', displayName: 'Blank', description: '人设' };
  const barePrior = { name: 'blank', displayName: 'Blank', description: '人设', lastMessage: '人设', lastTime: '', timestamp: 0 };
  const untouched = project([bare], [barePrior])[0];
  assert.equal(untouched, bare);
  assert.equal(untouched.lastTime, undefined);
  assert.ok(!('timestamp' in untouched));

  const priorTs = NOW - 7_200_000;
  const prior = { name: 'solo', displayName: 'Solo', lastMessage: '旧', lastTime: '23:50', timestamp: priorTs };
  const incoming = { name: 'solo', displayName: 'Solo' };

  // 空闲刷新：沿用上一轮投影；相对时间标签必须按时间戳重算，不能沿用冻结的字符串
  const kept = project([incoming], [prior])[0];
  assert.equal(kept.lastMessage, '旧');
  assert.equal(kept.timestamp, priorTs);
  assert.equal(kept.lastTime, `T${priorTs}`);

  // 网关新活动：摘要与时间一起推进
  const newerTs = NOW + 60_000;
  const newer = { ...incoming, canonical_session: { preview: '新', last_active: newerTs } };
  const advanced = project([newer], [prior])[0];
  assert.equal(advanced.lastMessage, '新');
  assert.equal(advanced.timestamp, newerTs);
  assert.equal(advanced.lastTime, `T${newerTs}`);

  // 网关旧活动不得让行回退
  const older = { ...incoming, canonical_session: { preview: '更旧', last_active: NOW - 86_400_000 } };
  const stable = project([older], [prior])[0];
  assert.equal(stable.lastMessage, '旧');
  assert.equal(stable.timestamp, priorTs);

  // 同秒（同一时间戳）的新摘要必须能进来，不能被「保留上一轮」挡在门外
  const tie = { ...incoming, canonical_session: { preview: '同刻新文案', last_active: priorTs } };
  const tied = project([tie], [prior])[0];
  assert.equal(tied.lastMessage, '同刻新文案');
  assert.equal(tied.timestamp, priorTs);

  // 上一轮有时间无摘要（冷启动/缓存形态）+ 网关同刻有摘要：摘要必须补齐
  const bareTsPrior = { name: 'no-msg', displayName: 'NoMsg', timestamp: priorTs };
  const sameTsWithPreview = {
    name: 'no-msg',
    displayName: 'NoMsg',
    canonical_session: { preview: '网关补上的摘要', last_active: priorTs },
  };
  const patched = project([sameTsWithPreview], [bareTsPrior])[0];
  assert.equal(patched.lastMessage, '网关补上的摘要');
  assert.equal(patched.timestamp, priorTs);
  assert.equal(patched.lastTime, `T${priorTs}`);

  // 网关缺时间字段：摘要仍要接管，时间保持上一轮（旧管线的既有语义）
  const previewWithoutTs = { ...incoming, canonical_session: { preview: '网关无时间的新摘要' } };
  const carriedPreview = project([previewWithoutTs], [prior])[0];
  assert.equal(carriedPreview.lastMessage, '网关无时间的新摘要');
  assert.equal(carriedPreview.timestamp, priorTs);

  // 秒级上一轮时间戳与毫秒级网关值按同一时刻比较：不得互相压制
  const secondsPrior = { name: 'unit', displayName: 'Unit', lastMessage: '秒级旧值', timestamp: Math.floor(priorTs / 1000) };
  const msGateway = { name: 'unit', displayName: 'Unit', canonical_session: { preview: '毫秒新值', last_active: priorTs } };
  const unitRow = project([msGateway], [secondsPrior])[0];
  assert.equal(unitRow.lastMessage, '毫秒新值');
  assert.equal(unitRow.timestamp, priorTs);

  // 载荷自带派生字段（磁盘缓存恢复）比上一轮更新时接管
  const newerCache = { name: 'solo', displayName: 'Solo', lastMessage: '更新的缓存值', timestamp: priorTs + 60_000 };
  const cacheRow = project([newerCache], [prior])[0];
  assert.equal(cacheRow.lastMessage, '更新的缓存值');
  assert.equal(cacheRow.timestamp, priorTs + 60_000);

  // 秒级 last_active 归一到毫秒；只有非占位标题时标题即摘要
  const seconds = { name: 'sec', displayName: 'Sec', canonical_session: { last_active: 1_760_000_000 } };
  const secondsRow = project([seconds], [])[0];
  assert.equal(secondsRow.timestamp, 1_760_000_000_000);
  assert.equal(secondsRow.lastTime, 'T1760000000000');
  const titleOnly = { name: 'title', displayName: 'Title', canonical_session: { title: '标题摘要', last_active: NOW } };
  assert.equal(project([titleOnly], [])[0].lastMessage, '标题摘要');

  // 载荷只带时间戳：时间由统一格式化器派生，不凭空生成摘要
  const tsOnly = { name: 'ts-only', displayName: 'TsOnly', timestamp: NOW };
  const tsOnlyRow = project([tsOnly], [])[0];
  assert.equal(tsOnlyRow.timestamp, NOW);
  assert.equal(tsOnlyRow.lastTime, `T${NOW}`);
  assert.equal(tsOnlyRow.lastMessage, undefined);

  // last_active 缺失但 started_at 存在：started_at 是创建时间，不能拿它挡住新摘要
  const startedPrior = { name: 'started', displayName: 'Started', lastMessage: '本地旧摘要', timestamp: priorTs };
  const startedOnly = {
    name: 'started',
    displayName: 'Started',
    canonical_session: { preview: '网关真正的新摘要', started_at: priorTs - 3_600_000 },
  };
  const startedRow = project([startedOnly], [startedPrior])[0];
  assert.equal(startedRow.lastMessage, '网关真正的新摘要');
  assert.equal(startedRow.timestamp, priorTs);

  // 超前时间戳（时钟畸变 / 单位错误）不得进入活动棘轮
  const future = Date.now() + 48 * 3_600_000;
  const futureGateway = { name: 'future', displayName: 'Future', canonical_session: { preview: '超前活动', last_active: future } };
  const futureRow = project([futureGateway], [])[0];
  assert.equal(futureRow.lastMessage, '超前活动');
  assert.equal(futureRow.timestamp, undefined);
  const poisonedPrior = { name: 'poison', displayName: 'Poison', lastMessage: '中毒行', timestamp: future };
  const healed = project([{ name: 'poison', displayName: 'Poison' }], [poisonedPrior])[0];
  assert.equal(healed.lastMessage, undefined);
  assert.equal(healed.timestamp, undefined);

  // 载荷只带摘要与已格式化时间（无时间戳）：保留，不伪造时间戳
  const messageOnly = { name: 'msg-only', displayName: 'MsgOnly', lastMessage: '缓存摘要', lastTime: 'T缓存' };
  const messageOnlyRow = project([messageOnly], [])[0];
  assert.equal(messageOnlyRow.lastMessage, '缓存摘要');
  assert.equal(messageOnlyRow.lastTime, 'T缓存');
  assert.equal(messageOnlyRow.timestamp, undefined);

  // 上一轮缺少 lastTime：由时间戳补格式化
  const priorNoTime = { name: 'no-time', displayName: 'NoTime', lastMessage: '旧', timestamp: NOW - 1_000 };
  const noTimeRow = project([{ name: 'no-time', displayName: 'NoTime' }], [priorNoTime])[0];
  assert.equal(noTimeRow.lastTime, `T${NOW - 1_000}`);

  // 网关只给时间未给摘要：沿用上一轮摘要，时间推进
  const newerOnlyTs = { name: 'no-time', displayName: 'NoTime', canonical_session: { last_active: NOW } };
  const carriedMessage = project([newerOnlyTs], [priorNoTime])[0];
  assert.equal(carriedMessage.lastMessage, '旧');
  assert.equal(carriedMessage.timestamp, NOW);
  assert.equal(carriedMessage.lastTime, `T${NOW}`);

  // 网关只给摘要未给时间：照常显示摘要，不伪造时间
  const previewOnly = { name: 'p-only', displayName: 'POnly', canonical_session: { preview: '无时间摘要' } };
  const previewOnlyRow = project([previewOnly], [])[0];
  assert.equal(previewOnlyRow.lastMessage, '无时间摘要');
  assert.equal(previewOnlyRow.timestamp, undefined);
  assert.equal(previewOnlyRow.lastTime, undefined);

  // canonical_session 既无摘要也无时间：不产生候选，原样返回
  const emptySession = { name: 'e', displayName: 'E', canonical_session: { preview: '', title: '', last_active: 0 } };
  assert.equal(project([emptySession], [])[0], emptySession);

  // 同名隔离：gw-a 的新活动不得写进 gw-b
  const aPriorTs = NOW - 3_600_000;
  const bPriorTs = NOW - 7_200_000;
  const rows = project(
    [
      { name: 'default', displayName: 'D', gatewayId: 'gw-a', canonical_session: { preview: 'A 新', last_active: NOW } },
      { name: 'default', displayName: 'D', gatewayId: 'gw-b' },
    ],
    [
      { name: 'default', displayName: 'D', gatewayId: 'gw-a', lastMessage: 'A 旧', lastTime: `T${aPriorTs}`, timestamp: aPriorTs },
      { name: 'default', displayName: 'D', gatewayId: 'gw-b', lastMessage: 'B 旧', lastTime: `T${bPriorTs}`, timestamp: bPriorTs },
    ],
  );
  assert.deepEqual(rows.map((row) => row.lastMessage), ['A 新', 'B 旧']);
  assert.deepEqual(rows.map((row) => row.timestamp), [NOW, bPriorTs]);
});

test('syncBotProfiles 不回退守卫：更旧来源让位，更新来源仍可接管，人设不冒充摘要', () => {
  const formatTime = (ts) => `T${ts}`;
  const base = {
    name: 'default',
    displayName: 'D',
    gatewayId: 'gw-a',
    description: '人设',
    lastMessage: '本行最新',
    timestamp: NOW,
  };
  const sync = (profile, options = {}) => syncBotProfiles({
    profiles: [{
      ...profile,
      ...(options.canonicalSession ? { canonical_session: options.canonicalSession } : {}),
    }],
    activityMap: new Map(options.activity ? [['gw-a:default', options.activity]] : []),
    foreverChatCache: new Map(options.forever ? [['gw-a:default', 'fc-1']] : []),
    sessionMessagesCache: new Map(options.messages ? [['gw-a::fc-1', options.messages]] : []),
    formatTime,
  })[0];

  // 更旧的本地活动 / 更旧的 Forever Chat / 更旧的网关主工位都不得把行推回
  assert.equal(sync(base, { activity: { lastMessage: '更旧活动', timestamp: NOW - 60_000 } }).lastMessage, '本行最新');
  assert.equal(
    sync(base, { forever: true, messages: [{ content: '更旧缓存', rawTimestamp: NOW - 60_000 }] }).lastMessage,
    '本行最新',
  );
  assert.equal(
    sync(base, { canonicalSession: { preview: '更旧会话', last_active: NOW - 60_000 } }).lastMessage,
    '本行最新',
  );

  // 更新的 Forever Chat 仍必须接管
  const newer = sync(base, { forever: true, messages: [{ content: '缓存里更新的回合', rawTimestamp: NOW + 60_000 }] });
  assert.equal(newer.lastMessage, '缓存里更新的回合');
  assert.equal(newer.timestamp, NOW + 60_000);

  // 只有时间没有摘要的行：不得把 description 冒充成摘要写进 lastMessage
  const noMessage = sync({ name: 'default', displayName: 'D', gatewayId: 'gw-a', description: '人设', timestamp: NOW });
  assert.equal(noMessage.lastMessage, undefined, '不得把 description 写成 lastMessage');
  assert.equal(noMessage.timestamp, NOW);

  // 超前时间戳的本地活动 / Forever Chat 消息不得写进棘轮
  const future = Date.now() + 48 * 3_600_000;
  const poisonedLocal = sync(base, { activity: { lastMessage: '中毒活动', timestamp: future } });
  assert.equal(poisonedLocal.lastMessage, '本行最新');
  assert.equal(poisonedLocal.timestamp, NOW);
  const poisonedCache = sync(base, { forever: true, messages: [{ content: '缓存中毒', rawTimestamp: future }] });
  assert.equal(poisonedCache.lastMessage, '本行最新');
  assert.equal(poisonedCache.timestamp, NOW);
  // fresh 行遇到缓存毒时间：文案可用，时间不得采纳
  const freshPoisonedCache = sync(
    { name: 'default', displayName: 'D', gatewayId: 'gw-a' },
    { forever: true, messages: [{ content: '缓存中毒', rawTimestamp: future }] },
  );
  assert.equal(freshPoisonedCache.lastMessage, '缓存中毒');
  assert.equal(freshPoisonedCache.timestamp, 0);

  // step 3：canonical_session 原始 last_active / started_at 的超前值同样不得写回
  const poisonedSession = sync(base, { canonicalSession: { preview: '网关超前', last_active: future } });
  assert.equal(poisonedSession.lastMessage, '网关超前');
  assert.equal(poisonedSession.timestamp, NOW);
  const freshPoisonedSession = sync(
    { name: 'default', displayName: 'D', gatewayId: 'gw-a' },
    { canonicalSession: { preview: '网关超前', started_at: future } },
  );
  assert.equal(freshPoisonedSession.timestamp, 0);

  // 生成端：applyBotActivity 不得把超前时间写进活动映射，也不得写进 Profile
  const activityMap = new Map();
  const generated = applyBotActivity({
    profiles: [{ name: 'aura', displayName: 'Aura' }],
    activityMap,
    botName: 'aura',
    text: '超前消息',
    timestamp: future,
    formatTime,
  });
  assert.equal(activityMap.get('aura')?.timestamp, 0);
  assert.equal(generated.updatedProfile?.timestamp, 0);

  // started_at 不参与新旧比较：它比上一轮更新也不得推进时间，只在完全没有时间时用于展示
  const startedNewer = sync({
    name: 'default',
    displayName: 'D',
    gatewayId: 'gw-a',
    lastMessage: '本行最新',
    timestamp: NOW,
    canonical_session: { preview: '网关 started_at 新摘要', started_at: NOW + 3_600_000 },
  });
  assert.equal(startedNewer.lastMessage, '网关 started_at 新摘要');
  assert.equal(startedNewer.timestamp, NOW);
  const startedOnly = sync({
    name: 'default',
    displayName: 'D',
    gatewayId: 'gw-a',
    canonical_session: { preview: '只有创建时间', started_at: NOW },
  });
  assert.equal(startedOnly.timestamp, NOW);
});

test('profilesDiffer 必须按 gatewayId + name 区分同名 Bot，未变化时不得误报刷新', () => {
  const sameNamed = [
    {
      name: 'default',
      displayName: '中枢助手',
      gatewayId: 'gw-a',
      lastMessage: 'Office 网最近一次对话',
      lastTime: '10:05',
      timestamp: NOW,
    },
    {
      name: 'default',
      displayName: '中枢助手',
      gatewayId: 'gw-b',
      lastMessage: 'Home 网最近一次对话',
      lastTime: '09:15',
      timestamp: NOW - 3_600_000,
    },
  ];

  assert.equal(
    profilesDiffer(sameNamed, sameNamed.map((p) => ({ ...p }))),
    false,
    '同一网关同名 Bot 内容未变化时不得误报差异',
  );

  const officeAdvanced = sameNamed.map((p) =>
    p.gatewayId === 'gw-a'
      ? { ...p, lastMessage: 'Office 网新消息', lastTime: '10:06', timestamp: NOW + 60_000 }
      : { ...p },
  );
  assert.equal(profilesDiffer(sameNamed, officeAdvanced), true, '任一网关的同名 Bot 活动变化都必须被识别');
});

function rawProfile(gatewayId, overrides = {}) {
  return {
    name: 'default',
    displayName: '中枢助手',
    description: '人设描述',
    gatewayId,
    gatewayLabel: gatewayId === 'gw-a' ? 'Office' : 'Home',
    ...overrides,
  };
}

function syncOnce(state, view) {
  const coordinator = createMultiGatewayCoordinator({
    runtime: createStubRuntime(view),
    getState: () => state,
    render: () => {},
  });
  coordinator.syncPoolToState();
}

function groupedRows(state) {
  return buildGroupedLeftRailModel({
    activeSessionId: '',
    activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw-a' },
    gatewayCount: 2,
    profiles: state.profiles,
    sessions: state.sessions,
    groups: [],
    profileName: 'default',
    searchQuery: '',
    nowMs: NOW,
  }).botsSection.items;
}

test('首次接入即带历史：网关 canonical_session 必须投影成 BOT 行的摘要与时间', () => {
  const lastActive = NOW - 600_000;
  const state = createCoordinatorState();
  state.profiles = [];

  syncOnce(state, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [
      rawProfile('gw-a', {
        canonical_session: { title: 'Bot Chat', preview: '上周敲定的接口约定', last_active: lastActive },
      }),
    ],
    sessions: [],
    groups: [],
  });

  const row = state.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '上周敲定的接口约定');
  assert.equal(row?.timestamp, lastActive);
  assert.equal(row?.lastTime, formatLeftRailTime(lastActive));
  assert.deepEqual(
    groupedRows(state).map((r) => `${r.subtitle}|${r.timeText}`),
    [`上周敲定的接口约定|${formatLeftRailTime(lastActive, new Date(NOW))}`],
  );
});

test('网关带来新活动：槽位刷新必须把最新摘要与时间推进到 UI', () => {
  const newer = NOW + 120_000;
  const state = createCoordinatorState();
  state.profiles = [
    rawProfile('gw-a', { lastMessage: '两小时前的旧摘要', lastTime: '08:00', timestamp: NOW - 7_200_000 }),
  ];

  syncOnce(state, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [
      rawProfile('gw-a', {
        canonical_session: { title: 'Bot Chat', preview: '网关侧刚完成的新回合', last_active: newer },
      }),
    ],
    sessions: [],
    groups: [],
  });

  const row = state.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '网关侧刚完成的新回合');
  assert.equal(row?.timestamp, newer);
  assert.equal(row?.lastTime, formatLeftRailTime(newer));
  assert.deepEqual(
    groupedRows(state).map((r) => `${r.subtitle}|${r.timeText}`),
    [`网关侧刚完成的新回合|${formatLeftRailTime(newer, new Date(NOW))}`],
  );
});

test('网关摘要缺时间、或上一轮只有时间时，摘要仍必须补齐到 UI', () => {
  // 网关 canonical_session 有摘要但缺时间字段：摘要接管，时间保持上一轮
  const older = NOW - 7_200_000;
  const state = createCoordinatorState();
  state.profiles = [rawProfile('gw-a', { lastMessage: '旧摘要', lastTime: '08:00', timestamp: older })];
  syncOnce(state, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [rawProfile('gw-a', { canonical_session: { title: 'Bot Chat', preview: '网关无时间的新摘要' } })],
    sessions: [],
    groups: [],
  });
  let row = state.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '网关无时间的新摘要');
  assert.equal(row?.timestamp, older);
  assert.deepEqual(
    groupedRows(state).map((r) => `${r.subtitle}|${r.timeText}`),
    [`网关无时间的新摘要|${formatLeftRailTime(older, new Date(NOW))}`],
  );

  // last_active 缺失但 started_at 存在：started_at 是创建时间，同样不能挡住新摘要
  const startedState = createCoordinatorState();
  startedState.profiles = [rawProfile('gw-a', { lastMessage: '本地旧摘要', lastTime: '08:00', timestamp: older })];
  syncOnce(startedState, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [rawProfile('gw-a', {
      canonical_session: { title: 'Bot Chat', preview: '网关无 last_active 的新摘要', started_at: older - 3_600_000 },
    })],
    sessions: [],
    groups: [],
  });
  row = startedState.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '网关无 last_active 的新摘要');
  assert.equal(row?.timestamp, older);

  // 上一轮只有时间（冷启动缓存形态），网关同刻带摘要：摘要必须补上，不能被旧值挡住
  const cachedShape = createCoordinatorState();
  cachedShape.profiles = [rawProfile('gw-a', { timestamp: NOW })];
  syncOnce(cachedShape, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [rawProfile('gw-a', { canonical_session: { title: 'Bot Chat', preview: '同刻补上的摘要', last_active: NOW } })],
    sessions: [],
    groups: [],
  });
  row = cachedShape.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '同刻补上的摘要');
  assert.equal(row?.timestamp, NOW);
  assert.deepEqual(
    groupedRows(cachedShape).map((r) => `${r.subtitle}|${r.timeText}`),
    [`同刻补上的摘要|${formatLeftRailTime(NOW, new Date(NOW))}`],
  );
});

test('60s 刷新链路：投影后重派生不得回退或清空 BOT 行', () => {
  const state = createCoordinatorState();
  state.profiles = [rawProfile('gw-a', { lastMessage: '本地最新回合', lastTime: '10:05', timestamp: NOW })];
  const view = {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [rawProfile('gw-a', { canonical_session: { title: 'Bot Chat', preview: '网关较旧回合', last_active: NOW - 600_000 } })],
    sessions: [],
    groups: [],
  };
  // 与 profileManagementService.fetchProfiles 相同顺序：先投影，再以活动缓存重派生
  const rederive = () => {
    state.profiles = syncBotProfiles({
      profiles: state.profiles,
      activityMap: new Map(),
      foreverChatCache: new Map(),
      sessionMessagesCache: new Map(),
      formatTime: (ts) => formatLeftRailTime(ts),
    });
  };

  syncOnce(state, view);
  rederive();
  let row = state.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '本地最新回合');
  assert.equal(row?.timestamp, NOW);
  assert.equal(row?.lastTime, formatLeftRailTime(NOW));

  // 网关临时不再返回 canonical_session：仍然不得清空成时间戳 0
  syncOnce(state, { ...view, profiles: [rawProfile('gw-a')] });
  rederive();
  row = state.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '本地最新回合');
  assert.equal(row?.timestamp, NOW);
  assert.deepEqual(
    groupedRows(state).map((r) => `${r.subtitle}|${r.timeText}`),
    [`本地最新回合|${formatLeftRailTime(NOW, new Date(NOW))}`],
  );
});

test('网关时间戳用秒级返回时，投影后仍必须是毫秒级并显示时间', () => {
  const seconds = Math.floor((NOW - 60_000) / 1000);
  const state = createCoordinatorState();
  state.profiles = [];

  syncOnce(state, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [
      rawProfile('gw-a', { canonical_session: { preview: '秒级时间戳会话', last_active: seconds } }),
    ],
    sessions: [],
    groups: [],
  });

  const row = state.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '秒级时间戳会话');
  assert.equal(row?.timestamp, seconds * 1000);
  assert.equal(row?.lastTime, formatLeftRailTime(seconds * 1000));
});

test('空闲刷新不回退：原始载荷没有新活动时沿用上一轮投影，且不读旁聊会话', () => {
  const state = createCoordinatorState();
  state.profiles = [
    rawProfile('gw-a', { lastMessage: '主工位最近一次对话', lastTime: '09:15', timestamp: NOW - 3_600_000 }),
  ];
  // 旁聊普通会话比主工位更新，但绝不能成为 BOT 行的来源
  state.sessions = [
    { id: 'scratch-1', title: '旁聊', botName: 'default', gatewayId: 'gw-a', preview: '旁聊最新内容', timestamp: NOW + 60_000, time: '11:00' },
  ];

  syncOnce(state, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [rawProfile('gw-a')],
    sessions: state.sessions,
    groups: [],
  });

  const row = state.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '主工位最近一次对话');
  assert.equal(row?.timestamp, NOW - 3_600_000);
  assert.equal(row?.lastTime, formatLeftRailTime(NOW - 3_600_000));
  assert.deepEqual(
    groupedRows(state).map((r) => `${r.subtitle}|${r.timeText}`),
    [`主工位最近一次对话|${formatLeftRailTime(NOW - 3_600_000, new Date(NOW))}`],
  );
});

test('同名活动隔离：只有拿到新活动的网关那一行走新值，另一网关与无历史 Bot 不受影响', () => {
  const newer = NOW + 300_000;
  const state = createCoordinatorState();
  state.profiles = [
    rawProfile('gw-a', { lastMessage: 'Office 旧对话', lastTime: '10:05', timestamp: NOW }),
    rawProfile('gw-b', { lastMessage: 'Home 旧对话', lastTime: '09:15', timestamp: NOW - 3_600_000 }),
  ];

  syncOnce(state, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [
      rawProfile('gw-a', { canonical_session: { preview: 'Office 新活动', last_active: newer } }),
      rawProfile('gw-b'),
      rawProfile('gw-b', { name: 'fresh-bot', displayName: '新接入 Bot' }),
    ],
    sessions: [],
    groups: [],
  });

  const office = state.profiles.find((p) => p.gatewayId === 'gw-a');
  const home = state.profiles.find((p) => p.gatewayId === 'gw-b' && p.name === 'default');
  const fresh = state.profiles.find((p) => p.gatewayId === 'gw-b' && p.name === 'fresh-bot');
  assert.equal(office?.lastMessage, 'Office 新活动');
  assert.equal(office?.timestamp, newer);
  assert.equal(home?.lastMessage, 'Home 旧对话');
  assert.equal(home?.timestamp, NOW - 3_600_000);
  assert.equal(fresh?.lastMessage, undefined);
  assert.equal(fresh?.timestamp, undefined);
  assert.equal(fresh?.lastTime, undefined);
});

test('多网关降为单网关：切换分支仍保留 BOT 行活动，不被原始载荷抹掉', () => {
  const state = createCoordinatorState();
  state.profiles = [rawProfile('gw-a', { lastMessage: '切换前对话', lastTime: '10:05', timestamp: NOW })];
  let multi = true;
  const runtime = {
    getSlot: () => undefined,
    getClient: () => null,
    getHealthSummary: () => ({
      totalCount: multi ? 2 : 1,
      onlineCount: 1,
      allConnected: multi,
      anyConnected: true,
      slots: [{ gatewayId: 'gw-a', connected: true }],
    }),
    buildAggregatedView: () => ({
      isMultiGateway: multi,
      effectiveGatewayCount: multi ? 2 : 1,
      profiles: [rawProfile('gw-a')],
      sessions: [],
      groups: [],
    }),
  };
  const coordinator = createMultiGatewayCoordinator({ runtime, getState: () => state, render: () => {} });

  coordinator.syncPoolToState();
  assert.equal(state.profiles.find((p) => p.gatewayId === 'gw-a')?.lastMessage, '切换前对话');

  multi = false;
  coordinator.syncPoolToState();
  const row = state.profiles.find((p) => p.gatewayId === 'gw-a');
  assert.equal(row?.lastMessage, '切换前对话');
  assert.equal(row?.timestamp, NOW);
  assert.equal(row?.lastTime, formatLeftRailTime(NOW));
});

test('单网关统一连接池路径：协调器按 buildAggregatedView 投影 N=1 profiles', () => {
  const state = createCoordinatorState();
  state.gatewayCount = 1;
  const legacyProfiles = [
    { name: 'default', displayName: '单网关', lastMessage: '旧快照', lastTime: '11:11', timestamp: NOW },
  ];
  state.profiles = legacyProfiles;
  const projected = rawProfile('gw-a');
  const runtime = {
    getSlot: () => undefined,
    getClient: () => null,
    getHealthSummary: () => ({
      totalCount: 1,
      onlineCount: 1,
      allConnected: true,
      anyConnected: true,
      slots: [{ gatewayId: 'gw-a', connected: true }],
    }),
    buildAggregatedView: () => ({
      isMultiGateway: false,
      effectiveGatewayCount: 1,
      profiles: [projected],
      sessions: [],
      groups: [],
    }),
  };

  createMultiGatewayCoordinator({ runtime, getState: () => state, render: () => {} }).syncPoolToState();

  assert.notEqual(state.profiles, legacyProfiles, '统一连接池下 N=1 也应由协调器投影 profiles');
  assert.equal(state.profiles.length, 1);
  assert.equal(state.profiles[0].gatewayId, 'gw-a');
});

test('分组列表：两个网关的同名 Bot 各自展示自己的最近对话与时间', () => {
  const model = buildGroupedLeftRailModel({
    activeSessionId: '',
    activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw-a' },
    gatewayCount: 2,
    profiles: [
      {
        name: 'default',
        displayName: '中枢助手',
        isDefault: true,
        gatewayId: 'gw-a',
        gatewayLabel: 'Office',
        lastMessage: 'Office 网最近一次对话',
        lastTime: '10:05',
        timestamp: NOW,
      },
      {
        name: 'default',
        displayName: '中枢助手',
        isDefault: true,
        gatewayId: 'gw-b',
        gatewayLabel: 'Home',
        lastMessage: 'Home 网最近一次对话',
        lastTime: '09:15',
        timestamp: NOW - 3_600_000,
      },
    ],
    sessions: [],
    groups: [],
    profileName: 'default',
    searchQuery: '',
    nowMs: NOW,
  });

  const rows = model.botsSection.items;
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => `${row.gatewayId}|${row.subtitle}|${row.timeText}`),
    [
      `gw-a|Office 网最近一次对话|${formatLeftRailTime(NOW, new Date(NOW))}`,
      `gw-b|Home 网最近一次对话|${formatLeftRailTime(NOW - 3_600_000, new Date(NOW))}`,
    ],
  );
});

test('真实槽位链路：B 首次接入带 canonical_session 时 BOT 行显示 B 自己的摘要与时间，A 同名不串，空闲刷新不跳', async () => {
  const A_PREVIEW = 'Office 网最近一次对话';
  const A_TS = NOW - 3_600_000;
  const B_PREVIEW = 'Home 网刚完成的回合';
  const B_TS = NOW - 600_000;

  const state = createCoordinatorState();
  state.profiles = [];

  let bProfiles = [rawProfile('gw-b', { canonical_session: { preview: B_PREVIEW, last_active: B_TS } })];
  const clients = {
    'gw-a': slotGatewayClient([
      rawProfile('gw-a', { canonical_session: { preview: A_PREVIEW, last_active: A_TS } }),
    ]),
    'gw-b': {
      async listProfiles() {
        return bProfiles.map((p) => ({ ...p }));
      },
      async listSessions() {
        return { ok: true, sessions: [] };
      },
      async request() {
        return { ok: true };
      },
    },
  };

  let coordinator;
  const runtime = createSlotRuntime(clients, () => { coordinator.syncPoolToState(); });
  runtime.setLocalSlice('gw-a', {
    profiles: [rawProfile('gw-a', { canonical_session: { preview: A_PREVIEW, last_active: A_TS } })],
    sessions: [],
    groups: [],
  });
  coordinator = createMultiGatewayCoordinator({ runtime, getState: () => state, render: () => {} });
  coordinator.syncPoolToState();

  assert.equal(state.profiles.some((p) => p.gatewayId === 'gw-b'), false, 'B 尚未刷新前不得出现 B 行');

  await coordinator.refreshSlotSlices('gw-b');

  const office = state.profiles.find((p) => p.gatewayId === 'gw-a' && p.name === 'default');
  const home = state.profiles.find((p) => p.gatewayId === 'gw-b' && p.name === 'default');
  assert.equal(home?.lastMessage, B_PREVIEW, 'B 的行必须显示 B 自己的摘要');
  assert.equal(home?.timestamp, B_TS);
  assert.equal(home?.lastTime, formatLeftRailTime(B_TS));
  assert.equal(office?.lastMessage, A_PREVIEW, 'A 的同名行必须保留自己的摘要');
  assert.equal(office?.timestamp, A_TS);
  assert.equal(office?.lastTime, formatLeftRailTime(A_TS));
  assert.deepEqual(
    groupedRows(state).map((r) => `${r.gatewayId}|${r.subtitle}|${r.timeText}`),
    [
      `gw-a|${A_PREVIEW}|${formatLeftRailTime(A_TS, new Date(NOW))}`,
      `gw-b|${B_PREVIEW}|${formatLeftRailTime(B_TS, new Date(NOW))}`,
    ],
  );

  // 连续无新活动：相同载荷不得让摘要或时间跳动，网关临时不返回 canonical_session 也不得清空
  await coordinator.refreshSlotSlices('gw-b');
  await coordinator.refreshSlotSlices('gw-b');
  bProfiles = [rawProfile('gw-b')];
  await coordinator.refreshSlotSlices('gw-b');

  const stableHome = state.profiles.find((p) => p.gatewayId === 'gw-b' && p.name === 'default');
  assert.equal(stableHome?.lastMessage, B_PREVIEW);
  assert.equal(stableHome?.timestamp, B_TS);
  assert.equal(stableHome?.lastTime, formatLeftRailTime(B_TS));
  assert.deepEqual(
    groupedRows(state).map((r) => `${r.gatewayId}|${r.subtitle}|${r.timeText}`),
    [
      `gw-a|${A_PREVIEW}|${formatLeftRailTime(A_TS, new Date(NOW))}`,
      `gw-b|${B_PREVIEW}|${formatLeftRailTime(B_TS, new Date(NOW))}`,
    ],
  );
});

test('核心回归：profiles.list 同时带更新的普通会话 last_session 与更早的 canonical_session 时，BOT 行严禁串台并能自愈旧缓存', () => {
  const regularNewerTs = NOW + 300_000;
  const canonicalTs = NOW - 600_000;
  const state = createCoordinatorState();
  // 模拟旧版 IndexedDB 残留：只带了一个被 last_session 污染的裸时间戳
  state.profiles = [rawProfile('gw-a', { timestamp: regularNewerTs })];

  syncOnce(state, {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [
      rawProfile('gw-a', {
        last_session: {
          title: '分析微信输入法AI录音笔及竞品',
          preview: '先纠正一个判断：微信输入法并非技术落后',
          last_active: regularNewerTs,
        },
        canonical_session: {
          id: '20261011_145658_fd12d2',
          resolved_id: '20261011_145658_fd12d2',
          title: 'Bot Chat',
          preview: 'OK',
          last_active: canonicalTs,
          message_count: 861,
        },
      }),
      rawProfile('gw-a', {
        name: 'empty-bot',
        displayName: '空主工位',
        description: '专属助手描述',
        last_session: {
          title: '普通会话',
          preview: '不能串台到空主工位',
          last_active: regularNewerTs,
        },
        canonical_session: {
          id: 'fc-empty',
          title: 'Bot Chat',
          preview: '',
          last_active: regularNewerTs,
          message_count: 0,
        },
      }),
    ],
    sessions: [],
    groups: [],
  });

  state.profiles = syncBotProfiles({
    profiles: state.profiles,
    activityMap: new Map(),
    foreverChatCache: new Map(),
    sessionMessagesCache: new Map(),
    formatTime: (ts) => formatLeftRailTime(ts),
  });

  const rows = groupedRows(state);
  const defRow = rows.find((r) => r.id === 'default');
  const emptyRow = rows.find((r) => r.id === 'empty-bot');
  assert.equal(defRow?.subtitle, 'OK');
  assert.equal(defRow?.timeText, formatLeftRailTime(canonicalTs, new Date(NOW)));
  assert.equal(emptyRow?.subtitle, '专属助手描述');
  assert.equal(emptyRow?.timeText, '');

  // syncActiveSessionToBot 收到真实主工位消息时，必须自愈此前被普通会话污染的更高时间戳
  const actMap = new Map([['gw-a:default', { lastMessage: '先纠正一个判断', timestamp: regularNewerTs }]]);
  const healed = syncActiveSessionToBot({
    sessionId: '20261011_145658_fd12d2',
    messages: [{ content: 'OK', rawTimestamp: canonicalTs }],
    foreverChatCache: new Map([['gw-a:default', '20261011_145658_fd12d2']]),
    profiles: state.profiles,
    activityMap: actMap,
    formatTime: (ts) => formatLeftRailTime(ts),
    gatewayId: 'gw-a',
  });
  assert.equal(healed?.updatedText, 'OK');
  assert.equal(healed?.updatedTimestamp, canonicalTs);
  assert.equal(actMap.get('gw-a:default')?.lastMessage, 'OK');
  assert.equal(actMap.get('gw-a:default')?.timestamp, canonicalTs);
});

test('multiGatewayCoordinator + syncBotProfiles + persistAgentsToCache: healed 11/28 with verifiedCanonicalTs survives 60s refresh and IndexedDB persistence', () => {
  const T_REAL_1128 = Date.UTC(2026, 10, 28, 12, 0, 0);
  const T_CRON_0903 = Date.UTC(2026, 11, 26, 1, 3, 0);
  const T_NEW_1000 = Date.UTC(2026, 11, 26, 2, 0, 0);
  const state = createInitialState({ platform: 'windows', gatewayCount: 2 });
  const actMap = new Map([
    [
      'gw-b:default',
      { lastMessage: '已生成并校验：120×80', timestamp: T_REAL_1128, verifiedCanonicalTs: T_CRON_0903 },
    ],
  ]);
  const incomingView = (lastActive, preview) => ({
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [
      rawProfile('gw-b', {
        displayName: '纯牛马',
        canonical_session: {
          id: 'S_FN2',
          resolved_id: 'S_FN2',
          title: 'Bot Chat',
          preview,
          last_active: lastActive,
          message_count: 10,
        },
      }),
    ],
    sessions: [],
    groups: [],
  });

  const coord = createMultiGatewayCoordinator({
    runtime: createStubRuntime(incomingView(T_CRON_0903, '一、本期新增（与我们直接相关）')),
    getState: () => state,
    getBotActivitySnapshot: () => actMap,
    render: () => {},
  });
  coord.syncPoolToState();
  state.profiles = syncBotProfiles({
    profiles: state.profiles,
    activityMap: actMap,
    foreverChatCache: new Map([['gw-b:default', 'S_FN2']]),
    sessionMessagesCache: new Map(),
    formatTime: (ts) => formatLeftRailTime(ts),
  });
  assert.equal(state.profiles[0].lastMessage, '已生成并校验：120×80');
  assert.equal(state.profiles[0].timestamp, T_REAL_1128);

  let persisted = [];
  persistAgentsToCache(state.profiles, { writeAgents: async (rows) => { persisted = rows; } }, 'gw-b');
  assert.equal(persisted[0].lastSessionLastActive, T_REAL_1128, 'persistAgentsToCache must keep reconciled timestamp instead of raw cron canonical last_active');

  // Genuinely newer real message (10:00 > 09:03 watermark) advances cleanly
  const coord2 = createMultiGatewayCoordinator({
    runtime: createStubRuntime(incomingView(T_NEW_1000, '最新真实消息')),
    getState: () => state,
    getBotActivitySnapshot: () => actMap,
    render: () => {},
  });
  coord2.syncPoolToState();
  assert.equal(state.profiles[0].lastMessage, '最新真实消息');
  assert.equal(state.profiles[0].timestamp, T_NEW_1000);
});
