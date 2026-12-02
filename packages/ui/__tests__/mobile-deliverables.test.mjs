import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { MobileInspectorScreen } from '../dist/components-react/mobile/MobileInspectorScreen.js';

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
    mount(fn) { renderFn = fn; tree = resolve(renderFn()); flush(); tree = resolve(renderFn()); flush(); return { get tree() { return tree; }, rerender() { tree = resolve(renderFn()); flush(); }, unmount() { for (const s of slots.values()) for (const e of s.effects) if (typeof e.cleanup === 'function') e.cleanup(); slots.clear(); } }; },
  };
}
function findAll(node, pred, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, acc); return acc; }
  if (pred(node)) acc.push(node);
  if (node.props?.children) findAll(node.props.children, pred, acc);
  return acc;
}

test('MobileInspectorScreen 成果物 Tab: 分类筛选、缩略图水合、多选批量下载/分享与阅读器独立分享', async () => {
  const dlBatchCalls = [];
  const shareBatchCalls = [];
  const lightboxCalls = [];
  const openedFiles = [];
  let readerShareCount = 0;
  let readerDlCount = 0;

  const driver = createReactHookDriver();
  const view = driver.mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: true,
      readerItem: { kind: 'artifacts', title: 'doc.md', filePath: '/out/doc.md', content: '# Hi', canDownload: true },
      artifacts: [
        { id: 'a1', name: 'pic.png', type: 'PNG', kind: 'image', path: '/out/pic.png', size: '' },
        { id: 'a2', name: 'doc.md', type: 'MD', kind: 'markdown', path: '/out/doc.md', timeLabel: '10:00', size: '' },
        { id: 'a3', name: 'clip.mp4', type: 'MP4', kind: 'video', path: '/out/clip.mp4', size: '' },
      ],
      gitDiffs: [],
      openFiles: [],
      fileTreeState: { status: 'ready', nodes: [], rootPath: '' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      activeFilePath: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupMembers: [],
      resolveMediaUrl: async (p) => (p.endsWith('.png') ? 'data:image/png;base64,AA==' : null),
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onOpenArtifactFile: (p) => openedFiles.push(p),
      onOpenMediaLightbox: (items, idx) => lightboxCalls.push({ items, idx }),
      onDownloadInspectorFile: () => { readerDlCount += 1; },
      onShareInspectorFile: () => { readerShareCount += 1; },
      onDownloadArtifacts: (items) => dlBatchCalls.push(items.map((x) => x.id)),
      onShareArtifacts: (items) => shareBatchCalls.push(items.map((x) => x.id)),
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );

  // 等待图片缩略图异步水合
  await Promise.resolve();
  await Promise.resolve();
  view.rerender();
  assert.ok(findAll(view.tree, (n) => n.type === 'img' && n.props?.src === 'data:image/png;base64,AA==').length === 1);
  // 移动端相册宫格为纯净缩略图：无常驻底部遮罩文字，保留 aria-label
  const imgTile = findAll(view.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('m-artifact-img-tile'))[0];
  assert.equal(imgTile.props?.['aria-label'], 'pic.png');
  assert.equal(findAll(imgTile, (n) => n.props?.className === 'm-artifact-img-tile__scrim').length, 0);

  // 阅读器下载与分享分离
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-inspector-download')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-inspector-share')[0].props.onClick();
  assert.equal(readerDlCount, 1);
  assert.equal(readerShareCount, 1);

  // 分类芯片筛选：图片 / 文档 / 视频 / 全部
  const chips = findAll(view.tree, (n) => n.type === 'button' && typeof n.props?.className === 'string' && n.props.className.includes('m-artifacts-chip'));
  chips[1].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 1);
  chips[2].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 1);
  chips[3].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 1);
  chips[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 3);

  // 普通模式快捷下载 & 分享单文档 + 点击图片进灯箱
  const docActions = findAll(view.tree, (n) => n.props?.className === 'm-artifact-doc__action');
  docActions[0].props.onClick();
  docActions[1].props.onClick();
  assert.deepEqual(dlBatchCalls.at(-1), ['a2']);
  assert.deepEqual(shareBatchCalls.at(-1), ['a2']);
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[0].props.onClick();
  assert.equal(lightboxCalls.length, 1);
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[1].props.onClick();
  assert.deepEqual(openedFiles, ['/out/doc.md']);

  // 多选模式：单选、全选、取消全选、批量分享、批量下载
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-toggle')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-all')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-all')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-all')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-batch-share')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-batch-download')[0].props.onClick();
  assert.deepEqual(shareBatchCalls.at(-1), ['a1', 'a2', 'a3']);
  assert.deepEqual(dlBatchCalls.at(-1), ['a1', 'a2', 'a3']);

  view.unmount();
});
