import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createHookDriver, findAll, findByTestId, flushMicrotasks } from './helpers/reactHookDriver.mjs';
import { setLocale, t } from '../dist/i18n/index.js';
import {
  MobileInspectorScreen,
  MobileInspectorSubagentsPane,
  MobileWorkspaceShell,
  reduceMobileBackAction,
} from '../dist/components-react/mobile/index.js';
import { SubagentRow } from '../dist/components-react/status/SubagentRow.js';
import { SubagentDetailView } from '../dist/components-react/status/SubagentDetailView.js';
import { ConversationMessageList } from '../dist/components-react/conversation/ConversationMessageList.js';

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.props?.children);
  return '';
}

function makeTask(overrides = {}) {
  return {
    subagentId: 'sub-run-1',
    parentSessionId: 's-1',
    goal: 'Audit mobile inspector',
    lifecycleStatus: 'running',
    phaseHint: 'tool',
    source: 'live_event',
    toolCount: 3,
    lastTool: 'read_file',
    filesRead: ['packages/ui/src/a.ts'],
    filesWritten: ['packages/ui/src/b.ts'],
    startedAt: 1000,
    updatedAt: 5000,
    targetProfile: 'default',
    taskTitle: 'Audit mobile inspector',
    status: 'running',
    progressPercent: 50,
    currentActionText: 'Reading MobileInspectorScreen.tsx',
    tokensInput: 1200,
    tokensOutput: 300,
    ...overrides,
  };
}

function makeStatusSnapshot(overrides = {}) {
  return {
    rightPodMode: { kind: 'status' },
    conversationMode: 'scratchpad',
    isStreaming: true,
    isFullscreen: false,
    subject: { kind: 'agent', name: 'Hermes', profileName: 'default' },
    activeScopeKey: 'session:s-1',
    scope: null,
    effectiveCompressionRatio: null,
    subagents: [],
    selectedSubagent: null,
    selectedTranscript: null,
    selectedLogs: [],
    selectedMessages: [],
    locale: 'zh-CN',
    ...overrides,
  };
}

function makeInspectorProps(overrides = {}) {
  return {
    activeFocus: { type: 'session', sessionId: 's-1' },
    activeTab: 'subagents',
    subagentDetailOpen: false,
    subagentStatus: makeStatusSnapshot(),
    readerOpen: false,
    readerItem: null,
    artifacts: [],
    gitDiffs: [],
    openFiles: [],
    fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
    fileTreeExpandedPaths: [],
    fileTreeFilterQuery: '',
    activeFilePath: '',
    groupMembers: [],
    onSelectTab: () => {},
    onOpenSubagent: () => {},
    onCloseSubagentDetail: () => {},
    onInterruptSubagent: () => {},
    onSteerSubagent: async () => true,
    onCopySubagentText: async () => true,
    onQuoteSubagentToMain: () => {},
    onOpenSubagentFile: () => {},
    onOpenItem: () => {},
    onCloseReader: () => {},
    onCopyText: () => {},
    onLoadFileTree: () => {},
    onToggleFileTreeDir: () => {},
    onFilterFileTree: () => {},
    onOpenWorkspaceFile: () => {},
    onDownloadInspectorFile: () => {},
    ...overrides,
  };
}

test('reduceMobileBackAction prioritizes reader over subagent detail over stage', () => {
  const base = {
    activePane: 'inspector',
    hasActionSheet: false,
    hasModelSheet: false,
    hasSubagentSheet: false,
    newChatOpen: false,
    newChatStep: 'compose',
    searchOpen: false,
    settingsOpen: false,
    settingsSubpage: null,
    inspectorSubagentOpen: false,
    inspectorReaderOpen: false,
  };
  assert.deepEqual(reduceMobileBackAction(base), { handled: true, effect: 'navigatePane', nextPane: 'stage' });
  assert.deepEqual(reduceMobileBackAction({ ...base, inspectorSubagentOpen: true }), {
    handled: true,
    effect: 'closeInspectorSubagent',
  });
  assert.deepEqual(reduceMobileBackAction({ ...base, inspectorSubagentOpen: true, inspectorReaderOpen: true }), {
    handled: true,
    effect: 'closeInspectorReader',
  });
});

test('SubagentRow density="mobile" renders semantic Badge and inline 32px/44px interrupt button across tones', () => {
  setLocale('zh-CN');
  const tones = [
    ['running', 'info'],
    ['queued', 'default'],
    ['success', 'success'],
    ['danger', 'destructive'],
    ['muted', 'secondary'],
  ];
  for (const [tone] of tones) {
    const html = renderToStaticMarkup(
      React.createElement(SubagentRow, {
        density: 'mobile',
        variant: tone === 'running' ? 'active' : 'terminal',
        subagentId: `id-${tone}`,
        title: `Task ${tone}`,
        statusLabel: tone,
        tone,
        subtitle: 'detail line',
        onInspect: () => {},
        onInterrupt: tone === 'running' ? () => {} : undefined,
      }),
    );
    assert.match(html, /data-density="mobile"/);
    assert.match(html, /sp-agent-row--mobile/);
    if (tone === 'running') {
      assert.match(html, /data-testid="subagent-row-interrupt-btn"/);
      assert.match(html, /min-h-8/);
      assert.match(html, /after:-inset-y-2/);
    } else {
      assert.equal(html.includes('subagent-row-interrupt-btn'), false);
    }
  }

  let stopped = false;
  let interrupted = 0;
  let inspected = 0;
  const driver = createHookDriver();
  const view = driver.mount(() =>
    React.createElement(SubagentRow, {
      density: 'mobile',
      variant: 'active',
      subagentId: 's-act',
      title: 'Run checks',
      statusLabel: '进行中',
      tone: 'running',
      interruptPending: false,
      onInspect: () => { inspected += 1; },
      onInterrupt: () => { interrupted += 1; },
    }),
  );
  findByTestId(view.tree, 'subagent-row-interrupt-btn').props.onClick({
    stopPropagation() { stopped = true; },
  });
  assert.equal(stopped, true);
  assert.equal(interrupted, 1);
  assert.equal(inspected, 0);
  findAll(view.tree, (n) => n.type === 'button' && n.props.className?.includes('status-row__main--mobile'))[0].props.onClick();
  assert.equal(inspected, 1);
  view.unmount();

  const roHtml = renderToStaticMarkup(
    React.createElement(SubagentRow, {
      density: 'mobile',
      variant: 'room_member',
      title: 'Reviewer',
      statusLabel: '进行中',
      tone: 'running',
    }),
  );
  assert.match(roHtml, /status-row__main--readonly/);
  assert.equal(roHtml.includes('status-row__chevron'), false);
});

test('MobileInspectorSubagentsPane covers empty, active+terminal collapse, focus reset, synthetic ID, sync error, and group modes', () => {
  setLocale('zh-CN');
  const emptyHtml = renderToStaticMarkup(
    React.createElement(MobileInspectorSubagentsPane, {
      focusKey: 'session:s-1',
      isGroup: false,
      statusSnapshot: makeStatusSnapshot({ listSyncError: 'Sync timeout' }),
      groupMembers: [],
    }),
  );
  assert.match(emptyHtml, /data-testid="mobile-subagents-empty"/);
  assert.match(emptyHtml, /data-testid="mobile-subagents-sync-error"/);
  assert.ok(emptyHtml.includes(t('mobile.inspector.emptySubagentsHint')));

  const activeTask = makeTask({ subagentId: 'sub-a', startedAt: 2000, goal: 'Active A' });
  const synTask = makeTask({ subagentId: 'deleg:syn:0', startedAt: 1000, lifecycleStatus: 'queued', goal: 'Pending ID' });
  const doneTask = makeTask({
    subagentId: 'sub-done',
    lifecycleStatus: 'completed',
    status: 'completed',
    completedAt: 9000,
    goal: 'Finished B',
    summary: 'All good',
  });

  let focusKey = 'session:s-1';
  let tasks = [activeTask, synTask, doneTask];
  const opened = [];
  const interrupted = [];
  const driver = createHookDriver();
  const view = driver.mount(() =>
    React.createElement(MobileInspectorSubagentsPane, {
      focusKey,
      isGroup: false,
      statusSnapshot: makeStatusSnapshot({ subagents: tasks, listSyncError: 'Partial sync error' }),
      groupMembers: [],
      onOpenSubagent: (id) => opened.push(id),
      onInterruptSubagent: (id) => interrupted.push(id),
    }),
  );

  // Active tasks present -> terminal collapsed by default, synthetic ID hides interrupt
  assert.ok(findByTestId(view.tree, 'mobile-subagents-sync-error'));
  assert.ok(findByTestId(view.tree, 'mobile-subagents-active-section'));
  assert.equal(findByTestId(view.tree, 'mobile-subagents-terminal-toggle').props['aria-expanded'], false);
  const interruptBtns = findAll(view.tree, (n) => n.props?.['data-testid'] === 'subagent-row-interrupt-btn');
  assert.equal(interruptBtns.length, 1, 'Synthetic deleg: ID must hide row interrupt button');
  interruptBtns[0].props.onClick({ stopPropagation() {} });
  assert.deepEqual(interrupted, ['sub-a']);
  const activeRows = findAll(
    findByTestId(view.tree, 'mobile-subagents-active-section'),
    (n) => n.type === 'button' && n.props?.className?.includes('status-row__main--mobile'),
  );
  activeRows[0].props.onClick();
  activeRows[1].props.onClick();
  assert.deepEqual(opened, ['deleg:syn:0', 'sub-a']);

  // Expand terminal section manually -> toggle becomes true
  findByTestId(view.tree, 'mobile-subagents-terminal-toggle').props.onClick();
  view.rerender();
  assert.equal(findByTestId(view.tree, 'mobile-subagents-terminal-toggle').props['aria-expanded'], true);
  assert.ok(textOf(findByTestId(view.tree, 'mobile-subagents-terminal-section')).includes('Finished B'));

  // Switch focusKey -> manual toggle resets back to collapsed (active > 0)
  focusKey = 'session:s-2';
  view.rerender();
  assert.equal(findByTestId(view.tree, 'mobile-subagents-terminal-toggle').props['aria-expanded'], false);

  // Only terminal tasks -> expanded by default
  tasks = [doneTask];
  focusKey = 'session:s-3';
  view.rerender();
  assert.equal(findByTestId(view.tree, 'mobile-subagents-active-section'), null);
  assert.equal(findByTestId(view.tree, 'mobile-subagents-terminal-toggle').props['aria-expanded'], true);
  assert.ok(textOf(findByTestId(view.tree, 'mobile-subagents-summary')).includes(t('statusPod.subagentsTotalBadge', { total: '1' })));
  view.unmount();

  // Group mode: live memberActivity (with tool, roundIndex, and neither) + blocked badge + error
  const groupLiveHtml = renderToStaticMarkup(
    React.createElement(MobileInspectorSubagentsPane, {
      focusKey: 'group:g-1',
      isGroup: true,
      statusSnapshot: makeStatusSnapshot({
        conversationMode: 'group_room',
        scope: {
          scopeKey: 'group:g-1',
          cwd: '',
          usage: null,
          breakdown: { status: 'idle', categories: [], contextFiles: [], contextUsed: null, contextMax: null, contextPercent: null, contextEstimated: false, updatedAt: 0 },
          groupError: 'Poll warning',
          groupState: {
            roomId: 'g-1',
            name: 'Core',
            routing: 'round_robin',
            memberCount: 3,
            running: true,
            working: true,
            blocked: true,
            memberActivity: [
              { memberId: 'm1', displayName: 'Architect', handle: 'arch', status: 'tool_calling', roundIndex: 2, tool: 'read_file', startedAt: 1000 },
              { memberId: 'm2', displayName: 'QA', handle: 'qa', status: 'completed', roundIndex: 1, startedAt: 500 },
              { memberId: 'm3', displayName: 'Ops', handle: 'ops', status: 'idle', roundIndex: null, startedAt: 400 },
            ],
            updatedAt: 2000,
          },
        },
      }),
      groupMembers: [{ name: 'arch', displayName: 'Architect' }],
    }),
  );
  assert.match(groupLiveHtml, /mobile-group-error/);
  assert.ok(groupLiveHtml.includes(t('statusPod.groupBlocked')));
  assert.ok(groupLiveHtml.includes('read_file'));
  assert.ok(groupLiveHtml.includes('Architect'));
  assert.ok(groupLiveHtml.includes('Ops'));

  // Active & terminal fallback titles (no goal, no taskTitle) and no onOpenSubagent handler
  const fallbackTitlesHtml = renderToStaticMarkup(
    React.createElement(MobileInspectorSubagentsPane, {
      focusKey: 'session:fallback',
      isGroup: false,
      statusSnapshot: makeStatusSnapshot({
        subagents: [
          makeTask({ subagentId: 'q-only', lifecycleStatus: 'queued', goal: '', taskTitle: '', tokensInput: 0, tokensOutput: 0, currentActionText: '', lastTool: '' }),
          makeTask({ subagentId: 't-only', lifecycleStatus: 'failed', goal: '', taskTitle: '', error: '', summary: '', lastTool: '', tokensInput: 0, tokensOutput: 0 }),
        ],
      }),
      groupMembers: [],
    }),
  );
  assert.ok(fallbackTitlesHtml.includes('q-only'));
  assert.equal(fallbackTitlesHtml.includes('flux-pc-canvas'), false, 'Queued-only list must not show running ActivityIndicator');
  const termOnlyFallbackHtml = renderToStaticMarkup(
    React.createElement(MobileInspectorSubagentsPane, {
      focusKey: 'session:fallback-term',
      isGroup: false,
      statusSnapshot: makeStatusSnapshot({
        subagents: [
          makeTask({ subagentId: 't-only', lifecycleStatus: 'failed', goal: '', taskTitle: '', error: '', summary: '', lastTool: '', tokensInput: 0, tokensOutput: 0 }),
        ],
      }),
      groupMembers: [],
    }),
  );
  assert.ok(termOnlyFallbackHtml.includes('t-only'));

  // Group static fallback & empty
  const groupFallbackHtml = renderToStaticMarkup(
    React.createElement(MobileInspectorSubagentsPane, {
      focusKey: 'group:g-2',
      isGroup: true,
      statusSnapshot: makeStatusSnapshot({
        scope: {
          scopeKey: 'group:g-2',
          cwd: '',
          usage: null,
          breakdown: { status: 'idle', categories: [], contextFiles: [], contextUsed: null, contextMax: null, contextPercent: null, contextEstimated: false, updatedAt: 0 },
          groupState: { roomId: 'g-2', name: 'Quiet', routing: '', memberCount: 1, running: false, working: false, blocked: false, memberActivity: [], updatedAt: 1 },
        },
      }),
      groupMembers: [{ name: 'arch', displayName: 'ArchBot' }],
    }),
  );
  assert.ok(groupFallbackHtml.includes(t('statusPod.groupMembersEmpty')));
  assert.ok(groupFallbackHtml.includes('ArchBot'));

  const groupEmptyHtml = renderToStaticMarkup(
    React.createElement(MobileInspectorSubagentsPane, {
      focusKey: 'group:g-3',
      isGroup: true,
      statusSnapshot: makeStatusSnapshot(),
      groupMembers: [],
    }),
  );
  assert.match(groupEmptyHtml, /mobile-inspector-members-empty/);
});

test('MobileInspectorScreen renders [Agents|Outputs|Diffs|Files] and layers SubagentDetailView beneath Reader', async () => {
  setLocale('en-US');
  const backCalls = [];
  const fileCalls = [];
  const task = makeTask();
  const status = makeStatusSnapshot({
    rightPodMode: { kind: 'subagent', subagentId: 'sub-run-1', returnTo: 'status' },
    subagents: [task],
    selectedSubagent: task,
    selectedTranscript: { status: 'ready', rows: [], nextCursor: null, running: true, available: true, transcriptUnsupported: false, updatedAt: 1 },
  });

  const driver = createHookDriver({}, { shallowComponents: [ConversationMessageList] });
  const view = driver.mount(() =>
    React.createElement(
      MobileInspectorScreen,
      makeInspectorProps({
        subagentDetailOpen: true,
        subagentStatus: status,
        readerOpen: true,
        readerItem: { kind: 'files', title: 'b.ts', filePath: 'packages/ui/src/b.ts', content: 'export const x = 1;' },
        onCloseSubagentDetail: () => backCalls.push('close-detail'),
        onOpenSubagentFile: (fp) => fileCalls.push(fp),
      }),
    ),
  );

  const tabs = findAll(view.tree, (n) => n.type === 'button' && n.props?.role === 'tab');
  assert.deepEqual(tabs.map((tab) => textOf(tab)), ['Agents', 'Outputs', 'Diffs', 'Files']);
  assert.equal(tabs[0].props['aria-selected'], true);

  const detailLayer = findByTestId(view.tree, 'mobile-inspector-subagent-detail');
  assert.equal(detailLayer.props['data-open'], 'true');
  assert.equal(findByTestId(view.tree, 'subagent-fullscreen-btn'), null, 'Mobile detail must omit desktop fullscreen button');
  assert.equal(findByTestId(view.tree, 'subagent-close-btn'), null, 'Mobile detail must omit desktop close button');
  assert.equal(findByTestId(view.tree, 'subagent-stream-canvas').props['data-gesture-ignore'], 'pan-x');

  findByTestId(view.tree, 'subagent-back-btn').props.onClick();
  assert.deepEqual(backCalls, ['close-detail']);

  const fileChips = findAll(view.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('status-file-chip'));
  assert.ok(fileChips.length >= 1);
  fileChips[0].props.onClick();
  assert.deepEqual(fileCalls, ['packages/ui/src/b.ts']);
  view.unmount();

  // Active steer + terminal copy/quote in SubagentDetailView density="mobile"
  const steered = [];
  const copied = [];
  const quoted = [];
  const activeDriver = createHookDriver({}, { shallowComponents: [ConversationMessageList] });
  const activeView = activeDriver.mount(() =>
    React.createElement(SubagentDetailView, {
      density: 'mobile',
      snapshot: status,
      actions: {
        onClose: () => {},
        onToggleFullscreen: () => {},
        onOpenFilesAtPath: () => {},
        onOpenSubagent: () => {},
        onBackToStatus: () => {},
        onInterruptSubagent: () => {},
        onSteerSubagent: async (id, text) => { steered.push([id, text]); return true; },
        onLoadBreakdown: () => {},
        onCopyText: async (text) => { copied.push(text); return true; },
        onQuoteToMain: (text) => quoted.push(text),
      },
    }),
  );
  findByTestId(activeView.tree, 'subagent-steer-input').props.onChange({ target: { value: 'Check mobile layout' } });
  activeView.rerender();
  findAll(activeView.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  await flushMicrotasks();
  assert.deepEqual(steered, [['sub-run-1', 'Check mobile layout']]);
  activeView.unmount();

  const doneTask = makeTask({
    subagentId: 'sub-done-1',
    lifecycleStatus: 'completed',
    status: 'completed',
    completedAt: 9000,
    summary: 'Done summary',
  });
  const termDriver = createHookDriver({}, { shallowComponents: [ConversationMessageList] });
  const termView = termDriver.mount(() =>
    React.createElement(SubagentDetailView, {
      density: 'mobile',
      snapshot: makeStatusSnapshot({
        rightPodMode: { kind: 'subagent', subagentId: 'sub-done-1', returnTo: 'status' },
        subagents: [doneTask],
        selectedSubagent: doneTask,
        selectedMessages: [{ id: 'm1', role: 'assistant', content: 'Finished', displayKind: 'assistant' }],
      }),
      actions: {
        onClose: () => {},
        onToggleFullscreen: () => {},
        onOpenFilesAtPath: () => {},
        onOpenSubagent: () => {},
        onBackToStatus: () => {},
        onInterruptSubagent: () => {},
        onSteerSubagent: async () => false,
        onLoadBreakdown: () => {},
        onCopyText: async (text) => { copied.push(text); return true; },
        onQuoteToMain: (text) => quoted.push(text),
      },
    }),
  );
  findByTestId(termView.tree, 'subagent-copy-summary-btn').props.onClick();
  await flushMicrotasks();
  findByTestId(termView.tree, 'subagent-quote-btn').props.onClick();
  assert.deepEqual(copied, ['Done summary']);
  assert.ok(quoted[0].includes('Done summary'));
  termView.unmount();

  // Cover all badgeVariantForTone branches in SubagentDetailView (queued / failed / interrupted)
  for (const statusName of ['queued', 'failed', 'interrupted']) {
    const tState = makeTask({ subagentId: `s-${statusName}`, lifecycleStatus: statusName, status: statusName });
    const h = renderToStaticMarkup(
      React.createElement(SubagentDetailView, {
        density: 'mobile',
        snapshot: makeStatusSnapshot({
          rightPodMode: { kind: 'subagent', subagentId: tState.subagentId, returnTo: 'status' },
          subagents: [tState],
          selectedSubagent: tState,
        }),
        actions: {
          onClose: () => {}, onToggleFullscreen: () => {}, onOpenFilesAtPath: () => {},
          onOpenSubagent: () => {}, onBackToStatus: () => {}, onInterruptSubagent: () => {},
          onSteerSubagent: async () => false, onLoadBreakdown: () => {},
          onCopyText: async () => true, onQuoteToMain: () => {},
        },
      }),
    );
    assert.match(h, /subagent-detail-window--mobile/);
  }

  // Cover MobileInspectorScreen fallback onOpenWorkspaceFile + empty filePath no-op + MobileWorkspaceShell closeInspectorSubagent back action
  const wsFallbackCalls = [];
  const fbDriver = createHookDriver({}, { shallowComponents: [ConversationMessageList] });
  const fbView = fbDriver.mount(() =>
    React.createElement(
      MobileInspectorScreen,
      makeInspectorProps({
        subagentDetailOpen: true,
        subagentStatus: status,
        onOpenSubagentFile: undefined,
        onCopySubagentText: undefined,
        onOpenWorkspaceFile: (fp) => wsFallbackCalls.push(fp),
      }),
    ),
  );
  const fbChips = findAll(fbView.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('status-file-chip'));
  fbChips[0].props.onClick();
  assert.deepEqual(wsFallbackCalls, ['packages/ui/src/b.ts']);
  fbView.unmount();

  const listeners = new Map();
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let closedViaBack = 0;
  try {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        addEventListener: (ev, fn) => listeners.set(ev, fn),
        removeEventListener: (ev) => listeners.delete(ev),
      },
    });
    const shDriver = createHookDriver();
    const shView = shDriver.mount(() =>
      React.createElement(MobileWorkspaceShell, {
        snapshot: {
          platform: 'android', theme: 'obsidian-gold', appearancePref: 'dark', locale: 'zh',
          gatewayConnected: true, gatewayConnecting: false,
          homeModel: { isMultiGateway: false, showGatewayBadge: false, showRowSubtitle: true, searchQuery: '', isSearching: false, botsSection: { key: 'bots', titleKey: 'mobile.section.bots', isCollapsed: false, effectiveExpanded: true, headerStatus: null, items: [] }, projectSections: [], folderSections: [], groupsSection: { key: 'groups', titleKey: 'mobile.section.groups', isCollapsed: false, effectiveExpanded: true, headerStatus: null, items: [] }, sessionsSection: { key: 'sessions', titleKey: 'mobile.section.sessions', isCollapsed: false, effectiveExpanded: true, headerStatus: null, items: [] }, doneSection: { key: 'done', titleKey: 'mobile.home.sectionDone', showSection: false, isCollapsed: true, effectiveExpanded: false, loading: false, error: '', items: [] }, showDoneSection: false, profilesPhase: 'ready', sessionsPhase: 'ready', hasAnyResult: false },
          homeTab: 'chats', allProfiles: [], groupAvatars: [], activePane: 'inspector', searchOpen: false, searchQuery: '',
          newChatOpen: false, newChatStep: 'compose', newChatTargetKind: 'bot', newChatTargetBot: 'default', newChatGroupMembers: [], newChatGroupName: '',
          settingsOpen: false, settingsSubpage: null, botSubpage: null,
          settingsSnapshot: { theme: 'obsidian-gold', fontPrefs: { sizeScale: 'medium' }, gateways: [], gateway: { url: 'http://x', status: 'connected' }, providerViews: { status: 'idle', data: [] }, providers: { status: 'idle' }, mcp: { status: 'idle', data: [] }, skills: { status: 'idle', data: [] }, profiles: { status: 'ready', data: [] }, projects: { status: 'idle', data: [] }, botManagement: { status: { status: 'idle' }, activeBotId: '', roster: [], activeDetail: null, availableModels: [], isBusy: false, wizard: { open: false, busy: false, draft: {} }, exitPrompt: null } },
          activeFocus: { type: 'session', sessionId: 's-1' }, activeSessionId: 's-1', activeBotName: 'default', activeBotDisplayName: 'Hermes',
          isStreaming: false, messagesCount: 0, selectedModel: 'm', availableModels: [], modelDetails: [], attachments: [], dockNotice: '',
          inspectorTab: 'subagents', inspectorSubagentOpen: true, inspectorReaderOpen: false, inspectorReaderItem: null,
          artifacts: [], gitDiffs: [], openFiles: [], fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
          fileTreeExpandedPaths: [], fileTreeFilterQuery: '', activeFilePath: '', memories: [],
          learningState: { status: 'idle' }, learningDetail: { status: 'idle' }, groupMembers: [],
          subagentSheet: null, actionSheet: null, sideAgentCapsules: [],
        },
        actions: {
          onCloseInspectorSubagent: () => { closedViaBack += 1; },
          onSelectPane: () => {}, onSelectHomeTab: () => {}, onSelectBotSubpage: () => {}, onOpenSettingsSubpage: () => {},
          onSelectBot: () => {}, onSelectGroup: () => {}, onSelectSession: () => {}, onToggleSection: () => {},
          onOpenSearch: () => {}, onCloseSearch: () => {}, onSearchChange: () => {}, onOpenActionSheet: () => {},
          onCloseActionSheet: () => {}, onActionOpen: () => {}, onActionRename: () => {}, onActionPin: () => {},
          onActionArchive: () => {}, onActionDelete: () => {}, onActionDisband: () => {}, onOpenNewChat: () => {},
          onCloseNewChat: () => {}, onSetNewChatStep: () => {}, onSelectNewChatBot: () => {}, onSetNewChatGroupMembers: () => {},
          onSetNewChatGroupName: () => {}, onSubmitNewChatMessage: () => {}, onSendMessage: () => {}, onInterruptTurn: () => {},
          onSelectModel: () => {}, onOpenAttachmentPicker: () => {}, onRemoveAttachment: () => {}, onOpenSubagentSheet: () => {},
          onCloseSubagentSheet: () => {}, onSelectInspectorTab: () => {}, onOpenInspectorItem: () => {}, onCloseInspectorReader: () => {},
          onCopyInspectorText: () => {}, onLoadFileTree: () => {}, onToggleFileTreeDir: () => {}, onFilterFileTree: () => {},
          onOpenWorkspaceFile: () => {}, onDownloadInspectorFile: () => {}, onRefreshLearning: () => {}, onLoadLearningDetail: () => {},
          onOpenSettings: () => {}, onCloseSettings: () => {}, onSelectSettingsSubpage: () => {}, onSetAppearancePreference: () => {},
          settingsActions: {},
        },
      }),
    );
    listeners.get('hermes-mobile-back')?.({ preventDefault() {} });
    assert.equal(closedViaBack, 1);
    shView.unmount();
  } finally {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    else delete globalThis.window;
  }
  setLocale('zh-CN');
});
