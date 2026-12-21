/**
 * 流式直写锚点契约（回归守卫）
 *
 * 【设计意图 (Why)】
 *   `tokenStreamWriter` 只 patch 已存在的 `#msg-content-*` 节点（无 render / mount 能力）。
 *   流式首帧的助手行必然「正文/思考/工具」全空，若此时整行或正文容器被 `return null`，
 *   锚点就永远不存在，后续每一帧直写都空转，直到回合结束 React 重渲染才整段一次性上屏。
 *   本套用例把这个契约钉死：**正在流式的末条助手行必须有锚点**，而历史空行必须继续无占位。
 *
 * 【约束与规则 (Rules)】
 *   1. 断言粒度只到「行级 data-msg-id」与「锚点级 id="msg-content-*"」；
 *      禁止用 `.conv-turn` 计数推断空行是否渲染——TurnGroup 无条件渲染回合外壳。
 *   2. 空锚点必须是 `display:none` 的隐形锚点，不能是可见空 div：
 *      可见空 div 会让 flex gap 多出一档间距，等于回潮 89ca860 消除空容器间距的原始意图。
 *   3. 非流式空行不得产出任何消息节点，守 b22147c。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationStage, ToolSection } from '../dist/components-react/conversation/index.js';

const base = { mode: 'scratchpad', connection: 'connected', messages: [], isStreaming: false };

function render(snapshot) {
  return renderToStaticMarkup(React.createElement(ConversationStage, { snapshot: { ...base, ...snapshot } }));
}

const user = (id = 'u1') => ({ id, role: 'user', content: '问题' });
const assistant = (id, extra = {}) => ({ id, role: 'assistant', content: '', thought: '', ...extra });

/** 截取某条消息行自身的 HTML 片段：从它的 data-msg-id 起，到下一个 data-msg-id 为止。 */
function sliceByMessageId(html, id) {
  const start = html.indexOf(`data-msg-id="${id}"`);
  if (start < 0) return '';
  const next = html.indexOf('data-msg-id="', start + 1);
  return next < 0 ? html.slice(start) : html.slice(start, next);
}

test('流式空助手行必须存在隐形直写锚点', () => {
  const html = render({ isStreaming: true, messages: [user(), assistant('ast-x')] });

  assert.ok(html.includes('data-msg-id="ast-x"'), '流式末条空助手行必须挂载——否则直写锚点无处可生');
  assert.match(
    html,
    /<div id="msg-content-ast-x"[^>]*style="display:none"/,
    '空正文锚点必须以 display:none 隐形存在，供 tokenStreamWriter 首帧翻牌成 flex',
  );
});

test('非流式空助手行不得产出占位（守 b22147c）', () => {
  const html = render({ isStreaming: false, messages: [user(), assistant('ast-x')] });

  assert.ok(!html.includes('data-msg-id="ast-x"'), '非流式的空助手行必须整行跳过，不得留下空白占位块');
  assert.ok(!html.includes('id="msg-content-ast-x"'), '非流式空行更不允许产出正文锚点');
});

test('流式 + 工具先行 + 空正文：锚点隐形存在且工具锚点不受影响', () => {
  const toolCalls = [{ id: 't1', name: 'read_file', status: 'running', args: '{}' }];
  const html = render({
    isStreaming: true,
    messages: [user(), assistant('ast-x', { toolCalls })],
  });

  assert.ok(html.includes('id="msg-tools-ast-x"'), '工具锚点必须保留（增量补丁通道依赖它）');
  assert.match(
    html,
    /<div id="msg-content-ast-x"[^>]*style="display:none"/,
    '工具型回合的中间态同样需要正文锚点，且必须隐形',
  );
});

test('同一回合多条空助手行：只有流式末行挂锚点', () => {
  const html = render({
    isStreaming: true,
    messages: [user(), assistant('a1'), assistant('a2'), assistant('a3')],
  });

  assert.ok(html.includes('data-msg-id="a3"'), '末行必须挂载');
  assert.match(html, /<div id="msg-content-a3"[^>]*style="display:none"/, '末行必须有隐形锚点');
  assert.ok(!html.includes('id="msg-content-a1"'), '非末行空行不得挂锚点');
  assert.ok(!html.includes('id="msg-content-a2"'), '非末行空行不得挂锚点');
});

test('流式态工具不聚合：各行的工具留在各自 #msg-tools-*（守 TurnGroup 的 isStreaming 短路）', () => {
  const html = render({
    isStreaming: true,
    messages: [
      user(),
      assistant('a1', { content: '先', toolCalls: [{ id: 't1', name: 'read_file', status: 'completed', args: '{}' }] }),
      assistant('a2', { content: '后', toolCalls: [{ id: 't2', name: 'write_file', status: 'completed', args: '{}' }] }),
    ],
  });

  const firstRow = sliceByMessageId(html, 'a1');
  const secondRow = sliceByMessageId(html, 'a2');
  assert.ok(firstRow.includes('id="msg-tools-a1"'), 'a1 必须保留自己的工具锚点');
  assert.ok(secondRow.includes('id="msg-tools-a2"'), 'a2 必须保留自己的工具锚点');
  assert.ok(!firstRow.includes('write_file'), 'a1 不得持有 a2 的工具（一旦聚合，直写锚点会整体错位）');
});

test('ToolSection 流式→收口原子 key 交接：流式态空壳让权给 toolPatchQueue，收口态换 key 挂载唯一 ToolBlocks', () => {
  const tools = [
    { id: 't1', name: 'read_file', status: 'completed', args: '{"path":"a.ts"}', output: 'ok' },
    { id: 't2', name: 'write_file', status: 'completed', args: '{"path":"b.ts"}', output: 'ok' },
  ];

  // 1. 直接验证 React Element key 切换与子节点所有权隔离
  const streamingEl = ToolSection({ messageId: 'ast-swap', tools, isStreaming: true });
  const settledEl = ToolSection({ messageId: 'ast-swap', tools, isStreaming: false });
  assert.equal(streamingEl.key, 'streaming', '流式态外壳必须带 key="streaming"');
  assert.equal(settledEl.key, 'settled', '收口态外壳必须带 key="settled"');
  assert.notEqual(streamingEl.key, settledEl.key, 'key 变更才能保证 React 单次 commit 原子替换外壳，杜绝 toolsChildren=2');
  assert.equal(streamingEl.props.id, 'msg-tools-ast-swap');
  assert.equal(settledEl.props.id, 'msg-tools-ast-swap');
  assert.equal(streamingEl.props.children, undefined, '流式态必须零 React 子 fiber，把 DOM 所有权完整让给 toolPatchQueue');
  assert.ok(settledEl.props.children, '收口态必须挂载 ToolBlocks 子树');

  // 2. 端到端通过 ConversationStage 验证流式态空壳 → 收口态唯一工具包
  const streamingHtml = render({
    isStreaming: true,
    messages: [user(), assistant('ast-swap', { content: '正文', toolCalls: tools })],
  });
  assert.ok(
    streamingHtml.includes('<div class="conv-tools" id="msg-tools-ast-swap"></div>'),
    '流式末行在 ConversationStage 中必须产出空 #msg-tools-* 外壳',
  );

  const settledHtml = render({
    isStreaming: false,
    messages: [user(), assistant('ast-swap', { content: '正文', toolCalls: tools })],
  });
  assert.ok(settledHtml.includes('id="msg-tools-ast-swap"'), '收口态 #msg-tools-* 锚点必须仍在');
  // 【为什么不在静态标记里数工具包 (Why)】renderToStaticMarkup 无协调、无 toolPatchQueue，
  //   收口段 `.conv-package` 计数在任何实现下都恒为 1，属恒真断言（对删 key 无杀伤力）。
  //   真实 DOM 级唯一性（旧实现实测 2 个子节点）由
  //   packages/desktop/__tests__/cdp/stream-settle-cdp.test.mjs 在真实 Blink 中守护。
});

test('tool detail disclosure is keyed by call across live patches, regrouping and settlement', async () => {
  const tools = ['A','B'].map(id => ({ id, name: 'read_file', status: 'completed', args: '{}', output: 'ok' }));
  const html = renderToStaticMarkup(React.createElement(ToolSection, {messageId: 'turn', tools}));
  assert.match(html, /data-tool-id="package:A"/);
  assert.match(html, /data-tool-id="call:A"/);
  assert.match(html, /data-tool-id="call:B"/);
  const { snapshot, replaceToolMarkup } = await import('../dist/components-react/conversation/toolDisclosure.js');
  const detail = (toolId, open = false, status) => ({dataset: {toolId, status}, open, querySelector: () => next.find(d => d.open && d.dataset.toolId === 'call:B')});
  const slot = items => ({
    querySelectorAll: () => items,
    set innerHTML(value) { assert.equal(value, 'patch'); items = next; },
  });
  const live = slot([detail('call:B', true), detail('call:A')]);
  const next = [detail('package:A'), detail('group:A'), detail('call:A'), detail('call:B'), detail('call:C')];
  replaceToolMarkup(live, 'patch');
  assert.deepEqual(next.map(d => d.open), [true,true,false,true,false]);
  next[0].dataset.status = 'running';
  next[0].open = false;
  const restore = snapshot(live);
  const settled = [detail('package:A', true), detail('call:B'), detail('call:A')];
  restore(slot(settled));
  assert.deepEqual(settled.map(d => d.open), [false,true,false]);
  const pending = snapshot(slot([detail('package:A', true, 'running'), detail('call:A')]));
  const done = {...detail('package:A'), querySelector: () => null};
  pending(slot([done]));
  assert.equal(done.open, true, '手动打开的工具包在执行结束时保持打开');
  done.open = false;
  const running = detail('package:A', true, 'running');
  snapshot(slot([done]))(slot([running]));
  assert.equal(running.open, false, '读者收起后，下一个工具启动时不得重新展开');
  const first = detail('package:A');
  const second = detail('package:B');
  snapshot(slot([detail('package:A', true), detail('package:B')]))(slot([second, first]));
  assert.deepEqual([first.open, second.open], [true, false], '同一轮不同工具包的手动选择互相独立');
});
