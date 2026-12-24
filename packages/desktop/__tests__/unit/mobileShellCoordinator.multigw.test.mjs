/**
 * MobileShellCoordinator 多网关快照：交互提示、Inspector 阅读器 tabKey/网关归属匹配
 * (packages/desktop/__tests__/unit/mobileShellCoordinator.multigw.test.mjs)
 *
 * 现有 mobile-shell-coordinator.test.mjs 已接近 1500 行上限，按 AGENTS.md 拆分本文件，
 * 专项覆盖 mobileShellCoordinator.ts:571-594 的每个分支（多网关同路径文件、tabKey 优先、
 * 反斜杠归一化、origin.gatewayId 归属过滤）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createMobileShellCoordinator } from '../../dist/renderer/mobile/mobileShellCoordinator.mjs';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
  };
}

function createHarness(overrides = {}) {
  const calls = [];
  const state = {
    platform: 'android',
    appVersion: '0.1.0',
    theme: 'obsidian-gold',
    lang: 'zh',
    gatewayConnected: true,
    gatewayConnecting: false,
    profileName: 'arch',
    sessionSearchQuery: '',
    isSettingsOpen: false,
    settingsSection: 'appearance',
    activeFocus: { type: 'session', sessionId: 's-1' },
    activeSessionId: 's-1',
    isStreaming: false,
    messages: [],
    selectedModel: 'anthropic/claude-sonnet-4',
    availableModels: ['anthropic/claude-sonnet-4'],
    modelDetails: [],
    attachments: [],
    dockNotice: '',
    artifacts: [],
    gitDiffs: [],
    openFiles: [],
    activeFilePath: '',
    fileTreeState: { status: 'idle' },
    fileTreeExpandedPaths: [],
    fileTreeFilterQuery: '',
    memories: [],
    learningState: { status: 'idle' },
    learningDetail: { status: 'idle' },
    groupRooms: [],
    profiles: [{ name: 'default', displayName: 'Default', isDefault: true }],
    sessions: [{ id: 's-1', title: 'S1', botName: 'arch' }],
    sideAgentCapsules: [],
    settingsMcp: { status: 'ready', data: [] },
    settingsSkills: { status: 'ready', data: [] },
    profilesPhase: 'ready',
    sessionsPhase: 'ready',
    botManagementDetail: null,
    ...(overrides.state || {}),
  };

  const deps = {
    getState: () => state,
    render: () => calls.push(['render']),
    leftRailController: {
      decorateRailProfiles: () => state.profiles,
      decorateRailGroups: () => state.groupRooms,
      decorateRailSessions: () => state.sessions,
    },
    resolveAgentAvatar: (name) => `fallback-av://${name || 'none'}`,
    selectSession: async () => {},
    openBotChat: async () => {},
    openGroupRoom: async () => {},
    createNewSession: async () => 'sess-created',
    renameSession: async () => {},
    pinSession: async () => {},
    archiveSession: async () => {},
    deleteSession: async () => {},
    createGroupRoom: async () => ({ room: { room_id: 'room-new' } }),
    confirmGroupRename: async () => {},
    disbandGroupRoom: async () => {},
    fetchGroupRooms: async () => {},
    routeSend: async () => {},
    sendGroupMessage: async () => {},
    interruptTurn: async () => {},
    switchModel: async () => {},
    getSettingsSnapshot: () => ({ gateway: { url: 'http://gw', username: 'u', status: 'connected' } }),
    createSettingsActions: () => ({ onClose() {} }),
    ensureSettingsSectionData: () => {},
    copyText: async () => true,
    onStageReady: () => {},
    syncReactMessageList: () => {},
    syncAgentPresenceHost: () => {},
    syncAgentPresence: () => {},
    syncStatusBarAppearance: () => {},
    getSystemPrefersDark: () => false,
    storage: createMemoryStorage(),
    now: () => Date.UTC(2026, 10, 21, 10, 0, 0),
    ...overrides,
  };

  const coordinator = createMobileShellCoordinator(deps);
  return { state, deps, calls, coordinator };
}

test('手机新建页在打开项目列表时按当前网关刷新，不切换当前会话', async () => {
  const requests = [];
  const { coordinator, state } = createHarness({ fetchProjects: async gw => { requests.push(gw); } });
  const actions = coordinator.getActions();
  actions.onOpenNewChat();
  assert.deepEqual(requests, []);
  actions.onSelectNewChatBot('arch', 'gw-b');
  await actions.onRefreshNewChatProjects('gw-b');
  assert.deepEqual(requests, ['gw-b']);
  assert.equal(state.activeSessionId, 's-1');
});

test('项目刷新后单聊与群聊只绑定当前网关仍可用的项目', async () => {
  const selected = { id: 'p-b', name: 'B', gatewayId: 'gw-b' };
  for (const [projects, expected] of [
    [[selected], 'p-b'],
    [[], undefined],
    [[{ ...selected, archived: true }], undefined],
    [[{ ...selected, gatewayId: 'gw-a' }], undefined],
  ]) {
    for (const group of [false, true]) {
      const assigned = [];
      const calls = [];
      const { coordinator, state } = createHarness({
        createNewSession: async opts => { calls.push(['createNewSession', opts]); return 'sess-created'; },
        sendGroupMessage: async () => { calls.push(['sendGroupMessage']); },
        state: { projects: [selected] },
        fetchProjects: async () => { state.projects = projects; },
        assignNewEntityContainer: async (...args) => { assigned.push(args); },
      });
      const actions = coordinator.getActions();
      actions.onOpenNewChat();
      actions.onSelectNewChatBot('arch', 'gw-b');
      if (group) actions.onSetNewChatGroupMembers(['arch', 'default'], 'gw-b');
      actions.onSelectNewChatProject('p-b');
      assert.equal(coordinator.buildSnapshot().newChatProjectId, 'p-b');
      await actions.onRefreshNewChatProjects('gw-b');
      assert.equal(coordinator.buildSnapshot().newChatProjectId, expected);
      actions.onSubmitNewChatMessage('hello');
      await new Promise(resolve => setImmediate(resolve));
      if (group) {
        assert.ok(calls.some(([key]) => key === 'sendGroupMessage'));
        assert.deepEqual(assigned, expected ? [['group', 'room-new', { projectId: expected }]] : []);
      } else {
        assert.deepEqual(calls.find(([key]) => key === 'createNewSession')[1],
          { profile: 'arch', gatewayId: 'gw-b', projectId: expected });
      }
    }
  }
});

function readItemContent(stateOverrides, item, openFiles) {
  const h = createHarness({ state: { ...stateOverrides, openFiles } });
  h.coordinator.getActions().onOpenInspectorItem(item);
  const snap = h.coordinator.buildSnapshot();
  return snap.inspectorReaderItem?.content;
}

test('multideviceHooks: 交互提示服务缺失/存在时的默认值与真实值必须严格区分', () => {
  // (a) 服务存在：key/折叠/等待摘要必须原样透传
  {
    const { coordinator } = createHarness({
      interactivePromptService: {
        getActivePromptsForCurrentFocus: () => [{ id: 'p1' }],
        getActivePromptKeyForCurrentFocus: () => 'prompt-key',
        isCollapsedForCurrentFocus: () => true,
        getBackgroundWaitingSummaries: () => ['s1'],
      },
    });
    const snap = coordinator.buildSnapshot();
    assert.deepEqual(snap.interactivePrompts, [{ id: 'p1' }]);
    assert.equal(snap.activeInteractivePromptKey, 'prompt-key');
    assert.equal(snap.interactiveDockCollapsed, true);
    assert.deepEqual(snap.backgroundWaitingSummaries, ['s1']);
  }

  // (b) 服务缺失：null / false / [] 默认值绝不可被 && 改写为 false/空数组
  {
    const { coordinator } = createHarness({ interactivePromptService: undefined });
    const snap = coordinator.buildSnapshot();
    assert.equal(snap.activeInteractivePromptKey, null);
    assert.equal(snap.interactiveDockCollapsed, false);
    assert.deepEqual(snap.backgroundWaitingSummaries, []);
  }

  // (c) 服务返回 undefined：折叠状态必须回退 false（不得回退 true）
  {
    const { coordinator } = createHarness({
      interactivePromptService: {
        getActivePromptsForCurrentFocus: () => [],
        getActivePromptKeyForCurrentFocus: () => undefined,
        isCollapsedForCurrentFocus: () => undefined,
        getBackgroundWaitingSummaries: () => undefined,
      },
    });
    const snap = coordinator.buildSnapshot();
    assert.equal(snap.activeInteractivePromptKey, null);
    assert.equal(snap.interactiveDockCollapsed, false);
    assert.deepEqual(snap.backgroundWaitingSummaries, []);
  }
});

test('multideviceHooks: Inspector 阅读器必须在路径归一化后回填 openFiles 的权威内容', () => {
  const base = {
    activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-a' },
    activeGatewayId: 'gw-a',
    gatewayCount: 1,
  };

  // 精确路径命中：必须回填 openFiles 内容，而不是提前返回 reader 自身
  assert.equal(
    readItemContent(base, { filePath: '/out/page.html', content: 'reader' }, [
      { path: '/out/page.html', content: 'files' },
    ]),
    'files',
  );

  // Windows 反斜杠路径：归一化后必须命中正斜杠 openFiles 条目
  assert.equal(
    readItemContent(base, { filePath: 'src\\win.ts', content: 'reader' }, [
      { path: 'src/win.ts', content: 'files' },
    ]),
    'files',
  );

  // 路径不匹配：不得误用 openFiles 内容
  assert.equal(
    readItemContent(base, { filePath: '/out/a.txt', content: 'reader' }, [
      { path: '/out/b.txt', content: 'files' },
    ]),
    'reader',
  );
});

test('multideviceHooks: 多网关同路径文件必须按 origin.gatewayId 归属过滤', () => {
  const item = { filePath: '/x', content: 'reader' };
  const withOrigin = (gatewayId, content) => ({ path: '/x', origin: { gatewayId }, content });

  // 单网关：不做归属过滤，跨网关同路径文件仍可命中
  assert.equal(
    readItemContent(
      { activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-b' }, activeGatewayId: 'gw-b', gatewayCount: 1 },
      item,
      [withOrigin('gw-a', 'files')],
    ),
    'files',
  );

  // 无焦点网关：不做归属过滤
  assert.equal(
    readItemContent(
      { activeFocus: { type: 'session', sessionId: 's-1' }, activeGatewayId: undefined, gatewayCount: 2 },
      item,
      [withOrigin('gw-a', 'files')],
    ),
    'files',
  );

  // 多网关且 origin 归属当前网关：必须命中
  assert.equal(
    readItemContent(
      { activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-b' }, activeGatewayId: 'gw-b', gatewayCount: 2 },
      item,
      [withOrigin('gw-b', 'files')],
    ),
    'files',
  );

  // 多网关且 origin 归属其它网关：必须拒绝，回退 reader 自身内容
  assert.equal(
    readItemContent(
      { activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-b' }, activeGatewayId: 'gw-b', gatewayCount: 2 },
      item,
      [withOrigin('gw-a', 'files')],
    ),
    'reader',
  );

  // 多网关且未记录 origin：视为本网关文件，必须命中
  assert.equal(
    readItemContent(
      { activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-b' }, activeGatewayId: 'gw-b', gatewayCount: 2 },
      item,
      [{ path: '/x', content: 'files' }],
    ),
    'files',
  );
});

test('multideviceHooks: tabKey 命中必须优先于路径兜底，且预期 tabKey 必须按网关+路径构造', () => {
  const item = { filePath: '/x', content: 'reader' };
  const base = {
    activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-b' },
    activeGatewayId: 'gw-b',
    gatewayCount: 2,
  };

  // 显式 activeFileTabKey：tabKey 精确命中优先于路径命中
  assert.equal(
    readItemContent(
      { ...base, activeFileTabKey: 'K' },
      item,
      [
        { path: '/x', content: 'byPath' },
        { path: '/other', tabKey: 'K', content: 'byKey' },
      ],
    ),
    'byKey',
  );

  // 未显式 activeFileTabKey：必须用 buildOpenFileTabKey(gatewayId, filePath) 兜底
  assert.equal(
    readItemContent(
      { ...base, activeFileTabKey: undefined },
      item,
      [
        { path: '/other', tabKey: 'gw-b::/x', content: 'byKey' },
        { path: '/x', content: 'byPath' },
      ],
    ),
    'byKey',
  );

  // 路径兜底必须跳过不匹配条目，命中后续同路径条目
  assert.equal(
    readItemContent(base, item, [
      { path: '/other', content: 'wrong' },
      { path: '/x', content: 'right' },
    ]),
    'right',
  );
});

test('MobileShellCoordinator: deliverables 时间戳透传与 share/downloadActions 全分支', async () => {
  const sharedFiles = [];
  const sharedBatches = [];
  const dlBatches = [];
  const h = createHarness({
    openWorkspaceFile: async () => {},
    downloadBatch: async (items) => dlBatches.push(items),
    shareFile: async (p) => sharedFiles.push(p),
    shareItems: async (items) => sharedBatches.push(items),
    state: {
      activeFocus: { type: 'session', sessionId: 's-1', gatewayId: 'gw-b' },
      activeGatewayId: 'gw-b',
      messages: [
        { id: 'm1', role: 'assistant', rawTimestamp: 1700000123000, content: 'MEDIA:/out/ts.png' },
        { id: 'm2', role: 'assistant', timestamp: '12:34', content: 'MEDIA:/out/label.png' },
      ],
      openFiles: [{ tabKey: 'gw-b::/out/doc.md', path: '/out/doc.md', content: 'x', source: 'gateway_api' }],
    },
  });

  const snapTs = h.coordinator.buildSnapshot();
  assert.equal(snapTs.artifacts.find((a) => a.path === '/out/ts.png')?.modifiedAt, 1700000123000);
  assert.equal(snapTs.artifacts.find((a) => a.path === '/out/label.png')?.timeLabel, '12:34');

  const acts = h.coordinator.getActions();
  // Empty inspectorReaderItem -> no-op
  acts.onShareInspectorFile?.();
  assert.equal(sharedFiles.length, 0);
  acts.onSelectPane('inspector');
  acts.onSelectInspectorTab('files');
  await acts.onOpenWorkspaceFile('/out/doc.md');
  acts.onShareInspectorFile?.();
  assert.deepEqual(sharedFiles, ['gw-b::/out/doc.md']);

  acts.onDownloadArtifacts?.([{ path: '/a', previewUrl: 'https://cdn/a', name: 'a' }, { path: '/b', name: 'b' }]);
  assert.deepEqual(dlBatches, [[{ path: '/a', src: 'https://cdn/a', name: 'a' }, { path: '/b', src: '/b', name: 'b' }]]);
  acts.onShareArtifacts?.([{ path: '/a', previewUrl: 'https://cdn/a', name: 'a' }, { path: '/b', name: 'b' }]);
  acts.onShareMediaItem?.({ src: 'https://cdn/m.png', path: '/m.png', name: 'm.png' });
  assert.equal(sharedBatches.length, 2);
});
