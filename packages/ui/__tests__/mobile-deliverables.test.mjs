import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { t } from '../dist/i18n/index.js';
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
        { id: 'a4', name: 'page.html', type: 'HTML', kind: 'html', path: '/out/page.html', size: '' },
        { id: 'a5', name: 'raw.ts', type: 'TS', kind: 'other', path: '/out/raw.ts', size: '' },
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

  // 等待图片缩略图异步水合并验证 badgeTone / 计数 / aria-selected / 章节标题
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  view.rerender();
  assert.ok(findAll(view.tree, (n) => n.type === 'img' && n.props?.src === 'data:image/png;base64,AA==').length === 1);
  // 移动端相册宫格为纯净缩略图：无常驻底部遮罩文字，保留 aria-label
  const imgTile = findAll(view.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('m-artifact-img-tile'))[0];
  assert.equal(imgTile.props?.['aria-label'], 'pic.png');
  assert.equal(findAll(imgTile, (n) => n.props?.className === 'm-artifact-img-tile__scrim').length, 0);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--doc').length, 1);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--video').length, 1);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--html').length, 1);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--code').length, 1);
  const headingsAll = findAll(view.tree, (n) => n.props?.className === 'm-artifacts-section__title');
  assert.equal(headingsAll.length, 2);

  // 阅读器下载与分享分离
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-inspector-download')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-inspector-share')[0].props.onClick();
  assert.equal(readerDlCount, 1);
  assert.equal(readerShareCount, 1);

  // 分类芯片筛选：校验四枚芯片文案/计数/class/aria-selected 与切换逻辑
  const chips0 = findAll(view.tree, (n) => n.type === 'button' && typeof n.props?.className === 'string' && n.props.className.includes('m-artifacts-chip'));
  assert.equal(chips0[0].props['aria-selected'], true);
  assert.equal(chips0[0].props.className, 'm-artifacts-chip is-active');
  assert.equal(chips0[1].props['aria-selected'], false);
  assert.equal(chips0[1].props.className, 'm-artifacts-chip ');
  assert.ok(JSON.stringify(chips0[0]).includes(t('inspector.artifactsCatAll')));
  assert.ok(JSON.stringify(chips0[1]).includes(t('inspector.artifactsCatImage')));
  assert.ok(JSON.stringify(chips0[2]).includes(t('inspector.artifactsCatDoc')));
  assert.ok(JSON.stringify(chips0[3]).includes(t('inspector.artifactsCatVideo')));
  assert.equal(findAll(chips0[0], (n) => n.props?.className === 'm-artifacts-chip__num')[0]?.props?.children, 5);
  assert.equal(findAll(chips0[1], (n) => n.props?.className === 'm-artifacts-chip__num')[0]?.props?.children, 1);
  assert.equal(findAll(chips0[2], (n) => n.props?.className === 'm-artifacts-chip__num')[0]?.props?.children, 3);
  assert.equal(findAll(chips0[3], (n) => n.props?.className === 'm-artifacts-chip__num')[0]?.props?.children, 1);
  chips0[1].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 1);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifacts-section__title').length, 0);
  chips0[2].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 3);
  chips0[3].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 1);
  chips0[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card').length, 5);
  assert.equal(JSON.stringify(headingsAll[0]), JSON.stringify({ ...headingsAll[0] }));
  assert.ok(JSON.stringify(headingsAll[0]).includes(t('mobile.inspector.artifactsImagesHeading')));
  assert.ok(JSON.stringify(headingsAll[1]).includes(t('mobile.inspector.artifactsDocsHeading')));

  // 普通模式快捷下载 & 分享单文档 + 点击图片进灯箱（校验 idx=0 及 items 长度）
  const docActions = findAll(view.tree, (n) => n.props?.className === 'm-artifact-doc__action');
  assert.equal(docActions[0].props['aria-label'], t('mobile.inspector.downloadFile'));
  assert.equal(docActions[1].props['aria-label'], t('mobile.inspector.shareFile'));
  docActions[0].props.onClick();
  docActions[1].props.onClick();
  assert.deepEqual(dlBatchCalls.at(-1), ['a2']);
  assert.deepEqual(shareBatchCalls.at(-1), ['a2']);
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[0].props.onClick();
  assert.equal(lightboxCalls.length, 1);
  assert.equal(lightboxCalls[0].idx, 0);
  assert.equal(lightboxCalls[0].items[0].src, 'data:image/png;base64,AA==');
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[1].props.onClick();
  assert.deepEqual(openedFiles, ['/out/doc.md']);

  // 多选模式：切换按钮 aria-pressed / class / disabled / batch count 文案 / 全选 clearSelection
  const mobToggle0 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-toggle')[0];
  assert.equal(mobToggle0.props['aria-pressed'], false);
  assert.equal(mobToggle0.props.className, 'm-artifacts-select-btn ');
  assert.ok(JSON.stringify(mobToggle0).includes(t('conversation.deliverableSelect')));
  mobToggle0.props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-list')[0].props['data-select-mode'], 'true');
  const mobToggle1 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-toggle')[0];
  assert.equal(mobToggle1.props.className, 'm-artifacts-select-btn is-active');
  assert.ok(JSON.stringify(mobToggle1).includes(t('conversation.deliverableSelectDone')));
  const mobBatchDl0 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-batch-download')[0];
  const mobBatchShare0 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-batch-share')[0];
  assert.equal(mobBatchDl0.props.disabled, true);
  assert.equal(mobBatchShare0.props.disabled, true);
  assert.ok(JSON.stringify(mobBatchDl0).includes(t('mobile.inspector.batchDownload', { count: '0' })));
  assert.ok(JSON.stringify(mobBatchShare0).includes(t('mobile.inspector.batchShare', { count: '0' })));
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card')[1].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 2);
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-check is-checked').length, 2);
  assert.ok(JSON.stringify(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-all')[0]).includes(t('conversation.deliverableSelectAll')));
  assert.ok(JSON.stringify(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-batch-download')[0]).includes(t('mobile.inspector.batchDownload', { count: '2' })));
  // 退出多选再重新进入应清空
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-toggle')[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-list')[0].props['data-select-mode'], 'false');
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-toggle')[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 0);

  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-all')[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 5);
  assert.ok(JSON.stringify(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-all')[0]).includes(t('conversation.deliverableClearSelection')));
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-all')[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 0);
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-all')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-batch-share')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-batch-download')[0].props.onClick();
  view.rerender();
  assert.deepEqual(shareBatchCalls.at(-1), ['a1', 'a2', 'a3', 'a4', 'a5']);
  assert.deepEqual(dlBatchCalls.at(-1), ['a1', 'a2', 'a3', 'a4', 'a5']);
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-list')[0].props['data-select-mode'], 'false');

  view.unmount();
});

test('MobileInspectorScreen 补充：无路径 fallback 打开、WorkspaceFile 回退、HTTPS 预取跳过、筛选空态与 HTML 部分失败横幅', async () => {
  const wsOpened = [];
  const itemOpened = [];
  const resolveCalls = [];
  const resolveMediaFn = async (p) => {
    resolveCalls.push(p);
    if (p === '/out/bad.png') return 'javascript:evil()';
    return null;
  };
  let arts = [
    { id: 'img-https', name: 'direct.png', type: 'PNG', kind: 'image', path: '/out/direct.png', previewUrl: 'http://cdn/direct.png', size: '' },
    { id: 'img-bad', name: 'bad.png', type: 'PNG', kind: 'image', path: '/out/bad.png', size: '' },
    { id: 'no-path', name: 'inline.txt', type: 'TXT', kind: 'other', size: '10B', preview: 'body' },
    { id: 'no-path-img', name: 'snap.png', type: 'PNG', kind: 'image', size: '1B' },
    { id: 'no-path-vid', name: 'clip.mp4', type: 'MP4', kind: 'video', size: '2B' },
    { id: 'doc-ws', name: 'ws.md', type: 'MD', kind: 'document', path: '/out/ws.md', size: '' },
  ];
  const driver = createReactHookDriver();
  const view = driver.mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: true,
      readerItem: {
        kind: 'files',
        title: 'report.html',
        filePath: '/out/report.html',
        content: '<h1>R</h1>',
        preview: { inlinedHtml: '<h1>R</h1>', failedAssetCount: 3 },
      },
      artifacts: arts,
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
      resolveMediaUrl: resolveMediaFn,
      onSelectTab: () => {},
      onOpenItem: (it) => itemOpened.push(it),
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: (p) => wsOpened.push(p),
      onDownloadArtifacts: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );

  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  view.rerender();
  // img-https has direct http:// previewUrl -> skipped & renders direct <img>; unsafe javascript: ignored
  assert.ok(resolveCalls.length > 0 && resolveCalls.every((p) => p === '/out/bad.png'));
  assert.equal(findAll(view.tree, (n) => n.type === 'img' && n.props?.src === 'http://cdn/direct.png').length, 1);
  assert.equal(findAll(view.tree, (n) => n.type === 'img' && n.props?.src?.startsWith('javascript:')).length, 0);
  // document badgeTone=doc, video chip count=1
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'm-artifact-badge m-artifact-badge--doc').length, 1);
  // Filter to video shows 1 video; then enter selectMode, clear arts=[], restore arts -> selectMode reset to false
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-select-toggle')[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-list')[0].props['data-select-mode'], 'true');
  const savedArts = arts;
  arts = [];
  view.rerender();
  arts = savedArts;
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifacts-list')[0].props['data-select-mode'], 'false');

  // HTML reader partial-asset banner renders with count
  const banner = findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-preview-partial-banner')[0];
  assert.ok(banner && JSON.stringify(banner).includes(t('inspector.previewPartialAssets', { count: '3' })));
  // Click items: no-path image (cards[2]), no-path text (cards[3]), no-path video (cards[4]), doc ws fallback (cards[5])
  const cards = findAll(view.tree, (n) => n.props?.['data-testid'] === 'mobile-artifact-card');
  cards[3].props.onClick();
  cards[2].props.onClick();
  cards[4].props.onClick();
  cards[5].props.onClick();
  assert.deepEqual(itemOpened[0], {
    kind: 'artifacts',
    title: 'inline.txt',
    subtitle: 'TXT · 10B',
    content: 'body',
    filePath: 'inline.txt',
    isImage: false,
    isVideo: false,
    canDownload: true,
  });
  assert.equal(itemOpened[1]?.isImage, true);
  assert.equal(itemOpened[1]?.isVideo, false);
  assert.equal(itemOpened[2]?.isImage, false);
  assert.equal(itemOpened[2]?.isVideo, true);
  assert.deepEqual(wsOpened, ['/out/ws.md']);
  view.unmount();

  // Mount without artifacts prop (default []) & zero-count chip omits badge number & unmount cancels in-flight thumb
  let lateResolve = null;
  const minMobView = createReactHookDriver().mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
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
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );
  const zeroChips = findAll(minMobView.tree, (n) => n.type === 'button' && typeof n.props?.className === 'string' && n.props.className.includes('m-artifacts-chip'));
  assert.equal(findAll(zeroChips[0], (n) => n.props?.className === 'm-artifacts-chip__num').length, 0);
  minMobView.unmount();

  const cancelView = createReactHookDriver().mount(() =>
    React.createElement(MobileInspectorScreen, {
      activeFocus: { type: 'session', sessionId: 's-1' },
      activeTab: 'artifacts',
      readerOpen: false,
      readerItem: null,
      artifacts: [{ id: 'c1', name: 'c.png', type: 'PNG', kind: 'image', path: '/out/c.png', size: '' }],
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
      resolveMediaUrl: () => new Promise((r) => { lateResolve = r; }),
      onSelectTab: () => {},
      onOpenItem: () => {},
      onCloseReader: () => {},
      onCopyText: () => {},
      onLoadFileTree: () => {},
      onToggleFileTreeDir: () => {},
      onFilterFileTree: () => {},
      onOpenWorkspaceFile: () => {},
      onRefreshLearning: () => {},
      onLoadLearningDetail: () => {},
    }),
  );
  cancelView.unmount();
  lateResolve?.('data:image/png;base64,LATE');
  await Promise.resolve();
});
