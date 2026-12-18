import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { TurnDeliverables } from '../dist/components-react/conversation/TurnDeliverables.js';
import { MediaLightbox } from '../dist/components-react/conversation/MediaLightbox.js';
import { ArtifactsPane } from '../dist/components-react/inspector/ArtifactsPane.js';
import { MobileInspectorScreen } from '../dist/components-react/mobile/MobileInspectorScreen.js';
import { hydrateMarkdownPreviewAssets } from '../dist/lib/markdownDomHydrator.js';

function createReactHookDriver() {
  const slots = new Map();
  let pendingEffects = [];
  function resolve(node, key = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    if (typeof node !== 'object') return node;
    const elType = node.type;
    if (typeof elType === 'symbol') return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) } };
    const innerType = elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo') ? elType.type : elType;
    if (typeof innerType === 'function') {
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}` : key;
      let slot = slots.get(scopedKey);
      if (!slot) { slot = { states: [], refs: [], memos: [], effects: [] }; slots.set(scopedKey, slot); }
      let sIdx = 0; let rIdx = 0; let mIdx = 0; let eIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      const scheduleEffect = (fn, deps) => {
        const idx = eIdx++;
        if (idx >= slot.effects.length) slot.effects.push({ deps, cleanup: undefined, hasRun: false });
        const entry = slot.effects[idx];
        const changed = !entry.hasRun || deps === undefined || entry.deps === undefined || deps.length !== entry.deps.length || deps.some((d, i) => !Object.is(d, entry.deps[i]));
        if (changed) {
          pendingEffects.push(() => {
            if (typeof entry.cleanup === 'function') { entry.cleanup(); entry.cleanup = undefined; }
            entry.deps = deps; entry.hasRun = true;
            const c = fn(); if (typeof c === 'function') entry.cleanup = c;
          });
        }
      };
      internals.H = {
        useState(init) { const idx = sIdx++; if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init); return [slot.states[idx], (n) => { slot.states[idx] = typeof n === 'function' ? n(slot.states[idx]) : n; }]; },
        useReducer(r, a, i) { const idx = sIdx++; if (idx >= slot.states.length) slot.states.push(i ? i(a) : a); return [slot.states[idx], (act) => { slot.states[idx] = r(slot.states[idx], act); }]; },
        useImperativeHandle() {}, useTransition: () => [false, (fn) => fn()], useDeferredValue: (v) => v, use: (u) => u?._currentValue,
        useRef(init) { const idx = rIdx++; if (idx >= slot.refs.length) slot.refs.push({ current: init }); return slot.refs[idx]; },
        useMemo(f, d) { const idx = mIdx++; if (idx >= slot.memos.length) slot.memos.push({ value: f(), deps: d }); else { const p = slot.memos[idx]; if (!d || !p.deps || d.some((x, i) => !Object.is(x, p.deps[i]))) slot.memos[idx] = { value: f(), deps: d }; } return slot.memos[idx].value; },
        useCallback: (cb) => cb, useEffect: scheduleEffect, useLayoutEffect: scheduleEffect, useInsertionEffect: scheduleEffect,
        useDebugValue() {}, useId: () => `id-${scopedKey}`, useContext: (c) => c?._currentValue, useSyncExternalStore: (_s, g) => g(),
      };
      let rendered;
      try { rendered = innerType(node.props); } finally { internals.H = prevH; }
      return resolve(rendered, `${scopedKey}>${innerType.name || 'Fn'}`);
    }
    if (node.props && 'children' in node.props) return { ...node, props: { ...node.props, children: resolve(node.props.children, `${key}.c`) } };
    return node;
  }
  let renderFn = () => null;
  let tree = null;
  const flush = () => { const q = pendingEffects; pendingEffects = []; for (const fn of q) fn(); };
  return {
    mount(fn) {
      renderFn = fn;
      tree = resolve(renderFn());
      flush();
      tree = resolve(renderFn());
      flush();
      return {
        get tree() { return tree; },
        rerender() { tree = resolve(renderFn()); flush(); },
        unmount() { for (const s of slots.values()) for (const e of s.effects) if (typeof e.cleanup === 'function') e.cleanup(); slots.clear(); },
      };
    },
  };
}

function findAll(node, pred, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, acc); return acc; }
  if (pred(node)) acc.push(node);
  if (node.props?.children) findAll(node.props.children, pred, acc);
  return acc;
}

const RELAY_IMG_URL = 'https://inst_demo.relay.hermes.internal/api/fs/download?path=%2Fout%2Fchart.png';
const SAFE_DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';

test('RG-11: TurnDeliverables never puts *.relay.hermes.internal into <img src> and routes via resolveMediaUrl', async () => {
  const resolverCalls = [];
  const resolveMediaUrl = async (target) => {
    resolverCalls.push(target);
    return SAFE_DATA_URL;
  };
  const deliverables = [
    {
      id: 'd1',
      kind: 'image',
      path: RELAY_IMG_URL,
      name: 'chart.png',
      previewUrl: RELAY_IMG_URL,
      messageId: 'm1',
      source: 'media_tag',
    },
  ];
  const driver = createReactHookDriver();
  const view = driver.mount(() =>
    React.createElement(TurnDeliverables, {
      isStreaming: false,
      messages: [],
      deliverables,
      resolveMediaUrl,
    }),
  );

  // Before async resolution settles, NO <img src> may contain *.relay.hermes.internal
  const imgsBefore = findAll(view.tree, (n) => n.type === 'img');
  assert.equal(
    imgsBefore.some((img) => String(img.props?.src || '').includes('.relay.hermes.internal')),
    false,
    'TurnDeliverables must NEVER render raw *.relay.hermes.internal in <img src>',
  );
  assert.equal(resolverCalls.length, 1, 'TurnDeliverables must invoke resolveMediaUrl for relay synthetic URLs');

  await Promise.resolve();
  await Promise.resolve();
  view.rerender();
  const imgsAfter = findAll(view.tree, (n) => n.type === 'img');
  assert.equal(imgsAfter.length, 1);
  assert.equal(imgsAfter[0].props.src, SAFE_DATA_URL);
  view.unmount();
});

test('RG-11: ArtifactsPane never puts *.relay.hermes.internal into <img src> and resolves via resolveMediaUrl', async () => {
  const resolverCalls = [];
  const resolveMediaUrl = async (p) => {
    resolverCalls.push(p);
    return SAFE_DATA_URL;
  };
  const snapshot = {
    isOpen: true,
    deliverables: [
      {
        id: 'art-1',
        kind: 'image',
        path: '/out/chart.png',
        name: 'chart.png',
        previewUrl: RELAY_IMG_URL,
        messageId: 'm1',
        source: 'media_tag',
      },
    ],
    filterQuery: '',
    categoryFilter: 'all',
    viewMode: 'grid',
    selectMode: false,
    selectedPaths: [],
  };
  const actions = {
    onChangeFilterQuery: () => {},
    onChangeCategoryFilter: () => {},
    onToggleViewMode: () => {},
    onToggleSelectMode: () => {},
    onToggleSelectAll: () => {},
    onToggleItemSelected: () => {},
    onOpenArtifact: () => {},
    onDownloadItem: () => {},
    onDownloadBatch: () => {},
    onClose: () => {},
    resolveMediaUrl,
  };
  const driver = createReactHookDriver();
  const view = driver.mount(() =>
    React.createElement(ArtifactsPane, { snapshot, actions }),
  );

  const imgsBefore = findAll(view.tree, (n) => n.type === 'img');
  assert.equal(
    imgsBefore.some((img) => String(img.props?.src || '').includes('.relay.hermes.internal')),
    false,
    'ArtifactsPane must NEVER render raw *.relay.hermes.internal in <img src>',
  );
  assert.equal(resolverCalls.length, 1, 'ArtifactsPane must call resolveMediaUrl for relay synthetic previewUrl');

  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  view.rerender();
  const imgsAfter = findAll(view.tree, (n) => n.type === 'img');
  assert.equal(imgsAfter.length, 1);
  assert.equal(imgsAfter[0].props.src, SAFE_DATA_URL);
  view.unmount();
});

test('RG-11: MediaLightbox never puts *.relay.hermes.internal into <img src> and resolves via resolveMediaUrl', async () => {
  const resolverCalls = [];
  const resolveMediaUrl = async (target) => {
    resolverCalls.push(target);
    return SAFE_DATA_URL;
  };
  const items = [{ id: 'lb-1', src: RELAY_IMG_URL, path: '/out/chart.png', name: 'chart.png' }];
  const onClose = () => {};
  const driver = createReactHookDriver();
  const view = driver.mount(() =>
    React.createElement(MediaLightbox, {
      items,
      initialIndex: 0,
      onClose,
      resolveMediaUrl,
    }),
  );

  const imgsBefore = findAll(view.tree, (n) => n.type === 'img');
  assert.equal(
    imgsBefore.some((img) => String(img.props?.src || '').includes('.relay.hermes.internal')),
    false,
    'MediaLightbox must NEVER render raw *.relay.hermes.internal in <img src>',
  );
  assert.ok(resolverCalls.length >= 1, 'MediaLightbox must resolve relay synthetic URLs via resolveMediaUrl');
  assert.equal(resolverCalls[0], RELAY_IMG_URL);

  await Promise.resolve();
  await Promise.resolve();
  view.rerender();
  const imgsAfter = findAll(view.tree, (n) => n.type === 'img');
  assert.equal(imgsAfter.length, 1);
  assert.equal(imgsAfter[0].props.src, SAFE_DATA_URL);
  view.unmount();
});

test('RG-11: MobileInspectorScreen never puts *.relay.hermes.internal into <img src> in artifacts grid or reader', async () => {
  const resolverCalls = [];
  const driver = createReactHookDriver();
  const baseProps = {
    activeFocus: { type: 'session', sessionId: 's1' },
    activeTab: 'artifacts',
    readerOpen: true,
    readerItem: {
      kind: 'artifacts',
      title: 'chart.png',
      filePath: '/out/chart.png',
      content: RELAY_IMG_URL,
      isImage: true,
      canDownload: true,
    },
    artifacts: [
      {
        id: 'ma-1',
        kind: 'image',
        path: '/out/chart.png',
        name: 'chart.png',
        previewUrl: RELAY_IMG_URL,
      },
    ],
    gitDiffs: [],
    openFiles: [],
    fileTreeState: { status: 'idle' },
    fileTreeExpandedPaths: [],
    fileTreeFilterQuery: '',
    activeFilePath: '',
    resolveMediaUrl: async (p) => {
      resolverCalls.push(p);
      return SAFE_DATA_URL;
    },
    memories: [],
    learningState: { status: 'idle', nodes: [], edges: [] },
    learningDetail: { status: 'idle', node: null },
    groupMembers: [],
    onSelectTab: () => {},
    onOpenItem: () => {},
    onCloseReader: () => {},
    onCopyText: () => {},
    onLoadFileTree: () => {},
    onToggleFileTreeDir: () => {},
    onFilterFileTree: () => {},
    onOpenWorkspaceFile: () => {},
    onDownloadInspectorFile: () => {},
    onRefreshLearning: () => {},
    onLoadLearningDetail: () => {},
  };

  const view = driver.mount(() => React.createElement(MobileInspectorScreen, baseProps));
  const imgsBefore = findAll(view.tree, (n) => n.type === 'img');
  assert.equal(
    imgsBefore.some((img) => String(img.props?.src || '').includes('.relay.hermes.internal')),
    false,
    'MobileInspectorScreen must NEVER emit raw *.relay.hermes.internal into <img src>',
  );
  assert.equal(resolverCalls.length, 1, 'MobileInspectorScreen must call resolveMediaUrl for relay synthetic previewUrl');

  await Promise.resolve();
  await Promise.resolve();
  view.rerender();
  const imgsAfter = findAll(view.tree, (n) => n.type === 'img');
  assert.equal(
    imgsAfter.some((img) => String(img.props?.src || '').includes('.relay.hermes.internal')),
    false,
  );
  assert.ok(imgsAfter.some((img) => img.props.src === SAFE_DATA_URL));
  view.unmount();
});

test('RG-11: markdownDomHydrator never sets *.relay.hermes.internal on <img src> directly and resolves via resolveAssetUrl', async () => {
  const createdImgs = [];
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: (tag) => {
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        src: '',
        alt: '',
        loading: '',
        attrs: {},
        setAttribute(k, v) { this.attrs[k] = v; },
        getAttribute(k) { return this.attrs[k] ?? null; },
      };
      if (tag === 'img') createdImgs.push(el);
      return el;
    },
  };

  try {
    const thumbSlot = {
      attrs: { 'data-deliverable-thumb': RELAY_IMG_URL },
      children: [],
      textContent: '',
      getAttribute(k) { return this.attrs[k] ?? null; },
      closest() { return { getAttribute: () => 'chart.png' }; },
      appendChild(child) { this.children.push(child); },
    };
    const imgAttrs = {
      'data-preview-asset-path': '/out/chart.png',
      src: RELAY_IMG_URL,
    };
    const mediaImg = {
      tagName: 'IMG',
      classList: {
        remove() {},
        add() {},
      },
      getAttribute(k) { return imgAttrs[k] ?? null; },
      setAttribute(k, v) { imgAttrs[k] = v; },
      closest() { return null; },
    };
    const root = {
      isConnected: true,
      querySelectorAll(sel) {
        if (sel === '[data-deliverable-thumb]') return [thumbSlot];
        if (sel === '[data-preview-asset-path]') return [mediaImg];
        return [];
      },
    };

    const resolvedCalls = [];
    hydrateMarkdownPreviewAssets({
      root,
      resolveAssetUrl: async (assetPath) => {
        resolvedCalls.push(assetPath);
        return SAFE_DATA_URL;
      },
    });

    // Must NOT immediately set raw relay URL on thumb img
    assert.equal(
      createdImgs.some((img) => String(img.src).includes('.relay.hermes.internal')),
      false,
      'markdownDomHydrator must NEVER place raw *.relay.hermes.internal into thumb <img src>',
    );
    await Promise.resolve();
    await Promise.resolve();

    assert.ok(resolvedCalls.includes(RELAY_IMG_URL), 'thumbSlot with relay URL must go through resolveAssetUrl');
    assert.ok(resolvedCalls.includes('/out/chart.png'), 'img with relay synthetic src must be re-hydrated via resolveAssetUrl');
    assert.equal(imgAttrs.src, SAFE_DATA_URL);
    assert.equal(createdImgs.at(-1)?.src, SAFE_DATA_URL);
  } finally {
    globalThis.document = prevDoc;
  }
});
