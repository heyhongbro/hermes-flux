/**
 * 移动端热启动（后台切回前台）流式/思考会话恢复端到端集成测试
 * (packages/desktop/__tests__/unit/mobile-hot-resume-streaming.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveStreamRegistry, SessionHandleRegistry, TokenCoalescer } from '@hermes-flux/core';
import { createAppBootstrap } from '../../dist/renderer/bootstrap/appBootstrap.mjs';
import { createGatewayEventDispatcher } from '../../dist/renderer/gateway/gatewayEventDispatcher.mjs';
import { GATEWAY_REGISTRY_STORAGE_KEY } from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import {
  createAppBootstrapGatewayHandlers,
  createDesktopMultiGatewayWiring,
} from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';
import { createForegroundSyncCoordinator } from '../../dist/renderer/services/foregroundSyncCoordinator.mjs';
import { createMessageLoadingService } from '../../dist/renderer/services/messageLoadingService.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';

async function flushMicrotasks(rounds = 14) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setImmediate(resolve));
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function createDomEnvironment() {
  const winListeners = new Map();
  const docListeners = new Map();
  const addTo = (map, type, fn) => {
    const list = map.get(type) ?? [];
    list.push(fn);
    map.set(type, list);
  };
  const removeFrom = (map, type, fn) => {
    map.set(
      type,
      (map.get(type) ?? []).filter((f) => f !== fn),
    );
  };
  const emitWin = (type, detail) => {
    const ev = detail !== undefined ? { type, detail } : { type };
    for (const fn of [...(winListeners.get(type) ?? [])]) {
      fn(ev);
    }
  };
  const doc = {
    visibilityState: 'visible',
    documentElement: {
      dataset: {},
      style: { setProperty() {}, removeProperty() {} },
    },
    addEventListener: (t, fn) => addTo(docListeners, t, fn),
    removeEventListener: (t, fn) => removeFrom(docListeners, t, fn),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    addEventListener: (t, fn) => addTo(winListeners, t, fn),
    removeEventListener: (t, fn) => removeFrom(winListeners, t, fn),
    hermesMobile: { platform: 'android' },
  };
  return { doc, win, emitWin };
}

function setupManualWebSocketHarness(handlers) {
  const sockets = [];
  class ManualSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.closed = false;
      this.sent = [];
      this.onopen = null;
      this.onmessage = null;
      this.onclose = null;
      this.onerror = null;
      sockets.push(this);
      if (handlers.autoOpen?.(this)) {
        queueMicrotask(() => {
          if (!this.closed) {
            this.readyState = 1;
            this.onopen?.();
          }
        });
      }
    }

    openNow() {
      this.readyState = 1;
      this.onopen?.();
    }

    send(raw) {
      const frame = JSON.parse(raw);
      this.sent.push(frame);
      if (frame.id == null) return;
      const custom = handlers.onRpc?.(this, frame);
      if (custom === 'drop') {
        return;
      }
      queueMicrotask(() => {
        if (this.closed) return;
        const result = custom !== undefined ? custom : { ok: true, pong: true };
        this.onmessage?.({
          data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }),
        });
      });
    }

    pushEvent(params) {
      this.onmessage?.({
        data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params }),
      });
    }

    close(code = 1000, reason = 'closed') {
      if (this.closed) return;
      this.closed = true;
      this.readyState = 3;
      this.onclose?.({ code, reason });
    }
  }
  return { sockets, ManualSocket };
}

function createRestFetchHandler(getMessages) {
  return async (req) => {
    if (req.path.includes('/sessions/') && req.path.endsWith('/messages')) {
      const messages = getMessages();
      return { messages, pagination: { returned: messages.length, total: messages.length } };
    }
    return {};
  };
}

function assembleMultiGatewayMobileStack(opts) {
  const state = createInitialState({ platform: 'android' });
  state.gatewayUrl = 'http://127.0.0.1:9119';
  state.activeGatewayId = 'gw-a';
  state.gatewayCount = 2;
  state.activeSessionId = 'sess-1';
  state.activeLiveSessionId = 'live-1';
  state.isStreaming = true;
  state.activeFocus = { type: 'session', sessionId: 'sess-1', gatewayId: 'gw-a' };
  state.sessions = [
    { id: 'sess-1', title: 'Streaming Task', botName: 'default', preview: '', timestamp: 1000, gatewayId: 'gw-a' },
  ];
  state.messages = [
    { id: 'u1', gatewayId: 'gw-a', role: 'user', content: 'analyze bug', timestamp: '12:00' },
    { id: 'ast-1', gatewayId: 'gw-a', role: 'assistant', content: 'prefix-', timestamp: '12:00' },
  ];

  const sessionMessagesCache = new Map([['gw-a::sess-1', [...state.messages]]]);
  const flushedTokens = [];
  const tokenCoalescer = new TokenCoalescer((map) => {
    for (const [messageId, entry] of map.entries()) {
      flushedTokens.push({ messageId, content: entry.content, thought: entry.thought });
      const msg = state.messages.find((m) => m.id === messageId);
      if (msg) {
        if (entry.content) msg.content += entry.content;
        if (entry.thought) msg.thought = (msg.thought || '') + entry.thought;
      }
    }
  }, { cadence: false });

  const defaultHandleRegistry = new SessionHandleRegistry();
  const fallbackStreamRegistry = new LiveStreamRegistry();
  const activeRunningSessionIds = new Set(['gw-a::sess-1']);
  const unreadSessionIds = new Set();
  const activeRunningBotNames = new Set();
  const unreadBotNames = new Set();
  const activeRunningGroupRoomIds = new Set();
  const unreadGroupRoomIds = new Set();
  const forceSyncCalls = [];
  const connectedHookCalls = [];

  let activeStreamingMessageId = 'ast-1';
  let activeStreamingStoredSessionId = 'sess-1';
  let activeStreamingLiveId = 'live-1';
  let activeStreamingBotName = null;
  let turnStartedSessionId = 'sess-1';
  let gatewayClient = null;

  const desktopApi = {
    authenticateGateway: async (cfg) => ({
      ok: true,
      latency: 2,
      ticket: cfg.url.includes('9119') ? 'tk-a' : 'tk-b',
      message: 'ok',
    }),
    httpProxy: createRestFetchHandler(opts.getRestMessages),
  };

  let dispatcher = null;
  let foregroundSync = null;

  const multiGateway = createDesktopMultiGatewayWiring({
    getState: () => state,
    getDesktopApi: () => desktopApi,
    getFallbackHandleRegistry: () => defaultHandleRegistry,
    getFallbackLiveStreamRegistry: () => fallbackStreamRegistry,
    onPrimaryClientChange: (c) => {
      gatewayClient = c;
    },
    onMultiGatewayConnected: (gwId, isFirstOnline, trigger) => {
      connectedHookCalls.push({ gwId, isFirstOnline, trigger });
      void foregroundSync?.syncOnConnected(trigger);
    },
    onForwardSlotEvent: (params, gwId) => dispatcher?.handleGatewayEvent(params, gwId),
    render: () => {},
  });

  const messageLoading = createMessageLoadingService({
    getState: () => state,
    getGatewayClient: () => multiGateway.coordinator.resolveActiveClient(gatewayClient),
    getClientForGateway: multiGateway.coordinator.resolveClient,
    render: () => {},
    sessionMessagesCache,
    cacheService: {
      openChannel: async () => ({ rows: [], fenceMax: 0 }),
      readOlderRows: async () => [],
      dropChannel: async () => {},
      applyRemoteWindow: async () => {},
    },
    persistMessagesToCache: () => {},
    syncPromptNavigatorMeta: () => {},
    syncPromptNavigatorFromScroll: () => {},
    scrollStreamToBottom: () => {},
    setPendingScrollToBottom: () => {},
    isStreamNearBottom: () => true,
    captureStreamAnchor: () => ({}),
    applyStreamAnchor: () => {},
    getMessageWindowStart: () => 0,
    setMessageWindowStart: () => {},
    getMessageWindowEnd: () => 30,
    setMessageWindowEnd: () => {},
    setMessageWindowUserExpanded: () => {},
    setCanvasStructureDirty: () => {},
    setSuppressPinBottomOnce: () => {},
    isGroupConversationActive: () => false,
    hostedRoomIds: new Set(),
    formatSessionTime: () => '12:00',
    formatTimestamp: () => '12:00',
    botActivityStore: { withActivityMap: (fn) => fn(new Map()), persist: () => {} },
    botForeverChatCache: new Map(),
    sessionPreviewCache: new Map(),
    persistSessionPreviewCache: () => {},
    getActiveStreamingStoredSessionId: () => activeStreamingStoredSessionId,
    getLiveStreamRegistry: () => fallbackStreamRegistry,
    getLiveStreamRegistryForGateway: multiGateway.coordinator.getLiveStreamRegistry,
    defaultSessionHandleRegistry: defaultHandleRegistry,
    getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry,
    activeRunningSessionIds,
    activityTransitionTracker: { clear() {}, recordCompleted() {} },
  });

  dispatcher = createGatewayEventDispatcher({
    getState: () => state,
    getGatewayClient: () => gatewayClient,
    getClientForGateway: multiGateway.coordinator.resolveClient,
    getCurrentTicket: () => 'tk-a',
    setCurrentTicket: () => {},
    getDesktopApi: () => desktopApi,
    getEffectiveUrl: (u) => u || '',
    testConnection: async () => ({ ok: true, latency: 1, ticket: 'tk-a', message: 'ok' }),
    completeEntityTurn: (_domain, running, _unread, entityId) => {
      running.delete(entityId);
    },
    getSessionHandleRegistry: () => defaultHandleRegistry,
    getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry,
    getLiveStreamRegistry: () => fallbackStreamRegistry,
    getLiveStreamRegistryForGateway: multiGateway.coordinator.getLiveStreamRegistry,
    getSessionMessagesCache: () => sessionMessagesCache,
    getTokenCoalescer: () => tokenCoalescer,
    getActivityTransitionTracker: () => ({ clear() {}, clearAll() {} }),
    getBotActivityStore: () => ({ updateLatestActivity() {} }),
    getCacheService: () => ({ truncate: async () => {} }),
    getActiveRunningSessionIds: () => activeRunningSessionIds,
    getUnreadSessionIds: () => unreadSessionIds,
    getActiveRunningBotNames: () => activeRunningBotNames,
    getUnreadBotNames: () => unreadBotNames,
    getActiveRunningGroupRoomIds: () => activeRunningGroupRoomIds,
    getUnreadGroupRoomIds: () => unreadGroupRoomIds,
    getActiveStreamingContext: () => ({
      activeStreamingMessageId,
      activeStreamingStoredSessionId,
      activeStreamingLiveId,
      activeStreamingBotName,
    }),
    setActiveStreamingContext: (ctx) => {
      if ('activeStreamingMessageId' in ctx) activeStreamingMessageId = ctx.activeStreamingMessageId ?? null;
      if ('activeStreamingStoredSessionId' in ctx) activeStreamingStoredSessionId = ctx.activeStreamingStoredSessionId ?? null;
      if ('activeStreamingLiveId' in ctx) activeStreamingLiveId = ctx.activeStreamingLiveId ?? null;
      if ('activeStreamingBotName' in ctx) activeStreamingBotName = ctx.activeStreamingBotName ?? null;
    },
    getTurnStartedSessionId: () => turnStartedSessionId,
    setTurnStartedSessionId: (id) => {
      turnStartedSessionId = id;
    },
    stopProfileAutoRefresh: () => {},
    startProfileAutoRefresh: () => {},
    stopAllGroupPollers: () => {},
    clearTransitionRefreshTimer: () => {},
    clearSessionsRefreshTimer: () => {},
    scheduleSessionsRefresh: () => {},
    persistTurnToCache: () => {},
    persistSessionsToCache: () => {},
    syncProfileLastMessages: () => {},
    syncAgentPresence: () => {},
    scheduleToolPatch: () => {},
    stopRunningToolTimers: () => {},
    setMessageContent: (mid, content) => {
      const target = state.messages.find((m) => m.id === mid);
      if (target) target.content = content;
    },
    toStoredSessionId: (id) => id || null,
    applyColdStartFocus: async () => {},
    fetchProfiles: async () => {},
    fetchSessions: async () => {},
    fetchGroupRooms: async () => {},
    fetchModelOptions: async () => {},
    fetchProjects: async () => {},
    prefetchSlashCatalog: async () => {},
    armTurnWatchdog: () => {},
    feedTurnWatchdog: () => {},
    disarmTurnWatchdog: () => {},
    clearPresenceTerminal: () => {},
    armPresenceTerminal: () => {},
    setTimedDockNotice: () => {},
    isStreamNearBottom: () => true,
    setPendingScrollToBottom: () => {},
    refreshActiveSession: (o) => messageLoading.refreshActiveSession(o),
    onForceSyncMessageList: (force) => forceSyncCalls.push(Boolean(force)),
    render: () => {},
    t: (k) => k,
  });

  foregroundSync = createForegroundSyncCoordinator({
    getState: () => state,
    render: () => {},
    fetchProfiles: async () => {},
    fetchSessions: async () => {},
    fetchGroupRooms: async () => {},
    prefetchSlashCatalog: async () => {},
    fetchModelOptions: async () => {},
    fetchProjects: async () => {},
    refreshActiveSession: messageLoading.refreshActiveSession.bind(messageLoading),
    refreshGroupRoomLog: async () => {},
    openBotChat: async () => {},
    getActiveViewContext: () => ({
      isMobile: true,
      mobilePane: 'stage',
      homeTab: 'chats',
      botSubpage: null,
      settingsOpen: false,
      settingsSubpage: null,
    }),
    hasUnsavedBotDrafts: () => false,
    now: opts.now,
    quietSyncDelayMs: 5000,
    syncedFlashMs: 5000,
  });

  messageLoading.setReconnectHooks({
    onReconnectStillStreaming: dispatcher.resumeReconnectStreaming,
    onReconnectStreamFinished: dispatcher.finishReconnectStreaming,
    onActiveTurnDiscovered: dispatcher.attachLiveTurnFromResume,
    onForceSyncMessageList: (force) => forceSyncCalls.push(Boolean(force)),
  });

  const bootstrapHandlers = createAppBootstrapGatewayHandlers({
    multiGateway,
    syncOnResumeAlive: () => foregroundSync.syncOnResumeAlive(),
  });

  const bootstrap = createAppBootstrap({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => undefined,
    getGatewayClient: () => multiGateway.coordinator.resolveActiveClient(gatewayClient),
    connect: () => bootstrapHandlers.connect(),
    restoreCacheToState: async () => {},
    refreshProfilesFromServer: async () => {},
    onWakeOrRetry: (reason) => bootstrapHandlers.onWakeOrRetry(reason),
    onAppPause: foregroundSync.onAppPause,
    onNetworkOffline: () => multiGateway.markNetworkOffline(),
    syncSystemWindow: async () => {},
    fontPreferences: { family: 'sans-serif', size: 14 },
    logBoot: () => {},
  });

  return {
    state,
    multiGateway,
    dispatcher,
    foregroundSync,
    tokenCoalescer,
    bootstrap,
    flushedTokens,
    forceSyncCalls,
    connectedHookCalls,
  };
}

test('Scenario 1: 多网关热启动重连期间会话仍在思考/流式输出，自动 session.resume 续流并接收后续 delta', async () => {
  const prevWs = globalThis.WebSocket;
  const prevLs = globalThis.localStorage;
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNav = globalThis.navigator;

  const { doc, win, emitWin } = createDomEnvironment();
  globalThis.document = doc;
  globalThis.window = win;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: createMemoryStorage({
      [GATEWAY_REGISTRY_STORAGE_KEY]: JSON.stringify([
        { id: 'gw-a', name: 'Alpha', url: 'http://127.0.0.1:9119' },
        { id: 'gw-b', name: 'Beta', url: 'http://127.0.0.1:9120' },
      ]),
    }),
  });

  const resumeCalls = [];
  const { sockets, ManualSocket } = setupManualWebSocketHarness({
    autoOpen: () => true,
    onRpc: (sock, frame) => {
      if (frame.method === 'session.resume') {
        resumeCalls.push({ url: sock.url, params: frame.params });
        return {
          session_id: 'live-2',
          stored_session_id: 'sess-1',
          running: true,
          inflight: { streaming: true, user: 'analyze bug', assistant: 'prefix-and-new-text' },
          info: { profile_name: 'default' },
        };
      }
      return undefined;
    },
  });
  globalThis.WebSocket = ManualSocket;

  const stack = assembleMultiGatewayMobileStack({
    getRestMessages: () => [],
    now: () => 10_000,
  });
  const cleanupListeners = stack.bootstrap.setupGlobalEventListeners();

  try {
    await stack.multiGateway.bootstrap();
    await flushMicrotasks();

    // 1. 注册 gw-a 在途流，以及 gw-b 隔离句柄（校验 INV-MULTIGW-01 不被跨槽擦除）
    const regA = stack.multiGateway.coordinator.getLiveStreamRegistry('gw-a');
    const handleRegA = stack.multiGateway.coordinator.getHandleRegistry('gw-a');
    const handleRegB = stack.multiGateway.coordinator.getHandleRegistry('gw-b');
    handleRegA.register({ storedId: 'sess-1', liveId: 'live-1' });
    handleRegB.register({ storedId: 'sess-b', liveId: 'live-b' });
    regA.registerStream({
      storedSessionId: 'sess-1',
      liveSessionId: 'live-1',
      messageId: 'ast-1',
      origin: 'local',
      initialContent: 'prefix-',
    });
    assert.equal(stack.connectedHookCalls.at(-1)?.trigger, 'connected');

    // 2. 切后台并断开 gw-a WebSocket（模拟移动端切后台冻结断链）
    emitWin('hermes-mobile-pause');
    const sockA1 = sockets.find((s) => s.url.includes('9119'));
    assert.ok(sockA1);
    sockA1.close(1006, 'mobile-background-suspend');
    await flushMicrotasks();

    assert.equal(handleRegA.getRegisteredLiveId('sess-1'), null, 'gw-a 断线必须清理 gw-a 句柄注册表');
    assert.equal(stack.state.activeLiveSessionId, '', 'gw-a 断线必须清空聚焦会话 activeLiveSessionId');
    assert.equal(handleRegB.getRegisteredLiveId('sess-b'), 'live-b', 'gw-b 句柄必须保持物理隔离不受影响');

    // 3. 热启动回前台，gw-a 重建连接
    resumeCalls.length = 0;
    stack.forceSyncCalls.length = 0;
    emitWin('hermes-mobile-resume');
    await flushMicrotasks();

    const sockA2 = sockets.filter((s) => s.url.includes('9119')).at(-1);
    assert.ok(sockA2 && sockA2 !== sockA1, '热启动必须建立新的 gw-a WebSocket');
    assert.equal(stack.connectedHookCalls.at(-1)?.gwId, 'gw-a');
    assert.equal(stack.connectedHookCalls.at(-1)?.trigger, 'reconnected');

    assert.equal(resumeCalls.length, 1, '重连后必须自动调用 session.resume 对账并续订新连接下行');
    assert.equal(resumeCalls[0].params.session_id, 'sess-1');
    assert.equal(resumeCalls[0].params.omit_messages, true);
    assert.equal(stack.state.activeLiveSessionId, 'live-2');
    assert.equal(stack.state.messages[1].content, 'prefix-and-new-text');
    assert.equal(stack.forceSyncCalls.includes(true), true);

    // 4. 新 WS 上继续推送 message.delta(session_id='live-2')，无需退出重进即可实时流式输出
    sockA2.pushEvent({
      type: 'message.delta',
      session_id: 'live-2',
      payload: { text: '-more-delta', turn_id: 't1', segment: 0, offset: 'prefix-and-new-text'.length },
    });
    stack.tokenCoalescer.flush();
    assert.equal(stack.state.messages[1].content, 'prefix-and-new-text-more-delta');
    assert.equal(regA.getBySession('sess-1')?.accumulatedText, 'prefix-and-new-text-more-delta');
  } finally {
    cleanupListeners();
    stack.foregroundSync.dispose();
    stack.tokenCoalescer.clear();
    stack.multiGateway.runtime.dispose();
    if (prevWs === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = prevWs;
    if (prevLs === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLs });
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }
});

test('Scenario 2: 多网关热启动重连期间服务端回合已在后台结束，自动清理流态并刷新权威结果', async () => {
  const prevWs = globalThis.WebSocket;
  const prevLs = globalThis.localStorage;
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNav = globalThis.navigator;

  const { doc, win, emitWin } = createDomEnvironment();
  globalThis.document = doc;
  globalThis.window = win;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: createMemoryStorage({
      [GATEWAY_REGISTRY_STORAGE_KEY]: JSON.stringify([
        { id: 'gw-a', name: 'Alpha', url: 'http://127.0.0.1:9119' },
        { id: 'gw-b', name: 'Beta', url: 'http://127.0.0.1:9120' },
      ]),
    }),
  });

  const { sockets, ManualSocket } = setupManualWebSocketHarness({
    autoOpen: () => true,
    onRpc: (_sock, frame) => {
      if (frame.method === 'session.resume') {
        return {
          session_id: 'live-2',
          stored_session_id: 'sess-1',
          running: false,
          info: { profile_name: 'default' },
        };
      }
      return undefined;
    },
  });
  globalThis.WebSocket = ManualSocket;

  const stack = assembleMultiGatewayMobileStack({
    getRestMessages: () => [
      { id: '1', row_id: 1, role: 'user', content: 'analyze bug', timestamp: 1000 },
      { id: '2', row_id: 2, role: 'assistant', content: 'final completed answer', timestamp: 2000 },
    ],
    now: () => 20_000,
  });
  const cleanupListeners = stack.bootstrap.setupGlobalEventListeners();

  try {
    await stack.multiGateway.bootstrap();
    await flushMicrotasks();

    const regA = stack.multiGateway.coordinator.getLiveStreamRegistry('gw-a');
    regA.registerStream({
      storedSessionId: 'sess-1',
      liveSessionId: 'live-1',
      messageId: 'ast-1',
      origin: 'local',
      initialContent: 'prefix-',
    });

    emitWin('hermes-mobile-pause');
    sockets.find((s) => s.url.includes('9119')).close(1006, 'bg-close');
    await flushMicrotasks();

    stack.forceSyncCalls.length = 0;
    emitWin('hermes-mobile-resume');
    await flushMicrotasks();

    assert.equal(stack.state.isStreaming, false, '后台已完成时必须收口 isStreaming');
    assert.equal(regA.hasSession('sess-1'), false, '后台已完成时必须移除在途流');
    assert.equal(stack.state.messages.at(-1)?.content, 'final completed answer');
    assert.equal(stack.forceSyncCalls.includes(true), true);
  } finally {
    cleanupListeners();
    stack.foregroundSync.dispose();
    stack.tokenCoalescer.clear();
    stack.multiGateway.runtime.dispose();
    if (prevWs === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = prevWs;
    if (prevLs === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLs });
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }
});

test('Scenario 3: 单网关热启动 WS 仍存活 (resume-alive) 且在 3000ms 内切回，不被节流并触发 checkLiveTurn 续流', async () => {
  const prevWs = globalThis.WebSocket;
  const prevLs = globalThis.localStorage;
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNav = globalThis.navigator;

  const { doc, win, emitWin } = createDomEnvironment();
  globalThis.document = doc;
  globalThis.window = win;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: createMemoryStorage({
      [GATEWAY_REGISTRY_STORAGE_KEY]: JSON.stringify([
        { id: '__default__', name: 'Default', url: 'http://127.0.0.1:9119' },
      ]),
    }),
  });

  const resumeCalls = [];
  const { sockets, ManualSocket } = setupManualWebSocketHarness({
    autoOpen: () => true,
    onRpc: (_sock, frame) => {
      if (frame.method === 'session.resume') {
        resumeCalls.push(frame.params);
        return {
          session_id: 'live-1',
          stored_session_id: 'sess-1',
          running: true,
          inflight: { streaming: true, user: 'think hard', assistant: 'reconciled-stream' },
          info: { profile_name: 'default' },
        };
      }
      return undefined;
    },
  });
  globalThis.WebSocket = ManualSocket;

  const state = createInitialState({ platform: 'android' });
  state.gatewayUrl = 'http://127.0.0.1:9119';
  state.activeGatewayId = '__default__';
  state.gatewayCount = 1;
  state.activeSessionId = 'sess-1';
  state.activeLiveSessionId = 'live-1';
  state.isStreaming = true;
  state.activeFocus = { type: 'session', sessionId: 'sess-1', gatewayId: '__default__' };
  state.sessions = [{ id: 'sess-1', gatewayId: '__default__', title: 'Think Task', botName: 'default', preview: '', timestamp: 1000 }];
  state.messages = [
    { id: 'u1', gatewayId: '__default__', role: 'user', content: 'think hard', timestamp: '12:00' },
    { id: 'ast-1', gatewayId: '__default__', role: 'assistant', content: '', timestamp: '12:00' },
  ];

  const sessionMessagesCache = new Map([['sess-1', [...state.messages]]]);
  const liveStreamRegistry = new LiveStreamRegistry();
  const tokenCoalescer = new TokenCoalescer((map) => {
    for (const [messageId, entry] of map.entries()) {
      const msg = state.messages.find((m) => m.id === messageId);
      if (msg) {
        if (entry.content) msg.content += entry.content;
        if (entry.thought) msg.thought = (msg.thought || '') + entry.thought;
      }
    }
  }, { cadence: false });

  const handleRegistry = new SessionHandleRegistry();
  const runningSessions = new Set(['sess-1']);
  let activeStreamingMessageId = 'ast-1';
  let activeStreamingStoredSessionId = 'sess-1';
  let activeStreamingLiveId = 'live-1';
  let activeStreamingBotName = null;
  let turnStartedSessionId = 'sess-1';
  let nowMs = 10_000;
  let dispatcher = null;
  let foregroundSync = null;

  const desktopApi = {
    authenticateGateway: async () => ({ ok: true, latency: 1, ticket: 'tk-single', message: 'ok' }),
  };

  const multiGateway = createDesktopMultiGatewayWiring({
    getState: () => state,
    getDesktopApi: () => desktopApi,
    getFallbackHandleRegistry: () => handleRegistry,
    getFallbackLiveStreamRegistry: () => liveStreamRegistry,
    onMultiGatewayConnected: (_gwId, _isFirstOnline, trigger) => {
      void foregroundSync?.syncOnConnected(trigger);
    },
    onForwardSlotEvent: (params, gwId) => dispatcher?.handleGatewayEvent(params, gwId),
    render: () => {},
  });

  const messageLoading = createMessageLoadingService({
    getState: () => state,
    getGatewayClient: () => multiGateway.coordinator.resolveActiveClient(),
    getClientForGateway: multiGateway.coordinator.resolveClient,
    render: () => {},
    sessionMessagesCache,
    cacheService: {
      openChannel: async () => ({ rows: [], fenceMax: 0 }),
      readOlderRows: async () => [],
      dropChannel: async () => {},
      applyRemoteWindow: async () => {},
    },
    persistMessagesToCache: () => {},
    syncPromptNavigatorMeta: () => {},
    syncPromptNavigatorFromScroll: () => {},
    scrollStreamToBottom: () => {},
    setPendingScrollToBottom: () => {},
    isStreamNearBottom: () => true,
    captureStreamAnchor: () => ({}),
    applyStreamAnchor: () => {},
    getMessageWindowStart: () => 0,
    setMessageWindowStart: () => {},
    getMessageWindowEnd: () => 30,
    setMessageWindowEnd: () => {},
    setMessageWindowUserExpanded: () => {},
    setCanvasStructureDirty: () => {},
    setSuppressPinBottomOnce: () => {},
    isGroupConversationActive: () => false,
    hostedRoomIds: new Set(),
    formatSessionTime: () => '12:00',
    formatTimestamp: () => '12:00',
    botActivityStore: { withActivityMap: (fn) => fn(new Map()), persist: () => {} },
    botForeverChatCache: new Map(),
    sessionPreviewCache: new Map(),
    persistSessionPreviewCache: () => {},
    getActiveStreamingStoredSessionId: () => activeStreamingStoredSessionId,
    getLiveStreamRegistry: () => liveStreamRegistry,
    getLiveStreamRegistryForGateway: multiGateway.coordinator.getLiveStreamRegistry,
    defaultSessionHandleRegistry: handleRegistry,
    getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry,
    activeRunningSessionIds: runningSessions,
    activityTransitionTracker: { clear() {}, recordCompleted() {} },
  });

  dispatcher = createGatewayEventDispatcher({
    getState: () => state,
    getGatewayClient: () => multiGateway.coordinator.resolveActiveClient(),
    getClientForGateway: multiGateway.coordinator.resolveClient,
    completeEntityTurn: (_domain, running, _unread, id) => running.delete(id),
    getSessionHandleRegistry: () => handleRegistry,
    getSessionHandleRegistryForGateway: multiGateway.coordinator.getHandleRegistry,
    getLiveStreamRegistry: () => liveStreamRegistry,
    getLiveStreamRegistryForGateway: multiGateway.coordinator.getLiveStreamRegistry,
    getSessionMessagesCache: () => sessionMessagesCache,
    getTokenCoalescer: () => tokenCoalescer,
    getActivityTransitionTracker: () => ({ clear() {}, clearAll() {} }),
    getBotActivityStore: () => ({ updateLatestActivity() {} }),
    getCacheService: () => ({ truncate: async () => {} }),
    getActiveRunningSessionIds: () => runningSessions,
    getUnreadSessionIds: () => new Set(),
    getActiveRunningBotNames: () => new Set(),
    getUnreadBotNames: () => new Set(),
    getActiveRunningGroupRoomIds: () => new Set(),
    getUnreadGroupRoomIds: () => new Set(),
    getActiveStreamingContext: () => ({
      activeStreamingMessageId,
      activeStreamingStoredSessionId,
      activeStreamingLiveId,
      activeStreamingBotName,
    }),
    setActiveStreamingContext: (ctx) => {
      if ('activeStreamingMessageId' in ctx) activeStreamingMessageId = ctx.activeStreamingMessageId ?? null;
      if ('activeStreamingStoredSessionId' in ctx) activeStreamingStoredSessionId = ctx.activeStreamingStoredSessionId ?? null;
      if ('activeStreamingLiveId' in ctx) activeStreamingLiveId = ctx.activeStreamingLiveId ?? null;
      if ('activeStreamingBotName' in ctx) activeStreamingBotName = ctx.activeStreamingBotName ?? null;
    },
    getTurnStartedSessionId: () => turnStartedSessionId,
    setTurnStartedSessionId: (id) => { turnStartedSessionId = id; },
    stopProfileAutoRefresh: () => {},
    stopAllGroupPollers: () => {},
    clearTransitionRefreshTimer: () => {},
    clearSessionsRefreshTimer: () => {},
    scheduleSessionsRefresh: () => {},
    persistTurnToCache: () => {},
    persistSessionsToCache: () => {},
    syncProfileLastMessages: () => {},
    syncAgentPresence: () => {},
    scheduleToolPatch: () => {},
    stopRunningToolTimers: () => {},
    setMessageContent: (mid, content) => {
      const target = state.messages.find((m) => m.id === mid);
      if (target) target.content = content;
    },
    toStoredSessionId: (id) => id || null,
    fetchProjects: async () => {},
    armTurnWatchdog: () => {},
    feedTurnWatchdog: () => {},
    disarmTurnWatchdog: () => {},
    clearPresenceTerminal: () => {},
    armPresenceTerminal: () => {},
    setTimedDockNotice: () => {},
    isStreamNearBottom: () => true,
    setPendingScrollToBottom: () => {},
    refreshActiveSession: (o) => messageLoading.refreshActiveSession(o),
    render: () => {},
    t: (k) => k,
  });

  foregroundSync = createForegroundSyncCoordinator({
    getState: () => state,
    render: () => {},
    fetchProfiles: async () => {},
    fetchSessions: async () => {},
    fetchGroupRooms: async () => {},
    prefetchSlashCatalog: async () => {},
    fetchModelOptions: async () => {},
    fetchProjects: async () => {},
    refreshActiveSession: messageLoading.refreshActiveSession.bind(messageLoading),
    refreshGroupRoomLog: async () => {},
    openBotChat: async () => {},
    getActiveViewContext: () => ({
      isMobile: true,
      mobilePane: 'stage',
      homeTab: 'chats',
      botSubpage: null,
      settingsOpen: false,
      settingsSubpage: null,
    }),
    hasUnsavedBotDrafts: () => false,
    now: () => nowMs,
    quietSyncDelayMs: 5000,
    syncedFlashMs: 5000,
  });

  messageLoading.setReconnectHooks({
    onReconnectStillStreaming: dispatcher.resumeReconnectStreaming,
    onReconnectStreamFinished: dispatcher.finishReconnectStreaming,
    onActiveTurnDiscovered: dispatcher.attachLiveTurnFromResume,
  });

  const bootstrapHandlers = createAppBootstrapGatewayHandlers({
    multiGateway,
    syncOnResumeAlive: () => foregroundSync.syncOnResumeAlive(),
  });

  const bootstrap = createAppBootstrap({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => undefined,
    getGatewayClient: () => multiGateway.coordinator.resolveActiveClient(),
    connect: () => bootstrapHandlers.connect(),
    restoreCacheToState: async () => {},
    refreshProfilesFromServer: async () => {},
    onWakeOrRetry: (reason) => bootstrapHandlers.onWakeOrRetry(reason),
    onAppPause: foregroundSync.onAppPause,
    onNetworkOffline: () => multiGateway.markNetworkOffline(),
    syncSystemWindow: async () => {},
    fontPreferences: { family: 'sans-serif', size: 14 },
    logBoot: () => {},
  });
  const cleanupListeners = bootstrap.setupGlobalEventListeners();

  try {
    await multiGateway.bootstrap();
    await flushMicrotasks();
    multiGateway.coordinator.getHandleRegistry('__default__').register({ storedId: 'sess-1', liveId: 'live-1' });
    multiGateway.coordinator.getLiveStreamRegistry('__default__').registerStream({
      storedSessionId: 'sess-1',
      liveSessionId: 'live-1',
      messageId: 'ast-1',
      origin: 'local',
      initialContent: '',
    });
    assert.equal(resumeCalls.length, 1, '首次建连应探测在途流');
    resumeCalls.length = 0;

    // 1 秒后（仍在 3000ms 节流窗口内）真实切后台再切回前台
    nowMs = 11_000;
    emitWin('hermes-mobile-pause');
    emitWin('hermes-mobile-resume');
    await flushMicrotasks();

    assert.equal(resumeCalls.length, 1, 'pause -> resume 即使在 3000ms 内也不得被节流吞掉，且必须 checkLiveTurn');
    assert.equal(state.messages[1].content, 'reconciled-stream');

    sockets.at(-1).pushEvent({
      type: 'message.delta',
      session_id: 'live-1',
      payload: { text: '-next', turn_id: 't1', segment: 0, offset: 'reconciled-stream'.length },
    });
    tokenCoalescer.flush();
    assert.equal(state.messages[1].content, 'reconciled-stream-next');
  } finally {
    cleanupListeners();
    foregroundSync.dispose();
    tokenCoalescer.clear();
    multiGateway.runtime.dispose();
    dispatcher.resetRuntimeOnDisconnect();
    if (prevWs === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = prevWs;
    if (prevLs === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLs });
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }
});

test('Scenario 4: 多网关聚焦 gw-a 半开探活失败进入 reconnecting 而 gw-b 在线时，wakeAllSlots 返回 reconnecting 并在重连后恢复流式', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevWs = globalThis.WebSocket;
  const prevLs = globalThis.localStorage;
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNav = globalThis.navigator;

  const { doc, win } = createDomEnvironment();
  globalThis.document = doc;
  globalThis.window = win;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: createMemoryStorage({
      [GATEWAY_REGISTRY_STORAGE_KEY]: JSON.stringify([
        { id: 'gw-a', name: 'Alpha', url: 'http://127.0.0.1:9119' },
        { id: 'gw-b', name: 'Beta', url: 'http://127.0.0.1:9120' },
      ]),
    }),
  });

  let dropFirstGwAPingAfterHandshake = false;
  let gwASocketCount = 0;
  let holdSecondGwASocketOpen = false;
  const resumeCalls = [];
  const { sockets, ManualSocket } = setupManualWebSocketHarness({
    autoOpen: (sock) => {
      if (sock.url.includes('9119')) {
        gwASocketCount += 1;
        if (holdSecondGwASocketOpen && gwASocketCount >= 2) {
          return false;
        }
      }
      return true;
    },
    onRpc: (sock, frame) => {
      if (frame.method === 'ping' && sock.url.includes('9119') && dropFirstGwAPingAfterHandshake && sock === sockets.find((s) => s.url.includes('9119'))) {
        return 'drop';
      }
      if (frame.method === 'session.resume') {
        resumeCalls.push(frame.params);
        return {
          session_id: 'live-2',
          stored_session_id: 'sess-1',
          running: true,
          inflight: { streaming: true, user: 'analyze bug', assistant: 'half-open-recovered' },
          info: { profile_name: 'default' },
        };
      }
      return undefined;
    },
  });
  globalThis.WebSocket = ManualSocket;

  const stack = assembleMultiGatewayMobileStack({
    getRestMessages: () => [],
    now: () => 30_000,
  });

  try {
    await stack.multiGateway.bootstrap();
    await flushMicrotasks();

    const regA = stack.multiGateway.coordinator.getLiveStreamRegistry('gw-a');
    regA.registerStream({
      storedSessionId: 'sess-1',
      liveSessionId: 'live-1',
      messageId: 'ast-1',
      origin: 'local',
      initialContent: 'prefix-',
    });

    // gw-a 设为半开（ping 静默超时），并且新 socket 暂时未完成握手
    dropFirstGwAPingAfterHandshake = true;
    holdSecondGwASocketOpen = true;
    const wakePromise = stack.multiGateway.wakeAllSlots('mobile-resume');
    await flushMicrotasks();
    t.mock.timers.tick(2600);
    await flushMicrotasks();
    const wakeResult = await wakePromise;
    assert.equal(wakeResult, 'reconnecting', 'gw-a 进入重连而 gw-b 在线时 wakeAllSlots 不得误报 alive');

    // gw-a 新 socket 完成握手上线 -> 触发 reconnected 同步 -> session.resume 续流
    resumeCalls.length = 0;
    const sockA2 = sockets.filter((s) => s.url.includes('9119')).at(-1);
    assert.ok(sockA2);
    sockA2.openNow();
    await flushMicrotasks();

    assert.equal(stack.connectedHookCalls.at(-1)?.trigger, 'reconnected');
    assert.equal(resumeCalls.length, 1);
    assert.equal(stack.state.messages[1].content, 'half-open-recovered');

    sockA2.pushEvent({
      type: 'message.delta',
      session_id: 'live-2',
      payload: { text: '-streamed', turn_id: 't1', segment: 0, offset: 'half-open-recovered'.length },
    });
    stack.tokenCoalescer.flush();
    assert.equal(stack.state.messages[1].content, 'half-open-recovered-streamed');
  } finally {
    t.mock.timers.reset();
    stack.foregroundSync.dispose();
    stack.tokenCoalescer.clear();
    stack.multiGateway.runtime.dispose();
    if (prevWs === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = prevWs;
    if (prevLs === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLs });
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }
});

test('re-entering a multi-step running turn does not duplicate the user prompt below intermediate thoughts/tools', () => {
  const state = {
    activeSessionId: 'sess-multi-step',
    activeGatewayId: '__default__',
    gatewayCount: 1,
    activeFocus: { type: 'session', sessionId: 'sess-multi-step', gatewayId: '__default__' },
    isStreaming: false,
    turnStartedAt: undefined,
    activeLiveSessionId: null,
    sessions: [],
    messages: [],
  };
  state.messages = [
    { id: 'row-100', rowId: 100, role: 'user', content: 'Prompt A', rawTimestamp: 10_000, timestamp: '10:00' },
    {
      id: 'row-101',
      rowId: 101,
      role: 'assistant',
      content: '',
      thought: 'The user wants me to configure relay',
      toolCalls: [{ id: 'tc-1', name: 'execute_shell', status: 'completed', args: '{}' }],
      rawTimestamp: 11_000,
      timestamp: '10:01',
    },
    {
      id: 'row-102',
      rowId: 102,
      role: 'assistant',
      content: '',
      thought: 'Hermes 0.23.2 detected',
      rawTimestamp: 12_000,
      timestamp: '10:02',
    },
  ];
  const sessionMessagesCache = new Map([['sess-multi-step', state.messages]]);
  const liveStreamRegistry = new LiveStreamRegistry();
  const dispatcher = createGatewayEventDispatcher({
    getState: () => state,
    getGatewayClient: () => null,
    getLiveStreamRegistry: () => liveStreamRegistry,
    getSessionMessagesCache: () => sessionMessagesCache,
    getActiveRunningSessionIds: () => new Set(),
    getActiveRunningBotNames: () => new Set(),
    getActiveStreamingContext: () => ({
      activeStreamingMessageId: null,
      activeStreamingStoredSessionId: null,
      activeStreamingLiveId: null,
      activeStreamingBotName: null,
    }),
    setActiveStreamingContext: () => {},
    setTurnStartedSessionId: () => {},
    toStoredSessionId: (id) => id || null,
    setMessageContent: () => {},
    armTurnWatchdog: () => {},
    disarmTurnWatchdog: () => {},
    clearPresenceTerminal: () => {},
    syncAgentPresence: () => {},
    render: () => {},
    getConnectionEpoch: () => 1,
    getTokenCoalescer: () => new TokenCoalescer(() => {}),
    getHandleRegistry: () => new SessionHandleRegistry(),
    getActivityTransitionTracker: () => ({ clear: () => {} }),
  });

  const attached = dispatcher.attachLiveTurnFromResume({
    storedSessionId: 'sess-multi-step',
    liveSessionId: 'live-multi-step',
    resumeResult: {
      running: true,
      turn_started_at: 10_000,
      inflight: { streaming: true, user: 'Prompt A', assistant: 'replying...' },
    },
  });
  assert.equal(attached, true);
  const userRows = state.messages.filter((m) => m.role === 'user');
  assert.equal(userRows.length, 1, 'Prompt A must appear strictly once');
  assert.equal(state.messages[0].content, 'Prompt A');
  assert.equal(state.messages[state.messages.length - 1].content, 'replying...');
});
