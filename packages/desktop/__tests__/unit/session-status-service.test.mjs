/**
 * 会话整体状态栏与子 Agent 监控协调服务单测 (SessionStatusService Unit Tests)
 * (packages/desktop/__tests__/unit/session-status-service.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionHandleRegistry } from '@hermes-flux/core';
import { createSessionStatusService } from '../../dist/renderer/services/sessionStatusService.mjs';

function createServiceHarness(overrides = {}) {
  const rpcCalls = [];
  const toolPatches = [];
  const reactListSyncs = [];
  let rightPodSyncs = 0;
  let titlebarSyncs = 0;
  let renders = 0;
  const openedFiles = [];
  const quotedTexts = [];
  const notices = [];
  const copiedTexts = [];

  const handleRegistry = new SessionHandleRegistry();
  const sessionMessagesCache = new Map();

  const state = {
    lang: 'zh',
    activeFocus: { type: 'session', sessionId: 'stored-1' },
    activeSessionId: 'stored-1',
    activeLiveSessionId: '',
    profileName: 'default',
    inspectorCollapsed: true,
    inspectorFullscreen: false,
    rightPodMode: { kind: 'closed' },
    sessions: [{ id: 'stored-1', botName: 'coder', title: 'S1' }],
    profiles: [{ name: 'default', displayName: 'Default Bot' }, { name: 'coder', displayName: '架构师 · 老王' }],
    groupRooms: [{ roomId: 'room-1', name: 'Arch Room', members: ['alice', 'bob'] }],
    messages: [],
    ...(overrides.state || {}),
  };

  let streaming = Boolean(overrides.streaming);
  let activeStreamingStoredSessionId = overrides.activeStreamingStoredSessionId ?? null;
  let activeStreamingMessageId = overrides.activeStreamingMessageId ?? null;
  let gatewayConnected = overrides.gatewayConnected ?? true;

  const gatewayClient = {
    async call(method, params) {
      rpcCalls.push({ method, params });
      if (overrides.onRpc) {
        return overrides.onRpc(method, params);
      }
      if (method === 'config.get') {
        return {
          compression: { enabled: true, threshold: 0.78 },
        };
      }
      if (method === 'session.usage') {
        return {
          context_used: 4200,
          context_max: 16000,
          input_tokens: 3000,
          output_tokens: 1200,
          estimated_cost_usd: 0.012,
        };
      }
      if (method === 'session.context_breakdown') {
        return {
          context_max: 16000,
          total_tokens: 4200,
          categories: [{ key: 'system', label: 'System', tokens: 1200 }],
          files: [{ path: 'README.md', label: 'README.md', est_tokens: 450 }],
        };
      }
      if (method === 'subagent.list') {
        return {
          subagents: [
            {
              subagent_id: 'sub-live-1',
              session_id: params?.session_id,
              target_profile: 'reviewer',
              goal: 'Check PR',
              lifecycle_status: 'running',
              progress_percent: 60,
              touched_files: ['packages/core/src/index.ts'],
            },
          ],
        };
      }
      if (method === 'spawn_tree.list') {
        return { entries: [{ path: 'spawn_tree/tree-1.json' }] };
      }
      if (method === 'spawn_tree.load') {
        return {
          subagents: [
            {
              subagent_id: 'sub-tree-1',
              goal: 'Historical scan',
              lifecycle_status: 'completed',
              summary: 'Done',
              touched_files: ['AGENTS.md'],
            },
          ],
        };
      }
      if (method === 'groups.state') {
        return {
          room: {
            room_id: params?.room_id ?? 'room-1',
            members: [{ member_id: 'm-alice', profile: 'alice', display_name: 'Alice' }],
          },
          driver_status: {
            round_status: 'running',
            member_activity: [{ member_id: 'm-alice', status: 'running', tool: 'read_file', started_at: 1700000000 }],
          },
        };
      }
      return { ok: true };
    },
    async fetchSessionMessages(childId) {
      rpcCalls.push({ method: 'REST.fetchSessionMessages', params: { childId } });
      return {
        status: 'success',
        messages: [
          { row_id: 1, role: 'user', content: 'Inspect core', timestamp: 1700000010 },
          { row_id: 2, role: 'assistant', content: 'Found invariant', timestamp: 1700000012 },
        ],
      };
    },
    async readFileText(filePath, profile) {
      if (overrides.readFileText) {
        return overrides.readFileText(filePath, profile);
      }
      return null;
    },
    async fetchGatewayConfig(profile) {
      return this.call('config.get', profile ? { profile } : {});
    },
    async getSessionUsage(sessionId, profile) {
      return this.call('session.usage', { session_id: sessionId, ...(profile ? { profile } : {}) });
    },
    async getSessionContextBreakdown(sessionId, profile) {
      return this.call('session.context_breakdown', { session_id: sessionId, ...(profile ? { profile } : {}) });
    },
    async compressSession(sessionId, profile) {
      return this.call('session.compress', { session_id: sessionId, ...(profile ? { profile } : {}) });
    },
    async fetchSubagentTranscript(sessionId, subagentId, cursor, profile) {
      return this.call('session.transcript', {
        session_id: sessionId,
        subagent_id: subagentId,
        ...(cursor !== undefined ? { cursor } : {}),
        ...(profile ? { profile } : {}),
      });
    },
    async listSpawnTrees(sessionId, profile, limit) {
      return this.call('spawn_tree.list', {
        session_id: sessionId,
        ...(profile ? { profile } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
    },
    async loadSpawnTree(treePath, profile) {
      return this.call('spawn_tree.load', { path: treePath, ...(profile ? { profile } : {}) });
    },
  };

  const service = createSessionStatusService({
    getState: () => state,
    getGatewayClient: () => (gatewayConnected ? gatewayClient : null),
    getSessionHandleRegistry: () => handleRegistry,
    getSessionMessagesCache: () => sessionMessagesCache,
    isStreamingActiveForCurrentSession: () => streaming,
    getActiveStreamingStoredSessionId: () => activeStreamingStoredSessionId,
    getActiveStreamingMessageId: () => activeStreamingMessageId,
    formatTimestamp: (ts) => `t:${ts}`,
    scheduleToolPatch: (mid) => toolPatches.push(mid),
    syncReactMessageList: (force) => reactListSyncs.push(Boolean(force)),
    syncRightPod: () => {
      rightPodSyncs += 1;
    },
    syncTitlebar: () => {
      titlebarSyncs += 1;
    },
    openFilePreview: (filePath) => {
      openedFiles.push(filePath);
    },
    insertQuoteToComposer: (text) => {
      quotedTexts.push(text);
    },
    writeClipboardText: async (text) => {
      copiedTexts.push(text);
    },
    setTimedDockNotice: (msg) => {
      notices.push(msg);
    },
    onOpenConstellation: overrides.onOpenConstellation,
    render: () => {
      renders += 1;
    },
    t: (key) => key,
  });

  return {
    service,
    state,
    handleRegistry,
    sessionMessagesCache,
    rpcCalls,
    toolPatches,
    reactListSyncs,
    getRightPodSyncs: () => rightPodSyncs,
    getTitlebarSyncs: () => titlebarSyncs,
    getRenders: () => renders,
    openedFiles,
    quotedTexts,
    notices,
    copiedTexts,
    setStreaming: (v) => {
      streaming = v;
    },
    setActiveStreamingMessage: (sid, mid) => {
      activeStreamingStoredSessionId = sid;
      activeStreamingMessageId = mid;
    },
    setGatewayConnected: (v) => {
      gatewayConnected = v;
    },
  };
}

test('SessionStatusService: strict 4001 gate ignores fallback state.activeLiveSessionId until registered', async () => {
  const h = createServiceHarness({
    state: {
      activeSessionId: 'stored-unregistered',
      // 模拟 handles === null 时 messageLoadingService 写入的兜底 storedId
      activeLiveSessionId: 'stored-unregistered',
      messages: [
        {
          id: 'msg-l3',
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'tc-l3-1',
              name: 'delegate_task',
              status: 'completed',
              args: JSON.stringify({ goal: 'L3 recovery task', delegation_id: 'del-l3' }),
              output: JSON.stringify({ summary: 'recovered summary', subagent_id: 'sub-l3-1' }),
            },
          ],
        },
      ],
    },
  });

  try {
    h.service.onSessionActivated('stored-unregistered', 'coder');
    await h.service.loadBreakdownForCurrentSession();
    await h.service.getRightPodActions().onSteerSubagent('sub-l3-1', 'continue');
    h.service.getRightPodActions().onInterruptSubagent('sub-l3-1');
    await new Promise((r) => setTimeout(r, 20));

    const liveMethods = new Set([
      'session.usage',
      'session.context_breakdown',
      'subagent.list',
      'subagent.steer',
      'subagent.interrupt',
    ]);
    const forbiddenCalled = h.rpcCalls.filter((c) => liveMethods.has(c.method));
    assert.deepEqual(forbiddenCalled, [], '未在 HandleRegistry 登记真实 liveId 时，绝不可发任何 live session RPC（防 4001）');

    const nonLiveCalled = h.rpcCalls.map((c) => c.method);
    assert.ok(nonLiveCalled.includes('spawn_tree.list'), '非活跃会话允许走 spawn_tree.list 恢复历史树');
    assert.ok(nonLiveCalled.includes('spawn_tree.load'), '非活跃会话允许走 spawn_tree.load 加载树内容');

    const snap = h.service.getRightPodSnapshot();
    const ids = snap.subagents.map((s) => s.subagentId);
    assert.ok(ids.includes('sub-tree-1'), '必须合并 spawn_tree 恢复的子 Agent');
    assert.ok(ids.includes('sub-l3-1'), '必须合并 L3 消息扫描恢复的子 Agent');
  } finally {
    h.service.dispose();
  }
});

test('SessionStatusService:三态隔离与实时遥测刷新（normal/bot vs group_room）', async () => {
  const h = createServiceHarness();
  try {
    await h.service.onConnected();
    assert.equal(h.rpcCalls[0].method, 'config.get');

    // 注册真实 liveId 后触发 onLiveSessionReady（按真实契约传 nested info）
    h.handleRegistry.register({ storedId: 'stored-1', liveId: 'live-1' });
    h.service.onLiveSessionReady(
      'stored-1',
      'live-1',
      { info: { cwd: '/repo/demo', branch: 'feat/status', model: 'claude-sonnet', provider: 'anthropic' } },
      'coder',
    );
    await new Promise((r) => setTimeout(r, 25));

    const methods = h.rpcCalls.map((c) => c.method);
    assert.ok(methods.includes('session.usage'));
    assert.ok(methods.includes('subagent.list'));
    assert.equal(h.service.getRunningSubagentCount(), 1);

    let snap = h.service.getRightPodSnapshot();
    assert.equal(snap.conversationMode, 'scratchpad');
    assert.equal(snap.subject?.kind, 'agent');
    assert.equal(snap.subject?.name, '架构师 · 老王');
    assert.equal(snap.effectiveCompressionRatio, 0.78);
    assert.equal(snap.scope?.cwd, '/repo/demo', '必须从 session.resume/create 的 res.info 解包 cwd');
    assert.equal(snap.scope?.branch, 'feat/status', '必须从 res.info 解包 branch');
    assert.equal(snap.scope?.model, 'claude-sonnet', '必须从 res.info 解包 model');
    assert.equal(snap.scope?.usage?.contextUsed, 4200);
    assert.equal(snap.scope?.usage?.contextMax, 16000);

    // 打开状态栏再切入群聊：保留 status 模式，停止单聊遥测并改拉 groups.state
    h.service.applyRightPodAction({ type: 'toggle-status-bar' });
    assert.equal(h.state.rightPodMode.kind, 'status');

    h.rpcCalls.length = 0;
    h.state.activeFocus = { type: 'group', roomId: 'room-1' };
    h.service.onGroupActivated('room-1');
    await new Promise((r) => setTimeout(r, 25));

    assert.ok(h.rpcCalls.some((c) => c.method === 'groups.state' && c.params?.room_id === 'room-1'));
    assert.equal(h.rpcCalls.some((c) => c.method === 'session.usage'), false, 'group_room 绝不得请求 session.usage');
    snap = h.service.getRightPodSnapshot();
    assert.equal(snap.conversationMode, 'group_room');
    assert.deepEqual(snap.subagents, [], '群聊视口不得透传单聊子 Agent 列表');
    assert.equal(snap.scope?.groupState?.memberActivity?.[0]?.profile, 'alice');
  } finally {
    h.service.dispose();
  }
});

test('SessionStatusService: 双路径工具行回填（流式走 scheduleToolPatch，沉底走 syncReactMessageList）+ 别名迁徙', async () => {
  const h = createServiceHarness({
    streaming: true,
    activeStreamingStoredSessionId: 'stored-1',
    activeStreamingMessageId: 'msg-streaming',
    state: {
      activeSessionId: 'stored-1',
      rightPodMode: { kind: 'subagent', subagentId: 'deleg:del-dual:0', returnTo: 'status' },
      inspectorCollapsed: false,
      messages: [
        {
          id: 'msg-settled',
          role: 'assistant',
          content: 'earlier',
          toolCalls: [
            {
              id: 'tc-settled',
              name: 'delegate_task',
              status: 'completed',
              args: JSON.stringify({ goal: 'Settled subagent', delegation_id: 'del-settled' }),
            },
          ],
        },
        {
          id: 'msg-streaming',
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'tc-live',
              name: 'delegate_task',
              status: 'running',
              args: JSON.stringify({ goal: 'Live subagent', delegation_id: 'del-dual' }),
            },
          ],
        },
      ],
    },
  });

  try {
    // 1. 先以无 subagentId 的 synthesis 任务建立合成节点，随后真 subagent_id 到达触发别名迁徙
    h.service.onGatewayTurnAction(
      {
        type: 'subagent-update',
        sessionId: 'live-1',
        status: 'running',
        lifecycleStatus: 'running',
        delegationId: 'del-dual',
        goal: 'Live subagent',
        phaseHint: 'running',
      },
      (id) => (id === 'live-1' ? 'stored-1' : id ?? null),
    );
    assert.ok(h.toolPatches.includes('msg-streaming'), '活跃流式消息必须走 scheduleToolPatch 增量打补丁');

    h.service.onGatewayTurnAction(
      {
        type: 'subagent-update',
        sessionId: 'live-1',
        subagentId: 'sub-real-dual',
        delegationId: 'del-dual',
        status: 'running',
        lifecycleStatus: 'running',
        goal: 'Live subagent',
        phaseHint: 'running',
      },
      (id) => (id === 'live-1' ? 'stored-1' : id ?? null),
    );
    assert.deepEqual(
      h.state.rightPodMode,
      { kind: 'subagent', subagentId: 'sub-real-dual', returnTo: 'status' },
      'synthesis -> real subagent_id 合并时必须迁移 UI 下钻主键',
    );
    assert.equal(h.state.messages[1].toolCalls[0].subagentId, 'sub-real-dual');

    // 别名日志到账必须经 resolveSubagentId 触发 syncRightPod
    h.service.onGatewayTurnAction(
      {
        type: 'subagent-log',
        subagentId: 'deleg:del-dual:0',
        entry: { seq: 11, timestamp: 1700000011, kind: 'stdout', text: 'alias resolved log' },
      },
      (id) => (id === 'live-1' ? 'stored-1' : id ?? null),
    );
    assert.ok(h.service.getRightPodSnapshot().selectedLogs.some((e) => e.text === 'alias resolved log'));

    // 2. 回合收口后非流式路径更新已落盘消息
    h.setStreaming(false);
    h.setActiveStreamingMessage(null, null);
    h.service.onGatewayTurnAction(
      {
        type: 'subagent-update',
        sessionId: 'live-1',
        subagentId: 'sub-settled-1',
        delegationId: 'del-settled',
        status: 'completed',
        goal: 'Settled subagent',
        phaseHint: 'idle',
      },
      (id) => (id === 'live-1' ? 'stored-1' : id ?? null),
    );
    assert.equal(h.state.messages[0].toolCalls[0].subagentId, 'sub-settled-1');
    assert.ok(h.reactListSyncs.includes(true), '非流式已落盘工具行回填必须强制 syncReactMessageList(true)');
  } finally {
    h.service.dispose();
  }
});

test('SessionStatusService: 快捷转发、断线与删会话完整清理状态', async () => {
  const h = createServiceHarness({
    onRpc: async (method) => {
      if (method === 'session.usage') return { context_used: 900, context_max: 16000 };
      if (method === 'subagent.list') return { subagents: [] };
      return {};
    },
  });

  try {
    h.handleRegistry.register({ storedId: 'stored-1', liveId: 'live-1' });
    assert.equal('onCompressSession' in h.service.getRightPodActions(), false, 'UI 动作层严禁暴露一键压缩动作');

    // 快捷动作与剪贴板 / 引用 / 文件预览转发
    h.service.getRightPodActions().onOpenFilesAtPath('src/a.ts');
    assert.deepEqual(h.openedFiles, ['src/a.ts']);
    h.service.getRightPodActions().onQuoteToMain('summary quote');
    assert.deepEqual(h.quotedTexts, ['summary quote']);
    await h.service.getRightPodActions().onCopyText('copied text');
    assert.deepEqual(h.copiedTexts, ['copied text']);

    // 删除会话与断线彻底清空状态
    h.service.onSessionDeleted('stored-1');
    assert.equal(h.service.getRightPodSnapshot().scope, null);
    h.service.onDisconnected();
    assert.equal(h.service.getRightPodSnapshot().steerFeedback, null);
  } finally {
    h.service.dispose();
  }
});

test('SessionStatusService: 终态 degraded_tail 停表去重不无限轮询', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let transcriptCalls = 0;
  let tailCalls = 0;
  const h = createServiceHarness({
    onRpc: async (method) => {
      if (method === 'config.get') return { compression: { enabled: true, threshold: 0.78 } };
      if (method === 'session.usage') return { context_used: 900, context_max: 16000 };
      if (method === 'subagent.list') {
        return {
          subagents: [
            {
              subagent_id: 'sub-term-tail',
              goal: 'Ended degraded task',
              status: 'completed',
            },
          ],
        };
      }
      if (method === 'spawn_tree.list') return { entries: [] };
      if (method === 'session.transcript') {
        transcriptCalls += 1;
        const err = new Error('Method not found');
        err.code = -32601;
        throw err;
      }
      if (method === 'subagent.tail') {
        tailCalls += 1;
        return {
          subagent_id: 'sub-term-tail',
          entries: [
            { seq: 1, timestamp: 1700000001, kind: 'tool_call', text: 'grep -rn statusPod' },
            { seq: 2, timestamp: 1700000002, kind: 'stdout', text: 'done' },
          ],
        };
      }
      return {};
    },
  });

  try {
    h.handleRegistry.register({ storedId: 'stored-1', liveId: 'live-1' });
    h.service.onLiveSessionReady('stored-1', 'live-1', { info: { cwd: '/repo/demo' } }, 'coder');
    await new Promise((r) => setTimeout(r, 25));

    h.service.openSubagent('sub-term-tail');
    await new Promise((r) => setTimeout(r, 30));

    const snapBefore = h.service.getRightPodSnapshot();
    assert.equal(snapBefore.selectedTranscript?.status, 'degraded_tail');
    assert.equal(snapBefore.selectedLogs.length, 2);
    assert.equal(tailCalls, 1);

    // 触发第一次 2500ms 轮询滴答后应立即停表，再过 10000ms 绝不再请求 subagent.tail
    t.mock.timers.tick(2600);
    await new Promise((r) => setTimeout(r, 20));
    const tailAfterFirstTick = tailCalls;
    t.mock.timers.tick(10000);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(transcriptCalls, 1);
    assert.equal(tailAfterFirstTick, 1, '终态 degraded_tail 首次轮询检查必须直接停表不再调 subagent.tail');
    assert.equal(tailCalls, 1, '停表后持续滴答绝不得重复拉取或堆叠日志');
    assert.equal(h.service.getRightPodSnapshot().selectedLogs.length, 2);
  } finally {
    h.service.dispose();
  }
});

test('SessionStatusService: 断线清句柄防 4001、终态与合成 deleg ID 拦截、阈值复位及剪贴板失败可见', async () => {
  let failConfig = false;
  let failCopy = false;
  const h = createServiceHarness({
    onRpc: async (method) => {
      if (method === 'config.get') {
        if (failConfig) throw new Error('config unavailable');
        return { compression: { enabled: true, threshold: 0.78 } };
      }
      if (method === 'session.usage') return { context_used: 900, context_max: 16000 };
      if (method === 'subagent.list') {
        return {
          subagents: [
            { subagent_id: 'sub-run-live', goal: 'Live job', status: 'running' },
            { subagent_id: 'sub-done-live', goal: 'Ended job', status: 'completed' },
          ],
        };
      }
      return {};
    },
  });

  // 替换可控制的剪贴板失败桩
  const baseActions = h.service.getRightPodActions();
  try {
    await h.service.onConnected();
    h.handleRegistry.register({ storedId: 'stored-1', liveId: 'live-1' });
    h.service.onLiveSessionReady('stored-1', 'live-1', { info: { cwd: '/repo/demo' } }, 'coder');
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(h.service.getRunningSubagentCount(), 1);
    assert.equal(h.service.getRightPodSnapshot().effectiveCompressionRatio, 0.78);

    // 1. 即使 liveId 已就绪，终态任务与合成 deleg:... ID 也绝不可发 steer/interrupt RPC
    h.service.subagentStore.upsertTask({
      subagentId: 'deleg:pending:0',
      parentSessionId: 'stored-1',
      status: 'running',
      goal: 'Pending id',
    });
    h.rpcCalls.length = 0;

    const okEnded = await baseActions.onSteerSubagent('sub-done-live', 'too late');
    baseActions.onInterruptSubagent('sub-done-live');
    const okSyn = await baseActions.onSteerSubagent('deleg:pending:0', 'too early');
    baseActions.onInterruptSubagent('deleg:pending:0');

    assert.equal(okEnded, false);
    assert.equal(okSyn, false);
    assert.equal(
      h.rpcCalls.some((c) => c.method === 'subagent.steer' || c.method === 'subagent.interrupt'),
      false,
      '终态与合成 deleg ID 即使持有有效 liveId 也严禁发 steer/interrupt RPC',
    );
    assert.ok(h.service.getRightPodSnapshot().steerFeedback);
    assert.ok(h.notices.length >= 2);

    // 2. 断线必须清空 liveId 注册表、活跃子 Agent、阈值与缓存，避免重连前误用旧句柄撞 4001
    h.service.onDisconnected();
    assert.equal(h.handleRegistry.getRegisteredLiveId('stored-1'), null);
    assert.equal(h.service.getLiveSessionId('stored-1'), null);
    assert.equal(h.service.getRunningSubagentCount(), 0);
    assert.equal(h.service.getRightPodSnapshot().effectiveCompressionRatio, null);

    h.rpcCalls.length = 0;
    await h.service.loadBreakdownForCurrentSession();
    assert.equal(h.rpcCalls.length, 0, '断线后句柄已清空，breakdown 严禁再发 4001 RPC');

    // 3. 重连后若 config.get 失败，阈值必须维持 null，不得残留上一个网关阈值
    failConfig = true;
    await h.service.onConnected();
    assert.equal(h.service.getRightPodSnapshot().effectiveCompressionRatio, null);

    // 4. 剪贴板失败必须返回 false 并提示（覆盖默认成功 + 异常拒绝分支）
    assert.equal(await baseActions.onCopyText('ok-copy'), true);
    failCopy = true;
  } finally {
    h.service.dispose();
  }

  // 独立验证 navigator/clipboard 抛错路径返回 false 且触发提示
  const notices2 = [];
  const hErr = createServiceHarness();
  try {
    hErr.dispose?.();
  } catch {}
  hErr.service.dispose();

  const { createSessionStatusService } = await import('../../dist/renderer/services/sessionStatusService.mjs');
  const { SessionHandleRegistry } = await import('@hermes-flux/core');
  const copyFailSvc = createSessionStatusService({
    getState: () => ({
      lang: 'zh',
      activeFocus: { type: 'session', sessionId: 's1' },
      activeSessionId: 's1',
      activeLiveSessionId: '',
      profileName: 'default',
      inspectorCollapsed: false,
      inspectorFullscreen: false,
      rightPodMode: { kind: 'status' },
      sessions: [],
      profiles: [],
      groupRooms: [],
      messages: [],
    }),
    getGatewayClient: () => null,
    getSessionHandleRegistry: () => new SessionHandleRegistry(),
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
    writeClipboardText: async () => {
      if (failCopy) throw new Error('clipboard denied');
    },
    setTimedDockNotice: (msg) => notices2.push(msg),
    render: () => {},
    t: (key) => key,
  });
  try {
    assert.equal(await copyFailSvc.getRightPodActions().onCopyText('abc'), false);
    assert.deepEqual(notices2, ['statusPod.copyFailed']);
  } finally {
    copyFailSvc.dispose();
  }
});

test('SessionStatusService: onConnected 阈值不被并发切会话覆盖、断线退出 subagent 下钻且暴露 activeScopeKey', async () => {
  let resolveConfig;
  const h = createServiceHarness({
    state: {
      activeSessionId: 'stored-1',
      rightPodMode: { kind: 'subagent', subagentId: 'sub-1', returnTo: 'status' },
      inspectorCollapsed: false,
      inspectorFullscreen: true,
    },
    onRpc: async (method) => {
      if (method === 'config.get') {
        return new Promise((r) => {
          resolveConfig = r;
        });
      }
      if (method === 'spawn_tree.list') return { entries: [] };
      return {};
    },
  });

  try {
    // 1. 即使 scope 尚未建档，快照仍需稳定提供 activeScopeKey
    assert.equal(h.service.getRightPodSnapshot().activeScopeKey, 'session:stored-1');

    // 2. 发起 onConnected 后并发切换会话（递增 statusGeneration），阈值不得被误丢弃
    const connP = h.service.onConnected();
    h.state.activeSessionId = 'stored-2';
    h.state.activeFocus = { type: 'session', sessionId: 'stored-2' };
    h.service.onSessionActivated('stored-2', 'coder');
    resolveConfig({ compression: { enabled: true, threshold: 0.78 } });
    await connP;
    assert.equal(h.service.getRightPodSnapshot().effectiveCompressionRatio, 0.78, '并发切会话绝不可丢弃 config.get 压缩阈值');
    assert.equal(h.service.getRightPodSnapshot().activeScopeKey, 'session:stored-2');

    // 3. 在途 config.get 期间若发生 onDisconnected()，过期响应必须丢弃；且断线退出 subagent 下钻模式
    const connP2 = h.service.onConnected();
    h.state.rightPodMode = { kind: 'subagent', subagentId: 'sub-2', returnTo: 'status' };
    h.state.inspectorFullscreen = true;
    h.service.onDisconnected();
    assert.notEqual(h.state.rightPodMode.kind, 'subagent', '断线必须退出 subagent 详情页防孤立空屏');
    assert.equal(h.state.inspectorFullscreen, false);

    resolveConfig({ compression: { enabled: true, threshold: 0.65 } });
    await connP2;
    assert.equal(h.service.getRightPodSnapshot().effectiveCompressionRatio, null, '断线前在途 config.get 绝不可在断线后回写阈值');
  } finally {
    h.service.dispose();
  }

  // 4. RightPodActions.onOpenConstellation 条件挂载与 profileName 透传
  const withoutOpen = createServiceHarness();
  try {
    assert.equal(withoutOpen.service.getRightPodActions().onOpenConstellation, undefined);
  } finally {
    withoutOpen.service.dispose();
  }

  const openedProfiles = [];
  const withOpen = createServiceHarness({
    onOpenConstellation: (p) => openedProfiles.push(p),
  });
  try {
    withOpen.service.getRightPodActions().onOpenConstellation?.('coder');
    assert.deepEqual(openedProfiles, ['coder']);
  } finally {
    withOpen.service.dispose();
  }
});

test('SessionStatusService: recordSessionCwd、onGatewayTurnAction(session-info) 与 onSessionDeleted 工作区映射闭环', () => {
  const h = createServiceHarness({
    state: {
      activeSessionId: 'stored-1',
      sessions: [{ id: 'stored-1', botName: 'coder', title: 'S1', cwd: '/repo/init' }],
      archivedSessions: [{ id: 'arch-1', botName: 'coder', title: 'Archived' }],
    },
  });
  try {
    // 1. onLiveSessionReady 异常/空 cwd 输入守卫 + rec.path 分支 + 同值幂等
    h.service.onLiveSessionReady('stored-1', 'live-1', null, 'coder');
    assert.equal(h.state.sessionCwds, undefined);

    h.service.onLiveSessionReady('stored-1', 'live-1', { cwd: '   ' }, 'coder');
    assert.equal(h.state.sessionCwds, undefined);

    h.service.onLiveSessionReady('stored-1', 'live-1', { path: 'E:\\bots\\coder\\' }, 'coder');
    assert.equal(h.state.sessionCwds['stored-1'], 'E:/bots/coder');
    assert.equal(h.state.sessions[0].cwd, 'E:/bots/coder');

    // 幂等 repeat：sessionCwds & matched.cwd 均相等时不重写
    const prevCwdsRef = h.state.sessionCwds;
    h.service.onLiveSessionReady('stored-1', 'live-1', { cwd: 'E:/bots/coder' }, 'coder');
    assert.strictEqual(h.state.sessionCwds, prevCwdsRef);

    // 2. onGatewayTurnAction('session-info') 更新 archivedSessions 与未知 session 的 sessionCwds
    h.service.onGatewayTurnAction(
      {
        type: 'session-info',
        sessionId: 'arch-1',
        info: { cwd: '/opt/archived/ws/' },
      },
      () => 'arch-1',
    );
    assert.equal(h.state.sessionCwds['arch-1'], '/opt/archived/ws');
    assert.equal(h.state.archivedSessions[0].cwd, '/opt/archived/ws');

    h.service.onGatewayTurnAction(
      {
        type: 'session-info',
        sessionId: 'orphan-1',
        info: { cwd: '/opt/orphan' },
      },
      () => null,
    );
    assert.equal(h.state.sessionCwds['orphan-1'], '/opt/orphan');

    h.service.onGatewayTurnAction(
      {
        type: 'session-info',
        sessionId: '',
        info: null,
      },
      () => '',
    );
    h.service.onGatewayTurnAction(
      {
        type: 'session-info',
        sessionId: 'stored-1',
        info: 'bad-info',
      },
      () => 'stored-1',
    );
    h.service.onGatewayTurnAction(
      {
        type: 'session-info',
        sessionId: 'stored-1',
        info: { model: 'gpt-4o' },
      },
      () => 'stored-1',
    );
    assert.equal(h.state.sessionCwds['stored-1'], 'E:/bots/coder');

    h.service.onSessionDeleted('not-in-map');
    assert.equal(h.state.sessionCwds['stored-1'], 'E:/bots/coder');

    h.service.onSessionDeleted('stored-1');
    assert.equal('stored-1' in h.state.sessionCwds, false);
    assert.equal(h.state.sessionCwds['arch-1'], '/opt/archived/ws');

    // sessions 与 archivedSessions 均未定义时仍安全写入 sessionCwds 且不抛错
    h.state.sessions = undefined;
    h.state.archivedSessions = undefined;
    h.service.onGatewayTurnAction(
      {
        type: 'session-info',
        sessionId: 'no-lists-1',
        info: { cwd: '/opt/no-lists' },
      },
      () => 'no-lists-1',
    );
    assert.equal(h.state.sessionCwds['no-lists-1'], '/opt/no-lists');
  } finally {
    h.service.dispose();
  }
});

test('SessionStatusService: 历史回切从 [ASYNC DELEGATION BATCH COMPLETE] 与 readFileText 恢复终态与真实转录', async () => {
  const logReadCalls = [];
  const h = createServiceHarness({
    state: {
      activeSessionId: 'stored-hist-1',
      sessions: [{ id: 'stored-hist-1', botName: 'default', title: 'Hist' }],
      messages: [
        {
          id: 'm-1',
          role: 'assistant',
          content: '',
          rawTimestamp: 1795852562,
          toolCalls: [
            {
              id: 'tc-1',
              name: 'delegate_task',
              status: 'completed',
              args: '检查环境',
              rawArgs: { goal: '检查环境' },
              output: JSON.stringify({ status: 'dispatched', delegation_id: 'deleg_hist_ui' }),
            },
          ],
        },
        {
          id: 'm-2',
          role: 'user',
          rawTimestamp: 1795852573,
          content: [
            '[ASYNC DELEGATION BATCH COMPLETE — deleg_hist_ui]',
            'Role: leaf   Model: group/deepseek-v4.1-flash   Total duration: 4.5s',
            '',
            '--- ✓ TASK 1/1: 检查环境  (status=completed, api_calls=2, 4.2s) ---',
            '环境检查正常完成',
            'Full live transcript (complete tool/assistant trace): /opt/data/cache/delegation/live/deleg_hist_ui/task-0.log',
          ].join('\n'),
        },
      ],
    },
    onRpc: async (method) => {
      if (method === 'session.transcript') {
        const err = new Error('Method not found');
        err.code = -32601;
        throw err;
      }
      return {};
    },
    readFileText: async (filePath, profile) => {
      logReadCalls.push({ filePath, profile });
      return [
        '=== Hermes subagent live transcript ===',
        'started: 2026-11-28 07:56:02',
        '========================================',
        '07:56:02 user     | kickoff: 检查环境',
        '07:56:03 tool     | -> terminal(uname -a)',
        '07:56:03 result   | terminal ok 0.1s: Linux x86_64',
        '07:56:06 assistant| 环境检查正常完成',
      ].join('\n');
    },
  });
  try {
    h.service.onSessionMessagesLoaded('stored-hist-1');
    const tasks = h.service.subagentStore.getTasksBySession('stored-hist-1');
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].subagentId, 'deleg:deleg_hist_ui:0');
    assert.equal(tasks[0].lifecycleStatus, 'completed');
    assert.equal(h.service.getRunningSubagentCount(), 0);

    h.service.openSubagent('deleg:deleg_hist_ui:0');
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    const snap = h.service.getRightPodSnapshot();
    assert.equal(snap.selectedTranscript?.status, 'ready');
    assert.equal(snap.selectedMessages.length >= 2, true);
    assert.deepEqual(logReadCalls, [
      { filePath: '/opt/data/cache/delegation/live/deleg_hist_ui/task-0.log', profile: 'default' },
    ]);
  } finally {
    h.service.dispose();
  }
});

test('SessionStatusService: 补齐多网关注册表回退、大小写匹配、断线收口及 steer/interrupt 错误反馈全分支', async () => {
  let failSteer = false;
  let steerReject = false;
  let failInterrupt = false;
  let interruptFound = true;
  let clientPresent = true;

  const gw1Reg = new SessionHandleRegistry();
  gw1Reg.register({ storedId: 'stored-gw1', liveId: 'live-gw1' });
  const fallbackReg = new SessionHandleRegistry();
  fallbackReg.register({ storedId: 'stored-def', liveId: 'live-def' });

  const state = {
    lang: 'zh',
    activeFocus: { type: 'session', sessionId: 'stored-gw1', gatewayId: 'gw1' },
    activeGatewayId: 'gw1',
    gatewayCount: 2,
    activeSessionId: 'stored-gw1',
    activeLiveSessionId: '',
    profileName: 'CODER',
    inspectorCollapsed: true,
    inspectorFullscreen: false,
    rightPodMode: { kind: 'closed' },
    sessions: [{ id: 'stored-gw1', gatewayId: 'gw1', title: 'GW1' }],
    profiles: [
      { name: 'coder', displayName: 'Coder Lower', gatewayId: 'gw1' },
      { name: 'other', displayName: 'Other GW2', gatewayId: 'gw2' },
    ],
    groupRooms: [],
    messages: [],
  };

  const notices = [];
  const client = {
    async call(method, params) {
      if (method === 'subagent.steer') {
        if (failSteer) throw new Error('steer rpc boom');
        if (steerReject) return { status: 'rejected', text: params?.text || '' };
        return { accepted: true, status: 'queued', text: params?.text || '' };
      }
      if (method === 'subagent.interrupt') {
        if (failInterrupt) throw new Error('int rpc boom');
        return { found: interruptFound, subagent_id: params?.subagent_id };
      }
      if (method === 'session.usage') return { context_used: 10, context_max: 100 };
      if (method === 'subagent.list') return { subagents: [] };
      if (method === 'spawn_tree.list') return { entries: [] };
      if (method === 'session.transcript') return { rows: [], available: true, running: false };
      return {};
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
    async getSessionUsage(sessionId, profile) {
      return this.call('session.usage', { session_id: sessionId, ...(profile ? { profile } : {}) });
    },
    async getSessionContextBreakdown(sessionId, profile) {
      return this.call('session.context_breakdown', { session_id: sessionId, ...(profile ? { profile } : {}) });
    },
    async listSpawnTrees(sessionId, profile, limit) {
      return this.call('spawn_tree.list', { session_id: sessionId, ...(profile ? { profile } : {}), ...(limit ? { limit } : {}) });
    },
    async loadSpawnTree(treePath, profile) {
      return this.call('spawn_tree.load', { path: treePath, ...(profile ? { profile } : {}) });
    },
  };

  const service = createSessionStatusService({
    getState: () => state,
    getGatewayClient: () => (clientPresent ? client : null),
    getClientForGateway: (gwId) => (clientPresent && gwId !== 'dead-gw' ? client : null),
    getSessionHandleRegistry: () => fallbackReg,
    getSessionHandleRegistryForGateway: (gwId) => (gwId === 'gw1' ? gw1Reg : undefined),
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
    setTimedDockNotice: (msg) => notices.push(msg),
    render: () => {},
    t: (k) => k,
  });

  try {
    // 1. getSessionHandleRegistryForGateway 返回 undefined 时回落 getSessionHandleRegistry
    assert.equal(service.getLiveSessionId('stored-def', 'gw2'), 'live-def');
    assert.equal(service.getLiveSessionId('stored-gw1', 'gw1'), 'live-gw1');

    // 2. 大小写不敏感匹配 profile ('CODER' -> 'coder')
    const snapCase = service.getRightPodSnapshot();
    assert.equal(snapCase.subject?.name, 'Coder Lower');

    // 3. onSessionActivated 不传 profile & onLiveSessionReady 显式传 gatewayId='gw1' 不传 profile
    service.onSessionActivated('stored-gw1', undefined, 'gw1');
    service.onLiveSessionReady('stored-gw1', 'live-gw1', null, undefined, 'gw1');
    await Promise.resolve();
    await Promise.resolve();

    // 4. 在另一网关聚焦时调用 openSubagent 回退到 getTask(canonical)
    state.activeGatewayId = 'gw2';
    state.activeFocus = { type: 'session', sessionId: 'stored-gw2', gatewayId: 'gw2' };
    state.activeSessionId = 'stored-gw2';
    service.onGatewayTurnAction(
      {
        type: 'subagent-spawn',
        subagentId: 'sub-cross',
        parentSessionId: 'stored-gw1',
        profile: 'coder',
        title: 'Cross GW',
      },
      (id) => id,
      'gw1',
    );
    service.openSubagent('sub-cross');
    assert.equal(state.rightPodMode.kind, 'subagent');
    assert.equal(state.rightPodMode.gatewayId, 'gw1');

    // 5. subagent-log 在 rightPodMode !== 'subagent' 时不崩溃，以及无 gatewayId 的 subagent-spawn
    state.rightPodMode = { kind: 'status' };
    service.onGatewayTurnAction(
      { type: 'subagent-log', subagentId: 'sub-cross', entry: { seq: 1, timestamp: 1, kind: 'stdout', text: 'bg' } },
      (id) => id,
      'gw1',
    );
    state.activeGatewayId = undefined;
    state.activeFocus = { type: 'session', sessionId: 'stored-def' };
    state.activeSessionId = 'stored-def';
    service.onGatewayTurnAction(
      {
        type: 'subagent-spawn',
        subagentId: 'sub-no-gw',
        parentSessionId: 'stored-def',
        profile: 'default',
        title: 'No GW',
      },
      (id) => id,
    );
    assert.equal(service.subagentStore.getTask('sub-no-gw', 'default')?.goal, 'No GW');

    // 6. steer / interrupt 错误反馈分支：rejected、rpc throw、found:false、无 client
    const actions = service.getRightPodActions();
    steerReject = true;
    assert.equal(await actions.onSteerSubagent('sub-no-gw', 'steer rej'), false);
    assert.equal(service.getRightPodSnapshot().steerFeedback?.status, 'rejected');
    steerReject = false;

    failSteer = true;
    assert.equal(await actions.onSteerSubagent('sub-no-gw', 'steer err'), false);
    assert.equal(service.getRightPodSnapshot().steerFeedback?.message, 'steer rpc boom');
    failSteer = false;

    interruptFound = false;
    actions.onInterruptSubagent('sub-no-gw');
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.ok(notices.includes('statusPod.notFoundOrEnded'));

    failInterrupt = true;
    actions.onInterruptSubagent('sub-no-gw');
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.ok(notices.includes('int rpc boom'));

    // 无 client / 无 targetStoredId 拦截
    clientPresent = false;
    assert.equal(await actions.onSteerSubagent('sub-no-gw', 'no client'), false);
    actions.onInterruptSubagent('sub-no-gw');
    clientPresent = true;

    // 7. activeSessionId 为空时 snapshot.listSyncError === undefined；group 聚焦下加载非已有 task 的 subagent 早退
    state.activeSessionId = '';
    assert.equal(service.getRightPodSnapshot().listSyncError, undefined);
    state.activeFocus = { type: 'group', roomId: 'room-1' };
    state.rightPodMode = { kind: 'subagent', subagentId: 'unknown-sub', returnTo: 'status' };
    service.syncPollingForCurrentMode();
    await Promise.resolve();

    // 8. onDisconnected('gw1') 当 affectsFocused=false 但 affectsSubagentPod=true 时收起 subagent 详情页
    state.activeFocus = { type: 'session', sessionId: 'stored-gw2', gatewayId: 'gw2' };
    state.activeGatewayId = 'gw2';
    state.activeSessionId = 'stored-gw2';
    state.rightPodMode = { kind: 'subagent', subagentId: 'sub-cross', returnTo: 'status', gatewayId: 'gw1' };
    service.onDisconnected('gw1');
    assert.notEqual(state.rightPodMode.kind, 'subagent');

    // onDisconnected('gw1') 当 affectsFocused=true（传 explicit gatewayId 与当前聚焦相同）
    state.activeFocus = { type: 'session', sessionId: 'stored-gw1', gatewayId: 'gw1' };
    state.activeGatewayId = 'gw1';
    service.onDisconnected('gw1');
    assert.equal(service.subagentStore.getRunningCount('gw1'), 0);
    state.activeFocus = { type: 'session', sessionId: 'stored-def' };
    state.activeGatewayId = undefined;
    service.onDisconnected();
    assert.equal(service.getRunningSubagentCount(), 0);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  } finally {
    service.dispose();
  }
});

test('SessionStatusService - lazy 会话跳过空 breakdown、仅缺 contextUsed 自动补全与展开非休眠自动拉取', async () => {
  let usageResponse = { model: 'deepseek-v4.1-flash', calls: 0, input: 0, output: 0 };
  let breakdownCalls = 0;
  const h = createServiceHarness({
    onRpc: async (method) => {
      if (method === 'config.get') return {};
      if (method === 'session.usage') return usageResponse;
      if (method === 'session.context_breakdown') {
        breakdownCalls += 1;
        return {
          categories: [{ id: 'conversation', label: 'Conversation', tokens: 64000, color: 'var(--primary)' }],
          context_used: 64000,
          context_max: 1000000,
          context_percent: 6,
          estimated_total: 64000,
          context_estimated: true,
          context_source: 'local_estimate',
          model: 'deepseek-v4.1-flash',
        };
      }
      if (method === 'subagent.list') return { subagents: [] };
      return {};
    },
  });

  try {
    // 1. info.lazy === true 时，refreshLiveSessionTelemetry 不应徒劳发起全零 context_breakdown
    h.handleRegistry.register({ storedId: 'stored-lazy', liveId: 'live-lazy' });
    h.state.activeSessionId = 'stored-lazy';
    h.state.activeFocus = { type: 'session', sessionId: 'stored-lazy' };
    h.service.onLiveSessionReady('stored-lazy', 'live-lazy', { info: { lazy: true, model: 'deepseek-v4.1-flash' } }, 'default');
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.equal(breakdownCalls, 0, 'lazy 会话不应浪费调用全零 session.context_breakdown');
    assert.equal(h.service.getRightPodSnapshot().scope?.isLazy, true);

    // 2. 非 lazy 会话若 session.usage 仅返回 context_max 而缺 context_used，仍必须拉取 breakdown 回填
    usageResponse = { context_max: 1000000, calls: 0 };
    h.handleRegistry.register({ storedId: 'stored-eager', liveId: 'live-eager' });
    h.state.activeSessionId = 'stored-eager';
    h.state.activeFocus = { type: 'session', sessionId: 'stored-eager' };
    h.service.onLiveSessionReady('stored-eager', 'live-eager', { info: { lazy: false, usage: { calls: 0 } } }, 'default');
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    assert.equal(breakdownCalls, 1, '非 lazy 且 contextUsed===null 时必须自动拉取 breakdown');
    const eagerSnap = h.service.getRightPodSnapshot();
    assert.equal(eagerSnap.scope?.usage?.contextUsed, 64000);
    assert.equal(eagerSnap.scope?.usage?.contextMax, 1000000);

    // 3. 面板由 closed -> status 切换时，若当前非 lazy 会话尚缺上下文用量且 idle，自动拉取 breakdown
    h.handleRegistry.register({ storedId: 'stored-toggle', liveId: 'live-toggle' });
    h.state.activeSessionId = 'stored-toggle';
    h.state.activeFocus = { type: 'session', sessionId: 'stored-toggle' };
    h.state.rightPodMode = { kind: 'closed' };
    h.service.statusStore.applySessionInfo('session:stored-toggle', { lazy: false, model: 'deepseek-v4.1-flash' });
    h.service.applyRightPodAction({ type: 'toggle-status-bar' });
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.equal(breakdownCalls, 2);
    assert.equal(h.service.getRightPodSnapshot().scope?.usage?.contextUsed, 64000);
  } finally {
    h.service.dispose();
  }
});

test('SessionStatusService - setRightPodMode 与 refreshUsage 自动 breakdown 全分支守卫', async () => {
  let usageResponse = { context_max: 10000, context_used: 2000, calls: 1 };
  let breakdownCalls = 0;
  const h = createServiceHarness({
    onRpc: async (method) => {
      if (method === 'config.get') return {};
      if (method === 'session.usage') return usageResponse;
      if (method === 'session.context_breakdown') {
        breakdownCalls += 1;
        return {
          categories: [{ id: 'conversation', label: 'Conv', tokens: 2000 }],
          context_used: 2000,
          context_max: 10000,
          context_estimated: false,
        };
      }
      if (method === 'subagent.list') return { subagents: [] };
      return {};
    },
  });

  const drain = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  try {
    // 1. closed -> files (next.kind !== 'status') 不得触发
    h.handleRegistry.register({ storedId: 's-guard', liveId: 'l-guard' });
    h.state.activeSessionId = 's-guard';
    h.state.activeFocus = { type: 'session', sessionId: 's-guard' };
    h.state.rightPodMode = { kind: 'closed' };
    h.service.applyRightPodAction({ type: 'toggle-files' });
    await drain();
    assert.equal(breakdownCalls, 0);

    // 2. group focus -> status 不得触发
    h.state.rightPodMode = { kind: 'closed' };
    h.state.activeFocus = { type: 'group', roomId: 'room-1' };
    h.service.applyRightPodAction({ type: 'toggle-status-bar' });
    await drain();
    assert.equal(breakdownCalls, 0);

    // 3. empty activeSessionId -> status 不得触发
    h.state.activeFocus = { type: 'session', sessionId: 's-guard' };
    h.state.activeSessionId = '';
    h.state.rightPodMode = { kind: 'closed' };
    h.service.applyRightPodAction({ type: 'toggle-status-bar' });
    await drain();
    assert.equal(breakdownCalls, 0);

    // 4. missing liveId -> status 不得触发
    h.state.activeSessionId = 's-nolive';
    h.state.activeFocus = { type: 'session', sessionId: 's-nolive' };
    h.state.rightPodMode = { kind: 'closed' };
    h.service.applyRightPodAction({ type: 'toggle-status-bar' });
    await drain();
    assert.equal(breakdownCalls, 0);

    // 5. isLazy === true -> status 不得触发
    h.handleRegistry.register({ storedId: 's-lazy-g', liveId: 'l-lazy-g' });
    h.state.activeSessionId = 's-lazy-g';
    h.state.activeFocus = { type: 'session', sessionId: 's-lazy-g' };
    h.service.statusStore.applySessionInfo('session:s-lazy-g', { lazy: true });
    h.state.rightPodMode = { kind: 'closed' };
    h.service.applyRightPodAction({ type: 'toggle-status-bar' });
    await drain();
    assert.equal(breakdownCalls, 0);

    // 6. usage already complete (contextMax>0 & contextUsed!==null) -> status 不得触发
    h.state.activeSessionId = 's-guard';
    h.state.activeFocus = { type: 'session', sessionId: 's-guard' };
    h.service.statusStore.applyUsagePayload('session:s-guard', { context_max: 10000, context_used: 2000, calls: 1 });
    h.state.rightPodMode = { kind: 'closed' };
    h.service.applyRightPodAction({ type: 'toggle-status-bar' });
    await drain();
    assert.equal(breakdownCalls, 0);

    // 7. breakdown already ready -> status 不得触发
    h.handleRegistry.register({ storedId: 's-ready', liveId: 'l-ready' });
    h.state.activeSessionId = 's-ready';
    h.state.activeFocus = { type: 'session', sessionId: 's-ready' };
    h.service.statusStore.applyContextBreakdown('session:s-ready', {
      categories: [{ id: 'conversation', label: 'Conv', tokens: 100 }],
      context_max: 10000,
      context_used: 100,
      context_estimated: false,
    });
    h.service.statusStore.applyUsagePayload('session:s-ready', { calls: 0, context_max: 0 });
    h.state.rightPodMode = { kind: 'closed' };
    h.service.applyRightPodAction({ type: 'toggle-status-bar' });
    await drain();
    assert.equal(breakdownCalls, 0);

    // 8. prev.kind === 'status' && next.kind === 'status' -> 不得重复触发
    h.handleRegistry.register({ storedId: 's-need', liveId: 'l-need' });
    h.state.activeSessionId = 's-need';
    h.state.activeFocus = { type: 'session', sessionId: 's-need' };
    h.service.statusStore.applyUsagePayload('session:s-need', { calls: 1, context_max: 10000 });
    h.state.rightPodMode = { kind: 'status' };
    h.service.applyRightPodAction({ type: 'resolve-subagent-id', oldId: 'a', newId: 'b' });
    await drain();
    assert.equal(breakdownCalls, 0);

    // 9. refreshUsage: both contextMax & contextUsed present -> 不触发；!contextMax -> +1；breakdown ready -> 不再触发
    usageResponse = { context_max: 10000, context_used: 2000, calls: 1 };
    h.handleRegistry.register({ storedId: 's-ref-full', liveId: 'l-ref-full' });
    h.state.activeSessionId = 's-ref-full';
    h.state.activeFocus = { type: 'session', sessionId: 's-ref-full' };
    h.service.onLiveSessionReady('s-ref-full', 'l-ref-full', { info: { lazy: false } }, 'default');
    await drain();
    assert.equal(breakdownCalls, 0);

    usageResponse = { context_max: 0, context_used: 2000, calls: 1 };
    h.handleRegistry.register({ storedId: 's-ref-nomax', liveId: 'l-ref-nomax' });
    h.state.activeSessionId = 's-ref-nomax';
    h.state.activeFocus = { type: 'session', sessionId: 's-ref-nomax' };
    h.service.onLiveSessionReady('s-ref-nomax', 'l-ref-nomax', { info: { lazy: false } }, 'default');
    await drain();
    assert.equal(breakdownCalls, 1);

    usageResponse = { context_max: 10000, calls: 2 };
    h.service.onLiveSessionReady('s-ref-nomax', 'l-ref-nomax', { info: { lazy: false } }, 'default');
    await drain();
    assert.equal(breakdownCalls, 1);

    // breakdown.status === 'ready' with missing contextMax/contextUsed -> idle guard blocks breakdown
    h.handleRegistry.register({ storedId: 's-ref-ready', liveId: 'l-ref-ready' });
    h.state.activeSessionId = 's-ref-ready';
    h.state.activeFocus = { type: 'session', sessionId: 's-ref-ready' };
    h.service.statusStore.applyContextBreakdown('session:s-ref-ready', {
      categories: [{ id: 'c', label: 'C', tokens: 50 }],
      context_max: 0,
      context_estimated: false,
    });
    usageResponse = { context_max: 0, calls: 0 };
    h.service.onLiveSessionReady('s-ref-ready', 'l-ref-ready', { info: { lazy: false } }, 'default');
    await drain();
    assert.equal(breakdownCalls, 1, 'breakdown 已 ready 时 refreshUsage 不应重复拉取');
  } finally {
    h.service.dispose();
  }
});
