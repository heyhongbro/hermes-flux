import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConversationCanvasProps,
  createConversationCanvasSync,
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
