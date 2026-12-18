/**
 * TurnExecutionService 核心路由、群聊、在场提示、定时通知与附件分发单测
 * (packages/desktop/__tests__/unit/turnExecutionService.core.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnExecutionService } from '../../dist/renderer/services/turnExecutionService.mjs';
import { advanceTimers, createMockTurnDeps } from './helpers/turnExecutionHarness.mjs';

test('D5: turnExecutionService - armPresenceTerminal 与 clearPresenceTerminal 生命周期', () => {
  const { deps, state } = createMockTurnDeps();
  const service = createTurnExecutionService(deps);

  service.armPresenceTerminal({ kind: 'interrupted' });
  assert.equal(state.presenceTerminal?.kind, 'interrupted');

  service.clearPresenceTerminal();
  assert.equal(state.presenceTerminal, undefined);

  service.setTimedDockNotice('通知测试', 0);
  assert.equal(state.dockNotice, '通知测试');
});

test('D5: turnExecutionService - routeSend 分流裁决与 BTW 旁路调用', async () => {
  const { deps, state } = createMockTurnDeps({
    state: {
      activeFocus: { type: 'bot', botName: 'default' },
    },
  });
  const service = createTurnExecutionService(deps);

  // Bot 工位中的 @ 提及分流为 BTW 外援胶囊
  await service.routeSend('@Default Bot 帮我看一眼');
  assert.equal(state.sideAgentCapsules.length, 1);
  assert.equal(state.sideAgentCapsules[0].id, 'task-btw-1');
  assert.equal(state.sideAgentCapsules[0].status, 'pending');

  for (const c of state.sideAgentCapsules) {
    if (c.hintTimer) clearTimeout(c.hintTimer);
    if (c.expireTimer) clearTimeout(c.expireTimer);
  }
});

test('D5: turnExecutionService - sendGroupMessage 严格走 groups.send', async () => {
  const { deps, state, groupRoomStore } = createMockTurnDeps({
    state: {
      activeFocus: { type: 'group', roomId: 'room-1' },
    },
  });
  const service = createTurnExecutionService(deps);

  await service.sendGroupMessage('room-1', '各位 Agent 好');

  assert.equal(groupRoomStore.sent.length, 1);
  assert.equal(groupRoomStore.sent[0].roomId, 'room-1');
  assert.equal(groupRoomStore.sent[0].text, '各位 Agent 好');
  const targetRoom = state.groupRooms.find((r) => r.roomId === 'room-1');
  assert.equal(targetRoom.lastMessage, '各位 Agent 好');

  service.getGroupPollerManager().stopAll();
});

test('D5: turnExecutionService - routeSend 群聊模式零逃逸：严格走 sendGroupMessage，绝不调用 prompt.submit 或新建会话', async () => {
  let promptSubmitCalled = false;
  let createSessionCalled = false;
  const { deps, state, groupRoomStore, interactiveService } = createMockTurnDeps({
    state: {
      activeFocus: { type: 'group', roomId: 'room-alpha' },
      activeSessionId: '',
      activeLiveSessionId: '',
    },
  });
  interactiveService.submitPrompt = async () => { promptSubmitCalled = true; };
  deps.createNewSession = async () => { createSessionCalled = true; };

  const service = createTurnExecutionService(deps);
  await service.routeSend('群聊研讨测试发言');

  assert.equal(groupRoomStore.sent.length, 1);
  assert.equal(groupRoomStore.sent[0].roomId, 'room-alpha');
  assert.equal(groupRoomStore.sent[0].text, '群聊研讨测试发言');
  assert.equal(promptSubmitCalled, false, '群聊消息严禁逃逸至 prompt.submit');
  assert.equal(createSessionCalled, false, '群聊消息严禁触发 createNewSession');
  assert.equal(state.activeSessionId, '', '群聊发送后 activeSessionId 必须保持为空');

  service.getGroupPollerManager().stopAll();
});

test('D5: turnExecutionService - routeSend 群聊斜杠命令必须交给 runSlashCommand 拦截，绝不透传 groups.send', async () => {
  const slashRan = [];
  const { deps, groupRoomStore } = createMockTurnDeps({
    state: {
      activeFocus: { type: 'group', roomId: 'room-slash' },
      activeSessionId: '',
    },
  });
  deps.runSlashCommand = async (cmd) => {
    slashRan.push(cmd);
  };
  const service = createTurnExecutionService(deps);
  await service.routeSend('/compress');
  await service.routeSend('/compress @Default Bot');
  assert.deepEqual(slashRan, ['/compress', '/compress @Default Bot']);
  assert.equal(groupRoomStore.sent.length, 0, '群聊中的斜杠命令（含混合 @成员）严禁走 groups.send');
  service.getGroupPollerManager().stopAll();
});

test('D5: turnExecutionService - routeSend 群聊焦点丢失显式失败，绝不回退至普通单聊', async () => {
  let promptSubmitCalled = false;
  let createSessionCalled = false;
  const { deps, state, interactiveService } = createMockTurnDeps({
    state: {
      activeFocus: { type: 'group', roomId: '' }, // 群聊焦点但 roomId 丢失/异常
      activeSessionId: '',
    },
  });
  interactiveService.submitPrompt = async () => { promptSubmitCalled = true; };
  deps.createNewSession = async () => { createSessionCalled = true; };

  const service = createTurnExecutionService(deps);
  await service.routeSend('异常群聊文本');

  assert.equal(promptSubmitCalled, false, '焦点失配时严禁逃逸至 prompt.submit');
  assert.equal(createSessionCalled, false, '焦点失配时严禁创建新单聊会话');
  assert.equal(state.dockNotice.includes('group.sendFailed'), true, '必须显式提示群聊发送失败通知');
});

test('D5: turnExecutionService - syncGroupRoomLogsToState 解析群聊用户附件清单且跳过 Assistant 文本', () => {
  const { deps, state } = createMockTurnDeps({
    state: {
      activeFocus: { type: 'group', roomId: 'room-1' },
      messages: [],
    },
  });
  const service = createTurnExecutionService(deps);

  service.syncGroupRoomLogsToState('room-1', [
    {
      messageId: 'gm-1',
      actorKind: 'user',
      senderProfile: 'user',
      text: '[附件列表]\n- Image 1: arch.png\n\n请评审架构图',
      timestamp: 1700000000000,
    },
    {
      messageId: 'gm-2',
      actorKind: 'user',
      senderProfile: 'user',
      text: '纯文字消息',
      timestamp: 1700000001000,
    },
    {
      messageId: 'gm-3',
      actorKind: 'agent',
      senderProfile: 'arch-bot',
      text: '[附件列表]\n- note.md\n\n已收到',
      timestamp: 1700000002000,
    },
  ]);

  assert.equal(state.messages.length, 3);
  assert.equal(state.messages[0].role, 'user');
  assert.equal(state.messages[0].content, '请评审架构图');
  assert.equal(state.messages[0].attachments?.length, 1);
  assert.equal(state.messages[0].attachments?.[0]?.name, 'arch.png');

  assert.equal(state.messages[1].role, 'user');
  assert.equal(state.messages[1].content, '纯文字消息');
  assert.equal(state.messages[1].attachments, undefined);

  assert.equal(state.messages[2].role, 'assistant');
  assert.equal(state.messages[2].content, '[附件列表]\n- note.md\n\n已收到');
  assert.equal(state.messages[2].attachments, undefined);

  // 非聚焦群聊日志不得覆写当前消息流
  service.syncGroupRoomLogsToState('room-other', [{ text: 'ignored' }]);
  assert.equal(state.messages.length, 3);
});

test('D5: turnExecutionService - setTimedDockNotice 定时自动消失、覆盖取消与 durationMs=0 守卫', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
  try {
    const { deps, state, rendered } = createMockTurnDeps();
    const service = createTurnExecutionService(deps);

    service.setTimedDockNotice('first-notice', 25);
    assert.equal(state.dockNotice, 'first-notice');
    assert.equal(rendered.length, 1);

    // 二次调用替换旧定时，并改写为 40ms
    service.setTimedDockNotice('second-notice', 40);
    await advanceTimers(t, 25);
    assert.equal(state.dockNotice, 'second-notice', '旧定时器必须已被清除，不得误清 second-notice');

    await advanceTimers(t, 14);
    assert.equal(state.dockNotice, 'second-notice', '39ms 时 40ms 定时器不得提前触发');

    await advanceTimers(t, 1);
    assert.equal(state.dockNotice, '', '到期后必须清空 dockNotice');
    assert.ok(rendered.length >= 3, '到期清空后必须触发 render()');

    // 若定时期间外部改写了 dockNotice，旧定时触发时不得误清
    const rendersBefore = rendered.length;
    service.setTimedDockNotice('temp-a', 20);
    state.dockNotice = 'external-override';
    await advanceTimers(t, 20);
    assert.equal(state.dockNotice, 'external-override', '已被外部覆写的 dockNotice 不得被旧定时器清空');
    assert.equal(rendered.length, rendersBefore + 1);

    // 空文案与 durationMs === 0 不排定时
    service.setTimedDockNotice('', 20);
    service.setTimedDockNotice('sticky', 0);
    await advanceTimers(t, 20);
    assert.equal(state.dockNotice, 'sticky');
  } finally {
    t.mock.timers.reset();
  }
});

test('纯附件发送、普通文件 file.attach 上传、Fail-Fast 中止恢复及群聊附件送达', async () => {
  let rejectAttach = false;
  const { deps, state, rpcCalls } = createMockTurnDeps({
    gatewayClient: {
      call: async (method, params) => {
        rpcCalls.push({ method, params });
        if (rejectAttach && (method === 'image.attach_bytes' || method === 'file.attach')) {
          throw new Error(`${method} rejected`);
        }
        if (method === 'file.attach') {
          return {
            attached: true,
            name: params.name,
            path: `/opt/data/attachments/${params.name}`,
            ref_path: `attachments/${params.name}`,
            ref_text: `@file:attachments/${params.name}`,
            uploaded: true,
          };
        }
        if (method === 'image.attach_bytes') {
          return { attached: true, name: params.filename };
        }
        if (method === 'prompt.submit') {
          return { status: 'streaming', user_row_id: 99 };
        }
        return {};
      },
    },
    state: {
      activeFocus: { type: 'bot', botName: 'default' },
      attachments: [],
    },
  });
  const service = createTurnExecutionService(deps);

  // 0. 空文本且无附件直接返回不入队也不报错
  state.attachments = [];
  await service.sendMessage('   ');
  assert.equal(rpcCalls.length, 0);

  // 0b. 附件上传失败必须 Fail-Fast：写日志与 dockNotice、回填 attachments、绝不发出假清单 prompt.submit
  const warns = [];
  deps.logStream = { info() {}, warn(msg, meta) { warns.push({ msg, meta }); } };
  rejectAttach = true;
  state.attachments = [
    { id: 'log-img', name: 'log.png', type: 'image', previewUrl: 'data:image/png;base64,QQ', sizeBytes: 10 },
    { id: 'log-doc', name: 'log.txt', type: 'file', contentBase64: 'QQ', sizeBytes: 10 },
  ];
  await service.sendMessage('with log');
  assert.equal(rpcCalls.some((c) => c.method === 'prompt.submit'), false, '附件上传失败绝不能继续发送 prompt.submit');
  assert.equal(state.attachments.length, 2, '聚焦态且未改动草稿时必须恢复原附件供重试');
  assert.equal(state.presenceTerminal?.kind, 'failed');
  assert.ok(warns.some((w) => w.msg === 'attachment upload failed'));

  // 1. 多附件（图片 + Markdown + PDF + filePath 文件）串行上传成功并把 ref_text 注入 prompt.submit
  rejectAttach = false;
  deps.logStream = undefined;
  rpcCalls.length = 0;
  state.isStreaming = false;
  state.messages = [];
  state.attachments = [
    {
      id: 'att-img',
      name: 'shot.png',
      type: 'image',
      previewUrl: 'data:image/png;base64,QUJD',
      sizeBytes: 120,
    },
    {
      id: 'att-doc',
      name: 'spec.md',
      type: 'file',
      contentBase64: 'IyBTcGVj',
      sizeBytes: 64,
    },
    {
      id: 'att-pdf',
      name: 'report.pdf',
      type: 'pdf',
      contentBase64: 'data:application/pdf;base64,JVBERg==',
      sizeBytes: 256,
    },
    {
      id: 'att-path',
      name: 'disk.bin',
      type: 'file',
      filePath: '/tmp/disk.bin',
      sizeBytes: 1024,
    },
  ];
  await service.sendMessage('   ');
  assert.equal(state.attachments.length, 0);
  const pushedUser = state.messages.find((m) => m.role === 'user' && m.attachments?.length === 4);
  assert.ok(pushedUser, '纯附件发送必须保留 userMsg.attachments');
  assert.equal(pushedUser.content, '');
  assert.equal(state.sessions[0].preview, 'shot.png, spec.md, report.pdf, disk.bin');
  const imgCall = rpcCalls.find((c) => c.method === 'image.attach_bytes');
  assert.equal(imgCall?.params.filename, 'shot.png');
  assert.equal(imgCall?.params.profile, 'default');
  const fileCalls = rpcCalls.filter((c) => c.method === 'file.attach');
  assert.equal(fileCalls.length, 3);
  assert.equal(fileCalls[0].params.data_url, 'data:application/octet-stream;base64,IyBTcGVj');
  assert.equal(fileCalls[1].params.data_url, 'data:application/pdf;base64,JVBERg==');
  assert.equal(fileCalls[2].params.path, '/tmp/disk.bin');
  const submitText = rpcCalls.find((c) => c.method === 'prompt.submit')?.params.text || '';
  assert.ok(submitText.includes('- Image 1: shot.png'), '发送网关的正文必须含标准附件清单');
  assert.ok(submitText.includes('- Doc 1: spec.md | @file:attachments/spec.md'));
  assert.ok(submitText.includes('- Doc 2: report.pdf | @file:attachments/report.pdf'));
  assert.ok(submitText.includes('- Doc 3: disk.bin | @file:attachments/disk.bin'));

  // 2. 群聊模式：纯附件送达 + 空发送阻断 + 文本+附件混合送达
  state.isStreaming = false;
  state.activeFocus = { type: 'group', roomId: 'room-1' };
  state.attachments = [];
  await service.sendGroupMessage('room-1', '   ');

  state.attachments = [
    { id: 'grp-att-1', name: 'diagram.png', type: 'image', previewUrl: 'data:image/png;base64,XYZ', sizeBytes: 42 },
  ];
  await service.sendMessage('   ');
  const grpAttachMsg = state.messages[state.messages.length - 1];
  assert.equal(grpAttachMsg.role, 'user');
  assert.equal(grpAttachMsg.content, '');
  assert.equal(grpAttachMsg.attachments?.[0]?.name, 'diagram.png');
  assert.equal(state.groupRooms[0].lastMessage, 'diagram.png');

  state.attachments = [];
  await service.sendGroupMessage('room-1', 'hello group');
  const grpTextMsg = state.messages[state.messages.length - 1];
  assert.equal(grpTextMsg.role, 'user');
  assert.equal(grpTextMsg.content, 'hello group');
  assert.equal(grpTextMsg.attachments, undefined);
  assert.equal(state.groupRooms[0].lastMessage, 'hello group');
  service.getGroupPollerManager().stopAll();
});

test('turnExecutionService: uploadOutcome aborted / ctx 切换隔离与可选 logStream.warn 守卫', async () => {
  // 1. deps.logStream = {}（无 .warn 方法）遇到附件上传失败时不得抛 TypeError
  {
    const { deps, state } = createMockTurnDeps({
      state: {
        activeSessionId: 'sess-warn-opt',
        attachments: [{ id: 'a-warn', name: 'warn.bin', type: 'file', contentBase64: 'QQ==' }],
      },
      gatewayClient: { call: async () => ({ attached: false }) },
    });
    deps.logStream = {};
    await createTurnExecutionService(deps).sendMessage('missing logStream.warn');
    assert.equal(state.isStreaming, false);
    assert.equal(state.attachments.length, 1);
  }

  // 2. uploadOutcome.status === "aborted" 且 activeStreamingMessageId 未变、client 已恢复 -> 仍须中止，严禁续发 prompt.submit
  {
    let dropOnce = false;
    const rpcCalls = [];
    const client = {
      call: async (method) => {
        rpcCalls.push(method);
        if (method === 'file.attach') {
          dropOnce = true;
          return { attached: true };
        }
        return { status: 'streaming', user_row_id: 1 };
      },
    };
    const { deps, state } = createMockTurnDeps({
      state: {
        activeSessionId: 'sess-abort-only',
        attachments: [{ id: 'a-abt', name: 'abt.bin', type: 'file', contentBase64: 'QQ==' }],
      },
    });
    deps.getGatewayClient = () => {
      if (dropOnce) {
        dropOnce = false;
        return null;
      }
      return client;
    };
    await createTurnExecutionService(deps).sendMessage('aborted with same ctx');
    assert.equal(rpcCalls.includes('prompt.submit'), false, 'aborted 状态即使流式上下文与连接已恢复也不得续发 prompt.submit');
    assert.equal(state.isStreaming, false);
  }

  // 3. uploadOutcome.status === "ok"（无附件）但上传前后 activeStreamingMessageId 已被切走 -> 仍须中止，严禁续发 prompt.submit
  {
    const { deps, rpcCalls } = createMockTurnDeps({
      state: { activeSessionId: 'sess-ctx-only', attachments: [] },
    });
    const origRender = deps.render;
    let renderCalls = 0;
    deps.render = () => {
      renderCalls += 1;
      origRender();
      if (renderCalls === 1) {
        deps.setActiveStreamingContext({ activeStreamingMessageId: 'ast-swapped-mid-turn' });
      }
    };
    await createTurnExecutionService(deps).sendMessage('ctx swapped while upload ok');
    assert.equal(rpcCalls.some((c) => c.method === 'prompt.submit'), false, 'ctxAfterUpload 变更后即使 uploadOutcome=ok 也不得提交 prompt.submit');
  }
});
