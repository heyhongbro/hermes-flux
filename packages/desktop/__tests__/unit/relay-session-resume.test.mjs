import assert from 'node:assert/strict';
import test from 'node:test';

import { createRelaySessionResumeCoordinator } from '../../dist/renderer/gateway/relaySessionResume.mjs';
import { createForegroundSyncCoordinator } from '../../dist/renderer/services/foregroundSyncCoordinator.mjs';

test('createRelaySessionResumeCoordinator skips non-relay gateways and deduplicates relay session.events.since on reconnect', async () => {
  let gatewayUrl = 'http://127.0.0.1:9119';
  let activeSessionId = 'sess_1';
  const fetchedCursors = [];
  const mergedResults = [];

  const coordinator = createRelaySessionResumeCoordinator({
    getGatewayUrl: () => gatewayUrl,
    getActiveSessionId: () => activeSessionId,
    getActiveProfile: () => 'default',
    getClient: () => ({
      async fetchSessionEventsSince({ cursor }) {
        fetchedCursors.push(cursor);
        return {
          events: [
            { seq: 2, eventId: 'ev2', kind: 'delta', payload: 'dup' },
            { seq: 3, eventId: 'ev3', kind: 'delta', payload: 'new-3' },
            { seq: 4, eventId: 'ev4', kind: 'done', payload: 'new-4' },
          ],
        };
      },
    }),
    onMergedEvents: (sid, events) => {
      mergedResults.push({ sid, seqs: events.map((e) => e.seq) });
    },
  });

  coordinator.recordEvent('sess_1', { seq: 1, eventId: 'ev1', kind: 'delta', payload: 'one' });
  coordinator.recordEvent('sess_1', { seq: 2, eventId: 'ev2', kind: 'delta', payload: 'two' });
  assert.equal(coordinator.getLastCursor('sess_1'), 2);

  // Direct URL skips relay resume
  assert.equal(await coordinator.resumeIfRelayReconnected(), null);
  assert.deepEqual(fetchedCursors, []);

  // Relay synthetic URL invokes fetchSessionEventsSince from cursor 2 and deduplicates
  gatewayUrl = 'https://inst_cn1.relay.hermes.internal';
  const merged = await coordinator.resumeIfRelayReconnected();
  assert.deepEqual(fetchedCursors, [2]);
  assert.deepEqual(
    merged?.map((e) => e.seq),
    [1, 2, 3, 4],
  );
  assert.equal(coordinator.getLastCursor('sess_1'), 4);
  assert.deepEqual(mergedResults, [{ sid: 'sess_1', seqs: [1, 2, 3, 4] }]);
});

test('createForegroundSyncCoordinator invokes resumeRelayEventsSince on reconnected trigger', async () => {
  const resumedSessions = [];
  const state = {
    gatewayConnected: true,
    manualDisconnected: false,
    connectionAuthError: false,
    connectionPhase: 'connected',
    activeFocus: { type: 'session' },
    activeSessionId: 'sess_fg_1',
    inspectorCollapsed: true,
    isSettingsOpen: false,
  };
  const sync = createForegroundSyncCoordinator({
    getState: () => state,
    render: () => {},
    fetchProfiles: async () => {},
    fetchSessions: async () => {},
    fetchGroupRooms: async () => {},
    prefetchSlashCatalog: async () => {},
    fetchModelOptions: async () => {},
    fetchProjects: async () => {},
    refreshActiveSession: async () => {},
    resumeRelayEventsSince: (sid) => {
      resumedSessions.push(sid);
    },
    openBotChat: async () => {},
    refreshGroupRoomLog: async () => {},
    getActiveViewContext: () => ({
      isMobile: false,
      mobilePane: 'stage',
      homeTab: 'chats',
      botSubpage: null,
      settingsOpen: false,
      settingsSubpage: null,
    }),
    hasUnsavedBotDrafts: () => false,
  });
  await sync.syncOnConnected('connected');
  assert.deepEqual(resumedSessions, []);
  await sync.syncOnConnected('reconnected');
  assert.deepEqual(resumedSessions, ['sess_fg_1']);
  sync.dispose();
});
