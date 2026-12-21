import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ContextGauge,
  ConversationCanvas,
  MiddlePod,
  SideAgentCapsule,
} from '../dist/components-react/middle-pod/index.js';
import {
  renderContextGaugeHtml,
  renderConversationCanvasHtml,
  renderMiddlePodHtml,
  renderSideAgentCapsuleHtml,
} from '../dist/components-react/middle-pod/middlePodStaticRender.js';
import { mountConversationCanvas } from '../dist/components-react/mount-shell-components.js';
import {
  getCleanReasoningSummary,
  isLikelyFilePath,
  isLikelyHttpUrl,
  renderMarkdown,
  renderToolCapsuleSlot,
} from '../dist/lib/middlePodHelpers.js';
import { setLocale } from '../dist/i18n/index.js';

test('ContextGauge renders empty when invalid and accurate semantic tone tiers', () => {
  setLocale('zh-CN');
  assert.equal(renderContextGaugeHtml(undefined), '');
  assert.equal(renderContextGaugeHtml({ used: 10, max: 0, percent: 0 }), '');
  assert.ok(renderContextGaugeHtml({ used: 42000, max: 128000, percent: 33 }).includes('var(--muted-foreground)'));
  assert.ok(renderContextGaugeHtml({ used: 100000, max: 128000, percent: 78 }).includes('var(--warning)'));
  assert.ok(renderContextGaugeHtml({ used: 120000, max: 128000, percent: 94 }).includes('var(--card-active)'));
  assert.ok(renderToStaticMarkup(React.createElement(ContextGauge, { usage: { used: 500, max: 1000, percent: 50 } })).includes('500 / 1k'));
});

test('SideAgentCapsule escapes content and renders markdown answer safely', () => {
  const html = renderSideAgentCapsuleHtml({
    id: 'cap-1',
    kind: 'btw',
    profile: 'arch',
    question: '<img src=x>',
    answer: '**bold reply**',
    status: 'done',
    notice: '<b>note</b>',
  });
  assert.ok(html.includes('data-capsule-id="cap-1"'));
  assert.ok(html.includes('data-capsule-status="done"'));
  assert.ok(html.includes('&lt;img src=x&gt;'));
  assert.ok(html.includes('&lt;b&gt;note&lt;/b&gt;'));
  assert.ok(html.includes('<strong>bold reply</strong>'));
  assert.ok(renderToStaticMarkup(React.createElement(SideAgentCapsule, {
    capsule: { id: 'cap-2', kind: 'delegation', profile: 'dev', question: '', status: 'pending' },
  })).includes('data-capsule-status="pending"'));
});

test('ConversationCanvas and MiddlePod honor all 8 branch priorities and preserve host placement', () => {
  const loading = renderConversationCanvasHtml({ gatewayConnecting: true, messages: [], messagesPhase: 'loading' });
  assert.ok(loading.includes('id="react-message-list-host"'));

  const preserved = renderConversationCanvasHtml({
    gatewayConnected: false,
    preserveStage: true,
    messages: [{ id: 'm1', role: 'user', content: 'hi', timestamp: '' }],
    sideAgentCapsules: [{ id: 'c1', kind: 'btw', profile: 'a', question: 'q', status: 'pending' }],
  });
  assert.ok(preserved.includes('id="react-message-list-host"'));
  assert.ok(preserved.includes('data-capsule-id="c1"'));

  const preservedEmpty = renderConversationCanvasHtml({ gatewayConnected: false, preserveStage: true, messages: [] });
  assert.ok(preservedEmpty.includes('flux-welcome-lowerWing'));

  const disabled = renderConversationCanvasHtml({ gatewayConnected: false, connectionPhase: 'disabled', messages: [] });
  assert.ok(disabled.includes('flux-welcome-lowerWing'));

  const connecting = renderConversationCanvasHtml({ gatewayConnecting: true, messages: [] });
  assert.ok(connecting.includes('flux-conn-lowerWing'));

  const onboarding = renderConversationCanvasHtml({ gatewayConnected: false, messages: [] });
  assert.ok(onboarding.includes('id="react-onboarding-host"'));

  const allHidden = renderConversationCanvasHtml({
    gatewayConnected: true,
    messages: [{ id: 'h1', role: 'user', content: 'hidden', displayKind: 'hidden', timestamp: '' }],
  });
  assert.ok(allHidden.includes('flux-welcome-lowerWing'));

  const normalConnected = renderConversationCanvasHtml({
    gatewayConnected: true,
    messages: [{ id: 'm2', role: 'assistant', content: 'hello', timestamp: '' }],
  });
  assert.ok(normalConnected.includes('id="react-message-list-host"'));

  // Loading and loaded branches must share the same outer Fragment element type to preserve #react-message-list-host
  const loadingTree = ConversationCanvas({ gatewayConnected: true, messages: [], messagesPhase: 'loading' });
  const loadedTree = ConversationCanvas({ gatewayConnected: true, messages: [{ id: 'm3', role: 'user', content: 'hi', timestamp: '' }] });
  assert.equal(loadingTree.props.children[1].type, loadedTree.props.children[1].type);

  const podHtml = renderMiddlePodHtml({ gatewayConnected: true, messages: [], dockHtml: '<div class="input-dock-container"></div>' });
  assert.ok(podHtml.indexOf('id="conversation-stream"') < podHtml.indexOf('id="react-conv-presence-host"'));
  assert.ok(podHtml.includes('id="react-conv-connection-host"'));
  assert.ok(podHtml.includes('id="react-prompt-navigator-host"'));
  assert.ok(podHtml.includes('class="input-dock-container"'));

  assert.ok(renderToStaticMarkup(React.createElement(ConversationCanvas, { gatewayConnected: true, messages: [] })).includes('flux-welcome-lowerWing'));
  assert.ok(renderToStaticMarkup(React.createElement(MiddlePod, { gatewayConnected: true, messages: [] })).includes('data-conv-layer="stage"'));
});

test('mountConversationCanvas mounts and updates via createShellMountUpdater', () => {
  const rendered = [];
  const fakeHost = { isConnected: true };
  let props = { gatewayConnected: false, messages: [] };
  const update = mountConversationCanvas(
    fakeHost,
    () => props,
    () => ({ render: (el) => rendered.push(el) }),
  );
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].props.gatewayConnected, false);
  props = { gatewayConnected: true, messages: [] };
  update();
  assert.equal(rendered.length, 2);
  assert.equal(rendered[1].props.gatewayConnected, true);
});

test('middlePodHelpers pure functions work identically after extraction', () => {
  assert.equal(getCleanReasoningSummary('```ts\nconst x = 1;\n``` **hello**'), 'const x = 1; hello');
  assert.equal(isLikelyFilePath('src/app.ts'), true);
  assert.equal(isLikelyFilePath('--flag'), false);
  assert.equal(isLikelyHttpUrl('https://example.com/a'), true);
  assert.equal(isLikelyHttpUrl('ftp://example.com'), false);
  assert.ok(renderMarkdown('**ok**').includes('<strong>ok</strong>'));
  assert.equal(renderToolCapsuleSlot({ id: 'm1', role: 'assistant', content: 'plain', timestamp: '' }), '');
});
