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
  let resolves = 0;
  let pendingResolve = null;
  const ctrl = createArtifactsPaneController({
    getState: () => state,
    render: () => { renders += 1; },
    getSessionDeliverables: () => delivs,
    resolveMediaUrl: async (p) => {
      resolves += 1;
      if (resolveMode === 'pending') {
        return new Promise((res) => { pendingResolve = res; });
      }
      if (resolveMode === 'err') throw new Error('boom');
      if (p.endsWith('unsafe.png')) return 'javascript:alert(1)';
      if (p.endsWith('http-only.png')) return 'http://cdn.example.com/http.png';
      if (p.endsWith('https.png')) return 'https://cdn.example.com/https.png';
      return p.endsWith('.png') ? 'data:image/png;base64,AA==' : null;
    },
    downloadBatch: async (items) => { batches.push(items); },
    onOpenArtifact: (p, k) => { opened.push({ p, k }); },
  });

  ctrl.setCategoryFilter('image');
  assert.equal(state.artifactsCategoryFilter, 'image');
  assert.equal(renders, 1);
  ctrl.toggleViewMode();
  assert.equal(state.artifactsViewMode, 'grid');
  assert.equal(renders, 2);
  ctrl.toggleViewMode();
  assert.equal(state.artifactsViewMode, 'list');
  assert.equal(renders, 3);

  ctrl.setCategoryFilter('all');
  assert.equal(renders, 4);
  ctrl.toggleSelectMode();
  assert.equal(state.artifactsSelectMode, true);
  assert.equal(renders, 5);
  ctrl.toggleItemSelected('/out/a.png');
  assert.deepEqual(state.artifactsSelectedPaths, ['/out/a.png']);
  assert.equal(renders, 6);
  // 部分选中时 toggleSelectAll 必须全选而非反选
  ctrl.toggleSelectAll();
  assert.equal(state.artifactsSelectedPaths.length, 2);
  assert.equal(renders, 7);
  // Selecting second item then toggling off
  ctrl.toggleItemSelected('/out/b.html');
  assert.deepEqual(state.artifactsSelectedPaths, ['/out/a.png']);
  ctrl.toggleItemSelected('/out/a.png');
  assert.deepEqual(state.artifactsSelectedPaths, []);
  ctrl.toggleSelectAll();
  assert.equal(state.artifactsSelectedPaths.length, 2);
  ctrl.toggleSelectAll();
  assert.equal(state.artifactsSelectedPaths.length, 0);
  // Entering selectMode from false->true preserves selection; leaving true->false clears it
  ctrl.toggleItemSelected('/out/a.png');
  state.artifactsSelectMode = false;
  ctrl.toggleSelectMode();
  assert.deepEqual(state.artifactsSelectedPaths, ['/out/a.png']);
  ctrl.toggleSelectMode();
  assert.equal(state.artifactsSelectMode, false);
  assert.deepEqual(state.artifactsSelectedPaths, []);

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

    // Second hydrate hits cache synchronously without changing valid src
    const httpsSlot = makeEl({ artifactThumbPath: '/out/https.png' }, 'span');
    const unsafeSlot = makeEl({ artifactThumbPath: '/out/unsafe.png' }, 'span');
    const dupImg = makeEl({ artifactThumbPath: '/out/https.png' }, 'span');
    let resolveHttpsCount = 0;
    const prevSlotsFn = globalThis.document.querySelectorAll;
    globalThis.document.querySelectorAll = (sel) =>
      sel === '[data-artifact-thumb-path]' ? [httpsSlot, dupImg, unsafeSlot] : prevSlotsFn(sel);
    ctrl.hydrateThumbnails();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(httpsSlot.children[0]?.src, 'https://cdn.example.com/https.png');
    assert.equal(httpsSlot.children[0]?.alt, '');
    assert.equal(httpsSlot.children[0]?.loading, 'lazy');
    assert.equal(dupImg.children[0]?.src, 'https://cdn.example.com/https.png');
    assert.equal(unsafeSlot.children.length, 0);
    // Cache hit path: another hydrate reuses existing image without clearing/rewriting when same src
    ctrl.hydrateThumbnails();
    assert.equal(httpsSlot.children.length, 1);

    // Events: chip, view toggle, quick download (verify payload & preventDefault), row click, batch download
    chipImg.onclick();
    assert.equal(state.artifactsCategoryFilter, 'image');
    btnViewMode.onclick();
    assert.equal(state.artifactsViewMode, 'grid');
    let dlPrevented = 0;
    let dlStopped = 0;
    dlQuick.onclick({
      preventDefault() { dlPrevented += 1; },
      stopPropagation() { dlStopped += 1; },
    });
    assert.equal(dlPrevented, 1);
    assert.equal(dlStopped, 1);
    assert.deepEqual(batches[0], [{ path: '/out/b.html', src: '/out/b.html', name: 'b.html', gatewayId: undefined }]);

    rowImg.onclick({ target: rowImg });
    assert.deepEqual(opened[0], { p: '/out/a.png', k: 'image' });

    btnSelectMode.onclick();
    assert.equal(state.artifactsSelectMode, true);
    ctrl.setCategoryFilter('all');
    btnSelectAll.onclick();
    assert.equal(state.artifactsSelectedPaths.length, 2);
    // Toggle off partial selection in category filter preserves hidden item /out/b.html
    ctrl.setCategoryFilter('image');
    ctrl.toggleSelectAll();
    assert.deepEqual(state.artifactsSelectedPaths, ['/out/b.html']);
    // Selecting again merges visible without duplicating hidden
    ctrl.toggleSelectAll();
    assert.equal(state.artifactsSelectedPaths.length, 2);
    ctrl.setCategoryFilter('all');
    rowDoc.onclick({ target: rowDoc });
    assert.deepEqual(state.artifactsSelectedPaths, ['/out/a.png']);
    renders = 0;
    btnBatchDl.onclick();
    assert.equal(batches.length, 2);
    assert.deepEqual(batches[1], [{ path: '/out/a.png', src: '/out/a.png', name: 'a.png', gatewayId: undefined }]);
    assert.equal(state.artifactsSelectMode, false);
    assert.deepEqual(state.artifactsSelectedPaths, []);
    assert.ok(renders > 0);

    // Inflight dedup + err retry + http:// protocol + unknown batch item resolution + empty filter preserve
    const pendingSlot = makeEl({ artifactThumbPath: '/out/inflight.png' }, 'span');
    const httpSlot = makeEl({ artifactThumbPath: '/out/http-only.png' }, 'span');
    resolveMode = 'pending';
    globalThis.document.querySelectorAll = (sel) =>
      sel === '[data-artifact-thumb-path]' ? [pendingSlot] : [];
    const beforeInflightResolves = resolves;
    ctrl.hydrateThumbnails();
    ctrl.hydrateThumbnails();
    assert.equal(resolves, beforeInflightResolves + 1, '在途缩略图必须去重');
    pendingResolve?.('data:image/png;base64,CC==');
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.equal(pendingSlot.children[0]?.src, 'data:image/png;base64,CC==');

    resolveMode = 'err';
    thumbSlot.dataset.artifactThumbPath = '/out/err.png';
    globalThis.document.querySelectorAll = (sel) =>
      sel === '[data-artifact-thumb-path]' ? [thumbSlot] : [];
    ctrl.hydrateThumbnails();
    await Promise.resolve();
    await Promise.resolve();
    // 失败后 inflightThumbs 必须清理，允许下一次重试再次触发 resolveMediaUrl
    resolveMode = 'ok';
    const beforeRetryResolves = resolves;
    globalThis.document.querySelectorAll = (sel) =>
      sel === '[data-artifact-thumb-path]' ? [thumbSlot, httpSlot] : [];
    ctrl.hydrateThumbnails();
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(resolves > beforeRetryResolves);
    assert.equal(httpSlot.children[0]?.src, 'http://cdn.example.com/http.png');

    // Batch download with matched previewUrl item + unknown path
    delivs.push({ id: 'd3', path: '/out/c.png', name: 'c.png', previewUrl: 'https://cdn/c.png', gatewayId: 'gw-9', kind: 'image', messageId: 'm2', source: 'media_tag' });
    state.artifactsSelectMode = true;
    state.artifactsSelectedPaths = ['/out/c.png', '/out/unknown.txt'];
    const beforeBatches = batches.length;
    btnBatchDl.onclick();
    assert.equal(batches.length, beforeBatches + 1);
    assert.deepEqual(batches[beforeBatches], [
      { path: '/out/c.png', src: 'https://cdn/c.png', name: 'c.png', gatewayId: 'gw-9' },
      { path: '/out/unknown.txt', src: '/out/unknown.txt', name: undefined, gatewayId: undefined },
    ]);

    // 补充剩余分支：existingImg 复用与 src 相同不重写、空 dataset、0 选中批量按钮、target 命中 download 跳过、resetSelection
    const cachedSlot = makeEl({ artifactThumbPath: '/out/a.png' }, 'span');
    let setSrcCalls = 0;
    const reusedImg = makeEl({}, 'img');
    reusedImg.attrs.src = 'old';
    reusedImg.setAttribute = function (k, v) { if (k === 'src') setSrcCalls += 1; this.attrs[k] = v; };
    cachedSlot.appendChild(reusedImg);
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
    assert.equal(setSrcCalls, 1);
    assert.equal(cachedSlot.innerHTML, '');
    ctrl.hydrateThumbnails();
    assert.equal(setSrcCalls, 1, 'src 相同时不得重复 setAttribute');
    const prevRendersBeforeEmpty = renders;
    emptyChip.onclick();
    assert.equal(renders, prevRendersBeforeEmpty);
    const prevBatchLen = batches.length;
    emptyDl.onclick({ preventDefault() {}, stopPropagation() {} });
    assert.equal(batches.length, prevBatchLen);
    const prevOpenedLen = opened.length;
    emptyArt.onclick({ target: emptyArt });
    rowDoc.onclick({ target: dlTarget });
    assert.equal(opened.length, prevOpenedLen);
    ctrl.resetSelection();
    btnBatchDl.onclick();
    assert.equal(batches.length, prevBatchLen);

    // LRU 驱逐 + 筛空时 toggleSelectAll 不误清空现有选中
    const manySlots = Array.from({ length: 130 }, (_, i) => makeEl({ artifactThumbPath: `/out/img-${i}.png` }, 'span'));
    globalThis.document.querySelectorAll = (sel) => (sel === '[data-artifact-thumb-path]' ? [...manySlots] : []);
    resolveMode = 'ok';
    ctrl.hydrateThumbnails();
    await Promise.resolve();
    await Promise.resolve();
    const evictedSlot = makeEl({ artifactThumbPath: '/out/img-0.png' }, 'span');
    const keptSlot = makeEl({ artifactThumbPath: '/out/img-129.png' }, 'span');
    globalThis.document.querySelectorAll = (sel) =>
      sel === '[data-artifact-thumb-path]' ? [evictedSlot, keptSlot] : [];
    ctrl.hydrateThumbnails();
    assert.equal(evictedSlot.children.length, 0);
    assert.equal(keptSlot.children[0]?.src, 'data:image/png;base64,AA==');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(evictedSlot.children[0]?.src, 'data:image/png;base64,AA==');

    state.artifactsSelectedPaths = ['/out/a.png'];
    state.artifactsFilterQuery = '__no_such_file__';
    ctrl.toggleSelectAll();
    assert.deepEqual(state.artifactsSelectedPaths, ['/out/a.png']);
    state.artifactsFilterQuery = '';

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
