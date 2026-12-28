/**
 * FileViewerService 预览作用域推导与成果物面板委托补充单测
 * (packages/desktop/__tests__/unit/fileViewerService.extra.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createFileViewerService } from '../../dist/renderer/services/fileViewerService.mjs';

test('fileViewerService: 富文档 initialScopeRoot 计算与多网关 projectRoots 隔离', async () => {
  const openedContents = {
    '/opt/data/proj-a/docs/guide.md': '# Guide',
    '/opt/data/proj-a/docs/page.html': '<h1>Hi</h1>',
    '/opt/data/proj-b/docs/sub.htm': '<h1>Htm</h1>',
    '/opt/data/proj-a/docs/chart.svg': '<svg></svg>',
    '/opt/data/proj-a/docs/notes.markdown': '# MD',
    '/opt/data/proj-a/src/app.ts': 'export const x = 1;',
  };
  const state = {
    inspectorCollapsed: true,
    inspectorFullscreen: false,
    activeInspectorTab: 'files',
    activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gw-a' },
    activeGatewayId: 'gw-a',
    activeSessionId: 's1',
    gatewayCount: 2,
    activeFilePath: '',
    fileViewMode: 'raw',
    fileShowLineNumbers: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    openFiles: [],
    artifacts: [],
    sessionCwds: {},
    projects: [
      { id: 'p-arch', path: '/opt/data/arch-only', archived: true, gatewayId: 'gw-a' },
      { id: 'p-empty', path: '', archived: false, gatewayId: 'gw-a' },
      { id: 'p-b', path: '/opt/data/proj-b', archived: false, gatewayId: 'gw-b' },
      { id: 'p-a', path: '/opt/data/proj-a', archived: false, gatewayId: 'gw-a' },
    ],
    gatewayUrl: '',
    messages: [],
  };

  const svc = createFileViewerService({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => ({
      readFile: async (p) => openedContents[p.split('?')[0]] ?? null,
    }),
    getGatewayClient: () => null,
    safeCopyText: async () => true,
    t: (k) => k,
  });

  // 1. Rich doc extensions (.md / .html / .htm / .svg / .markdown) derive workspaceRoot; archived & cross-gw excluded
  for (const docPath of [
    '/opt/data/proj-a/docs/guide.md?v=1#top',
    '/opt/data/proj-a/docs/page.html',
    '/opt/data/proj-a/docs/chart.svg',
    '/opt/data/proj-a/docs/notes.markdown',
  ]) {
    await svc.handleOpenFilePreview(docPath);
    const opened = state.openFiles.find((f) => f.path === docPath);
    assert.equal(opened?.preview?.workspaceRoot, '/opt/data/proj-a', `${docPath} should scope to /opt/data/proj-a`);
  }

  // gw-b project must NOT match while focused on gw-a when gatewayCount >= 2 -> falls back to doc dir
  await svc.handleOpenFilePreview('/opt/data/proj-b/docs/sub.htm');
  assert.equal(
    state.openFiles.find((f) => f.path === '/opt/data/proj-b/docs/sub.htm')?.preview?.workspaceRoot,
    '/opt/data/proj-b/docs',
  );

  // Single gateway ignores mismatched project.gatewayId and matches /opt/data/proj-b; archived project stays excluded
  state.gatewayCount = 1;
  state.openFiles = [];
  await svc.handleOpenFilePreview('/opt/data/proj-b/docs/sub.htm');
  assert.equal(
    state.openFiles.find((f) => f.path === '/opt/data/proj-b/docs/sub.htm')?.preview?.workspaceRoot,
    '/opt/data/proj-b',
  );
  await svc.handleOpenFilePreview('/opt/data/arch-only/docs/x.md');
  assert.equal(
    state.openFiles.find((f) => f.path === '/opt/data/arch-only/docs/x.md')?.preview?.workspaceRoot,
    '/opt/data/arch-only/docs',
  );

  // Non-rich source file (.ts) must NOT compute initialPreview
  await svc.handleOpenFilePreview('/opt/data/proj-a/src/app.ts');
  assert.equal(state.openFiles.find((f) => f.path === '/opt/data/proj-a/src/app.ts')?.preview, undefined);

  // Switch between kanban, automation, and preview right-rail tabs
  state.rightPodMode = { kind: 'status' };
  svc.toggleInspectorRailTab('kanban');
  assert.equal(state.activeInspectorTab, 'kanban');
  assert.equal(state.isKanbanOpen, true);
  assert.equal(state.isAutomationOpen, false);
  svc.toggleInspectorRailTab('automation');
  assert.equal(state.activeInspectorTab, 'automation');
  assert.equal(state.isAutomationOpen, true);
  assert.equal(state.isKanbanOpen, false);
  svc.toggleInspectorRailTab('kanban');
  assert.equal(state.isKanbanOpen, true);
  svc.toggleInspectorRailTab('preview');
  assert.equal(state.isKanbanOpen, false);
  assert.equal(state.isAutomationOpen, false);
  // Same tab while files mode & open collapses inspector
  state.rightPodMode = { kind: 'files' };
  state.inspectorCollapsed = false;
  svc.toggleInspectorRailTab('preview');
  assert.equal(state.inspectorCollapsed, true);
  // Re-open artifacts & kanban & automation while already in files mode
  svc.toggleInspectorRailTab('artifacts');
  assert.equal(state.activeInspectorTab, 'artifacts');
  svc.toggleInspectorRailTab('kanban');
  assert.equal(state.isKanbanOpen, true);
  svc.toggleInspectorRailTab('automation');
  assert.equal(state.isAutomationOpen, true);
  assert.equal(state.isKanbanOpen, false);
  svc.toggleInspectorRailTab('artifacts');
  assert.equal(state.isAutomationOpen, false);
});

test('fileViewerService: 成果物面板事件委托（灯箱画像/空列表回退/跨网关 origin 透传）与传输封装', async () => {
  const lightboxCalls = [];
  const batchCalls = [];
  const shareCalls = [];
  const delivs = [
    { id: 'd2', path: '/out/b.html', name: 'b.html', kind: 'html', gatewayId: 'gw-2', messageId: 'm2', source: 'media_tag' },
    { id: 'd1', path: '/out/a.png', name: 'a.png', kind: 'image', previewUrl: 'https://cdn/a.png', gatewayId: 'gw-1', messageId: 'm1', source: 'media_tag' },
    { id: 'd3', path: '/out/second.png', name: 'second.png', kind: 'image', gatewayId: 'gw-1', messageId: 'm3', source: 'media_tag' },
  ];
  const state = {
    inspectorCollapsed: false,
    inspectorFullscreen: false,
    activeInspectorTab: 'files',
    activeFocus: { type: 'session', sessionId: 's1', gatewayId: 'gw-1' },
    activeGatewayId: 'gw-1',
    activeSessionId: 's1',
    activeFilePath: '',
    fileViewMode: 'raw',
    fileShowLineNumbers: false,
    fileSearchOpen: false,
    fileSearchQuery: '',
    openFiles: [{ tabKey: 'gw-1::/out/b.html', path: '/out/b.html', content: '<h1>b</h1>', source: 'gateway_api' }],
    artifacts: [{ name: '/out/art-only.md', gatewayId: 'gw-3', sessionId: 's-art' }],
    sessionCwds: {},
    gatewayUrl: 'http://127.0.0.1:8080',
    messages: [],
  };

  const svc = createFileViewerService({
    getState: () => state,
    render: () => {},
    getDesktopApi: () => ({
      readFile: async (p) => (p === '/out/art-only.md' ? '# Art' : '<h1>b</h1>'),
      saveFile: async () => ({ success: true }),
      saveFilesBatch: async (payload) => {
        batchCalls.push(payload);
        return { success: true, savedCount: payload.items.length, failedCount: 0 };
      },
      shareFiles: async (payload) => {
        shareCalls.push(payload);
        return { success: true, sharedCount: payload.items.length };
      },
    }),
    getGatewayClient: () => null,
    safeCopyText: async () => true,
    t: (k) => k,
    getSessionDeliverables: () => delivs,
    onOpenMediaLightbox: (list, idx) => lightboxCalls.push({ list, idx }),
  });

  // Mock DOM so bindEvents attaches onOpenArtifact handlers cleanly
  const prevDoc = globalThis.document;
  const artImgEl = { dataset: { artifactFile: '/out/second.png', artifactKind: 'image' }, onclick: null };
  const artDocEl = { dataset: { artifactFile: '/out/art-only.md', artifactKind: 'markdown' }, onclick: null };
  globalThis.document = {
    getElementById: () => null,
    querySelectorAll: (sel) => (sel === '[data-artifact-file]' ? [artImgEl, artDocEl] : []),
  };

  try {
    svc.bindEvents();
    artImgEl.onclick?.({ target: artImgEl });
    assert.equal(lightboxCalls.length, 1);
    assert.equal(lightboxCalls[0].idx, 1);
    assert.deepEqual(lightboxCalls[0].list.map((i) => i.path), ['/out/a.png', '/out/second.png']);
    assert.equal(lightboxCalls[0].list[0].src, 'https://cdn/a.png');

    // When deliverables has no images, falls back to synthetic single-item list
    delivs.length = 0;
    artImgEl.onclick?.({ target: artImgEl });
    assert.equal(lightboxCalls.length, 2);
    assert.equal(lightboxCalls[1].idx, 0);
    assert.equal(lightboxCalls[1].list[0].id, 'art-img-/out/second.png');

    await artDocEl.onclick?.({ target: artDocEl });
    const openedArt = state.openFiles.find((f) => f.path === '/out/art-only.md');
    assert.equal(openedArt?.origin?.gatewayId, 'gw-3');
    assert.equal(openedArt?.origin?.sessionId, 's-art');
  } finally {
    globalThis.document = prevDoc;
  }

  // Test transfer wrapper methods exposed on service
  await svc.downloadBatch([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
  ]);
  assert.equal(batchCalls.length, 1);
  await svc.shareFile('gw-1::/out/b.html');
  assert.equal(shareCalls.length, 1);
  await svc.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
  assert.equal(shareCalls.length, 2);
});
