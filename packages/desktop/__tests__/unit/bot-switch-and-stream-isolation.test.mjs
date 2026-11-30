/**
 * 多网关 Bot 切换、同名跨网关 Bot 隔离与实时句柄/流式状态一致性回归测试
 * (packages/desktop/__tests__/unit/bot-switch-and-stream-isolation.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActivityTransitionTracker,
  CacheService,
  MemoryCacheStore,
  SessionHandleRegistry,
  SessionListGeneration,
} from '@hermes-flux/core';
import { createProfileManagementService } from '../../dist/renderer/services/profileManagementService.mjs';
import { createSessionOperationService } from '../../dist/renderer/services/sessionOperationService.mjs';
import { createMessageLoadingService } from '../../dist/renderer/services/messageLoadingService.mjs';
import { persistMessagesToCache } from '../../dist/renderer/cache/desktopCacheBridge.mjs';
import { planSessionLoadMerge } from '../../dist/renderer/rollbackTransaction.mjs';
import {
  collectGatewayScopedSessionIds,
} from '../../dist/renderer/gateway/gatewayEventDispatcher.mjs';
import {
  resolveActiveLiveSessionId,
} from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';

function createWiredSwitchHarness() {
  let promptInput = 'draft in normal';
  let loadGen = 1;
  let snapshotResetCount = 0;
  let reenterCount = 0;
  const loadedCalls = [];
  const focusChangeEvents = [];
  const sessionMessagesCache = new Map();
  const sessionDraftsMap = new Map();
  const botForeverChatCache = new Map();
  const handleRegistries = new Map([
    ['gw-1', new SessionHandleRegistry()],
    ['gw-2', new SessionHandleRegistry()],
  ]);

  const state = {
    gatewayCount: 2,
    gatewayConnected: true,
    activeGatewayId: 'gw-1',
    profileName: 'default',
    activeSessionId: 'sess-normal',
    activeLiveSessionId: 'live-normal',
    activeFocus: { type: 'session', sessionId: 'sess-normal', gatewayId: 'gw-1' },
    profiles: [
      { name: 'default', displayName: 'Default', gatewayId: 'gw-1' },
      { name: 'flux-probe-bot', displayName: 'Flux Probe Bot', gatewayId: 'gw-1' },
      { name: 'flux-probe-bot', displayName: 'Flux Probe Bot', gatewayId: 'gw-2' },
    ],
    sessions: [
      { id: 'sess-normal', title: 'Normal Session', botName: 'default', gatewayId: 'gw-1', isArchived: false },
    ],
    archivedSessions: [],
    projects: [],
    pendingSessionIds: [],
    messages: [
      { id: 'u1', role: 'user', content: 'hi', timestamp: '10:00' },
      { id: 'a1', role: 'assistant', content: 'reply', timestamp: '10:00' },
    ],
    messagesPhase: 'ready',
    selectedModel: 'gpt-4o',
    currentProvider: 'openai',
    recentModels: [],
    reasoningLevel: 'default',
    approvalMode: 'manual',
    dockNotice: '',
    modelMenuOpen: false,
    isStreaming: false,
    rollbackArmed: null,
  };

  let sessionService;
  const profileService = createProfileManagementService({
    getState: () => state,
    getGatewayClient: () => null,
    getClientForGateway: () => ({ listProfiles: async () => [] }),
    getSessionHandleRegistryForGateway: (gw) => handleRegistries.get(gw || 'gw-1') ?? new SessionHandleRegistry(),
    onActiveFocusChanged: () => {
      focusChangeEvents.push({
        type: state.activeFocus.type,
        botName: state.activeFocus.botName,
        sessionId: state.activeFocus.sessionId,
        gatewayId: state.activeFocus.gatewayId,
        activeLiveSessionId: state.activeLiveSessionId,
      });
    },
    render: () => {},
    t: (k) => k,
    describeRpcError: (e) => String(e),
    botActivityStore: { updateLatestActivity: () => {}, withActivityMap: (fn) => fn(new Map()) },
    unreadBotNames: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker(),
    sessionMessagesCache,
    syncProfileLastMessages: () => {},
    applyColdStartFocus: async () => {},
    cancelColdStartFocus: () => {},
    fetchSessions: async () => {},
    fetchModelOptions: async () => {},
    selectSession: (id, opts) => sessionService.selectSession(id, opts),
    openGroupRoom: async () => {},
    restoreComposerFocus: () => {},
    disarmRollbackOnLeave: () => {},
    persistAgentsToCache: () => {},
    persistAvatarCache: () => {},
    botForeverChatCache,
    nextLoadMessagesGeneration: () => ++loadGen,
    getCurrentLoadMessagesGeneration: () => loadGen,
  });

  sessionService = createSessionOperationService({
    getState: () => state,
    getGatewayClient: () => null,
    getClientForGateway: () => ({ call: async () => ({}), fetchSessionMessages: async () => ({ status: 'success', messages: [] }) }),
    getSessionHandleRegistryForGateway: (gw) => handleRegistries.get(gw || 'gw-1') ?? new SessionHandleRegistry(),
    getDesktopApi: () => undefined,
    getCurrentTicket: () => '',
    getEffectiveUrl: (u) => u || '',
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    setTimedDockNotice: () => {},
    restoreComposerFocus: () => {},
    sessionDrafts: {
      get: (k) => sessionDraftsMap.get(k) || '',
      set: (k, v) => { sessionDraftsMap.set(k, v); },
      delete: (k) => { sessionDraftsMap.delete(k); },
      has: (k) => sessionDraftsMap.has(k),
    },
    sessionMessagesCache,
    unreadSessionIds: new Set(),
    activeRunningSessionIds: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker(),
    sessionHandleRegistry: new SessionHandleRegistry(),
    cacheService: { dropChannel: async () => {}, writeSessions: async () => {} },
    persistSessionsToCache: () => {},
    forgetOlderCursorState: () => {},
    sessionListGeneration: new SessionListGeneration(),
    getActiveStreamingStoredSessionId: () => null,
    resetActiveStreamingState: () => { state.isStreaming = false; },
    setPendingScrollToBottom: () => {},
    setLastMessagesSnapshot: () => { snapshotResetCount += 1; },
    onActiveFocusChanged: () => {
      focusChangeEvents.push({
        type: state.activeFocus.type,
        botName: state.activeFocus.botName,
        sessionId: state.activeFocus.sessionId,
        gatewayId: state.activeFocus.gatewayId,
        activeLiveSessionId: state.activeLiveSessionId,
      });
    },
    onReenterSameSession: () => { reenterCount += 1; },
    loadMessages: async (id, botName, gw) => {
      loadedCalls.push({ id, botName, gw, liveAtLoadStart: state.activeLiveSessionId });
      state.activeLiveSessionId = `live-${gw}-${id}`;
      state.messages = [{ id: `msg-${gw}-${id}`, role: 'assistant', content: `from:${gw}`, timestamp: '10:01' }];
    },
    openBotChat: (b, g) => profileService.openBotChat(b, g),
    ensureLiveSessionId: async () => state.activeLiveSessionId || 'live-fallback',
    fetchSessions: async () => {},
    incrementActiveLoadMessagesGeneration: () => ++loadGen,
    getPromptInputValue: () => promptInput,
    setPromptInputValue: (val) => { promptInput = val; },
    focusPromptInput: () => {},
  });

  return {
    state,
    profileService,
    botForeverChatCache,
    sessionMessagesCache,
    sessionDraftsMap,
    loadedCalls,
    focusChangeEvents,
    getSnapshotResetCount: () => snapshotResetCount,
    getReenterCount: () => reenterCount,
  };
}

test('openBotChat + selectSession: 从普通会话切换到已缓存 Bot 必须保存前序会话、清空陈旧 activeLiveSessionId 并加载 Bot 对话', async () => {
  const h = createWiredSwitchHarness();
  h.botForeverChatCache.set('gw-1:flux-probe-bot', 'fc-gw1');

  await h.profileService.openBotChat('flux-probe-bot', 'gw-1');

  assert.equal(h.getReenterCount(), 0, '从普通会话切到 Bot 绝不可误命中同会话重入早退');
  assert.equal(h.getSnapshotResetCount(), 1, '切换时必须重置 lastMessagesSnapshot 以重新挂载流式 DOM');
  assert.equal(h.sessionDraftsMap.get('gw-1::sess-normal'), 'draft in normal');
  assert.equal(h.sessionMessagesCache.get('gw-1::sess-normal')?.length, 2);
  assert.deepEqual(h.state.activeFocus, { type: 'bot', botName: 'flux-probe-bot', gatewayId: 'gw-1' });
  assert.equal(h.state.activeSessionId, 'fc-gw1');
  assert.equal(h.state.profileName, 'flux-probe-bot');
  assert.deepEqual(h.loadedCalls, [
    { id: 'fc-gw1', botName: 'flux-probe-bot', gw: 'gw-1', liveAtLoadStart: '' },
  ]);
  assert.equal(h.state.activeLiveSessionId, 'live-gw-1-fc-gw1');
});

test('openBotChat + selectSession: 跨网关同名 Bot (gateway1 flux-probe-bot -> gateway2 flux-probe-bot) 即使 sessionId 相同也必须完成切换并清理句柄', async () => {
  const h = createWiredSwitchHarness();
  // 模拟两台网关甚至连 Forever Chat 的 storedId 都撞名
  h.botForeverChatCache.set('gw-1:flux-probe-bot', 'fc-shared');
  h.botForeverChatCache.set('gw-2:flux-probe-bot', 'fc-shared');

  await h.profileService.openBotChat('flux-probe-bot', 'gw-1');
  assert.equal(h.state.activeFocus.gatewayId, 'gw-1');
  assert.equal(h.state.activeLiveSessionId, 'live-gw-1-fc-shared');

  // 从 gw-1 同名 Bot 切往 gw-2 同名 Bot
  await h.profileService.openBotChat('flux-probe-bot', 'gw-2');
  assert.equal(h.getReenterCount(), 0, '跨网关同名 Bot 切换绝不可误判为同一焦点重入');
  assert.deepEqual(h.state.activeFocus, { type: 'bot', botName: 'flux-probe-bot', gatewayId: 'gw-2' });
  assert.equal(h.state.activeGatewayId, 'gw-2');
  assert.equal(h.loadedCalls.length, 2);
  assert.deepEqual(h.loadedCalls[1], {
    id: 'fc-shared',
    botName: 'flux-probe-bot',
    gw: 'gw-2',
    liveAtLoadStart: '',
  });
  assert.equal(h.state.activeLiveSessionId, 'live-gw-2-fc-shared');
  assert.equal(h.state.messages[0].content, 'from:gw-2');

  // 再次点击当前已挂载的 gw-2 同名 Bot：应触发 onReenterSameSession 且保留已挂载消息
  await h.profileService.openBotChat('flux-probe-bot', 'gw-2');
  assert.equal(h.getReenterCount(), 1);
  assert.equal(h.loadedCalls.length, 2);
  assert.equal(h.state.messages[0].content, 'from:gw-2');
});

test('resolveActiveLiveSessionId 必须识别并丢弃属于旧 storedSessionId 或旧句柄映射的陈旧 activeLiveSessionId', async () => {
  const registry = new SessionHandleRegistry();
  registry.register({ storedId: 'sess-old', liveId: 'live-old' });
  registry.register({ storedId: 'sess-bot', liveId: 'live-bot' });

  const state = {
    activeFocus: { type: 'bot', botName: 'flux-probe-bot', gatewayId: 'gw-1' },
    activeGatewayId: 'gw-1',
    activeSessionId: 'sess-bot',
    activeLiveSessionId: 'live-old',
    gatewayCount: 1,
    sessions: [],
    profileName: 'flux-probe-bot',
  };

  let resumeCalled = 0;
  const resolved = await resolveActiveLiveSessionId({
    getState: () => state,
    resolveClient: () => ({
      call: async () => {
        resumeCalled += 1;
        return {};
      },
    }),
    sessionHandleRegistry: registry,
    getHandleRegistry: () => registry,
    getGeneration: () => 1,
    describeRpcError: (e) => String(e),
  });

  assert.equal(resolved, 'live-bot');
  assert.equal(state.activeLiveSessionId, 'live-bot');
  assert.equal(resumeCalled, 0);

  // 未注册目标 storedId 但旧 liveId 在句柄表中明确绑定到别的 storedId 时，也必须清空并走 session.resume
  const registry2 = new SessionHandleRegistry();
  registry2.register({ storedId: 'sess-old', liveId: 'live-old' });
  const state2 = {
    activeFocus: { type: 'bot', botName: 'flux-probe-bot', gatewayId: 'gw-1' },
    activeGatewayId: 'gw-1',
    activeSessionId: 'sess-new-unregistered',
    activeLiveSessionId: 'live-old',
    gatewayCount: 1,
    sessions: [],
    profileName: 'flux-probe-bot',
  };
  let resumeCalls2 = 0;
  const resolved2 = await resolveActiveLiveSessionId({
    getState: () => state2,
    resolveClient: () => ({
      call: async () => {
        resumeCalls2 += 1;
        return { session_id: 'live-fresh', stored_session_id: 'sess-new-unregistered' };
      },
    }),
    sessionHandleRegistry: registry2,
    getHandleRegistry: () => registry2,
    getGeneration: () => 1,
    describeRpcError: (e) => String(e),
  });
  assert.equal(resumeCalls2, 1);
  assert.equal(resolved2, 'live-fresh');
  assert.equal(state2.activeLiveSessionId, 'live-fresh');
});

test('collectGatewayScopedSessionIds 在单网关携带 __default__:: 前缀时正确剥离并保留兼容裸键，多网关严格隔离', () => {
  const input = ['__default__::s1', 'gw-2::s2', 's-bare'];
  assert.deepEqual(
    collectGatewayScopedSessionIds(input, '__default__', 1),
    ['s1', 's-bare'],
  );
  assert.deepEqual(
    collectGatewayScopedSessionIds(input, '__default__', 2),
    ['s1'],
  );
  assert.deepEqual(
    collectGatewayScopedSessionIds(input, 'gw-2', 2),
    ['s2'],
  );
});

test('MessageLoadingService.loadMessagesInner 必须丢弃切换网关后才返回且 storedSessionId 撞名的迟到 session.resume', async () => {
  let resolveResume;
  let markResumeStarted;
  const resumeStarted = new Promise((resolve) => {
    markResumeStarted = resolve;
  });
  const gw1Client = {
    fetchSessionMessages: async () => ({ status: 'empty', messages: [] }),
    call: async (method) => {
      if (method === 'session.resume') {
        markResumeStarted();
        return new Promise((resolve) => {
          resolveResume = resolve;
        });
      }
      return {};
    },
  };
  const state = {
    gatewayCount: 2,
    activeGatewayId: 'gw-1',
    activeSessionId: 'shared-sid',
    activeLiveSessionId: '',
    activeFocus: { type: 'bot', botName: 'flux-probe-bot', gatewayId: 'gw-1' },
    profileName: 'flux-probe-bot',
    sessions: [],
    archivedSessions: [],
    messages: [],
    hasOlderMessages: false,
    sessionCwds: {},
  };
  const cacheService = new CacheService(new MemoryCacheStore(), { sessionCap: 20, messageCap: 100 });
  const gw1Registry = new SessionHandleRegistry();
  const svc = createMessageLoadingService({
    getState: () => state,
    getGatewayClient: () => gw1Client,
    getClientForGateway: (gw) => (gw === 'gw-1' ? gw1Client : null),
    getSessionHandleRegistryForGateway: () => gw1Registry,
    defaultSessionHandleRegistry: gw1Registry,
    cacheService,
    botActivityStore: { withActivityMap: (fn) => fn(new Map()), persist: () => {} },
    botForeverChatCache: new Map(),
    sessionMessagesCache: new Map(),
    sessionPreviewCache: new Map(),
    persistSessionPreviewCache: () => {},
    render: () => {},
    syncPromptNavigatorMeta: () => {},
    syncPromptNavigatorFromScroll: () => {},
    scrollStreamToBottom: () => {},
    setPendingScrollToBottom: () => {},
    isStreamNearBottom: () => false,
    captureStreamAnchor: () => null,
    applyStreamAnchor: () => {},
    getMessageWindowStart: () => 0,
    setMessageWindowStart: () => {},
    getMessageWindowEnd: () => 30,
    setMessageWindowEnd: () => {},
    setMessageWindowUserExpanded: () => {},
    hostedRoomIds: new Set(),
    formatSessionTime: () => '10:00',
    formatTimestamp: () => '10:00',
    persistMessagesToCache: () => {},
    syncProfileLastMessages: () => {},
    persistSessionsToCache: () => {},
    isGroupConversationActive: () => false,
    getActiveStreamingStoredSessionId: () => null,
    activeRunningSessionIds: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker(),
    getGeneration: () => 1,
  });

  const loadPromise = svc.loadMessages('shared-sid', 'flux-probe-bot', 'gw-1');
  await resumeStarted;
  // 在未切换 sessionId 的情况下切到 gw-2（静默或外层已变更焦点网关）
  state.activeGatewayId = 'gw-2';
  state.activeFocus = { type: 'bot', botName: 'flux-probe-bot', gatewayId: 'gw-2' };
  state.activeLiveSessionId = 'live-gw2';

  resolveResume({ session_id: 'live-gw1', stored_session_id: 'shared-sid' });
  await loadPromise;

  assert.equal(state.activeLiveSessionId, 'live-gw2', 'gw-1 的迟到 resume 绝不可覆写已切换到 gw-2 的 activeLiveSessionId');
});

test('openBotChat 与 resolveActiveLiveSessionId 边界分支覆盖：localStorage 同步、stub 不同步纠偏、空 sessionId 与有效 liveId 复用', async () => {
  // 1. localStorage 存在且 selectSession 未同步修改 state 时，openBotChat 自动纠偏 state 并写入 localStorage
  const lsStore = new Map();
  const prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => lsStore.get(k) ?? null,
      setItem: (k, v) => { lsStore.set(k, String(v)); },
    },
  });
  try {
    const h = createWiredSwitchHarness();
    h.botForeverChatCache.set('gw-1:flux-probe-bot', 'fc-ls');
    let focusChanges = 0;
    const stubSvc = createProfileManagementService({
      getState: () => h.state,
      getGatewayClient: () => null,
      getClientForGateway: () => null,
      onActiveFocusChanged: () => { focusChanges += 1; },
      render: () => {},
      t: (k) => k,
      describeRpcError: (e) => String(e),
      botActivityStore: { updateLatestActivity: () => {}, withActivityMap: (fn) => fn(new Map()) },
      unreadBotNames: new Set(),
      activityTransitionTracker: new ActivityTransitionTracker(),
      sessionMessagesCache: h.sessionMessagesCache,
      syncProfileLastMessages: () => {},
      applyColdStartFocus: async () => {},
      cancelColdStartFocus: () => {},
      fetchSessions: async () => {},
      fetchModelOptions: async () => {},
      selectSession: async () => {},
      openGroupRoom: async () => {},
      restoreComposerFocus: () => {},
      disarmRollbackOnLeave: () => {},
      persistAgentsToCache: () => {},
      persistAvatarCache: () => {},
      botForeverChatCache: h.botForeverChatCache,
      nextLoadMessagesGeneration: () => 1,
      getCurrentLoadMessagesGeneration: () => 1,
    });
    // 让 activeFocus 已经是目标 Bot 但 activeSessionId 尚未对齐，覆盖 focusSynced 全链路
    h.state.activeFocus = { type: 'bot', botName: 'flux-probe-bot', gatewayId: 'gw-1' };
    h.state.activeSessionId = 'different-sid';
    await stubSvc.openBotChat('flux-probe-bot', 'gw-1');
    assert.equal(lsStore.get('hermes_flux_profile'), 'flux-probe-bot');
    assert.equal(lsStore.get('hermes_aura_profile'), 'flux-probe-bot');
    assert.equal(h.state.activeSessionId, 'fc-ls');
    assert.equal(focusChanges, 1);
  } finally {
    if (prevLs) {
      Object.defineProperty(globalThis, 'localStorage', prevLs);
    } else {
      delete globalThis.localStorage;
    }
  }

  // 2. resolveActiveLiveSessionId: activeSessionId 为空但残留 activeLiveSessionId 时返回空串；有效 liveId 直接命中复用
  const reg = new SessionHandleRegistry();
  reg.register({ storedId: 'sess-ok', liveId: 'live-ok' });
  const emptySidState = {
    activeFocus: { type: 'bot', botName: 'b1' },
    activeGatewayId: '',
    activeSessionId: '',
    activeLiveSessionId: 'stale-live',
    gatewayCount: 1,
    sessions: [],
    profileName: 'b1',
  };
  assert.equal(
    await resolveActiveLiveSessionId({
      getState: () => emptySidState,
      resolveClient: () => null,
      sessionHandleRegistry: reg,
      getGeneration: () => 1,
      describeRpcError: (e) => String(e),
    }),
    'stale-live',
  );
  const validState = {
    activeFocus: { type: 'bot', botName: 'b1' },
    activeGatewayId: '',
    activeSessionId: 'sess-ok',
    activeLiveSessionId: 'live-ok',
    gatewayCount: 1,
    sessions: [],
    profileName: 'b1',
  };
  assert.equal(
    await resolveActiveLiveSessionId({
      getState: () => validState,
      resolveClient: () => null,
      sessionHandleRegistry: reg,
      getHandleRegistry: () => reg,
      getGeneration: () => 1,
      describeRpcError: (e) => String(e),
    }),
    'live-ok',
  );
});

test('planSessionLoadMerge & MessageLoadingService: 昨天陈旧浏览器持久缓存绝不能盖住今天最新的 Bot 对话', async () => {
  // 1a. 非单调 firstParsed.rowId <= lastDurable.rowId，但 lastParsed.rowId > lastDurable.rowId 且无重合时采用最新服务端窗口
  const yesterdayHighId = Array.from({ length: 6 }, (_, i) => ({
    id: `row-${10 + i}`,
    rowId: 10 + i,
    role: 'assistant',
  }));
  assert.deepEqual(
    planSessionLoadMerge(
      [{ id: 'new-low', rowId: 2 }, { id: 'new-high', rowId: 50 }],
      yesterdayHighId,
      false,
    ).map((m) => m.id),
    ['new-low', 'new-high'],
  );

  // 1b. fromPersistentCache=true 且无重合（含 session.resume 无 rowId 场景）时必须采用今日权威列表
  assert.deepEqual(
    planSessionLoadMerge(
      [{ id: 'today-1', role: 'user' }, { id: 'today-2', role: 'assistant' }],
      yesterdayHighId,
      false,
      { fromPersistentCache: true },
    ).map((m) => m.id),
    ['today-1', 'today-2'],
  );

  // 2. MessageLoadingService 端到端测试（REST 路径 & session.resume 兜底路径）：剔除昨日持久缓存并用今日消息刷新缓存
  const runStaleCacheScenario = async ({ useResumeFallback }) => {
    const cacheService = new CacheService(new MemoryCacheStore(), { sessionCap: 20, messageCap: 100 });
    const cacheRef = {
      gatewayId: 'gw-1',
      profile: 'flux-probe-bot',
      channel: 'session',
      channelId: 'fc-bot',
    };
    await cacheService.appendRows(
      cacheRef,
      Array.from({ length: 6 }, (_, i) => ({
        gatewayId: 'gw-1',
        profile: 'flux-probe-bot',
        channel: 'session',
        channelId: 'fc-bot',
        orderKey: i + 1,
        displaySeq: i + 1,
        role: 'assistant',
        text: `yesterday-${i + 1}`,
        timestamp: 1700000000000 + i * 1000,
        status: 'complete',
      })),
    );

    const client = {
      fetchSessionMessages: async () =>
        useResumeFallback
          ? { status: 'error', error: 'rest disabled' }
          : {
              status: 'success',
              messages: [
                { row_id: 101, role: 'user', content: 'today-1', timestamp: '2026-11-30T10:00:00Z' },
                { row_id: 102, role: 'assistant', content: 'today-2', timestamp: '2026-11-30T10:01:00Z' },
              ],
            },
      call: async (method) => {
        if (method === 'session.resume') {
          return useResumeFallback
            ? {
                session_id: 'live-today',
                stored_session_id: 'fc-bot',
                messages: [
                  { id: 'res-1', role: 'user', content: 'today-resume-1' },
                  { id: 'res-2', role: 'assistant', content: 'today-resume-2' },
                ],
              }
            : { session_id: 'live-today', stored_session_id: 'fc-bot' };
        }
        return {};
      },
    };

    const state = {
      gatewayCount: 2,
      activeGatewayId: 'gw-1',
      activeSessionId: 'fc-bot',
      activeLiveSessionId: '',
      activeFocus: { type: 'bot', botName: 'flux-probe-bot', gatewayId: 'gw-1' },
      profileName: 'flux-probe-bot',
      profiles: [{ name: 'flux-probe-bot', displayName: 'Flux Probe Bot', gatewayId: 'gw-1' }],
      sessions: [],
      archivedSessions: [],
      messages: [],
      hasOlderMessages: false,
      sessionCwds: {},
    };
    const gw1Registry = new SessionHandleRegistry();
    const msgCache = new Map();
    const svc = createMessageLoadingService({
      getState: () => state,
      getGatewayClient: () => client,
      getClientForGateway: () => client,
      getSessionHandleRegistryForGateway: () => gw1Registry,
      defaultSessionHandleRegistry: gw1Registry,
      cacheService,
      botActivityStore: { withActivityMap: (fn) => fn(new Map()), persist: () => {} },
      botForeverChatCache: new Map([['gw-1:flux-probe-bot', 'fc-bot']]),
      sessionMessagesCache: msgCache,
      sessionPreviewCache: new Map(),
      persistSessionPreviewCache: () => {},
      render: () => {},
      syncPromptNavigatorMeta: () => {},
      syncPromptNavigatorFromScroll: () => {},
      scrollStreamToBottom: () => {},
      setPendingScrollToBottom: () => {},
      isStreamNearBottom: () => false,
      captureStreamAnchor: () => null,
      applyStreamAnchor: () => {},
      getMessageWindowStart: () => 0,
      setMessageWindowStart: () => {},
      getMessageWindowEnd: () => 30,
      setMessageWindowEnd: () => {},
      setMessageWindowUserExpanded: () => {},
      hostedRoomIds: new Set(),
      formatSessionTime: () => '10:00',
      formatTimestamp: () => '10:00',
      persistMessagesToCache: (ref, msgs, fenceMax) => persistMessagesToCache(ref, msgs, fenceMax, cacheService),
      syncProfileLastMessages: () => {},
      persistSessionsToCache: () => {},
      isGroupConversationActive: () => false,
      getActiveStreamingStoredSessionId: () => null,
      activeRunningSessionIds: new Set(),
      activityTransitionTracker: new ActivityTransitionTracker(),
      getGeneration: () => 1,
    });

    await svc.loadMessages('fc-bot', 'flux-probe-bot', 'gw-1');
    await Promise.resolve();

    if (useResumeFallback) {
      assert.deepEqual(state.messages.map((m) => m.content), ['today-resume-1', 'today-resume-2']);
      const remaining = await cacheService.openChannel(cacheRef, 100);
      assert.equal(remaining.rows.length, 0, '昨日陈旧持久缓存通道必须已被彻底清理');
    } else {
      assert.deepEqual(state.messages.map((m) => m.content), ['today-1', 'today-2']);
      const remaining = await cacheService.openChannel(cacheRef, 100);
      assert.deepEqual(remaining.rows.map((r) => r.orderKey), [102, 101]);
    }
  };

  await runStaleCacheScenario({ useResumeFallback: false });
  await runStaleCacheScenario({ useResumeFallback: true });
});

test('warmBotForeverChats: 时钟串或过期消息时间戳绝不会覆盖更新活动或伪造 Date.now() 导致列表乱序', async () => {
  const actMap = new Map([['gw-1:bot-older', { lastMessage: 'newer', timestamp: 2000000000000 }]]);
  const updated = [];
  const state = {
    gatewayCount: 2,
    activeGatewayId: 'gw-1',
    activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gw-1' },
    profiles: [
      { name: 'bot-clock', displayName: 'Clock', gatewayId: 'gw-1' },
      { name: 'bot-older', displayName: 'Older', gatewayId: 'gw-1' },
      { name: 'bot-fresh', displayName: 'Fresh', gatewayId: 'gw-1' },
    ],
    sessions: [],
    messages: [],
  };
  const foreverByBot = new Map([
    ['bot-clock', 'fc-clock'],
    ['bot-older', 'fc-older'],
    ['bot-fresh', 'fc-fresh'],
  ]);
  const msgBySid = new Map([
    ['fc-clock', { content: 'clock reply', timestamp: '14:23' }],
    ['fc-older', { content: 'older reply', timestamp: 1700000000 }],
    ['fc-fresh', { content: 'fresh reply', timestamp: 1800000000 }],
  ]);
  const client = {
    request: async (method, params) => {
      if (method === 'session.list') {
        const sid = foreverByBot.get(params.profile);
        return { sessions: sid ? [{ id: sid, title: 'Bot Chat', hidden: true }] : [] };
      }
      return {};
    },
    fetchSessionMessages: async (sid) => ({
      status: 'success',
      messages: [msgBySid.get(sid)],
    }),
  };

  const svc = createProfileManagementService({
    getState: () => state,
    getGatewayClient: () => client,
    getClientForGateway: () => client,
    render: () => {},
    t: (k) => k,
    describeRpcError: (e) => String(e),
    botActivityStore: {
      withActivityMap: (fn) => fn(actMap),
      updateLatestActivity: (bot, text, ts, gw) => { updated.push({ bot, text, ts, gw }); },
    },
    unreadBotNames: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker(),
    sessionMessagesCache: new Map(),
    syncProfileLastMessages: () => {},
    applyColdStartFocus: async () => {},
    cancelColdStartFocus: () => {},
    fetchSessions: async () => {},
    fetchModelOptions: async () => {},
    selectSession: async () => {},
    openGroupRoom: async () => {},
    restoreComposerFocus: () => {},
    disarmRollbackOnLeave: () => {},
    persistAgentsToCache: () => {},
    persistAvatarCache: () => {},
    botForeverChatCache: new Map(),
    nextLoadMessagesGeneration: () => 1,
    getCurrentLoadMessagesGeneration: () => 1,
  });

  await svc.warmBotForeverChats(state.profiles, client);
  assert.deepEqual(updated, [
    { bot: 'bot-fresh', text: 'fresh reply', ts: 1800000000000, gw: 'gw-1' },
  ]);
});

test('planSessionLoadMerge: 旧缓存与今日权威窗口无重合时必须让今日胜出', () => {
  const day = (y, m, d, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min, 0);
  const yesterdayCache = Array.from({ length: 6 }, (_, i) => ({
    id: `old-${i}`,
    rowId: 10 + i,
    rawTimestamp: day(2026, 10, 12, 4, 54) + i * 1000,
  }));
  const todayWindow = [
    { id: 'today-1', rowId: 101, rawTimestamp: day(2026, 11, 30, 13, 2) },
    { id: 'today-2', rowId: 102, rawTimestamp: day(2026, 11, 30, 13, 2) + 3500 },
  ];

  // 内存缓存命中路径（fromPersistentCache=false）也必须按新旧裁决，而不是无脑保留旧缓存
  assert.deepEqual(
    planSessionLoadMerge(todayWindow, yesterdayCache, false).map((m) => m.id),
    ['today-1', 'today-2'],
    '今日权威窗口更新时必须覆盖昨天的本地缓存',
  );

  // 反向：权威窗口比本地缓存旧时，必须保留本地（不能把用户刚发的内容丢掉）
  const olderWindow = [
    { id: 'older-1', rowId: 2, rawTimestamp: day(2026, 10, 10, 1, 0) },
  ];
  assert.deepEqual(
    planSessionLoadMerge(olderWindow, yesterdayCache, false).map((m) => m.id),
    yesterdayCache.map((m) => m.id),
    '权威窗口更旧时必须保留本地更新内容',
  );

  // 无时间戳可用时保持旧语义，避免误判
  assert.deepEqual(
    planSessionLoadMerge([{ id: 'no-ts-1' }], [{ id: 'no-ts-0' }, { id: 'no-ts-0b' }], false).map((m) => m.id),
    ['no-ts-0', 'no-ts-0b'],
    '两侧都无法解析时间时保持原有保留本地策略',
  );
});
