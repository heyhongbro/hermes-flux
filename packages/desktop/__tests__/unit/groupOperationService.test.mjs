/**
 * 群聊研讨室运维服务（Group Operation Service · D13）纯逻辑单测
 * (packages/desktop/__tests__/unit/groupOperationService.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createGroupOperationService } from '../../dist/renderer/services/groupOperationService.mjs';

function createMockGroupDeps(overrides = {}) {
  let renderCount = 0;
  let disarmCount = 0;
  let generation = 1;
  const unreadGroupRoomIds = new Set();
  const activeRunningGroupRoomIds = new Set();

  const state = {
    activeSessionId: 'sess-1',
    activeLiveSessionId: 'sess-1',
    activeFocus: { type: 'session', sessionId: 'sess-1' },
    groupRooms: [
      { roomId: 'room-init', name: 'Init Room', members: ['bot-a'], updatedAt: 1000 },
    ],
    profiles: [
      { name: 'bot-a', displayName: 'Bot A' },
      { name: 'bot-b', displayName: 'Bot B' },
    ],
    messages: [],
    messagesPhase: 'ready',
    activeGroupSpeaker: null,
    isLoadingOlder: false,
    hasOlderMessages: false,
    ...(overrides.state || {}),
  };

  const mockCall = async (method, params) => {
    if (method === 'groups.list') {
      return {
        rooms: [
          { room_id: 'room-1', name: 'Room Alpha', members: [{ profile: 'bot-a' }, { profile: 'bot-b' }], updated_at: 2000 },
        ],
      };
    }
    if (method === 'groups.log') {
      return {
        events: [
          { event_id: 'm1', text: 'Hello team', actor: { kind: 'member', profile: 'bot-a' }, created_at: 1500 },
        ],
      };
    }
    return null;
  };

  const gatewayClient = 'gatewayClient' in overrides ? overrides.gatewayClient : {
    call: mockCall,
    request: mockCall,
    listProfiles: async () => [{ name: 'bot-a' }, { name: 'bot-b' }],
  };

  const turnExecutionService = {
    resetActiveGroupThread: () => {},
    syncGroupRoomLogsToState: () => {},
    refreshGroupRoomLog: async () => 1,
    sendGroupMessage: async () => {},
    ...(overrides.turnExecutionService || {}),
  };

  const groupPollerManager = {
    isPolling: () => false,
    startAwaitReply: () => {},
    stop: () => {},
    stopAll: () => {},
  };

  return {
    getState: () => state,
    getGatewayClient: () => gatewayClient,
    render: () => { renderCount++; },
    getRenderCount: () => renderCount,
    t: (key, params) => `${key}:${JSON.stringify(params ?? {})}`,
    disarmRollbackOnLeave: () => { disarmCount++; },
    getDisarmCount: () => disarmCount,
    unreadGroupRoomIds,
    activeRunningGroupRoomIds,
    activityTransitionTracker: { clear: () => {} },
    turnExecutionService,
    groupPollerManager,
    persistGroupsToCache: () => {},
    resolveAgentAvatar: () => 'data:image/avatar',
    formatTimestamp: (ts) => String(ts),
    nextLoadMessagesGeneration: () => ++generation,
    getCurrentLoadMessagesGeneration: () => generation,
    logSession: () => {},
    beginSessionEnter: overrides.beginSessionEnter,
    ...(overrides.onActiveFocusChanged ? { onActiveFocusChanged: overrides.onActiveFocusChanged } : {}),
  };
}

test('groupOperationService: fetchGroupRooms normal fetching and authoritative gate', async () => {
  const deps = createMockGroupDeps();
  const service = createGroupOperationService(deps);

  await service.fetchGroupRooms();

  const state = deps.getState();
  assert.equal(state.groupRooms.length, 1);
  assert.equal(state.groupRooms[0].roomId, 'room-1');
  assert.equal(service.isHostedRoom('room-1'), true);
  assert.equal(deps.getRenderCount() > 0, true);
});

test('groupOperationService: fetchGroupRooms retains existing rooms on failure (Failure Is Not Empty)', async () => {
  const deps = createMockGroupDeps({
    gatewayClient: {
      call: async () => { throw new Error('Gateway disconnected'); },
      request: async () => { throw new Error('Gateway disconnected'); },
      listProfiles: async () => [],
    },
  });
  const service = createGroupOperationService(deps);

  await service.fetchGroupRooms();

  const state = deps.getState();
  // 保留 room-init
  assert.equal(state.groupRooms.length, 1);
  assert.equal(state.groupRooms[0].roomId, 'room-init');
});

test('groupOperationService: fetchGroupRooms filters out disbanded rooms', async () => {
  const deps = createMockGroupDeps({
    gatewayClient: {
      call: async (method) => {
        if (method === 'groups.list') {
          return {
            rooms: [
              { room_id: 'room-active', name: 'Active Room', members: [{ profile: 'bot-a' }], updated_at: 2000 },
              { room_id: 'room-disbanded', name: 'Dead Room', members: [{ profile: 'bot-a' }], updated_at: 2000, disbanded_at: 12345 },
            ],
          };
        }
        return null;
      },
      request: async (method) => {
        if (method === 'groups.list') {
          return {
            rooms: [
              { room_id: 'room-active', name: 'Active Room', members: [{ profile: 'bot-a' }], updated_at: 2000 },
              { room_id: 'room-disbanded', name: 'Dead Room', members: [{ profile: 'bot-a' }], updated_at: 2000, disbanded_at: 12345 },
            ],
          };
        }
        return null;
      },
      listProfiles: async () => [{ name: 'bot-a' }],
    },
  });
  const service = createGroupOperationService(deps);

  await service.fetchGroupRooms();

  const state = deps.getState();
  assert.equal(state.groupRooms.length, 1);
  assert.equal(state.groupRooms[0].roomId, 'room-active');
  assert.equal(service.isHostedRoom('room-disbanded'), false);
});

test('groupOperationService: openGroupRoom disarms rollback, switches focus, loads logs, and syncs speaker', async () => {
  const enters = [];
  const deps = createMockGroupDeps({ beginSessionEnter: (id, options) => enters.push({ id, options }) });
  const service = createGroupOperationService(deps);

  // 先拉房间
  await service.fetchGroupRooms();
  await service.openGroupRoom('room-1');

  const state = deps.getState();
  assert.deepEqual(enters, [{ id: 'group:room-1', options: undefined }], '进房间必须锁存进入计划（以 group:roomId 为视口键）');
  assert.equal(deps.getDisarmCount(), 1);
  assert.equal(state.activeFocus.type, 'group');
  assert.equal(state.activeFocus.roomId, 'room-1');
  assert.equal(state.activeSessionId, '', '群聊模式下 activeSessionId 必须置空以杜绝单聊 RPC 逃逸');
  assert.equal(state.activeLiveSessionId, '', '群聊模式下 activeLiveSessionId 必须置空');
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].sender, 'Bot A');
  assert.equal(state.messages[0].senderProfile, 'bot-a');
  assert.equal(state.messagesPhase, 'ready');
  assert.equal(state.activeGroupSpeaker, 'bot-a');
});

test('groupOperationService: syncActiveGroupSpeakerFromMessages resets speaker when not in group focus', () => {
  const deps = createMockGroupDeps({
    state: {
      activeFocus: { type: 'session', sessionId: 's1' },
      activeGroupSpeaker: 'bot-a',
    },
  });
  const service = createGroupOperationService(deps);

  service.syncActiveGroupSpeakerFromMessages();

  assert.equal(deps.getState().activeGroupSpeaker, null);
});

test('groupOperationService: openGroupRoom captures stream anchor when injected', async () => {
  let captured = 0;
  const deps = createMockGroupDeps();
  deps.captureStreamAnchor = () => { captured++; };
  const service = createGroupOperationService(deps);

  await service.fetchGroupRooms();
  await service.openGroupRoom('room-1');
  assert.equal(captured, 1, '切换群聊时必须调用 captureStreamAnchor 捕获前序视口');
});

test('groupOperationService: openGroupRoom handles offline/no-client without crashing and locks group focus', async () => {
  const deps = createMockGroupDeps({
    gatewayClient: null,
  });
  let coldStartCancelled = false;
  deps.cancelColdStartFocus = () => { coldStartCancelled = true; };
  const service = createGroupOperationService(deps);

  await service.openGroupRoom('room-offline');
  const state = deps.getState();

  assert.equal(coldStartCancelled, true, '离线进群必须取消冷启动抢焦');
  assert.equal(state.activeFocus.type, 'group');
  assert.equal(state.activeFocus.roomId, 'room-offline');
  assert.equal(state.activeSessionId, '');
  assert.equal(state.messagesPhase, 'ready');
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].id, 'group_seed_notice');
});

test('groupOperationService: openGroupRoom saves previous session messages to sessionMessagesCache', async () => {
  const sessionMessagesCache = new Map();
  const deps = createMockGroupDeps({
    state: {
      activeSessionId: 'prev-session',
      messages: [
        { id: 'm-old', role: 'user', content: '之前单聊内容' },
      ],
    },
  });
  deps.sessionMessagesCache = sessionMessagesCache;
  const service = createGroupOperationService(deps);

  await service.fetchGroupRooms();
  await service.openGroupRoom('room-1');

  assert.equal(sessionMessagesCache.has('prev-session'), true);
  assert.equal(sessionMessagesCache.get('prev-session').length, 1);
  assert.equal(sessionMessagesCache.get('prev-session')[0].content, '之前单聊内容');
});

test('groupOperationService: createGroupRoom dispatches groups.create when connected and returns null offline', async () => {
  let capturedParams = null;
  const deps = createMockGroupDeps({
    gatewayClient: {
      call: async (method, params) => {
        if (method === 'groups.create') {
          capturedParams = params;
          return { room: { room_id: 'room-created' } };
        }
        return { rooms: [] };
      },
      request: async (method, params) => {
        if (method === 'groups.create') {
          capturedParams = params;
          return { room: { room_id: 'room-created' } };
        }
        return { rooms: [] };
      },
      listProfiles: async () => [{ name: 'bot-a' }, { name: 'bot-b' }],
    },
  });
  const service = createGroupOperationService(deps);
  const res = await service.createGroupRoom('移动端研讨室', ['bot-a', 'bot-b']);
  assert.equal(res?.room?.room_id, 'room-created');
  assert.equal(capturedParams?.name, '移动端研讨室');

  const offlineService = createGroupOperationService(createMockGroupDeps({ gatewayClient: null }));
  assert.equal(await offlineService.createGroupRoom('离线群', ['bot-a', 'bot-b']), null);
});

test('groupOperationService: 跨网关或离开 Bot 进入群聊前必须将过期 profileName 重置为 default', async () => {
  const seenOnFocus = [];
  const deps = createMockGroupDeps({
    state: {
      gatewayCount: 2,
      activeGatewayId: 'gw-1',
      profileName: 'newmediaboy',
      activeFocus: { type: 'bot', botName: 'newmediaboy', gatewayId: 'gw-1' },
      profiles: [{ name: 'newmediaboy', gatewayId: 'gw-1' }],
      groupRooms: [{ roomId: 'room-gw2', name: 'GW2 群', members: ['a'], gatewayId: 'gw-2' }],
    },
    onActiveFocusChanged: () => {
      seenOnFocus.push(deps.getState().profileName);
    },
  });
  const service = createGroupOperationService(deps);
  await service.openGroupRoom('room-gw2', 'gw-2');
  assert.equal(deps.getState().profileName, 'default');
  assert.deepEqual(seenOnFocus, ['default']);
});

test('groupOperationService: disbandGroupRoom 触发 onDropConversationScope 与 onActiveFocusChanged', async () => {
  const dropped = [];
  let focusChanged = 0;
  const deps = createMockGroupDeps({
    state: {
      gatewayCount: 2,
      activeGatewayId: 'gw-2',
      activeFocus: { type: 'group', roomId: 'room-gw2', gatewayId: 'gw-2' },
      activeSessionId: '',
      sessions: [],
      groupRooms: [{ roomId: 'room-gw2', name: 'GW2 Room', members: ['a'], gatewayId: 'gw-2' }],
    },
    gatewayClient: {
      call: async (method) => {
        if (method === 'groups.disband') return { tombstone: true };
        return { rooms: [] };
      },
      request: async (method) => {
        if (method === 'groups.disband') return { tombstone: true };
        return { rooms: [] };
      },
      listProfiles: async () => [],
    },
    onActiveFocusChanged: () => {
      focusChanged += 1;
    },
  });
  deps.onDropConversationScope = (k) => dropped.push(k);
  const service = createGroupOperationService(deps);
  await service.disbandGroupRoom('room-gw2', 'gw-2');
  assert.deepEqual(dropped, ['gw-2::group:room-gw2']);
  assert.equal(focusChanged >= 1, true);
});

