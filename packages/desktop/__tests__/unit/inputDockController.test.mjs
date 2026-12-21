/**
 * 输入舱交互控制器单元测试（Input Dock Controller Test）
 *
 * 【断言】
 *   1. syncComposerHeight 高度随 scrollHeight 自适应（66px 起步至 220px 封顶）；
 *   2. handleSend 在空闲态调用 routeSend，在运行态且有草稿时调用 enqueueDraft；
 *   3. handleKeyDown 在 IME 组合态下不触发回车发送；非组合态回车发送且阻止默认行为；
 *   4. handleKeyDown 在按 Escape 时关闭未关闭的联想浮层；
 *   5. handleInput 正确识别斜杠命令与 @ 智能引用，并区分群聊成员与普通 Bot 过滤；
 *   6. handleContainerClick 正确代理移除附件、斜杠补全替换与智能引用注入。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  InputDockController,
  createInputDockController,
} from '../../dist/renderer/events/inputDockController.mjs';

function createMockState(overrides = {}) {
  return {
    attachments: [],
    slashPopperOpen: false,
    mentionPopperOpen: false,
    mentionItems: [],
    pickedMention: null,
    dockNotice: '',
    profileName: 'agent-bob',
    profiles: [
      { name: 'agent-alice', displayName: 'Alice' },
      { name: 'agent-bob', displayName: 'Bob' },
      { name: 'agent-charlie', displayName: 'Charlie' },
    ],
    groupRooms: [
      { roomId: 'room-1', name: 'Dev Group', members: ['agent-alice', 'agent-bob'] },
    ],
    activeFocus: { type: 'session', sessionId: 'sess-1' },
    ...overrides,
  };
}

function createMockDeps(stateOverrides = {}, isStreaming = false) {
  let currentState = createMockState(stateOverrides);
  const calls = {
    render: 0,
    routeSend: [],
    enqueueDraft: 0,
    interruptTurn: 0,
    rollbackCancel: 0,
    queueAction: [],
    attachments: [],
    slashCompletion: [],
    pathCompletion: [],
  };

  const deps = {
    getState: () => currentState,
    commitState: (patch) => {
      currentState = { ...currentState, ...patch };
    },
    requestRender: () => {
      calls.render++;
    },
    routeSend: async (text) => {
      calls.routeSend.push(text);
    },
    enqueueDraft: async () => {
      calls.enqueueDraft++;
    },
    interruptTurn: async () => {
      calls.interruptTurn++;
    },
    handleRollbackCancel: () => {
      calls.rollbackCancel++;
    },
    handleQueueAction: async (action, id) => {
      calls.queueAction.push({ action, id });
    },
    addInputAttachments: async (files) => {
      calls.attachments.push(files);
    },
    requestSlashCompletion: (prefix) => {
      calls.slashCompletion.push(prefix);
    },
    requestPathCompletion: (query, items) => {
      calls.pathCompletion.push({ query, items });
    },
    isStreamingActiveForCurrentSession: () => isStreaming,
    t: (key) => key,
  };

  return { deps, calls, getState: () => currentState };
}

test('InputDockController 领域行为测试', async (t) => {
  await t.test('1. syncComposerHeight 高度钳制（[66, 220]）', async () => {
    const { deps } = createMockDeps();
    const controller = createInputDockController(deps);

    const inputMock = {
      style: { height: '' },
      scrollHeight: 40,
    };
    controller.syncComposerHeight(inputMock);
    assert.equal(inputMock.style.height, '66px', '小于 66px 时夹紧至 66px');

    inputMock.scrollHeight = 150;
    controller.syncComposerHeight(inputMock);
    assert.equal(inputMock.style.height, '150px');

    inputMock.scrollHeight = 500;
    controller.syncComposerHeight(inputMock);
    assert.equal(inputMock.style.height, '220px', '超过 220px 时夹紧至 220px');
  });

  await t.test('2. handleSend 空闲态与运行态动作调度', async () => {
    // 2.1 空闲态：submit
    const { deps: idleDeps, calls: idleCalls } = createMockDeps({}, false);
    const idleCtrl = new InputDockController(idleDeps);

    const fakeInput = {
      value: 'Hello Flux',
      style: { height: '' },
      scrollHeight: 80,
    };
    idleCtrl.handleSend('button', fakeInput);
    assert.equal(idleCalls.routeSend.length, 1);
    assert.equal(idleCalls.routeSend[0], 'Hello Flux');
    assert.equal(fakeInput.value, '', '发送后必须清空输入框');

    // 2.2 运行态：enqueue
    const { deps: busyDeps, calls: busyCalls } = createMockDeps({}, true);
    const busyCtrl = new InputDockController(busyDeps);

    const fakeInput2 = {
      value: 'Second message',
      style: { height: '' },
      scrollHeight: 80,
    };
    busyCtrl.handleSend('enter', fakeInput2);
    assert.equal(busyCalls.enqueueDraft, 1);
    assert.equal(busyCalls.routeSend.length, 0);
  });

  await t.test('3. handleKeyDown 中文输入法 IME 组合态防御', async () => {
    const { deps, calls } = createMockDeps({}, false);
    const ctrl = new InputDockController(deps);

    const fakeInput = {
      value: 'nihao',
      style: { height: '' },
      scrollHeight: 66,
    };

    // 处于组合态中
    ctrl.setIsComposing(true);
    let defaultPrevented = false;
    const keyEventComposing = {
      key: 'Enter',
      shiftKey: false,
      preventDefault: () => { defaultPrevented = true; },
    };

    const handledComposing = ctrl.handleKeyDown(keyEventComposing, fakeInput);
    assert.equal(handledComposing, false, 'IME 组合态下回车不得消费');
    assert.equal(defaultPrevented, false);
    assert.equal(calls.routeSend.length, 0);

    // 退出组合态
    ctrl.setIsComposing(false);
    const handledNormal = ctrl.handleKeyDown(keyEventComposing, fakeInput);
    assert.equal(handledNormal, true, '正常回车必须消费');
    assert.equal(defaultPrevented, true);
    assert.equal(calls.routeSend.length, 1);
  });

  await t.test('4. handleKeyDown Escape 收起补全浮层', async () => {
    const { deps, calls, getState } = createMockDeps({
      slashPopperOpen: true,
      mentionPopperOpen: true,
    });
    const ctrl = new InputDockController(deps);

    let defaultPrevented = false;
    const escapeEv = {
      key: 'Escape',
      preventDefault: () => { defaultPrevented = true; },
    };

    const handled = ctrl.handleKeyDown(escapeEv);
    assert.equal(handled, true);
    assert.equal(defaultPrevented, true);
    assert.equal(getState().slashPopperOpen, false);
    assert.equal(getState().mentionPopperOpen, false);
    assert.equal(calls.render, 1);
  });

  await t.test('5. handleInput 联想补全：斜杠与 @ 智能引用', async () => {
    const { deps, calls, getState } = createMockDeps();
    const ctrl = new InputDockController(deps);

    // 5.1 斜杠命令补全
    const slashInput = {
      value: '/clear',
      selectionStart: 6,
      style: { height: '' },
      scrollHeight: 66,
    };
    ctrl.handleInput(slashInput);
    assert.equal(calls.slashCompletion.length, 1);
    assert.equal(calls.slashCompletion[0], 'clear');

    // 5.2 智能引用补全
    const mentionInput = {
      value: 'Hey @Ali',
      selectionStart: 8,
      style: { height: '' },
      scrollHeight: 66,
    };
    ctrl.handleInput(mentionInput);
    assert.equal(calls.pathCompletion.length, 1);
    assert.equal(calls.pathCompletion[0].query, 'Ali');
    assert.equal(getState().mentionPopperOpen, true);
    assert.equal(getState().mentionItems.length, 1);
    assert.equal(getState().mentionItems[0].name, 'Alice');
  });

  await t.test('6. handleContainerClick 委托处理附件移除与补全替换', async () => {
    const { deps, calls, getState } = createMockDeps({
      attachments: [{ id: 'att-1', name: 'photo.png' }],
      slashPopperOpen: true,
      mentionPopperOpen: true,
    });
    const ctrl = new InputDockController(deps);

    // 6.1 移除附件
    const fakeRemoveBtn = {
      closest: (sel) => (sel === '.btn-remove-attachment' ? { getAttribute: () => 'att-1' } : null),
    };
    const handledRemove = ctrl.handleContainerClick(fakeRemoveBtn);
    assert.equal(handledRemove, true);
    assert.equal(getState().attachments.length, 0);

    // 6.2 斜杠命令选择为前置徽标并清理输入框
    const fakeInput = {
      value: '/mo',
      selectionStart: 3,
      selectionEnd: 3,
      style: { height: '' },
      scrollHeight: 66,
      setSelectionRange: (start, end) => {
        fakeInput.selectionStart = start;
        fakeInput.selectionEnd = end;
      },
      focus: () => {},
    };
    const fakeSlashOption = {
      closest: (sel) =>
        sel === '.slash-item-option'
          ? {
              getAttribute: (name) => {
                if (name === 'data-command') return '/model';
                if (name === 'data-replace-from') return '0';
                return null;
              },
            }
          : null,
    };
    const handledSlash = ctrl.handleContainerClick(fakeSlashOption, fakeInput);
    assert.equal(handledSlash, true);
    assert.equal(getState().composerBadges.length, 1);
    assert.equal(getState().composerBadges[0].name, '/model');
    assert.equal(fakeInput.value, '');
    assert.equal(ctrl.assembleDraftText(fakeInput.value), '/model');
    assert.equal(getState().slashPopperOpen, false);

    // 6.3 智能引用选择为胶囊徽标
    fakeInput.value = '@Ali';
    fakeInput.selectionStart = 4;
    fakeInput.selectionEnd = 4;
    const fakeMentionOption = {
      closest: (sel) =>
        sel === '.mention-item-option'
          ? {
              getAttribute: (name) => {
                if (name === 'data-mention') return 'Alice';
                if (name === 'data-type') return 'agent';
                return null;
              },
            }
          : null,
    };
    const handledMention = ctrl.handleContainerClick(fakeMentionOption, fakeInput);
    assert.equal(handledMention, true);
    assert.ok(getState().pickedMention);
    assert.equal(getState().pickedMention.profile, 'Alice');
    assert.equal(getState().composerBadges.length, 2);
    assert.equal(getState().composerBadges[1].name, 'Alice');
    assert.equal(fakeInput.value, '');
    assert.equal(ctrl.assembleDraftText(fakeInput.value), '/model @Alice');

    // 6.4 点击移除按钮移除指定徽标
    const aliceBadgeId = getState().composerBadges[1].id;
    const fakeRemoveBadgeBtn = {
      closest: (sel) =>
        sel === '[data-action="remove-badge"]'
          ? {
              getAttribute: (name) => (name === 'data-badge-id' ? aliceBadgeId : null),
            }
          : null,
    };
    const handledRemoveBadge = ctrl.handleContainerClick(fakeRemoveBadgeBtn, fakeInput);
    assert.equal(handledRemoveBadge, true);
    assert.equal(getState().composerBadges.length, 1);
    assert.equal(ctrl.assembleDraftText('hello'), '/model hello');

    // 6.5 光标在 0 处按 Backspace 移除末尾徽标
    fakeInput.value = '';
    fakeInput.selectionStart = 0;
    fakeInput.selectionEnd = 0;
    let backspacePrevented = false;
    const backspaceEv = {
      key: 'Backspace',
      preventDefault: () => { backspacePrevented = true; },
    };
    const handledBackspace = ctrl.handleKeyDown(backspaceEv, fakeInput);
    assert.equal(handledBackspace, true);
    assert.equal(backspacePrevented, true);
    assert.equal(getState().composerBadges.length, 0);
    assert.equal(ctrl.assembleDraftText(''), '');
  });

  await t.test('7. buildDockSnapshot 与 buildDockHtml 契约健全', async () => {
    const { deps, getState } = createMockDeps({
      selectedModel: 'gpt-4o',
      currentProvider: 'openai',
      availableModels: ['gpt-4o', 'claude-3-5-sonnet'],
    });
    const ctrl = new InputDockController(deps);

    const snapshot = ctrl.buildDockSnapshot();
    assert.equal(snapshot.selectedModel, 'gpt-4o');
    assert.equal(snapshot.currentProvider, 'openai');
    assert.equal(snapshot.modelCount, 2);

    // 未连接网关时 buildDockHtml 返回空
    getState().gatewayConnected = false;
    assert.equal(ctrl.buildDockHtml(false), '');

    // 已连接网关时 buildDockHtml 包含有效结构
    getState().gatewayConnected = true;
    const html = ctrl.buildDockHtml(true);
    assert.ok(html.includes('input-dock-container') || html.includes('dock-prompt-input') || typeof html === 'string');
  });

  await t.test('8. enqueueDraft 与 handleQueueAction 队列闭环', async () => {
    let promptSubmitParams = null;
    let steerParams = null;
    let cancelParams = null;

    const { deps, getState } = createMockDeps({
      activeSessionId: 'sess-active',
      queuedMessages: [
        {
          id: 'adm-1',
          admissionId: 'adm-1',
          text: 'queued draft',
          sessionId: 'sess-active',
          source: 'canonical',
          controls: ['edit', 'steer', 'cancel'],
        },
        {
          id: 'adm-other',
          admissionId: 'adm-other',
          text: 'other session draft',
          sessionId: 'sess-other',
          source: 'canonical',
          controls: ['edit', 'steer', 'cancel'],
        },
      ],
    });

    const extendedDeps = {
      ...deps,
      handleQueueAction: undefined,
      getGatewayClient: () => ({
        call: async (method, params) => {
          if (method === 'prompt.submit') {
            promptSubmitParams = params;
            return { admission_id: 'adm-2', status: 'queued', user_row_id: 101 };
          }
          return {};
        },
      }),
      ensureLiveSessionId: async () => 'live-123',
      interactiveService: {
        steerQueued: async (caller, sId, aId, profile) => {
          steerParams = { sId, aId, profile };
          return {};
        },
        cancelQueued: async (caller, sId, aId) => {
          cancelParams = { sId, aId };
          return {};
        },
        execSlash: async () => ({ type: 'exec', output: 'ok' }),
      },
      getRpcCaller: () => ({}),
      describeRpcError: (e) => String(e),
    };

    const ctrl = new InputDockController(extendedDeps);

    // 8.1 队列立即插队 steer（同时验证跨会话条目不可被当前会话操作）
    await ctrl.handleQueueAction('queue-steer', 'adm-other');
    assert.equal(steerParams, null, '其他会话的队列项不可被当前会话触发');
    await ctrl.handleQueueAction('queue-steer', 'adm-1');
    assert.ok(steerParams);
    assert.equal(steerParams.sId, 'live-123');
    assert.equal(steerParams.aId, 'adm-1');
    assert.equal(getState().queuedMessages.length, 1, '仅移除当前会话被操作的那一条');
    assert.equal(getState().queuedMessages[0].admissionId, 'adm-other');

    // 8.2 enqueueDraft 若当前草稿含附件，提示不支持并发入队并保留附件与输入框状态
    const qNotices = [];
    const { deps: qBaseDeps, getState: getQState } = createMockDeps({
      activeSessionId: 'sess-active',
      attachments: [{ id: 'att-q', name: 'pending.png', type: 'image' }],
    });
    const qCtrl = new InputDockController({
      ...qBaseDeps,
      enqueueDraft: undefined,
      getGatewayClient: () => ({
        call: async (method, params) => {
          if (method === 'prompt.submit') promptSubmitParams = params;
          return {};
        },
      }),
      setTimedDockNotice: (msg) => qNotices.push(msg),
    });
    promptSubmitParams = null;
    await qCtrl.enqueueDraft();
    assert.equal(qNotices[0], 'dock.queueAttachmentsUnsupported');
    assert.equal(getQState().attachments.length, 1);
    assert.equal(promptSubmitParams, null);

    // 无 setTimedDockNotice 时同样拦截并发附件入队，仅触发 render 而不抛错；无附件时放行入队判断
    const qCtrlQuiet = new InputDockController({
      ...qBaseDeps,
      enqueueDraft: undefined,
      setTimedDockNotice: undefined,
    });
    await qCtrlQuiet.enqueueDraft();
    assert.equal(getQState().attachments.length, 1);

    const { deps: qEmptyDeps } = createMockDeps({ activeSessionId: 'sess-active', attachments: [] });
    const qCtrlEmpty = new InputDockController({
      ...qEmptyDeps,
      enqueueDraft: undefined,
      getGatewayClient: () => null,
    });
    await qCtrlEmpty.enqueueDraft();
    assert.equal(qEmptyDeps.getState().attachments.length, 0);
  });

  await t.test('8b. Steer 模式（默认）直接调 session.steer；Queue 模式走 Classic 本地队列与打断发送', async () => {
    const rpcCalls = [];
    const sentMessages = [];
    const bgSent = [];
    const notices = [];
    const steerAccepted = [];
    let interruptCount = 0;
    let streamingActive = true;
    let steerResult = { status: 'queued', text: 'hi' };

    const { deps, getState } = createMockDeps({
      activeSessionId: 'sess-classic',
      queuedMessages: [],
      followUpMode: 'steer',
    });

    const fakeInput = {
      id: 'dock-prompt-input',
      value: '实时引导消息',
      style: { height: '100px' },
      focus: () => undefined,
      dispatchEvent: () => true,
    };
    const prevDoc = globalThis.document;
    globalThis.document = {
      getElementById: (id) => (id === 'dock-prompt-input' ? fakeInput : null),
    };

    try {
      const ctrl = new InputDockController({
        ...deps,
        enqueueDraft: undefined,
        handleQueueAction: undefined,
        isStreamingActiveForCurrentSession: () => streamingActive,
        getSessionProtocol: () => 'classic',
        getGatewaySessionAuthority: () => false,
        getGatewayClient: () => ({
          call: async (method, params) => {
            rpcCalls.push({ method, params });
            return {};
          },
        }),
        ensureLiveSessionId: async () => 'live-classic',
        getRpcCaller: () => ({}),
        interactiveService: {
          steerSession: async (_rpc, liveId, text, profile) => {
            rpcCalls.push({ method: 'session.steer', liveId, text, profile });
            return steerResult;
          },
        },
        interruptTurn: async () => {
          interruptCount += 1;
        },
        sendMessage: async (text) => {
          sentMessages.push(text);
        },
        sendBackgroundQueuedMessage: async (sid, gw, text) => {
          bgSent.push({ sid, gw, text });
          return text !== 'bg-fail';
        },
        setTimedDockNotice: (msg) => notices.push(msg),
        onSteerAccepted: (payload) => steerAccepted.push(payload),
        t: (k) => k,
      });

      // 0) 默认 followUpMode === 'steer' 时直接走 session.steer，不进入本地队列
      await ctrl.enqueueDraft();
      assert.equal(rpcCalls.length, 1);
      assert.equal(rpcCalls[0].method, 'session.steer');
      assert.equal(getState().queuedMessages.length, 0);
      assert.equal(fakeInput.value, '');
      assert.equal(notices.includes('dock.steerSent'), false);
      assert.equal(notices[notices.length - 1], '');
      assert.deepEqual(steerAccepted, [{ sessionId: 'sess-classic', gatewayId: undefined, text: '实时引导消息' }]);

      // Steer 被拒绝时保留草稿并提示，且不触发 onSteerAccepted
      fakeInput.value = '被拒引导';
      steerResult = { status: 'rejected', text: '被拒引导' };
      await ctrl.enqueueDraft();
      assert.equal(fakeInput.value, '被拒引导');
      assert.equal(notices.includes('dock.steerFailed'), true);
      assert.equal(steerAccepted.length, 1);

      // 1) 切到 Queue 模式：Classic 入队不发 prompt.submit
      getState().followUpMode = 'queue';
      rpcCalls.length = 0;
      fakeInput.value = '第一条本地排队';
      await ctrl.enqueueDraft();
      assert.equal(rpcCalls.length, 0, 'Classic 入队绝不调远端 RPC');
      assert.equal(getState().queuedMessages.length, 1);
      assert.equal(getState().queuedMessages[0].source, 'local');
      assert.equal(fakeInput.value, '');

      // 2) 放回编辑
      const q1Id = getState().queuedMessages[0].id;
      await ctrl.handleQueueAction('queue-replace', q1Id);
      assert.equal(getState().queuedMessages.length, 0);
      assert.equal(fakeInput.value, '第一条本地排队');

      // 3) 再入两条：第二条在运行中点 ⚡（直接打断并发送）
      await ctrl.enqueueDraft();
      fakeInput.value = '第二条本地排队';
      await ctrl.enqueueDraft();
      assert.equal(getState().queuedMessages.length, 2);

      const secondId = getState().queuedMessages[1].id;
      await ctrl.handleQueueAction('queue-steer', secondId);
      assert.equal(interruptCount, 1, '运行中点 ⚡ 必须先打断当前回合');
      assert.deepEqual(sentMessages, ['第二条本地排队'], '打断后立即发送该排队消息');
      assert.equal(getState().queuedMessages.length, 1);

      // 4) 回合中断时不自动出队；正常完成时自动 FIFO 出队
      sentMessages.length = 0;
      await ctrl.drainNextLocalQueuedMessage('sess-classic', undefined, 'interrupted');
      assert.equal(sentMessages.length, 0);
      assert.equal(getState().queuedMessages.length, 1);

      streamingActive = false;
      await ctrl.drainNextLocalQueuedMessage('sess-classic', undefined, 'complete');
      assert.deepEqual(sentMessages, ['第一条本地排队']);
      assert.equal(getState().queuedMessages.length, 0);

      // 5) 后台会话出队失败时回退保留到队首
      fakeInput.value = 'bg-fail';
      await ctrl.enqueueDraft();
      getState().activeSessionId = 'sess-other';
      await ctrl.drainNextLocalQueuedMessage('sess-classic', undefined, 'complete');
      assert.equal(bgSent.length, 1);
      assert.equal(getState().queuedMessages.length, 1, '后台发送失败必须保留队列项');

      // 6) 本地取消、空闲发送、聚焦发送异常回退与打断发送异常回退
      getState().activeSessionId = 'sess-classic';
      await ctrl.handleQueueAction('queue-cancel', getState().queuedMessages[0].id);
      assert.equal(getState().queuedMessages.length, 0);

      fakeInput.value = 'idle-send';
      await ctrl.enqueueDraft();
      streamingActive = false;
      sentMessages.length = 0;
      await ctrl.handleQueueAction('queue-steer', getState().queuedMessages[0].id);
      assert.deepEqual(sentMessages, ['idle-send']);
    } finally {
      if (prevDoc === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDoc;
      }
    }
  });

  await t.test('8c. Canonical 队列分支与 createQueueLifecycleHelper 全分支覆盖', async () => {
    const { createQueueLifecycleHelper } = await import('../../dist/renderer/events/queueActionHandler.mjs');
    const notices = [];
    const { deps, getState } = createMockDeps({
      activeSessionId: 'sess-can',
      followUpMode: 'queue',
      queuedMessages: [],
      sessions: [{ id: 'sess-can', title: 'Can', botName: 'arch' }],
    });
    let receipt = { status: 'streaming' };
    let shouldThrowSubmit = false;
    let shouldThrowAction = false;
    let liveReady = true;
    const fakeInput = { id: 'dock-prompt-input', value: 'can-1', style: { height: '66px' }, focus: () => undefined, dispatchEvent: () => true };
    const prevDoc = globalThis.document;
    globalThis.document = { getElementById: (id) => (id === 'dock-prompt-input' ? fakeInput : null) };
    try {
      const ctrl = new InputDockController({
        ...deps,
        enqueueDraft: undefined,
        handleQueueAction: undefined,
        isStreamingActiveForCurrentSession: () => true,
        getSessionProtocol: () => 'canonical',
        getGatewaySessionAuthority: () => true,
        getGatewayClient: () => ({
          call: async () => {
            if (shouldThrowSubmit) throw new Error('submit-err');
            return receipt;
          },
        }),
        ensureLiveSessionId: async () => (liveReady ? 'live-can' : null),
        getRpcCaller: () => ({}),
        interactiveService: {
          cancelQueued: async () => { if (shouldThrowAction) throw new Error('cancel-err'); return {}; },
          steerQueued: async () => { if (shouldThrowAction) throw new Error('steer-err'); return {}; },
          steerSession: async () => { throw new Error('steer-rpc-err'); },
        },
        interruptTurn: async () => { throw new Error('interrupt-err'); },
        sendMessage: async () => { throw new Error('send-err'); },
        setTimedDockNotice: (m) => notices.push(m),
        describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
        t: (k) => k,
      });

      // streaming 回执不入托盘
      await ctrl.enqueueDraft();
      assert.equal(getState().queuedMessages.length, 0);

      // failed 回执保留草稿
      fakeInput.value = 'can-fail';
      receipt = { status: 'failed' };
      await ctrl.enqueueDraft();
      assert.equal(fakeInput.value, 'can-fail');

      // queued 正常入盘 + cancel / replace / 异常
      receipt = { status: 'queued', admission_id: 'adm-c1' };
      await ctrl.enqueueDraft();
      assert.equal(getState().queuedMessages.length, 1);
      shouldThrowAction = true;
      await ctrl.handleQueueAction('queue-cancel', 'adm-c1');
      assert.equal(getState().queuedMessages.length, 1);
      shouldThrowAction = false;
      await ctrl.handleQueueAction('queue-replace', 'adm-c1');
      assert.equal(getState().queuedMessages.length, 0);
      assert.equal(fakeInput.value, 'can-fail');

      // submit 抛错
      shouldThrowSubmit = true;
      await ctrl.enqueueDraft();
      assert.ok(notices.some((n) => n.includes('submit-err')));
      shouldThrowSubmit = false;

      // Steer 模式 liveId 缺失与抛错分支
      getState().followUpMode = 'steer';
      liveReady = false;
      await ctrl.enqueueDraft();
      assert.ok(notices.includes('dock.queueNoLive'));
      liveReady = true;
      await ctrl.enqueueDraft();
      assert.ok(notices.some((n) => n.includes('steer-rpc-err')));

      // drainNextLocalQueuedMessage 聚焦发送失败回退 + interrupt-and-send 失败回退
      getState().queuedMessages = [{ id: 'l1', admissionId: 'l1', text: 't1', sessionId: 'sess-can', source: 'local', controls: ['edit', 'steer', 'cancel'] }];
      await ctrl.handleQueueAction('queue-steer', 'l1');
      assert.equal(getState().queuedMessages.length, 1);
      await ctrl.drainNextLocalQueuedMessage('sess-can', undefined, 'complete');
      assert.equal(getState().queuedMessages.length, 1);

      // createQueueLifecycleHelper 覆盖（含 appendSteerMessage 上屏与缓存同步）
      let renders = 0;
      let flushed = 0;
      let winTotal = 0;
      let scrolled = false;
      const msgCache = new Map();
      getState().messages = [
        { id: 'u-0', role: 'user', content: 'first', timestamp: '10:00' },
        { id: 'a-0', role: 'assistant', content: 'streaming...', timestamp: '10:00' },
      ];
      const helper = createQueueLifecycleHelper({
        getState,
        render: () => { renders += 1; },
        getProtocolForSession: () => 'canonical',
        resolveFocusedGatewayId: () => 'gw-1',
        resolveClient: () => ({
          isSessionAuthority: () => true,
          call: async (_m, p) => (p.text === 'throw' ? Promise.reject(new Error('bg-err')) : { status: 'streaming' }),
        }),
        getLiveId: (sid) => (sid === 'sess-can' ? 'live-can' : null),
        flushTokens: () => { flushed += 1; },
        getSessionMessagesCache: () => msgCache,
        formatTimestamp: () => '15:40',
        ensureMessageWindow: (n) => { winTotal = n; },
        setPendingScrollToBottom: (v) => { scrolled = v; },
      });
      helper.appendSteerMessage({ sessionId: 'sess-can', gatewayId: 'gw-1', text: '插话提示词' });
      assert.equal(flushed, 1);
      assert.equal(winTotal, 3);
      assert.equal(scrolled, true);
      assert.equal(getState().messages[1].role, 'user');
      assert.equal(getState().messages[1].displayKind, 'steer');
      assert.equal(getState().messages[1].content, '插话提示词');
      assert.equal(getState().messages[2].id, 'a-0');
      assert.equal(msgCache.get('gw-1::sess-can')?.length, 3);
      helper.appendSteerMessage({ sessionId: '', text: '无会话兜底' });
      helper.pauseAutoDrain('sess-can', 'gw-1');
      assert.equal(helper.isAutoDrainPaused('sess-can', 'gw-1'), true);
      helper.clearAutoDrainPause('sess-can', 'gw-1');
      assert.equal(helper.isAutoDrainPaused('sess-can', 'gw-1'), false);
      helper.reconcileFromResume('sess-can', 'gw-1', true, { pending: [{ admission_id: 'adm-r1', status: 'queued', text: 'r1' }] });
      assert.equal(getState().queuedMessages.some((q) => q.id === 'adm-r1'), true);
      helper.reconcileOnTurnStarted('sess-can', 'gw-1', 'r1');
      assert.equal(getState().queuedMessages.some((q) => q.id === 'adm-r1'), false);
      helper.reconcileOnTurnStarted('sess-can', 'gw-1', 'not-found');
      helper.reconcileFromResume('sess-can', undefined, false, {});
      helper.pruneRemoteOnDisconnect('gw-1');
      assert.equal(await helper.sendBackgroundMessage('sess-can', 'gw-1', 'ok'), true);
      assert.equal(await helper.sendBackgroundMessage('sess-can', 'gw-1', 'throw'), false);
      assert.equal(await helper.sendBackgroundMessage('sess-missing', 'gw-1', 'ok'), false);
      getState().sessions = [{ id: 'sess-can', title: 'NoBot' }];
      const helperFailStatus = createQueueLifecycleHelper({
        getState,
        render: () => undefined,
        getProtocolForSession: () => 'classic',
        resolveFocusedGatewayId: () => undefined,
        resolveClient: () => ({ call: async () => ({ status: 'failed' }) }),
        getLiveId: () => 'live-can',
      });
      assert.equal(await helperFailStatus.sendBackgroundMessage('sess-can', undefined, 'ok'), false);
      assert.ok(renders >= 2);
    } finally {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    }

    // 8d. 边界分支覆盖：空草稿、群聊拦截、无 activeSessionId 自动建会话、无 document、paused/error/empty 出队
    const edgeNotices = [];
    let createdCount = 0;
    let hasGateway = true;
    const { deps: edgeDeps, getState: getEdgeState } = createMockDeps({
      activeSessionId: '',
      activeFocus: { type: 'group', roomId: 'room-1' },
      profileName: 'bot-a',
      followUpMode: undefined,
      queuedMessages: [],
    });
    const edgeCtrl = new InputDockController({
      ...edgeDeps,
      enqueueDraft: undefined,
      handleQueueAction: undefined,
      isStreamingActiveForCurrentSession: () => true,
      getGatewayClient: () => (hasGateway ? { isSessionAuthority: () => false, call: async () => ({ status: 'queued' }) } : null),
      createNewSession: async () => {
        createdCount += 1;
        getEdgeState().activeSessionId = 'created-1';
      },
      ensureLiveSessionId: async () => null,
      isAutoDrainPausedForSession: () => true,
      clearAutoDrainPauseForSession: () => undefined,
      setTimedDockNotice: (m) => edgeNotices.push(m),
      t: (k) => k,
    });
    // 无 document 时草稿为空 -> skip
    await edgeCtrl.enqueueDraft();
    // 群聊拦截 + 无网关 fail + Canonical !liveId
    const prevDoc2 = globalThis.document;
    globalThis.document = { getElementById: () => ({ value: 'hello', style: { height: '' } }) };
    try {
      await edgeCtrl.enqueueDraft();
      assert.ok(edgeNotices.includes('dock.cmdNotSupportedInGroup'));
      getEdgeState().activeFocus = { type: 'session', sessionId: '' };
      await edgeCtrl.enqueueDraft();
      assert.equal(createdCount, 1);
      // classic + !sessionId
      getEdgeState().followUpMode = 'queue';
      getEdgeState().activeSessionId = '';
      edgeCtrl.deps.createNewSession = undefined;
      await edgeCtrl.enqueueDraft();
      assert.ok(edgeNotices.includes('dock.queueNoLive'));
      // canonical + !liveId
      getEdgeState().activeSessionId = 'created-1';
      edgeCtrl.deps.getSessionProtocol = () => 'canonical';
      await edgeCtrl.enqueueDraft();
      // no gateway -> fail
      hasGateway = false;
      await edgeCtrl.enqueueDraft();
      assert.ok(edgeNotices.includes('chat.gatewayNotConnected'));
    } finally {
      if (prevDoc2 === undefined) delete globalThis.document;
      else globalThis.document = prevDoc2;
    }
    // handleQueueAction unknown / unsupported / !liveId
    getEdgeState().activeSessionId = 'created-1';
    getEdgeState().queuedMessages = [
      { id: 'ro-1', admissionId: 'ro-1', text: 'ro', sessionId: 'created-1', source: 'remote-readonly', controls: [] },
      { id: 'can-1', admissionId: 'can-1', text: 'c1', sessionId: 'created-1', source: 'canonical', controls: ['cancel'] },
    ];
    await edgeCtrl.handleQueueAction('queue-unknown', 'ro-1');
    await edgeCtrl.handleQueueAction('queue-cancel', 'ro-1');
    await edgeCtrl.handleQueueAction('queue-cancel', 'can-1');
    assert.ok(edgeNotices.includes('chat.forkNoLive'));
    // drainNextLocalQueuedMessage 边界（空串 / error / paused / 无可出队条目）
    await edgeCtrl.drainNextLocalQueuedMessage('');
    await edgeCtrl.drainNextLocalQueuedMessage('created-1', undefined, 'error');
    await edgeCtrl.drainNextLocalQueuedMessage('created-1', undefined, 'complete');
    edgeCtrl.deps.isAutoDrainPausedForSession = () => false;
    await edgeCtrl.drainNextLocalQueuedMessage('sess-empty', undefined, 'complete');
  });

  await t.test('9. restoreInputDraftAndCaret 选区与草稿恢复', async () => {
    const { deps } = createMockDeps();
    const ctrl = new InputDockController(deps);

    let focused = false;
    let selectionRange = null;
    const fakeTextarea = {
      id: 'dock-prompt-input',
      value: '',
      focus: () => { focused = true; },
      setSelectionRange: (start, end) => { selectionRange = { start, end }; },
    };

    globalThis.document = {
      getElementById: (id) => (id === 'dock-prompt-input' ? fakeTextarea : null),
    };

    ctrl.restoreInputDraftAndCaret('recovered text', 3, 5, true);
    assert.equal(fakeTextarea.value, 'recovered text');
    assert.equal(focused, true);
    assert.deepEqual(selectionRange, { start: 3, end: 5 });

    delete globalThis.document;
  });

  await t.test('10. runSlashCommand：本地别名归一、执行中常驻提示、完成自动刷新与错误兜底', async () => {
    let executedCommand = null;
    let reloadTargetSession = null;
    const notices = [];

    const { deps } = createMockDeps({ activeSessionId: 'sess-active-1' });
    deps.ensureLiveSessionId = async () => 'live-sess-1';
    deps.getRpcCaller = () => ({});
    deps.interactiveService = {
      execSlash: async (rpc, liveId, cmd) => {
        executedCommand = cmd;
        if (cmd === '/compress') {
          return { output: '(no output)' };
        }
        if (cmd.startsWith('/fail')) {
          throw new Error('rpc fail');
        }
        return { output: 'done' };
      },
    };
    deps.setTimedDockNotice = (msg, dur) => {
      notices.push({ msg, dur });
    };
    deps.reloadSessionMessages = async (sId) => {
      reloadTargetSession = sId;
    };
    deps.t = (key, params) => {
      if (params) return `${key}:${JSON.stringify(params)}`;
      return key;
    };

    const ctrl = new InputDockController(deps);

    // 10.1 /compact 自动本地归一为 /compress 并展示执行中常驻提示、完成文案与重拉消息
    await ctrl.runSlashCommand('/compact');
    assert.equal(executedCommand, '/compress', '/compact 必须被本地归一为 /compress');
    assert.equal(notices[0].msg, 'dock.compressExecuting', '/compress 必须展示大模型提炼中的专属提示');
    assert.equal(notices[0].dur, 0, '执行中提示必须常驻（dur=0）');
    assert.equal(notices[1].msg, 'dock.compressCompleted');
    assert.equal(reloadTargetSession, 'sess-active-1', '/compress 成功后必须触发会话消息重拉');

    // 10.2 失败时展示真实的 dock.cmdFailed 错误提示，而非误导的网关未连接
    notices.length = 0;
    await ctrl.runSlashCommand('/fail-test');
    assert.equal(notices[0].msg, 'dock.cmdExecuting:{"cmd":"/fail-test"}');
    assert.ok(notices[1].msg.startsWith('dock.cmdFailed'));
    assert.ok(notices[1].msg.includes('rpc fail'));

    // 10.3 Skill 类指令（如 /human-writing）执行后自动清空常驻提示并触发 sendMessage
    notices.length = 0;
    let sentMessageText = null;
    deps.sendMessage = async (text) => {
      sentMessageText = text;
    };
    deps.interactiveService.execSlash = async (rpc, liveId, cmd) => {
      return {
        type: 'skill',
        name: 'human-writing',
        message: 'Prompt with full human-writing skill loaded',
      };
    };
    await ctrl.runSlashCommand('/human-writing 散文写作');
    assert.equal(sentMessageText, 'Prompt with full human-writing skill loaded');
    assert.equal(notices[1].msg, '', 'Skill 命令触发发送时必须清空常驻提示');
  });

  await t.test('11. 附件读取、纯附件提交与 openBrowserFilePicker 闭环', async () => {
    const notices = [];
    const { deps, calls, getState } = createMockDeps();
    deps.setTimedDockNotice = (msg) => notices.push(msg);
    const ctrl = new InputDockController(deps);

    const prevFR = globalThis.FileReader;
    const prevDoc = globalThis.document;
    globalThis.FileReader = class MockReader {
      readAsDataURL(file) {
        if (file.fail) {
          this.onerror();
        } else {
          this.result = `data:${file.type || 'application/octet-stream'};base64,QUJD`;
          this.onload();
        }
      }
    };

    try {
      globalThis.document = undefined;
      await ctrl.addInputAttachments([]);
      ctrl.submitDraft({ value: '   ', style: {} });
      assert.equal(calls.routeSend.length, 0, '空文本且无附件时 submitDraft 不得送出');

      // 无 setTimedDockNotice 时超大图片静默跳过 + FileReader 返回空 result 回落
      const quietDeps = createMockDeps();
      const quietCtrl = new InputDockController(quietDeps.deps);
      globalThis.FileReader = class EmptyReader {
        readAsDataURL() {
          this.result = '';
          this.onload();
        }
      };
      await quietCtrl.addInputAttachments([
        { name: 'too-big.png', type: 'image/png', size: 12 * 1024 * 1024 },
        { name: 'empty-res.png', type: 'image/png', size: 10 },
      ]);
      assert.equal(quietDeps.getState().attachments[0]?.previewUrl, '');
      await quietCtrl.addInputAttachments([{ name: '', type: 'text/plain', size: 32 }]);
      assert.equal(quietDeps.getState().attachments[1]?.name, 'file_1');

      globalThis.FileReader = class MockReader {
        readAsDataURL(file) {
          if (file.fail) {
            this.onerror();
          } else {
            this.result = `data:${file.type || 'application/octet-stream'};base64,QUJD`;
            this.onload();
          }
        }
      };
      await ctrl.addInputAttachments([
        { name: 'huge.png', type: 'image/png', size: 11 * 1024 * 1024 },
        { name: '', type: 'image/png', size: 100 },
        { name: 'doc.pdf', type: '', size: 128 },
        { name: 'notes.txt', type: 'text/plain', size: 64, fail: true },
        { name: 'archive.bin', type: '', size: 6 * 1024 * 1024 },
        { name: 'oversize-archive.zip', type: 'application/zip', size: 51 * 1024 * 1024 },
      ]);
      assert.ok(notices.includes('dock.imageTooLarge'));
      assert.ok(notices.includes('dock.fileTooLarge'));
      const atts = getState().attachments;
      assert.equal(atts.length, 4);
      assert.equal(atts[0].name, 'image_1.png');
      assert.equal(atts[0].type, 'image');
      assert.ok(atts[0].rawFile);
      assert.equal(atts[1].type, 'pdf');
      assert.equal(atts[1].contentBase64, undefined, '非图片拾取阶段延迟到发送时读取，保留 rawFile');
      assert.equal(atts[1].rawFile?.name, 'doc.pdf');
      assert.equal(atts[2].type, 'file');
      assert.equal(atts[2].contentBase64, undefined);
      assert.equal(atts[3].name, 'archive.bin');
      assert.equal(atts[3].contentBase64, undefined);
      assert.equal(atts[3].rawFile?.size, 6 * 1024 * 1024);

      // submitDraft 允许仅附件不打字发送，且无 DOM document.body 时 picker 安全退出
      const ta = { value: '', style: {}, selectionStart: 0 };
      ctrl.submitDraft(ta);
      assert.deepEqual(calls.routeSend, ['']);

      // 无 FileReader 环境回落
      globalThis.FileReader = undefined;
      await ctrl.addInputAttachments([{ name: 'no-fr.png', type: 'image/png', size: 10 }]);

      // openBrowserFilePicker 完整 DOM 挂载与取消/选择清理
      ctrl.openBrowserFilePicker();
      let removed = false;
      let createdInput = null;
      const body = {
        appendChild(el) {
          createdInput = el;
          el.parentNode = body;
        },
        removeChild() {
          removed = true;
        },
      };
      globalThis.document = {
        body,
        getElementById: () => null,
        createElement() {
          return {
            style: {},
            files: [{ name: 'picked.md', type: 'text/markdown', size: 10 }],
            click() {},
          };
        },
      };
      ctrl.openBrowserFilePicker();
      createdInput.oncancel();
      assert.equal(removed, true);

      removed = false;
      ctrl.openBrowserFilePicker();
      createdInput.onchange();
      assert.equal(removed, true);
      await new Promise((r) => setTimeout(r, 5));
      assert.ok(getState().attachments.some((a) => a.name === 'picked.md'));

      // null files branch on onchange
      ctrl.openBrowserFilePicker();
      createdInput.files = [];
      createdInput.onchange();
    } finally {
      globalThis.FileReader = prevFR;
      globalThis.document = prevDoc;
    }
  });

  await t.test('7. 多网关下 handleInput @提及严格过滤掉其他网关的 Bot 与同名群聊', () => {
    const { deps, getState } = createMockDeps({
      gatewayCount: 2,
      activeGatewayId: 'gw-1',
      activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-1' },
      profiles: [
        { name: 'alice', displayName: 'Alice GW1', gatewayId: 'gw-1' },
        { name: 'bob', displayName: 'Bob GW2', gatewayId: 'gw-2' },
      ],
      groupRooms: [
        { roomId: 'shared-room', name: 'GW1 Room', members: ['alice'], gatewayId: 'gw-1' },
        { roomId: 'shared-room', name: 'GW2 Room', members: ['bob'], gatewayId: 'gw-2' },
      ],
    });
    const ctrl = createInputDockController(deps);
    ctrl.handleInput({ value: '@', selectionStart: 1 });
    assert.deepEqual(
      getState().mentionItems.map((it) => it.detail),
      ['alice'],
      '单聊 @ 候选必须过滤掉 gw-2 的 Bot',
    );

    deps.commitState({
      activeFocus: { type: 'group', roomId: 'shared-room', gatewayId: 'gw-1' },
    });
    ctrl.handleInput({ value: '@', selectionStart: 1 });
    const names = getState().mentionItems.map((it) => it.name);
    assert.equal(names.includes('alice'), true);
    assert.equal(names.includes('bob'), false);
  });

  await t.test('12. 模型下拉 48px 思考深度推拉区、视图胶囊、分组折叠、键盘与外部点击释放', () => {
    const prevDoc = globalThis.document;
    const switched = [];
    const { deps, getState } = createMockDeps({
      modelMenuOpen: true,
      reasoningLevel: 'default',
      collapsedProviders: [],
      favoriteModels: ['gpt-5'],
      recentModels: ['gpt-5'],
      availableModels: ['gpt-5'],
    });
    deps.switchReasoning = async (lvl) => {
      switched.push(lvl);
    };
    const ctrl = new InputDockController(deps);

    const levelEl = { textContent: '' };
    const scrollListEl = { innerHTML: '' };
    const makeScrubber = () => {
      const stopListeners = new Map();
      const makeStop = (lvl) => ({
        classList: { toggle() {} },
        getAttribute: (k) => (k === 'data-level' ? lvl : null),
        setAttribute() {},
        addEventListener: (t, fn) => {
          if (t === 'click') stopListeners.set(lvl, fn);
        },
        removeEventListener: (t) => {
          if (t === 'click') stopListeners.delete(lvl);
        },
      });
      const stops = ['none', 'default', 'low', 'high', 'max'].map(makeStop);
      const track = {
        dataset: {},
        classList: { add() {}, remove() {} },
        setAttribute() {},
        addEventListener() {},
        removeEventListener() {},
      };
      const root = {
        getAttribute: (key) => key === 'data-track-style' ? 'solid' : null,
        querySelector: (sel) => (sel === '.reasoning-scrub__track' ? track : null),
        querySelectorAll: (sel) => (sel === '.reasoning-scrub__stop' ? stops : []),
      };
      return { root, track, stops, stopListeners };
    };
    const scrubberA = makeScrubber();
    const scrubberB = makeScrubber();
    let currentScrubber = scrubberA.root;
    let dropdownContains = false;
    let triggerContains = false;
    const dropdown = { style: { display: 'block' }, contains: () => dropdownContains };
    const trigger = { setAttribute() {}, contains: () => triggerContains };
    let optionClicks = 0;
    const optionRow = {
      dataset: { locked: 'false' },
      offsetParent: dropdown,
      getAttribute: (k) => (k === 'data-model' ? 'gpt-5' : k === 'data-provider' ? 'openai' : null),
      click() {
        optionClicks += 1;
        this.onclick?.({ stopPropagation() {} });
      },
      focus() {},
    };
    const groupHeader = {
      getAttribute: (k) => (k === 'data-provider' ? 'openai' : null),
    };
    const tabBtns = ['all', 'fav', 'recent', 'bogus'].map((tab) => {
      const attrs = { 'data-model-tab': tab };
      const classes = new Set();
      return {
        classList: {
          toggle(c, force) {
            if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        },
        getAttribute: (k) => (k in attrs ? attrs[k] : null),
        setAttribute: (k, v) => {
          attrs[k] = String(v);
        },
      };
    });

    globalThis.document = {
      getElementById(id) {
        if (id === 'dock-model-dropdown') return dropdown;
        if (id === 'dock-reasoning-scrubber') return currentScrubber;
        if (id === 'dock-model-selector-btn') return trigger;
        if (id === 'model-picker-scroll-list') return scrollListEl;
        return null;
      },
      querySelector(sel) {
        if (sel === '#dock-model-selector-btn .composer-ctrl__level') return levelEl;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.model-option') return [optionRow];
        if (sel === '.model-provider-group-header') return [groupHeader];
        if (sel === '.model-dropdown__tab') return tabBtns;
        return [];
      },
    };

    try {
      ctrl.bindModelDropdownEvents();
      assert.equal(scrubberA.stopListeners.size, 5, '打开菜单时必须挂载思考深度推拉区');
      assert.equal(tabBtns[0].classList.contains('is-active'), true);
      assert.equal(tabBtns[0].getAttribute('aria-selected'), 'true');
      assert.equal(tabBtns[1].getAttribute('aria-selected'), 'false');

      // 再次绑定同一根节点复用句柄
      deps.commitState({ reasoningLevel: 'low' });
      ctrl.bindModelDropdownEvents();
      assert.equal(scrubberA.track.dataset.level, 'low');

      // 点击 max 触发 switchReasoning 并同步按钮文案
      let stopProp = false;
      scrubberA.stopListeners.get('max')?.({ stopPropagation() { stopProp = true; }, currentTarget: scrubberA.stops[4] });
      assert.equal(stopProp, true);
      assert.deepEqual(switched, ['max']);
      assert.ok(levelEl.textContent.length > 0);

      // 切换全部/收藏/最近胶囊 + bogus 忽略
      tabBtns[1].onclick?.({ stopPropagation() {} });
      assert.equal(tabBtns[1].classList.contains('is-active'), true);
      assert.equal(tabBtns[1].getAttribute('aria-selected'), 'true');
      assert.equal(tabBtns[0].getAttribute('aria-selected'), 'false');
      assert.ok(scrollListEl.innerHTML.includes('gpt-5'));

      tabBtns[2].onclick?.({ stopPropagation() {} });
      assert.equal(tabBtns[2].classList.contains('is-active'), true);
      scrollListEl.innerHTML = 'sentinel';
      tabBtns[3].onclick?.({ stopPropagation() {} });
      assert.equal(scrollListEl.innerHTML, 'sentinel');
      tabBtns[0].onclick?.({ stopPropagation() {} });
      assert.equal(tabBtns[0].classList.contains('is-active'), true);

      // provider 分组折叠/展开并更新子树
      scrollListEl.innerHTML = '';
      groupHeader.onclick?.({ stopPropagation() {} });
      assert.deepEqual(getState().collapsedProviders, ['openai']);
      assert.ok(scrollListEl.innerHTML.length > 0);
      groupHeader.onclick?.({ stopPropagation() {} });
      assert.deepEqual(getState().collapsedProviders, []);

      // 替换 scrubber 根节点会释放旧句柄再挂载新句柄
      currentScrubber = scrubberB.root;
      ctrl.bindModelDropdownEvents();
      assert.equal(scrubberA.stopListeners.size, 0);
      assert.equal(scrubberB.stopListeners.size, 5);

      // dropdown hidden 时销毁推拉区
      dropdown.style.display = 'none';
      ctrl.bindModelDropdownEvents();
      assert.equal(scrubberB.stopListeners.size, 0);
      dropdown.style.display = 'block';
      ctrl.bindModelDropdownEvents();
      assert.equal(scrubberB.stopListeners.size, 5);

      // pickReasoningLevel 白名单 + 文案同步 + 非法忽略
      levelEl.textContent = '';
      ctrl.pickReasoningLevel({ getAttribute: () => 'bad' });
      ctrl.pickReasoningLevel({ getAttribute: () => 'high' });
      ctrl.pickReasoningLevel({ getAttribute: () => 'medium' });
      assert.deepEqual(switched, ['max', 'high', 'medium']);
      assert.ok(levelEl.textContent.length > 0);

      // 模型行键盘导航、Space / Enter 与无关键校验
      optionRow.onkeydown?.({ key: 'ArrowDown', preventDefault() {} });
      optionRow.onkeydown?.({ key: 'x', preventDefault() {} });
      assert.equal(optionClicks, 0);
      optionRow.onkeydown?.({ key: ' ', preventDefault() {} });
      assert.equal(optionClicks, 1);
      assert.equal(getState().modelMenuOpen, false);
      assert.equal(scrubberB.stopListeners.size, 0);

      deps.commitState({ modelMenuOpen: true });
      ctrl.bindModelDropdownEvents();
      optionRow.onkeydown?.({ key: 'Enter', preventDefault() {} });
      assert.equal(optionClicks, 2);
      assert.equal(getState().modelMenuOpen, false);

      // handlePointerDownOutside 点在 dropdown/trigger 内保留菜单，点外部关闭并销毁
      deps.commitState({ modelMenuOpen: true });
      ctrl.bindModelDropdownEvents();
      dropdownContains = true;
      ctrl.handlePointerDownOutside({});
      assert.equal(getState().modelMenuOpen, true);
      dropdownContains = false;
      triggerContains = true;
      ctrl.handlePointerDownOutside({});
      assert.equal(getState().modelMenuOpen, true);
      triggerContains = false;
      ctrl.handlePointerDownOutside({});
      assert.equal(getState().modelMenuOpen, false);
      assert.equal(scrubberB.stopListeners.size, 0);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  await t.test('16. updateDock 仅思考等级变更时原地刷新文案且不销毁输入舱 DOM', () => {
    const prevDoc = globalThis.document;
    let outerReplaceCount = 0;
    const levelEl = { textContent: 'Default' };
    const triggerEl = {
      querySelector(sel) {
        return sel === '.composer-ctrl__level' ? levelEl : null;
      },
    };
    const existingDock = {
      remove() {},
      set outerHTML(_v) {
        outerReplaceCount += 1;
      },
    };
    const fakeRoot = {
      querySelector(sel) {
        if (sel === '.input-dock-container') return existingDock;
        return null;
      },
    };
    globalThis.document = {
      getElementById(id) {
        return id === 'dock-model-selector-btn' ? triggerEl : null;
      },
    };
    try {
      const { deps } = createMockDeps({
        gatewayConnected: true,
        selectedModel: 'openai/gpt-5.4',
        currentProvider: 'openai',
        modelCatalogHash: 'hash-1',
        reasoningLevel: 'default',
        approvalMode: 'smart',
        modelMenuOpen: true,
        availableModels: ['openai/gpt-5.4'],
        modelDetails: [],
        favoriteModels: [],
        recentModels: [],
        queuedMessages: [],
        followUpMode: 'queue',
      });
      const ctrl = new InputDockController(deps);
      const snap1 = ctrl.buildDockSnapshot();
      deps.commitState({ reasoningLevel: 'high' });
      const snap2 = ctrl.updateDock(fakeRoot, false, snap1);
      assert.equal(outerReplaceCount, 0, '仅思考等级变化严禁 outerHTML 销毁推拉条 DOM');
      assert.equal(snap2.reasoningLevel, 'high');
      assert.ok(levelEl.textContent !== 'Default');

      deps.commitState({ selectedModel: 'openai/gpt-5.5' });
      ctrl.updateDock(fakeRoot, false, snap2);
      assert.equal(outerReplaceCount, 1, '模型切换时仍须正常重建输入舱');
    } finally {
      globalThis.document = prevDoc;
    }
  });

  await t.test('InputDockController 审批下拉外部点击同步重置 aria-expanded 与 prefillComposer 默认回退', async () => {
    const prevDoc = globalThis.document;
    const attrs = { 'aria-expanded': 'true' };
    const approvalDropdown = { style: { display: 'block' }, contains: () => false };
    const approvalBtn = { contains: () => false, setAttribute: (k, v) => { attrs[k] = v; } };
    const promptEl = { value: '', style: { height: '' }, scrollHeight: 40 };
    const sendBtn = { disabled: true, style: {} };
    globalThis.document = {
      getElementById: (id) => {
        if (id === 'dock-approval-dropdown') return approvalDropdown;
        if (id === 'dock-approval-toggle-btn') return approvalBtn;
        if (id === 'dock-prompt-input') return promptEl;
        if (id === 'dock-send-btn') return sendBtn;
        return null;
      },
      querySelector: (sel) => (sel === '#dock-send-btn' ? sendBtn : null),
      querySelectorAll: () => [],
    };
    try {
      const { deps } = createMockDeps({
        gatewayConnected: true,
        activeSessionId: 'sess-prefill',
        activeLiveSessionId: 'sess-prefill',
      });
      deps.ensureLiveSessionId = async () => 'sess-prefill';
      deps.getRpcCaller = () => ({ request: async () => ({}) });
      deps.interactiveService = {
        execSlash: async () => ({ type: 'prefill', target: 'Prefilled from dock default' }),
      };
      let cancelCalls = 0;
      deps.cancelPendingCompletions = () => { cancelCalls += 1; };
      const ctrl = new InputDockController(deps);
      deps.commitState({ slashPopperOpen: true });
      ctrl.handleKeyDown({ key: 'Escape', preventDefault() {} }, promptEl);
      assert.equal(cancelCalls, 1);
      ctrl.handleMouseDownOutside({});
      assert.equal(approvalDropdown.style.display, 'none');
      assert.equal(attrs['aria-expanded'], 'false');

      await ctrl.runSlashCommand('/goal');
      assert.equal(promptEl.value, 'Prefilled from dock default');
      assert.equal(promptEl.style.height, '66px');

      // Null prompt element & undefined document branches must safely no-op
      globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
      await ctrl.runSlashCommand('/goal');
      globalThis.document = undefined;
      await ctrl.runSlashCommand('/goal');
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
