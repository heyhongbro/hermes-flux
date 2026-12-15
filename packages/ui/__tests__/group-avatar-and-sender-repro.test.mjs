/**
 * 群聊头像拼图、多网关同名 Profile 隔离与对话内发言人名/默认头像复现（先红后绿）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderGroupCollageAvatar } from '../dist/utils/botAvatar.js';
import { renderOne } from './helpers/renderMessages.mjs';

test('Repro 1: 群聊拼图无自定义头像时应复用语义渐变+首字母，不得出现黑三角/瞳孔', () => {
  const profiles = [
    { name: 'flux2', displayName: 'flux2', gatewayId: 'gw-2' },
    { name: 'default', displayName: '小助手', gatewayId: 'gw-2' },
  ];
  const html = renderGroupCollageAvatar(['flux2', 'default'], profiles, 28, 'gw-2');

  assert.equal(/<(path|polygon)\b/.test(html), false, '拼图默认头像不得再渲染黑三角等旧几何图腾');
  assert.equal(html.includes('#18181B'), false, '拼图默认头像不得再渲染写死瞳孔黑');
  assert.match(html, /<linearGradient\b/, '拼图默认头像应复用 renderBotAvatar 的语义渐变');
  assert.match(html, />F<\/text>/, 'flux2 应显示首字母 F');
  assert.match(html, />小<\/text>/, 'default（displayName=小助手）应显示首字母 小');
});

test('Repro 2: 双网关存在同名 Profile (default) 时，未配置头像的 gw-2 不得串用 gw-1 的头像', () => {
  const profiles = [
    { name: 'default', displayName: 'GW1 Bot', avatar: 'data:image/png;base64,GW1_CAT', gatewayId: 'gw-1' },
    { name: 'flux2', displayName: 'flux2', gatewayId: 'gw-2' },
    { name: 'default', displayName: 'GW2 Bot', gatewayId: 'gw-2' },
  ];
  // 即使调用方未传 gatewayId（如 SessionStatusPanel），在多网关重名下也不应盲目串用 gw-1 的头像；
  // 传入 gw-2 时更绝不能出现 GW1_CAT。
  const htmlWithGw = renderGroupCollageAvatar(['flux2', 'default'], profiles, 28, 'gw-2');
  assert.equal(htmlWithGw.includes('GW1_CAT'), false, 'gw-2 群聊不得串用 gw-1 同名 default 的头像');

  const htmlWithoutGw = renderGroupCollageAvatar(['flux2', 'default'], profiles, 28);
  assert.equal(
    htmlWithoutGw.includes('GW1_CAT'),
    false,
    '未传 gatewayId 且多个网关存在同名 default 时，不得歧义串用 gw-1 的头像',
  );
});

test('Repro 3: 群聊消息中无自定义头像的发言人应渲染默认头像而非空白', () => {
  const html = renderOne(
    {
      id: 'g_msg_1',
      role: 'assistant',
      content: '群聊通道正常，我这边收到了。',
      sender: 'Flux Probe',
      senderAvatar: '',
    },
    { mode: 'group' },
  );

  assert.match(html, /class="conv-message__header message-sender-badge"/);
  assert.match(html, /conv-message--group-im/, '群聊消息应启用方案 B 经典 IM 左侧头像列布局');
  assert.match(html, /class="conv-message__gutter"/, '应包含 34px 左侧头像槽');
  assert.match(html, /<svg[^>]*width="34" height="34"/, '无自定义 senderAvatar 时必须渲染 34px 默认 SVG 头像，不能空白');
  assert.match(html, />F<\/text>/, '默认头像应显示发言人首字母 F');
});
