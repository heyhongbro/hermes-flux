import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { createMobileShellCoordinator } from '../../dist/renderer/mobile/mobileShellCoordinator.mjs';

test('mobileShellCoordinator: 成果物批量下载、批量分享、阅读器分享与灯箱分享回调转发', async () => {
  const state = createInitialState({ platform: 'android' });
  state.activeGatewayId = 'gw2';
  state.activeFocus = { type: 'session', sessionId: 's1' };
  state.activeSessionId = 's1';
  state.messages = [
    {
      id: 'm-ts-1',
      role: 'assistant',
      rawTimestamp: 1700000100000,
      content: 'MEDIA:/out/ts-raw.png',
    },
    {
      id: 'm-ts-2',
      role: 'assistant',
      timestamp: '14:20',
      content: 'MEDIA:/out/ts-lbl.png',
    },
  ];
  state.openFiles = [
    { tabKey: 'gw2::/out/a.md', path: '/out/a.md', content: '# Hi', language: 'markdown', source: 'gateway_api' },
    { tabKey: '::/out/empty-gw.md', path: '/out/empty-gw.md', content: '# Empty', language: 'markdown', source: 'gateway_api' },
  ];
  const dlBatches = [];
  const shareFiles = [];
  const shareBatches = [];
  const coord = createMobileShellCoordinator({
    getState: () => state,
    render: () => {},
    leftRailController: {
      getSnapshot: () => ({ allProfiles: [], groupRooms: [], projects: [], folders: [], showDoneSection: false, doneLoading: false, activeFocus: { type: 'session', sessionId: 's1' } }),
      decorateRailProfiles: () => state.profiles ?? [],
      decorateRailGroups: () => state.groupRooms ?? [],
      decorateRailSessions: () => state.sessions ?? [],
    },
    resolveAgentAvatar: () => '',
    selectSession: async () => {},
    openBotChat: async () => {},
    openGroupRoom: async () => {},
    createNewSession: async () => {},
    renameSession: async () => {},
    pinSession: async () => {},
    archiveSession: async () => {},
    deleteSession: async () => {},
    createGroupRoom: async () => {},
    confirmGroupRename: async () => {},
    disbandGroupRoom: async () => {},
    fetchGroupRooms: async () => {},
    routeSend: async () => {},
    sendGroupMessage: async () => {},
    interruptTurn: async () => {},
    switchModel: async () => {},
    getSettingsSnapshot: () => ({}),
    createSettingsActions: () => ({}),
    ensureSettingsSectionData: () => {},
    copyText: async () => true,
    downloadBatch: async (items) => { dlBatches.push(items); },
    shareFile: async (p) => { shareFiles.push(p); },
    shareItems: async (items) => { shareBatches.push(items); },
  });

  const snapTs = coord.buildSnapshot();
  assert.equal(snapTs.artifacts.find((d) => d.path === '/out/ts-raw.png')?.modifiedAt, 1700000100000);
  assert.equal(snapTs.artifacts.find((d) => d.path === '/out/ts-lbl.png')?.timeLabel, '14:20');

  const actions = coord.getActions();
  actions.onShareInspectorFile?.();
  assert.equal(shareFiles.length, 0);

  // activeFocus 缺失 gatewayId 时回落 state.activeGatewayId；activeFocus.gatewayId 优先；两者均空回落 ''
  state.activeFocus = undefined;
  coord.openFileInReader('/out/a.md');
  actions.onShareInspectorFile?.();
  assert.equal(shareFiles.at(-1), 'gw2::/out/a.md');

  state.activeGatewayId = '';
  state.activeFocus = { type: 'session', sessionId: 's1', gatewayId: '' };
  coord.openFileInReader('/out/empty-gw.md');
  actions.onShareInspectorFile?.();
  assert.equal(shareFiles.at(-1), '::/out/empty-gw.md');

  coord.openFileInReader('/out/unmatched.md');
  actions.onShareInspectorFile?.();
  assert.equal(shareFiles.at(-1), '/out/unmatched.md');

  actions.onDownloadArtifacts?.([
    { id: '1', name: 'a.md', type: 'MD', path: '/out/a.md', previewUrl: 'https://cdn/a.md', size: '' },
    { id: '2', name: 'b.md', type: 'MD', path: '/out/b.md', size: '' },
  ]);
  assert.deepEqual(dlBatches, [[
    { path: '/out/a.md', src: 'https://cdn/a.md', name: 'a.md' },
    { path: '/out/b.md', src: '/out/b.md', name: 'b.md' },
  ]]);

  actions.onShareArtifacts?.([
    { id: '1', name: 'a.md', type: 'MD', path: '/out/a.md', previewUrl: 'https://cdn/a.md', size: '' },
    { id: '2', name: 'b.md', type: 'MD', path: '/out/b.md', size: '' },
  ]);
  const mediaItem = { id: 'm1', src: 'data:image/png;base64,AA==', name: 'm1.png' };
  actions.onShareMediaItem?.(mediaItem);

  assert.deepEqual(shareBatches, [
    [
      { path: '/out/a.md', src: 'https://cdn/a.md', name: 'a.md' },
      { path: '/out/b.md', src: '/out/b.md', name: 'b.md' },
    ],
    [mediaItem],
  ]);

  // 未注入 share/batch 回调时安全回退 undefined
  const coordMin = createMobileShellCoordinator({
    getState: () => state,
    render: () => {},
    leftRailController: {
      getSnapshot: () => ({ allProfiles: [], groupRooms: [], projects: [], folders: [], showDoneSection: false, doneLoading: false, activeFocus: { type: 'session', sessionId: 's1' } }),
      decorateRailProfiles: () => state.profiles ?? [],
      decorateRailGroups: () => state.groupRooms ?? [],
      decorateRailSessions: () => state.sessions ?? [],
    },
    resolveAgentAvatar: () => '',
    selectSession: async () => {},
    openBotChat: async () => {},
    openGroupRoom: async () => {},
    createNewSession: async () => {},
    renameSession: async () => {},
    pinSession: async () => {},
    archiveSession: async () => {},
    deleteSession: async () => {},
    createGroupRoom: async () => {},
    confirmGroupRename: async () => {},
    disbandGroupRoom: async () => {},
    fetchGroupRooms: async () => {},
    routeSend: async () => {},
    sendGroupMessage: async () => {},
    interruptTurn: async () => {},
    switchModel: async () => {},
    getSettingsSnapshot: () => ({}),
    createSettingsActions: () => ({}),
    ensureSettingsSectionData: () => {},
    copyText: async () => true,
  });
  const minActions = coordMin.getActions();
  assert.equal(minActions.onShareInspectorFile, undefined);
  assert.equal(minActions.onDownloadArtifacts, undefined);
  assert.equal(minActions.onShareArtifacts, undefined);
  assert.equal(minActions.onShareMediaItem, undefined);
});
