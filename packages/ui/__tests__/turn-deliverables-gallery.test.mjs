import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { TurnDeliverables } from '../dist/components-react/conversation/TurnDeliverables.js';
import { MediaLightbox } from '../dist/components-react/conversation/MediaLightbox.js';
import { t } from '../dist/i18n/index.js';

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

test('Scheme A TurnDeliverables 画廊多选批量下载/分享与 MediaLightbox 分享按钮', async () => {
  const batchDownloads = [];
  const batchShares = [];
  const driver = createReactHookDriver();
  const view = driver.mount(() =>
    React.createElement(TurnDeliverables, {
      isStreaming: false,
      messages: [
        {
          id: 'ast-batch',
          role: 'assistant',
          content: 'MEDIA:https://cdn.example.com/1.png\nMEDIA:https://cdn.example.com/2.png\nMEDIA:/out/spec.html',
        },
      ],
      onDownloadDeliverables: (items) => batchDownloads.push(items.map((d) => d.path)),
      onShareDeliverables: (items) => batchShares.push(items.map((d) => d.path)),
    }),
  );

  // 验证标题数量、图标 tone、副标题与 aria-label/title，并验证 stopPropagation
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables')[0].props['data-select-mode'], 'false');
  const titleSpan = findAll(view.tree, (n) => n.props?.className === 'conv-deliverables__title')[0];
  assert.ok(JSON.stringify(titleSpan).includes(t('conversation.deliverablesCount', { count: '3' })));
  assert.equal(findAll(view.tree, (n) => n.props?.className === 'conv-deliverable-doc__badge conv-deliverable-doc__badge--html').length, 1);
  assert.ok(JSON.stringify(findAll(view.tree, (n) => n.props?.className === 'conv-deliverable-doc__sub')[0]).includes(t('conversation.deliverableKindHtml')));

  const quickTileDl = findAll(view.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('conv-deliverable-tile__quick-dl'))[0];
  let quickStopped = 0;
  quickTileDl.props.onClick({ stopPropagation() { quickStopped += 1; } });
  assert.equal(quickStopped, 1);
  assert.equal(quickTileDl.props['aria-label'], t('conversation.deliverableDownload'));
  assert.equal(quickTileDl.props['data-tooltip'], t('conversation.deliverableDownload'));
  assert.equal(quickTileDl.props.title, undefined);

  const docActionBtns = findAll(view.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('conv-deliverable-doc__action-btn'));
  let docActStopped = 0;
  docActionBtns.forEach((btn) => {
    btn.props.onClick({ stopPropagation() { docActStopped += 1; } });
  });
  assert.equal(docActionBtns[0].props['aria-label'], t('conversation.deliverableDownload'));
  assert.equal(docActionBtns[0].props['data-tooltip'], t('conversation.deliverableDownload'));
  assert.equal(docActionBtns[0].props.title, undefined);
  assert.equal(docActionBtns[1].props['aria-label'], t('conversation.deliverableShare'));
  assert.equal(docActionBtns[1].props['data-tooltip'], t('conversation.deliverableShare'));
  assert.equal(docActionBtns[1].props.title, undefined);
  assert.equal(docActStopped, docActionBtns.length);
  assert.deepEqual(batchDownloads[0], ['https://cdn.example.com/1.png']);
  assert.deepEqual(batchDownloads[1], ['/out/spec.html']);
  assert.deepEqual(batchShares[0], ['/out/spec.html']);

  // 进入多选模式：检查 aria-pressed / selectDone 文案 / 0 选中时按钮 disabled & 文案
  const toggleBtn0 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle')[0];
  assert.equal(toggleBtn0.props['aria-pressed'], false);
  assert.ok(JSON.stringify(toggleBtn0).includes(t('conversation.deliverableSelect')));
  toggleBtn0.props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables')[0].props['data-select-mode'], 'true');
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-bar').length, 1);
  const toggleBtn1 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle')[0];
  assert.equal(toggleBtn1.props['aria-pressed'], true);
  assert.ok(JSON.stringify(toggleBtn1).includes(t('conversation.deliverableSelectDone')));
  const batchDlBtn0 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-download')[0];
  const batchShareBtn0 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-share')[0];
  assert.equal(batchDlBtn0.props.disabled, true);
  assert.equal(batchShareBtn0.props.disabled, true);
  assert.ok(JSON.stringify(batchDlBtn0).includes(t('conversation.deliverableBatchDownload')));
  assert.ok(JSON.stringify(batchShareBtn0).includes(t('conversation.deliverableBatchShare')));
  assert.ok(JSON.stringify(findAll(view.tree, (n) => n.props?.className === 'conv-deliverables__batch-count')[0]).includes(t('conversation.deliverableSelectedCount', { count: '0' })));

  // 单击图片与文档切换选中，校验 data-selected / data-checked / selectedCount 文案
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverable-image')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverable-file')[0].props.onClick({
    preventDefault() {},
    stopPropagation() {},
  });
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-download')[0].props.disabled, false);
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-share')[0].props.disabled, false);
  assert.ok(JSON.stringify(findAll(view.tree, (n) => n.props?.className === 'conv-deliverables__batch-count')[0]).includes(t('conversation.deliverableSelectedCount', { count: '2' })));
  assert.equal(findAll(view.tree, (n) => n.props?.['data-checked'] === 'true').length, 2);
  assert.equal(findAll(view.tree, (n) => n.props?.['data-checked'] === 'false').length, 1);
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'true').length, 2);
  assert.equal(findAll(view.tree, (n) => n.props?.['data-selected'] === 'false').length, 1);
  // 再点 toggle 退出多选，selection 清空；重新进入多选保持清零
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle')[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables')[0].props['data-select-mode'], 'false');
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle')[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-checked'] === 'true').length, 0);

  // 全选 -> 文案切换 -> 清空 -> 再全选 -> 批量分享 -> 批量下载并退出多选
  const selAllBtn0 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-all')[0];
  assert.ok(JSON.stringify(selAllBtn0).includes(t('conversation.deliverableSelectAll')));
  selAllBtn0.props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-checked'] === 'true').length, 3);
  const selAllBtn1 = findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-all')[0];
  assert.ok(JSON.stringify(selAllBtn1).includes(t('conversation.deliverableClearSelection')));
  selAllBtn1.props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-checked'] === 'true').length, 0);
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-all')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-share')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-download')[0].props.onClick();
  view.rerender();
  assert.equal(batchShares.at(-1)?.length, 3);
  assert.equal(batchDownloads.at(-1)?.length, 3);
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables')[0].props['data-select-mode'], 'false');
  view.unmount();

  const sharedLb = [];
  const lbDriver = createReactHookDriver();
  const lbView = lbDriver.mount(() =>
    React.createElement(MediaLightbox, {
      items: [{ id: 's1', src: 'data:image/png;base64,AA==', name: 's1.png' }],
      initialIndex: 0,
      onClose() {},
      onShare: (item) => sharedLb.push(item.name),
    }),
  );
  findAll(lbView.tree, (n) => n.props?.['data-testid'] === 'lightbox-share')[0].props.onClick();
  assert.deepEqual(sharedLb, ['s1.png']);
  lbView.unmount();

  // 仅传 onDownloadMediaItem + 视频/markdown/code 分支、image 无 lightbox 回退 onOpenFile、failed 重试/打开按钮与空列表重置
  const singleDl = [];
  const openedFiles2 = [];
  const vidShares = [];
  let tdItems = [
    { id: 'i1', kind: 'image', path: 'https://cdn.example.com/only.png', name: 'only.png', messageId: 'm1', source: 'media_tag' },
    { id: 'i2', kind: 'image', path: '/out/failed.png', name: 'failed.png', messageId: 'm1', source: 'media_tag' },
    { id: 'v1', kind: 'video', path: 'https://cdn.example.com/clip.mp4', name: 'clip.mp4', messageId: 'm1', source: 'media_tag' },
    { id: 'm1', kind: 'markdown', path: '/out/readme.md', name: 'readme.md', messageId: 'm1', source: 'media_tag' },
    { id: 'c1', kind: 'other', path: '/out/raw', name: '', messageId: 'm1', source: 'media_tag' },
  ];
  const minDriver = createReactHookDriver();
  const minView = minDriver.mount(() =>
    React.createElement(TurnDeliverables, {
      isStreaming: false,
      deliverables: tdItems,
      messages: [],
      resolveMediaUrl: async () => null,
      onDownloadMediaItem: (item) => singleDl.push(item),
      onShareDeliverables: (items) => vidShares.push(items.map((x) => x.id)),
      onOpenFile: (p) => openedFiles2.push(p),
    }),
  );
  // markdown badge tone = doc, document = doc, other = code; 副标题与无扩展名回退严格断言
  assert.equal(findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-doc__badge conv-deliverable-doc__badge--doc').length, 1);
  assert.equal(findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-doc__badge conv-deliverable-doc__badge--code').length, 1);
  assert.ok(JSON.stringify(findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-doc__sub')).includes(t('conversation.deliverableKindVideo')));
  assert.ok(JSON.stringify(findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-doc__sub')).includes(t('conversation.deliverableKindDoc')));
  assert.ok(JSON.stringify(findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-doc__sub')).includes(t('conversation.deliverableKindFile')));
  // aria-label on image tile & video card title/data-selected
  assert.equal(findAll(minView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverable-image')[0].props['aria-label'], t('conversation.attachmentPreview', { name: 'only.png' }));
  assert.equal(findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-doc-wrap conv-deliverable-doc-wrap--video')[0].props['data-selected'], 'false');
  const videoOpenBtn = findAll(minView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverable-video-open')[0];
  assert.equal(videoOpenBtn.props['aria-label'], t('conversation.deliverableOpen'));
  assert.equal(videoOpenBtn.props['data-tooltip'], t('conversation.deliverableOpen'));
  assert.equal(videoOpenBtn.props.title, undefined);
  // Without onOpenMediaLightbox, clicking image calls onOpenFile
  findAll(minView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverable-image')[0].props.onClick();
  assert.deepEqual(openedFiles2, ['https://cdn.example.com/only.png']);
  // Quick dl uses resolvedUrl || previewUrl || path via onDownloadMediaItem
  findAll(minView.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('conv-deliverable-tile__quick-dl'))[0].props.onClick({ stopPropagation() {} });
  assert.equal(singleDl[0].name, 'only.png');
  assert.equal(singleDl[0].src, 'https://cdn.example.com/only.png');
  // Wait for async resolveMediaUrl(null) to mark /out/failed.png as failed, then trigger img onError too
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  minView.rerender();
  const imgEls = findAll(minView.tree, (n) => n.type === 'img' && n.props?.className === 'conv-deliverable-tile__img');
  imgEls[0]?.props.onError?.();
  minView.rerender();
  const retryBtns = findAll(minView.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('conv-deliverable-retry-btn'));
  assert.ok(retryBtns.length >= 2);
  assert.ok(JSON.stringify(retryBtns).includes(t('conversation.deliverableRetry')));
  assert.ok(JSON.stringify(retryBtns).includes(t('conversation.deliverableOpen')));
  retryBtns.forEach((b) => b.props.onClick?.());
  // Video select mode & video share & video open buttons
  const docBtns = findAll(minView.tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('conv-deliverable-doc__action-btn'));
  docBtns.forEach((b) => b.props.onClick?.({ stopPropagation() {} }));
  assert.ok(vidShares.some((ids) => ids.includes('v1')));
  assert.ok(openedFiles2.includes('https://cdn.example.com/clip.mp4'));
  findAll(minView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle')[0].props.onClick();
  minView.rerender();
  findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-doc-card conv-deliverable-video__trigger')[0].props.onClick();
  minView.rerender();
  assert.equal(findAll(minView.tree, (n) => n.props?.['data-checked'] === 'true').length, 1);
  assert.equal(findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-doc-wrap conv-deliverable-doc-wrap--video')[0].props['data-selected'], 'true');
  // Clearing deliverables to [] must exit selectMode and reset selection even if items return
  tdItems = [];
  minView.rerender();
  tdItems = [
    { id: 'i-one', kind: 'image', path: 'https://cdn.example.com/one.png', name: 'one.png', messageId: 'm2', source: 'media_tag' },
  ];
  minView.rerender();
  assert.equal(findAll(minView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables')[0].props['data-select-mode'], 'false');
  assert.equal(findAll(minView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle').length, 0, '单条目时 canBatch 必须隐藏多选开关');
  minView.unmount();

  // Only 1 deliverable even with callbacks -> canBatch=false; 2 items -> canBatch=true; document kind icon & subtitle
  const twoDocView = createReactHookDriver().mount(() =>
    React.createElement(TurnDeliverables, {
      isStreaming: false,
      deliverables: [
        { id: 'd1', kind: 'document', path: '/out/spec.pdf', name: 'spec.pdf', messageId: 'm1', source: 'media_tag' },
        { id: 'd2', kind: 'image', path: '/out/x.png', previewUrl: 'https://cdn/x.png', name: 'x.png', messageId: 'm1', source: 'media_tag' },
      ],
      messages: [],
      onShareDeliverables: () => {},
    }),
  );
  assert.equal(findAll(twoDocView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle').length, 1);
  assert.equal(findAll(twoDocView.tree, (n) => n.props?.className === 'conv-deliverable-doc__badge conv-deliverable-doc__badge--doc').length, 1);
  assert.ok(JSON.stringify(twoDocView.tree).includes(t('conversation.deliverableKindDoc')));
  twoDocView.unmount();

  const mobTurnView = createReactHookDriver().mount(() =>
    React.createElement(TurnDeliverables, {
      density: 'mobile',
      deliverables: [
        { id: 'img-m', kind: 'image', path: '/out/m.png', previewUrl: 'https://cdn/m.png', name: 'm.png', messageId: 'm1', source: 'media_tag' },
        { id: 'vid-m', kind: 'video', path: '/out/m.mp4', previewUrl: 'https://cdn/m.mp4', name: 'm.mp4', messageId: 'm1', source: 'media_tag' },
      ],
      messages: [],
      onOpenFile: () => {},
      onDownloadDeliverables: () => {},
      onShareDeliverables: () => {},
    }),
  );
  const mobToggle = findAll(mobTurnView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle')[0];
  assert.ok(mobToggle.props.className.includes('h-8'), '移动端 TurnDeliverables toggle 必须用 sm (h-8) + halo');
  assert.ok(mobToggle.props.className.includes('after:-inset-y-2'));
  const mobMediaWrap = findAll(mobTurnView.tree, (n) => n.props?.['data-pattern'] === 'media-action-buttons')[0];
  assert.ok(mobMediaWrap.props.className.includes('gap-4'));
  const mobVidOpen = findAll(mobTurnView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverable-video-open')[0];
  assert.ok(mobVidOpen.props.className.includes('size-8') && mobVidOpen.props.className.includes('after:-inset-2'));
  assert.equal(mobVidOpen.props['data-tooltip'], undefined);
  assert.equal(mobVidOpen.props.title, undefined);
  mobToggle.props.onClick();
  mobTurnView.rerender();
  assert.equal(findAll(mobTurnView.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-bar')[0].props['data-density'], 'mobile');
  mobTurnView.unmount();
});

test('conversation.css: 成果物画廊随对话区动态铺满且采用左聚合标题栏与紧凑操作条', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const css = fs.readFileSync(path.resolve(here, '../src/styles/conversation.css'), 'utf8');
  assert.ok(css.includes('container-name: deliverables;'), '必须定义 deliverables 容器查询作用域');

  const headerBlock = /\.conv-deliverables__header\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.match(headerBlock, /justify-content:\s*flex-start;/, '桌面端标题栏应左聚合对齐');
  assert.equal(/1120px/.test(headerBlock), false, '.conv-deliverables__header 不得再写死 1120px');

  const batchBarBlock = /\.conv-deliverables__batch-bar\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.match(batchBarBlock, /width:\s*fit-content;/, '桌面端多选操作条应紧凑贴合内容');
  assert.equal(/1120px/.test(batchBarBlock), false, '.conv-deliverables__batch-bar 不得再写死 1120px');

  const mobileBatchBarBlock = /\.m-shell\s+\.conv-deliverables__batch-bar\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.match(mobileBatchBarBlock, /width:\s*100%;/, '移动端多选操作条应保持全宽');

  const imagesBlock = /\.conv-deliverables__images\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.equal(/max-width:\s*660px/.test(imagesBlock), false, '.conv-deliverables__images 不得再写死 660px');
  assert.equal(/1120px/.test(imagesBlock), false, '.conv-deliverables__images 不得再写死 1120px');

  const multiImagesBlock = /\.conv-deliverables__images\[data-count="multi"\]\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.match(multiImagesBlock, /repeat\(auto-fill,\s*minmax\(min\(100%,\s*192px\),\s*1fr\)\)/, '多图画廊应使用 auto-fill 动态列轨');
  assert.match(multiImagesBlock, /max-width:\s*100%;/, '多图画廊应铺满对话区宽度');

  const oneImageBlock = /\.conv-deliverables__images\[data-count="1"\]\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.match(oneImageBlock, /380px/, '单图应保留 380px 保护上限');
  const twoImageBlock = /\.conv-deliverables__images\[data-count="2"\]\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.match(twoImageBlock, /540px/, '双图应保留 540px 保护上限');

  const docsBlock = /\.conv-deliverables__docs\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.equal(/1120px/.test(docsBlock), false, '.conv-deliverables__docs 不得再写死 1120px');
  assert.match(docsBlock, /max-width:\s*100%;/, '文档网格应铺满对话区宽度');
  assert.match(docsBlock, /repeat\(auto-fill,/, '文档网格应使用 auto-fill 动态列轨');
});
