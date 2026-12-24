import test from 'node:test';
import assert from 'node:assert/strict';
import { RpcErrorCode, SessionHandleRegistry, SessionListGeneration } from '@hermes-flux/core';
import { createSessionOperationService } from '../../dist/renderer/services/sessionOperationService.mjs';

function scenario({ code, slot = false } = {}) {
  const state = {
    sessions: [], archivedSessions: [], pendingSessionIds: [], queuedMessages: [], projects: [],
    activeGatewayId: 'b', gatewayUrl: 'https://a.test', gatewayCount: 2,
    profileName: 'default', activeSessionId: '', activeLiveSessionId: '', messages: [], dockNotice: '',
    profiles: ['design', 'default', 'writer', 'coder', 'editor', 'planner', 'research'].map(name => ({ name })),
  };
  const calls = [], dropped = [], opened = [], rendered = [], rest = [], primary = [];
  const registry = new SessionHandleRegistry();
  const cleanup = [];
  const client = { async call(method, params) {
    calls.push([method, params]);
    if (method === 'session.create') return { session_id: 'live', stored_session_id: 'stored' };
    if (method === 'session.close') return { closed: true };
    if (method === 'session.delete' && code) throw Object.assign(new Error('delete rejected'), { code });
    return { deleted: 'stored' };
  } };
  const deps = {
    getState: () => state, getClientForGateway: gw => gw === 'b' ? client : null,
    getEffectiveUrl: url => url, getGatewayUrlForGateway: gw => 'https://' + gw + '.test',
    getDesktopApi: () => ({ httpProxy: async req => { primary.push(req); } }),
    getSessionRestProxy: gw => slot && gw === 'b' ? async req => {
      rest.push(req);
      return { exists: false };
    } : undefined,
    sessionHandleRegistry: registry, sessionListGeneration: new SessionListGeneration(),
    onSessionDeleted: (...args) => cleanup.push(['org', ...args]),
    clearSessionStatus: (...args) => cleanup.push(['status', ...args]),
    clearSessionPrompts: (...args) => cleanup.push(['prompts', ...args]),
    getActiveStreamingStoredSessionId: () => null,
    sessionMessagesCache: new Map(), sessionDrafts: new Map(),
    activeRunningSessionIds: new Set(), unreadSessionIds: new Set(), activityTransitionTracker: { clear() {} },
    cacheService: { dropChannel: async ref => { dropped.push(ref); } }, persistSessionsToCache() {},
    render: () => rendered.push(state.sessions.map(s => s.id)), t: key => key,
    getPromptInputValue: () => '', setPromptInputValue() {}, focusPromptInput() {}, restoreComposerFocus() {},
    forgetOlderCursorState() {}, openBotChat: async (...args) => { opened.push(args); },
    setTimedDockNotice: msg => { state.dockNotice = msg; },
  };
  const service = createSessionOperationService(deps);
  return { service, state, calls, dropped, opened, rendered, registry, rest, primary, deps, cleanup };
}

for (const code of [RpcErrorCode.SessionMissing, undefined]) {
  test(`create → delete with seven agents uses only the owner and its live handle (delete ${code ?? 'OK'})`, async () => {
    const { service, state, calls, dropped, opened, registry, rest, primary, cleanup } = scenario({ code, slot: true });
    const id = await service.createNewSession({ profile: 'design', gatewayId: 'b' });
    assert.equal(id, 'stored');
    assert.deepEqual(state.pendingSessionIds, [id]);
    assert.equal(registry.getRegisteredLiveId(id), 'live');
    await service.deleteSession(id, 'b');
    assert.equal(state.dockNotice, '');
    assert.deepEqual(calls.slice(1), [
      ['session.close', { session_id: 'live', profile: 'design' }],
      ['session.delete', { session_id: id, profile: 'design' }],
    ]);
    assert.deepEqual([rest, primary], [[], []]);
    assert.deepEqual(state.sessions, []);
    assert.deepEqual(state.pendingSessionIds, []);
    assert.equal(registry.getRegisteredLiveId(id), null);
    assert.deepEqual(dropped, [{ gatewayId: 'b', profile: 'design', channel: 'session', channelId: id }]);
    assert.deepEqual(opened, [['design', 'b']]);
    assert.deepEqual(cleanup, [['org', id, 'design', 'b'], ['status', id, 'b'], ['prompts', id]]);
  });
}

test('a denied delete keeps the pending session and reports only its owner', async () => {
  const { service, state, calls, dropped, opened, primary, rest, registry } = scenario({ code: 403, slot: true });
  const id = await service.createNewSession({ profile: 'design', gatewayId: 'b' });
  await service.deleteSession(id, 'b');
  assert.match(state.dockNotice, /design.*403/);
  assert.doesNotMatch(state.dockNotice, /default|writer/);
  assert.equal(calls.filter(([method]) => method === 'session.delete').length, 1);
  assert.deepEqual([dropped, opened, primary, rest], [[], [], [], []]);
  assert.deepEqual(state.pendingSessionIds, [id]);
  assert.equal(state.sessions[0].id, id);
  assert.equal(state.activeLiveSessionId, '');
  assert.equal(registry.getRegisteredLiveId(id), null);
});

test('legacy gateway uses its own fenced REST proxy, never the primary gateway', async () => {
  const { service, state, rest, primary } = scenario({ code: -32601, slot: true });
  const id = await service.createNewSession({ profile: 'design', gatewayId: 'b' });
  await service.deleteSession(id, 'b');
  assert.deepEqual(rest, [{ method: 'GET', path: '/api/sessions/stored/mutation-snapshot?profile=design' }]);
  assert.deepEqual(primary, []);
  assert.equal(state.dockNotice, '');
  assert.deepEqual(state.sessions, []);
});

test('single-gateway fallback uses the matching bridge and refuses to borrow it for a missing slot', async () => {
  for (const useSlots of [true, false]) {
    const { service, deps, state, primary } = scenario({ code: -32601 });
    state.sessions = [{ id: 's', botName: 'design', gatewayId: 'b' }];
    state.gatewayUrl = 'https://b.test';
    if (!useSlots) delete deps.getSessionRestProxy;
    deps.getTicketForGateway = gw => gw === 'b' ? 'test-b' : undefined;
    await service.deleteSession('s', 'b', 'design');
    if (useSlots) {
      assert.deepEqual(primary, []);
      assert.match(state.dockNotice, /-32601/);
      assert.equal(state.sessions.length, 1);
    } else {
      assert.deepEqual(primary.map(r => [r.baseUrl, r.ticket, r.method]), [
        ['https://b.test', 'test-b', 'GET'], ['https://b.test', 'test-b', 'DELETE'],
      ]);
      assert.match(primary[1].path, /expected_revision=/);
      assert.equal(state.sessions.length, 0);
    }
  }
});

test('legacy ownerless session scan excludes agents on other gateways', async () => {
  const { service, state, calls } = scenario();
  state.sessions = [{ id: 'legacy', gatewayId: 'b' }];
  state.activeGatewayId = 'a';
  state.profileName = 'writer';
  state.profiles = [{ name: 'writer', gatewayId: 'a' }, { name: 'design', gatewayId: 'b' }];
  await service.deleteSession('legacy', 'b');
  assert.deepEqual(calls.filter(([m]) => m === 'session.delete').map(([,p]) => p.profile), ['default', 'design']);
  assert.deepEqual(state.sessions, []);
});

test('same ID in two profiles deletes only the selected archived row and keeps the active handle', async () => {
  const { service, state, registry, deps, calls, dropped, cleanup } = scenario();
  await service.createNewSession({ profile: 'design', gatewayId: 'b' });
  state.archivedSessions = [{ id: 'stored', botName: 'writer', gatewayId: 'b' }];
  deps.sessionDrafts.set('b::stored', 'draft');
  await service.deleteSession('stored', 'b', 'writer');
  assert.deepEqual(calls.slice(1), [['session.delete', { session_id: 'stored', profile: 'writer' }]]);
  assert.deepEqual(state.archivedSessions, []);
  assert.deepEqual(state.sessions.map(s => s.botName), ['design']);
  assert.equal(state.activeLiveSessionId, 'live');
  assert.equal(registry.getRegisteredLiveId('stored'), 'live');
  assert.deepEqual(state.pendingSessionIds, ['stored']);
  assert.equal(deps.sessionDrafts.get('b::stored'), 'draft');
  assert.deepEqual(dropped.map(r => r.profile), ['writer']);
  assert.deepEqual(cleanup, [['org', 'stored', 'writer', 'b']]);
});

test('a stale or ambiguous target never deletes the first same-ID row', async () => {
  const { service, state, calls, dropped } = scenario();
  state.sessions = ['design', 'writer'].map(botName => ({ id: 's', gatewayId: 'b', botName }));
  await service.deleteSession('s', 'b');
  await service.deleteSession('s', 'b', 'gone');
  assert.deepEqual([calls, dropped], [[], []]);
  assert.equal(state.sessions.length, 2);
  assert.ok(state.dockNotice);
});

test('same ID on another gateway never takes the focused live handle or pending flag', async () => {
  const { service, state, calls, dropped, registry, cleanup } = scenario();
  registry.register({ storedId: 's', liveId: 'live-a' });
  state.activeFocus = { type: 'session', sessionId: 's', gatewayId: 'a' };
  state.activeGatewayId = undefined;
  state.activeSessionId = 's';
  state.activeLiveSessionId = 'live-a';
  state.pendingSessionIds = ['s'];
  state.sessions = ['a', 'b'].map(gatewayId => ({ id: 's', gatewayId, botName: 'design' }));
  await service.deleteSession('s', 'b', 'design');
  assert.deepEqual(calls, [['session.delete', { session_id: 's', profile: 'design' }]]);
  assert.equal(state.activeLiveSessionId, 'live-a');
  assert.deepEqual(state.pendingSessionIds, ['s']);
  assert.deepEqual(state.sessions.map(s => s.gatewayId), ['a']);
  assert.deepEqual(dropped.map(r => r.gatewayId), ['b']);
  assert.equal(registry.getRegisteredLiveId('s'), 'live-a');
  assert.deepEqual(cleanup, [['org', 's', 'design', 'b'], ['status', 's', 'b']]);
});

test('closing a missing live handle does not interrupt it or unregister its replacement after a refusal', async () => {
  const { service, state, deps, registry, calls, cleanup } = scenario({ code: 403 });
  await service.createNewSession({ profile: 'design', gatewayId: 'b' });
  const client = deps.getClientForGateway('b');
  const call = client.call;
  client.call = async (method, params) => {
    if (method !== 'session.close') return call(method, params);
    registry.register({ storedId: 'stored', liveId: 'replacement' });
    state.activeLiveSessionId = 'replacement';
    throw { code: RpcErrorCode.SessionNotFound };
  };
  await service.deleteSession('stored', 'b', 'design');
  assert.deepEqual(calls.map(c => c[0]), ['session.create', 'session.delete']);
  assert.equal(registry.getRegisteredLiveId('stored'), 'replacement');
  assert.equal(state.activeLiveSessionId, 'replacement');
  assert.deepEqual(cleanup, []);
  assert.match(state.dockNotice, /403/);
});
