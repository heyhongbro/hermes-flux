/**
 * Unit 2 专项测试: 域拆分 syncHealthToState / syncSlicesToState, mutateSlotSlice 保活, N=1 缓存种子与断开不兜底验证。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createMultiGatewayCoordinator } from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';

test('heartbeat latency update preserves mutateSlotSlice mutations without re-running buildAggregatedView', () => {
  const state = createInitialState({ platform: 'win32' });
  state.activeGatewayId = 'gw-a';
  let latencyMs = 12;
  let buildAggregatedCalls = 0;

  let sliceVersion = 1;
  let profiles = [{ name: 'default', displayName: 'Bot A' }];
  let sessions = [{ id: 's1', title: 'Initial Title', preview: 'Old', model: 'm', time: '10:00', isArchived: false }];
  let groups = [];

  const runtime = {
    getSlot: (id) => (id === 'gw-a' ? { config: { id: 'gw-a', name: 'GwA', url: 'http://127.0.0.1:8642', enabled: true }, connected: true, client: { id: 'c1' } } : undefined),
    getClient: (id) => (!id || id === 'gw-a' ? { id: 'c1' } : null),
    getHealthSummary: () => ({
      totalCount: 1,
      onlineCount: 1,
      allConnected: true,
      anyConnected: true,
      slots: [
        {
          gatewayId: 'gw-a',
          name: 'GwA',
          url: 'http://127.0.0.1:8642',
          connected: true,
          phase: 'connected',
          latencyMs,
          routeKind: 'direct',
          reconnectAttempt: 0,
          authError: false,
        },
      ],
    }),
    getSliceVersion: () => sliceVersion,
    mutateSlotSlice: (_gwId, updater) => {
      const next = updater({ profiles, sessions, groups });
      if (next?.profiles) profiles = next.profiles;
      if (next?.sessions) sessions = next.sessions;
      if (next?.groups) groups = next.groups;
      sliceVersion += 1;
      return runtime.buildAggregatedView();
    },
    buildAggregatedView: () => {
      buildAggregatedCalls += 1;
      return {
        health: runtime.getHealthSummary(),
        isMultiGateway: false,
        effectiveGatewayCount: 1,
        profiles: profiles.map((p) => ({ ...p, gatewayId: 'gw-a' })),
        sessions: sessions.map((s) => ({ ...s, gatewayId: 'gw-a' })),
        groups: groups.map((g) => ({ ...g, gatewayId: 'gw-a' })),
      };
    },
  };

  const coord = createMultiGatewayCoordinator({
    runtime,
    getState: () => state,
    render: () => {},
  });

  // Initial sync populates slices
  coord.syncPoolToState();
  assert.equal(buildAggregatedCalls, 1);
  assert.equal(state.gatewayLatencyMs, 12);

  // Optimistic mutation via mutateSlotSlice updates slice + state
  coord.mutateSlotSlice('gw-a', (prev) => ({
    sessions: prev.sessions.map((s) => ({ ...s, title: 'Renamed Title' })),
  }));
  coord.syncPoolToState();
  assert.equal(buildAggregatedCalls, 3);
  assert.equal(state.sessions[0].title, 'Renamed Title');

  // Heartbeat latency tick changes latencyMs while sliceVersion & connectivity signature are unchanged
  latencyMs = 48;
  const aggCallsBeforeHeartbeat = buildAggregatedCalls;
  coord.syncPoolToState();
  assert.equal(buildAggregatedCalls, aggCallsBeforeHeartbeat, 'heartbeat latency tick must not re-run buildAggregatedView');
  assert.equal(state.gatewayLatencyMs, 48);
  assert.equal(state.sessions[0].title, 'Renamed Title');
});

test('N=1 seedCachedSlicesFromState seeds profiles/sessions/unscoped groups and skips authoritative slots', () => {
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({}),
    resolvePassword: async () => '',
  });
  try {
    runtime.syncGateways([
      { id: 'gw-solo', name: 'Solo', url: 'http://127.0.0.1:8642', enabled: true, routeKind: 'direct' },
    ]);
    const state = createInitialState({ platform: 'win32' });
    state.activeGatewayId = 'gw-solo';
    state.profiles = [{ name: 'default', displayName: 'Cached Solo' }];
    state.sessions = [{ id: 's-cache', title: 'Cached Sess', preview: 'hi', model: 'm', time: '09:00', isArchived: false }];
    state.groupRooms = [
      { roomId: 'r-unscoped', name: 'Unscoped Group', members: ['default'], createdAt: 1, updatedAt: 2 },
      { roomId: 'r-other', gatewayId: 'gw-other', name: 'Other Gw Group', members: ['default'], createdAt: 1, updatedAt: 2 },
    ];

    const coord = createMultiGatewayCoordinator({
      runtime,
      getState: () => state,
      render: () => {},
    });

    assert.equal(coord.seedCachedSlicesFromState(), true);
    coord.syncSlicesToState();
    assert.equal(state.profiles.length, 1);
    assert.equal(state.profiles[0].gatewayId, 'gw-solo');
    assert.equal(state.sessions.length, 1);
    assert.equal(state.groupRooms.map((r) => r.roomId).join(','), 'r-unscoped');

    // Authoritative slice must NOT be overwritten by stale cached state
    runtime.setSlotSlice('gw-solo', {
      profiles: [{ name: 'fresh', displayName: 'Fresh' }],
    });
    assert.equal(runtime.hasAuthoritativeSlice('gw-solo'), true);
    state.profiles = [{ name: 'stale', displayName: 'Stale' }];
    assert.equal(coord.seedCachedSlicesFromState(), false);
    coord.syncSlicesToState();
    assert.equal(state.profiles[0].name, 'fresh');
  } finally {
    runtime.dispose();
  }
});

test('resolveClient(undefined) returns null when primary slot is disconnected', () => {
  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({}),
    resolvePassword: async () => '',
  });
  try {
    runtime.syncGateways([
      { id: 'gw-solo', name: 'Solo', url: 'http://127.0.0.1:8642', enabled: true, routeKind: 'direct' },
    ]);
    const state = createInitialState({ platform: 'win32' });
    state.activeGatewayId = 'gw-solo';
    const coord = createMultiGatewayCoordinator({
      runtime,
      getState: () => state,
      render: () => {},
    });
    assert.equal(coord.resolveClient(undefined), null);
    assert.equal(coord.resolveClient('gw-solo'), null);
  } finally {
    runtime.dispose();
  }
});
