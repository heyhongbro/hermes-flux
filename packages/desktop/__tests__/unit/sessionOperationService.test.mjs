/**
 * 会话生命周期与设置切换服务（Session Operation Service）脱离 DOM 纯逻辑单测
 * (packages/desktop/__tests__/unit/sessionOperationService.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionOperationService } from '../../dist/renderer/services/sessionOperationService.mjs';
import { SessionListGeneration, RpcErrorCode, LiveStreamRegistry } from '@hermes-flux/core';

function createMockDeps(overrides = {}) {
  let promptInputValue = '';
  const storageMap = new Map();
  const sessionMessagesCache = new Map();
  const sessionDraftsMap = new Map();
  const toasts = [];
  const rendered = [];

  const state = {
    activeSessionId: 'sess-current',
    activeLiveSessionId: 'live-current',
    profileName: 'default',
    profiles: [{ name: 'default', displayName: 'Default Bot' }],
    sessions: [
      { id: 'sess-current', title: 'Current Task', botName: 'default', isArchived: false },
      { id: 'sess-next', title: 'Next Task', botName: 'default', isArchived: false },
    ],
    projects: [{ id: 'proj-1', path: '/workspace/project-1' }],
    pendingSessionIds: [],
    messages: [
      { id: 'm1', role: 'user', content: 'hello', timestamp: '12:00' },
      { id: 'm2', role: 'assistant', content: 'world', timestamp: '12:01' },
      { id: 'm3', role: 'system', displayKind: 'hidden', content: 'internal', timestamp: '12:02' },
    ],
    selectedModel: 'gpt-4o',
    currentProvider: 'openai',
    recentModels: [],
    reasoningLevel: 'default',
    approvalMode: 'manual',
    dockNotice: '',
    modelMenuOpen: false,
    isStreaming: false,
    activeFocus: { type: 'session', sessionId: 'sess-current' },
    rollbackArmed: null,
    gatewayUrl: 'http://127.0.0.1:8080',
    ...(overrides.state || {}),
  };

  const rpcCalls = [];
  const gatewayClient = overrides.gatewayClient ?? {
    call: async (method, params) => {
      rpcCalls.push({ method, params });
      if (method === 'session.create') {
        return { session_id: 'sess-new', id: 'sess-new', live_id: 'live-new' };
      }
      if (method === 'session.delete') {
        return { ok: true };
      }
      if (method === 'session.title') {
        return { ok: true };
      }
      if (method === 'session.archive') {
        return { ok: true };
      }
      if (method === 'config.set') {
        return { ok: true };
      }
      return {};
    },
    fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
  };

  const deps = {
    getState: () => state,
    getGatewayClient: () => gatewayClient,
    getDesktopApi: () => undefined,
    getCurrentTicket: () => 'ticket-123',
    getEffectiveUrl: (url) => url || 'http://127.0.0.1:8080',
    render: () => { rendered.push(Date.now()); },
    t: (key, params) => `${key}:${JSON.stringify(params || {})}`,
    showToast: (msg) => { toasts.push(msg); },
    setTimedDockNotice: (msg) => { state.dockNotice = msg; },
    restoreComposerFocus: () => {},
    sessionDrafts: {
      get: (id) => sessionDraftsMap.get(id) || '',
      set: (id, val) => { sessionDraftsMap.set(id, val); },
      delete: (id) => { sessionDraftsMap.delete(id); },
      has: (id) => sessionDraftsMap.has(id),
    },
    sessionMessagesCache,
    unreadSessionIds: new Set(),
    activeRunningSessionIds: new Set(),
    activityTransitionTracker: { clear: () => {} },
    sessionHandleRegistry: {
      register: () => {},
      unregister: () => {},
      toStoredSessionId: (id) => id,
    },
    cacheService: {
      dropChannel: async () => {},
      writeSessions: async () => {},
    },
    persistSessionsToCache: () => {},
    forgetOlderCursorState: () => {},
    sessionListGeneration: new SessionListGeneration(),
    getActiveStreamingStoredSessionId: () => null,
    resetActiveStreamingState: () => { state.isStreaming = false; },
    setPendingScrollToBottom: () => {},
    setLastMessagesSnapshot: () => {},
    loadMessages: async () => {},
    openBotChat: async () => {},
    ensureLiveSessionId: async () => 'live-resolved',
    fetchSessions: async () => {},
    incrementActiveLoadMessagesGeneration: () => 1,
    getPromptInputValue: () => promptInputValue,
    setPromptInputValue: (val) => { promptInputValue = val; },
    focusPromptInput: () => {},
    promptDialog: (_title, defaultVal) => `${defaultVal} Renamed`,
    writeClipboardText: async (text) => { storageMap.set('clipboard', text); },
    storage: {
      getItem: (k) => storageMap.get(k) || null,
      setItem: (k, v) => { storageMap.set(k, v); },
    },
    ...overrides,
  };

  return { deps, state, rpcCalls, toasts, rendered, storageMap, sessionDraftsMap };
}

test('SessionOperationService - 核心生命周期与状态切换测试', async (t) => {
  await t.test('1. createNewSession: 暂存当前草稿、发起 session.create 并重置焦点与输入框', async () => {
    const enters = [];
    const { deps, state, rpcCalls } = createMockDeps({
      beginSessionEnter: (id, options) => enters.push({ id, options }),
    });
    deps.setPromptInputValue('未发送的当前草稿');
    const service = createSessionOperationService(deps);

    await service.createNewSession({ profile: 'default', title: '新建测试任务' });

    assert.equal(deps.sessionDrafts.get('sess-current'), '未发送的当前草稿', '切出会话前草稿必须被暂存');
    assert.equal(rpcCalls.some((c) => c.method === 'session.create'), true, '必须调用 session.create');
    assert.equal(state.activeSessionId, 'sess-new', 'activeSessionId 必须更新为新会话');
    assert.deepEqual(enters, [{ id: 'sess-new', options: { forcePinToBottom: true } }], '新建会话必须强制贴底');
    assert.equal(deps.getPromptInputValue(), '', '新会话输入框必须清空');
  });

  await t.test('2. deleteSession: 正确注销实体并平滑将焦点移交下一会话', async () => {
    const { deps, state } = createMockDeps();
    const service = createSessionOperationService(deps);

    await service.deleteSession('sess-current');

    assert.equal(state.sessions.some((s) => s.id === 'sess-current'), false, '已删会话必须从列表中移除');
    assert.equal(state.activeSessionId, 'sess-next', '删除当前活动会话后焦点平滑切换至下一会话');
  });

  await t.test('3. selectSession: 非破坏性草稿恢复，敲入新字时不被旧草稿覆盖，且离开前捕获锚点', async () => {
    let capturedAnchors = 0;
    const enters = [];
    const { deps, state } = createMockDeps({
      captureStreamAnchor: () => { capturedAnchors += 1; },
      beginSessionEnter: (id, options) => { enters.push({ id, options }); },
    });
    deps.sessionDrafts.set('sess-next', '旧会话草稿内容');
    const service = createSessionOperationService(deps);

    // 场景 A: 输入框为空时恢复草稿，且离开 sess-current 时调用 captureStreamAnchor
    deps.setPromptInputValue('');
    await service.selectSession('sess-next');
    assert.equal(capturedAnchors, 1, '切离活动会话前必须调用 captureStreamAnchor 捕获快照');
    assert.deepEqual(enters[0], { id: 'sess-next', options: undefined }, '切会话必须锁存进入计划');
    assert.equal(deps.getPromptInputValue(), '旧会话草稿内容', '空输入框切入时必须恢复旧草稿');

    // 场景 B: 用户在网络加载期间已键入文字时不被冲刷
    deps.sessionDrafts.set('sess-current', '更旧草稿');
    deps.loadMessages = async () => {
      // 模拟网络加载异步期间，用户在空白输入框中敲入了实时文字
      deps.setPromptInputValue('正在实时输入的文字');
    };
    await service.selectSession('sess-current');
    assert.equal(capturedAnchors, 2, '再次切离会话时继续捕获快照');
    assert.equal(deps.getPromptInputValue(), '正在实时输入的文字', '加载期间敲入的文字绝对不可被草稿冲刷');
  });

  await t.test('3b. selectSession: 切换会话时必须立即重置 dockNotice 并清除定时器', async () => {
    let clearedTimerCalls = 0;
    const { deps, state } = createMockDeps({
      clearTimedDockNotice: () => { clearedTimerCalls += 1; },
    });
    state.dockNotice = "指令 /compress 执行失败: RPC request 'slash.exec' with id 74 timed out after 25000ms";
    const service = createSessionOperationService(deps);

    await service.selectSession('sess-next');

    assert.equal(state.dockNotice, '', '切换会话时旧会话的 dockNotice 必须被重置为空');
    assert.equal(clearedTimerCalls, 1, '切换会话时必须触发 clearTimedDockNotice 清除定时器');
  });

  await t.test('3c. selectSession: 切离会话时立即清空 DOM，无草稿新会话输入框严格为空，且报错文本绝对禁止暂存为草稿', async () => {
    const { deps, state } = createMockDeps();
    const service = createSessionOperationService(deps);

    // 假设旧会话输入框中有残留的报错文本
    const errorText = "指令 /compress 执行失败: RPC request 'slash.exec' with id 74 timed out after 25000ms";
    deps.setPromptInputValue(errorText);

    // 切换至没有任何草稿的新会话 sess-clean
    await service.selectSession('sess-clean');

    assert.equal(deps.sessionDrafts.has('sess-current'), false, '旧会话中的报错文本绝对不得被存入草稿 store');
    assert.equal(deps.getPromptInputValue(), '', '新会话无草稿时输入框必须严格为空，绝不残留旧会话内容');
  });

  await t.test('4. exportMarkdown: 导出口径与视图一致，过滤 hidden 机器行', async () => {
    const { deps, storageMap, toasts } = createMockDeps();
    const service = createSessionOperationService(deps);

    await service.exportMarkdown('sess-current');

    const exported = storageMap.get('clipboard') || '';
    assert.ok(exported.includes('hello'), '必须包含普通消息');
    assert.ok(exported.includes('world'), '必须包含助手消息');
    assert.equal(exported.includes('internal'), false, 'displayKind=hidden 的机器行绝对不得导出');
    assert.ok(toasts.length > 0, '导出完成后必须触发 Toast 反馈');
  });

  await t.test('5. pinSession & archiveSession: 列表顺序与归档标记正确更新', async () => {
    const { deps, state, rpcCalls } = createMockDeps();
    const service = createSessionOperationService(deps);

    await service.pinSession('sess-next');
    assert.equal(state.sessions[0].id, 'sess-next', '置顶项必须移动至首位');

    await service.archiveSession('sess-next');
    assert.equal(rpcCalls.some((c) => c.method === 'session.archive'), true, '必须调用 session.archive');
    const archivedTarget = (state.archivedSessions || []).find((s) => s.id === 'sess-next');
    assert.equal(archivedTarget?.isArchived, true, 'isArchived 状态必须转入 archivedSessions');
    assert.equal(state.sessions.some((s) => s.id === 'sess-next'), false, '已归档会话应从活跃列表移出');
  });

  await t.test('6. switchModel / switchReasoning: 群聊视口严格拦截向单聊发 config.set', async () => {
    const { deps, state, rpcCalls } = createMockDeps();
    state.activeFocus = { type: 'group', roomId: 'room-123' };
    const service = createSessionOperationService(deps);

    await service.switchModel('claude-3-5-sonnet');
    await service.switchReasoning('high');

    const configCalls = rpcCalls.filter((c) => c.method === 'config.set');
    assert.equal(configCalls.length, 0, '群聊视口中切换模型与思考级别绝对禁止向 session 发送 config.set');
    assert.equal(state.selectedModel, 'claude-3-5-sonnet', '客户端模型选择器状态仍应正确记录');
    assert.equal(state.reasoningLevel, 'high', '客户端思考级别状态仍应正确记录');
  });

  await t.test('6e. switchModel / switchReasoning: 按 (provider, modelId) 独立记忆，互不覆盖', async () => {
    const { deps, state, rpcCalls } = createMockDeps();
    state.activeSessionId = 'sess-1';
    state.activeFocus = { type: 'bot', botName: 'default' };
    state.modelCatalog = [
      {
        id: 'claude-sonnet-4.6',
        providerSlug: 'anthropic',
        providerName: 'Anthropic',
        name: 'Claude Sonnet 4.6',
        displayName: 'Claude Sonnet 4.6',
        variant: '',
        quant: '',
        context: '',
        route: '',
        date: '',
        vendor: 'Anthropic',
        vendorId: 'anthropic',
        featured: false,
        unavailable: false,
        capabilities: { fast: false, reasoning: true, can_disable_reasoning: true },
      },
      {
        id: 'gpt-5.4',
        providerSlug: 'openai',
        providerName: 'OpenAI',
        name: 'GPT-5.4',
        displayName: 'GPT-5.4',
        variant: '',
        quant: '',
        context: '',
        route: '',
        date: '',
        vendor: 'OpenAI',
        vendorId: 'openai',
        featured: false,
        unavailable: false,
        capabilities: { fast: false, reasoning: true, can_disable_reasoning: true },
      },
      {
        id: 'claude-haiku-4.5',
        providerSlug: 'anthropic',
        providerName: 'Anthropic',
        name: 'Claude Haiku 4.5',
        displayName: 'Claude Haiku 4.5',
        variant: '',
        quant: '',
        context: '',
        route: '',
        date: '',
        vendor: 'Anthropic',
        vendorId: 'anthropic',
        featured: false,
        unavailable: false,
        capabilities: { fast: true, reasoning: false, can_disable_reasoning: true },
      },
      {
        id: 'o3-pro',
        providerSlug: 'openai',
        providerName: 'OpenAI',
        name: 'o3-pro',
        displayName: 'o3-pro',
        variant: '',
        quant: '',
        context: '',
        route: '',
        date: '',
        vendor: 'OpenAI',
        vendorId: 'openai',
        featured: false,
        unavailable: false,
        capabilities: { fast: false, reasoning: true, can_disable_reasoning: false },
      },
    ];
    const service = createSessionOperationService(deps);

    await service.switchModel('claude-sonnet-4.6', 'anthropic');
    await service.switchReasoning('none');
    assert.equal(state.reasoningLevel, 'none');

    // 切到 GPT-5.4 后不得继承上一个模型的 none，应恢复自身默认 default
    await service.switchModel('gpt-5.4', 'openai');
    assert.equal(state.reasoningLevel, 'default');
    await service.switchReasoning('max');
    assert.equal(state.reasoningLevel, 'max');

    // 切回 Claude Sonnet 4.6 自动还原其专属 none
    await service.switchModel('claude-sonnet-4.6', 'anthropic');
    assert.equal(state.reasoningLevel, 'none');
    const lastReasoningCall = rpcCalls.filter((c) => c.method === 'config.set' && c.params?.key === 'reasoning').at(-1);
    assert.equal(lastReasoningCall?.params?.value, 'off');

    // 切到不支持思考的模型：强制 none 且不再向网关写 reasoning
    await service.switchModel('claude-haiku-4.5', 'anthropic');
    assert.equal(state.reasoningLevel, 'none');
    const callsBeforeUnsupported = rpcCalls.length;
    await service.switchReasoning('high');
    assert.equal(rpcCalls.length, callsBeforeUnsupported);
    assert.equal(state.reasoningLevel, 'none');

    // 切到强制思考模型：尝试设 none 自动夹取到 default
    await service.switchModel('o3-pro', 'openai');
    await service.switchReasoning('none');
    assert.equal(state.reasoningLevel, 'default');
  });

  await t.test('6b. switchModel 落盘抛错不得中断 render 与模型切换（P-032）', async () => {
    // 【杀伤力】把 safeSetItem 换回裸 storage.setItem，QuotaExceededError 会冒泡并跳过 render。
    const { deps, state, rendered } = createMockDeps();
    state.activeFocus = { type: 'group', roomId: 'room-123' };
    deps.storage.setItem = () => {
      const error = new Error('denied');
      error.name = 'QuotaExceededError';
      throw error;
    };
    const service = createSessionOperationService(deps);

    await assert.doesNotReject(
      () => service.switchModel('claude-3-5-sonnet'),
      '写盘失败不得让 switchModel 抛错',
    );
    assert.equal(state.selectedModel, 'claude-3-5-sonnet', '内存态必须已生效');
    assert.ok(rendered.length > 0, 'render 必须仍被调用（「点了没反应」的根因）');
  });

  await t.test('6c. switchModel 无可用存储时静默降级且不记日志（P-032）', async () => {
    const { deps, state, rendered } = createMockDeps();
    state.activeFocus = { type: 'group', roomId: 'room-123' };
    deps.storage = undefined;
    const logWarns = [];
    deps.logSessionWarn = (...args) => logWarns.push(args);
    const hadStorage = 'localStorage' in globalThis;
    const savedStorage = globalThis.localStorage;
    const savedWarn = console.warn;
    const warns = [];
    try {
      delete globalThis.localStorage;
      console.warn = (...args) => warns.push(args);
      const service = createSessionOperationService(deps);
      await assert.doesNotReject(() => service.switchModel('claude-3-5-sonnet'));
      assert.equal(logWarns.length, 0, 'unavailable 不属降级，不得调用注入 logger');
      assert.equal(warns.length, 0, 'unavailable 不属降级，不记日志');
      assert.ok(rendered.length > 0, 'render 必须仍被调用');
    } finally {
      console.warn = savedWarn;
      if (hadStorage) globalThis.localStorage = savedStorage;
      else delete globalThis.localStorage;
    }
  });

  await t.test('6d. switchModel 生产接线（未注入 storage + getter 抛错）不得中断 render（P-032）', async () => {
    // 【杀伤力】把 safeSetItem 的第三个参数改回 this.getStorage()，本用例立刻抛 SecurityError 变红。
    const { deps, state, rendered } = createMockDeps();
    state.activeFocus = { type: 'group', roomId: 'room-123' };
    deps.storage = undefined;
    const warns = [];
    deps.logSessionWarn = (message, meta) => warns.push([message, meta]);
    const hadStorage = 'localStorage' in globalThis;
    const savedStorage = globalThis.localStorage;
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          const error = new Error('denied');
          error.name = 'SecurityError';
          throw error;
        },
      });
      const service = createSessionOperationService(deps);

      await assert.doesNotReject(
        () => service.switchModel('claude-3-5-sonnet'),
        'localStorage getter 抛错不得让 switchModel 抛错',
      );
      assert.ok(rendered.length > 0, 'render 必须仍被调用（「点了没反应」的根因）');
      assert.ok(warns.length > 0, '降级必须可观测');
      assert.equal(warns.at(-1)[1].reason, 'security');
    } finally {
      delete globalThis.localStorage;
      if (hadStorage) globalThis.localStorage = savedStorage;
    }
  });

  await t.test('7. disarmRollbackOnLeave: 离开会话时回滚快照安全恢复到原会话缓存', async () => {
    const { deps, state } = createMockDeps();
    state.rollbackArmed = {
      sessionId: 'sess-current',
      targetRowId: 10,
      targetMessageId: 'm10',
      snapshot: [{ id: 'm-restored', content: 'restored' }],
    };
    const service = createSessionOperationService(deps);

    service.disarmRollbackOnLeave('sess-current');

    assert.equal(state.rollbackArmed, null, '挂起回滚状态必须清空');
    const restored = deps.sessionMessagesCache.get('sess-current');
    assert.equal(restored?.length, 1, '快照必须被安全恢复到原会话缓存中');
  });

  await t.test('8. selectSession: 切回仍在流式运行且包含工具调用的会话时自动补排 scheduleToolPatch', async () => {
    const patchedIds = [];
    const { deps, state } = createMockDeps({
      getActiveStreamingStoredSessionId: () => 'sess-next',
      getActiveStreamingMessageId: () => 'ast-stream-1',
      scheduleToolPatch: (mid) => { patchedIds.push(mid); },
      loadMessages: async () => {
        state.messages = [
          {
            id: 'ast-stream-1',
            role: 'assistant',
            content: 'working...',
            toolCalls: [{ id: 'tc-1', name: 'terminal', status: 'running', args: '{}' }],
          },
        ];
      },
    });
    const service = createSessionOperationService(deps);

    await service.selectSession('sess-next');
    assert.equal(state.isStreaming, true);
    assert.deepEqual(patchedIds, ['ast-stream-1'], '切回流式运行且带工具调用的会话必须补刷 toolPatch');

    // 切回流式运行但无工具调用的会话：不得多余调度 scheduleToolPatch
    patchedIds.length = 0;
    const { deps: depsNoTools, state: stateNoTools } = createMockDeps({
      getActiveStreamingStoredSessionId: () => 'sess-next',
      getActiveStreamingMessageId: () => 'ast-stream-2',
      scheduleToolPatch: (mid) => { patchedIds.push(mid); },
      loadMessages: async () => {
        stateNoTools.messages = [{ id: 'ast-stream-2', role: 'assistant', content: 'plain' }];
      },
    });
    const serviceNoTools = createSessionOperationService(depsNoTools);
    await serviceNoTools.selectSession('sess-next');
    assert.deepEqual(patchedIds, [], '无工具调用时不触发 scheduleToolPatch');

    // 非流式会话（活跃流式会话是别的 id）即使存在带工具的活跃消息，也不得调度
    patchedIds.length = 0;
    const { deps: depsIdle, state: stateIdle } = createMockDeps({
      getActiveStreamingStoredSessionId: () => 'sess-other',
      getActiveStreamingMessageId: () => 'ast-idle-1',
      scheduleToolPatch: (mid) => { patchedIds.push(mid); },
      loadMessages: async () => {
        stateIdle.messages = [
          {
            id: 'ast-idle-1',
            role: 'assistant',
            content: 'done',
            toolCalls: [{ id: 'tc-9', name: 'terminal', status: 'completed', args: '{}' }],
          },
        ];
      },
    });
    const serviceIdle = createSessionOperationService(depsIdle);
    await serviceIdle.selectSession('sess-next');
    assert.equal(stateIdle.isStreaming, false, '活跃流式会话是其它 id 时本会话必须判为非流式');
    assert.deepEqual(patchedIds, [], '非流式会话选择不得调度 scheduleToolPatch（否则会覆写 React 已收口子树）');

    // 流式会话但活跃消息 ID 缺失：不得调度
    patchedIds.length = 0;
    const { deps: depsNoId, state: stateNoId } = createMockDeps({
      getActiveStreamingStoredSessionId: () => 'sess-next',
      getActiveStreamingMessageId: () => null,
      scheduleToolPatch: (mid) => { patchedIds.push(mid); },
      loadMessages: async () => {
        stateNoId.messages = [{ id: 'ast-x', role: 'assistant', content: 'x' }];
      },
    });
    await createSessionOperationService(depsNoId).selectSession('sess-next');
    assert.deepEqual(patchedIds, [], '无活跃流式消息 ID 时不得调度');

    // 流式会话且活跃消息 ID 指向不存在的消息：不得调度
    patchedIds.length = 0;
    const { deps: depsMiss, state: stateMiss } = createMockDeps({
      getActiveStreamingStoredSessionId: () => 'sess-next',
      getActiveStreamingMessageId: () => 'ast-missing',
      scheduleToolPatch: (mid) => { patchedIds.push(mid); },
      loadMessages: async () => {
        stateMiss.messages = [{ id: 'ast-x', role: 'assistant', content: 'x' }];
      },
    });
    await createSessionOperationService(depsMiss).selectSession('sess-next');
    assert.deepEqual(patchedIds, [], '活跃消息不在当前消息列表时不得调度');

    // 流式会话且工具数组为空：不得调度
    patchedIds.length = 0;
    const { deps: depsEmpty, state: stateEmpty } = createMockDeps({
      getActiveStreamingStoredSessionId: () => 'sess-next',
      getActiveStreamingMessageId: () => 'ast-empty',
      scheduleToolPatch: (mid) => { patchedIds.push(mid); },
      loadMessages: async () => {
        stateEmpty.messages = [{ id: 'ast-empty', role: 'assistant', content: 'x', toolCalls: [] }];
      },
    });
    await createSessionOperationService(depsEmpty).selectSession('sess-next');
    assert.deepEqual(patchedIds, [], '工具数组为空时不得调度');
  });
});

test('renameSession 支持移动端直接传入 nextTitleOverride 而跳过 window.prompt', async () => {
  const { deps, state, rpcCalls } = createMockDeps();
  const service = createSessionOperationService(deps);

  await service.renameSession('sess-current', 'Current Task', '移动端新标题');
  assert.equal(
    rpcCalls.some((c) => c.method === 'session.title' && c.params?.title === '移动端新标题'),
    true,
  );
  assert.equal(state.sessions.find((s) => s.id === 'sess-current')?.title, '移动端新标题');

  // 未传 nextTitleOverride 时依次回落到 promptDialog 与 window.prompt
  const { deps: dlgDeps, state: dlgState } = createMockDeps({
    promptDialog: () => 'Dialog Title',
  });
  await createSessionOperationService(dlgDeps).renameSession('sess-current', 'Current Task');
  assert.equal(dlgState.sessions.find((s) => s.id === 'sess-current')?.title, 'Dialog Title');

  const prevWindow = globalThis.window;
  globalThis.window = { prompt: () => 'Window Prompt Title' };
  try {
    const { deps: winDeps, state: winState } = createMockDeps();
    delete winDeps.promptDialog;
    await createSessionOperationService(winDeps).renameSession('sess-current', 'Current Task');
    assert.equal(winState.sessions.find((s) => s.id === 'sess-current')?.title, 'Window Prompt Title');
  } finally {
    globalThis.window = prevWindow;
  }
});

test('pinSession 切换 pinned 状态、排到首位、落盘持久化并安全忽略缺失 ID', async () => {
  const persisted = [];
  const { deps, state, toasts, rendered } = createMockDeps({
    persistSessionsToCache: (sessions) => persisted.push(sessions),
  });
  state.sessions = [
    { id: 'sess-current', title: 'First', lastActive: 100, botName: 'default' },
    { id: 'sess-next', title: 'Second', lastActive: 50, botName: 'default', pinned: false },
  ];
  const service = createSessionOperationService(deps);

  await service.pinSession('sess-missing');
  assert.equal(rendered.length, 0);

  await service.pinSession('sess-next');
  assert.equal(state.sessions[0].id, 'sess-next');
  assert.equal(state.sessions[0].pinned, true);
  assert.equal(persisted.length, 1);
  assert.ok(toasts.length >= 1);

  await service.pinSession('sess-next');
  assert.equal(state.sessions.find((s) => s.id === 'sess-next')?.pinned, false);
  assert.equal(persisted.length, 2);
});

test('enrichVisibleSessionPreviews 跨 Bot 预热全量可见会话预览', async () => {
  const fetched = [];
  const previewCache = new Map();
  const { deps, state } = createMockDeps({
    state: {
      profileName: 'bot-a',
      sessions: [
        { id: 's-a', title: 'A 任务', botName: 'bot-a', timestamp: 2000, isArchived: false },
        { id: 's-b', title: 'B 任务', botName: 'bot-b', timestamp: 2000, isArchived: false },
      ],
    },
    gatewayClient: {
      call: async () => ({}),
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
      fetchLastMessage: async (sessionId, opts) => {
        fetched.push({ sessionId, profile: opts?.profile });
        return { text: `preview:${sessionId}`, timestamp: 2500 };
      },
    },
    sessionPreviewCache: previewCache,
  });

  const service = createSessionOperationService(deps);
  await service.enrichVisibleSessionPreviews();
  assert.deepEqual(
    fetched,
    [
      { sessionId: 's-a', profile: 'bot-a' },
      { sessionId: 's-b', profile: 'bot-b' },
    ],
    '单栏分组列表必须跨 Bot 预热全量可见会话预览',
  );

  // grouped 模式必须在 slice(0, 10) 前先按置顶 + timestamp 倒序排序
  fetched.length = 0;
  previewCache.clear();
  const twelveSessions = Array.from({ length: 10 }, (_, idx) => ({
    id: `old-${idx}`,
    title: `Old ${idx}`,
    botName: 'bot-a',
    timestamp: 100 + idx,
    isArchived: false,
    pinned: false,
  }));
  twelveSessions.push(
    { id: 'newest-cross-bot', title: '最新跨Bot会话', botName: 'bot-b', timestamp: 99999, isArchived: false, pinned: false },
    { id: 'pinned-cross-bot', title: '置顶跨Bot会话', botName: 'bot-c', timestamp: 1, isArchived: false, pinned: true },
    { id: 'subagent-flag', title: '子代理标记', botName: 'bot-b', timestamp: 199999, isArchived: false, isSubagent: true },
    { id: 'subagent-src', title: '子代理来源', botName: 'bot-b', timestamp: 199999, isArchived: false, source: 'subagent' },
  );
  state.sessions = twelveSessions;
  await service.enrichVisibleSessionPreviews();
  assert.equal(fetched.length, 10);
  assert.equal(
    fetched.some((f) => f.sessionId === 'subagent-flag' || f.sessionId === 'subagent-src'),
    false,
    'isSubagent / source=subagent 会话不得参与预览预热',
  );
  assert.deepEqual(
    fetched.slice(0, 2),
    [
      { sessionId: 'pinned-cross-bot', profile: 'bot-c' },
      { sessionId: 'newest-cross-bot', profile: 'bot-b' },
    ],
    '必须优先预热置顶与最新会话，不得被头部旧会话挤出前 10 配额',
  );
});

test('createNewSession 返回新会话 ID / 失败返回 null；selectSession 同步跨 Bot profileName', async () => {
  // 1. 断线返回 null
  const offline = createMockDeps({ getGatewayClient: () => null });
  const offlineId = await createSessionOperationService(offline.deps).createNewSession({ profile: 'default', title: 'X' });
  assert.equal(offlineId, null);

  // 2. 缺句柄 / RPC 异常返回 null
  const noHandle = createMockDeps({
    gatewayClient: {
      call: async () => ({}),
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    },
  });
  assert.equal(await createSessionOperationService(noHandle.deps).createNewSession({ profile: 'default' }), null);

  const rpcReject = createMockDeps({
    gatewayClient: {
      call: async () => {
        throw new Error('RPC timeout');
      },
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    },
  });
  assert.equal(await createSessionOperationService(rpcReject.deps).createNewSession({ profile: 'default' }), null);

  // 3. 成功返回 storedId，且 selectSession 切换跨 Bot 会话时同步 state.profileName 与 loadMessages targetBotName
  const loadCalls = [];
  const ok = createMockDeps({
    loadMessages: async (sid, bot) => {
      loadCalls.push({ sid, bot });
    },
  });
  const okSvc = createSessionOperationService(ok.deps);
  const createdId = await okSvc.createNewSession({ profile: 'default', title: 'New' });
  assert.equal(createdId, 'sess-new');

  ok.state.profileName = 'default';
  ok.state.sessions.push({ id: 'sess-other-bot', title: 'Other Bot', botName: 'arch-wang', isArchived: false });
  await okSvc.selectSession('sess-other-bot', { botName: 'arch-wang' });
  assert.equal(ok.state.profileName, 'arch-wang', '跨 Bot 切换会话必须同步 state.profileName');
  assert.deepEqual(loadCalls, [{ sid: 'sess-other-bot', bot: 'arch-wang' }]);
});

test('跨 Profile 同 ID 归档隔离、恢复及 fetchArchivedSessions 部分 Profile 失败保护', async () => {
  // 1. default::s-dup 与 arch::s-dup 独立归档/恢复互不误伤
  const rpcLog = [];
  const { deps, state } = createMockDeps({
    state: {
      profileName: 'default',
      profiles: [
        { name: 'default', displayName: 'Default' },
        { name: 'arch', displayName: 'Arch' },
      ],
      sessions: [
        { id: 's-dup', title: 'Default Dup', botName: 'default', isArchived: false, timestamp: 200 },
        { id: 's-dup', title: 'Arch Dup', botName: 'arch', isArchived: false, timestamp: 100 },
      ],
      archivedSessions: [],
    },
    gatewayClient: {
      call: async (method, params) => {
        rpcLog.push({ method, params });
        return { ok: true };
      },
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
    },
  });
  const svc = createSessionOperationService(deps);
  const archivedOk = await svc.setSessionArchived('s-dup', true, 'arch');
  assert.equal(archivedOk, true);
  assert.equal(rpcLog.at(-1).params.profile, 'arch');
  assert.deepEqual(
    state.sessions.map((s) => `${s.botName}:${s.id}`),
    ['default:s-dup'],
    '归档 arch::s-dup 绝不能误删 default::s-dup',
  );
  assert.deepEqual(
    state.archivedSessions.map((s) => `${s.botName}:${s.id}`),
    ['arch:s-dup'],
  );

  // 2. fetchArchivedSessions 当 arch 失败而 default 成功时，保留 arch 既有归档且 doneSessionsLoaded 必须为 false，同时隔离同 ID 跨 Profile 活跃滤除
  const partialHarness = createMockDeps({
    state: {
      profileName: 'default',
      profiles: [
        { name: 'default', displayName: 'Default' },
        { name: 'arch', displayName: 'Arch' },
      ],
      sessions: [
        { id: 's-dup', title: 'Default Active', botName: 'default', isArchived: false, timestamp: 300 },
      ],
      archivedSessions: [
        { id: 's-arch-cached', title: 'Arch Cached Done', botName: 'arch', isArchived: true, timestamp: 150 },
        { id: 's-dup', title: 'Arch Archived Dup', botName: 'arch', isArchived: true, timestamp: 120 },
      ],
      doneSessionsLoaded: false,
    },
    gatewayClient: {
      call: async () => ({}),
      fetchSessionMessages: async () => ({ status: 'success', messages: [] }),
      listSessions: async (prof) => {
        if (prof === 'default') {
          return {
            ok: true,
            sessions: [{ id: 's-dup', title: 'Default Active', botName: 'default', timestamp: 300, isArchived: false }],
          };
        }
        return { ok: true, sessions: [] };
      },
      listArchivedSessions: async (prof) => {
        if (prof === 'arch') return { ok: false, error: 'arch gateway timeout' };
        return {
          ok: true,
          sessions: [
            { id: 's-dup', title: 'Default Stale Archived', botName: 'default', isArchived: true, timestamp: 50 },
            { id: 's-def-done', title: 'Default Done', botName: 'default', isArchived: true, timestamp: 220 },
          ],
        };
      },
    },
  });
  const partialSvcInstance = createSessionOperationService(partialHarness.deps);
  await partialSvcInstance.fetchArchivedSessions({ force: true });
  assert.equal(partialHarness.state.doneSessionsLoaded, false, '部分 Profile 失败时 doneSessionsLoaded 绝不可为 true');
  assert.ok(partialHarness.state.doneError.includes('arch gateway timeout'));
  assert.deepEqual(
    partialHarness.state.archivedSessions.map((s) => `${s.botName}:${s.id}`),
    ['default:s-def-done', 'arch:s-arch-cached', 'arch:s-dup'],
    '失败 Profile 的已缓存归档必须保留，且仅过滤同 Profile 活跃 default:s-dup 而保留 arch:s-dup',
  );

  // 3. fetchSessions 返回 default:s-dup 活跃态时，仅清理同 Profile 归档副本而不误伤 arch:s-dup
  await partialSvcInstance.fetchSessions({ force: true });
  assert.equal(
    partialHarness.state.sessions.some((s) => s.botName === 'default' && s.id === 's-dup'),
    true,
  );
  assert.equal(
    partialHarness.state.archivedSessions.some((s) => s.botName === 'arch' && s.id === 's-dup'),
    true,
    'fetchSessions 按复合键清理 archivedSessions 时不得误删异 Profile 同 ID 归档',
  );

  // 4. activeSessionId 同 ID 跨 Profile 直接切换（default::s-dup -> arch::s-dup）不得被早退短路
  const crossLoadCalls = [];
  const crossHarness = createMockDeps({
    state: {
      activeSessionId: 's-dup',
      activeLiveSessionId: 'live-default-dup',
      profileName: 'default',
      profiles: [
        { name: 'default', displayName: 'Default' },
        { name: 'arch', displayName: 'Arch' },
      ],
      sessions: [
        { id: 's-dup', title: 'Default Dup', botName: 'default', isArchived: false },
      ],
      archivedSessions: [
        { id: 's-dup', title: 'Arch Dup Done', botName: 'arch', isArchived: true },
      ],
      messages: [{ id: 'm-old', role: 'assistant', content: 'from default' }],
    },
    loadMessages: async (sid, bot) => {
      crossLoadCalls.push({ sid, bot });
    },
  });
  await createSessionOperationService(crossHarness.deps).selectSession('s-dup', { botName: 'arch' });
  assert.equal(crossHarness.state.profileName, 'arch', '跨 Profile 同 ID 切换必须刷新 state.profileName');
  assert.deepEqual(crossLoadCalls, [{ sid: 's-dup', bot: 'arch' }]);

  // 5. createNewSession 指定 projectId 时规范化并登记 sessionCwds[storedId]，无 projectId 时不污染 sessionCwds
  const projHarness = createMockDeps({
    state: {
      projects: [{ id: 'proj-win', name: 'WinRepo', path: 'D:\\repos\\my-proj\\' }],
      sessionCwds: undefined,
    },
  });
  const projSvc = createSessionOperationService(projHarness.deps);
  await projSvc.createNewSession({ projectId: 'proj-win' });
  assert.equal(projHarness.state.sessionCwds['sess-new'], 'D:/repos/my-proj');
  const createdEntry = projHarness.state.sessions.find((s) => s.id === 'sess-new');
  assert.equal(createdEntry?.cwd, 'D:/repos/my-proj');

  const noProjHarness = createMockDeps({ state: { sessionCwds: {} } });
  await createSessionOperationService(noProjHarness.deps).createNewSession({});
  assert.equal(noProjHarness.state.sessionCwds['sess-new'], undefined);
});

test('SessionOperationService - 同会话重进探活、后台流切回恢复与删除仅清理单会话流', async () => {
  // 1. 点击已选中且非本端流式会话时必须触发 onReenterSameSession 同步远端消息/运行态
  const reentered = [];
  const { deps: sameDeps } = createMockDeps({
    state: {
      activeSessionId: 'sess-current',
      activeLiveSessionId: 'live-current',
      messages: [{ id: 'm1', role: 'user', content: 'hi' }],
    },
    onReenterSameSession: (id) => reentered.push(id),
  });
  await createSessionOperationService(sameDeps).selectSession('sess-current');
  assert.deepEqual(reentered, ['sess-current']);

  // 2. 切回存在后台活跃流的会话必须恢复 activeLiveSessionId、isStreaming 与补刷 toolPatch
  const syncedFocus = [];
  const toolPatches = [];
  const streamEntries = new Map([
    ['sess-next', { storedSessionId: 'sess-next', liveSessionId: 'live-bg-77', messageId: 'ast-bg-77' }],
    ['sess-other', { storedSessionId: 'sess-other', liveSessionId: 'live-other', messageId: 'ast-other' }],
  ]);
  const fakeRegistry = {
    hasSession: (sid) => streamEntries.has(sid),
    getBySession: (sid) => streamEntries.get(sid),
    removeSession: (sid) => {
      const e = streamEntries.get(sid);
      streamEntries.delete(sid);
      return e;
    },
  };
  const { deps: switchDeps, state: switchState } = createMockDeps({
    state: {
      sessions: [
        { id: 'sess-current', title: 'Cur', botName: 'default' },
        { id: 'sess-next', title: 'Next', botName: 'default' },
      ],
    },
    getLiveStreamRegistry: () => fakeRegistry,
    onSyncFocusedStream: (sid) => syncedFocus.push(sid),
    scheduleToolPatch: (mid) => toolPatches.push(mid),
    loadMessages: async (sid) => {
      switchState.messages = [
        { id: 'ast-bg-77', role: 'assistant', content: 'working', toolCalls: [{ id: 'tc-1', name: 'bash', status: 'running' }] },
      ];
    },
  });
  const switchSvc = createSessionOperationService(switchDeps);
  await switchSvc.selectSession('sess-next');
  assert.equal(switchState.activeLiveSessionId, 'live-bg-77');
  assert.equal(switchState.isStreaming, true);
  assert.deepEqual(syncedFocus, ['sess-next']);
  assert.deepEqual(toolPatches, ['ast-bg-77']);

  // 3. 删除目标会话仅从 LiveStreamRegistry 移除该会话，绝不误删并发其它会话流
  await switchSvc.deleteSession('sess-next');
  assert.equal(streamEntries.has('sess-next'), false);
  assert.equal(streamEntries.has('sess-other'), true, '删除单一会话不得波及后台并发会话流');
});

test('SessionOperationService + 真实投影时序: 从 B 会话切回后台流式 A 会话绝不将 B 历史污染写入 A 缓存', async () => {
  const { LiveStreamRegistry, TokenCoalescer } = await import('@hermes-flux/core');
  const { createGatewayEventDispatcher } = await import('../../dist/renderer/gateway/gatewayEventDispatcher.mjs');

  const reg = new LiveStreamRegistry();
  reg.registerStream({
    storedSessionId: 'sess-a',
    liveSessionId: 'live-a',
    messageId: 'ast-a-live',
    origin: 'local',
    initialContent: 'A-live',
  });

  const { deps, state } = createMockDeps({
    state: {
      activeSessionId: 'sess-b',
      activeLiveSessionId: 'live-b',
      sessions: [
        { id: 'sess-a', title: 'Session A', botName: 'default' },
        { id: 'sess-b', title: 'Session B', botName: 'default' },
      ],
      messages: [
        { id: 'usr-b', role: 'user', content: 'from B only' },
        { id: 'ast-b', role: 'assistant', content: 'answer B' },
      ],
    },
    getLiveStreamRegistry: () => reg,
  });

  deps.sessionMessagesCache.set('sess-a', [
    { id: 'usr-a', role: 'user', rowId: 1, content: 'question A' },
  ]);
  deps.sessionMessagesCache.set('sess-b', state.messages);

  // 真实 loadMessages 行为：切换后首先从 sessionMessagesCache 读取目标会话消息进 state.messages
  deps.loadMessages = async (sid) => {
    const cached = deps.sessionMessagesCache.get(sid) || [];
    state.messages = [...cached];
  };

  let activeCtx = {
    activeStreamingMessageId: null,
    activeStreamingStoredSessionId: null,
    activeStreamingLiveId: null,
    activeStreamingBotName: null,
  };
  const unreadSessions = new Set();
  const runningBots = new Set();
  const unreadBots = new Set();
  const runningGroups = new Set();
  const unreadGroups = new Set();
  const tokenCoalescer = new TokenCoalescer(() => {});
  const dispatcher = createGatewayEventDispatcher({
    getState: () => state,
    getGatewayClient: () => null,
    setGatewayClient: () => {},
    getCurrentTicket: () => '',
    setCurrentTicket: () => {},
    getDesktopApi: () => undefined,
    getEffectiveUrl: (u) => u || '',
    testConnection: async () => ({ ok: true, latency: 1, ticket: '', message: 'ok' }),
    completeEntityTurn: () => {},
    getSessionHandleRegistry: () => ({
      getLiveIds: (ids) => ids,
      toLiveId: (id) => id,
      toStoredId: (id) => id,
      register: () => {},
      clear: () => {},
    }),
    getLiveStreamRegistry: () => reg,
    resolveBotNameForSession: () => null,
    getSessionMessagesCache: () => deps.sessionMessagesCache,
    getTokenCoalescer: () => tokenCoalescer,
    getActivityTransitionTracker: () => ({ clear: () => {}, clearAll: () => {} }),
    getBotActivityStore: () => ({ updateLatestActivity: () => {} }),
    getCacheService: () => ({ truncate: async () => {} }),
    getActiveRunningSessionIds: () => deps.activeRunningSessionIds,
    getUnreadSessionIds: () => unreadSessions,
    getActiveRunningBotNames: () => runningBots,
    getUnreadBotNames: () => unreadBots,
    getActiveRunningGroupRoomIds: () => runningGroups,
    getUnreadGroupRoomIds: () => unreadGroups,
    getActiveStreamingContext: () => activeCtx,
    setActiveStreamingContext: (patch) => { activeCtx = { ...activeCtx, ...patch }; },
    getTurnStartedSessionId: () => null,
    setTurnStartedSessionId: () => {},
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
    setMessageContent: () => {},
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
    refreshActiveSession: async () => {},
    onForceSyncMessageList: () => {},
    ensureMessageWindow: () => {},
    setMessageWindowUserExpanded: () => {},
    render: () => {},
    t: (k) => k,
  });
  deps.onSyncFocusedStream = (sid) => dispatcher.syncFocusedStreamingProjection(sid);

  const svc = createSessionOperationService(deps);
  await svc.selectSession('sess-a');

  assert.equal(state.messages.some((m) => m.id === 'usr-b'), false, '切回 A 后 state.messages 严禁混入 B 会话消息');
  assert.equal(
    deps.sessionMessagesCache.get('sess-a').some((m) => m.id === 'usr-b'),
    false,
    '切回 A 后 sess-a 缓存严禁被 B 会话消息污染',
  );
  assert.equal(state.messages.some((m) => m.id === 'ast-a-live' && m.content === 'A-live'), true);
  assert.equal(activeCtx.activeStreamingMessageId, 'ast-a-live');
});


test('SessionOperationService: 从流式会话切入非流式空闲会话时复位前景 isStreaming 状态', async () => {
  const fakeRegistry = {
    hasSession: () => false,
    getBySession: () => undefined,
    removeSession: () => undefined,
  };
  const { deps, state } = createMockDeps({
    state: {
      activeSessionId: 'sess-current',
      isStreaming: true,
    },
    getLiveStreamRegistry: () => fakeRegistry,
  });
  const svc = createSessionOperationService(deps);
  await svc.selectSession('sess-next');
  assert.equal(state.activeSessionId, 'sess-next');
  assert.equal(state.isStreaming, false);
});

test('SessionOperationService: deleteSession 遇到 SessionMissing 时同步从 LiveStreamRegistry 移除目标会话流', async () => {
  const reg = new LiveStreamRegistry();
  reg.registerStream({
    storedSessionId: 'sess-current',
    liveSessionId: 'live-current',
    messageId: 'ast-cur',
    origin: 'local',
  });
  reg.registerStream({
    storedSessionId: 'sess-next',
    liveSessionId: 'live-next',
    messageId: 'ast-next',
    origin: 'remote',
  });

  const { deps, state } = createMockDeps({
    getLiveStreamRegistry: () => reg,
    persistSessionsToCache: () => {
      throw Object.assign(new Error('session missing'), { code: RpcErrorCode.SessionMissing });
    },
  });

  const svc = createSessionOperationService(deps);
  await svc.deleteSession('sess-current');

  assert.equal(reg.hasSession('sess-current'), false, 'SessionMissing 清理分支必须摘除已消失会话的并发流');
  assert.equal(reg.hasSession('sess-next'), true, '其他会话并发流必须保持完好');
  assert.equal(state.activeSessionId, 'sess-next');
});

test('SessionOperationService 变异消杀全边界：deleteSession 正常/缺失流清理与 selectSession 全状态复位/补刷', async () => {
  // 1. 正常 deleteSession 对激活流触发 resetActiveStreamingState，对非流式会话不误触发 (L412-413)
  let resetCalls = 0;
  const { deps: deps1, state: state1 } = createMockDeps({
    getActiveStreamingStoredSessionId: () => 'sess-current',
    resetActiveStreamingState: () => {
      resetCalls += 1;
      state1.isStreaming = false;
    },
  });
  const svc1 = createSessionOperationService(deps1);
  await svc1.deleteSession('sess-next');
  assert.equal(resetCalls, 0, '删除非当前流式会话时不得复位活跃流态');
  await svc1.deleteSession('sess-current');
  assert.equal(resetCalls, 1, '删除正在流式输出的会话时必须复位活跃流态');

  // 2. SessionMissing 删除非激活流式会话 / 不在列表中幽灵会话 / 缺省 registry (L446-452)
  let missingResetCalls = 0;
  const unregistered = [];
  const deletedEvents = [];
  const { deps: deps2, state: state2 } = createMockDeps({
    getActiveStreamingStoredSessionId: () => 'sess-next',
    resetActiveStreamingState: () => { missingResetCalls += 1; },
    onSessionDeleted: (id, bot) => deletedEvents.push([id, bot]),
    sessionHandleRegistry: {
      register: () => {},
      unregister: (id) => unregistered.push(id),
      toStoredSessionId: (id) => id,
    },
    persistSessionsToCache: () => {
      throw Object.assign(new Error('gone'), { code: RpcErrorCode.SessionMissing });
    },
  });
  const svc2 = createSessionOperationService(deps2);
  await svc2.deleteSession('sess-next');
  assert.equal(missingResetCalls, 1);
  assert.ok(unregistered.includes('sess-next'));
  assert.equal(state2.activeSessionId, 'sess-current', '删除非当前缺失会话不得改写 activeSessionId');
  assert.ok(deletedEvents.some(([id, bot]) => id === 'sess-next' && bot === 'default'));
  deletedEvents.length = 0;
  await svc2.deleteSession('sess-ghost');
  assert.deepEqual(deletedEvents.at(-1), ['sess-ghost', undefined]);

  // 3. selectSession：空消息重入不早退 / 无 onReenterSameSession 早退 / 焦点保留 / unread/modelMenu/activeLiveSessionId 清理 (L746-792)
  let loadCalls = 0;
  const clearedTransitions = [];
  const { deps: deps3, state: state3 } = createMockDeps({
    state: {
      activeSessionId: 'sess-current',
      activeLiveSessionId: 'live-old',
      modelMenuOpen: true,
      messages: [],
      activeFocus: { type: 'bot', botName: 'arch' },
    },
    unreadSessionIds: new Set(['sess-next']),
    activityTransitionTracker: { clear: (kind, id) => clearedTransitions.push([kind, id]) },
    incrementActiveLoadMessagesGeneration: undefined,
    loadMessages: async (id) => {
      loadCalls += 1;
      if (id === 'sess-next') {
        state3.messages = [
          { id: 'u-first', role: 'user', content: 'q' },
          { id: 'm-tool', role: 'assistant', content: 'ans', toolCalls: [{ id: 'tc1', name: 'bash', status: 'running' }] },
        ];
      }
    },
  });
  const svc3 = createSessionOperationService(deps3);
  await svc3.selectSession('sess-current');
  assert.equal(loadCalls, 1, 'messages 为空时重入当前会话不得提前跳过加载');
  state3.messages = [{ id: 'm1', role: 'assistant', content: 'ok' }];
  state3.activeLiveSessionId = 'live-reloaded';
  await svc3.selectSession('sess-current');
  assert.equal(loadCalls, 1, '有消息重入即使缺省 onReenterSameSession 也必须安全早退');

  // preserveFocus: true 保留原焦点，同时验证 activeLiveSessionId 清空、unread 与 transition 清理及 modelMenu 关闭
  state3.activeFocus = { type: 'bot', botName: 'arch' };
  await svc3.selectSession('sess-next', { preserveFocus: true });
  assert.deepEqual(state3.activeFocus, { type: 'bot', botName: 'arch' });
  assert.equal(state3.activeLiveSessionId, '');
  assert.equal(state3.modelMenuOpen, false);
  assert.equal(deps3.unreadSessionIds.has('sess-next'), false);
  assert.deepEqual(clearedTransitions, [['session', 'sess-current'], ['session', 'sess-next']]);

  // 默认 selectSession 更新 activeFocus.type='session' & 切回非注册表活跃流时走 getActiveStreamingMessageId + 非匹配前置消息 (L826-835)
  const syncCalls = [];
  const patchedIds = [];
  const { deps: deps4, state: state4 } = createMockDeps({
    getActiveStreamingStoredSessionId: () => 'sess-next',
    getActiveStreamingMessageId: () => 'm-tool',
    getLiveStreamRegistry: () => ({ hasSession: () => false, getBySession: () => undefined }),
    onSyncFocusedStream: (id) => syncCalls.push(id),
    scheduleToolPatch: (mid) => patchedIds.push(mid),
    loadMessages: async () => {
      state4.messages = [
        { id: 'u-unrelated', role: 'user', content: 'prompt' },
        { id: 'm-tool', role: 'assistant', content: '', toolCalls: [{ id: 'tc-2', name: 'read', status: 'running' }] },
      ];
    },
  });
  const svc4 = createSessionOperationService(deps4);
  await svc4.selectSession('sess-next');
  assert.deepEqual(state4.activeFocus, { type: 'session', sessionId: 'sess-next' });
  assert.deepEqual(syncCalls, [], '注册表无会话时不得误调 onSyncFocusedStream');
  assert.deepEqual(patchedIds, ['m-tool'], '无 registry.getBySession 时必须降级 getActiveStreamingMessageId 补刷工具');

  // streamingMsgId 缺失 & scheduleToolPatch 缺失防御
  const { deps: deps5 } = createMockDeps({
    getActiveStreamingStoredSessionId: () => 'sess-next',
    getActiveStreamingMessageId: undefined,
    getLiveStreamRegistry: undefined,
    scheduleToolPatch: undefined,
  });
  await createSessionOperationService(deps5).selectSession('sess-next');
});

test('SessionOperationService 多网关场景：deleteSession 按网关隔离流状态重置与 selectSession 写入 gatewayId 焦点', async () => {
  let resetCalls = 0;
  const { deps, state } = createMockDeps({
    state: {
      gatewayCount: 2,
      activeSessionId: 's-dup',
      activeGatewayId: 'gw-a',
      activeFocus: { type: 'session', sessionId: 's-dup', gatewayId: 'gw-a' },
      sessions: [
        { id: 's-dup', title: 'Alpha Dup', botName: 'bot-a', gatewayId: 'gw-a', isArchived: false },
        { id: 's-dup', title: 'Beta Dup', botName: 'bot-b', gatewayId: 'gw-b', isArchived: false },
        { id: 's-gw-b', title: 'Beta Next', botName: 'bot-b', gatewayId: 'gw-b', isArchived: false },
      ],
    },
    getActiveStreamingStoredSessionId: () => 's-dup',
    resetActiveStreamingState: () => { resetCalls += 1; },
  });
  const svc = createSessionOperationService(deps);

  // Deleting Beta's s-dup while activeFocus is Alpha (gw-a) must NOT reset Alpha's active streaming state
  await svc.deleteSession('s-dup', 'gw-b');
  assert.equal(resetCalls, 0, '删除非活跃网关同名会话不得误重置当前网关流状态');
  assert.equal(state.sessions.some((s) => s.id === 's-dup' && s.gatewayId === 'gw-a'), true);

  // When activeFocus lacks gatewayId, activeGatewayId ('gw-a') is used -> deleting gw-a s-dup resets streaming
  state.activeFocus = { type: 'session', sessionId: 's-dup' };
  state.activeGatewayId = 'gw-a';
  await svc.deleteSession('s-dup', 'gw-a');
  assert.equal(resetCalls, 1, '命中当前网关 s-dup 删除必须重置流状态');

  // selectSession with gatewayId sets activeFocus.gatewayId & activeGatewayId
  await svc.selectSession('s-gw-b', { gatewayId: 'gw-b' });
  assert.deepEqual(state.activeFocus, { type: 'session', sessionId: 's-gw-b', gatewayId: 'gw-b' });
  assert.equal(state.activeGatewayId, 'gw-b');
});

test('SessionOperationService 跨网关/离 Bot 切换普通会话时必须在 onActiveFocusChanged 前重置陈旧 profileName 为 default', async () => {
  const focusChangedProfiles = [];
  const loadedCalls = [];
  const { deps, state } = createMockDeps({
    state: {
      gatewayCount: 2,
      activeGatewayId: 'gw-1',
      activeSessionId: 'bot-sess-1',
      profileName: 'newmediaboy',
      activeFocus: { type: 'bot', botName: 'newmediaboy', gatewayId: 'gw-1' },
      profiles: [{ name: 'newmediaboy', gatewayId: 'gw-1' }],
      sessions: [
        { id: 'bot-sess-1', title: 'Bot 1', botName: 'newmediaboy', gatewayId: 'gw-1', isArchived: false },
        { id: 'plain-gw2', title: 'Plain GW2', gatewayId: 'gw-2', isArchived: false },
        { id: 'plain-gw1', title: 'Plain GW1', gatewayId: 'gw-1', isArchived: false },
      ],
    },
    onActiveFocusChanged: () => {
      focusChangedProfiles.push({ gw: state.activeFocus?.gatewayId, profile: state.profileName });
    },
    loadMessages: async (id, botName, gatewayId) => {
      loadedCalls.push({ id, botName, gatewayId, stateProfile: state.profileName });
    },
  });
  const svc = createSessionOperationService(deps);

  // 1. 从 gw-1 的 newmediaboy Bot 切换到 gw-2 普通会话（无 botName）
  await svc.selectSession('plain-gw2', { gatewayId: 'gw-2' });
  assert.equal(state.profileName, 'default');
  assert.deepEqual(focusChangedProfiles[0], { gw: 'gw-2', profile: 'default' });
  assert.deepEqual(loadedCalls[0], { id: 'plain-gw2', botName: undefined, gatewayId: 'gw-2', stateProfile: 'default' });

  // 2. 切回 gw-1 Bot 后，再同网关切换到 gw-1 普通会话（无 botName）同样重置为 default
  await svc.selectSession('bot-sess-1', { gatewayId: 'gw-1', botName: 'newmediaboy' });
  state.activeFocus = { type: 'bot', botName: 'newmediaboy', gatewayId: 'gw-1' };
  assert.equal(state.profileName, 'newmediaboy');
  await svc.selectSession('plain-gw1', { gatewayId: 'gw-1' });
  assert.equal(state.profileName, 'default');
});

test('SessionOperationService: deleteSession 跨网关流状态守卫必须按 activeFocus/activeGateway 组合与单网关边界精确判定', async () => {
  // (a) activeFocus.gatewayId 有值但 activeGatewayId 缺失：activeGw 只能取 activeFocus 网关，
  //     删除另一网关同名流绝不可误重置本网关流态（|| 与 && 语义差异）
  let resetCalls = 0;
  const { deps: depsA, state: stateA } = createMockDeps({
    state: {
      gatewayCount: 2,
      activeSessionId: 'sess-current',
      activeGatewayId: undefined,
      activeFocus: { type: 'session', sessionId: 'sess-current', gatewayId: 'gw-a' },
      sessions: [
        { id: 's-dup', title: 'A', gatewayId: 'gw-a', botName: 'bot-a', isArchived: false },
        { id: 's-dup', title: 'B', gatewayId: 'gw-b', botName: 'bot-b', isArchived: false },
      ],
    },
    getActiveStreamingStoredSessionId: () => 's-dup',
    resetActiveStreamingState: () => { resetCalls += 1; },
  });
  await createSessionOperationService(depsA).deleteSession('s-dup', 'gw-b');
  assert.equal(resetCalls, 0, 'activeFocus=gw-a、activeGatewayId 缺失时删除 gw-b 同名流不得重置流态');
  assert.equal(stateA.sessions.some((s) => s.id === 's-dup' && s.gatewayId === 'gw-a'), true);

  // (b) activeFocus 完全缺失：可选链必须安全回退 activeGatewayId，不得抛错且不得重置跨网关流
  let resetCallsB = 0;
  const { deps: depsB, state: stateB } = createMockDeps({
    state: {
      gatewayCount: 2,
      activeSessionId: 'sess-current',
      activeGatewayId: 'gw-a',
      activeFocus: undefined,
      sessions: [
        { id: 's-dup', title: 'A', gatewayId: 'gw-a', botName: 'bot-a', isArchived: false },
        { id: 's-dup', title: 'B', gatewayId: 'gw-b', botName: 'bot-b', isArchived: false },
      ],
    },
    getActiveStreamingStoredSessionId: () => 's-dup',
    resetActiveStreamingState: () => { resetCallsB += 1; },
  });
  await assert.doesNotReject(
    createSessionOperationService(depsB).deleteSession('s-dup', 'gw-b'),
    'activeFocus 缺失时跨网关删除必须安全降级',
  );
  assert.equal(stateB.dockNotice, '', 'activeFocus 缺失绝不可触发可选链异常导致删除失败横幅');
  assert.equal(resetCallsB, 0, 'activeFocus 缺失回退 gw-a 时删除 gw-b 流不得重置流态');

  // (c) 单网关（gatewayCount=1）：无论 targetGw 是否等于当前网关，删除命中活跃流必须重置
  let resetCallsC = 0;
  const { deps: depsC } = createMockDeps({
    state: {
      gatewayCount: 1,
      activeSessionId: 'sess-current',
      activeGatewayId: 'gw-a',
      activeFocus: { type: 'session', sessionId: 'sess-current', gatewayId: 'gw-a' },
      sessions: [
        { id: 's-dup', title: 'A', gatewayId: 'gw-a', botName: 'bot-a', isArchived: false },
        { id: 's-dup', title: 'B', gatewayId: 'gw-b', botName: 'bot-b', isArchived: false },
      ],
    },
    getActiveStreamingStoredSessionId: () => 's-dup',
    resetActiveStreamingState: () => { resetCallsC += 1; },
  });
  await createSessionOperationService(depsC).deleteSession('s-dup', 'gw-b');
  assert.equal(resetCallsC, 1, '单网关模式下不同 targetGw 也必须重置活跃流态');
});

function createProfileSelectDeps(overrides = {}) {
  const loadedCalls = [];
  const { state: stateOverride, ...rest } = overrides;
  const created = createMockDeps({
    ...rest,
    state: {
      gatewayCount: 2,
      activeSessionId: 'sess-other',
      activeGatewayId: 'gw-a',
      activeFocus: { type: 'session', sessionId: 'sess-other', gatewayId: 'gw-a' },
      profileName: 'default',
      profiles: [
        { name: 'default' },
        { name: 'p-target', gatewayId: 'gw-a' },
        { name: 'p-legacy' },
        { name: 'p-foreign', gatewayId: 'gw-b' },
        { name: 'bot-a', gatewayId: 'gw-a' },
        { name: 'bot-b', gatewayId: 'gw-a' },
      ],
      sessions: [
        { id: 's1', title: 'S1', gatewayId: 'gw-a', botName: 'bot-b', isArchived: false },
        { id: 's-plain', title: 'Plain', gatewayId: 'gw-a', isArchived: false },
      ],
      ...(stateOverride || {}),
    },
    loadMessages: async (id, botName, gatewayId) => {
      loadedCalls.push({ id, botName, gatewayId, stateProfile: created?.state?.profileName });
    },
  });
  return { ...created, loadedCalls };
}

test('SessionOperationService: selectSession 跨网关 profile 解析、显式 botName 优先与 preserveFocus 边界', async () => {
  // (a) 显式 options.botName 必须优先于目标会话自身 botName（|| 改写为 && 会误用会话归属）
  {
    const { deps, state } = createProfileSelectDeps();
    await createSessionOperationService(deps).selectSession('s1', { gatewayId: 'gw-a', botName: 'bot-a' });
    assert.equal(state.profileName, 'bot-a', '显式 botName 必须覆盖目标会话 botName');
  }

  // (b) preserveFocus 时不得进入“无 Bot 归属普通会话”的重置分支（activeFocus=bot 场景可观测）
  {
    const { deps, state } = createProfileSelectDeps({
      state: {
        gatewayCount: 1,
        activeFocus: { type: 'bot', botName: 'p-target', gatewayId: 'gw-a' },
        profileName: 'p-target',
      },
    });
    await createSessionOperationService(deps).selectSession('s-plain', {
      gatewayId: 'gw-a',
      preserveFocus: true,
    });
    assert.equal(state.profileName, 'p-target', 'preserveFocus 必须原样保留 profileName');
  }

  // (c) 多网关下目标网关不支持的 profile 必须回退 default；目标网关/全局 profile 必须保留
  for (const [profileName, expected] of [
    ['p-target', 'p-target'],
    ['p-legacy', 'p-legacy'],
    ['p-foreign', 'default'],
    ['default', 'default'],
  ]) {
    const { deps, state } = createProfileSelectDeps({ state: { profileName } });
    await createSessionOperationService(deps).selectSession('s-plain', { gatewayId: 'gw-a' });
    assert.equal(state.profileName, expected, `多网关 profile 校验错误: ${profileName} -> ${expected}`);
  }

  // (d) 单网关不做网关过滤：gw-b 归属的 profile 仍视为有效并保留
  {
    const { deps, state } = createProfileSelectDeps({
      state: { gatewayCount: 1, activeGatewayId: 'gw-a', profileName: 'p-foreign' },
    });
    await createSessionOperationService(deps).selectSession('s-plain', { gatewayId: 'gw-a' });
    assert.equal(state.profileName, 'p-foreign', '单网关必须跳过网关归属过滤');
  }

  // (e) activeFocus 缺失时 profile 归一化分支必须安全走可选链
  {
    const { deps, state } = createProfileSelectDeps({
      state: { gatewayCount: 1, activeFocus: undefined, profileName: 'default' },
    });
    await assert.doesNotReject(
      createSessionOperationService(deps).selectSession('s-plain', { gatewayId: 'gw-a' }),
      'activeFocus 缺失时 selectSession 必须安全',
    );
    assert.equal(state.profileName, 'default');
  }
});

test('SessionOperationService: selectSession 流式补刷在缺失消息 ID / 缺失依赖时必须严格静默', async () => {
  // (a) 活跃流式消息 ID 缺失，但消息列表存在 id=undefined 的条目：不得误补排 scheduleToolPatch
  {
    const patched = [];
    const { deps } = createMockDeps({
      getActiveStreamingStoredSessionId: () => 'sess-next',
      getActiveStreamingMessageId: () => undefined,
      scheduleToolPatch: (mid) => patched.push(mid),
      loadMessages: async () => {
        deps.getState().messages = [
          { id: undefined, role: 'assistant', content: 'x', toolCalls: [{ id: 'tc-u', name: 'bash' }] },
        ];
      },
    });
    await createSessionOperationService(deps).selectSession('sess-next');
    assert.deepEqual(patched, [], '流式消息 ID 缺失时不得匹配缺省 id 消息补刷');
  }

  // (b) 消息 ID 命中但未注入 scheduleToolPatch：可选调用必须安全降级
  {
    const { deps, state } = createMockDeps({
      getActiveStreamingStoredSessionId: () => 'sess-next',
      getActiveStreamingMessageId: () => 'ast-stream',
      scheduleToolPatch: undefined,
      loadMessages: async () => {
        state.messages = [
          { id: 'ast-stream', role: 'assistant', content: 'x', toolCalls: [{ id: 'tc-s', name: 'bash' }] },
        ];
      },
    });
    await assert.doesNotReject(
      createSessionOperationService(deps).selectSession('sess-next'),
      'scheduleToolPatch 缺失时补刷分支必须安全降级',
    );
  }
});
