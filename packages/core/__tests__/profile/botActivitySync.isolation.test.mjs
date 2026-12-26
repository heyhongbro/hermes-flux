/**
 * 多网关 Bot 主工位活动隔离、internal_notification 过滤、watermark 防回写与大小写键对齐回归单测
 * (Red-to-Green: dev-rules.md §1 & §4)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ProfileService,
  applyBotActivity,
  projectProfileActivity,
  syncActiveSessionToBot,
  syncBotProfiles,
} from '../../dist/index.js';

const T_REAL_1128 = Date.UTC(2026, 10, 28, 12, 0, 0);
const T_CRON_0903 = Date.UTC(2026, 11, 26, 1, 3, 0);
const T_NEW_1000 = Date.UTC(2026, 11, 26, 2, 0, 0);
const fmt = (ts) => `t:${ts}`;

test('projectProfileActivity + syncBotProfiles: verifiedCanonicalTs prevents canonical_session cron notice from clobbering healed subtitle, while newer real message still advances', () => {
  const activityMap = new Map();
  const baseProfile = {
    name: 'default',
    displayName: '纯牛马',
    gatewayId: 'gw2',
    canonical_session: {
      id: 'S_FN2',
      title: 'Bot Chat',
      preview: '一、本期新增（与我们直接相关）',
      last_active: T_CRON_0903,
      message_count: 10,
    },
  };

  // Seed healed real message 11/28 with watermark covering cron notice 09:03
  const applied = applyBotActivity({
    profiles: [baseProfile],
    activityMap,
    botName: 'default',
    text: '已生成并校验：120×80',
    timestamp: T_REAL_1128,
    verifiedCanonicalTs: T_CRON_0903,
    formatTime: fmt,
    gatewayId: 'gw2',
  });
  assert.equal(activityMap.get('gw2:default')?.verifiedCanonicalTs, T_CRON_0903);

  // 1. Next 60s refresh still returns canonical_session at 09:03 -> MUST stay at 11/28
  const projected = projectProfileActivity({
    incoming: [baseProfile],
    previous: applied.profiles,
    activityMap,
    formatTime: fmt,
  });
  assert.equal(projected[0].lastMessage, '已生成并校验：120×80');
  assert.equal(projected[0].timestamp, T_REAL_1128);

  const synced = syncBotProfiles({
    profiles: projected,
    activityMap,
    foreverChatCache: new Map([['gw2:default', 'S_FN2']]),
    sessionMessagesCache: new Map([
      [
        'gw2::S_FN2',
        [
          { content: '已生成并校验：120×80', rawTimestamp: T_REAL_1128, displayKind: 'user' },
          { content: '一、本期新增（与我们直接相关）', rawTimestamp: T_CRON_0903, displayKind: 'internal_notification' },
        ],
      ],
    ]),
    formatTime: fmt,
  });
  assert.equal(synced[0].lastMessage, '已生成并校验：120×80');
  assert.equal(synced[0].timestamp, T_REAL_1128);
  assert.equal(synced[0].lastTime, fmt(T_REAL_1128));

  // 2. Old-behavior guard: genuinely newer canonical message (10:00 > watermark 09:03) MUST advance
  const newerProfile = {
    ...baseProfile,
    canonical_session: {
      ...baseProfile.canonical_session,
      preview: '新的真实对话消息',
      last_active: T_NEW_1000,
    },
  };
  const projectedNew = projectProfileActivity({
    incoming: [newerProfile],
    previous: synced,
    activityMap,
    formatTime: fmt,
  });
  assert.equal(projectedNew[0].lastMessage, '新的真实对话消息');
  assert.equal(projectedNew[0].timestamp, T_NEW_1000);
});

test('syncBotProfiles: filters non-user cachedMsgs and heals carriedTs stamped by cron notice', () => {
  const incoming = [
    {
      name: 'default',
      displayName: '纯牛马',
      gatewayId: 'gw2',
      lastMessage: '一、本期新增（与我们直接相关）',
      timestamp: T_CRON_0903,
      lastTime: fmt(T_CRON_0903),
      canonical_session: {
        id: 'S_FN2',
        title: 'Bot Chat',
        preview: '一、本期新增（与我们直接相关）',
        last_active: T_CRON_0903,
        message_count: 5,
      },
    },
  ];
  const synced = syncBotProfiles({
    profiles: incoming,
    activityMap: new Map(),
    foreverChatCache: new Map([['gw2:default', 'S_FN2']]),
    sessionMessagesCache: new Map([
      [
        'gw2::S_FN2',
        [
          { content: '真实历史回复', rawTimestamp: T_REAL_1128, displayKind: 'user' },
          { content: '一、本期新增（与我们直接相关）', rawTimestamp: T_CRON_0903, displayKind: 'internal_notification' },
        ],
      ],
    ]),
    formatTime: fmt,
  });
  assert.equal(synced[0].lastMessage, '真实历史回复');
  assert.equal(synced[0].timestamp, T_REAL_1128);
});

test('syncBotProfiles: resolves mixed-case Bot name (CodeBoy) from lowercase scopedBotKey maps', () => {
  const synced = syncBotProfiles({
    profiles: [{ name: 'CodeBoy', displayName: 'CodeBoy', gatewayId: 'gw-a' }],
    activityMap: new Map([
      ['gw-a:codeboy', { lastMessage: '来自小写键的活动', timestamp: T_REAL_1128 }],
    ]),
    foreverChatCache: new Map([['gw-a:codeboy', 'fc-codeboy']]),
    sessionMessagesCache: new Map([
      ['gw-a::fc-codeboy', [{ content: '缓存历史', rawTimestamp: T_REAL_1128 - 1000, displayKind: 'user' }]],
    ]),
    formatTime: fmt,
  });
  assert.equal(synced[0].lastMessage, '来自小写键的活动');
  assert.equal(synced[0].timestamp, T_REAL_1128);

  const syncedFromCacheOnly = syncBotProfiles({
    profiles: [{ name: 'CodeBoy', displayName: 'CodeBoy', gatewayId: 'gw-a' }],
    activityMap: new Map(),
    foreverChatCache: new Map([['gw-a:codeboy', 'fc-codeboy']]),
    sessionMessagesCache: new Map([
      ['gw-a::fc-codeboy', [{ content: '仅缓存命中', rawTimestamp: T_REAL_1128, displayKind: 'user' }]],
    ]),
    formatTime: fmt,
  });
  assert.equal(syncedFromCacheOnly[0].lastMessage, '仅缓存命中');
  assert.equal(syncedFromCacheOnly[0].timestamp, T_REAL_1128);
});

test('syncActiveSessionToBot: filters internal_notification tail and records verifiedCanonicalTs', () => {
  const activityMap = new Map();
  const res = syncActiveSessionToBot({
    sessionId: 'S_FN2',
    messages: [
      { content: '真实消息 11/28', rawTimestamp: T_REAL_1128, displayKind: 'user' },
      { content: '系统通知 09:03', rawTimestamp: T_CRON_0903, displayKind: 'internal_notification' },
    ],
    foreverChatCache: new Map([['gw2:default', 'S_FN2']]),
    profiles: [{ name: 'default', displayName: '纯牛马', gatewayId: 'gw2' }],
    activityMap,
    formatTime: fmt,
    gatewayId: 'gw2',
  });
  assert.equal(res?.updatedText, '真实消息 11/28');
  assert.equal(res?.updatedTimestamp, T_REAL_1128);
  assert.equal(activityMap.get('gw2:default')?.lastMessage, '真实消息 11/28');
  assert.equal(activityMap.get('gw2:default')?.timestamp, T_REAL_1128);
  assert.equal(activityMap.get('gw2:default')?.verifiedCanonicalTs, T_CRON_0903);
});

test('ProfileService.invalidateForeverChat: clears only target bot without wiping sibling bots', async () => {
  const service = new ProfileService();
  const calls = [];
  const bridge = {
    request: async (_m, params) => {
      calls.push(params.profile);
      return { sessions: [{ id: `fc-${params.profile}-${calls.length}`, title: 'Bot Chat' }] };
    },
  };
  const a1 = await service.getOrCreateForeverChat('BotA', bridge);
  const b1 = await service.getOrCreateForeverChat('BotB', bridge);
  assert.equal(calls.length, 2);

  service.invalidateForeverChat('BotA');

  const a2 = await service.getOrCreateForeverChat('BotA', bridge);
  const b2 = await service.getOrCreateForeverChat('BotB', bridge);
  assert.notEqual(a2.sessionId, a1.sessionId, 'invalidated bot must re-resolve from gateway');
  assert.equal(b2.sessionId, b1.sessionId, 'sibling bot cache must stay intact');
  assert.equal(calls.length, 3);

  // Empty botProfile is a safe no-op
  service.invalidateForeverChat('');
  assert.equal(calls.length, 3);
});

test('applyBotActivity: preserves verifiedCanonicalTs when omitted and clears it once numTs advances past watermark', () => {
  const activityMap = new Map();
  const baseProfile = { name: 'default', displayName: '纯牛马', gatewayId: 'gw2' };

  applyBotActivity({
    profiles: [baseProfile],
    activityMap,
    botName: 'default',
    text: '真实消息 11/28',
    timestamp: T_REAL_1128,
    verifiedCanonicalTs: T_CRON_0903,
    formatTime: fmt,
    gatewayId: 'gw2',
  });
  assert.equal(activityMap.get('gw2:default')?.verifiedCanonicalTs, T_CRON_0903);

  // Omitting verifiedCanonicalTs for the same timestamp must NOT wipe existing watermark
  applyBotActivity({
    profiles: [baseProfile],
    activityMap,
    botName: 'default',
    text: '真实消息 11/28',
    timestamp: T_REAL_1128,
    formatTime: fmt,
    gatewayId: 'gw2',
  });
  assert.equal(activityMap.get('gw2:default')?.verifiedCanonicalTs, T_CRON_0903);

  // Once a genuinely newer message arrives (>= watermark), watermark must clear
  applyBotActivity({
    profiles: [baseProfile],
    activityMap,
    botName: 'default',
    text: '新真实消息',
    timestamp: T_CRON_0903,
    formatTime: fmt,
    gatewayId: 'gw2',
  });
  assert.equal(activityMap.get('gw2:default')?.verifiedCanonicalTs, undefined);
});

test('dual-case key shadowing: fresher lowercase record wins lookup and applyBotActivity removes stale lowercase key', () => {
  const activityMap = new Map([
    ['gw-a:CodeBoy', { lastMessage: '旧大写键记录', timestamp: T_REAL_1128 }],
    ['gw-a:codeboy', { lastMessage: '新小写键记录', timestamp: T_NEW_1000 }],
  ]);
  const projected = projectProfileActivity({
    incoming: [{ name: 'CodeBoy', displayName: 'CodeBoy', gatewayId: 'gw-a' }],
    activityMap,
    formatTime: fmt,
  });
  assert.equal(projected[0].lastMessage, '新小写键记录');
  assert.equal(projected[0].timestamp, T_NEW_1000);

  const synced = syncBotProfiles({
    profiles: [{ name: 'CodeBoy', displayName: 'CodeBoy', gatewayId: 'gw-a' }],
    activityMap,
    foreverChatCache: new Map(),
    sessionMessagesCache: new Map(),
    formatTime: fmt,
  });
  assert.equal(synced[0].lastMessage, '新小写键记录');
  assert.equal(synced[0].timestamp, T_NEW_1000);

  applyBotActivity({
    profiles: [{ name: 'CodeBoy', displayName: 'CodeBoy', gatewayId: 'gw-a' }],
    activityMap,
    botName: 'CodeBoy',
    text: '最新更新',
    timestamp: T_NEW_1000 + 1000,
    formatTime: fmt,
    gatewayId: 'gw-a',
  });
  assert.equal(activityMap.has('gw-a:codeboy'), false, 'stale lowercase key must be deleted on write');
  assert.equal(activityMap.get('gw-a:CodeBoy')?.lastMessage, '最新更新');
});

test('projectProfileActivity: watermarked local activity never mixes 11/28 subtitle with stale 09:03 prior/payload timestamp', () => {
  const activityMap = new Map([
    ['gw2:default', { lastMessage: '已生成并校验：120×80', timestamp: T_REAL_1128, verifiedCanonicalTs: T_CRON_0903 }],
  ]);
  const poisonedProfile = {
    name: 'default',
    displayName: '纯牛马',
    gatewayId: 'gw2',
    lastMessage: '一、本期新增（与我们直接相关）',
    timestamp: T_CRON_0903,
    lastTime: fmt(T_CRON_0903),
    canonical_session: {
      id: 'S_FN2',
      title: 'Bot Chat',
      preview: '一、本期新增（与我们直接相关）',
      last_active: T_CRON_0903,
      message_count: 10,
    },
  };
  const projected = projectProfileActivity({
    incoming: [poisonedProfile],
    previous: [poisonedProfile],
    activityMap,
    formatTime: fmt,
  });
  assert.equal(projected[0].lastMessage, '已生成并校验：120×80');
  assert.equal(projected[0].timestamp, T_REAL_1128);
  assert.equal(projected[0].lastTime, fmt(T_REAL_1128));
});

test('empty all-notification watermark suppresses canonical_session in both projectProfileActivity and syncBotProfiles', () => {
  const activityMap = new Map([
    ['gw1:default', { lastMessage: '', timestamp: 0, verifiedCanonicalTs: T_CRON_0903 }],
  ]);
  const profile = {
    name: 'default',
    displayName: '大总管',
    description: '总控助手',
    gatewayId: 'gw1',
    canonical_session: {
      id: 'S_GW1_EMPTY',
      title: 'Bot Chat',
      preview: '一、本期新增（与我们直接相关）',
      last_active: T_CRON_0903,
      message_count: 3,
    },
  };
  const projected = projectProfileActivity({
    incoming: [profile],
    previous: [{ ...profile, lastMessage: '一、本期新增（与我们直接相关）', timestamp: T_CRON_0903 }],
    activityMap,
    formatTime: fmt,
  });
  assert.equal(projected[0].lastMessage, '总控助手');
  assert.equal(projected[0].timestamp, 0);
  assert.equal(projected[0].lastTime, '');

  const synced = syncBotProfiles({
    profiles: [profile],
    activityMap,
    foreverChatCache: new Map([['gw1:default', 'S_GW1_EMPTY']]),
    sessionMessagesCache: new Map([
      [
        'gw1::S_GW1_EMPTY',
        [{ content: '一、本期新增（与我们直接相关）', rawTimestamp: T_CRON_0903, displayKind: 'internal_notification' }],
      ],
    ]),
    formatTime: fmt,
  });
  assert.equal(synced[0].lastMessage, '总控助手');
  assert.equal(synced[0].timestamp, 0);
  assert.equal(synced[0].lastTime, '');
});

test('syncActiveSessionToBot: treats empty displayKind as user and returns null when all messages are non-user', () => {
  const activityMap = new Map();
  const res = syncActiveSessionToBot({
    sessionId: 'S_EMPTY_KIND',
    messages: [{ content: '空 displayKind 用户消息', rawTimestamp: T_REAL_1128, displayKind: '' }],
    foreverChatCache: new Map([['gw2:default', 'S_EMPTY_KIND']]),
    profiles: [{ name: 'default', displayName: '纯牛马', gatewayId: 'gw2' }],
    activityMap,
    formatTime: fmt,
    gatewayId: 'gw2',
  });
  assert.equal(res?.updatedText, '空 displayKind 用户消息');
  assert.equal(res?.updatedTimestamp, T_REAL_1128);

  const nonUserRes = syncActiveSessionToBot({
    sessionId: 'S_ONLY_NOTICE',
    messages: [
      { content: '系统通知 1', rawTimestamp: T_CRON_0903, displayKind: 'internal_notification' },
      { content: '系统通知 2', rawTimestamp: T_NEW_1000, displayKind: 'internal_notification' },
    ],
    foreverChatCache: new Map([['gw2:default', 'S_ONLY_NOTICE']]),
    profiles: [{ name: 'default', displayName: '纯牛马', gatewayId: 'gw2' }],
    activityMap: new Map(),
    formatTime: fmt,
    gatewayId: 'gw2',
  });
  assert.equal(nonUserRes, null);

  // Message using fallback `timestamp` field and missing `displayKind` in syncBotProfiles
  const syncedFallbackTs = syncBotProfiles({
    profiles: [{ name: 'default', displayName: '纯牛马', gatewayId: 'gw2' }],
    activityMap: new Map(),
    foreverChatCache: new Map([['gw2:default', 'S_FB']]),
    sessionMessagesCache: new Map([
      [
        'gw2::S_FB',
        [
          { content: '使用 timestamp 字段', timestamp: T_REAL_1128 },
          { content: '使用 created_at 字段', created_at: T_REAL_1128 + 1000, displayKind: '' },
        ],
      ],
    ]),
    formatTime: fmt,
  });
  assert.equal(syncedFallbackTs[0].lastMessage, '使用 created_at 字段');
  assert.equal(syncedFallbackTs[0].timestamp, T_REAL_1128 + 1000);
});
