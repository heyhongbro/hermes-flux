import test from 'node:test';
import assert from 'node:assert/strict';
import { createMobileShellCoordinator } from '../../dist/renderer/mobile/mobileShellCoordinator.mjs';
import { buildMobileArtifactsList, formatQuotedComposerDraft, createMobileInspectorStatusBridge } from '../../dist/renderer/mobile/mobileInspectorStatusBridge.mjs';
import { createRenderCoordinator } from '../../dist/renderer/renderCoordinator.mjs';

function createBaseState(overrides = {}) {
  return {
    platform: 'android',
    appVersion: '0.1.0',
    theme: 'obsidian-gold',
    lang: 'zh',
    gatewayConnected: true,
    gatewayConnecting: false,
    gatewayCount: 1,
    activeGatewayId: 'gw-1',
    profileName: 'default',
    profiles: [{ name: 'default', displayName: '默认中枢', isDefault: true }],
    sessions: [{ id: 's-1', title: 'Session 1', botName: 'default', timestamp: 1 }],
    groupRooms: [{ roomId: 'g-1', name: 'Core Room', members: ['default'] }],
    activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-1' },
    activeSessionId: 's-1',
    sessionSearchQuery: '',
    messages: [],
    gitDiffs: [],
    openFiles: [{ tabKey: 'gw-1:/src/main.ts', path: '/src/main.ts', content: 'export const ok = true;', isLoading: false }],
    fileTreeState: { status: 'ready', nodes: [], rootPath: '/src' },
    fileTreeExpandedPaths: new Set(),
    fileTreeFilterQuery: '',
    activeFilePath: '',
    memories: [],
    learningState: { status: 'idle' },
    learningDetail: { status: 'idle' },
    attachments: [],
    dockNotice: '',
    availableModels: ['m-1'],
    modelDetails: [{ id: 'm-1' }],
    favoriteModels: [],
    recentModels: [],
    sideAgentCapsules: [],
    isStreaming: false,
    isSettingsOpen: false,
    selectedModel: 'm-1',
    settingsMcp: { status: 'idle', data: [] },
    settingsSkills: { status: 'idle', data: [] },
    orgContainerCollapsed: { done: true },
    orgPrefs: { showDoneSection: true, showGatewayBadge: false, showRowSubtitle: true, hiddenProjectIds: [] },
    ...overrides,
  };
}

test('formatQuotedComposerDraft formats empty and existing drafts cleanly', () => {
  assert.equal(formatQuotedComposerDraft('', '   '), '');
  assert.equal(formatQuotedComposerDraft('', 'Line 1\nLine 2'), '> Line 1\n> Line 2\n\n');
  assert.equal(
    formatQuotedComposerDraft('Draft note  \n', 'Done\nOK'),
    'Draft note\n\n> Done\n> OK\n\n',
  );
  // Also cover buildMobileArtifactsList fallback extraction branch (with and without optional fields)
  const extracted = buildMobileArtifactsList(
    {
      messages: [
        {
          id: 'm1', gatewayId: 'gw-1', role: 'assistant', content: 'Output file /tmp/out.md',
          rawTimestamp: 1000, timestamp: '10:00',
          toolCalls: [{ id: 'tc1', name: 'write_file', status: 'completed', args: '{"path":"/tmp/out.md"}', rawArgs: '{}', output: 'ok' }],
          attachments: [{ id: 'att1', name: 'a.png', type: 'image/png', previewUrl: 'data:image/png;base64,AA==' }],
        },
        { id: 'm2', role: 'assistant', content: 'plain' },
      ],
    },
    {},
  );
  assert.ok(Array.isArray(extracted));
});

test('createMobileInspectorStatusBridge delegates to statusIntegration and only closes subagent mode', async () => {
  const calls = [];
  let mode = { kind: 'status' };
  const bridge = createMobileInspectorStatusBridge({
    getRightPodSnapshot: () => ({ rightPodMode: mode, subagents: [], selectedSubagent: null }),
    onOpenSubagent: (id) => { calls.push(['open', id]); mode = { kind: 'subagent', subagentId: id, returnTo: 'status' }; },
    service: { applyRightPodAction: (act) => { calls.push(['apply', act.type]); mode = { kind: 'closed' }; } },
    getRightPodActions: () => ({
      onInterruptSubagent: (id) => calls.push(['interrupt', id]),
      onSteerSubagent: async (id, text) => { calls.push(['steer', id, text]); return true; },
      onCopyText: async (text) => { calls.push(['copy', text]); return true; },
    }),
    refreshGroupStateNow: async (roomId, gw) => { calls.push(['refreshGroup', roomId, gw]); },
  });

  bridge.closeSubagentDetail();
  assert.deepEqual(calls, [], 'Must not close non-subagent pod mode');

  bridge.openSubagent('sub-1');
  bridge.interruptSubagent('sub-1');
  assert.equal(await bridge.steerSubagent('sub-1', 'go'), true);
  assert.equal(await bridge.copyText('summary'), true);
  await bridge.refreshGroupActivity('g-1', 'gw-1');
  bridge.closeSubagentDetail();
  assert.deepEqual(calls, [
    ['open', 'sub-1'],
    ['interrupt', 'sub-1'],
    ['steer', 'sub-1', 'go'],
    ['copy', 'summary'],
    ['refreshGroup', 'g-1', 'gw-1'],
    ['apply', 'back-from-subagent'],
  ]);
});

test('MobileShellCoordinator defaults to subagents, stops detail polling on leave, quotes to stage, and layers files', async () => {
  const state = createBaseState();
  const events = [];
  let podMode = { kind: 'closed' };
  const task = {
    subagentId: 'sub-1',
    parentSessionId: 's-1',
    goal: 'Check logs',
    lifecycleStatus: 'running',
    phaseHint: 'tool',
    source: 'live_event',
    toolCount: 1,
    startedAt: 1,
    updatedAt: 2,
    targetProfile: 'default',
    taskTitle: 'Check logs',
    status: 'running',
    progressPercent: 10,
    currentActionText: 'ls',
  };
  const inspectorStatusBridge = {
    getSnapshot: () => ({
      rightPodMode: podMode,
      conversationMode: state.activeFocus.type === 'group' ? 'group_room' : 'scratchpad',
      isStreaming: false,
      isFullscreen: false,
      subagents: [task],
      selectedSubagent: podMode.kind === 'subagent' ? task : null,
      selectedTranscript: null,
      selectedLogs: [],
      selectedMessages: [],
      scope: null,
      effectiveCompressionRatio: null,
    }),
    openSubagent: (id) => { events.push(['open', id]); podMode = { kind: 'subagent', subagentId: id, returnTo: 'status' }; },
    closeSubagentDetail: () => { events.push(['close']); if (podMode.kind === 'subagent') podMode = { kind: 'closed' }; },
    interruptSubagent: (id) => events.push(['interrupt', id]),
    steerSubagent: async (id, text) => { events.push(['steer', id, text]); return true; },
    copyText: async (text) => { events.push(['copy', text]); return true; },
    refreshGroupActivity: async (roomId, gw) => events.push(['refreshGroup', roomId, gw]),
  };

  let resolveOpen;
  let openCalls = 0;
  const openWorkspaceFile = () => {
    openCalls += 1;
    return openCalls === 1 ? Promise.resolve() : new Promise((r) => { resolveOpen = r; });
  };
  const coordinator = createMobileShellCoordinator({
    getState: () => state,
    render: () => events.push(['render']),
    leftRailController: {
      decorateRailProfiles: () => state.profiles,
      decorateRailGroups: () => state.groupRooms,
      decorateRailSessions: () => state.sessions,
    },
    resolveAgentAvatar: () => '',
    selectSession: async () => {},
    openBotChat: async () => {},
    openGroupRoom: async () => {},
    createNewSession: async () => null,
    renameSession: async () => {},
    pinSession: async () => {},
    archiveSession: async () => {},
    deleteSession: async () => {},
    createGroupRoom: async () => null,
    confirmGroupRename: async () => {},
    disbandGroupRoom: async () => {},
    fetchGroupRooms: async () => {},
    routeSend: async () => {},
    sendGroupMessage: async () => {},
    interruptTurn: async () => {},
    switchModel: async () => true,
    openWorkspaceFile,
    getSettingsSnapshot: () => ({
      isOpen: false,
      section: 'general',
      theme: 'obsidian-gold',
      locale: 'zh',
      fontPrefs: { uiFont: 'system', monoFont: 'jetbrains-mono', sizeScale: 'medium' },
      activityVariant: 'surf-ribbon',
      conversationWidth: 'wide',
      leftRailLayout: 'grouped',
      presenceLayout: 'stage',
      providers: { status: 'idle' },
      bots: [],
      scopedProfile: 'default',
      profiles: { status: 'ready', data: [] },
      mcp: { status: 'idle', data: [] },
      skills: { status: 'idle', data: [] },
      gateway: { url: '', username: '', hasStoredPassword: false, profileName: 'default', status: 'connected' },
      appVersion: '0.1.0',
      platform: 'android',
      busy: false,
    }),
    createSettingsActions: () => ({}),
    ensureSettingsSectionData: () => {},
    copyText: async () => true,
    inspectorStatusBridge,
  });

  const actions = coordinator.getActions();
  assert.equal(coordinator.buildSnapshot().inspectorTab, 'subagents');

  // Entering inspector resets tab back to subagents and closes any stale subagent detail
  actions.onSelectPane('inspector');
  actions.onSelectInspectorTab('artifacts');
  actions.onSelectPane('stage');
  actions.onSelectPane('inspector');
  assert.equal(coordinator.buildSnapshot().inspectorTab, 'subagents');

  // Open subagent detail -> open non-image file overlays reader WITHOUT leaving subagents tab
  actions.onOpenInspectorSubagent('sub-1');
  assert.equal(coordinator.buildSnapshot().inspectorSubagentOpen, true);
  actions.onOpenSubagentFile('/src/main.ts');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(coordinator.buildSnapshot().inspectorTab, 'subagents');
  assert.equal(coordinator.buildSnapshot().inspectorReaderOpen, true);

  // Closing subagent detail invalidates in-flight file opens from subagent detail
  actions.onCloseInspectorReader();
  actions.onOpenSubagentFile('/src/slow.ts');
  actions.onCloseInspectorSubagent();
  state.openFiles.push({ tabKey: 'gw-1:/src/slow.ts', path: '/src/slow.ts', content: 'late content', isLoading: false });
  resolveOpen();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(coordinator.buildSnapshot().inspectorReaderItem?.isLoading, true, 'Stale file completion must be ignored after closing subagent detail');
  actions.onCloseInspectorReader();
  assert.equal(coordinator.buildSnapshot().inspectorReaderOpen, false);
  actions.onOpenInspectorSubagent('sub-1');

  // Image file opens MediaLightbox instead of reader
  actions.onCloseInspectorReader();
  actions.onOpenSubagentFile('/src/shot.png');
  assert.equal(coordinator.buildSnapshot().mediaLightbox?.items[0].path, '/src/shot.png');
  coordinator.closeMediaLightbox();

  // Interrupt, steer, copy, blank quote no-op, explicitly cleared DOM textarea, and quote to stage composer
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  let mockInputVal = 'Existing note  ';
  try {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        getElementById: (id) => (id === 'mobile-stage-prompt-input' ? { value: mockInputVal } : null),
      },
    });
    actions.onInterruptInspectorSubagent('sub-1');
    assert.equal(await actions.onSteerInspectorSubagent('sub-1', 'focus'), true);
    assert.equal(await actions.onCopyInspectorSubagentText('result'), true);
    actions.onQuoteSubagentToMain('   ');
    assert.equal(coordinator.getActivePane(), 'inspector', 'Blank quote must be a no-op');
    actions.onQuoteSubagentToMain('Line A\nLine B');
    assert.equal(coordinator.getActivePane(), 'stage');
    assert.equal(coordinator.buildSnapshot().inspectorSubagentOpen, false);
    assert.equal(coordinator.buildSnapshot().stageComposerDraft?.text, 'Existing note\n\n> Line A\n> Line B\n\n');
    // Explicitly cleared DOM textarea must NOT revive previous stageComposerDraft
    actions.onSelectPane('inspector');
    actions.onOpenInspectorSubagent('sub-1');
    mockInputVal = '';
    actions.onQuoteSubagentToMain('Fresh');
    assert.equal(coordinator.buildSnapshot().stageComposerDraft?.text, '> Fresh\n\n');
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else delete globalThis.document;
  }

  // Switching away from subagents tab stops detail polling
  actions.onSelectPane('inspector');
  actions.onOpenInspectorSubagent('sub-1');
  actions.onSelectInspectorTab('diffs');
  assert.equal(podMode.kind, 'closed');

  // Group chat triggers refreshGroupActivity when entering subagents tab
  state.activeFocus = { type: 'group', roomId: 'g-1', gatewayId: 'gw-1' };
  actions.onSelectInspectorTab('subagents');
  assert.ok(events.some(([k, r, g]) => k === 'refreshGroup' && r === 'g-1' && g === 'gw-1'));

  // Blank subagent file path is a no-op; onSelectWaitingSummary closes subagent detail & switches to stage
  actions.onOpenSubagentFile('   ');
  actions.onSelectWaitingSummary({ entityType: 'session', entityId: 's-1', reason: 'approval' });
  assert.equal(coordinator.getActivePane(), 'stage');
});

test('renderCoordinator.syncRightPod re-renders mobile host on rightPod snapshot change and deduplicates identical snapshots', () => {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const mobileHost = { id: 'react-mobile-root-host', isConnected: true };
  let renderCalls = 0;
  let activePane = 'stage';
  let rightPodSnap = { rightPodMode: { kind: 'status' }, subagents: [{ subagentId: 's1', lifecycleStatus: 'running', toolCount: 1 }], selectedSubagent: null };

  try {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        getElementById: (id) => (id === 'react-mobile-root-host' ? mobileHost : null),
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { search: '?shell=mobile' } },
    });

    const rc = createRenderCoordinator({
      getState: () => ({ platform: 'android', lang: 'zh', theme: 'obsidian-gold', messages: [] }),
      messageWindowManager: { getMessageWindowStart: () => 0, getMessageWindowEnd: () => 0, computeContentOffsetPx: () => 0, computeVirtualHeightPx: () => 0, scheduleVirtualHeightSync: () => {}, markProgrammaticScroll: () => {} },
      modalInteractionController: { renderTaskModalHtml: () => '', updateModals: () => {} },
      isStreamingActiveForCurrentSession: () => false,
      resolveSessionKnownFiles: () => [],
      getTitlebarSnapshot: () => ({}),
      getRightPodSnapshot: () => rightPodSnap,
      getLeftRailSnapshot: () => ({ items: [] }),
      createLeftRailActions: () => ({}),
      getPromptNavigatorSnapshot: () => ({ entries: [] }),
      createPromptNavigatorActions: () => ({}),
      rebuildPromptEntries: () => {},
      syncPromptNavigatorMeta: () => {},
      syncPromptNavigator: () => {},
      syncReactSettings: () => {},
      ensureSettingsSectionData: () => {},
      syncAgentPresenceHost: () => {},
      syncAgentPresence: () => {},
      captureStreamAnchor: () => ({ id: null, offset: 0 }),
      applyStreamAnchor: () => {},
      stabilizeStreamAnchor: () => {},
      isStreamNearBottom: () => true,
      syncStreamBottomInset: () => {},
      settleInitialBottom: () => {},
      bindEvents: () => {},
      markProgrammaticScroll: () => {},
      syncComposerPoppers: () => {},
      syncComposerBadges: () => {},
      mobileShellCoordinator: {
        getActivePane: () => activePane,
        renderMobileShell: (host) => {
          assert.equal(host, mobileHost);
          renderCalls += 1;
        },
        dispose: () => {},
      },
    });

    // Skip mobile re-render when not on inspector pane
    rc.syncRightPod();
    assert.equal(renderCalls, 0);
    activePane = 'inspector';
    // Disconnected host is skipped cleanly
    mobileHost.isConnected = false;
    rc.syncRightPod();
    assert.equal(renderCalls, 0);
    mobileHost.isConnected = true;
    rc.syncRightPod();
    assert.equal(renderCalls, 1);
    rc.syncRightPod();
    assert.equal(renderCalls, 1, 'Identical snapshot must be deduplicated');
    rightPodSnap = { ...rightPodSnap, subagents: [{ subagentId: 's1', lifecycleStatus: 'running', toolCount: 2 }] };
    rc.syncRightPod();
    assert.equal(renderCalls, 2, 'Changed snapshot must re-render mobile host');
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else delete globalThis.document;
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    else delete globalThis.window;
  }
});
