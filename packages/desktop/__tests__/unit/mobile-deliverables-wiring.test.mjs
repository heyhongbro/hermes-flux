import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { createMobileShellCoordinator } from '../../dist/renderer/mobile/mobileShellCoordinator.mjs';

test('mobileShellCoordinator: 成果物批量下载、批量分享、阅读器分享与灯箱分享回调转发', async () => {
  const state = createInitialState({ platform: 'android' });
  state.openFiles = [{ tabKey: 'gw::/out/a.md', path: '/out/a.md', content: '# Hi', language: 'markdown', source: 'gateway_api' }];
  const dlBatches = [];
  const shareFiles = [];
  const shareBatches = [];
  const coord = createMobileShellCoordinator({
    getState: () => state,
    render: () => {},
    leftRailController: { getSnapshot: () => ({ allProfiles: [], groupRooms: [], projects: [], folders: [], showDoneSection: false, doneLoading: false, activeFocus: { type: 'session', sessionId: 's1' } }) },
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

  const actions = coord.getActions();
  actions.onShareInspectorFile?.();
  coord.openFileInReader('/out/a.md');
  actions.onShareInspectorFile?.();
  actions.onDownloadArtifacts?.([{ id: '1', name: 'a.md', type: 'MD', path: '/out/a.md', size: '' }]);
  actions.onShareArtifacts?.([{ id: '1', name: 'a.md', type: 'MD', path: '/out/a.md', size: '' }]);
  actions.onShareMediaItem?.({ id: 'm1', src: 'data:image/png;base64,AA==', name: 'm1.png' });

  assert.equal(shareFiles.length, 1);
  assert.equal(dlBatches.length, 1);
  assert.equal(shareBatches.length, 2);

  // 未注入 share/batch 回调时安全回退 undefined
  const coordMin = createMobileShellCoordinator({
    getState: () => state,
    render: () => {},
    leftRailController: { getSnapshot: () => ({ allProfiles: [], groupRooms: [], projects: [], folders: [], showDoneSection: false, doneLoading: false, activeFocus: { type: 'session', sessionId: 's1' } }) },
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
