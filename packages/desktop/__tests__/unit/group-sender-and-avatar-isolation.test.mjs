/**
 * 群聊发言人昵称解析与多网关同名 Profile 头像隔离单测。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ActivityTransitionTracker } from '@hermes-flux/core';
import { createGroupOperationService } from '../../dist/renderer/services/groupOperationService.mjs';
import { createAgentAvatarResolver } from '../../dist/renderer/services/profileManagementService.mjs';
import { AgentPresenceManager } from '../../dist/renderer/presence/agentPresenceManager.mjs';

test('群聊发言人：传入 profile ID 时解析为当前网关的 displayName，且不串用另一网关同名 Profile 头像', async () => {
  const profiles = [
    { name: 'default', displayName: 'GW1 猫咪', avatar: 'data:image/png;base64,GW1_CAT', gatewayId: 'gw-1' },
    { name: 'flux-probe-bot', displayName: 'flux2', gatewayId: 'gw-2' },
    { name: 'default', displayName: '小助手', gatewayId: 'gw-2' },
  ];
  const state = {
    gatewayCount: 2,
    activeGatewayId: 'gw-2',
    activeSessionId: '',
    activeLiveSessionId: '',
    activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gw-2' },
    groupRooms: [
      { roomId: 'room-gw2', name: '多智能体研讨室', members: ['flux-probe-bot', 'default'], gatewayId: 'gw-2', updatedAt: 2000 },
    ],
    profiles,
    messages: [],
    messagesPhase: 'ready',
    activeGroupSpeaker: null,
    isLoadingOlder: false,
    hasOlderMessages: false,
  };
  const resolveAgentAvatar = createAgentAvatarResolver({
    state,
    avatarCache: new Map(),
    persistAvatarCache: () => {},
  });
  const mockClient = {
    async request(method) {
      if (method === 'groups.log') {
        return {
          events: [
            { event_id: 'e1', seq: 1, actor: { kind: 'member', id: 'flux-probe-bot', profile: 'flux-probe-bot' }, payload: { text: '你好' }, created_at: 1000 },
            { event_id: 'e2', seq: 2, actor: { kind: 'member', id: 'default', profile: 'default' }, payload: { text: '在的' }, created_at: 2000 },
          ],
        };
      }
      return { ok: true };
    },
  };
  const noop = () => {};
  const service = createGroupOperationService({
    getState: () => state,
    getGatewayClient: () => mockClient,
    getClientForGateway: () => mockClient,
    render: noop,
    t: (k) => k,
    describeRpcError: String,
    activeRunningGroupRoomIds: new Set(),
    unreadGroupRoomIds: new Set(),
    sessionMessagesCache: new Map(),
    resolveAgentAvatar,
    persistGroupsToCache: noop,
    formatTimestamp: () => '21:42',
    scrollStreamToBottom: noop,
    disarmRollbackOnLeave: noop,
    turnExecutionService: { resetActiveGroupThread: noop },
    groupPollerManager: { isPolling: () => false, startAwaitReply: noop, stop: noop, stopAll: noop },
    nextLoadMessagesGeneration: () => 1,
    getCurrentLoadMessagesGeneration: () => 1,
    activityTransitionTracker: new ActivityTransitionTracker({ windowMs: 850 }),
    onDropConversationScope: noop,
    onActiveFocusChanged: noop,
    notifyRoomEntered: noop,
  });

  await service.openGroupRoom('room-gw2', 'gw-2');

  assert.equal(state.messages.length, 2);
  assert.equal(state.messages[0].sender, 'flux2', '发言人应展示 displayName flux2 而非 profile ID');
  assert.equal(state.messages[0].senderProfile, 'flux-probe-bot', 'senderProfile 保留原始 profile ID 以便默认头像色相与左轨一致');
  assert.equal(state.messages[0].senderAvatar, '', '未配置自定义头像时返回空串，由 MessageRow 渲染默认渐变头像');

  assert.equal(state.messages[1].sender, '小助手', 'gw-2 的 default 应显示 gw-2 的 displayName');
  assert.equal(state.messages[1].senderAvatar, '', 'gw-2 未配置头像时绝不能串用 gw-1 的 GW1_CAT');
});

test('多网关 createAgentAvatarResolver：即使存在无 gatewayId 遗留条目，也不会串用到 gw-2', () => {
  const profiles = [
    { name: 'default', displayName: 'Legacy Cat', avatar: 'data:image/png;base64,LEGACY_CAT' },
    { name: 'default', displayName: 'GW2 Bot', gatewayId: 'gw-2' },
  ];
  const resolveAgentAvatar = createAgentAvatarResolver({
    state: { gatewayCount: 2, activeGatewayId: 'gw-2', profiles },
    avatarCache: new Map(),
    persistAvatarCache: () => {},
  });

  assert.equal(
    resolveAgentAvatar('default', 'gw-2'),
    '',
    '双网关下 gw-2 的 default 无头像时，不得回退命中无 gatewayId 的遗留头像',
  );
});

test('在场指示器 AgentPresence：双网关同名 Profile 进入 gw-2 群聊时只暴露 gw-2 的头像', () => {
  const profiles = [
    { name: 'flux-probe-bot', displayName: 'GW1 Probe', avatar: 'data:image/png;base64,GW1_DIVER', gatewayId: 'gw-1' },
    { name: 'default', displayName: 'GW1 Default', avatar: 'data:image/png;base64,GW1_ANIME', gatewayId: 'gw-1' },
    { name: 'flux-probe-bot', displayName: 'flux2', gatewayId: 'gw-2' },
    { name: 'default', displayName: '小助手', gatewayId: 'gw-2' },
  ];
  let capturedSnapshot = null;
  const manager = new AgentPresenceManager({
    activeFocus: { type: 'group', roomId: 'room-gw2', gatewayId: 'gw-2' },
    activeSessionId: '',
    activeGatewayId: 'gw-2',
    activeRunningGroupRoomIds: new Set(),
    isStreamingActiveForCurrentSession: () => false,
    messages: [],
    sideAgentCapsules: [],
    profiles,
    sessions: [],
    groupRooms: [
      { roomId: 'room-gw2', name: '多智能体研讨室', members: ['flux-probe-bot', 'default'], gatewayId: 'gw-2' },
    ],
    profileName: 'default',
    lang: 'zh-CN',
    resolveAgentAvatar: () => '',
    isGroupConversationActive: () => true,
    onUpdateReact: () => {},
  });
  capturedSnapshot = manager.buildAgentPresenceSnapshot();

  assert.equal(capturedSnapshot.identity.kind, 'group');
  assert.equal(capturedSnapshot.identity.profiles.length, 2, '只应保留当前群聊所在 gw-2 的 profiles');
  assert.equal(capturedSnapshot.identity.profiles[0].displayName, 'flux2');
  assert.equal(capturedSnapshot.identity.profiles[0].avatar, undefined);
  assert.equal(capturedSnapshot.identity.profiles[1].displayName, '小助手');
  assert.equal(capturedSnapshot.identity.profiles[1].avatar, undefined);
});
