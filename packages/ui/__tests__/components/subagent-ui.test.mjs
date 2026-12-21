import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SubagentRow } from '../../dist/components-react/status/SubagentRow.js';
import { SubagentDetailView } from '../../dist/components-react/status/SubagentDetailView.js';

test('only active workers expose interruption, with pending feedback', () => {
  const render = (variant, tone, interruptPending = false) => renderToStaticMarkup(createElement(SubagentRow, {
    variant, tone, interruptPending, subagentId: 'w1', title: '<worker>', statusLabel: tone,
    onInterrupt() {}, onInspect() {},
  }));
  const active = render('active', 'running');
  assert.match(active, /data-subagent-id="w1"/);
  assert.match(active, /data-tone="running"/);
  assert.match(active, /&lt;worker&gt;/);
  assert.match(active, /status-row__interrupt/);
  assert.doesNotMatch(active, /disabled=""/);
  assert.match(render('active', 'running', true), /disabled=""/);
  for (const tone of ['success', 'danger']) {
    const done = render('terminal', tone);
    assert.ok(done.includes('data-tone="' + tone + '"'));
    assert.doesNotMatch(done, /status-row__interrupt/);
  }
  assert.doesNotMatch(render('room_member', 'running'), /status-row__interrupt/);
});

test('worker stream fallback renders escaped logs, telemetry and live or terminal actions', () => {
  const render = lifecycleStatus => {
    const task = { subagentId: 'w1', goal: 'Test', lifecycleStatus, tokensInput: 42, tokensOutput: 9 };
    return renderToStaticMarkup(createElement(SubagentDetailView, { actions: {}, snapshot: {
      subagents: [task], selectedSubagent: task, selectedTranscript: { status: 'degraded_tail' },
      selectedLogs: [{seq: 1, kind: 'tool', text: '<tool-output>'}], selectedMessages: [],
    }}));
  };
  const live = render('running');
  assert.match(live, /subagent-detail-interrupt-btn/);
  assert.match(live, /subagent-telemetry-tokens/);
  assert.match(live, /&lt;tool-output&gt;/);
  const done = render('completed');
  assert.match(done, /subagent-footer-terminal/);
  assert.doesNotMatch(done, /subagent-detail-interrupt-btn/);
});
