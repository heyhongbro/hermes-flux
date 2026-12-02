import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { TurnDeliverables } from '../dist/components-react/conversation/TurnDeliverables.js';
import { MediaLightbox } from '../dist/components-react/conversation/MediaLightbox.js';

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

test('Scheme A TurnDeliverables 画廊多选批量下载/分享与 MediaLightbox 分享按钮', () => {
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

  const quickTileDl = findAll(view.tree, (n) => n.props?.className === 'conv-deliverable-tile__quick-dl')[0];
  quickTileDl.props.onClick({ stopPropagation() {} });
  const docActionBtns = findAll(view.tree, (n) => n.props?.className === 'conv-deliverable-doc__action-btn');
  docActionBtns.forEach((btn) => btn.props.onClick({ stopPropagation() {} }));
  assert.ok(batchDownloads.length >= 2);
  assert.ok(batchShares.length >= 1);

  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-toggle')[0].props.onClick();
  view.rerender();
  assert.equal(findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-bar').length, 1);

  // 多选状态下点击单张图片与文档切换选中，再全选/取消全选/批量操作
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverable-image')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverable-file')[0].props.onClick({
    preventDefault() {},
    stopPropagation() {},
  });
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-all')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-all')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-select-all')[0].props.onClick();
  view.rerender();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-share')[0].props.onClick();
  findAll(view.tree, (n) => n.props?.['data-testid'] === 'turn-deliverables-batch-download')[0].props.onClick();
  view.rerender();
  assert.equal(batchShares.at(-1)?.length, 3);
  assert.equal(batchDownloads.at(-1)?.length, 3);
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

  // 仅传 onDownloadMediaItem + 视频/未知文档扩展名 + 空列表卸载重置分支
  const singleDl = [];
  let tdItems = [
    { id: 'i1', kind: 'image', path: 'https://cdn.example.com/only.png', name: 'only.png', messageId: 'm1', source: 'media_tag' },
    { id: 'v1', kind: 'video', path: 'https://cdn.example.com/clip.mp4', name: 'clip.mp4', messageId: 'm1', source: 'media_tag' },
    { id: 'f1', kind: 'document', path: '/out/raw', name: 'raw', messageId: 'm1', source: 'media_tag' },
  ];
  const minDriver = createReactHookDriver();
  const minView = minDriver.mount(() =>
    React.createElement(TurnDeliverables, {
      isStreaming: false,
      deliverables: tdItems,
      messages: [],
      onDownloadMediaItem: (item) => singleDl.push(item.name),
    }),
  );
  findAll(minView.tree, (n) => n.props?.className === 'conv-deliverable-tile__quick-dl')[0].props.onClick({ stopPropagation() {} });
  assert.deepEqual(singleDl, ['only.png']);
  tdItems = [];
  minView.rerender();
  minView.unmount();
});

test('conversation.css: 成果物画廊使用容器查询按宽度自适应 2/3/4/5 列且不再写死 660px', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const css = fs.readFileSync(path.resolve(here, '../src/styles/conversation.css'), 'utf8');
  assert.ok(css.includes('container-name: deliverables;'), '必须定义 deliverables 容器查询作用域');
  assert.ok(css.includes('@container deliverables (min-width: 520px)'), '缺少 520px 3列断点');
  assert.ok(css.includes('@container deliverables (min-width: 700px)'), '缺少 700px 4列断点');
  assert.ok(css.includes('@container deliverables (min-width: 940px)'), '缺少 940px 5列断点');
  assert.ok(css.includes('--deliverables-cols: 4;'), '缺少 4 列自适应变量');
  assert.ok(css.includes('--deliverables-cols: 5;'), '缺少 5 列自适应变量');
  const imagesBlock = /\.conv-deliverables__images\s*\{([\s\S]*?)\}/.exec(css)?.[1] || '';
  assert.equal(/max-width:\s*660px/.test(imagesBlock), false, '.conv-deliverables__images 不得再写死 660px');
});
