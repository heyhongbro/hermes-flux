/**
 * 对话区 React 骨架测试（P1）
 *
 * 断言结构钩子与回合分组，不依赖真实浏览器；几何与滚动由 CDP 用例负责。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationStage, ConversationMessageFooter, TurnGroup, groupTurns } from '../dist/components-react/conversation/index.js';
import { flashCopyButtonSuccess } from '../dist/lib/messageCopyFeedback.js';
import { createHookDriver, findAll } from './helpers/reactHookDriver.mjs';

const base = {
  mode: 'scratchpad',
  connection: 'connected',
  messages: [],
  isStreaming: false,
};

test('空态：五个结构钩子齐全，渲染 conv-state', () => {
  const html = renderToStaticMarkup(React.createElement(ConversationStage, { snapshot: base }));
  for (const layer of ['stage', 'stream', 'canvas', 'scrim', 'top-scrim']) {
    assert.ok(html.includes(`data-conv-layer="${layer}"`), `缺少 data-conv-layer="${layer}"`);
  }
  assert.ok(html.includes('conv-state'), '空态必须渲染 conv-state');
  assert.ok(html.includes('conv-stream'), '必须使用 conv-stream');
  assert.ok(html.includes('conv-canvas'), '必须使用 conv-canvas');
});

test('消息流：用户与助手回合分开，连续同角色合并', () => {
  const snapshot = {
    ...base,
    messages: [
      { id: 'u1', role: 'user', content: '问题一' },
      { id: 'a1', role: 'assistant', content: '回答一' },
      { id: 'a2', role: 'assistant', content: '补充' },
      { id: 'u2', role: 'user', content: '问题二' },
    ],
  };
  const html = renderToStaticMarkup(React.createElement(ConversationStage, { snapshot }));
  assert.equal((html.match(/class="conv-turn"/g) || []).length, 3, '应为 3 个回合');
  assert.ok(html.includes('data-role="user"'), '必须渲染用户消息');
  assert.ok(html.includes('data-role="assistant"'), '必须渲染助手消息');
  assert.ok(html.includes('id="msg-content-a1"'), '助手正文必须保留增量锚点 ID');
});

test('群聊：不同 sender 的连续 assistant 必须断开回合', () => {
  const turns = groupTurns([
    { id: 'a1', role: 'assistant', content: 'A 说', sender: 'AgentA' },
    { id: 'a2', role: 'assistant', content: 'B 说', sender: 'AgentB' },
  ]);
  assert.equal(turns.length, 2, '不同 sender 必须分成两个回合');
});

test('连接中与未连接：不渲染消息，但保留舞台结构', () => {
  for (const connection of ['connecting', 'disconnected']) {
    const html = renderToStaticMarkup(
      React.createElement(ConversationStage, { snapshot: { ...base, connection } })
    );
    assert.ok(html.includes('data-conv-layer="stage"'), `${connection} 必须保留舞台`);
    assert.ok(!html.includes('conv-message'), `${connection} 不得渲染消息`);
  }
});

test('display_kind：hidden 行不上屏，也不产出空回合容器', () => {
  const snapshot = {
    ...base,
    messages: [
      { id: 'u1', role: 'user', content: '真实提问' },
      { id: 'h1', role: 'user', content: '[System: model changed]', displayKind: 'hidden' },
      { id: 'a1', role: 'assistant', content: '回答' },
    ],
  };
  const html = renderToStaticMarkup(React.createElement(ConversationStage, { snapshot }));
  assert.ok(!html.includes('data-msg-id="h1"'), 'hidden 行不得产出消息节点');
  assert.equal((html.match(/class="conv-turn"/g) || []).length, 2, 'hidden 行不得制造空回合 div');
  assert.ok(html.includes('data-msg-id="u1"') && html.includes('data-msg-id="a1"'), '可见行必须保留');
});

test('display_kind：全 hidden 输入回落到空态，不产出任何回合', () => {
  const snapshot = {
    ...base,
    messages: [{ id: 'h1', role: 'user', content: '[System: x]', displayKind: 'hidden' }],
  };
  const html = renderToStaticMarkup(React.createElement(ConversationStage, { snapshot }));
  assert.equal((html.match(/class="conv-turn"/g) || []).length, 0, '全 hidden 不得渲染空回合');
  assert.ok(html.includes('conv-state'), '可见行为空时必须回落到空态提示，而不是一片空白');
});

test('display_kind：model_switch 画时间线标记，不画用户气泡', () => {
  const snapshot = {
    ...base,
    messages: [
      { id: 'u1', role: 'user', content: '提问' },
      { id: 'e1', role: 'user', content: '[System: model changed]', displayKind: 'model_switch' },
    ],
  };
  const html = renderToStaticMarkup(React.createElement(ConversationStage, { snapshot }));
  assert.ok(html.includes('data-event-kind="model_switch"'), '必须标记事件类型');
  assert.ok(html.includes('conv-event'), '必须使用时间线标记样式');
  assert.equal((html.match(/conv-message__bubble/g) || []).length, 1, '整个快照只该有 u1 一个用户气泡，事件行不得再产一个');
  assert.ok(!html.includes('id="msg-content-e1"'), '事件行不得使用助手正文锚点');
});

test('display_kind：steer 仍画用户气泡且展示原话与 Steer 微标签', () => {
  const snapshot = {
    ...base,
    messages: [
      { id: 'u-normal', role: 'user', content: '普通提问', displayKind: 'user' },
      { id: 's1', role: 'user', content: '用户自己的话', displayKind: 'steer' },
    ],
  };
  const html = renderToStaticMarkup(React.createElement(ConversationStage, { snapshot }));
  assert.ok(html.includes('用户自己的话'), 'steer 必须展示用户原话');
  assert.ok(html.includes('conv-message--user'), 'steer 仍是用户气泡');
  assert.ok(html.includes('data-testid="msg-steer-badge"'), 'steer 必须渲染 Steer 微标签');
  assert.ok(html.includes('conv-steer-badge'), 'steer 微标签必须带样式类');
  assert.ok(html.includes('>Steer<'), 'steer 微标签必须展示 Steer 文案');
  assert.equal((html.match(/data-testid="msg-steer-badge"/g) || []).length, 1, '普通 user 消息不得渲染 Steer 微标签');
});

test('display_kind：时间线文案按 displayMetadata 分派', async (t) => {
  const renderEvent = (message) =>
    renderToStaticMarkup(
      React.createElement(ConversationStage, {
        snapshot: { ...base, messages: [{ id: 'e1', role: 'user', content: 'raw detail', ...message }] },
      })
    );

  await t.test('async_delegation_complete 带 task_count 显示计数', () => {
    const html = renderEvent({ displayKind: 'async_delegation_complete', displayMetadata: { task_count: 3 } });
    assert.ok(/3/.test(html), 'task_count 必须进入文案');
    assert.ok(!html.includes('{count}'), '占位符必须被插值替换');
  });

  await t.test('async_delegation_complete 无 task_count 退化为不带计数', () => {
    const html = renderEvent({ displayKind: 'async_delegation_complete' });
    const label = html.match(/conv-event__label">([^<]*)</)?.[1] ?? '';
    assert.ok(!/\d/.test(label), `缺计数时文案不得出现数字，实际是「${label}」`);
    assert.ok(html.includes('conv-event'), '仍应渲染时间线标记');
  });

  await t.test('task_count 非数字时不得渲染成 NaN', () => {
    const html = renderEvent({ displayKind: 'async_delegation_complete', displayMetadata: { task_count: 'many' } });
    assert.ok(!html.includes('NaN'), '非数字计数必须按缺失处理');
  });

  await t.test('process_complete 标签走 i18n，英文 display_text 只进详情', () => {
    const html = renderEvent({
      displayKind: 'process_complete',
      displayMetadata: { display_text: 'Background Process Finished: python3 x.py' },
    });
    assert.ok(html.includes('conv-event__label'), '必须有标签节点');
    assert.ok(!html.includes('Background Process Finished'), '中文界面不得直接显示网关英文标签');
  });

  await t.test('auto_continue 与 internal_notification 各有专属文案', () => {
    const auto = renderEvent({ displayKind: 'auto_continue' });
    const notice = renderEvent({ displayKind: 'internal_notification' });
    assert.ok(auto.includes('conv-event'), 'auto_continue 必须渲染时间线标记');
    assert.ok(notice.includes('conv-event'), 'internal_notification 必须渲染时间线标记');
    const autoLabel = auto.match(/conv-event__label">([^<]*)</)?.[1] ?? '';
    const noticeLabel = notice.match(/conv-event__label">([^<]*)</)?.[1] ?? '';
    assert.notEqual(autoLabel, noticeLabel, '两种事件不得共用同一文案');
  });

  await t.test('有正文时提供详情展开入口', () => {
    const html = renderEvent({ displayKind: 'process_complete' });
    assert.ok(html.includes('conv-annot-toggle'), '有原始内容时必须可展开');
    assert.ok(html.includes('role="button"'), '展开入口必须是可聚焦按钮语义');
  });

  await t.test('无正文时不渲染空的展开入口', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConversationStage, {
        snapshot: {
          ...base,
          messages: [{ id: 'e1', role: 'user', content: '', displayKind: 'model_switch' }],
        },
      })
    );
    assert.ok(!html.includes('conv-annot-toggle'), '没有详情就不该给空展开按钮');
  });
});

test('TurnGroup: toolCalls MEDIA 交付提取、readOnly/user 门控、knownFiles 合并与 memo 比较', () => {
  // 1. 首条消息普通文本 + 第二条含 toolCalls.output MEDIA:，knownFiles 未传 -> 仍触发合并渲染交付槽位
  const toolHtml = renderToStaticMarkup(
    React.createElement(TurnGroup, {
      mode: 'scratchpad',
      connection: 'connected',
      isLastTurn: true,
      isStreaming: false,
      knownFiles: undefined,
      messages: [
        {
          id: 'tg-plain-0',
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tc0', name: 'read', status: 'completed', output: 'plain text only' }],
        },
        {
          id: 'tg-tool-1',
          role: 'assistant',
          content: 'done /out/shot.png',
          toolCalls: [
            { id: 'tc1', name: 'stat', status: 'completed', output: 123 },
            { id: 'tc2', name: 'bash', status: 'completed', output: 'MEDIA:/out/shot.png' },
          ],
        },
      ],
    }),
  );
  assert.ok(toolHtml.includes('data-testid="turn-deliverables"'));
  assert.ok(toolHtml.includes('data-preview-file="/out/shot.png"'));

  // 2. readOnly=true 与 role='user' 含 MEDIA: 不得渲染隐式交付槽位
  const roHtml = renderToStaticMarkup(
    React.createElement(TurnGroup, {
      mode: 'scratchpad',
      connection: 'connected',
      isLastTurn: true,
      isStreaming: false,
      readOnly: true,
      messages: [{ id: 'tg-ro', role: 'assistant', content: 'MEDIA:/out/secret.png' }],
    }),
  );
  assert.equal(roHtml.includes('data-testid="turn-deliverables"'), false);
  const userHtml = renderToStaticMarkup(
    React.createElement(TurnGroup, {
      mode: 'scratchpad',
      connection: 'connected',
      isLastTurn: true,
      isStreaming: false,
      messages: [{ id: 'tg-u', role: 'user', content: 'MEDIA:/out/u.png' }],
    }),
  );
  assert.equal(userHtml.includes('data-testid="turn-deliverables"'), false);

  // 3. 已有 knownFiles + 新增 deliverableFiles 自动去重合并，正文两个文件都能点开
  const mergedHtml = renderToStaticMarkup(
    React.createElement(TurnGroup, {
      mode: 'scratchpad',
      connection: 'connected',
      isLastTurn: true,
      isStreaming: false,
      knownFiles: ['src/existing.ts'],
      messages: [
        {
          id: 'tg-merge',
          role: 'assistant',
          content: 'See src/existing.ts and MEDIA:/out/new.md',
        },
      ],
    }),
  );
  assert.ok(mergedHtml.includes('data-preview-file="src/existing.ts"'));
  assert.ok(mergedHtml.includes('data-testid="turn-deliverables"'));

  // 4. TurnGroup.compare 对 onDownloadDeliverables / onShareDeliverables 引用敏感
  const msgs = [{ id: 'm1', role: 'assistant', content: 'hi' }];
  const fn1 = () => {};
  const fn2 = () => {};
  const propsBase = {
    mode: 'scratchpad',
    connection: 'connected',
    isLastTurn: true,
    isStreaming: false,
    messages: msgs,
    onDownloadDeliverables: fn1,
    onShareDeliverables: fn1,
  };
  assert.equal(TurnGroup.compare(propsBase, { ...propsBase }), true);
  assert.equal(TurnGroup.compare(propsBase, { ...propsBase, onOpenMediaLightbox: fn2 }), false);
  assert.equal(TurnGroup.compare(propsBase, { ...propsBase, onDownloadMediaItem: fn2 }), false);
  assert.equal(TurnGroup.compare(propsBase, { ...propsBase, onDownloadDeliverables: fn2 }), false);
  assert.equal(TurnGroup.compare(propsBase, { ...propsBase, onShareDeliverables: fn2 }), false);
});

function createMockCopyBtn(initialHtml = '<svg class="copy"></svg>', initialTooltip = '复制') {
  const attrs = new Map();
  if (initialTooltip !== null) {
    attrs.set('data-tooltip', initialTooltip);
  }
  return {
    innerHTML: initialHtml,
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    attrs,
  };
}

test('flashCopyButtonSuccess: 原地切换绿色对号并在 1.5s 后恢复，期间隐藏 tooltip 且支持连点去抖', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const btn = createMockCopyBtn('<svg class="orig"></svg>', '复制');
    flashCopyButtonSuccess(btn, 1500);
    assert.equal(btn.getAttribute('data-copied'), 'true');
    assert.equal(btn.getAttribute('data-tooltip'), null, '已复制状态不得弹出 data-tooltip 提示框');
    assert.ok(btn.innerHTML.includes('lucide-check'));

    // 700ms 时再次连点：不得把对号当原图标，且重新计时
    t.mock.timers.tick(700);
    flashCopyButtonSuccess(btn, 1500);
    t.mock.timers.tick(900);
    assert.equal(btn.getAttribute('data-copied'), 'true', '重置后定时器尚未到期，仍应保持对号');

    t.mock.timers.tick(600);
    assert.equal(btn.getAttribute('data-copied'), null);
    assert.equal(btn.getAttribute('data-tooltip'), '复制');
    assert.equal(btn.innerHTML, '<svg class="orig"></svg>');

    // 无初始 data-tooltip 时：到期后仍不生成 data-tooltip
    const bareBtn = createMockCopyBtn('<svg class="bare"></svg>', null);
    flashCopyButtonSuccess(bareBtn, 1500);
    assert.equal(bareBtn.getAttribute('data-tooltip'), null);
    t.mock.timers.tick(1500);
    assert.equal(bareBtn.getAttribute('data-tooltip'), null);
    assert.equal(bareBtn.innerHTML, '<svg class="bare"></svg>');
  } finally {
    t.mock.timers.reset();
  }
});

test('ConversationMessageFooter: onCopyMessage 直连回调触发原地绿色对号（同步/异步与失败分支）', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const driver = createHookDriver();

    // 1) compactActions=true + 异步返回 true
    let asyncResolve;
    const asyncMount = driver.mount(() =>
      React.createElement(ConversationMessageFooter, {
        message: { id: 'm-async', role: 'user', content: 'hello' },
        mode: 'scratchpad',
        role: 'user',
        compactActions: true,
        onCopyMessage: () =>
          new Promise((resolve) => {
            asyncResolve = resolve;
          }),
      }),
    );
    const compactCopyBtn = findAll(
      asyncMount.tree,
      (el) => el.type === 'button' && el.props['data-action'] === 'copy-msg',
    )[0];
    const domBtn1 = createMockCopyBtn('<svg class="copy"></svg>', '复制');
    compactCopyBtn.props.onClick({ currentTarget: domBtn1 });
    assert.equal(domBtn1.getAttribute('data-copied'), null, '异步尚未 resolve 前不切换');
    asyncResolve(true);
    await Promise.resolve();
    assert.equal(domBtn1.getAttribute('data-copied'), 'true');
    t.mock.timers.tick(1500);
    assert.equal(domBtn1.getAttribute('data-copied'), null);
    asyncMount.unmount();

    // 2) compactActions=false + 同步返回 false 不切对号，返回 undefined/true 切对号
    const syncFalseMount = driver.mount(() =>
      React.createElement(ConversationMessageFooter, {
        message: { id: 'm-sync', role: 'assistant', content: 'world' },
        mode: 'scratchpad',
        role: 'assistant',
        compactActions: false,
        onCopyMessage: () => false,
      }),
    );
    const desktopCopyBtn = findAll(
      syncFalseMount.tree,
      (el) => el.type === 'button' && el.props['data-action'] === 'copy-msg',
    )[0];
    const domBtn2 = createMockCopyBtn('<svg class="copy"></svg>', '复制');
    desktopCopyBtn.props.onClick({ currentTarget: domBtn2 });
    assert.equal(domBtn2.getAttribute('data-copied'), null);
    syncFalseMount.unmount();

    const syncOkMount = driver.mount(() =>
      React.createElement(ConversationMessageFooter, {
        message: { id: 'm-sync-ok', role: 'assistant', content: 'world' },
        mode: 'scratchpad',
        role: 'assistant',
        compactActions: false,
        onCopyMessage: () => {},
      }),
    );
    const desktopCopyBtnOk = findAll(
      syncOkMount.tree,
      (el) => el.type === 'button' && el.props['data-action'] === 'copy-msg',
    )[0];
    desktopCopyBtnOk.props.onClick({ currentTarget: domBtn2 });
    assert.equal(domBtn2.getAttribute('data-copied'), 'true');
    t.mock.timers.tick(1500);
    assert.equal(domBtn2.getAttribute('data-copied'), null);
    syncOkMount.unmount();

    // 3) 异步返回 false 不切对号
    const asyncFailMount = driver.mount(() =>
      React.createElement(ConversationMessageFooter, {
        message: { id: 'm-async-fail', role: 'user', content: 'fail' },
        mode: 'scratchpad',
        role: 'user',
        compactActions: true,
        onCopyMessage: async () => false,
      }),
    );
    const failCopyBtn = findAll(
      asyncFailMount.tree,
      (el) => el.type === 'button' && el.props['data-action'] === 'copy-msg',
    )[0];
    const domBtn3 = createMockCopyBtn('<svg class="copy"></svg>', '复制');
    failCopyBtn.props.onClick({ currentTarget: domBtn3 });
    await Promise.resolve();
    assert.equal(domBtn3.getAttribute('data-copied'), null);
    asyncFailMount.unmount();
  } finally {
    t.mock.timers.reset();
  }
});

