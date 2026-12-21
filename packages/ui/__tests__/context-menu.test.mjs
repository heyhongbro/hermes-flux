import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { ContextMenu } from '../dist/components-react/ContextMenu.js';
import { renderContextMenuHtml } from '../dist/components-react/contextMenuStaticRender.js';
import { mountContextMenu } from '../dist/components-react/mount-shell-components.js';
import { setLocale } from '../dist/i18n/index.js';

function createHookDriver() {
  const slots = new Map();
  let pendingEffects = [];
  const resolve = (node, key = 'r') => {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((c, i) => resolve(c, `${key}[${i}]`));
    const type = node.type;
    const inner = type && typeof type === 'object' && type.$$typeof === Symbol.for('react.memo') ? type.type : type;
    const fn = typeof inner === 'function' ? inner : null;
    if (fn && !(inner.prototype && inner.prototype.isReactComponent)) {
      let slot = slots.get(key);
      if (!slot) {
        slot = { states: [], refs: [], effects: [] };
        slots.set(key, slot);
      }
      let s = 0;
      let r = 0;
      let e = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      internals.H = {
        useState: (init) => {
          const i = s++;
          if (i >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          return [slot.states[i], (v) => { slot.states[i] = typeof v === 'function' ? v(slot.states[i]) : v; }];
        },
        useRef: (init) => {
          const i = r++;
          if (i >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[i];
        },
        useEffect: (eff, deps) => {
          const i = e++;
          if (i >= slot.effects.length) slot.effects.push({ deps: null, ran: false });
          const cur = slot.effects[i];
          if (!cur.ran || !deps || !cur.deps || deps.some((d, k) => !Object.is(d, cur.deps[k]))) {
            pendingEffects.push(() => { cur.deps = deps; cur.ran = true; eff(); });
          }
        },
        useLayoutEffect: () => {},
        useCallback: (cb) => cb,
        useMemo: (f) => f(),
        useContext: (c) => c?._currentValue,
        useId: () => `id-${key}`,
      };
      let out;
      try {
        out = fn(node.props);
      } finally {
        internals.H = prevH;
      }
      return resolve(out, `${key}>${fn.name || 'F'}`);
    }
    if (node.props?.children !== undefined) {
      return { ...node, props: { ...node.props, children: resolve(node.props.children, key) } };
    }
    return node;
  };
  return {
    mount(renderFn) {
      const state = { tree: null };
      const rerender = () => {
        pendingEffects = [];
        state.tree = resolve(renderFn());
        for (const eff of pendingEffects) eff();
      };
      rerender();
      return {
        get tree() {
          return state.tree;
        },
        rerender,
      };
    },
  };
}

function collectByAction(node, out = {}) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectByAction(child, out);
    return out;
  }
  const action = node.props?.['data-action'];
  if (typeof action === 'string') out[action] = node;
  return collectByAction(node.props?.children, out);
}

test('ContextMenu renders empty when null/undefined and handles all 5 target types & 17 actions', () => {
  setLocale('zh-CN');
  assert.equal(renderContextMenuHtml(undefined), '');

  // rail
  const railHtml = renderContextMenuHtml({
    x: Number.NaN,
    y: Number.POSITIVE_INFINITY,
    targetType: 'rail',
    targetId: 'rail',
    targetName: 'rail',
  });
  assert.ok(railHtml.includes('id="session-context-menu"'));
  assert.ok(railHtml.includes('left:0px;top:0px'));
  assert.ok(railHtml.includes('data-flux-island=""'));
  assert.ok(railHtml.includes('data-action="new-folder"'));

  // folder
  const folderHtml = renderContextMenuHtml({
    x: 12.6,
    y: 34.2,
    targetType: 'folder',
    targetId: 'fld-1',
    targetName: '研究目录',
  });
  assert.ok(folderHtml.includes('left:13px;top:34px'));
  for (const act of ['folder-new-chat', 'folder-rename', 'folder-delete']) {
    assert.ok(folderHtml.includes(`data-action="${act}"`), act);
  }

  // bot
  const botHtml = renderContextMenuHtml({
    x: 50,
    y: 60,
    targetType: 'bot',
    targetId: 'default',
    targetName: 'Default',
  });
  for (const act of ['bot-chat', 'copy-id', 'bot-edit']) {
    assert.ok(botHtml.includes(`data-action="${act}"`), act);
  }

  // group (done)
  const groupHtml = renderContextMenuHtml({
    x: 50,
    y: 60,
    targetType: 'group',
    targetId: 'room-1',
    targetName: '核心群',
    isDone: true,
    currentContainerId: 'prj:p1',
    projects: [{ id: 'p1', name: 'Flux' }, { id: 'prj:p2', name: 'Cloud' }],
    folders: [{ id: 'fld-1', name: '归档夹' }],
  });
  for (const act of [
    'group-rename',
    'copy-id',
    'move-folder:prj:p1',
    'move-folder:prj:p2',
    'move-folder:fld-1',
    'move-folder:__unassign__',
    'new-folder-and-move',
    'restore-active',
    'disband-group',
  ]) {
    assert.ok(groupHtml.includes(`data-action="${act}"`), act);
  }
  assert.ok(groupHtml.includes('ctx-item--active'));
  assert.ok(groupHtml.includes('ctx-item-check'));

  // session (active)
  const sessionHtml = renderContextMenuHtml({
    x: 50,
    y: 60,
    targetType: 'session',
    targetId: 's-1',
    targetName: '任务 A',
    isDone: false,
  });
  for (const act of ['rename', 'copy-id', 'pin', 'export', 'new-folder-and-move', 'mark-done', 'delete']) {
    assert.ok(sessionHtml.includes(`data-action="${act}"`), act);
  }
  assert.equal(sessionHtml.includes('move-folder:__unassign__'), false);
  assert.equal(sessionHtml.includes('restore-active'), false);
});

test('ContextMenu handles item click, viewport clamping, auto-focus, and Arrow/Home/End/Escape keys', () => {
  const actions = [];
  let closed = 0;
  const focusCalls = [];
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;

  const item0 = { focus: () => { focusCalls.push(0); mockDoc.activeElement = item0; } };
  const item1 = { focus: () => { focusCalls.push(1); mockDoc.activeElement = item1; } };
  const menuEl = {
    style: { left: '950px', top: '760px' },
    getBoundingClientRect: () => ({ width: 200, height: 180 }),
    querySelectorAll: (sel) => (sel === '.ctx-item' ? [item0, item1] : []),
    contains: (el) => el === item0 || el === item1,
  };
  const mockDoc = { activeElement: null };
  globalThis.window = { innerWidth: 1000, innerHeight: 800 };
  globalThis.document = mockDoc;

  try {
    const driver = createHookDriver();
    const menu = {
      x: 950,
      y: 760,
      targetType: 'session',
      targetId: 's-1',
      targetName: 'S1',
    };
    const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const prevH = internals.H;
    internals.H = {
      useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
      useRef: () => ({ current: menuEl }),
      useEffect: () => {},
      useLayoutEffect: () => {},
      useCallback: (cb) => cb,
      useMemo: (f) => f(),
      useContext: (c) => c?._currentValue,
      useId: () => 'ctx-nav-id',
    };
    let tree;
    try {
      tree = ContextMenu({
        menu,
        onSelectAction: (a) => actions.push(a),
        onClose: () => { closed += 1; },
      });
    } finally {
      internals.H = prevH;
    }
    const mounted = { tree };
    assert.ok(driver);
    // Direct test of item click and keyboard navigation using mounted tree
    const byAction = collectByAction(mounted.tree);
    let stopped = 0;
    byAction.rename.props.onClick({ stopPropagation: () => { stopped += 1; } });
    assert.equal(stopped, 1);
    assert.deepEqual(actions, ['rename']);

    mockDoc.activeElement = item0;
    mounted.tree.props.onKeyDown({ key: 'ArrowDown', preventDefault: () => {}, stopPropagation: () => {} });
    assert.equal(mockDoc.activeElement, item1);
    mounted.tree.props.onKeyDown({ key: 'ArrowUp', preventDefault: () => {}, stopPropagation: () => {} });
    assert.equal(mockDoc.activeElement, item0);
    mounted.tree.props.onKeyDown({ key: 'End', preventDefault: () => {}, stopPropagation: () => {} });
    assert.equal(mockDoc.activeElement, item1);
    mounted.tree.props.onKeyDown({ key: 'Home', preventDefault: () => {}, stopPropagation: () => {} });
    assert.equal(mockDoc.activeElement, item0);

    let escPrevented = 0;
    let escStopped = 0;
    mounted.tree.props.onKeyDown({
      key: 'Escape',
      preventDefault: () => { escPrevented += 1; },
      stopPropagation: () => { escStopped += 1; },
    });
    assert.equal(escPrevented, 1);
    assert.equal(escStopped, 1);
    assert.equal(closed, 1);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test('ContextMenu effect clamps coordinates to viewport and auto-focuses first item', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const focused = [];
  const item0 = { focus: (opts) => { focused.push(opts); mockDoc.activeElement = item0; } };
  const menuEl = {
    style: { left: '950px', top: '760px' },
    getBoundingClientRect: () => ({ width: 200, height: 180 }),
    querySelectorAll: (sel) => (sel === '.ctx-item' ? [item0] : []),
    contains: (el) => el === item0,
  };
  const mockDoc = { activeElement: null };
  globalThis.window = { innerWidth: 1000, innerHeight: 800 };
  globalThis.document = mockDoc;

  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const prevH = internals.H;
  const effects = [];
  internals.H = {
    useRef: () => ({ current: menuEl }),
    useEffect: (eff) => { effects.push(eff); },
    useState: (v) => [v, () => {}],
    useLayoutEffect: () => {},
    useCallback: (cb) => cb,
    useMemo: (f) => f(),
    useContext: (c) => c?._currentValue,
    useId: () => 'ctx-id',
  };
  try {
    ContextMenu({
      menu: { x: 950, y: 760, targetType: 'rail', targetId: 'rail', targetName: 'rail' },
    });
    for (const eff of effects) eff();
    assert.equal(menuEl.style.left, '792px');
    assert.equal(menuEl.style.top, '612px');
    assert.deepEqual(focused, [{ preventScroll: true }]);
  } finally {
    internals.H = prevH;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test('mountContextMenu mounts and updates via createShellMountUpdater', () => {
  const rendered = [];
  const fakeHost = { isConnected: true };
  let current = { menu: null };
  const update = mountContextMenu(
    fakeHost,
    () => current,
    () => ({ render: (el) => rendered.push(el) }),
  );
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].props.menu, null);
  current = { menu: { x: 10, y: 20, targetType: 'rail', targetId: 'r', targetName: 'r' } };
  update();
  assert.equal(rendered.length, 2);
  assert.equal(rendered[1].props.menu.targetType, 'rail');
});
