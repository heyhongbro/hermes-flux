import assert from 'node:assert/strict';
import test from 'node:test';
import { createArtifactsMountController } from '../../dist/renderer/services/artifactsMount.mjs';
import { resolveArtifactPreviewDispatch } from '../../dist/renderer/services/artifactsPaneController.mjs';
import {
  syncInspectorFilesHost,
  syncInspectorRailChrome,
} from '../../dist/renderer/inspectorDomHelper.mjs';

function makeState(overrides = {}) {
  return {
    inspectorCollapsed: false,
    inspectorFullscreen: false,
    rightPodMode: { kind: 'files', fromStatusBar: false },
    activeInspectorTab: 'artifacts',
    artifactsFilterQuery: '',
    artifactsCategoryFilter: 'all',
    artifactsViewMode: 'list',
    artifactsSelectMode: false,
    artifactsSelectedPaths: [],
    openFiles: [],
    activeFilePath: '',
    activeFileTabKey: '',
    fileTreeCollapsed: false,
    fileTreeState: { status: 'idle' },
    fileTreeExpandedPaths: [],
    fileTreeFilterQuery: '',
    artifacts: [],
    automationSnapshot: { jobsState: { status: 'idle' } },
    ...overrides,
  };
}

test('artifactsMount controller handles snapshot, fingerprint dedupe, actions, and dispose', async () => {
  const calls = [];
  let state = makeState({ inspectorCollapsed: true });
  const deliverables = [
    {
      id: 'd1',
      kind: 'image',
      path: '/out/shot.png',
      name: 'shot.png',
      messageId: 'm1',
      source: 'turn_corroborated',
      previewUrl: 'data:image/png;base64,AA==',
      gatewayId: 'gw-1',
    },
  ];

  const fakeHost = { id: 'react-artifacts-host' };
  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: (id) => (id === 'react-artifacts-host' ? fakeHost : null),
  };

  let mountCount = 0;
  let updateCount = 0;

  try {
    const ctrl = createArtifactsMountController({
      getState: () => state,
      render: () => calls.push(['render']),
      getSessionDeliverables: () => deliverables,
      resolveMediaUrl: async (p, gw) => `resolved:${p}:${gw ?? ''}`,
      fileViewerService: {
        artifactsController: {
          setCategoryFilter: (c) => calls.push(['cat', c]),
          toggleViewMode: () => calls.push(['view']),
          toggleSelectMode: () => calls.push(['selMode']),
          toggleSelectAll: () => calls.push(['selAll']),
          toggleItemSelected: (p) => calls.push(['selItem', p]),
          resetSelection: () => calls.push(['resetSel']),
        },
        openArtifact: (p, k) => calls.push(['open', p, k]),
        downloadMedia: async (item) => { calls.push(['dlMedia', item.name]); },
        downloadBatch: async (items) => { calls.push(['dlBatch', items.length]); },
        toggleInspectorFullscreen: () => calls.push(['fs']),
        closeInspector: () => calls.push(['close']),
      },
      mountPane: (_host, _getSnap, _acts) => {
        mountCount += 1;
        return () => {
          updateCount += 1;
        };
      },
    });

    // When closed & never mounted, skip lazily
    ctrl.syncDesktopHost();
    assert.equal(mountCount, 0);

    // First open mounts once
    state = makeState({
      openFiles: [{ path: '/out/note.md', tabKey: 't1', content: '# hi' }],
      activeFileTabKey: 't1',
    });
    ctrl.syncDesktopHost();
    assert.equal(mountCount, 1);
    assert.equal(ctrl.buildSnapshot().activeFilePath, '/out/note.md');

    // Identical fingerprint does not trigger redundant update
    ctrl.syncDesktopHost();
    assert.equal(updateCount, 0);

    // State mutation triggers update
    state.artifactsFilterQuery = 'shot';
    ctrl.syncDesktopHost();
    assert.equal(updateCount, 1);

    // Exercise actions
    const acts = ctrl.getActions();
    acts.onChangeFilterQuery('next');
    assert.equal(state.artifactsFilterQuery, 'next');
    acts.onChangeCategoryFilter('image');
    acts.onToggleViewMode();
    acts.onToggleSelectMode();
    acts.onToggleSelectAll();
    acts.onToggleItemSelected('/out/shot.png');
    acts.onOpenArtifact('/out/shot.png', 'image');
    acts.onDownloadItem(deliverables[0]);
    acts.onDownloadBatch(deliverables);
    acts.onToggleFullscreen?.();
    acts.onClose();
    const resolved = await acts.resolveMediaUrl?.('/out/shot.png', 'gw-1');
    assert.equal(resolved, 'resolved:/out/shot.png:gw-1');

    assert.equal(calls.some(([k]) => k === 'cat'), true);
    assert.equal(calls.some(([k]) => k === 'dlMedia'), true);
    assert.equal(calls.some(([k]) => k === 'resetSel'), true);
    assert.equal(calls.some(([k]) => k === 'dlBatch'), true);
    assert.equal(calls.some(([k]) => k === 'close'), true);

    ctrl.dispose();
    ctrl.syncDesktopHost();
    assert.equal(mountCount, 2);

    // Missing host resets cleanly
    globalThis.document = { getElementById: () => null };
    ctrl.syncDesktopHost();
    assert.equal(mountCount, 2);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('resolveArtifactPreviewDispatch & inspectorDomHelper Option A DOM host sync', () => {
  const state = makeState({
    artifacts: [{ id: 'a1', name: '/ws/doc.html', gatewayId: 'gw-9', sessionId: 'sess-7' }],
  });
  const delivs = [
    { id: 'i1', kind: 'image', path: '/ws/pic.png', name: 'pic.png', messageId: 'm1', source: 'tool_write' },
  ];

  const imgDispatch = resolveArtifactPreviewDispatch(state, delivs, '/ws/pic.png', 'image');
  assert.equal(imgDispatch.type, 'lightbox');
  assert.equal(imgDispatch.index, 0);

  const fallbackImg = resolveArtifactPreviewDispatch(state, [], '/ws/other.png', 'image');
  assert.equal(fallbackImg.type, 'lightbox');
  assert.equal(fallbackImg.list.length, 1);

  const docDispatch = resolveArtifactPreviewDispatch(state, delivs, '/ws/doc.html', 'html');
  assert.equal(docDispatch.type, 'file');
  assert.deepEqual(docDispatch.origin, { gatewayId: 'gw-9', sessionId: 'sess-7' });

  // DOM host sync clears #flux-inspector-files-host when artifacts tab has 0 open files
  const attrs = new Map();
  const inspectEl = {
    setAttribute: (k, v) => attrs.set(k, v),
  };
  const filesHost = {
    innerHTML: '<div class="stale"></div>',
    childElementCount: 1,
  };
  const fakeRoot = {
    querySelector: (sel) => {
      if (sel === '#flux-inspector-pod') return inspectEl;
      if (sel === '#flux-inspector-files-host') return filesHost;
      return null;
    },
    querySelectorAll: () => [],
  };

  const emptyState = makeState();
  syncInspectorRailChrome(fakeRoot, emptyState, 'files', 0);
  assert.equal(attrs.get('data-inspector-tab'), 'artifacts');
  assert.equal(attrs.get('data-has-open-files'), 'false');
  assert.equal(attrs.get('data-artifacts-empty'), 'true');

  const cleared = syncInspectorFilesHost(fakeRoot, emptyState, 'files', 'prev');
  assert.equal(cleared, null);
  assert.equal(filesHost.innerHTML, '');
});
