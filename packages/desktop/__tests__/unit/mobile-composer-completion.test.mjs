/**
 * 移动端输入舱斜杠命令、技能与 @ 文件引用联动辅助模块单测
 * (packages/desktop/__tests__/unit/mobile-composer-completion.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMobileComposerCompletionHandlers } from '../../dist/renderer/mobile/mobileComposerCompletion.mjs';

function makeState(overrides = {}) {
  return {
    activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gw-a' },
    activeGatewayId: 'gw-a',
    gatewayCount: 1,
    profiles: [
      { name: 'default', displayName: 'Default Bot', gatewayId: 'gw-a' },
      { name: 'reviewer', displayName: 'Reviewer', gatewayId: 'gw-a' },
      { name: 'remote-bot', displayName: 'Remote', gatewayId: 'gw-b' },
    ],
    groupRooms: [
      { roomId: 'room-1', name: 'Design', members: ['default', 'reviewer'], gatewayId: 'gw-a' },
      { roomId: 'room-2', name: 'Other', members: ['remote-bot'], gatewayId: 'gw-b' },
    ],
    slashItems: [],
    slashPopperOpen: false,
    mentionItems: [],
    mentionPopperOpen: false,
    composerBadges: [],
    pickedMention: null,
    ...overrides,
  };
}

test('mobileComposerCompletion: slash trigger, mention agent/path modes, group & multi-gw isolation', () => {
  const state = makeState({ gatewayCount: 2 });
  const calls = { slash: [], path: [], renders: 0, cancelled: 0 };
  let idSeq = 0;

  const handlers = createMobileComposerCompletionHandlers({
    getState: () => state,
    render: () => {
      calls.renders += 1;
    },
    requestSlashCompletion: (prefix) => calls.slash.push(prefix),
    requestPathCompletion: (query, agents) => calls.path.push({ query, agents }),
    cancelPendingCompletions: () => {
      calls.cancelled += 1;
    },
    nextId: () => `id-${++idSeq}`,
  });

  // 1. Slash trigger closes mention popper and requests slash completion
  state.mentionPopperOpen = true;
  handlers.onComposerDraftChange('/us', 3);
  assert.equal(state.mentionPopperOpen, false);
  assert.deepEqual(calls.slash, ['us']);

  // 2. Typing non-slash closes open slashPopper
  state.slashPopperOpen = true;
  handlers.onComposerDraftChange('plain text', 10);
  assert.equal(state.slashPopperOpen, false);

  // 3. @ mention filters agents within focused gateway (multi-gw isolates gw-b)
  handlers.onComposerDraftChange('@Re', 3);
  assert.equal(state.mentionPopperOpen, true);
  assert.deepEqual(
    state.mentionItems.map((m) => m.name),
    ['Reviewer'],
  );
  assert.equal(calls.path.length, 1);
  assert.equal(calls.path[0].query, 'Re');
  assert.equal(
    calls.path[0].agents.some((a) => a.name === 'Remote'),
    false,
    'Multi-gateway must exclude agents from unfocused gateway',
  );

  // 4. @src/ path mode hides all agents (passes empty agentItems)
  handlers.onComposerDraftChange('@src/a', 6);
  assert.deepEqual(calls.path.at(-1)?.agents, []);
  assert.equal(state.mentionPopperOpen, false);

  // 5. Bot focus excludes self from agent mention list
  state.activeFocus = { type: 'bot', botName: 'default', gatewayId: 'gw-a' };
  handlers.onComposerDraftChange('@', 1);
  assert.equal(
    calls.path.at(-1)?.agents.some((a) => a.name === 'Default Bot'),
    false,
  );

  // 6. Group focus includes @all and room members
  state.activeFocus = { type: 'group', roomId: 'room-1', gatewayId: 'gw-a' };
  handlers.onComposerDraftChange('@', 1);
  const groupAgentNames = calls.path.at(-1)?.agents.map((a) => a.name);
  assert.deepEqual(groupAgentNames, ['all', 'default', 'reviewer']);

  // 7. Single-gateway fallback room lookup when room has different gatewayId, and missing room / unnamed profile
  state.gatewayCount = undefined;
  state.activeGatewayId = '';
  state.profiles.push({ name: 'nameless-bot', displayName: '' });
  state.activeFocus = { type: 'group', roomId: 'room-2' };
  handlers.onComposerDraftChange('@', 1);
  assert.deepEqual(
    calls.path.at(-1)?.agents.map((a) => a.name),
    ['all', 'remote-bot'],
  );
  state.activeFocus = { type: 'group', roomId: 'missing-room' };
  handlers.onComposerDraftChange('@', 1);
  assert.deepEqual(
    calls.path.at(-1)?.agents.map((a) => a.name),
    ['all'],
  );
  state.activeFocus = { type: 'session', sessionId: 's1' };
  handlers.onComposerDraftChange('@nameless', 9);
  assert.equal(
    calls.path.at(-1)?.agents.some((a) => a.name === 'nameless-bot'),
    true,
  );

  // 8. Non-mention text closes mentionPopperOpen
  state.mentionPopperOpen = true;
  handlers.onComposerDraftChange('hello world', 11);
  assert.equal(state.mentionPopperOpen, false);
});

test('mobileComposerCompletion: badge selection, replacement, removal, dismiss & clearOnSend', () => {
  const state = makeState();
  let renders = 0;
  let cancelled = 0;
  const handlers = createMobileComposerCompletionHandlers({
    getState: () => state,
    render: () => {
      renders += 1;
    },
    cancelPendingCompletions: () => {
      cancelled += 1;
    },
  });

  // Ignore blank / missing names & handle undefined composerBadges gracefully
  state.composerBadges = undefined;
  handlers.onRemoveComposerBadge('nonexistent');
  assert.deepEqual(state.composerBadges, []);
  state.composerBadges = undefined;
  handlers.onSelectComposerSlashItem({ name: '   ', description: '' });
  handlers.onSelectComposerSlashItem({ name: undefined, description: '' });
  handlers.onSelectComposerMentionItem({ type: 'file', name: '  ', detail: '' });
  handlers.onSelectComposerMentionItem({ type: 'file', name: undefined, detail: '' });
  assert.equal(state.composerBadges, undefined);

  // Command badge singleton replaces older command badge and normalizes leading slash
  handlers.onSelectComposerSlashItem({ name: 'btw', description: 'side' });
  assert.equal(state.composerBadges.length, 1);
  assert.equal(state.composerBadges[0].type, 'command');
  assert.equal(state.composerBadges[0].rawText, '/btw');

  handlers.onSelectComposerSlashItem({ name: '/diff', description: 'git diff' });
  assert.equal(state.composerBadges.length, 1);
  assert.equal(state.composerBadges[0].name, '/diff');

  // Skill badge appends without replacing command badge
  handlers.onSelectComposerSlashItem({ name: '/e2e-echo', description: 'skill', isSkill: true });
  assert.equal(state.composerBadges.length, 2);
  assert.equal(state.composerBadges[1].type, 'skill');
  assert.equal(state.composerBadges[1].name, 'e2e-echo');
  assert.equal(state.composerBadges[1].rawText, '/e2e-echo');

  // File mention badge stores basename as name and full path as path (including root-level file without slash & undefined composerBadges)
  state.composerBadges = undefined;
  handlers.onSelectComposerMentionItem({ type: 'file', name: 'README.md', detail: '' });
  assert.equal(state.composerBadges[0].name, 'README.md');
  handlers.onSelectComposerMentionItem({ type: 'file', name: 'src/alpha-notes.txt', detail: '' });
  assert.equal(state.composerBadges.length, 2);
  assert.equal(state.composerBadges[1].type, 'file');
  assert.equal(state.composerBadges[1].name, 'alpha-notes.txt');
  assert.equal(state.composerBadges[1].path, 'src/alpha-notes.txt');
  assert.equal(state.composerBadges[1].rawText, '@src/alpha-notes.txt');
  assert.equal(state.pickedMention, null);

  // Agent mention badge records pickedMention
  handlers.onSelectComposerMentionItem({ type: 'agent', name: 'reviewer', detail: '' });
  assert.equal(state.composerBadges.length, 3);
  assert.equal(state.composerBadges[2].type, 'agent');
  assert.deepEqual(state.pickedMention, { profile: 'reviewer', token: '@reviewer' });

  // Remove specific badge
  const readmeBadgeId = state.composerBadges[0].id;
  handlers.onRemoveComposerBadge(readmeBadgeId);
  assert.equal(state.composerBadges.length, 2);
  assert.equal(
    state.composerBadges.some((b) => b.id === readmeBadgeId),
    false,
  );

  // Dismiss poppers no-op when closed, renders when open
  const rendersBeforeDismiss = renders;
  state.slashPopperOpen = false;
  state.mentionPopperOpen = false;
  handlers.onDismissComposerPoppers();
  assert.equal(renders, rendersBeforeDismiss);

  state.slashPopperOpen = true;
  handlers.onDismissComposerPoppers();
  assert.equal(state.slashPopperOpen, false);
  assert.equal(renders, rendersBeforeDismiss + 1);

  // clearOnSend empties badges, renders when dirty, and does not re-render when already clean
  state.mentionPopperOpen = true;
  const rendersBeforeClear = renders;
  handlers.clearOnSend();
  assert.deepEqual(state.composerBadges, []);
  assert.equal(state.mentionPopperOpen, false);
  assert.equal(renders, rendersBeforeClear + 1);
  state.composerBadges = undefined;
  handlers.clearOnSend();
  assert.equal(renders, rendersBeforeClear + 1, 'clearOnSend on already-clean state must not redundantly render');
  assert.ok(cancelled >= 4);
});
