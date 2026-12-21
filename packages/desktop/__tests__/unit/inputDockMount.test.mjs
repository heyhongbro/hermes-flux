import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInputDockProps,
  buildInputDockSnapshot,
  createInputDockMountController,
  createRendererInputDockBridge,
} from '../../dist/renderer/services/inputDockMount.mjs';

function makeState(overrides = {}) {
  return {
    selectedModel: 'claude-sonnet-4',
    availableModels: ['claude-sonnet-4', 'gpt-5'],
    modelDetails: [
      { id: 'claude-sonnet-4', provider: 'anthropic', name: 'Claude Sonnet 4', displayName: 'Claude Sonnet 4' },
    ],
    modelCatalog: [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4', providerSlug: 'anthropic', providerName: 'Anthropic' }],
    currentProvider: 'anthropic',
    favoriteModels: ['claude-sonnet-4'],
    recentModels: ['gpt-5'],
    modelSearchQuery: '',
    modelMenuOpen: false,
    collapsedProviders: [],
    reasoningLevel: 'high',
    approvalMode: 'smart',
    gatewayConnected: true,
    activeEntityGatewayOffline: false,
    dockNotice: '',
    attachments: [],
    queuedMessages: [],
    composerBadges: [],
    slashItems: [],
    slashPopperOpen: false,
    mentionItems: [],
    mentionPopperOpen: false,
    followUpMode: 'queue',
    rollbackArmed: null,
    activeFocus: { type: 'session', gatewayId: 'gw-1' },
    activeSessionId: 's1',
    activeGatewayId: 'gw-1',
    ...overrides,
  };
}

test('buildInputDockSnapshot and buildInputDockProps reflect offline notice, queue projection, and rollback banner', () => {
  const state = makeState({
    gatewayConnected: true,
    activeEntityGatewayOffline: true,
    attachments: [{ id: 'a1', name: 'notes.md', type: 'file' }],
    rollbackArmed: { targetId: 'm2', removedCount: 2, anchorLabel: 'Turn 1' },
    queuedMessages: [
      { id: 'q1', text: 'first', sessionId: 's1', gatewayId: 'gw-1', source: 'local', controls: ['edit', 'steer', 'cancel'] },
      { id: 'q2', text: 'other-session', sessionId: 's-other', gatewayId: 'gw-1', source: 'local', controls: ['edit', 'steer', 'cancel'] },
    ],
  });

  const snap = buildInputDockSnapshot(state, false);
  assert.equal(snap.disabled, true);
  assert.ok(snap.notice.length > 0);
  assert.equal(snap.attachmentsCount, 1);
  assert.equal(snap.rollbackArmedHash, 'm2:2');

  const props = buildInputDockProps({
    state,
    hasDraft: false,
    isStreaming: true,
    filterState: { modelFilterTab: 'fav', modelProviderFilter: 'anthropic' },
    rollbackBanner: { removedCount: 2, anchorLabel: 'Turn 1' },
    onSelectReasoningLevel: () => {},
  });
  assert.equal(props.disabled, true);
  assert.equal(props.hasDraft, true);
  assert.equal(props.isStreaming, true);
  assert.equal(props.modelFilterTab, 'fav');
  assert.equal(props.modelProviderFilter, 'anthropic');
  assert.equal(props.queuedMessages?.length, 1);
  assert.equal(props.rollbackBanner?.removedCount, 2);
});

test('createInputDockMountController mounts once, dedupes identical fingerprints, propagates filters, and unmounts safely', () => {
  let state = makeState();
  let hasDraft = false;
  let streaming = false;
  let hostEl = { id: 'react-input-dock-host', isConnected: true };
  let mountCount = 0;
  let updateCount = 0;
  let unmountCount = 0;
  let latestSnap = null;

  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: (id) => (id === 'react-input-dock-host' ? hostEl : null),
  };

  try {
    const ctrl = createInputDockMountController({
      getState: () => state,
      getHasDraft: () => hasDraft,
      isStreamingActiveForCurrentSession: () => streaming,
      onSelectReasoningLevel: () => {},
      mountDock: (_host, getSnapshot) => {
        mountCount += 1;
        latestSnap = getSnapshot();
        return {
          update: () => {
            updateCount += 1;
            latestSnap = getSnapshot();
          },
          unmount: () => {
            unmountCount += 1;
          },
        };
      },
    });

    // Missing host returns false safely
    const savedHost = hostEl;
    hostEl = null;
    assert.equal(ctrl.syncDesktopHost(true), false);
    assert.equal(ctrl.isMounted(), false);
    hostEl = savedHost;

    // Initial mount
    assert.equal(ctrl.syncDesktopHost(true, { hasDraft: false }), true);
    assert.equal(mountCount, 1);
    assert.equal(updateCount, 0);
    assert.equal(ctrl.isMounted(), true);

    // Identical fingerprint skips update unless forced
    assert.equal(ctrl.syncDesktopHost(true, { hasDraft: false }), true);
    assert.equal(updateCount, 0);

    // Force update works even with identical fingerprint
    ctrl.setFilterState({ modelFilterTab: 'recent', modelProviderFilter: 'anthropic' });
    assert.deepEqual(ctrl.getFilterState(), { modelFilterTab: 'recent', modelProviderFilter: 'anthropic' });
    assert.equal(ctrl.syncDesktopHost(true, { force: true }), true);
    assert.equal(updateCount, 1);
    assert.equal(latestSnap.modelFilterTab, 'recent');
    assert.equal(latestSnap.modelProviderFilter, 'anthropic');

    // State change triggers incremental update without remount
    state = makeState({ reasoningLevel: 'max', modelMenuOpen: true });
    streaming = true;
    hasDraft = true;
    assert.equal(ctrl.syncDesktopHost(true, { hasDraft: true }), true);
    assert.equal(mountCount, 1);
    assert.equal(updateCount, 2);
    assert.equal(latestSnap.reasoningLevel, 'max');
    assert.equal(latestSnap.modelMenuOpen, true);
    assert.equal(latestSnap.hasDraft, true);

    state.modelCatalog[0].capabilities = { reasoning: true, reasoning_efforts: ['medium'] };
    ctrl.syncDesktopHost(true, { hasDraft: true });
    assert.equal(updateCount, 3);
    assert.equal(mountCount, 1);

    ctrl.buildProps().onProviderFilterChange('anthropic');
    assert.equal(ctrl.getFilterState().modelProviderFilter, 'anthropic');
    ctrl.buildProps().onProviderFilterChange(null);
    assert.equal(ctrl.getFilterState().modelProviderFilter, null);
    assert.equal(updateCount, 5);

    // Disconnecting unmounts synchronously
    assert.equal(ctrl.syncDesktopHost(false), true);
    assert.equal(unmountCount, 1);
    assert.equal(ctrl.isMounted(), false);

    // Reconnecting mounts cleanly again, and dispose cleans up
    assert.equal(ctrl.syncDesktopHost(true), true);
    assert.equal(mountCount, 2);
    ctrl.dispose();
    assert.equal(unmountCount, 2);
    assert.equal(ctrl.isMounted(), false);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('createRendererInputDockBridge guards re-entrant onAfterCommit and gates syncSubtree on mounted state', () => {
  const state = makeState();
  let afterCommitCalls = 0;
  const switched = [];
  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: () => null,
    querySelector: () => null,
  };

  try {
    const bridge = createRendererInputDockBridge({
      getState: () => state,
      isStreamingActiveForCurrentSession: () => false,
      switchReasoning: (level) => {
        switched.push(level);
      },
      onAfterCommit: () => {
        afterCommitCalls += 1;
        bridge.controller.buildProps().onCommitted?.();
      },
    });

    assert.equal(bridge.syncSubtree({ modelFilterTab: 'fav' }), false);
    assert.deepEqual(bridge.getFilterState(), { modelFilterTab: 'fav', modelProviderFilter: null });
    const built = bridge.controller.buildProps(false);
    built.onSelectReasoningLevel?.('low');
    assert.deepEqual(switched, ['low']);
    built.onCommitted?.();
    assert.equal(afterCommitCalls, 1);
    bridge.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});
