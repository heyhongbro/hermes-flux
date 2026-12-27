import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConversationCanvasProps,
  createConversationCanvasSync,
  haveMiddlePodPropsChanged,
  renderMiddlePodShellHtml,
} from '../../dist/renderer/middlePodDomHelper.mjs';

test('renderMiddlePodShellHtml preserves stage hosts outside #conversation-stream', () => {
  const html = renderMiddlePodShellHtml('<div class="input-dock-container"></div>');
  assert.ok(html.includes('data-conv-layer="stage"'));
  assert.ok(html.indexOf('id="conversation-stream"') < html.indexOf('id="react-conv-presence-host"'));
  assert.ok(html.includes('id="react-conv-connection-host"'));
  assert.ok(html.includes('id="react-interactive-top-pill-host"'));
  assert.ok(html.includes('id="react-prompt-navigator-host"'));
  assert.ok(html.includes('id="react-interactive-prompt-host"'));
  assert.ok(html.includes('class="input-dock-container"'));
});

test('buildConversationCanvasProps maps state fields cleanly', () => {
  const props = buildConversationCanvasProps(
    {
      gatewayConnected: true,
      gatewayConnecting: false,
      connectionPhase: 'connected',
      gatewayUrl: 'http://127.0.0.1:9119',
      username: 'u',
      password: 'p',
      profileName: 'default',
      messages: [{ id: 'm1', role: 'user', content: 'hi', timestamp: '' }],
      messagesPhase: 'ready',
      testStatus: { ok: true },
      hasOlderMessages: true,
      isLoadingOlder: false,
      sideAgentCapsules: [],
    },
    true,
    true,
  );
  assert.equal(props.gatewayConnected, true);
  assert.equal(props.preserveStage, true);
  assert.equal(props.isStreaming, true);
  assert.equal(props.hasOlderMessages, true);
  assert.equal(props.messages.length, 1);
  assert.deepEqual(props.sideAgentCapsules, []);
});

test('createConversationCanvasSync guards null and disconnected hosts safely', () => {
  const sync = createConversationCanvasSync();
  const baseProps = { gatewayConnected: false, messages: [] };
  assert.doesNotThrow(() => sync(null, baseProps));
  assert.doesNotThrow(() => sync({ isConnected: false }, baseProps));
});

test('haveMiddlePodPropsChanged skips identical snapshots and detects scalar, in-place message push, and capsule changes', () => {
  const msgs = [{ id: 'm1', role: 'user', content: 'hi', timestamp: '', displayKind: 'user' }];
  const capsules = [];
  const base = {
    gatewayConnected: true,
    gatewayConnecting: false,
    connectionPhase: 'connected',
    preserveStage: true,
    gatewayUrl: 'http://127.0.0.1:9119',
    username: 'u',
    password: 'p',
    profileName: 'default',
    messages: msgs,
    messagesPhase: 'ready',
    testStatus: { ok: true },
    hasOlderMessages: false,
    isLoadingOlder: false,
    isStreaming: false,
    sideAgentCapsules: capsules,
  };
  assert.equal(haveMiddlePodPropsChanged(null, base), true);
  assert.equal(haveMiddlePodPropsChanged(base, { ...base }), false);
  assert.equal(haveMiddlePodPropsChanged(base, { ...base, isStreaming: true }), true);
  assert.equal(haveMiddlePodPropsChanged(base, { ...base, connectionPhase: 'offline' }), true);
  assert.equal(haveMiddlePodPropsChanged(base, { ...base, messages: [{ ...msgs[0] }] }), true);
  assert.equal(haveMiddlePodPropsChanged(base, { ...base, sideAgentCapsules: [{ id: 'c1' }] }), true);

  let updateCalls = 0;
  let mountCalls = 0;
  const host = { isConnected: true, addEventListener: () => {} };
  const sync = createConversationCanvasSync(() => {
    mountCalls += 1;
    return () => { updateCalls += 1; };
  });
  sync(host, base);
  assert.equal(mountCalls, 1);
  assert.equal(updateCalls, 0);

  // Identical props -> skip update
  sync(host, { ...base });
  assert.equal(updateCalls, 0, 'MiddlePodProps 未变化时不得重复触发 ConversationCanvas 更新');

  // In-place message push -> MUST update even though array reference is unchanged
  msgs.push({ id: 'm2', role: 'assistant', content: 'yo', timestamp: '', displayKind: 'assistant' });
  sync(host, { ...base });
  assert.equal(updateCalls, 1, '原地 push 消息后必须触发 ConversationCanvas 更新');

  // Scalar change -> update
  sync(host, { ...base, isStreaming: true });
  assert.equal(updateCalls, 2);

  // Switch host -> resets stamp and remounts
  const host2 = { isConnected: true, addEventListener: () => {} };
  sync(host2, { ...base, messages: undefined, sideAgentCapsules: undefined });
  assert.equal(mountCalls, 2, '切换宿主元素时必须重新挂载');

  // Empty messages and allHidden true/false transitions
  sync(host2, { ...base, messages: [], sideAgentCapsules: [] });
  assert.equal(updateCalls, 3);
  sync(host2, { ...base, messages: [{ id: 'h1', role: 'assistant', content: '', timestamp: '', displayKind: 'hidden' }] });
  assert.equal(updateCalls, 4);
  sync(host2, { ...base, messages: [{ id: 'h1', role: 'assistant', content: '', timestamp: '' }] });
  assert.equal(updateCalls, 5);

  // In-place sideAgentCapsules status mutation (same array ref & length) -> MUST update
  const mutCapsules = [{ id: 'cap-1', status: 'running' }];
  const capProps = { ...base, messages: [], sideAgentCapsules: mutCapsules };
  sync(host2, capProps);
  assert.equal(updateCalls, 6);
  mutCapsules[0].status = 'done';
  sync(host2, capProps);
  assert.equal(updateCalls, 7, 'sideAgentCapsules 原地变更状态后必须触发更新');
});
