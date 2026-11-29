/**
 * 账4：Desktop 侧 SubagentStore 网关隔离与断线清理单测
 * (packages/desktop/__tests__/unit/subagent-gateway-scope.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionHandleRegistry, reduceRightPodMode } from '@hermes-flux/core';
import { createSessionStatusService } from '../../dist/renderer/services/sessionStatusService.mjs';
import { createStatusIntegration } from '../../dist/renderer/services/statusIntegration.mjs';

function createMultiGwStatusHarness() {
  const gw1Calls = [];
  const gw2Calls = [];
  const handleReg1 = new SessionHandleRegistry();
  const handleReg2 = new SessionHandleRegistry();
  handleReg1.register({ storedId: 'sess-gw1', liveId: 'live-gw1' });
  handleReg2.register({ storedId: 'sess-gw2', liveId: 'live-gw2' });

  const makeClient = (log) => ({
    async call(method, params) {
      log.push({ method, params });
      if (method === 'session.transcript') {
        return { rows: [{ row_id: 1, role: 'assistant', content: 'detail ok', timestamp: 100 }], running: true, available: true };
      }
      if (method === 'subagent.steer') {
        return { accepted: true, status: 'queued', text: params?.text || '' };
      }
      if (method === 'subagent.interrupt') {
        return { found: true, subagent_id: params?.subagent_id };
      }
      return { ok: true };
    },
    async fetchSessionMessages() {
      return { status: 'success', messages: [] };
    },
    async readFileText() {
      return null;
    },
    async fetchGatewayConfig() {
      return {};
    },
  });

  const gw1Client = makeClient(gw1Calls);
  const gw2Client = makeClient(gw2Calls);

  const state = {
    lang: 'zh',
    activeFocus: { type: 'session', sessionId: 'sess-gw1', gatewayId: 'gateway1' },
    activeGatewayId: 'gateway1',
    gatewayCount: 2,
    activeSessionId: 'sess-gw1',
    activeLiveSessionId: '',
    profileName: 'default',
    inspectorCollapsed: true,
    inspectorFullscreen: false,
    rightPodMode: { kind: 'closed' },
    sessions: [
      { id: 'sess-gw1', botName: 'bot-a', gatewayId: 'gateway1', title: 'G1' },
      { id: 'sess-gw2', botName: 'bot-b', gatewayId: 'gateway2', title: 'G2' },
    ],
    profiles: [
      { name: 'bot-a', displayName: 'Bot A', gatewayId: 'gateway1' },
      { name: 'bot-b', displayName: 'Bot B', gatewayId: 'gateway2' },
    ],
    groupRooms: [],
    messages: [],
  };

  const service = createSessionStatusService({
    getState: () => state,
    getGatewayClient: () => (state.activeGatewayId === 'gateway2' ? gw2Client : gw1Client),
    getClientForGateway: (gwId) => {
      if (gwId === 'gateway1') return gw1Client;
      if (gwId === 'gateway2') return gw2Client;
      return null;
    },
    getSessionHandleRegistry: () => (state.activeGatewayId === 'gateway2' ? handleReg2 : handleReg1),
    getSessionHandleRegistryForGateway: (gwId) => (gwId === 'gateway2' ? handleReg2 : handleReg1),
    getSessionMessagesCache: () => new Map(),
    isStreamingActiveForCurrentSession: () => false,
    getActiveStreamingStoredSessionId: () => null,
    getActiveStreamingMessageId: () => null,
    formatTimestamp: (ts) => String(ts),
    scheduleToolPatch: () => {},
    syncReactMessageList: () => {},
    syncRightPod: () => {},
    syncTitlebar: () => {},
    openFilePreview: () => {},
    insertQuoteToComposer: () => {},
    render: () => {},
    t: (k) => k,
  });

  return { service, state, gw1Calls, gw2Calls, handleReg1, handleReg2 };
}

test('TC-404: onDisconnected(gateway1) 仅清理 gateway1 子代理，禁止 clearAll 误伤 gateway2', () => {
  const { service, state } = createMultiGwStatusHarness();

  service.onGatewayTurnAction(
    {
      type: 'subagent-spawn',
      subagentId: 'sa-shared',
      parentSessionId: 'sess-gw1',
      profile: 'bot-a',
      title: 'GW1 Task',
    },
    (id) => id,
    'gateway1',
  );
  service.onGatewayTurnAction(
    {
      type: 'subagent-spawn',
      subagentId: 'sa-shared',
      parentSessionId: 'sess-gw2',
      profile: 'bot-b',
      title: 'GW2 Task',
    },
    (id) => id,
    'gateway2',
  );

  assert.equal(service.subagentStore.getTasksBySession('sess-gw1', 'gateway1').length, 1);
  assert.equal(service.subagentStore.getTasksBySession('sess-gw2', 'gateway2').length, 1);

  // 当前切到 gateway2 活跃会话，此时 gateway1 断线
  state.activeGatewayId = 'gateway2';
  state.activeFocus = { type: 'session', sessionId: 'sess-gw2', gatewayId: 'gateway2' };
  state.activeSessionId = 'sess-gw2';

  service.onDisconnected('gateway1');

  assert.equal(
    service.subagentStore.getTasksBySession('sess-gw1', 'gateway1').length,
    0,
    'gateway1 断线后必须清除 gateway1 的子代理记录',
  );
  assert.equal(
    service.subagentStore.getTasksBySession('sess-gw2', 'gateway2').length,
    1,
    'TC-404: gateway1 断线绝不可影响 gateway2 的子代理记录',
  );
  service.dispose();
});

test('TC-405: 记录属于 gateway1 而当前聚焦 gateway2 时，详情/steer/interrupt 全部使用 gateway1 的 client', async () => {
  const { service, state, gw1Calls, gw2Calls } = createMultiGwStatusHarness();

  service.onGatewayTurnAction(
    {
      type: 'subagent-spawn',
      subagentId: 'sa-gw1-only',
      parentSessionId: 'sess-gw1',
      profile: 'bot-a',
      title: 'GW1 Worker',
    },
    (id) => id,
    'gateway1',
  );

  // 打开属于 gateway1 的子代理详情（rightPodMode.subagent 必须记录 gatewayId）
  service.openSubagent('sa-gw1-only');
  assert.equal(state.rightPodMode.kind, 'subagent');
  assert.equal(state.rightPodMode.gatewayId, 'gateway1');

  // 校验 reduceRightPodMode 在 open-subagent 与 resolve-subagent-id 上携带并尊重 gatewayId
  const openedMode = reduceRightPodMode(
    { kind: 'status' },
    { type: 'open-subagent', subagentId: 'deleg:x:0', gatewayId: 'gateway1' },
  );
  assert.deepEqual(openedMode, {
    kind: 'subagent',
    subagentId: 'deleg:x:0',
    returnTo: 'status',
    gatewayId: 'gateway1',
  });
  const unchangedOnOtherGw = reduceRightPodMode(openedMode, {
    type: 'resolve-subagent-id',
    oldId: 'deleg:x:0',
    newId: 'sa-other-gw',
    gatewayId: 'gateway2',
  });
  assert.equal(unchangedOnOtherGw.subagentId, 'deleg:x:0');

  // 切焦点到 gateway2，但保留 rightPodMode 指向 gateway1 的子代理
  state.activeGatewayId = 'gateway2';
  state.activeFocus = { type: 'session', sessionId: 'sess-gw2', gatewayId: 'gateway2' };
  state.activeSessionId = 'sess-gw2';

  gw1Calls.length = 0;
  gw2Calls.length = 0;

  // 详情轮询同步：必须命中 gateway1 client
  service.syncPollingForCurrentMode();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(gw1Calls.some((c) => c.method === 'session.transcript'), '详情轮询必须调用 gateway1 client');
  assert.equal(gw2Calls.length, 0, '详情轮询严禁调用当前聚焦的 gateway2 client');

  // steer：必须命中 gateway1 client
  gw1Calls.length = 0;
  gw2Calls.length = 0;
  const steerOk = await service.getRightPodActions().onSteerSubagent('sa-gw1-only', 'focus on tests');
  assert.equal(steerOk, true);
  assert.ok(gw1Calls.some((c) => c.method === 'subagent.steer' && c.params?.session_id === 'live-gw1'));
  assert.equal(gw2Calls.length, 0, 'steer 严禁误发给 gateway2');

  // interrupt：必须命中 gateway1 client
  gw1Calls.length = 0;
  gw2Calls.length = 0;
  service.getRightPodActions().onInterruptSubagent('sa-gw1-only');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(gw1Calls.some((c) => c.method === 'subagent.interrupt' && c.params?.session_id === 'live-gw1'));
  assert.equal(gw2Calls.length, 0, 'interrupt 严禁误发给 gateway2');

  service.dispose();
});

test('TC-406: statusIntegration 透传 gatewayId 并按激活会话归属网关汇总 filesWritten', async () => {
  const state = {
    lang: 'zh',
    activeFocus: { type: 'session', sessionId: 'sess-gw1', gatewayId: 'gateway1' },
    activeGatewayId: 'gateway1',
    gatewayCount: 2,
    activeSessionId: 'sess-gw1',
    activeLiveSessionId: '',
    profileName: 'default',
    inspectorCollapsed: true,
    inspectorFullscreen: false,
    rightPodMode: { kind: 'closed' },
    sessions: [{ id: 'sess-gw1', botName: 'bot-a', gatewayId: 'gateway1' }],
    profiles: [{ name: 'bot-a', gatewayId: 'gateway1' }],
    groupRooms: [{ roomId: 'room-1', name: 'R1', members: ['bot-a'], gatewayId: 'gateway1' }],
    messages: [],
  };
  const h1 = new SessionHandleRegistry();
  const calls = [];
  const client = {
    call: async (method, params) => { calls.push({ method, params }); return { ok: true }; },
    fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    readFileText: async () => null,
    fetchGatewayConfig: async () => ({}),
    getSessionUsage: async () => ({ context_used: 0, context_max: 1000 }),
    getSessionContextBreakdown: async () => ({ categories: [], files: [] }),
    listSpawnTrees: async () => ({ entries: [] }),
  };
  const integration = createStatusIntegration({
    getState: () => state,
    getGatewayClient: () => client,
    getClientForGateway: (gwId) => (gwId === 'gateway1' ? client : null),
    getSessionHandleRegistry: () => h1,
    getSessionHandleRegistryForGateway: () => h1,
    getSessionMessagesCache: () => new Map(),
    isStreamingActiveForCurrentSession: () => false,
    getActiveStreamingStoredSessionId: () => null,
    getActiveStreamingMessageId: () => null,
    formatTimestamp: (ts) => String(ts),
    scheduleToolPatch: () => {},
    syncReactMessageList: () => {},
    syncRightPod: () => {},
    syncTitlebar: () => {},
    openFilePreview: () => {},
    syncComposerHeight: () => {},
    setTimedDockNotice: () => {},
    render: () => {},
    t: (k) => k,
  });

  assert.deepEqual(integration.getActiveSubagentWrittenPaths(), []);
  integration.onSessionActivated('sess-gw1', 'bot-a', 'gateway1');
  integration.onLiveSessionReady('sess-gw1', 'live-gw1', null, 'bot-a', 'gateway1');
  integration.onSessionMessagesLoaded('sess-gw1', 'gateway1');
  integration.service.subagentStore.upsertTask({
    subagentId: 'sa-w1',
    parentSessionId: 'sess-gw1',
    gatewayId: 'gateway1',
    goal: 'Write output',
    status: 'completed',
    filesWritten: ['/gw1/out.md'],
  });
  integration.service.subagentStore.upsertTask({
    subagentId: 'sa-w2',
    parentSessionId: 'sess-gw1',
    gatewayId: 'gateway2',
    goal: 'Other gw write',
    status: 'completed',
    filesWritten: ['/gw2/leak.md'],
  });
  integration.onGatewayTurnAction(
    {
      type: 'subagent-complete',
      subagentId: 'sa-w1',
      parentSessionId: 'sess-gw1',
      goal: 'Write output',
      summary: 'done',
    },
    (id) => id,
    'gateway1',
  );
  assert.deepEqual(integration.getActiveSubagentWrittenPaths(), ['/gw1/out.md']);
  integration.onOpenSubagent('sa-w1');
  assert.equal(state.rightPodMode.gatewayId, 'gateway1');

  integration.onLiveSessionReady('sess-gw1', 'live-gw1', {}, 'bot-a', 'gateway1');
  state.activeSessionId = '';
  assert.deepEqual(integration.getActiveSubagentWrittenPaths(), []);
  state.activeSessionId = 'sess-gw1';
  state.activeFocus = { type: 'session', sessionId: 'sess-gw1' };
  assert.deepEqual(integration.getActiveSubagentWrittenPaths(), ['/gw1/out.md']);

  await integration.onConnected('gateway1');
  integration.onGroupActivated('room-1', 'gateway1');
  await integration.refreshGroupStateNow('room-1', 'gateway1');
  integration.onSessionDeleted('sess-gw1', 'gateway1');
  integration.onDisconnected('gateway1');
  integration.dispose();
});
