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

test('手机新建页按网关和 Bot 显示默认模型，选模型、换 Bot、关闭均不改原会话', () => {
  const calls = [];
  const { coordinator, state } = createHarness({
    switchModel: async model => calls.push(model),
    state: { profiles: [{ name: 'arch', gatewayId: 'a', model: 'a-model' }, { name: 'arch', gatewayId: 'b', model: 'b-model' }] },
  });
  const actions = coordinator.getActions();
  const model = () => coordinator.buildSnapshot().selectedModel;
  const previous = model();
  actions.onOpenNewChat();
  actions.onSelectNewChatBot('arch', 'b');
  assert.equal(model(), 'b-model');
  actions.onSelectModel('custom', 'provider');
  assert.equal(model(), 'custom');
  assert.equal(coordinator.buildSnapshot().currentProvider, 'provider');
  actions.onSelectNewChatBot('arch', 'a');
  assert.equal(model(), 'a-model');
  actions.onSelectNewChatBot('no-pin', 'a');
  assert.equal(model(), '');
  actions.onSelectModel('draft');
  actions.onCloseNewChat();
  assert.equal(model(), previous);
  actions.onOpenNewChat();
  actions.onSelectNewChatBot('arch', 'b');
  assert.equal(model(), 'b-model');
  assert.equal(state.selectedModel, previous);
  assert.deepEqual(calls, []);
  actions.onSetNewChatGroupMembers(['arch','another'], 'b');
  actions.onSelectModel('not-for-group');
  actions.onRefreshModels();
  actions.onSetNewChatGroupMembers(['arch'], 'a');
  assert.equal(coordinator.buildSnapshot().newChatTargetKind, 'bot');
  assert.equal(model(), 'a-model');
  actions.onSetNewChatGroupMembers([], '');
  assert.equal(coordinator.buildSnapshot().newChatGatewayId, 'a');
  assert.equal(model(), 'a-model');
  assert.deepEqual(calls, []);
});

test('手机只有显式选模型才在新会话创建后切换，确认成功后才发首句', async () => {
  for (const mode of ['default', 'manual', 'cancel', 'same-id-cancel', 'leave', 'other-bot', 'other-gw', 'reasoning']) {
    const calls = [];
    const { coordinator, state } = createHarness({
      createNewSession: async opts => {
        calls.push(['create', opts.profile]);
        state.activeSessionId = 'new';
        state.activeFocus = { type: 'session', sessionId: 'new', gatewayId: 'b' };
        if (mode === 'other-gw') state.activeFocus.gatewayId = 'other';
        if (mode === 'other-bot') state.profileName = 'other';
        state.selectedModel = mode === 'same-id-cancel' ? 'manual' : 'pin';
        return 'new';
      },
      switchModel: async (model, provider) => {
        calls.push(['switch', state.activeSessionId, model, provider]);
        if (mode === 'leave') state.activeSessionId = 'other';
        if (mode.endsWith('cancel')) return false;
        state.selectedModel = model;
        return true;
      },
      switchReasoning: async level => { calls.push(['reasoning', level]); },
      routeSend: async text => calls.push(['send', text]),
    });
    const a = coordinator.getActions();
    a.onOpenNewChat();
    a.onSelectNewChatBot('arch', 'b');
    const manual = ['manual', 'cancel', 'same-id-cancel', 'leave'].includes(mode);
    if (manual) a.onSelectModel('manual', 'local');
    if (mode === 'reasoning') a.onSelectReasoning('medium');
    assert.deepEqual(calls, []);
    a.onSubmitNewChatMessage('hello');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [
      ['create', 'arch'],
      ...(manual ? [['switch', 'new', 'manual', 'local']] : []),
      ...(mode === 'reasoning' ? [['reasoning', 'medium']] : []),
      ...(['default','manual','reasoning'].includes(mode) ? [['send', 'hello']] : []),
    ]);
    if (mode.endsWith('cancel')) assert.equal(coordinator.buildSnapshot().stageComposerDraft.text, 'hello');
  }
});

test('新建页的模型目录按目标隔离，迟到、失败、刷新都不能覆盖手选模型或原会话', async () => {
  const pending = [];
  const { coordinator, state } = createHarness({
    getModelClient: gw => ({ getModelCatalog: profile => new Promise((resolve, reject) => pending.push({ gw, profile, resolve, reject })) }),
  });
  const a = coordinator.getActions();
  const snap = () => coordinator.buildSnapshot();
  const initial = snap().selectedModel;
  a.onOpenNewChat();
  a.onSelectNewChatBot('design', 'b');
  a.onSelectNewChatBot('design', 'b');
  assert.deepEqual(pending.map(p => [p.gw, p.profile]), [[undefined,'default'], ['b','design']]);
  const data = { ok: true, models: ['one'], currentModel: 'one', currentProvider: 'p', entries: [], details: [{id: 'one', provider:'p'}] };
  pending[1].resolve(data);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snap().selectedModel, 'one');
  assert.equal(snap().currentProvider, 'p');
  assert.equal(snap().modelDetails[0].id, 'one');
  pending[0].resolve({ ...data, currentModel: 'late' });
  a.onSelectModel('chosen');
  a.onRefreshModels();
  pending[2].resolve({ok:false});
  await new Promise(resolve => setImmediate(resolve));
  a.onRefreshModels();
  pending[3].reject(new Error('offline'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snap().selectedModel, 'chosen');
  assert.deepEqual(snap().availableModels, ['one']);
  assert.equal(state.selectedModel, initial);
});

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
