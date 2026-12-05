/**
 * 48px 思考深度推拉引擎、ReasoningDepthBar、移动端模型抽屉与设置模型选择器单测
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { setLocale, t } from '../dist/i18n/index.js';
import {
  REASONING_SCRUB_MAX_INDEX,
  REASONING_SCRUB_STOPS,
  computeNeuralRingPoint,
  computeScrubPosition,
  detectDarkThemeSurface,
  indexToReasoningLevel,
  mountReasoningDepthScrubber,
  normalizeReasoningScrubLevel,
  reasoningLevelToIndex,
  stepSpringPhysics,
} from '../dist/lib/reasoningDepthScrubber.js';
import { ReasoningDepthBar } from '../dist/components-react/primitives/ReasoningDepthBar.js';
import { MobileModelPickerSheet } from '../dist/components-react/mobile/MobileMorphingComposer.js';
import {
  GroupedModelSelect,
  ModelPickerDialog,
  ModelPickerField,
} from '../dist/components-react/settings/ModelPicker.js';

function createFakeElement(tag, attrs = {}) {
  const listeners = new Map();
  const classes = new Set();
  const attributes = new Map(Object.entries(attrs));
  const el = {
    tagName: tag.toUpperCase(),
    style: {},
    dataset: {},
    width: 0,
    height: 0,
    clientWidth: 360,
    clientHeight: 48,
    classList: {
      add(c) {
        classes.add(c);
      },
      remove(c) {
        classes.delete(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains(c) {
        return classes.has(c);
      },
    },
    getAttribute(name) {
      return attributes.has(name) ? String(attributes.get(name)) : null;
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      const ev = {
        preventDefault() {},
        stopPropagation() {},
        currentTarget: el,
        target: el,
        ...event,
      };
      for (const fn of listeners.get(type) ?? []) {
        fn(ev);
      }
      return ev;
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    closest() {
      return null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 200, height: 48, right: 200, bottom: 48 };
    },
  };
  return el;
}

function createMockScrubberDom({ withCanvas = true, canvasZero = false, throwPointerCapture = false, docAttrs = {} } = {}) {
  const drawOps = [];
  const fakeCtx = {
    setTransform(...args) {
      drawOps.push(['setTransform', ...args]);
    },
    clearRect(...args) {
      drawOps.push(['clearRect', ...args]);
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    beginPath() {},
    closePath() {},
    arc() {
      drawOps.push(['arc']);
    },
    fill() {
      drawOps.push(['fill']);
    },
    stroke() {
      drawOps.push(['stroke']);
    },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    moveTo() {},
    lineTo() {},
  };

  const canvas = createFakeElement('canvas');
  canvas.clientWidth = canvasZero ? 0 : 380;
  canvas.clientHeight = canvasZero ? 0 : 48;
  canvas.getContext = () => (withCanvas ? fakeCtx : null);
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 380, height: 48 });

  const core = createFakeElement('div');
  core.getBoundingClientRect = () => ({ left: 4, top: 5, width: 38, height: 38 });

  const track = createFakeElement('div');
  track.getBoundingClientRect = () => ({ left: 50, top: 0, width: 320, height: 48 });
  track.setPointerCapture = () => {
    if (throwPointerCapture) throw new Error('no capture');
  };
  track.releasePointerCapture = () => {
    if (throwPointerCapture) throw new Error('no release');
  };

  const hairline = createFakeElement('div');
  hairline.getBoundingClientRect = () => ({ left: 60, top: 34, width: 200, height: 2 });

  const fill = createFakeElement('div');
  const needle = createFakeElement('div');
  const ticks = REASONING_SCRUB_STOPS.map((stop) => createFakeElement('span', { 'data-tick': String(stop.index) }));
  const stops = REASONING_SCRUB_STOPS.map((stop) => createFakeElement('button', { 'data-level': stop.level }));

  const ownerDocument = {
    documentElement: {
      getAttribute(name) {
        return name in docAttrs ? docAttrs[name] : null;
      },
    },
  };

  const root = {
    ownerDocument,
    querySelector(sel) {
      if (sel === '.reasoning-scrub__canvas') return canvas;
      if (sel === '.reasoning-scrub__core') return core;
      if (sel === '.reasoning-scrub__track') return track;
      if (sel === '.reasoning-scrub__hairline') return hairline;
      if (sel === '.reasoning-scrub__fill') return fill;
      if (sel === '.reasoning-scrub__needle') return needle;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.reasoning-scrub__tick') return ticks;
      if (sel === '.reasoning-scrub__stop') return stops;
      return [];
    },
  };

  return { root, canvas, core, track, hairline, fill, needle, ticks, stops, drawOps };
}

function createHookDriver(refFactory) {
  const slots = new Map();
  let pendingEffects = [];

  function resolve(node, key = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => resolve(item, `${key}[${idx}]`));
    }
    if (typeof node !== 'object') return node;

    if (node.$$typeof === Symbol.for('react.portal')) {
      return { ...node, children: resolve(node.children, `${key}.portal`) };
    }

    const elType = node.type;
    if (typeof elType === 'symbol') {
      return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.frag`) } };
    }
    if (
      elType &&
      typeof elType === 'object' &&
      (elType.$$typeof === Symbol.for('react.context') || elType.$$typeof === Symbol.for('react.provider'))
    ) {
      const ctx = elType._context ?? elType;
      const prevVal = ctx._currentValue;
      ctx._currentValue = node.props?.value;
      try {
        return { ...node, props: { ...node.props, children: resolve(node.props?.children, `${key}.ctx`) } };
      } finally {
        ctx._currentValue = prevVal;
      }
    }

    const innerType =
      elType && typeof elType === 'object' && elType.$$typeof === Symbol.for('react.memo') ? elType.type : elType;
    const compFn =
      innerType && typeof innerType === 'object' && innerType.$$typeof === Symbol.for('react.forward_ref')
        ? (p) => innerType.render(p, p.ref ?? node.ref ?? null)
        : typeof innerType === 'function'
          ? innerType
          : null;

    if (compFn) {
      const scopedKey = node.key != null ? `${key}#k=${String(node.key)}` : key;
      let slot = slots.get(scopedKey);
      if (!slot) {
        slot = { states: [], refs: [], memos: [], effects: [] };
        slots.set(scopedKey, slot);
      }
      let sIdx = 0;
      let rIdx = 0;
      let mIdx = 0;
      let eIdx = 0;
      const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      const prevH = internals.H;
      const scheduleEffect = (fn, deps) => {
        const idx = eIdx++;
        if (idx >= slot.effects.length) {
          slot.effects.push({ deps, cleanup: undefined, hasRun: false });
        }
        const entry = slot.effects[idx];
        const changed =
          !entry.hasRun ||
          deps === undefined ||
          entry.deps === undefined ||
          deps.length !== entry.deps.length ||
          deps.some((d, i) => !Object.is(d, entry.deps[i]));
        if (changed) {
          pendingEffects.push(() => {
            if (typeof entry.cleanup === 'function') {
              entry.cleanup();
              entry.cleanup = undefined;
            }
            entry.deps = deps;
            entry.hasRun = true;
            const cleanup = fn();
            if (typeof cleanup === 'function') entry.cleanup = cleanup;
          });
        }
      };
      internals.H = {
        useState(init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(typeof init === 'function' ? init() : init);
          const setter = (next) => {
            slot.states[idx] = typeof next === 'function' ? next(slot.states[idx]) : next;
          };
          return [slot.states[idx], setter];
        },
        useRef(init) {
          const idx = rIdx++;
          if (idx >= slot.refs.length) slot.refs.push({ current: init });
          return slot.refs[idx];
        },
        useMemo(factory, deps) {
          const idx = mIdx++;
          if (idx >= slot.memos.length) {
            slot.memos.push({ value: factory(), deps });
          } else {
            const prev = slot.memos[idx];
            if (!deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
              slot.memos[idx] = { value: factory(), deps };
            }
          }
          return slot.memos[idx].value;
        },
        useCallback(cb) {
          return cb;
        },
        useReducer(reducer, initialArg, init) {
          const idx = sIdx++;
          if (idx >= slot.states.length) slot.states.push(init ? init(initialArg) : initialArg);
          const dispatch = (action) => {
            slot.states[idx] = reducer(slot.states[idx], action);
          };
          return [slot.states[idx], dispatch];
        },
        useImperativeHandle(ref, create) {
          if (typeof ref === 'function') ref(create());
          else if (ref) ref.current = create();
        },
        useTransition() {
          return [false, (fn) => fn()];
        },
        useDeferredValue(val) {
          return val;
        },
        use(usable) {
          return usable?._currentValue;
        },
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useInsertionEffect: scheduleEffect,
        useDebugValue() {},
        useId() {
          return `id-${scopedKey}`;
        },
        useContext(ctx) {
          return ctx?._currentValue;
        },
        useSyncExternalStore(_sub, getSnap) {
          return getSnap();
        },
      };
      let rendered;
      try {
        rendered = compFn(node.props);
      } finally {
        internals.H = prevH;
      }
      return resolve(rendered, `${scopedKey}>${compFn.name || 'Fn'}`);
    }

    const refObj = node.props?.ref ?? node.ref;
    if (refObj && typeof refObj === 'object' && refFactory && refObj.current == null) {
      const provided = refFactory(node);
      if (provided !== undefined) refObj.current = provided;
    }

    if (node.props && 'children' in node.props) {
      return { ...node, props: { ...node.props, children: resolve(node.props.children, `${key}.${String(elType)}`) } };
    }
    return node;
  }

  function flushEffects() {
    const queue = pendingEffects;
    pendingEffects = [];
    for (const run of queue) run();
  }

  function unmount() {
    for (const slot of slots.values()) {
      for (const eff of slot.effects) {
        if (typeof eff.cleanup === 'function') {
          eff.cleanup();
          eff.cleanup = undefined;
        }
      }
    }
  }

  return {
    render(el) {
      const tree = resolve(el);
      flushEffects();
      return tree;
    },
    unmount,
  };
}

function findNodes(tree, pred, out = []) {
  if (!tree || typeof tree !== 'object') return out;
  if (Array.isArray(tree)) {
    for (const item of tree) findNodes(item, pred, out);
    return out;
  }
  if (pred(tree)) out.push(tree);
  if (tree.$$typeof === Symbol.for('react.portal')) {
    findNodes(tree.children, pred, out);
  } else if (tree.props?.children !== undefined) {
    findNodes(tree.props.children, pred, out);
  }
  return out;
}

test('reasoningDepthScrubber - 纯函数归一化、物理弹簧、磁吸位置与星核几何', () => {
  assert.equal(REASONING_SCRUB_STOPS.length, 5);
  assert.equal(REASONING_SCRUB_MAX_INDEX, 4);

  // 归一化 + 历史别名
  assert.equal(normalizeReasoningScrubLevel('none'), 'none');
  assert.equal(normalizeReasoningScrubLevel('OFF'), 'none');
  assert.equal(normalizeReasoningScrubLevel('low'), 'low');
  assert.equal(normalizeReasoningScrubLevel('medium'), 'high');
  assert.equal(normalizeReasoningScrubLevel('high'), 'high');
  assert.equal(normalizeReasoningScrubLevel('max'), 'max');
  assert.equal(normalizeReasoningScrubLevel('unknown'), 'default');
  assert.equal(normalizeReasoningScrubLevel(undefined), 'default');

  // 双向下标转换
  assert.equal(reasoningLevelToIndex('none'), 0);
  assert.equal(reasoningLevelToIndex('default'), 1);
  assert.equal(reasoningLevelToIndex('low'), 2);
  assert.equal(reasoningLevelToIndex('high'), 3);
  assert.equal(reasoningLevelToIndex('max'), 4);
  assert.equal(indexToReasoningLevel(-5), 'none');
  assert.equal(indexToReasoningLevel(99), 'max');
  assert.equal(indexToReasoningLevel(Number.NaN), 'default');
  assert.equal(indexToReasoningLevel(2.4), 'low');

  // 磁吸与边界夹取
  const mid = computeScrubPosition(100, 0, 200);
  assert.equal(mid.nearestIndex, 2);
  assert.equal(mid.continuous, 2);
  const nearDetent = computeScrubPosition(102, 0, 200);
  assert.ok(Math.abs(nearDetent.magnetic - 2) < Math.abs(nearDetent.continuous - 2), '档位附近必须产生磁吸阻尼');
  const farDetent = computeScrubPosition(120, 0, 200);
  assert.equal(farDetent.magnetic, farDetent.continuous);
  const zeroWidth = computeScrubPosition(50, 10, 0);
  assert.equal(zeroWidth.nearestIndex, 4);

  // 弹簧物理收敛
  let pos = 0;
  let vel = 0;
  let settled = false;
  for (let i = 0; i < 120; i += 1) {
    const step = stepSpringPhysics(pos, vel, 3, 0.016);
    pos = step.pos;
    vel = step.vel;
    if (step.settled) {
      settled = true;
      break;
    }
  }
  assert.equal(settled, true, '弹簧必须在有限步内收敛至目标档位');
  assert.equal(pos, 3);

  // 星核谐波几何点
  const calm = computeNeuralRingPoint(0, 13.2, 0, 0, 0);
  assert.ok(Math.abs(calm.x - 13.2 * 0.76) < 1e-6 && Math.abs(calm.y) < 1e-6);
  const active = computeNeuralRingPoint(0.7, 13.2, 2, 2.5, 1.2);
  assert.ok(Number.isFinite(active.x) && Number.isFinite(active.y));

  // 主题深浅识别
  assert.equal(detectDarkThemeSurface(undefined), true);
  assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-variant' ? 'light' : null) } }), false);
  assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-appearance' ? 'dark' : null) } }), true);
  assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-theme' ? 'warm-paper' : null) } }), false);
  assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-theme' ? 'obsidian-gold' : null) } }), true);
});

test('mountReasoningDepthScrubber - 点击、指针拖拽、键盘导航、Canvas 帧循环与安全释放', () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const prevWindow = globalThis.window;

  const rafQueue = new Map();
  let nextRafId = 1;
  const cancelledIds = [];
  globalThis.requestAnimationFrame = (fn) => {
    const id = nextRafId++;
    rafQueue.set(id, fn);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    cancelledIds.push(id);
    rafQueue.delete(id);
  };
  globalThis.window = {
    devicePixelRatio: 2,
    matchMedia: () => ({ matches: false }),
  };

  try {
    const selected = [];
    const dom = createMockScrubberDom({ throwPointerCapture: true });
    const handle = mountReasoningDepthScrubber(dom.root, {
      initialLevel: 'default',
      onSelectLevel: (lvl) => selected.push(lvl),
    });

    // 首次同步与 Canvas 绘制
    assert.equal(dom.track.getAttribute('aria-valuenow'), '1');
    assert.equal(dom.stops[1].classList.contains('is-active'), true);
    assert.ok(dom.drawOps.length > 0, '首帧必须真实绘制 Canvas 星核');

    // 点击档位标签（含空 data-level 防御）
    dom.stops[4].dispatch('click');
    assert.deepEqual(selected, ['max']);
    assert.equal(dom.track.getAttribute('aria-valuetext'), 'max');
    const badStop = createFakeElement('button');
    dom.stops[0].dispatch('click', { currentTarget: badStop });
    assert.deepEqual(selected, ['max']);

    // 指针拖拽（含 stop 子节点忽略、微小抖动忽略、真实拖动、松手落位与 setPointerCapture 降级）
    dom.track.dispatch('pointerdown', {
      clientX: 160,
      pointerId: 1,
      target: { closest: () => dom.stops[0] },
    });
    assert.equal(dom.track.classList.contains('is-dragging'), false);

    dom.track.dispatch('pointerdown', { clientX: 60, pointerId: 2 });
    assert.equal(dom.track.classList.contains('is-dragging'), true);
    assert.equal(selected[selected.length - 1], 'none');

    // 推进若干帧验证 none/max 动画与尘埃生命循环
    let ts = 100;
    for (let i = 0; i < 6; i += 1) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      ts += 32;
      for (const [, cb] of entries) cb(ts);
    }

    dom.track.dispatch('pointermove', { clientX: 61 }); // <3px 忽略
    dom.track.dispatch('pointermove', { clientX: 210 }); // 拖至 high
    assert.equal(selected[selected.length - 1], 'high');
    dom.track.dispatch('pointerup', { pointerId: 2 });
    assert.equal(dom.track.classList.contains('is-dragging'), false);

    // 键盘全路径：ArrowLeft/ArrowDown/ArrowRight/ArrowUp/Home/End/未处理键
    dom.track.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(selected[selected.length - 1], 'low');
    dom.track.dispatch('keydown', { key: 'ArrowDown' });
    assert.equal(selected[selected.length - 1], 'default');
    dom.track.dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(selected[selected.length - 1], 'low');
    dom.track.dispatch('keydown', { key: 'ArrowUp' });
    assert.equal(selected[selected.length - 1], 'high');
    dom.track.dispatch('keydown', { key: 'Home' });
    assert.equal(selected[selected.length - 1], 'none');
    dom.track.dispatch('keydown', { key: 'End' });
    assert.equal(selected[selected.length - 1], 'max');
    dom.track.dispatch('keydown', { key: 'a' });

    // 多帧驱动粒子与弹簧收敛（覆盖 max 档位完整粒子和回绕路径）
    for (let i = 0; i < 80; i += 1) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      ts += 32;
      for (const [, cb] of entries) cb(ts);
    }

    // setLevel 不重复回调 onSelectLevel
    const countBefore = selected.length;
    handle.setLevel('low');
    assert.equal(selected.length, countBefore);
    assert.equal(dom.track.getAttribute('aria-valuetext'), 'low');

    // dispose 取消 rAF 并移除全部事件监听（幂等）
    handle.dispose();
    handle.dispose();
    assert.ok(cancelledIds.length >= 1, 'dispose 必须取消未决 rAF');
    assert.equal(dom.track.listenerCount('pointerdown'), 0);
    assert.equal(dom.track.listenerCount('keydown'), 0);

    // 浅色主题 + prefers-reduced-motion 静态模式 + 无 ctx/零宽 Canvas 降级
    globalThis.window = {
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: true }),
    };
    const lightDom = createMockScrubberDom({ docAttrs: { 'data-theme': 'warm-paper' } });
    const lightHandle = mountReasoningDepthScrubber(lightDom.root, {
      initialLevel: 'none',
      onSelectLevel: () => {},
      isDark: () => false,
    });
    lightHandle.setLevel('max');
    lightHandle.dispose();

    const noCtxDom = createMockScrubberDom({ withCanvas: false });
    mountReasoningDepthScrubber(noCtxDom.root, { initialLevel: 'high', onSelectLevel: () => {} }).dispose();

    const zeroDom = createMockScrubberDom({ canvasZero: true });
    mountReasoningDepthScrubber(zeroDom.root, { initialLevel: 'low', onSelectLevel: () => {} }).dispose();
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
    globalThis.window = prevWindow;
  }
});

test('ReasoningDepthBar - SSR 渲染与 React Hook 挂载/同步/卸载闭环', () => {
  setLocale('zh-CN');
  const html = renderToStaticMarkup(
    React.createElement(ReasoningDepthBar, {
      level: 'high',
      className: 'custom-scrub',
      onChange: () => {},
    }),
  );
  assert.ok(html.includes('reasoning-scrub custom-scrub'));
  assert.ok(html.includes('role="slider"'));
  assert.ok(html.includes('aria-valuenow="3"'));
  assert.ok(html.includes('aria-valuetext="high"'));
  assert.equal((html.match(/class="reasoning-scrub__stop is-active"/g) ?? []).length, 1);

  const dom = createMockScrubberDom();
  const picked = [];
  const driver = createHookDriver((node) => (node.props?.['data-reasoning-scrubber'] === 'true' ? dom.root : undefined));
  driver.render(React.createElement(ReasoningDepthBar, { level: 'default', onChange: (lvl) => picked.push(lvl) }));
  dom.stops[4].dispatch('click');
  assert.deepEqual(picked, ['max']);
  driver.render(React.createElement(ReasoningDepthBar, { level: 'low', onChange: (lvl) => picked.push(lvl) }));
  assert.equal(dom.track.getAttribute('aria-valuetext'), 'low');
  driver.unmount();
  assert.equal(dom.track.listenerCount('pointerdown'), 0);
});

test('MobileModelPickerSheet - 48px 思考深度推拉区、>6 模型内陷搜索与厂商图标', () => {
  setLocale('zh-CN');
  const models = Array.from({ length: 8 }, (_, i) => `anthropic/claude-${i + 1}`);
  const pickedReasoning = [];

  const html = renderToStaticMarkup(
    React.createElement(MobileModelPickerSheet, {
      open: true,
      selectedModel: models[0],
      currentProvider: 'anthropic',
      reasoningLevel: 'max',
      availableModels: models,
      modelDetails: models.map((id, i) => ({ id, provider: 'anthropic', name: `Claude ${i + 1}` })),
      onSelectModel: () => {},
      onSelectReasoning: (lvl) => pickedReasoning.push(lvl),
      onClose: () => {},
    }),
  );
  assert.ok(html.includes('m-sheet-search'), '模型数 > 6 时必须展示内陷搜索框');
  assert.ok(html.includes('m-sheet-option__icon'), '移动端模型行必须渲染厂商图标槽位');
  assert.ok(html.includes('data-testid="mobile-model-reasoning-bar"'), '传入 onSelectReasoning 时必须渲染底部 48px 思考深度区');
  assert.ok(html.includes('aria-valuetext="max"'));

  // 交互测试：搜索过滤 -> 空结果 -> 清空搜索 -> 关闭重置
  const driver = createHookDriver();
  const renderSheet = (open = true) =>
    driver.render(
      React.createElement(MobileModelPickerSheet, {
        open,
        selectedModel: models[0],
        currentProvider: 'anthropic',
        reasoningLevel: 'high',
        availableModels: models,
        modelDetails: models.map((id, i) => ({ id, provider: 'anthropic', name: `Claude ${i + 1}` })),
        onSelectModel: () => {},
        onSelectReasoning: (lvl) => pickedReasoning.push(lvl),
        onClose: () => {},
      }),
    );

  let tree = renderSheet(true);
  const input = findNodes(tree, (n) => n.props?.className === 'm-sheet-search__input')[0];
  assert.ok(input);
  input.props.onChange({ target: { value: 'non-existent-xyz' } });
  tree = renderSheet(true);
  assert.ok(findNodes(tree, (n) => n.props?.className === 'm-sheet-empty').length === 1);
  const clearBtn = findNodes(tree, (n) => n.props?.className === 'm-sheet-search__clear')[0];
  clearBtn.props.onClick();
  tree = renderSheet(true);
  assert.equal(findNodes(tree, (n) => n.props?.className === 'm-sheet-option').length, 8);
  renderSheet(false);
  driver.unmount();
});

test('Settings ModelPicker 改版 - 2列卡片网格、无外框高亮与提供方快捷筛选胶囊', () => {
  setLocale('zh-CN');

  // 1. ModelPickerDialog：聚合提供方显示模型原生厂商副标签，单厂商不重复显示，选中态无外框高亮
  const aggHtml = renderToStaticMarkup(
    React.createElement(ModelPickerDialog, {
      open: true,
      onClose: () => {},
      title: 'OpenRouter',
      subtitle: 'models',
      providerName: 'OpenRouter',
      models: ['anthropic/claude-opus-4.8', 'openai/gpt-5.4'],
      currentModel: 'anthropic/claude-opus-4.8',
      onPick: async () => ({ ok: true }),
    }),
  );
  assert.ok(aggHtml.includes('data-model-grid="true"'), '查看模型弹框必须使用 2 列卡片网格');
  assert.ok(aggHtml.includes('data-current="true"'), '当前模型卡片必须带 data-current=true');
  assert.ok(aggHtml.includes('border-transparent bg-card-active'), '选中态仅用中性底色，严禁外框高亮');
  assert.ok(aggHtml.includes('>Anthropic<'), '聚合提供方卡片应展示模型原生厂商副标签');

  // 2. ModelPickerDialog + GroupedModelSelect + ModelPickerField 交互测试（需基础 document/window 桩）
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevMO = globalThis.MutationObserver;
  const prevRO = globalThis.ResizeObserver;
  const fakeHost = {
    nodeType: 1,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 }),
  };
  const fakeStyleEl = {
    style: {},
    setAttribute() {},
    appendChild() {},
    remove() {},
    styleSheet: null,
  };
  const bodyAttrs = new Map();
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.document = {
    body: {
      ...fakeHost,
      appendChild() {},
      removeChild() {},
      insertAdjacentElement() {},
      contains: () => false,
      getAttribute: (k) => bodyAttrs.get(k) ?? null,
      setAttribute: (k, v) => bodyAttrs.set(k, String(v)),
      removeAttribute: (k) => bodyAttrs.delete(k),
      classList: { add() {}, remove() {} },
    },
    head: { appendChild() {}, removeChild() {} },
    documentElement: {
      style: {},
      classList: { add() {}, remove() {} },
      getAttribute: () => null,
      setAttribute() {},
      removeAttribute() {},
      clientWidth: 1200,
    },
    activeElement: null,
    querySelectorAll: () => [],
    createElement: () => ({ ...fakeStyleEl, style: {} }),
    createTextNode: (txt) => ({ nodeValue: txt }),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.window = {
    innerWidth: 1200,
    innerHeight: 800,
    getComputedStyle: () => ({
      paddingRight: '0px',
      marginRight: '0px',
      paddingLeft: '0px',
      marginLeft: '0px',
      paddingTop: '0px',
      marginTop: '0px',
      overflow: 'visible',
      getPropertyValue: () => '',
    }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const driver = createHookDriver();
    const manyModels = Array.from({ length: 8 }, (_, i) => `openai/gpt-5.${i}`);
    const renderDlg = () =>
      driver.render(
        React.createElement(ModelPickerDialog, {
          open: true,
          onClose: () => {},
          title: 'OpenAI',
          subtitle: 'models',
          providerName: 'OpenAI',
          models: manyModels,
          currentModel: manyModels[0],
        }),
      );
    let dlgTree = renderDlg();
    const dlgSearch = findNodes(dlgTree, (n) => n.type === 'input')[0];
    dlgSearch.props.onChange({ target: { value: 'gpt-5.7' } });
    dlgTree = renderDlg();
    assert.equal(findNodes(dlgTree, (n) => Boolean(n.props?.['data-model-id'])).length, 1);
    const dlgClear = findNodes(dlgTree, (n) => n.props?.['aria-label'] === t('rail.clearSearch'))[0];
    dlgClear.props.onClick();
    dlgTree = renderDlg();
    assert.equal(findNodes(dlgTree, (n) => Boolean(n.props?.['data-model-id'])).length, 8);
    driver.unmount();

    const groups = [
      { id: 'anthropic', name: 'Anthropic', models: [{ id: 'anthropic/claude-opus-4.8', name: 'Opus 4.8' }] },
      { id: 'openai', name: 'OpenAI', models: [{ id: 'openai/gpt-5.4', name: 'GPT-5.4' }] },
    ];
    const picked = [];
    const selectDriver = createHookDriver((node) => {
      if (node.type === 'button' && node.props?.['aria-haspopup'] === 'listbox') {
        return {
          focus() {},
          contains: () => false,
          closest: () => fakeHost,
          getBoundingClientRect: () => ({ left: 100, top: 100, right: 420, bottom: 136, width: 320, height: 36 }),
        };
      }
      return undefined;
    });
    const renderSelect = () =>
      selectDriver.render(
        React.createElement(GroupedModelSelect, {
          id: 'bot-primary-model',
          value: 'anthropic/claude-opus-4.8',
          provider: 'anthropic',
          groups,
          ariaLabel: '主推理模型',
          labels: {
            unbound: '未绑定',
            offline: '离线',
            catalogUnavailable: '不可用',
            searchPlaceholder: '搜索模型',
            emptySearch: '无结果',
          },
          onChange: (m, p) => picked.push([m, p]),
        }),
      );

    let sTree = renderSelect();
    const trigger = findNodes(sTree, (n) => n.props?.id === 'bot-primary-model')[0];
    trigger.props.onClick();
    sTree = renderSelect();
    // 再渲染一帧消费 useLayoutEffect 写入的 coords
    sTree = renderSelect();
    assert.ok(findNodes(sTree, (n) => n.props?.['data-provider-filter-strip'] === 'true').length === 1);

    const openaiPill = findNodes(sTree, (n) => n.props?.['data-provider-filter'] === 'openai')[0];
    openaiPill.props.onClick();
    sTree = renderSelect();
    assert.equal(findNodes(sTree, (n) => Boolean(n.props?.['data-model-group'])).length, 1);

    // 再次点击当前筛选胶囊复位为全部
    const openaiPillActive = findNodes(sTree, (n) => n.props?.['data-provider-filter'] === 'openai')[0];
    openaiPillActive.props.onClick();
    sTree = renderSelect();
    assert.equal(findNodes(sTree, (n) => Boolean(n.props?.['data-model-group'])).length, 2);

    // 点击「全部」胶囊 + 搜索清空按钮
    const allPill = findNodes(sTree, (n) => n.props?.['data-provider-filter'] === 'all')[0];
    allPill.props.onClick();
    const searchInput = findNodes(sTree, (n) => n.props?.['data-grouped-model-search'] === 'true')[0];
    searchInput.props.onChange({ target: { value: 'gpt' } });
    sTree = renderSelect();
    assert.equal(findNodes(sTree, (n) => n.props?.['data-provider-filter-strip'] === 'true').length, 0);
    const clearSearch = findNodes(sTree, (n) => n.props?.['aria-label'] === t('rail.clearSearch'))[0];
    clearSearch.props.onClick();
    sTree = renderSelect();
    const optBtn = findNodes(sTree, (n) => n.props?.['data-model-option'] === 'openai/gpt-5.4')[0];
    optBtn.props.onClick();
    assert.deepEqual(picked, [['openai/gpt-5.4', 'openai']]);
    selectDriver.unmount();

    // 4. ModelPickerField：>6 模型时内陷搜索过滤与手动输入切换
    const fieldDriver = createHookDriver();
    const renderField = () =>
      fieldDriver.render(
        React.createElement(ModelPickerField, {
          value: manyModels[0],
          models: manyModels,
          providerName: 'OpenAI',
          ariaLabel: '默认模型',
          onChange: () => {},
        }),
      );
    const fTree = renderField();
    assert.ok(findNodes(fTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '默认模型').length === 1);
    fieldDriver.unmount();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.MutationObserver = prevMO;
    globalThis.ResizeObserver = prevRO;
  }
});
