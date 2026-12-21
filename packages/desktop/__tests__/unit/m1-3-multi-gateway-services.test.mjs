/**
 * M1.3 服务层与边界分支全路径单测补全 (Multi-Gateway Services & Coordinator Edges)
 * (packages/desktop/__tests__/unit/m1-3-multi-gateway-services.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActivityTransitionTracker,
  DEFAULT_CACHE_GATEWAY_ID,
  LiveStreamRegistry,
  SessionHandleRegistry,
} from '@hermes-flux/core';
import { GATEWAY_REGISTRY_STORAGE_KEY } from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import {
  createActiveLiveSessionIdResolver,
  createAppBootstrapGatewayHandlers,
  createColdStartFocusRunner,
  createDesktopMultiGatewayWiring,
  createModelCatalogFetcher,
  createMultiGatewayCoordinator,
  getEnabledGatewayIds,
} from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';
import { LeftRailSnapshotManager } from '../../dist/renderer/leftrail/leftRailSnapshotManager.mjs';
import {
  createInitialState,
  resolveScopedEntityRuntimeKey,
} from '../../dist/renderer/state/appState.mjs';
import { createModalInteractionController } from '../../dist/renderer/events/modalInteractionController.mjs';
import { createGroupOperationService } from '../../dist/renderer/services/groupOperationService.mjs';
import { createMessageLoadingService } from '../../dist/renderer/services/messageLoadingService.mjs';
import { createProfileManagementService } from '../../dist/renderer/services/profileManagementService.mjs';
import { createSessionOperationService } from '../../dist/renderer/services/sessionOperationService.mjs';
import { createTurnExecutionService } from '../../dist/renderer/services/turnExecutionService.mjs';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

class MockSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  send(raw) {
    const frame = JSON.parse(raw);
    if (frame.id != null) {
      queueMicrotask(() => {
        this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { ok: true } }) });
      });
    }
  }
  close(code = 1000, reason = 'closed') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

async function flushMicrotasks(rounds = 10) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function createFakeCacheService() {
  return {
    async openChannel() { return { rows: [], fenceMax: 0 }; },
    async dropChannel() {},
    async readOlderRows() { return []; },
    async truncate() {},
  };
}

test('M1.3 Runtime executeRestProxy + Coordinator edge branches & createActiveLiveSessionIdResolver', async () => {
  const origWs = globalThis.WebSocket;
  const origLsDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const sockets = [];
  globalThis.WebSocket = class extends MockSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
      queueMicrotask(() => this.open());
    }
  };
  const ls = createMemoryStorage({});
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: ls });

  try {
    // 1. Runtime executeRestProxy WITH desktopApi.httpProxy, WITH {} (no httpProxy), and WITHOUT desktopApi (undefined)
    const proxyCalls = [];
    let apiMode = 'proxy';
    const rt = createMultiGatewayRuntime({
      getDesktopApi: () => {
        if (apiMode === 'undefined') return undefined;
        return {
          authenticateGateway: async () => ({ ok: true, message: 'ok', latency: 1, ticket: 'tk-rest' }),
          ...(apiMode === 'proxy'
            ? {
                httpProxy: async (req) => {
                  proxyCalls.push(req);
                  return { status: 200, data: { sessions: [] } };
                },
              }
            : {}),
        };
      },
      resolvePassword: async () => 'pw',
    });
    try {
      rt.syncGateways([{ id: 'gw-1', name: 'One', url: 'http://one.local:8642' }]);
      await rt.connectGateway('gw-1');
      await flushMicrotasks();
      const slot = rt.getSlot('gw-1');
      await slot.client.listSessions('default', 10);
      assert.equal(proxyCalls.length >= 1, true);
      assert.equal(proxyCalls[0].baseUrl, 'http://one.local:8642');
      apiMode = 'empty';
      await slot.client.listSessions('default', 10);
      apiMode = 'undefined';
      const wsFallback = await slot.client.listSessions('default', 10);
      assert.equal(typeof wsFallback.ok, 'boolean');
    } finally {
      rt.dispose();
    }

    // 2. Coordinator without getFallbackClient / empty URL / resolveActiveLiveSessionId edge branches
    const emptyState = createInitialState({ platform: 'win32' });
    emptyState.gatewayUrl = '';
    const wiringNoFallback = createDesktopMultiGatewayWiring({
      getState: () => emptyState,
      getDesktopApi: () => undefined,
      render: () => {},
      onForwardActiveSlotEvent: () => {},
    });
    try {
      assert.equal(wiringNoFallback.coordinator.resolveClient('missing'), null);
      assert.equal(wiringNoFallback.coordinator.resolveClient(), null);
      assert.equal(wiringNoFallback.coordinator.getGatewayUrl(), '');

      // Fire pool health change BEFORE bootstrap() to exercise !started early return
      wiringNoFallback.runtime.syncGateways([
        { id: 'gw-pre', name: 'Pre', url: 'http://pre.local:8642' },
      ]);
      await wiringNoFallback.runtime.disconnectGateway('gw-pre', true);
    } finally {
      wiringNoFallback.runtime.dispose();
    }

    // 3. Multi-gateway slot event forwarding when activeFocus lacks gatewayId / is undefined & default resolveClient()
    ls.setItem(
      GATEWAY_REGISTRY_STORAGE_KEY,
      JSON.stringify([
        { id: 'gw-a', name: 'Alpha', url: 'http://alpha.local:8642' },
        { id: 'gw-b', name: 'Beta', url: 'http://beta.local:8643' },
      ]),
    );
    const mState = createInitialState({ platform: 'win32' });
    mState.gatewayUrl = '';
    mState.activeFocus = { type: 'session', sessionId: 's1' };
    mState.activeGatewayId = 'gw-b';
    const forwarded = [];
    const wiringMulti = createDesktopMultiGatewayWiring({
      getState: () => mState,
      getDesktopApi: () => ({ authenticateGateway: async () => ({ ok: true, message: 'ok', latency: 1, ticket: 'tk-m' }) }),
      render: () => {},
      onForwardActiveSlotEvent: (p) => forwarded.push(p),
    });
    try {
      await wiringMulti.bootstrap();
      await flushMicrotasks();
      assert.notEqual(wiringMulti.coordinator.resolveClient(), null);
      assert.equal(wiringMulti.coordinator.resolveClient('unknown-gw'), null);

      const sockB = sockets.filter((s) => s.url.includes('beta.local')).at(-1);
      // activeFocus undefined -> falls back to activeGatewayId ('gw-b'), legacyUrl empty -> forwarded
      mState.activeFocus = undefined;
      sockB.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { n: 1 } }) });
      // activeFocus defined without gatewayId -> falls back to activeGatewayId
      mState.activeFocus = { type: 'session', sessionId: 's1' };
      sockB.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { n: 2 } }) });
      // activeGw mismatches gw-b -> not forwarded; gw-b (even with same legacy gatewayUrl) -> forwarded
      mState.activeGatewayId = 'gw-a';
      sockB.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { n: 3 } }) });
      mState.activeGatewayId = 'gw-b';
      mState.gatewayUrl = 'http://beta.local:8643/';
      sockB.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { n: 4 } }) });
      assert.deepEqual(forwarded, [{ n: 1 }, { n: 2 }, { n: 4 }]);
    } finally {
      wiringMulti.runtime.dispose();
    }

    // 4. createActiveLiveSessionIdResolver: gatewayCount undefined / <2 hit vs >=2 with activeGw
    const handleReg = new SessionHandleRegistry();
    handleReg.register({ storedId: 's-reg', liveId: 'live-from-reg' });
    const lState = createInitialState({ platform: 'win32' });
    lState.gatewayCount = undefined;
    lState.activeGatewayId = '';
    lState.activeFocus = { type: 'session', sessionId: 's-reg' };
    lState.activeSessionId = 's-reg';
    lState.activeLiveSessionId = '';
    const liveResolver = createActiveLiveSessionIdResolver({
      getState: () => lState,
      resolveClient: () => ({
        async call() { return { session_id: 'live-from-rpc', stored_session_id: 's-reg' }; },
      }),
      sessionHandleRegistry: handleReg,
      getGeneration: () => 1,
      describeRpcError: (e) => String(e),
    });
    assert.equal(await liveResolver(), 'live-from-reg');

    // Registered miss when gatewayCount === 2 and activeGw present
    lState.gatewayCount = 2;
    lState.activeGatewayId = 'gw-b';
    lState.activeFocus = { type: 'session', sessionId: 's-reg', gatewayId: 'gw-b' };
    lState.activeLiveSessionId = '';
    assert.equal(await liveResolver(), 'live-from-rpc');
  } finally {
    globalThis.WebSocket = origWs;
    if (origLsDesc) Object.defineProperty(globalThis, 'localStorage', origLsDesc);
    else delete globalThis.localStorage;
  }
});

test('M1.3 ModalInteraction / GroupOperation / ProfileManagement / MessageLoading remaining branches', async () => {
  // 1. ModalInteractionController: archive/mark-done with & without requestMarkDone + move-folder
  const markedDone = [];
  const archived = [];
  const moved = [];
  const modalState = createInitialState({ platform: 'win32' });
  const baseModalDeps = {
    getState: () => modalState,
    commitState: (p) => Object.assign(modalState, p),
    requestRender: () => {},
    restoreComposerFocus: () => {},
    createNewSession: async () => null,
    deleteSession: async () => {},
    renameSession: async () => {},
    pinSession: async () => {},
    archiveSession: async (id, prof, gw) => { archived.push([id, prof, gw]); },
    exportMarkdown: async () => {},
    copySessionId: async () => {},
    openBotChat: async () => {},
    openBotSettings: () => {},
    openGroupRoom: async () => {},
    createGroupRoom: async () => null,
    disbandGroupRoom: async () => {},
    fetchGroupRooms: async () => {},
    moveEntityToFolder: async (kind, id, fid, prof, gw) => { moved.push([kind, id, fid, prof, gw]); },
    t: (k) => k,
  };
  const modalWithMarkDone = createModalInteractionController({
    ...baseModalDeps,
    requestMarkDone: (kind, id, name, prof, gw) => { markedDone.push([kind, id, name, prof, gw]); },
  });
  modalWithMarkDone.handleContextMenuAction('archive', { x: 0, y: 0, targetType: 'session', targetId: 's1', targetName: 'S1', sessionProfile: 'coder', gatewayId: 'gw-b' });
  modalWithMarkDone.handleContextMenuAction('move-folder:fld-1', { x: 0, y: 0, targetType: 'group', targetId: 'g1', targetName: 'G1', gatewayId: 'gw-b' });
  assert.deepEqual(markedDone, [['session', 's1', 'S1', 'coder', 'gw-b']]);
  assert.deepEqual(moved, [['group', 'g1', 'fld-1', undefined, 'gw-b']]);

  const modalWithoutMarkDone = createModalInteractionController(baseModalDeps);
  modalWithoutMarkDone.handleContextMenuAction('mark-done', { x: 0, y: 0, targetType: 'session', targetId: 's2', targetName: 'S2', sessionProfile: 'default', gatewayId: 'gw-a' });
  modalWithoutMarkDone.handleContextMenuAction('mark-done', { x: 0, y: 0, targetType: 'group', targetId: 'g2', targetName: 'G2', gatewayId: 'gw-a' });
  assert.deepEqual(archived, [['s2', 'default', 'gw-a']]);

  // 2. GroupOperationService: fallback room match (line 209), omitted getClientForGateway & running sets, disband targetGw filtering
  const gState = createInitialState({ platform: 'win32' });
  gState.gatewayCount = 2;
  gState.activeGatewayId = '';
  gState.groupRooms = [
    { roomId: 'room-x', name: 'NoGw', members: ['coder'], createdAt: 1, updatedAt: 1 },
    { roomId: 'room-x', name: 'MatchA', members: ['coder'], createdAt: 1, updatedAt: 1, gatewayId: 'gw-a' },
    { roomId: 'room-x', name: 'OtherB', members: ['coder'], createdAt: 1, updatedAt: 1, gatewayId: 'gw-b' },
    { roomId: 'room-keep', name: 'Keep', members: ['coder'], createdAt: 1, updatedAt: 1, gatewayId: 'gw-b' },
  ];
  const gClient = { async listProfiles() { return []; }, async call() { return {}; } };
  const persistedSnapshots = [];
  const legacyGroupSvc = createGroupOperationService({
    getState: () => gState,
    getGatewayClient: () => gClient,
    render: () => {},
    t: (k) => k,
    disarmRollbackOnLeave: () => {},
    unreadGroupRoomIds: new Set(),
    activeRunningGroupRoomIds: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
    groupRoomStore: {
      async fetchLogs() { return []; },
      async listRooms() { return gState.groupRooms; },
      getLogs: () => [],
      async createRoom() { return { room_id: 'legacy-created' }; },
      async disbandRoom() { return true; },
    },
    turnExecutionService: {
      resetActiveGroupThread() {},
      syncGroupRoomLogsToState() {},
      async refreshGroupRoomLog() { return 0; },
      async sendGroupMessage() {},
    },
    groupPollerManager: { isPolling: () => false, stop() {} },
    persistGroupsToCache: (rooms) => { persistedSnapshots.push(rooms); },
    resolveAgentAvatar: () => '',
    formatTimestamp: () => '10:00',
    nextLoadMessagesGeneration: () => 1,
    getCurrentLoadMessagesGeneration: () => 1,
  });
  await legacyGroupSvc.openGroupRoom('room-x', 'gw-other');
  gState.groupRooms.push({ roomId: 'room-fallback', name: 'OnlyA', members: ['coder'], createdAt: 1, updatedAt: 1, gatewayId: 'gw-a' });
  await legacyGroupSvc.openGroupRoom('room-fallback', 'gw-other');
  const created = await legacyGroupSvc.createGroupRoom('Legacy Room', ['coder', 'arch']);
  assert.equal(created.room_id, 'legacy-created');
  const legacyGroupNoClient = createGroupOperationService({
    getState: () => gState,
    getGatewayClient: () => null,
    getClientForGateway: (gw) => (gw === 'gw-off' ? null : gClient),
    render: () => {},
    t: (k) => k,
    disarmRollbackOnLeave: () => {},
    unreadGroupRoomIds: new Set(),
    activeRunningGroupRoomIds: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
    groupRoomStore: {
      async fetchLogs() { return []; },
      async listRooms() { return []; },
      getLogs: () => [],
      async createRoom() { return { room_id: 'resolved-created' }; },
      async disbandRoom() { return true; },
    },
    turnExecutionService: {
      resetActiveGroupThread() {},
      syncGroupRoomLogsToState() {},
      async refreshGroupRoomLog() { return 0; },
      async sendGroupMessage() {},
    },
    groupPollerManager: { isPolling: () => false, stop() {} },
    persistGroupsToCache: () => {},
    resolveAgentAvatar: () => '',
    formatTimestamp: () => '10:00',
    nextLoadMessagesGeneration: () => 1,
    getCurrentLoadMessagesGeneration: () => 1,
  });
  gState.activeGatewayId = 'gw-a';
  assert.equal((await legacyGroupNoClient.createGroupRoom('With Resolver', ['a', 'b'])).room_id, 'resolved-created');
  gState.activeGatewayId = 'gw-off';
  assert.equal(await legacyGroupNoClient.createGroupRoom('Offline Resolver', ['a', 'b']), null);
  gState.activeGatewayId = '';
  await legacyGroupSvc.disbandGroupRoom('room-x', 'gw-b');
  assert.equal(persistedSnapshots[0].some((r) => r.gatewayId === 'gw-a'), true);
  assert.equal(persistedSnapshots[0].some((r) => r.gatewayId === 'gw-b' && r.roomId === 'room-x'), false);
  // Now with targetGw undefined
  gState.groupRooms = [{ roomId: 'room-unscoped', name: 'U', members: [], createdAt: 1, updatedAt: 1 }];
  await legacyGroupSvc.disbandGroupRoom('room-unscoped');
  assert.equal(persistedSnapshots.at(-1).length, 0);

  // 3. ProfileManagementService post-selectSession stale focus guard (line 409)
  const pState = createInitialState({ platform: 'win32' });
  pState.gatewayCount = 2;
  pState.activeGatewayId = 'gw-b';
  pState.profiles = [{ name: 'freshbot', displayName: 'Fresh', gatewayId: 'gw-b' }];
  let mutateInSelect = true;
  const pClient = {
    async request(m, p) { return this.call(m, p); },
    async call(m) {
      if (m === 'session.list') return { sessions: [{ session_id: 'fc-fresh', hidden: true, profile: 'freshbot' }] };
      if (m === 'session.create') return { session_id: 'fc-fresh' };
      return {};
    },
    async listSessions() {
      return { ok: true, sessions: [{ id: 'fc-fresh', title: 'FC', botName: 'freshbot', hidden: true, timestamp: 1, time: '1' }] };
    },
  };
  const profSvc = createProfileManagementService({
    getState: () => pState,
    getGatewayClient: () => pClient,
    getClientForGateway: () => pClient,
    render: () => {},
    t: (k) => k,
    describeRpcError: (e) => String(e),
    botActivityStore: { persist() {}, withActivityMap: (fn) => fn(new Map()), updateLatestActivity() {} },
    unreadBotNames: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
    sessionMessagesCache: new Map(),
    syncProfileLastMessages: () => {},
    applyColdStartFocus: async () => {},
    cancelColdStartFocus: () => {},
    fetchSessions: async () => {},
    fetchModelOptions: async () => {},
    selectSession: async () => {
      if (mutateInSelect) {
        pState.activeFocus = { type: 'session', sessionId: 'user-clicked-away', gatewayId: 'gw-a' };
      }
    },
    openGroupRoom: async () => {},
    restoreComposerFocus: () => {},
    disarmRollbackOnLeave: () => {},
    handleArmedOnDelete: () => {},
    botForeverChatCache: new Map(),
    nextLoadMessagesGeneration: () => 1,
    getCurrentLoadMessagesGeneration: () => 1,
  });
  await profSvc.openBotChat('freshbot', 'gw-b');
  assert.equal(pState.activeFocus.sessionId, 'user-clicked-away');
  mutateInSelect = false;
  pState.profiles = [
    { name: 'freshbot', displayName: 'Fresh', gatewayId: 'gw-b' },
    { name: 'localbot', displayName: 'Local' },
  ];
  pState.activeGatewayId = '';
  await profSvc.openBotChat('freshbot');
  assert.equal(pState.activeGatewayId, 'gw-b');
  pState.activeGatewayId = '';
  await profSvc.openBotChat('localbot');
  pState.activeGatewayId = '';
  await profSvc.openBotChat('unlistedbot');
  await profSvc.openBotChat('freshbot', 'gw-other');

  // 4. MessageLoadingService resolveForeverBotName (lines 295, 296, 303)
  const mState = createInitialState({ platform: 'win32' });
  mState.gatewayCount = 2;
  const discoveredBots = [];
  const loadClient = {
    async call(m) {
      if (m === 'session.resume') return { live_session_id: 'live-fc', running: true };
      return {};
    },
    async fetchSessionMessages() {
      return { status: 'success', messages: [{ id: 'm1', role: 'user', content: 'hi', row_id: 1 }], pagination: { returned: 1 } };
    },
  };
  const loadSvc = createMessageLoadingService({
    getState: () => mState,
    getGatewayClient: () => loadClient,
    getClientForGateway: () => loadClient,
    render: () => {},
    sessionMessagesCache: new Map(),
    cacheService: createFakeCacheService(),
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
    getMessageWindowEnd: () => 10,
    setMessageWindowEnd: () => {},
    setMessageWindowUserExpanded: () => {},
    isGroupConversationActive: () => false,
    hostedRoomIds: new Set(),
    formatSessionTime: () => '10:00',
    formatTimestamp: () => '10:00',
    botActivityStore: { withActivityMap: () => null, persist() {} },
    botForeverChatCache: new Map([
      ['gw-b:other', 'fc-other'],
      ['gw-a:coder', 'fc-shared'],
      ['gw-b:coder', 'fc-shared'],
      ['plainbot', 'fc-plain'],
    ]),
    sessionPreviewCache: new Map(),
    persistSessionPreviewCache: () => {},
    getActiveStreamingStoredSessionId: () => null,
    defaultSessionHandleRegistry: new SessionHandleRegistry(),
    activeRunningSessionIds: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
    onActiveTurnDiscovered: (payload) => discoveredBots.push(payload.botName),
  });
  await loadSvc.loadMessagesInner('fc-shared', undefined, undefined, 'gw-b');
  await flushMicrotasks(15);
  mState.activeGatewayId = '';
  await loadSvc.loadMessagesInner('fc-plain');
  await flushMicrotasks(15);
  await loadSvc.loadMessagesInner('fc-other', undefined, undefined, 'gw-unmatched');
  await flushMicrotasks(15);
  assert.deepEqual(discoveredBots, ['coder', 'plainbot', null]);
});

test('M1.3 SessionOperationService remaining edges & cross-gateway REST delete guard', async () => {
  const sState = createInitialState({ platform: 'win32' });
  sState.gatewayUrl = 'http://alpha.local:8642';
  sState.gatewayCount = 2;
  sState.activeGatewayId = 'gw-b';
  sState.activeFocus = { type: 'session', sessionId: 's-b', gatewayId: 'gw-b' };
  sState.activeSessionId = 's-b';
  sState.activeLiveSessionId = 'live-b';

  const httpProxyCalls = [];
  let hasHttpProxy = true;
  let renameFail = false;
  let deleteRpcFail = false;
  let approvalRpcFail = false;
  const configCalls = [];
  let liveIdResult = 'live-ok';

  const clientA = { async call() { return {}; } };
  const clientB = {
    async call(m, p) {
      if (m === 'session.create') return { session_id: 'dup-id', live_session_id: 'live-dup' };
      if (m === 'session.title' && renameFail) throw new Error('title err');
      if (m === 'session.delete' && deleteRpcFail) throw new Error('rpc del err');
      if (m === 'config.set') {
        if (approvalRpcFail) throw new Error('cfg err');
        configCalls.push(p);
      }
      return {};
    },
  };

  let curClientForGw = (gw) => (gw === 'gw-b' ? clientB : clientA);
  let currentTicket = 'tk-a';
  const sMsgCache = new Map();
  const sessSvc = createSessionOperationService({
    getState: () => sState,
    getGatewayClient: () => clientA,
    getClientForGateway: (gw) => curClientForGw(gw),
    getGatewayUrlForGateway: (gw) => (gw === 'gw-b' ? 'http://beta.local:8643' : 'http://alpha.local:8642'),
    onActiveFocusChanged: () => {},
    getDesktopApi: () => (hasHttpProxy ? { httpProxy: async (req) => { httpProxyCalls.push(req); return { status: 200 }; } } : undefined),
    getCurrentTicket: () => currentTicket,
    getEffectiveUrl: (u) => u || 'http://alpha.local:8642',
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    setTimedDockNotice: () => {},
    restoreComposerFocus: () => {},
    sessionDrafts: new Map(),
    sessionMessagesCache: sMsgCache,
    unreadSessionIds: new Set(),
    activeRunningSessionIds: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
    sessionHandleRegistry: new SessionHandleRegistry(),
    cacheService: createFakeCacheService(),
    persistSessionsToCache: () => {},
    forgetOlderCursorState: () => {},
    sessionListGeneration: { invalidateForDelete() {} },
    getActiveStreamingStoredSessionId: () => null,
    resetActiveStreamingState: () => {},
    setPendingScrollToBottom: () => {},
    setLastMessagesSnapshot: () => {},
    loadMessages: async () => {},
    openBotChat: async () => {},
    ensureLiveSessionId: async () => liveIdResult,
  });

  // 1. Secondary gateway delete NEVER calls httpProxy targeting Gateway A even if RPC delete fails
  deleteRpcFail = true;
  sState.sessions = [{ id: 's-b', title: 'B', botName: 'coder', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-b' }];
  await sessSvc.deleteSession('s-b', 'gw-b');
  assert.equal(httpProxyCalls.length, 0);

  // Primary gateway delete DOES use httpProxy when sameAsPrimary === true, and skips if httpProxy unavailable
  deleteRpcFail = false;
  sState.sessions = [{ id: 's-a', title: 'A', botName: '', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-a' }];
  sState.activeSessionId = 's-a';
  sState.activeGatewayId = 'gw-a';
  sState.profileName = '';
  await sessSvc.deleteSession('s-a', 'gw-a');
  assert.equal(httpProxyCalls.length >= 1, true);
  assert.equal(httpProxyCalls[0].baseUrl, 'http://alpha.local:8642');

  hasHttpProxy = false;
  currentTicket = null;
  sState.sessions = [{ id: 's-a2', title: 'A2', botName: '', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-a' }];
  sState.activeSessionId = 's-a2';
  sState.profileName = 'coder';
  await sessSvc.deleteSession('s-a2', 'gw-a');
  currentTicket = 'tk-a';
  await sessSvc.deleteSession('');

  // 2. createNewSession without activeGatewayId + upsertSessionByCompositeKey branches
  sState.gatewayCount = 1;
  sState.activeGatewayId = '';
  sState.sessions = [
    { id: 'dup-id', title: 'NoGw', botName: 'default', timestamp: 1, time: '1', preview: '' },
    { id: 'dup-id', title: 'GwA', botName: 'default', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-a' },
  ];
  await sessSvc.createNewSession({ profile: 'default' });
  sState.gatewayCount = 2;
  sState.activeGatewayId = 'gw-b';
  sState.sessions = [
    { id: 'dup-id', title: 'GwA', botName: 'default', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-a' },
    { id: 'dup-id', title: 'NoGw', botName: 'default', timestamp: 1, time: '1', preview: '' },
  ];
  await sessSvc.createNewSession({ profile: 'default' });
  sState.sessions = [
    { id: 'dup-id', title: 'GwA', botName: 'default', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-a' },
    { id: 'dup-id', title: 'GwB', botName: 'default', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-b' },
  ];
  await sessSvc.createNewSession({ profile: 'default' });

  // setSessionArchived unarchive when archivedSessions is undefined (line 674)
  sState.archivedSessions = undefined;
  sState.sessions = [{ id: 'unarch-s', title: 'S', botName: 'coder', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-b' }];
  await sessSvc.setSessionArchived('unarch-s', false, 'coder', 'gw-b');

  // 3. renameSession with archivedSessions present (success & catch) and undefined
  sState.archivedSessions = [
    { id: 'arch-r', title: 'Old B', botName: 'coder', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-b' },
    { id: 'other-id', title: 'Keep', botName: 'coder', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-a' },
  ];
  await sessSvc.renameSession('arch-r', 'Old B', 'New B', 'gw-b');
  renameFail = true;
  await sessSvc.renameSession('arch-r', 'New B', 'Catch B', 'gw-b');
  sState.archivedSessions = undefined;
  await sessSvc.renameSession('none', 'Old', 'New', 'gw-b');

  // 4. selectSession: archived fallback without matching botName, switchingGateway combinations, targetGw empty, corrupted draft
  let inputBoxVal = '';
  const sessWithInput = createSessionOperationService({
    getState: () => sState,
    getGatewayClient: () => clientA,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    setTimedDockNotice: () => {},
    restoreComposerFocus: () => {},
    sessionDrafts: new Map([[resolveScopedEntityRuntimeKey('arch-sel', undefined, 1), 'Command /compress failed: timeout']]),
    sessionMessagesCache: sMsgCache,
    unreadSessionIds: new Set(),
    activeRunningSessionIds: new Set(),
    activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
    sessionHandleRegistry: new SessionHandleRegistry(),
    cacheService: createFakeCacheService(),
    persistSessionsToCache: () => {},
    forgetOlderCursorState: () => {},
    sessionListGeneration: { invalidateForDelete() {} },
    getActiveStreamingStoredSessionId: () => null,
    resetActiveStreamingState: () => {},
    setPendingScrollToBottom: () => {},
    setLastMessagesSnapshot: () => {},
    loadMessages: async () => {},
    openBotChat: async () => {},
    ensureLiveSessionId: async () => liveIdResult,
    getCurrentTicket: () => null,
    getEffectiveUrl: (u) => u || '',
    setInputValue: (v) => { inputBoxVal = v; },
    getInputValue: () => inputBoxVal,
  });
  sState.gatewayCount = 1;
  sState.activeGatewayId = '';
  sState.activeFocus = { type: 'session', sessionId: 'other' };
  sState.sessions = [];
  sState.archivedSessions = [{ id: 'arch-sel', title: 'AS', botName: 'coder', timestamp: 1, time: '1', preview: '' }];
  await sessWithInput.selectSession('arch-sel', { botName: 'mismatch' });
  assert.equal(inputBoxVal, '');

  sState.gatewayCount = 2;
  sState.archivedSessions = undefined;
  sState.activeGatewayId = 'gw-a';
  sState.activeFocus = { type: 'session', sessionId: 's-a', gatewayId: 'gw-a' };
  sState.sessions = [{ id: 's-b-switch', title: 'B', botName: 'coder', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-b' }];
  await sessSvc.selectSession('s-b-switch', { gatewayId: 'gw-b' });
  sState.sessions = [{ id: 's-only-a', title: 'OnlyA', botName: 'coder', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-a' }];
  await sessSvc.selectSession('s-only-a', { botName: 'otherbot', gatewayId: 'gw-a' });
  sState.archivedSessions = undefined;
  await sessSvc.selectSession('totally-missing');
  sState.archivedSessions = [{ id: 'other-arch', title: 'Other', botName: 'coder', timestamp: 1, time: '1', preview: '', gatewayId: 'gw-b' }];
  await sessSvc.selectSession('totally-missing');

  // 5. switchApproval all branches (success, catch, empty liveId, fallback activeGatewayId, offline / group early return)
  sState.activeGatewayId = 'gw-b';
  sState.activeSessionId = 's-b-switch';
  sState.activeFocus = { type: 'session', sessionId: 's-b-switch' };
  await sessSvc.switchApproval('smart');
  sState.activeFocus = { type: 'session', sessionId: 's-b-switch', gatewayId: 'gw-b' };
  await sessSvc.switchApproval('smart');
  assert.equal(configCalls.at(-1).value, 'smart');
  approvalRpcFail = true;
  await sessSvc.switchApproval('manual');
  assert.equal(sState.dockNotice.startsWith('Set approval mode failed:'), true);
  liveIdResult = '';
  await sessSvc.switchApproval('off');
  assert.equal(sState.dockNotice, 'Cannot set approval mode: live session channel unavailable');
  curClientForGw = () => null;
  await sessSvc.switchApproval('smart');
});

test('M1.3 TurnExecutionService group poller callbacks, unfocused group send & offline askSideAgent', async (t) => {
  const tState = createInitialState({ platform: 'win32' });
  tState.gatewayCount = 2;
  tState.activeGatewayId = 'gw-a';
  tState.activeSessionId = 's1';
  tState.activeFocus = { type: 'session', sessionId: 's1', gatewayId: 'gw-a' };
  tState.profiles = [{ name: 'helper', displayName: 'Helper', gatewayId: 'gw-b' }];
  tState.groupRooms = [
    { roomId: 'room-ok', name: 'NoGw', members: ['helper'], createdAt: 1, updatedAt: 1 },
    { roomId: 'room-ok', name: 'OtherGw', members: ['helper'], createdAt: 1, updatedAt: 1, gatewayId: 'gw-a' },
    { roomId: 'room-ok', name: 'TargetOk', members: ['helper'], createdAt: 1, updatedAt: 1, gatewayId: 'gw-b' },
    { roomId: 'room-fail', name: 'TargetFail', members: ['helper'], createdAt: 1, updatedAt: 1, gatewayId: 'gw-b' },
  ];

  const clientA = { async call() { return {}; } };
  const clientB = { async call() { return {}; } };
  let clientAvailableForB = true;
  let sendShouldFail = false;
  let fetchLogsReplies = [];
  let completedCount = 0;

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const turnSvc = createTurnExecutionService({
    getState: () => tState,
    getGatewayClient: () => clientA,
    getClientForGateway: (gw) => (gw === 'gw-b' ? (clientAvailableForB ? clientB : null) : gw === 'gw-a' ? clientA : null),
    getRpcCaller: () => ({ async request() { return {}; } }),
    getInteractiveService: () => ({ async truncateAndSubmit() { return { status: 'streaming' }; } }),
    getCacheService: () => createFakeCacheService(),
    getGroupRoomStore: () => ({
      getLogs: () => [],
      async sendMessage() {
        if (sendShouldFail) throw new Error('group send boom');
        return { event: { payload: { thread_id: 'th-grp' } } };
      },
      async fetchLogs() { return fetchLogsReplies; },
    }),
    getActivityTransitionTracker: () => new ActivityTransitionTracker({ windowMs: 850 }),
    getTokenCoalescer: () => ({ flush() {}, clear() {} }),
    getSessionHandleRegistry: () => new SessionHandleRegistry(),
    getSessionMessagesCache: () => new Map(),
    getSessionDrafts: () => new Map(),
    getBotActivityStore: () => ({ updateLatestActivity() {} }),
    getHandoffService: () => ({ async sendBtw() { return { task_id: 'btw-1' }; } }),
    completeEntityTurn: (_domain, running, _unread, id) => {
      running.delete(id);
      completedCount += 1;
    },
    getActiveRunningSessionIds: () => new Set(),
    getUnreadSessionIds: () => new Set(),
    getActiveRunningBotNames: () => new Set(),
    getUnreadBotNames: () => new Set(),
    getActiveRunningGroupRoomIds: () => new Set(),
    getUnreadGroupRoomIds: () => new Set(),
    getActiveStreamingContext: () => ({
      activeStreamingMessageId: null,
      activeStreamingStoredSessionId: null,
      activeStreamingLiveId: null,
      activeStreamingBotName: null,
    }),
    setActiveStreamingContext: () => {},
    getTurnStartedSessionId: () => null,
    setTurnStartedSessionId: () => {},
    getSessionHistoryTrust: () => new Map(),
    forgetOlderCursorState: () => {},
    createNewSession: async () => {},
    ensureLiveSessionId: async () => 'live-1',
    setMessageContent: () => {},
    syncActiveGroupSpeakerFromMessages: () => {},
    resolveAgentAvatar: () => '',
    scrollStreamToBottom: () => {},
    setPendingScrollToBottom: () => {},
    runSlashCommand: async () => {},
    enqueueDraft: async () => {},
    handleQueueAction: async () => {},
    render: () => {},
    t: (k) => k,
  });

  try {
    // 1. syncGroupRoomLogsToState while NOT focused on group (line 589 false branch)
    turnSvc.syncGroupRoomLogsToState('room-ok', [
      { messageId: 'g1', actorKind: 'assistant', senderProfile: 'helper', text: 'bg log', timestamp: 1700000000 },
    ]);

    // 2. Unfocused sendGroupMessage (lines 695-697 & 731) -> poller onCompleted (641-643)
    fetchLogsReplies = [
      { messageId: 'g-reply-1', actorKind: 'assistant', senderProfile: 'helper', text: 'done!', timestamp: 1700000005 },
    ];
    await turnSvc.sendGroupMessage('room-ok', 'hello unfocused');
    t.mock.timers.tick(1500);
    await flushMicrotasks(15);
    assert.equal(completedCount >= 1, true);

    // 3. sendGroupMessage catch branch (753-754)
    sendShouldFail = true;
    await turnSvc.sendGroupMessage('room-fail', 'fail send');
    assert.equal(tState.dockNotice, 'group.sendFailed');

    // 4. groupPollerManager fetchLogs !client reject -> 45+ ticks -> onFailed (627-629 & 647-650)
    sendShouldFail = false;
    await turnSvc.sendGroupMessage('room-fail', 'start poll then disconnect');
    clientAvailableForB = false;
    for (let i = 0; i < 65; i += 1) {
      t.mock.timers.tick(5000);
      await flushMicrotasks(8);
    }

    // 5. askSideAgent offline guard (1329-1332) & routeSend slash with null client (1427)
    tState.activeEntityGatewayOffline = true;
    await turnSvc.routeSend('@helper offline check');
    assert.equal(tState.dockNotice, 'gateway.offlineReadOnlyNotice');

    tState.activeFocus = { type: 'session', sessionId: 's1', gatewayId: 'gw-b' };
    tState.activeEntityGatewayOffline = false;
    await turnSvc.routeSend('/status');
    tState.activeFocus = { type: 'session', sessionId: 's1' };
    tState.activeGatewayId = '';
    await turnSvc.routeSend('/status');
  } finally {
    turnSvc.getGroupPollerManager().stopAll();
    turnSvc.disarmTurnWatchdog(true);
    turnSvc.clearPresenceTerminal();
    t.mock.timers.reset();
  }
});

test('createModelCatalogFetcher: 档位刷新后清理当前模型失效的思考等级', async () => {
  const state = { selectedModel: 'm', currentProvider: 'p', reasoningLevel: 'max', activeFocus: { type: 'session' }, profileName: 'default' };
  const fetcher = createModelCatalogFetcher({
    getState: () => state,
    resolveActiveClient: () => ({ getModelCatalog: async () => ({
      ok: true, currentModel: 'm', currentProvider: 'p', models: ['m'], details: [],
      entries: [{ id: 'm', providerSlug: 'p', capabilities: { reasoning: true, reasoning_efforts: ['medium'] } }],
    }) }),
    render: () => {}, t: k => k,
  });
  await fetcher();
  assert.equal(state.reasoningLevel, 'default');
  state.reasoningLevel = 'medium';
  await fetcher();
  assert.equal(state.reasoningLevel, 'medium');
});

test('createModelCatalogFetcher: 群聊焦点或跨网关不存在的 profileName 自动退回 default，防止请求他网关 Profile 404', async () => {
  const catalogCalls = [];
  const state = {
    gatewayCount: 2,
    activeGatewayId: 'gw-2',
    activeFocus: { type: 'session', sessionId: 's-2', gatewayId: 'gw-2' },
    profileName: 'newmediaboy',
    profiles: [{ name: 'newmediaboy', gatewayId: 'gw-1' }],
    availableModels: [],
    modelDetails: [],
    modelCatalog: [],
    modelCatalogHash: '',
    currentProvider: '',
    selectedModel: '',
    dockNotice: '',
  };

  const fetcher = createModelCatalogFetcher({
    getState: () => state,
    resolveActiveClient: () => ({
      async getModelCatalog(profile) {
        catalogCalls.push(profile);
        return {
          ok: true,
          models: ['gpt-5'],
          details: [],
          entries: [{ id: 'gpt-5', label: 'GPT-5', provider: 'openai' }],
          currentProvider: 'openai',
          currentModel: 'gpt-5',
        };
      },
    }),
    render: () => {},
    t: (k) => k,
  });

  await fetcher();
  assert.deepEqual(catalogCalls, ['default'], 'gw-1 专属 Bot Profile 在 gw-2 上必须回落 default');

  state.activeFocus = { type: 'group', roomId: 'room-2', gatewayId: 'gw-2' };
  await fetcher();
  assert.deepEqual(catalogCalls, ['default', 'default'], '群聊焦点不得携带单聊 Bot Profile');
});

test('createModelCatalogFetcher: 并发切网关时 fetchGen + 目标网关双重守卫丢弃过期目录响应', async () => {
  let releaseGw1;
  const gw1Gate = new Promise((r) => { releaseGw1 = r; });
  const state = {
    gatewayCount: 2,
    activeGatewayId: 'gw-1',
    activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-1' },
    profileName: 'default',
    profiles: [],
    availableModels: [],
    modelDetails: [],
    modelCatalog: [],
    modelCatalogHash: '',
    currentProvider: '',
    selectedModel: '',
    dockNotice: 'keep',
  };

  const fetcher = createModelCatalogFetcher({
    getState: () => state,
    resolveActiveClient: (gw) => ({
      async getModelCatalog() {
        if (gw === 'gw-1') {
          await gw1Gate;
          return {
            ok: true,
            models: ['stale-gw1-model'],
            details: [],
            entries: [],
            currentProvider: 'stale',
            currentModel: 'stale-gw1-model',
          };
        }
        return {
          ok: true,
          models: ['fresh-gw2-model'],
          details: [],
          entries: [{ id: 'fresh-gw2-model', label: 'Fresh', provider: 'openai' }],
          currentProvider: 'openai',
          currentModel: '',
        };
      },
    }),
    render: () => {},
    t: (k) => k,
  });

  const p1 = fetcher({ clearNotice: false });
  state.activeGatewayId = 'gw-2';
  state.activeFocus = { type: 'session', sessionId: 's-2', gatewayId: 'gw-2' };
  await fetcher({ clearNotice: true });
  assert.equal(state.selectedModel, 'fresh-gw2-model');

  releaseGw1();
  await p1;
  assert.equal(state.selectedModel, 'fresh-gw2-model', '慢返回的 gw-1 目录绝对禁止覆盖已切换的 gw-2 模型选择');
});

test('createModelCatalogFetcher: 网关未返回可用模型或断连时清空陈旧 selectedModel 与 currentProvider', async () => {
  const state = {
    profileName: 'default',
    availableModels: ['deepseek-v4.1-flash'],
    modelDetails: [],
    modelCatalog: [],
    modelCatalogHash: 'old-hash',
    currentProvider: 'cpa',
    selectedModel: 'deepseek-v4.1-flash',
    dockNotice: '',
  };
  let mode = 'empty-err';
  let activeClient = {
    async getModelCatalog() {
      if (mode === 'empty-err') {
        return {
          ok: false,
          error: '网关未返回任何可用模型',
          models: [],
          details: [],
          entries: [],
          currentProvider: '',
          currentModel: '',
        };
      }
      return {
        ok: true,
        models: ['anthropic/claude-opus-4.6'],
        details: [],
        entries: [],
        currentProvider: 'anthropic',
        currentModel: '',
      };
    },
  };
  const fetcher = createModelCatalogFetcher({
    getState: () => state,
    resolveActiveClient: () => activeClient,
    render: () => {},
    t: (k) => k,
  });

  // 1. 网关返回 0 个模型：必须清空陈旧 selectedModel 与 currentProvider
  await fetcher();
  assert.equal(state.selectedModel, '');
  assert.equal(state.currentProvider, '');
  assert.equal(state.dockNotice, '网关未返回任何可用模型');

  // 2. 切到有其他模型的网关（currentModel 为空且原 selectedModel 不在新目录中）：回退到新目录首项
  state.selectedModel = 'deepseek-v4.1-flash';
  state.currentProvider = 'cpa';
  mode = 'other-models';
  await fetcher();
  assert.equal(state.selectedModel, 'anthropic/claude-opus-4.6');
  assert.equal(state.currentProvider, 'anthropic');

  // 3. 断连（!client）：同样清空陈旧 selectedModel 与 currentProvider
  activeClient = null;
  await fetcher();
  assert.equal(state.selectedModel, '');
  assert.equal(state.currentProvider, '');
});

test('multiGatewayCoordinator: 冷启动缓存切片回填默认桶、syncPoolToState 自愈无 gatewayId 焦点与 coldStartFocus 多网关兜底', async () => {
  // 1. seedCachedSlicesFromState: 无 gatewayId 的恢复条目归入 __default__ 槽位
  const runtime = createMultiGatewayRuntime({
    createClient: (cfg) => ({
      config: cfg,
      connected: false,
      connect: async () => {},
      disconnect: () => {},
      listProfiles: async () => [],
      listSessions: async () => [],
      call: async () => ({}),
      request: async () => null,
      onEvent: () => () => {},
      onStatusChange: () => () => {},
    }),
  });
  runtime.syncGateways([
    { id: DEFAULT_CACHE_GATEWAY_ID, name: 'G1', url: 'http://127.0.0.1:9119' },
    { id: 'gw-2', name: 'G2', url: 'http://127.0.0.1:9120' },
  ]);
  const cState = createInitialState({ platform: 'win32' });
  const seededCoord = createMultiGatewayCoordinator({
    runtime,
    getState: () => cState,
    render: () => {},
  });
  const seeded = seededCoord.seedCachedSlicesFromState({
    profiles: [{ name: 'newmediaboy', displayName: 'NewMedia' }],
    sessions: [{ id: 's-default', title: 'S', timestamp: 1, time: '1', preview: '' }],
    groups: [],
  });
  assert.equal(seeded, true);
  assert.equal(cState.profiles.some((p) => p.name === 'newmediaboy' && p.gatewayId === DEFAULT_CACHE_GATEWAY_ID), true);
  assert.equal(cState.sessions.some((s) => s.id === 's-default' && s.gatewayId === DEFAULT_CACHE_GATEWAY_ID), true);

  // 2. syncPoolToState: 对 bot / session / group（含重名歧义消解）自愈 activeFocus.gatewayId 与迁移 sessionCwds
  let mockView = {
    isMultiGateway: true,
    effectiveGatewayCount: 2,
    profiles: [{ name: 'NewMediaBoy', gatewayId: DEFAULT_CACHE_GATEWAY_ID }, { name: 'dupBot', gatewayId: 'gw-b' }, { name: 'dupBot', gatewayId: 'gw-a' }],
    sessions: [{ id: 'sess-heal', title: 'SH', gatewayId: 'gw-b', timestamp: 1, time: '1', preview: '' }],
    groups: [{ roomId: 'room-heal', name: 'RH', members: ['default'], createdAt: 1, updatedAt: 1, gatewayId: 'gw-b' }],
  };
  const hState = createInitialState({ platform: 'win32' });
  hState.gatewayCount = 2;
  hState.activeSessionId = '20261123_161812_d53e35';
  hState.sessionCwds = { '20261123_161812_d53e35': '/opt/data/profiles/newmediaboy' };
  hState.activeFocus = { type: 'bot', botName: 'newmediaboy' };
  const healCoord = createMultiGatewayCoordinator({
    runtime: {
      getSlot: () => undefined,
      getClient: () => null,
      getHealthSummary: () => ({
        totalCount: 2,
        onlineCount: 2,
        allConnected: true,
        anyConnected: true,
        slots: [{ gatewayId: 'gw-a', connected: true }, { gatewayId: 'gw-b', connected: true }],
      }),
      buildAggregatedView: () => mockView,
    },
    getState: () => hState,
    render: () => {},
  });
  healCoord.syncPoolToState();
  assert.equal(hState.activeFocus.gatewayId, DEFAULT_CACHE_GATEWAY_ID);
  assert.equal(hState.activeGatewayId, DEFAULT_CACHE_GATEWAY_ID);
  assert.equal(hState.sessionCwds[`${DEFAULT_CACHE_GATEWAY_ID}::20261123_161812_d53e35`], '/opt/data/profiles/newmediaboy');

  // 重名 bot 按 activeGatewayId 或 slots[0] 消岐；session / group 自愈；无匹配保持不变
  hState.activeGatewayId = 'gw-b';
  hState.activeFocus = { type: 'bot', botName: 'dupBot' };
  healCoord.syncPoolToState();
  assert.equal(hState.activeFocus.gatewayId, 'gw-b');

  hState.activeGatewayId = '';
  hState.activeFocus = { type: 'bot', botName: 'dupBot' };
  healCoord.syncPoolToState();
  assert.equal(hState.activeFocus.gatewayId, 'gw-a');

  hState.activeFocus = { type: 'session', sessionId: 'sess-heal' };
  healCoord.syncPoolToState();
  assert.equal(hState.activeFocus.gatewayId, 'gw-b');

  hState.activeFocus = { type: 'group', roomId: 'room-heal' };
  healCoord.syncPoolToState();
  assert.equal(hState.activeFocus.gatewayId, 'gw-b');

  hState.activeFocus = { type: 'bot', botName: 'nonexistent' };
  healCoord.syncPoolToState();
  assert.equal(hState.activeFocus.gatewayId, undefined);

  // 3. createColdStartFocusRunner: 多网关下缓存实体无 gatewayId 时从 slots[0] 兜底
  const calls = [];
  const csState = {
    activeFocus: { type: 'session', sessionId: '' },
    profilesPhase: 'ready',
    gatewayUrl: '',
    gatewayCount: 2,
    gatewayConnected: true,
    activeGatewayId: '',
    gatewayHealthSummary: { slots: [{ gatewayId: '__default__', connected: true }] },
    profileName: 'newmediaboy',
    profiles: [{ name: 'newmediaboy' }],
    sessions: [],
  };
  const coldBotRunner = createColdStartFocusRunner({
    getState: () => csState,
    resolveActiveClient: () => ({ call: async () => ({}) }),
    getEffectiveUrl: (u) => u,
    selectSession: async (id, opts) => calls.push(['session', id, opts?.gatewayId]),
    openBotChat: async (bot, gw) => calls.push(['bot', bot, gw]),
    getStorageItem: () => null,
  });
  await coldBotRunner.applyColdStartFocus();
  assert.deepEqual(calls, [['bot', 'newmediaboy', '__default__']]);

  const coldSessRunner = createColdStartFocusRunner({
    getState: () => ({
      ...csState,
      profiles: [],
      sessions: [{ id: 's-raw', title: 'Raw' }],
    }),
    resolveActiveClient: () => ({ call: async () => ({}) }),
    getEffectiveUrl: (u) => u,
    selectSession: async (id, opts) => calls.push(['session', id, opts?.gatewayId]),
    openBotChat: async (bot, gw) => calls.push(['bot', bot, gw]),
    getStorageItem: () => null,
  });
  await coldSessRunner.applyColdStartFocus();
  assert.deepEqual(calls[1], ['session', 's-raw', '__default__']);
});

test('停用网关实例后立即隐藏其 BOT/会话/群聊/已完成会话与项目，离线未停用仍保留，重启用可恢复', async () => {
  const prevStorage = globalThis.localStorage;
  const ls = createMemoryStorage();
  globalThis.localStorage = ls;

  let runtime;
  try {
    const configs = [
      { id: 'gw-a', name: 'Alpha', url: 'http://127.0.0.1:18642', enabled: true, routeKind: 'direct' },
      { id: 'gw-b', name: 'Beta', url: 'http://127.0.0.1:18643', enabled: true, routeKind: 'direct' },
    ];
    ls.setItem(GATEWAY_REGISTRY_STORAGE_KEY, JSON.stringify(configs));
    assert.deepEqual(getEnabledGatewayIds(), ['gw-a', 'gw-b']);

    const state = {
      ...createInitialState({ platform: 'win32' }),
      activeGatewayId: 'gw-b',
      activeFocus: { type: 'session', sessionId: 'sess-b', gatewayId: 'gw-b' },
      doneSessionsLoaded: true,
      archivedSessions: [
        { id: 'arch-a', title: 'Done A', botName: 'bot-a', timestamp: 100, time: '10:00', isArchived: true, gatewayId: 'gw-a' },
        { id: 'arch-b', title: 'Done B', botName: 'bot-b', timestamp: 200, time: '10:01', isArchived: true, gatewayId: 'gw-b' },
      ],
      projects: [
        { id: 'proj-a', name: 'Proj A', gatewayId: 'gw-a' },
        { id: 'proj-b', name: 'Proj B', gatewayId: 'gw-b' },
      ],
    };

    const socketFactory = (url) => {
      const sock = new MockSocket(url);
      queueMicrotask(() => sock.open());
      return sock;
    };

    runtime = createMultiGatewayRuntime({
      getDesktopApi: () => ({
        authenticateGateway: async () => ({ ok: true, ticket: 'tk-ok', latency: 5 }),
      }),
      resolvePassword: async () => 'pw',
      socketFactory,
    });
    const coordinator = createMultiGatewayCoordinator({
      runtime,
      getState: () => state,
      render: () => {},
    });

    runtime.syncGateways(configs);
    await runtime.connectAll();
    runtime.setSlotSlice('gw-a', {
      profiles: [{ name: 'bot-a', displayName: 'Bot A', description: '', model: 'm' }],
      sessions: [{ id: 'sess-a', title: 'Sess A', botName: 'bot-a', timestamp: 100, time: '10:00', preview: '' }],
      groups: [{ roomId: 'room-a', name: 'Room A', members: ['bot-a'], createdAt: 100, updatedAt: 100 }],
    });
    runtime.setSlotSlice('gw-b', {
      profiles: [{ name: 'bot-b', displayName: 'Bot B', description: '', model: 'm' }],
      sessions: [{ id: 'sess-b', title: 'Sess B', botName: 'bot-b', timestamp: 200, time: '10:01', preview: '' }],
      groups: [{ roomId: 'room-b', name: 'Room B', members: ['bot-b'], createdAt: 200, updatedAt: 200 }],
    });
    coordinator.syncPoolToState();

    // Contrasting case: enabled but disconnected (offline) gateway stays visible with gatewayOffline=true
    runtime.disconnectGateway('gw-b', true);
    coordinator.syncPoolToState();
    assert.equal(state.profiles.some((p) => p.gatewayId === 'gw-b' && p.gatewayOffline === true), true);
    assert.equal(state.sessions.some((s) => s.gatewayId === 'gw-b' && s.gatewayOffline === true), true);

    // Disable gw-b -> BOTs, active sessions, groups, archived sessions, projects all disappear immediately
    const disabledBConfigs = [
      configs[0],
      { ...configs[1], enabled: false },
    ];
    ls.setItem(GATEWAY_REGISTRY_STORAGE_KEY, JSON.stringify(disabledBConfigs));
    assert.deepEqual(getEnabledGatewayIds(), ['gw-a']);

    runtime.syncGateways(disabledBConfigs);
    runtime.disconnectGateway('gw-b', true);
    coordinator.syncPoolToState();

    assert.deepEqual(state.profiles.map((p) => p.gatewayId), ['gw-a']);
    assert.deepEqual(state.sessions.map((s) => s.gatewayId), ['gw-a']);
    assert.deepEqual(state.groupRooms.map((g) => g.gatewayId), ['gw-a']);
    assert.deepEqual(state.archivedSessions.map((s) => s.gatewayId), ['gw-a']);
    assert.deepEqual(state.projects.map((p) => p.gatewayId), ['gw-a']);
    assert.equal(state.activeGatewayId, 'gw-a');

    // LeftRailSnapshotManager sees zero gw-b items (including Done)
    const railMgr = new LeftRailSnapshotManager({
      getSessions: () => state.sessions,
      getArchivedSessions: () => state.archivedSessions,
      getGroupRooms: () => state.groupRooms,
      getProfiles: () => state.profiles,
      getActiveSessionId: () => state.activeSessionId,
      getActiveFocus: () => state.activeFocus,
      getProfileName: () => state.profileName,
      getSearchQuery: () => '',
      getGatewayCount: () => state.gatewayCount,
      isBotsGroupExpanded: () => true,
      isSessionsGroupExpanded: () => true,
      isGroupsGroupExpanded: () => true,
      getError: () => '',
      isCollapsed: () => false,
      getActivityVariant: () => 'default',
      getActiveRunningSessionIds: () => new Set(),
      getUnreadSessionIds: () => new Set(),
      getActiveStreamingStoredSessionId: () => null,
      getActiveRunningGroupRoomIds: () => new Set(),
      getUnreadGroupRoomIds: () => new Set(),
      getActiveRunningBotNames: () => new Set(),
      getUnreadBotNames: () => new Set(),
      resolveAgentAvatar: () => '',
      resolveTransition: () => ({ transition: 'none' }),
    });
    assert.deepEqual(railMgr.decorateProfiles(1000).map((p) => p.gatewayId), ['gw-a']);
    assert.deepEqual(railMgr.decorateSessions(1000).map((s) => [s.id, s.gatewayId]), [
      ['sess-a', 'gw-a'],
      ['arch-a', 'gw-a'],
    ]);
    assert.deepEqual(railMgr.decorateGroups(1000).map((g) => g.gatewayId), ['gw-a']);

    // fetchArchivedSessions with gatewayCount === 1 still queries connected pool client for gw-a only
    const archivedQueriedGateways = [];
    const sessSvc = createSessionOperationService({
      getState: () => state,
      getGatewayClient: () => null,
      getConnectedGatewayClients: () => coordinator.getConnectedClients().map(({ gatewayId }) => ({
        gatewayId,
        client: {
          listArchivedSessions: async (prof) => {
            archivedQueriedGateways.push(`${gatewayId}:${prof}`);
            return {
              ok: true,
              sessions: prof === 'default'
                ? [{ id: 'arch-a-new', title: 'Done A New', time: '10:05', timestamp: 300 }]
                : [],
            };
          },
        },
      })),
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      setTimedDockNotice: () => {},
      restoreComposerFocus: () => {},
      sessionDrafts: new Map(),
      sessionMessagesCache: new Map(),
      unreadSessionIds: new Set(),
      activeRunningSessionIds: new Set(),
      activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
      sessionHandleRegistry: new SessionHandleRegistry(),
      cacheService: createFakeCacheService(),
      persistSessionsToCache: () => {},
      forgetOlderCursorState: () => {},
      sessionListGeneration: { invalidateForDelete() {} },
      getActiveStreamingStoredSessionId: () => null,
      resetActiveStreamingState: () => {},
      setPendingScrollToBottom: () => {},
      setLastMessagesSnapshot: () => {},
      loadMessages: async () => {},
      openBotChat: async () => {},
      ensureLiveSessionId: async () => '',
    });
    await sessSvc.fetchArchivedSessions({ force: true });
    assert.ok(archivedQueriedGateways.every((entry) => entry.startsWith('gw-a:')));
    assert.deepEqual(state.archivedSessions.map((s) => [s.id, s.gatewayId]), [['arch-a-new', 'gw-a']]);

    // Re-enabling gw-b restores gw-b items from sliceCache & invalidates doneSessionsLoaded on sync
    const wiring = createDesktopMultiGatewayWiring({
      getDesktopApi: () => ({ authenticateGateway: async () => ({ ok: true, ticket: 'tk2', latency: 5 }) }),
      getState: () => state,
      render: () => {},
      socketFactory,
    });
    try {
      state.doneSessionsLoaded = true;
      ls.setItem(GATEWAY_REGISTRY_STORAGE_KEY, JSON.stringify(configs));
      await wiring.syncConfiguredGateways({ configs, connectIds: ['gw-b'] });
      assert.equal(state.doneSessionsLoaded, false);
    } finally {
      wiring.runtime.dispose();
    }

    // Disabling the sole remaining gateway clears aggregated state in unified pool mode
    const soleDisabled = [{ id: DEFAULT_CACHE_GATEWAY_ID, name: 'Solo', url: 'http://127.0.0.1:18642', enabled: false }];
    ls.setItem(GATEWAY_REGISTRY_STORAGE_KEY, JSON.stringify(soleDisabled));
    const soleState = {
      ...createInitialState({ platform: 'win32' }),
      gatewayConnected: true,
      doneSessionsLoaded: true,
      profiles: [{ name: 'default', displayName: 'Default', description: '', model: 'm' }],
      sessions: [{ id: 's-solo', title: 'Solo', timestamp: 1, time: '1', preview: '' }],
      archivedSessions: [{ id: 'a-solo', title: 'Archived Solo', timestamp: 1, time: '1', isArchived: true }],
      groupRooms: [{ roomId: 'r-solo', name: 'Solo Room', members: ['default'], createdAt: 1, updatedAt: 1 }],
      projects: [{ id: 'p-solo', name: 'Solo Project' }],
    };
    const soleRuntime = createMultiGatewayRuntime({
      getDesktopApi: () => ({}),
      resolvePassword: async () => '',
      socketFactory,
    });
    const soleCoord = createMultiGatewayCoordinator({ runtime: soleRuntime, getState: () => soleState, render: () => {} });
    soleRuntime.syncGateways(soleDisabled);
    soleCoord.syncPoolToState();
    assert.deepEqual(soleState.profiles, []);
    assert.deepEqual(soleState.sessions, []);
    assert.deepEqual(soleState.groupRooms, []);
    assert.deepEqual(soleState.archivedSessions, []);
    assert.deepEqual(soleState.projects, []);
    assert.equal(soleState.doneSessionsLoaded, false);
    assert.equal(soleState.gatewayConnected, false);

    let mgBootstrapCalled = 0;
    let disabledCalled = 0;
    const bootHandlers = createAppBootstrapGatewayHandlers({
      multiGateway: {
        bootstrap: async () => { mgBootstrapCalled += 1; },
        wakeAllSlots: async () => 'disconnected',
      },
      onAllGatewaysDisabled: () => { disabledCalled += 1; },
      syncOnResumeAlive: () => {},
    });
    bootHandlers.connect();
    assert.equal(mgBootstrapCalled, 0, '唯一网关被停用时冷启动不得自动调用 bootstrap');
    assert.equal(disabledCalled, 1, '唯一网关被停用时应触发 onAllGatewaysDisabled');
    soleRuntime.dispose();
  } finally {
    runtime?.dispose();
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  }
});
