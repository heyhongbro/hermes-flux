import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { createArtifactsPaneController } from '../../dist/renderer/services/artifactsPaneController.mjs';

test('artifactsPaneController: 分类筛选、视图切换、多选批量下载、DOM事件绑定与缩略图缓存', async () => {
  const state = createInitialState({ platform: 'win32' });
  const delivs = [
    { id: 'd1', path: '/out/a.png', name: 'a.png', kind: 'image', messageId: 'm1', source: 'media_tag' },
    { id: 'd2', path: '/out/b.html', name: 'b.html', kind: 'html', messageId: 'm1', source: 'media_tag' },
  ];
  let renders = 0;
  const batches = [];
  const opened = [];
  let resolveMode = 'ok';
  const ctrl = createArtifactsPaneController({
    getState: () => state,
    render: () => { renders += 1; },
    getSessionDeliverables: () => delivs,
    resolveMediaUrl: async (p) => {
      if (resolveMode === 'err') throw new Error('boom');
      return p.endsWith('.png') ? 'data:image/png;base64,AA==' : null;
    },
    downloadBatch: async (items) => { batches.push(items); },
    onOpenArtifact: (p, k) => { opened.push({ p, k }); },
  });

  ctrl.setCategoryFilter('image');
  assert.equal(state.artifactsCategoryFilter, 'image');
  ctrl.toggleViewMode();
  assert.equal(state.artifactsViewMode, 'grid');
  ctrl.toggleViewMode();
  assert.equal(state.artifactsViewMode, 'list');

  ctrl.setCategoryFilter('all');
  ctrl.toggleSelectMode();
  assert.equal(state.artifactsSelectMode, true);
  ctrl.toggleItemSelected('/out/a.png');
  assert.deepEqual(state.artifactsSelectedPaths, ['/out/a.png']);
  ctrl.toggleItemSelected('/out/a.png');
  assert.deepEqual(state.artifactsSelectedPaths, []);
  ctrl.toggleSelectAll();
  assert.equal(state.artifactsSelectedPaths.length, 2);
  ctrl.toggleSelectAll();
  assert.equal(state.artifactsSelectedPaths.length, 0);
  ctrl.toggleSelectMode();
  assert.equal(state.artifactsSelectMode, false);

  // bindEvents & hydrateThumbnails with lightweight DOM mock
  const prevDoc = globalThis.document;
  const makeEl = (dataset = {}, tag = 'div') => {
    const el = {
      tagName: tag.toUpperCase(),
      dataset,
      attrs: {},
      children: [],
      innerHTML: '',
      onclick: null,
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k] ?? null; },
      querySelector(sel) {
        if (sel === 'img') return el.children.find((c) => c.tagName === 'IMG') ?? null;
        return null;
      },
      appendChild(c) { el.children.push(c); return c; },
      closest(sel) {
        if (sel === '[data-artifact-download]' && dataset.artifactDownload) return el;
        return null;
      },
    };
    return el;
  };
  const btnSelectMode = makeEl({}, 'button');
  const btnViewMode = makeEl({}, 'button');
  const btnSelectAll = makeEl({}, 'button');
  const btnBatchDl = makeEl({}, 'button');
  const chipImg = makeEl({ artifactCategory: 'image' }, 'button');
  const dlQuick = makeEl({ artifactDownload: '/out/b.html' }, 'span');
  const rowImg = makeEl({ artifactFile: '/out/a.png', artifactKind: 'image' }, 'button');
  const rowDoc = makeEl({ artifactFile: '/out/b.html', artifactKind: 'html' }, 'button');
  const thumbSlot = makeEl({ artifactThumbPath: '/out/a.png' }, 'span');
  const badSlot = makeEl({ artifactThumbPath: '/out/bad.png' }, 'span');

  globalThis.document = {
    createElement: (tag) => makeEl({}, tag),
    getElementById: (id) => {
      if (id === 'btn-artifacts-select-mode') return btnSelectMode;
      if (id === 'btn-artifacts-view-mode') return btnViewMode;
      if (id === 'btn-artifacts-select-all') return btnSelectAll;
      if (id === 'btn-artifacts-batch-download') return btnBatchDl;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === '[data-artifact-category]') return [chipImg];
      if (sel === '[data-artifact-download]') return [dlQuick];
      if (sel === '[data-artifact-file]') return [rowImg, rowDoc];
      if (sel === '[data-artifact-thumb-path]') return [thumbSlot, badSlot];
      return [];
    },
  };
  try {
    ctrl.bindEvents();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(thumbSlot.children[0]?.src, 'data:image/png;base64,AA==');

    // Second hydrate hits cache
    ctrl.hydrateThumbnails();

    // Events: chip, view toggle, quick download, row click (normal vs select mode), batch download
    chipImg.onclick();
    assert.equal(state.artifactsCategoryFilter, 'image');
    btnViewMode.onclick();
    assert.equal(state.artifactsViewMode, 'grid');
    dlQuick.onclick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(batches.length, 1);

    rowImg.onclick({ target: rowImg });
    assert.deepEqual(opened[0], { p: '/out/a.png', k: 'image' });

    btnSelectMode.onclick();
    assert.equal(state.artifactsSelectMode, true);
    ctrl.setCategoryFilter('all');
    btnSelectAll.onclick();
    assert.equal(state.artifactsSelectedPaths.length, 2);
    rowDoc.onclick({ target: rowDoc });
    assert.equal(state.artifactsSelectedPaths.length, 1);
    btnBatchDl.onclick();
    assert.equal(batches.length, 2);
    assert.equal(state.artifactsSelectMode, false);

    resolveMode = 'err';
    thumbSlot.dataset.artifactThumbPath = '/out/err.png';
    ctrl.hydrateThumbnails();
    await Promise.resolve();
    await Promise.resolve();

    // 补充剩余分支：existingImg 复用、空 dataset、0 选中批量按钮、target 命中 download 跳过、resetSelection
    const cachedSlot = makeEl({ artifactThumbPath: '/out/a.png' }, 'span');
    cachedSlot.appendChild(makeEl({ src: 'old' }, 'img'));
    cachedSlot.children[0].setAttribute('src', 'old');
    const emptyThumbSlot = makeEl({}, 'span');
    const emptyChip = makeEl({}, 'button');
    const emptyDl = makeEl({}, 'span');
    const emptyArt = makeEl({}, 'button');
    const dlTarget = makeEl({ artifactDownload: '/out/a.png' }, 'span');
    globalThis.document.querySelectorAll = (sel) => {
      if (sel === '[data-artifact-thumb-path]') return [cachedSlot, emptyThumbSlot];
      if (sel === '[data-artifact-category]') return [emptyChip];
      if (sel === '[data-artifact-download]') return [emptyDl];
      if (sel === '[data-artifact-file]') return [emptyArt, rowDoc];
      return [];
    };
    ctrl.bindEvents();
    ctrl.hydrateThumbnails();
    emptyChip.onclick();
    emptyDl.onclick({ preventDefault() {}, stopPropagation() {} });
    emptyArt.onclick({ target: emptyArt });
    rowDoc.onclick({ target: dlTarget });
    ctrl.resetSelection();
    btnBatchDl.onclick();

    // 130 项缩略图触发 LRU 驱逐 + existingImg src 相同跳过分支
    const manySlots = Array.from({ length: 130 }, (_, i) => makeEl({ artifactThumbPath: `/out/img-${i}.png` }, 'span'));
    cachedSlot.children[0].setAttribute('src', 'data:image/png;base64,AA==');
    globalThis.document.querySelectorAll = (sel) => (sel === '[data-artifact-thumb-path]' ? [...manySlots, cachedSlot] : []);
    resolveMode = 'ok';
    ctrl.hydrateThumbnails();
    await Promise.resolve();
    await Promise.resolve();

    // getElementById 全部为 null + 空 deliverables toggleSelectAll
    globalThis.document.getElementById = () => null;
    ctrl.bindEvents();
    delivs.length = 0;
    ctrl.toggleSelectAll();
  } finally {
    globalThis.document = prevDoc;
  }
  ctrl.bindEvents();
  assert.ok(renders > 0);
});
