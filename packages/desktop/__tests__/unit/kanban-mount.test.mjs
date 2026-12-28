import test from 'node:test';
import assert from 'node:assert/strict';
import {
  continueKanbanTaskInChat,
  createKanbanFeature,
  createKanbanMountController,
  formatKanbanTaskChatPrompt,
} from '../../dist/renderer/services/kanbanMount.mjs';

function makeState(overrides = {}) {
  return {
    isKanbanOpen: false,
    isAutomationOpen: false,
    inspectorFullscreen: false,
    kanbanViewMode: 'tasks',
    kanbanBucket: 'active',
    kanbanGatewayFilter: 'all',
    kanbanSelectedBoardKey: 'gw-1::default',
    kanbanSelectedTaskKey: null,
    kanbanBoards: [{ gatewayId: 'gw-1', slug: 'default', name: 'Default', isCurrent: true, assignees: ['coder'] }],
    kanbanTasksState: {
      status: 'ready',
      data: [
        {
          id: 't1',
          gatewayId: 'gw-1',
          boardSlug: 'default',
          boardName: 'Default',
          title: 'Ship kanban',
          status: 'running',
          rawStatus: 'running',
          assignee: 'coder',
          workspacePath: '/work/flux',
          branchName: 'feat/kanban',
          commentCount: 0,
          progress: { done: 1, total: 2 },
        },
      ],
    },
    kanbanDetailState: { status: 'idle' },
    kanbanLogState: { status: 'idle' },
    kanbanPendingTaskKeys: [],
    kanbanDecomposingTaskKeys: [],
    kanbanPluginUnavailableGatewayIds: [],
    kanbanOrchestrationByGateway: {},
    kanbanRosterByGateway: {},
    kanbanCapabilitiesByGateway: {},
    kanbanPendingCreateDraft: null,
    gatewayConnected: true,
    activeFocus: { type: 'bot', botName: 'default' },
    profiles: [{ name: 'coder', displayName: 'Coder', gatewayId: 'gw-1' }],
    ...overrides,
  };
}

test('formatKanbanTaskChatPrompt includes status, assignee, workspace, branch, and truncated summary', () => {
  const task = makeState().kanbanTasksState.data[0];
  const prompt = formatKanbanTaskChatPrompt(task, {
    task,
    result: 'A'.repeat(560),
    comments: [],
    runs: [],
    children: [],
    parents: [],
    attachments: [],
    childResults: [],
    events: [],
  });
  assert.match(prompt, /\[Kanban\] Ship kanban/);
  assert.match(prompt, /Status: running · Assignee: coder/);
  assert.match(prompt, /Workspace: \/work\/flux \(feat\/kanban\)/);
  assert.ok(prompt.endsWith('…'));

  const minimal = formatKanbanTaskChatPrompt({ ...task, assignee: undefined, workspacePath: undefined, branchName: undefined });
  assert.equal(minimal, '[Kanban] Ship kanban\nStatus: running');
});

test('continueKanbanTaskInChat routes mobile stage prefill and exits desktop fullscreen', async () => {
  const state = makeState({
    inspectorFullscreen: true,
    kanbanOrchestrationByGateway: {
      'gw-1': { status: 'ready', data: { gatewayId: 'gw-1', resolvedOrchestrator: 'lead' } },
    },
  });
  const events = [];
  const task = { ...state.kanbanTasksState.data[0], assignee: undefined };

  await continueKanbanTaskInChat({
    task,
    getState: () => state,
    isMobileViewport: () => true,
    openBotChat: async (p, g) => events.push(['open', p, g]),
    onOpenMobileStage: () => events.push(['stage']),
    onPrefillMobileComposer: (txt) => events.push(['prefill', txt.includes('Ship kanban')]),
    showToast: (m) => events.push(['toast', m]),
    prefillMessage: 'prefilled',
  });
  assert.deepEqual(events, [['open', 'lead', 'gw-1'], ['stage'], ['prefill', true], ['toast', 'prefilled']]);

  events.length = 0;
  await continueKanbanTaskInChat({
    task,
    getState: () => state,
    isMobileViewport: () => false,
    onExitDesktopFullscreen: () => events.push(['exit-fs']),
    openBotChat: async (p, g) => events.push(['open', p, g]),
    showToast: (m) => events.push(['toast', m]),
    prefillMessage: 'prefilled-desktop',
  });
  assert.ok(events.some((e) => e[0] === 'exit-fs'));
  assert.ok(events.some((e) => e[0] === 'open' && e[1] === 'lead' && e[2] === 'gw-1'));
});

test('createKanbanMountController fingerprints updates, mounts desktop host, and wires actions', async () => {
  const state = makeState({ isKanbanOpen: false });
  const prevDoc = globalThis.document;
  const hostEl = { id: 'react-kanban-host' };
  let activeHost = null;
  let mountedCount = 0;
  let updatedCount = 0;
  const calls = [];

  globalThis.document = {
    getElementById: (id) => (id === 'react-kanban-host' ? activeHost : null),
  };

  try {
    const svc = {
      closeWorkspace: () => calls.push('close'),
      toggleFullscreen: () => calls.push('fs'),
      selectViewMode: (m) => calls.push(['view', m]),
      selectBucket: (b) => calls.push(['bucket', b]),
      selectGatewayFilter: (g) => calls.push(['gw', g]),
      selectBoard: (b) => calls.push(['board', b]),
      selectTask: (t) => calls.push(['task', t]),
      loadTaskLog: () => calls.push('log'),
      refresh: async () => calls.push('refresh'),
      createTask: async () => ({ ok: true }),
      decomposeTask: async () => ({ ok: true }),
      abortTask: async () => ({ ok: true }),
      assignTask: async () => ({ ok: true }),
      approveTask: async () => ({ ok: true }),
      requestChanges: async () => ({ ok: true }),
      retryBlockedTask: async () => ({ ok: true }),
      startTask: async () => ({ ok: true }),
      archiveTask: async () => ({ ok: true }),
      addComment: async () => ({ ok: true }),
      loadOrchestration: async () => calls.push('loadOrch'),
      saveOrchestration: async () => ({ ok: true }),
      saveProfileDescription: async () => ({ ok: true }),
      autoDescribeProfile: async () => ({ ok: true }),
      consumePendingCreateDraft: (n) => calls.push(['consume', n]),
      dispose: () => calls.push('dispose'),
    };
    const ctrl = createKanbanMountController({
      getState: () => state,
      service: svc,
      t: (k) => k,
      showToast: (m) => calls.push(['toast', m]),
      getGatewayItems: () => [{ id: 'gw-1', name: 'Local', url: 'http://127.0.0.1:8080', enabled: true, status: 'connected' }],
      getRestTarget: (gw) => (gw === 'gw-1' ? { baseUrl: 'http://127.0.0.1:8080/' } : null),
      onOpenFile: async () => calls.push('openFile'),
      resolveMediaUrl: async () => 'http://media',
      onOpenMediaLightbox: () => calls.push('lightbox'),
      onCopyText: async () => calls.push('copy'),
      onConnectGateway: async () => calls.push('connect'),
      onOpenGatewaySettings: () => calls.push('settings'),
      mountWorkspace: () => {
        mountedCount += 1;
        return () => { updatedCount += 1; };
      },
    });

    // No host -> no-op
    ctrl.syncDesktopHost();
    assert.equal(mountedCount, 0);

    // Host present while closed -> skip mount
    activeHost = hostEl;
    ctrl.syncDesktopHost();
    assert.equal(mountedCount, 0);

    // Open -> mount once, unchanged fingerprint skips update
    state.isKanbanOpen = true;
    ctrl.syncDesktopHost();
    assert.equal(mountedCount, 1);
    ctrl.syncDesktopHost();
    assert.equal(updatedCount, 0);

    // Detail, log, orch, roster, caps mutations trigger fingerprint update
    state.kanbanDetailState = {
      status: 'ready',
      data: {
        task: state.kanbanTasksState.data[0],
        comments: [{ id: 'c1', author: 'a', body: 'hi' }],
        runs: [],
        children: [{ id: 'k1', title: 'Child', status: 'done' }],
        parents: [{ id: 'p1', title: 'Parent', status: 'running' }],
        attachments: [],
        childResults: [],
        events: [],
      },
    };
    state.kanbanLogState = { status: 'ready', data: { exists: true, sizeBytes: 4, content: 'test', truncated: false } };
    state.kanbanCapabilitiesByGateway = { 'gw-1': { orchestration: 'supported', decompose: 'supported' } };
    state.kanbanOrchestrationByGateway = { 'gw-1': { status: 'ready', data: { gatewayId: 'gw-1', orchestratorProfile: 'lead' } } };
    state.kanbanRosterByGateway = { 'gw-1': { status: 'ready', data: [{ name: 'coder', isDefault: false, description: 'dev', descriptionAuto: true, skillCount: 1 }] } };
    ctrl.syncDesktopHost();
    assert.equal(updatedCount, 1);

    // Error branches in fingerprint
    state.kanbanTasksState = { status: 'error', message: 'boom' };
    state.kanbanDetailState = { status: 'error', message: 'detail err' };
    state.kanbanLogState = { status: 'error', message: 'log err' };
    state.kanbanOrchestrationByGateway = { 'gw-1': { status: 'loading' } };
    state.kanbanRosterByGateway = { 'gw-1': { status: 'loading' } };
    ctrl.syncDesktopHost();
    assert.equal(updatedCount, 2);

    // Action wiring
    const actions = ctrl.getActions();
    const task = makeState().kanbanTasksState.data[0];
    actions.onClose();
    actions.onToggleFullscreen();
    actions.onSelectViewMode('board');
    actions.onSelectBucket('todo');
    actions.onSelectGatewayFilter('gw-1');
    actions.onSelectBoard('gw-1::default');
    actions.onSelectTask('t1');
    actions.onLoadLog(task);
    actions.onRefresh();
    await actions.onCreateTask({ title: 'X' });
    await actions.onDecomposeTask(task);
    await actions.onAbortTask(task);
    await actions.onAssignTask(task, 'coder');
    await actions.onApproveTask(task);
    await actions.onRequestChanges(task, 'fix');
    await actions.onRetryBlockedTask(task);
    await actions.onStartTask(task);
    await actions.onArchiveTask(task);
    await actions.onAddComment(task, 'yo');
    await actions.onLoadOrchestration('gw-1');
    await actions.onSaveOrchestration('gw-1', {});
    await actions.onSaveProfileDescription('gw-1', 'coder', 'd');
    await actions.onAutoDescribeProfile('gw-1', 'coder', true);
    actions.onConsumePendingCreateDraft(1);
    actions.onNotify('hello');
    actions.onOpenGatewaySettings();
    assert.equal(
      actions.buildAttachmentUrl(task, 'att 1'),
      'http://127.0.0.1:8080/api/plugins/kanban/attachments/att%201?board=default',
    );
    assert.equal(actions.buildAttachmentUrl({ ...task, gatewayId: 'missing' }, 'att1'), undefined);
    await actions.onContinueInChat(task);

    // Detach resets mounted state
    activeHost = null;
    ctrl.syncDesktopHost();
    ctrl.dispose();

    // Remount on new host & fingerprint with empty/missing fields & non-fullscreen continue
    const otherHost = { id: 'react-kanban-host-2' };
    state.isKanbanOpen = true;
    state.kanbanTasksState = { status: 'loading' };
    state.kanbanDetailState = { status: 'idle' };
    state.kanbanLogState = { status: 'idle' };
    state.kanbanOrchestrationByGateway = {};
    state.kanbanRosterByGateway = {};
    state.kanbanCapabilitiesByGateway = {};
    state.kanbanPendingCreateDraft = { title: 'd', body: 'b', mode: 'direct', nonce: 7 };
    state.inspectorFullscreen = false;
    activeHost = otherHost;
    ctrl.syncDesktopHost();
    assert.equal(mountedCount, 2);
    state.kanbanTasksState = { status: 'ready', data: [] };
    state.kanbanPendingCreateDraft = null;
    state.kanbanDetailState = { status: 'ready', data: null };
    state.kanbanLogState = { status: 'ready', data: null };
    ctrl.syncDesktopHost();
    assert.equal(updatedCount, 3);
    state.kanbanTasksState = {
      status: 'ready',
      data: [{
        id: 't2',
        gatewayId: 'gw-1',
        boardSlug: 'default',
        boardName: 'Default',
        title: 'Task 2',
        status: 'blocked',
        rawStatus: 'blocked',
        commentCount: 2,
        progress: null,
        consecutiveFailures: 2,
        lastFailureError: 'err',
        parentIds: ['p0'],
        childIds: ['c0'],
      }],
    };
    state.kanbanDetailState = {
      status: 'ready',
      data: {
        task: state.kanbanTasksState.data[0],
        comments: [],
        runs: [{ id: 'r1', status: 'done' }],
        children: [],
        parents: [],
        attachments: [{ id: 'a1', filename: 'f.md' }],
        childResults: [{ id: 'c0', title: 'C0', status: 'done' }],
        events: [],
      },
    };
    state.kanbanLogState = { status: 'ready', data: { exists: false, sizeBytes: 0, content: '', truncated: false } };
    state.kanbanOrchestrationByGateway = { 'gw-1': { status: 'ready', data: { gatewayId: 'gw-1' } } };
    state.kanbanRosterByGateway = { 'gw-1': { status: 'ready', data: [{ name: 'ops', isDefault: false, description: '', descriptionAuto: false, skillCount: 0 }] } };
    ctrl.syncDesktopHost();
    assert.equal(updatedCount, 4);
    assert.equal(formatKanbanTaskChatPrompt({ ...task, assignee: undefined, workspacePath: undefined, latestSummary: 'short' }), '[Kanban] Ship kanban\nStatus: running\n\nshort');
    await continueKanbanTaskInChat({
      task: { ...task, assignee: undefined },
      getState: () => makeState({ inspectorFullscreen: false }),
      isMobileViewport: () => false,
      showToast: () => {},
      prefillMessage: 'ok',
    });

    // createKanbanFeature wires both service and mount
    const minimalCtrl = createKanbanMountController({
      getState: () => makeState({ profiles: [{ name: 'solo' }] }),
      service: svc,
      t: (k) => k,
      showToast: () => {},
      getGatewayItems: () => [],
      onOpenGatewaySettings: () => {},
    });
    const minSnap = minimalCtrl.buildSnapshot();
    assert.equal(minSnap.gatewayConnected, true);
    assert.equal(minSnap.profiles[0].displayName, 'solo');
    assert.equal(minimalCtrl.getActions().buildAttachmentUrl, undefined);
    minimalCtrl.dispose();

    const feat = createKanbanFeature({
      getState: () => makeState(),
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      getGatewayItems: () => [{ id: 'gw-1', name: 'Local', url: 'http://127.0.0.1:8080', enabled: true, status: 'connected' }],
      getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8080' }),
      getHttpProxy: () => null,
      onOpenDesktopRightPod: () => {},
      onCloseDesktopRightPod: () => {},
      onToggleDesktopFullscreen: () => {},
      onOpenGatewaySettings: () => {},
    });
    assert.ok(feat.service);
    assert.ok(feat.mount);
    feat.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});
