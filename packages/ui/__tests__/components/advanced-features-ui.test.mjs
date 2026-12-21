import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewChatDialog } from '../../dist/components-react/NewChatDialog.js';
import { LeftRail } from '../../dist/components-react/LeftRail.js';
import { buildGroupedLeftRailModel } from '../../dist/components-react/groupedLeftRailModel.js';
import { renderSideAgentCapsuleHtml as renderSideAgentCapsule } from '../../dist/components-react/middle-pod/middlePodStaticRender.js';
import { setLocale, getLocale, t } from '../../dist/i18n/index.js';

const profiles = [{ name: 'default', displayName: 'Atlas' }, { name: 'reviewer', displayName: 'Reviewer <A>' }];
const projects = [{ id: 'p1', name: 'Flux <Studio>', path: '/repo' }];

test('the rail lists the real bot and group, escaping user labels', () => {
  const groupedModel = buildGroupedLeftRailModel({
    activeSessionId: '', profileName: 'default', profiles, sessions: [],
    groups: [{ roomId: 'r1', name: 'Review <group>', members: ['default', 'reviewer'] }],
    isGroupsGroupExpanded: true, isBotsGroupExpanded: true, searchQuery: '',
  });
  const html = renderToStaticMarkup(React.createElement(LeftRail, { groupedModel, collapsed: false, searchQuery: '' }));
  assert.match(html, /Reviewer &lt;A&gt;/);
  assert.match(html, /Review &lt;group&gt;/);
  assert.doesNotMatch(html, /<group>|<A>/);
});

test('the new conversation flow shares bot identities and locks incomplete groups', () => {
  const render = initialMode => renderToStaticMarkup(React.createElement(NewChatDialog, {
    snapshot: { isOpen: true, initialMode, profiles, projects, gatewayConnected: true, selectedProjectId: 'p1', selectedProfile: 'default' },
    actions: {},
  }));
  const solo = render('solo');
  assert.match(solo, /data-new-chat-bot="reviewer"/);
  assert.match(solo, /new-chat-project-select/);
  assert.match(solo, /Flux &lt;Studio&gt;/);
  assert.match(solo, /new-chat-start-group/);
  const group = render('group');
  assert.match(group, /data-new-chat-member="reviewer"/);
  assert.match(group, /data-new-chat-member="default"/);
  assert.match(group, /new-chat-back-btn/);
  assert.match(group, /<button(?=[^>]*new-chat-submit-btn)(?=[^>]*disabled)[^>]*>/);
});

test('read-only questions and delegations keep distinct labels and safe output in both locales', () => {
  const saved = getLocale();
  try {
    for (const locale of ['en-US', 'zh-CN']) {
      setLocale(locale);
      for (const kind of ['btw', 'delegation']) {
        for (const status of ['pending', 'done', 'failed', 'expired']) {
          const html = renderSideAgentCapsule({ id: 'x', kind, status, question: '<script>', profile: 'Atlas', notice: '<b>' });
          assert.ok(html.includes(t('capsule.' + status)));
          assert.ok(html.includes(t('capsule.' + kind + 'Tag')));
          assert.match(html, /&lt;script&gt;/);
          assert.match(html, /&lt;b&gt;/);
          assert.doesNotMatch(html, /<button|<input|<script>/);
        }
      }
    }
  } finally { setLocale(saved); }
});
