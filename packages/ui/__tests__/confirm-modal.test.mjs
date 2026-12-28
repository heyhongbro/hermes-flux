import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConfirmModal } from '../dist/components-react/ConfirmModal.js';
import { mountConfirmModal } from '../dist/components-react/mount-shell-components.js';
import { setLocale, t } from '../dist/i18n/index.js';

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

function findById(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findById(item, id);
      if (hit) return hit;
    }
    return null;
  }
  if (node.props?.id === id) return node;
  return findById(node.props?.children, id);
}

test('ConfirmModal renders closed, normal, danger, and escaped input variants', () => {
  setLocale('zh-CN');
  assert.equal(renderToStaticMarkup(React.createElement(ConfirmModal, { isOpen: false, title: 'T', message: 'M' })), '');

  const normalHtml = renderToStaticMarkup(
    React.createElement(ConfirmModal, { isOpen: true, title: '', message: 'Continue?' }),
  );
  assert.ok(normalHtml.includes('id="flux-confirm-modal-overlay"'));
  assert.ok(normalHtml.includes('data-flux-island=""'));
  assert.ok(normalHtml.includes('role="dialog"'));
  assert.ok(normalHtml.includes('aria-modal="true"'));
  assert.ok(normalHtml.includes(t('common.confirm')));
  assert.ok(normalHtml.includes('btn-tint-primary'));
  const actions = normalHtml.match(/<button[^>]*data-action-size="true"[^>]*>/g) ?? [];
  assert.equal(actions.length, 2);
  for (const action of actions) {
    assert.match(action, /data-density="desktop"/);
    assert.match(action, /\bh-8\b/);
    assert.doesNotMatch(action, /min-h-11/);
  }
  assert.equal(normalHtml.includes('id="flux-confirm-modal-input"'), false);

  const dangerInputHtml = renderToStaticMarkup(
    React.createElement(ConfirmModal, {
      isOpen: true,
      isDanger: true,
      title: 'Delete',
      message: 'Confirm?',
      inputLabel: 'A < B',
      inputDefaultValue: '"><script>',
    }),
  );
  assert.ok(dangerInputHtml.includes('btn-tint-destructive'));
  assert.ok(dangerInputHtml.includes(t('ctx.delete')));
  assert.match(dangerInputHtml, /<input[^>]*\bh-9\b/);
  assert.doesNotMatch(dangerInputHtml, /<input[^>]*\bmin-h-11\b/);
  assert.match(dangerInputHtml, /aria-label="A &lt; B"/);
  assert.doesNotMatch(dangerInputHtml, /<script>/);

  const mobileInputHtml = renderToStaticMarkup(
    React.createElement(ConfirmModal, {
      density: 'mobile',
      isOpen: true,
      title: 'Rename',
      message: 'Confirm?',
      inputDefaultValue: 'demo',
    }),
  );
  assert.match(mobileInputHtml, /<input[^>]*\bmin-h-11\b/);
});

test('ConfirmModal handles buttons, backdrop click, card click, Enter & IME composition guard', () => {
  const events = [];
  let props = {
    isOpen: true,
    title: 'New Folder',
    message: 'Enter folder name',
    inputPlaceholder: 'Folder',
    inputDefaultValue: 'init',
    onConfirm: (val) => events.push(['confirm', val]),
    onCancel: () => events.push(['cancel']),
  };
  const driver = createHookDriver();
  const mounted = driver.mount(() => React.createElement(ConfirmModal, props));

  // Change input & verify Enter respects IME composing
  const input = findById(mounted.tree, 'flux-confirm-modal-input');
  input.props.onChange({ target: { value: 'docs' } });
  mounted.rerender();

  const updatedInput = findById(mounted.tree, 'flux-confirm-modal-input');
  updatedInput.props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: true },
    keyCode: 229,
    preventDefault: () => {},
    stopPropagation: () => {},
  });
  assert.deepEqual(events, [], 'IME composing Enter must not submit');

  let prevented = false;
  let stopped = false;
  updatedInput.props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: false },
    keyCode: 13,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.deepEqual(events, [['confirm', 'docs']]);

  // OK button forwards current input value
  findById(mounted.tree, 'btn-confirm-modal-ok').props.onClick({ stopPropagation: () => {} });
  assert.deepEqual(events[1], ['confirm', 'docs']);

  // Cancel & Close buttons stopPropagation and call onCancel
  for (const btnId of ['btn-confirm-modal-cancel', 'btn-confirm-modal-close']) {
    let s = false;
    findById(mounted.tree, btnId).props.onClick({ stopPropagation: () => { s = true; } });
    assert.equal(s, true);
  }
  assert.deepEqual(events.slice(2), [['cancel'], ['cancel']]);

  // Overlay click closes only when target === currentTarget
  const overlay = findById(mounted.tree, 'flux-confirm-modal-overlay');
  overlay.props.onClick({ target: { id: 'card' }, currentTarget: overlay, stopPropagation: () => {} });
  assert.equal(events.length, 4);
  overlay.props.onClick({ target: overlay, currentTarget: overlay, stopPropagation: () => {} });
  assert.equal(events.length, 5);
  assert.deepEqual(events[4], ['cancel']);

  // Non-input confirm passes undefined to onConfirm
  props = {
    isOpen: true,
    title: 'Delete',
    message: 'Really?',
    onConfirm: (val) => events.push(['confirm-no-input', val]),
    onCancel: () => events.push(['cancel']),
  };
  mounted.rerender();
  findById(mounted.tree, 'btn-confirm-modal-ok').props.onClick({ stopPropagation: () => {} });
  assert.deepEqual(events[5], ['confirm-no-input', undefined]);
});

test('ConfirmModal auto-focuses input/cancel and traps Tab/Shift+Tab', () => {
  const savedDoc = globalThis.document;
  try {
    const focusLog = [];
    let selectedCount = 0;
    const inputEl = { id: 'flux-confirm-modal-input', value: 'hello', focus: () => { focusLog.push('input'); mockDoc.activeElement = inputEl; }, select: () => { selectedCount += 1; } };
    const cancelEl = { id: 'btn-confirm-modal-cancel', focus: () => { focusLog.push('cancel'); mockDoc.activeElement = cancelEl; } };
    const okEl = { id: 'btn-confirm-modal-ok', focus: () => { focusLog.push('ok'); mockDoc.activeElement = okEl; } };
    const items = [inputEl, cancelEl, okEl];
    const cardEl = {
      contains: (el) => items.includes(el),
      querySelectorAll: () => items,
      querySelector: (sel) => (sel === '#btn-confirm-modal-cancel' ? cancelEl : null),
    };
    const mockDoc = { activeElement: null };
    globalThis.document = mockDoc;

    // Manually attach refs through a fresh hook driver via direct ref mutation check
    const driver = createHookDriver();
    const mounted = driver.mount(() =>
      React.createElement(ConfirmModal, {
        isOpen: true,
        title: 'Rename',
        message: 'Name',
        inputDefaultValue: 'hello',
      }),
    );
    const cardNode = findById(mounted.tree, 'flux-confirm-modal-card');
    assert.ok(cardNode?.props?.ref);
    cardNode.props.ref.current = cardEl;

    // Verify Tab wraps from last -> first and Shift+Tab wraps from first -> last
    mockDoc.activeElement = inputEl;
    let prevented = false;
    cardNode.props.onKeyDown({ key: 'Tab', shiftKey: true, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(mockDoc.activeElement, okEl);

    prevented = false;
    cardNode.props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(mockDoc.activeElement, inputEl);

    // Non-Tab key is ignored
    prevented = false;
    cardNode.props.onKeyDown({ key: 'a', shiftKey: false, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, false);

    // Verify auto-focus & auto-select run when refs are attached before effect flush
    const effectFns = [];
    const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const prevH = internals.H;
    let refCall = 0;
    internals.H = {
      useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
      useRef: () => ({ current: refCall++ === 0 ? cardEl : inputEl }),
      useEffect: (eff) => effectFns.push(eff),
      useLayoutEffect: () => {},
      useCallback: (cb) => cb,
      useMemo: (f) => f(),
      useContext: (c) => c?._currentValue,
      useId: () => 'cm-focus-id',
    };
    try {
      mockDoc.activeElement = null;
      ConfirmModal({ isOpen: true, title: 'Rename', message: 'Name', inputDefaultValue: 'hello' });
      for (const eff of effectFns) eff();
      assert.equal(selectedCount, 1, '打开输入弹窗时必须自动选中默认文本');
      assert.equal(mockDoc.activeElement, inputEl, '打开输入弹窗时必须自动聚焦输入框');
    } finally {
      internals.H = prevH;
    }
    assert.equal(focusLog.includes('ok'), true);
    assert.equal(focusLog.includes('input'), true);
  } finally {
    globalThis.document = savedDoc;
  }
});

test('mountConfirmModal mounts and updates via createShellMountUpdater', () => {
  const renders = [];
  const host = { isConnected: true };
  let props = { isOpen: false, title: 'T', message: 'M' };
  const update = mountConfirmModal(
    host,
    () => props,
    () => ({ render: (el) => renders.push(el.props) }),
  );
  assert.equal(renders.length, 1);
  assert.equal(renders[0].isOpen, false);
  props = { isOpen: true, title: 'Open', message: 'Body', isDanger: true };
  update();
  assert.equal(renders.length, 2);
  assert.equal(renders[1].isOpen, true);
  assert.equal(renders[1].isDanger, true);
});
