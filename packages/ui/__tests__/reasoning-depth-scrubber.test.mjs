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
  buildModelReasoningKey,
  computeNeuralRingPoint,
  computeScrubPosition,
  detectDarkThemeSurface,
  getMountedReasoningDepthScrubber,
  indexToReasoningLevel,
  mountReasoningDepthScrubber,
  normalizeReasoningScrubLevel,
  reasoningLevelToIndex,
  resolveEffectiveReasoningLevel,
  resolveModelReasoningCapability,
  sampleAuroraHaloSpectrum,
  stepSpringPhysics,
} from '../dist/lib/reasoningDepthScrubber.js';
import { Select } from '../dist/components-react/primitives/Select.js';
import { ReasoningDepthBar } from '../dist/components-react/primitives/ReasoningDepthBar.js';
import { MobileModelPickerSheet, MobileMorphingComposer } from '../dist/components-react/mobile/MobileMorphingComposer.js';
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
      const stats = { prevented: false, stopped: false };
      const ev = {
        preventDefault() {
          stats.prevented = true;
        },
        stopPropagation() {
          stats.stopped = true;
        },
        currentTarget: el,
        target: el,
        ...event,
      };
      for (const fn of listeners.get(type) ?? []) {
        fn(ev);
      }
      return { ev, stats };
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
  const captureLog = { set: [], release: [] };
  const frames = [];
  let curFrame = null;
  const fakeCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    setTransform(...args) {
      drawOps.push(['setTransform', ...args]);
      curFrame = { setTransform: args, clearRect: null, gradients: [], strokes: [], fills: [], arcs: [], translates: [], rotates: [], scales: [], moves: 0, lines: 0, closes: 0, saves: 0, restores: 0 };
      frames.push(curFrame);
    },
    clearRect(...args) {
      drawOps.push(['clearRect', ...args]);
      if (curFrame) curFrame.clearRect = args;
    },
    createRadialGradient(...args) {
      const grad = { args, stops: [], addColorStop(off, color) { grad.stops.push([off, color]); } };
      if (curFrame) curFrame.gradients.push(grad);
      return grad;
    },
    beginPath() {},
    clip() {},
    closePath() {
      if (curFrame) curFrame.closes += 1;
    },
    arc(x, y, r, start, end) {
      drawOps.push(['arc']);
      if (curFrame) curFrame.arcs.push({ x, y, r, start, end });
    },
    fill() {
      drawOps.push(['fill']);
      if (curFrame) curFrame.fills.push({ fillStyle: fakeCtx.fillStyle });
    },
    stroke() {
      drawOps.push(['stroke']);
      if (curFrame) curFrame.strokes.push({ strokeStyle: fakeCtx.strokeStyle, lineWidth: fakeCtx.lineWidth });
    },
    save() {
      if (curFrame) curFrame.saves += 1;
    },
    restore() {
      if (curFrame) curFrame.restores += 1;
    },
    translate(x, y) {
      if (curFrame) curFrame.translates.push([x, y]);
    },
    rotate(angle) {
      if (curFrame) curFrame.rotates.push(angle);
    },
    scale(x, y) {
      if (curFrame) curFrame.scales.push([x, y]);
    },
    moveTo() {
      if (curFrame) curFrame.moves += 1;
    },
    lineTo() {
      if (curFrame) curFrame.lines += 1;
    },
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
  track.setPointerCapture = (id) => {
    captureLog.set.push(id);
    if (throwPointerCapture) throw new Error('no capture');
  };
  track.releasePointerCapture = (id) => {
    captureLog.release.push(id);
    if (throwPointerCapture) throw new Error('no release');
  };

  const hairline = createFakeElement('div');
  hairline.getBoundingClientRect = () => ({ left: 60, top: 34, width: 200, height: 2 });

  const fill = createFakeElement('div');
  const value = createFakeElement('span');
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

  const rootAttrs = new Map();
  const root = {
    ownerDocument,
    setAttribute(name, val) {
      rootAttrs.set(name, String(val));
    },
    removeAttribute(name) {
      rootAttrs.delete(name);
    },
    getAttribute(name) {
      return rootAttrs.has(name) ? rootAttrs.get(name) : null;
    },
    querySelector(sel) {
      if (sel === '.reasoning-scrub__canvas') return canvas;
      if (sel === '.reasoning-scrub__core') return core;
      if (sel === '.reasoning-scrub__track') return track;
      if (sel === '.reasoning-scrub__hairline') return hairline;
      if (sel === '.reasoning-scrub__fill') return fill;
      if (sel === '.reasoning-scrub__needle') return needle;
      if (sel === '.reasoning-scrub__value') return value;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.reasoning-scrub__tick') return ticks;
      if (sel === '.reasoning-scrub__stop') return stops;
      return [];
    },
  };

  return { root, canvas, core, track, hairline, fill, needle, value, ticks, stops, drawOps, frames, captureLog };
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

    if (elType === Select) return node;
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
  assert.deepEqual(
    REASONING_SCRUB_STOPS.map((s) => [s.level, s.index, s.rings, s.amp, s.rotSpeed, s.motes, s.mist]),
    [
      ['none', 0, 1, 0, 0, 0, 0],
      ['default', 1, 2, 0.85, 1.2, 6, 0.16],
      ['low', 2, 3, 1.55, 2.6, 12, 0.32],
      ['high', 3, 4, 2.35, 5.2, 20, 0.48],
      ['max', 4, 5, 3.15, 9.0, 30, 0.65],
    ],
  );
  // 转速随等级严格递增，且键名/能力位归一化纯函数覆盖完整
  for (let i = 1; i < REASONING_SCRUB_STOPS.length; i += 1) {
    assert.ok(REASONING_SCRUB_STOPS[i].rotSpeed > REASONING_SCRUB_STOPS[i - 1].rotSpeed);
  }
  assert.equal(buildModelReasoningKey('OpenAI', 'gpt-5.4'), 'openai::gpt-5.4');
  assert.equal(buildModelReasoningKey('anthropic', ''), '');
  assert.deepEqual(resolveModelReasoningCapability(undefined), { supported: true, canDisable: true });
  assert.deepEqual(resolveModelReasoningCapability({ capabilities: { reasoning: false, can_disable_reasoning: false } }), {
    supported: false,
    canDisable: false,
  });
  assert.equal(resolveEffectiveReasoningLevel('max', { supported: false, canDisable: true }), 'none');
  assert.equal(resolveEffectiveReasoningLevel('none', { supported: true, canDisable: false }), 'default');
  assert.equal(resolveEffectiveReasoningLevel('high', { supported: true, canDisable: false }), 'high');
  assert.equal(sampleAuroraHaloSpectrum(3, true).length, 4);
  assert.notDeepEqual(sampleAuroraHaloSpectrum(3, true), sampleAuroraHaloSpectrum(3, false));
  assert.deepEqual([...REASONING_SCRUB_STOPS[0].rgbDark], [130, 138, 152]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[0].rgbDarkSecondary], [96, 104, 118]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[0].rgbLight], [120, 128, 142]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[0].rgbLightSecondary], [90, 98, 112]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[1].rgbDark], [204, 212, 224]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[1].rgbDarkSecondary], [148, 160, 178]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[1].rgbLight], [71, 85, 105]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[1].rgbLightSecondary], [100, 116, 139]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[2].rgbDark], [125, 211, 252]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[2].rgbDarkSecondary], [96, 165, 250]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[2].rgbLight], [2, 132, 199]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[2].rgbLightSecondary], [37, 99, 235]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[3].rgbDark], [165, 180, 252]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[3].rgbDarkSecondary], [139, 146, 246]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[3].rgbLight], [79, 70, 229]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[3].rgbLightSecondary], [99, 102, 241]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[4].rgbDark], [243, 208, 138]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[4].rgbDarkSecondary], [217, 169, 98]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[4].rgbLight], [180, 104, 22]);
  assert.deepEqual([...REASONING_SCRUB_STOPS[4].rgbLightSecondary], [217, 119, 6]);

  // 归一化 + 历史别名 + 空白大小写修剪
  assert.equal(normalizeReasoningScrubLevel('none'), 'none');
  assert.equal(normalizeReasoningScrubLevel('OFF'), 'none');
  assert.equal(normalizeReasoningScrubLevel('  LoW  '), 'low');
  assert.equal(normalizeReasoningScrubLevel('medium'), 'medium');
  assert.equal(normalizeReasoningScrubLevel('high'), 'high');
  assert.equal(normalizeReasoningScrubLevel('max'), 'max');
  assert.equal(normalizeReasoningScrubLevel('unknown'), 'default');
  assert.equal(normalizeReasoningScrubLevel(undefined), 'default');

  // 双向下标转换
  assert.equal(reasoningLevelToIndex('none'), 0);
  assert.equal(reasoningLevelToIndex('default'), 1);
  assert.equal(reasoningLevelToIndex('low'), 2);
  assert.equal(reasoningLevelToIndex('medium'), 3);
  assert.equal(reasoningLevelToIndex('high'), 4);
  assert.equal(reasoningLevelToIndex('max'), 5);
  assert.equal(indexToReasoningLevel(-5), 'none');
  assert.equal(indexToReasoningLevel(99), 'max');
  assert.equal(indexToReasoningLevel(Number.NaN), 'default');
  assert.equal(indexToReasoningLevel(2.4), 'low');

  // 磁吸与边界夹取（精确公式）
  const mid = computeScrubPosition(100, 0, 200);
  assert.equal(mid.nearestIndex, 2);
  assert.equal(mid.continuous, 2);
  const nearDetent = computeScrubPosition(102, 0, 200);
  assert.ok(Math.abs(nearDetent.continuous - 2.04) < 1e-6);
  assert.ok(Math.abs(nearDetent.magnetic - (2 + 0.04 * 0.35)) < 1e-6, '档位附近必须产生精确 0.35 磁吸阻尼');
  const farDetent = computeScrubPosition(120, 0, 200);
  assert.equal(farDetent.magnetic, farDetent.continuous);
  const zeroWidth = computeScrubPosition(50, 10, 0);
  assert.equal(zeroWidth.nearestIndex, 4);
  const negRect = computeScrubPosition(50, 60, -10);
  assert.equal(negRect.continuous, 0);

  // 弹簧物理收敛与 dtSec 夹紧
  const negDt = stepSpringPhysics(1, 0, 3, -0.5);
  assert.equal(negDt.pos, 1);
  assert.equal(negDt.settled, false);
  const hugeDt = stepSpringPhysics(0, 0, 1, 5);
  const cappedDt = stepSpringPhysics(0, 0, 1, 0.032);
  assert.equal(hugeDt.pos, cappedDt.pos);
  assert.equal(stepSpringPhysics(2.9999, 0.001, 3, 0.001).settled, true);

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

  // 星核谐波几何点（amp=0.05 临界与 layer=0 vs layer>0 振幅系数）
  const calm = computeNeuralRingPoint(0, 13.2, 0, 0.05, 1.5);
  assert.ok(Math.abs(calm.x - 13.2 * 0.76) < 1e-6 && Math.abs(calm.y) < 1e-6);
  const layer0 = computeNeuralRingPoint(0.7, 13.2, 0, 2.5, 1.2);
  const layer2 = computeNeuralRingPoint(0.7, 13.2, 2, 2.5, 1.2);
  const expectedHarmonic0 = Math.sin(0.7 * 3 + 1.2 * 2.1) * (2.5 * 0.42) + Math.cos(0.7 * 2 - 1.2 * 1.5) * (2.5 * 0.24);
  const expectedR0 = 13.2 * 0.76 + expectedHarmonic0 * 0.35;
  assert.ok(Math.abs(layer0.x - Math.cos(0.7) * expectedR0) < 1e-6);
  assert.ok(Math.abs(layer0.y - Math.sin(0.7) * expectedR0) < 1e-6);
  const expectedHarmonic2 = Math.sin(0.7 * 7 + 1.2 * 2.1) * (2.5 * 0.42) + Math.cos(0.7 * 6 - 1.2 * 1.5) * (2.5 * 0.24);
  const expectedR2 = 13.2 * (0.76 + 2 * 0.095) + expectedHarmonic2;
  assert.ok(Math.abs(layer2.x - Math.cos(0.7) * expectedR2) < 1e-6);
  assert.ok(Math.abs(layer2.y - Math.sin(0.7) * expectedR2) < 1e-6);

  // 主题深浅识别全分支
  assert.equal(detectDarkThemeSurface(undefined), true);
  assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-variant' ? 'light' : null) } }), false);
  assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-variant' ? 'dark' : null) } }), true);
  assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-appearance' ? 'light' : null) } }), false);
  assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-appearance' ? 'dark' : null) } }), true);
  for (const lightTheme of ['jade-white', 'suet-jade', 'warm-paper', 'ayu-light']) {
    assert.equal(detectDarkThemeSurface({ documentElement: { getAttribute: (k) => (k === 'data-theme' ? lightTheme : null) } }), false);
  }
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
    devicePixelRatio: 3,
    matchMedia: () => ({ matches: false }),
  };

  try {
    // 1. 静态 none 档（dark）：校验无光晕/磨砂静息玻璃环 + 高光月牙/刻痕/光针灰调/Canvas 绘制
    const solid = createMockScrubberDom();
    solid.root.setAttribute('data-track-style', 'solid');
    const solidHandle = mountReasoningDepthScrubber(solid.root, { initialLevel: 'max', onSelectLevel: () => {} });
    assert.equal(solid.fill.style.width, '100.00%');
    assert.equal(solid.needle.style.left, '100.00%');
    assert.ok(!solid.fill.style.background && !solid.needle.style.background);
    assert.ok(solid.frames.length > 0);
    solidHandle.dispose();

    const noneDom = createMockScrubberDom();
    const noneHandle = mountReasoningDepthScrubber(noneDom.root, {
      initialLevel: 'none',
      onSelectLevel: () => {},
    });
    assert.equal(noneDom.canvas.width, 760, 'DPR=3 时物理宽应被夹取在 2x (380*2)');
    assert.equal(noneDom.canvas.height, 96);
    assert.equal(noneDom.fill.style.width, '0.00%');
    assert.equal(noneDom.needle.style.left, '0.00%');
    assert.equal(noneDom.needle.style.background, 'rgba(200, 206, 218, 0.650)');
    assert.equal(noneDom.needle.style.boxShadow, 'none');
    assert.equal(noneDom.ticks[0].style.height, '0px');
    assert.equal(noneDom.ticks[1].style.height, '4px');
    assert.equal(noneDom.ticks[1].style.backgroundColor, '');
    const noneFrame = noneDom.frames[0];
    assert.deepEqual(noneFrame.setTransform, [2, 0, 0, 2, 0, 0]);
    assert.deepEqual(noneFrame.clearRect, [0, 0, 380, 48]);
    assert.equal(noneFrame.gradients.length, 0);
    assert.equal(noneFrame.strokes.length, 2);
    assert.equal(noneFrame.strokes[0].strokeStyle, 'rgba(148, 156, 170, 0.340)');
    assert.equal(noneFrame.strokes[1].strokeStyle, 'rgba(255, 255, 255, 0.320)');
    assert.equal(noneFrame.arcs.length, 2);
    noneHandle.dispose();

    // 2. max 档（dark）校验 Apple Intelligence 极光棱镜环：双 Pass 光谱段 + 外晕渐变 + 高光弧
    const maxDom = createMockScrubberDom();
    const maxHandle = mountReasoningDepthScrubber(maxDom.root, {
      initialLevel: 'max',
      onSelectLevel: () => {},
    });
    assert.equal(maxDom.fill.style.width, '100.00%');
    assert.ok(maxDom.fill.style.background.includes('rgba(56, 189, 248, 0.880)'));
    assert.ok(maxDom.fill.style.background.includes('rgba(192, 132, 252, 0.940)'));
    assert.ok(maxDom.fill.style.background.includes('rgba(253, 210, 120, 0.960)'));
    assert.equal(maxDom.needle.style.background, 'rgb(243, 208, 138)');
    assert.equal(maxDom.needle.style.boxShadow, '0 0 12.5px rgba(243, 208, 138, 0.580)');
    assert.equal(maxDom.ticks[4].style.height, '0px');
    assert.equal(maxDom.ticks[0].style.height, '4px');
    assert.equal(maxDom.ticks[0].style.backgroundColor, 'rgba(243, 208, 138, 0.650)');
    const mf = maxDom.frames[0];
    assert.equal(mf.gradients.length, 1);
    assert.equal(mf.gradients[0].stops[0][1], 'rgba(56, 189, 248, 0.000)');
    assert.equal(mf.gradients[0].stops[1][1], 'rgba(192, 132, 252, 0.240)');
    assert.ok(mf.strokes.length >= 193, 'max 档应渲染双 Pass 48 段光谱外晕+主丝线+高光弧');
    assert.equal(mf.moves, 192);
    assert.equal(mf.lines, 192);
    maxHandle.dispose();

    // 3. 交互闭环：点击、拖拽、捕获、键盘、rAF 帧推进与 dispose
    const selected = [];
    const dom = createMockScrubberDom({ throwPointerCapture: true });
    dom.stops[1].textContent = '默认';
    dom.stops[4].textContent = '最高';
    const handle = mountReasoningDepthScrubber(dom.root, {
      initialLevel: 'default',
      onSelectLevel: (lvl) => selected.push(lvl),
    });

    assert.equal(dom.value.textContent, '默认');
    assert.equal(dom.track.getAttribute('aria-valuenow'), '1');
    assert.equal(dom.stops[1].classList.contains('is-active'), true);
    assert.equal(dom.stops[1].getAttribute('aria-pressed'), 'true');
    assert.equal(dom.stops[0].getAttribute('aria-pressed'), 'false');

    const stopClickRes = dom.stops[4].dispatch('click');
    assert.equal(stopClickRes.stats.stopped, true);
    assert.deepEqual(selected, ['max']);
    assert.equal(dom.value.textContent, '最高');
    assert.equal(dom.track.getAttribute('aria-valuetext'), 'max');
    assert.equal(dom.stops[4].getAttribute('aria-pressed'), 'true');
    assert.equal(dom.stops[1].getAttribute('aria-pressed'), 'false');
    const badStop = createFakeElement('button');
    dom.stops[0].dispatch('click', { currentTarget: badStop });
    assert.deepEqual(selected, ['max']);

    // pointermove/up 在未拖拽时必须忽略
    dom.track.dispatch('pointermove', { clientX: 250 });
    dom.track.dispatch('pointerup', { pointerId: 9 });
    assert.deepEqual(selected, ['max']);

    // 点击 stop 子节点时 pointerdown 跳过拖拽
    const ignoredDown = dom.track.dispatch('pointerdown', {
      clientX: 160,
      pointerId: 1,
      target: { closest: () => dom.stops[0] },
    });
    assert.equal(ignoredDown.stats.stopped, false);
    assert.equal(dom.track.classList.contains('is-dragging'), false);

    const pDown = dom.track.dispatch('pointerdown', { clientX: 60, pointerId: 2 });
    assert.equal(pDown.stats.stopped, true);
    assert.equal(pDown.stats.prevented, true);
    assert.equal(dom.root.getAttribute('data-dragging'), 'true');
    assert.deepEqual(dom.captureLog.set, [2]);
    assert.equal(dom.track.classList.contains('is-dragging'), true);
    assert.equal(selected[selected.length - 1], 'none');

    // 拖拽期间忽略外部 setLevel / setCapability 回写，避免松手前滑块反向回弹；严格 1:1 跟随鼠标位置（无磁吸黏滞）
    handle.setLevel('max');
    handle.setCapability({ supported: true, canDisable: true });
    assert.equal(dom.track.getAttribute('aria-valuetext'), 'none');
    assert.equal(getMountedReasoningDepthScrubber(dom.root), handle);

    let ts = 100;
    for (let i = 0; i < 6; i += 1) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      ts += 32;
      for (const [, cb] of entries) cb(ts);
    }

    dom.track.dispatch('pointermove', { clientX: 61 }); // <3px 不触发 moved，仍为 none
    assert.equal(selected[selected.length - 1], 'none');
    dom.track.dispatch('pointermove', { clientX: 112 }); // (112-60)/200 = 26.00%，紧邻 25% 档位仍保持 1:1 跟手
    assert.equal(dom.needle.style.left, '26.00%');
    dom.track.dispatch('pointermove', { clientX: 210 }); // 拖至 high
    assert.equal(selected[selected.length - 1], 'high');
    dom.track.dispatch('pointerup', { pointerId: 2 });
    assert.equal(dom.root.getAttribute('data-dragging'), null);
    assert.deepEqual(dom.captureLog.release, [2]);
    assert.equal(dom.track.classList.contains('is-dragging'), false);

    for (const [key, expectedLvl, expectPrevent] of [
      ['ArrowLeft', 'low', true],
      ['ArrowDown', 'default', true],
      ['ArrowRight', 'low', true],
      ['ArrowUp', 'high', true],
      ['Home', 'none', true],
      ['End', 'max', true],
      ['a', 'max', false],
    ]) {
      const res = dom.track.dispatch('keydown', { key });
      assert.equal(res.stats.prevented, expectPrevent);
      assert.equal(res.stats.stopped, expectPrevent);
      assert.equal(selected[selected.length - 1], expectedLvl);
    }

    for (let i = 0; i < 80; i += 1) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      ts += 32;
      for (const [, cb] of entries) cb(ts);
    }
    const countBefore = selected.length;
    handle.setLevel('low');
    assert.equal(selected.length, countBefore);
    assert.equal(dom.track.getAttribute('aria-valuetext'), 'low');

    // 非抛错 capture 分支校验 + 清理后 rAF 回调和 click 监听均彻底失活
    const capDom = createMockScrubberDom({ throwPointerCapture: false });
    const capHandle = mountReasoningDepthScrubber(capDom.root, { initialLevel: 'default', onSelectLevel: () => {} });
    capDom.track.dispatch('pointerdown', { clientX: 110, pointerId: 7 });
    capDom.track.dispatch('pointerup', { pointerId: 7 });
    assert.deepEqual(capDom.captureLog.set, [7]);
    assert.deepEqual(capDom.captureLog.release, [7]);
    capHandle.dispose();

    // 同一节点重复挂载会自动清理旧句柄，避免监听叠加与双动画竞争
    const firstOnCap = mountReasoningDepthScrubber(capDom.root, { initialLevel: 'low', onSelectLevel: () => {} });
    assert.equal(getMountedReasoningDepthScrubber(capDom.root), firstOnCap);
    const dupOnCap = mountReasoningDepthScrubber(capDom.root, { initialLevel: 'high', onSelectLevel: () => {} });
    assert.equal(getMountedReasoningDepthScrubber(capDom.root), dupOnCap);
    assert.equal(capDom.track.listenerCount('pointerdown'), 1);
    dupOnCap.dispose();
    assert.equal(getMountedReasoningDepthScrubber(capDom.root), null);

    const pendingRafsBeforeDispose = [...rafQueue.values()];
    handle.dispose();
    handle.dispose();
    assert.ok(cancelledIds.length >= 1, 'dispose 必须取消未决 rAF');
    assert.equal(dom.track.listenerCount('pointerdown'), 0);
    assert.equal(dom.track.listenerCount('keydown'), 0);
    assert.equal(dom.stops[0].listenerCount('click'), 0);
    const framesBefore = dom.frames.length;
    for (const staleCb of pendingRafsBeforeDispose) staleCb(ts + 50);
    assert.equal(dom.frames.length, framesBefore, 'dispose 后残余 rAF 回调不得再重绘');

    // 4. 浅色主题 + prefers-reduced-motion 静态模式 + 无 ctx/零宽 Canvas 降级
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
    assert.equal(lightDom.needle.style.background, 'rgba(71, 85, 105, 0.650)');
    lightHandle.setLevel('max');
    assert.equal(lightDom.fill.style.width, '100.00%');
    assert.equal(lightDom.needle.style.background, 'rgb(180, 104, 22)');
    assert.equal(lightDom.needle.style.boxShadow, '0 0 12.5px rgba(180, 104, 22, 0.360)');
    const lf = lightDom.frames[lightDom.frames.length - 1];
    assert.equal(lf.gradients.length, 1);
    assert.equal(lf.gradients[0].stops[1][1], 'rgba(147, 51, 234, 0.240)');
    lightHandle.dispose();

    // 5. 能力位门控：supported=false 禁止点击与拖拽；canDisable=false 禁闭 none 档并夹取至 default..max
    const capLockPicked = [];
    const capLockDom = createMockScrubberDom();
    const capLockHandle = mountReasoningDepthScrubber(capLockDom.root, {
      initialLevel: 'default',
      supported: false,
      onSelectLevel: (lvl) => capLockPicked.push(lvl),
    });
    capLockDom.stops[4].dispatch('click');
    assert.equal(capLockPicked.length, 0);
    assert.equal(capLockDom.track.getAttribute('aria-disabled'), 'true');
    capLockHandle.setCapability({ supported: true, canDisable: false });
    capLockDom.stops[0].dispatch('click');
    assert.equal(capLockPicked.length, 0);
    capLockDom.stops[3].dispatch('click');
    assert.deepEqual(capLockPicked, ['high']);
    capLockHandle.dispose();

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
  assert.ok(html.includes('aria-valuenow="4"'));
  assert.ok(html.includes('aria-valuetext="high"'));
  assert.equal((html.match(/class="reasoning-scrub__stop is-active"/g) ?? []).length, 1);

  const lockedBar = renderToStaticMarkup(React.createElement(ReasoningDepthBar, {
    level: 'none', supported: true, canDisable: false, efforts: ['low', 'high'], onChange() {},
  }));
  assert.match(lockedBar, /<button[^>]*disabled=""[^>]*data-level="none"/);
  assert.doesNotMatch(lockedBar, /data-level="medium"/);
  assert.match(lockedBar, /aria-valuetext="default"/);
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

  // 边界：<=6 模型不渲染内陷搜索框；>=7 模型渲染内陷搜索框
  const sixHtml = renderToStaticMarkup(
    React.createElement(MobileModelPickerSheet, {
      open: true,
      selectedModel: models[0],
      currentProvider: 'anthropic',
      reasoningLevel: 'default',
      availableModels: models.slice(0, 6),
      modelDetails: [],
      onSelectModel: () => {},
      onClose: () => {},
    }),
  );
  assert.ok(!sixHtml.includes('m-sheet-search'), '模型数 <= 6 时不渲染搜索框');

  const html = renderToStaticMarkup(
    React.createElement(MobileModelPickerSheet, {
      open: true,
      selectedModel: models[0],
      currentProvider: 'anthropic',
      reasoningLevel: 'max',
      availableModels: models,
      modelDetails: models.map((id, i) => ({
        id,
        provider: 'anthropic',
        providerLabel: i === 0 ? 'ZenRoute' : undefined,
        name: `Claude ${i + 1}`,
      })),
      onSelectModel: () => {},
      onSelectReasoning: (lvl) => pickedReasoning.push(lvl),
      onClose: () => {},
    }),
  );
  assert.ok(html.includes('m-sheet-search'), '模型数 > 6 时必须展示内陷搜索框');
  assert.ok(html.includes('m-sheet-option__icon'), '移动端模型行必须渲染厂商图标槽位');
  assert.ok(html.includes('data-testid="mobile-model-reasoning-bar"'), '传入 onSelectReasoning 时必须渲染底部 48px 思考深度区');
  assert.ok(html.includes('aria-valuetext="max"'));

  // 交互测试：边界 7 模型 + 按 label / id / providerLabel 过滤 + 清空 + 关闭重开重置 + size=15
  const details7 = [
    { id: 'anthropic/claude-alpha', provider: 'anthropic', providerName: 'ZenGateway', name: 'Claude Alpha' },
    { id: 'openai/gpt-beta', provider: 'openai', name: 'GPT Beta' },
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `google/gemini-${i + 1}`,
      provider: 'google',
      name: `Gemini ${i + 1}`,
    })),
  ];
  const driver = createHookDriver();
  const renderSheet = (open = true) =>
    driver.render(
      React.createElement(MobileModelPickerSheet, {
        open,
        selectedModel: details7[0].id,
        currentProvider: 'anthropic',
        reasoningLevel: 'high',
        availableModels: details7.map((d) => d.id),
        modelDetails: details7,
        onSelectModel: () => {},
        onSelectReasoning: (lvl) => pickedReasoning.push(lvl),
        onClose: () => {},
      }),
    );

  let tree = renderSheet(true);
  assert.equal(findNodes(tree, (n) => n.props?.className === 'm-sheet-option').length, 7);
  assert.equal(
    findNodes(
      tree,
      (n) =>
        typeof n.props?.className === 'string' &&
        n.props.className.split(/\s+/).includes('vendor-icon') &&
        n.props.style?.width === 15 &&
        n.props.style?.height === 15,
    ).length,
    7,
  );

  const getInput = () =>
    findNodes(
      tree,
      (n) =>
        n.type === 'input' &&
        typeof n.props?.className === 'string' &&
        n.props.className.split(/\s+/).includes('m-sheet-search__input'),
    )[0];
  getInput().props.onChange({ target: { value: '  GPT BETA ' } });
  tree = renderSheet(true);
  assert.equal(findNodes(tree, (n) => n.props?.className === 'm-sheet-option').length, 1);

  getInput().props.onChange({ target: { value: 'anthropic/claude-alpha' } });
  tree = renderSheet(true);
  assert.equal(findNodes(tree, (n) => n.props?.className === 'm-sheet-option').length, 1);

  getInput().props.onChange({ target: { value: 'zengateway' } });
  tree = renderSheet(true);
  assert.equal(findNodes(tree, (n) => n.props?.className === 'm-sheet-option').length, 1);

  getInput().props.onChange({ target: { value: 'non-existent-xyz' } });
  tree = renderSheet(true);
  assert.ok(findNodes(tree, (n) => n.props?.className === 'm-sheet-empty').length === 1);
  const clearBtn = findNodes(tree, (n) => n.props?.className === 'm-sheet-search__clear')[0];
  clearBtn.props.onClick();
  tree = renderSheet(true);
  assert.equal(findNodes(tree, (n) => n.props?.className === 'm-sheet-option').length, 7);

  // 关闭后重开必须自动清空搜索词
  getInput().props.onChange({ target: { value: 'zengateway' } });
  tree = renderSheet(true);
  assert.equal(findNodes(tree, (n) => n.props?.className === 'm-sheet-option').length, 1);
  renderSheet(false);
  tree = renderSheet(true);
  assert.equal(findNodes(tree, (n) => n.props?.className === 'm-sheet-option').length, 7);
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
  const documentHandlers = new Map();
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
    addEventListener(name, handler) { documentHandlers.set(name, handler); },
    removeEventListener(name, handler) {
      if (documentHandlers.get(name) === handler) documentHandlers.delete(name);
    },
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
    const pickedModels = [];
    const renderDlg = (opts = {}) =>
      driver.render(
        React.createElement(ModelPickerDialog, {
          open: true,
          onClose: () => {},
          title: 'OpenAI',
          subtitle: 'models',
          providerName: 'OpenAI',
          models: manyModels,
          currentModel: manyModels[0],
          ...opts,
        }),
      );
    // 1a. 可选模式 (onPick)：选中卡片带 bg-card-active、点击非当前卡片触发 onPick(m, false)、busy 时禁用
    let dlgTree = renderDlg({
      onPick: async (m, forced) => {
        pickedModels.push([m, forced]);
        return { ok: true };
      },
    });
    const currentCardBtn = findNodes(dlgTree, (n) => n.type === 'button' && n.props?.['data-model-id'] === manyModels[0])[0];
    assert.ok(currentCardBtn.props.className.includes('border-transparent bg-card-active'));
    const nextCardBtn = findNodes(dlgTree, (n) => n.type === 'button' && n.props?.['data-model-id'] === manyModels[1])[0];
    nextCardBtn.props.onClick();
    assert.deepEqual(pickedModels, [[manyModels[1], false]]);

    dlgTree = renderDlg({ onPick: async () => ({ ok: true }), busy: true });
    assert.equal(findNodes(dlgTree, (n) => n.type === 'button' && n.props?.['data-model-id'] === manyModels[0])[0].props.disabled, true);

    // 1b. 只读卡片模式：选中卡片保留中性底色、搜索过滤与清空
    dlgTree = renderDlg();
    assert.ok(
      findNodes(dlgTree, (n) => n.type === 'div' && n.props?.['data-model-id'] === manyModels[0])[0].props.className.includes(
        'border-transparent bg-card-active',
      ),
    );
    const dlgSearch = findNodes(dlgTree, (n) => n.type === 'input')[0];
    dlgSearch.props.onChange({ target: { value: 'gpt-5.7' } });
    dlgTree = renderDlg();
    assert.equal(findNodes(dlgTree, (n) => Boolean(n.props?.['data-model-id'])).length, 1);
    const dlgClear = findNodes(dlgTree, (n) => n.props?.['aria-label'] === t('rail.clearSearch'))[0];
    dlgClear.props.onClick();
    dlgTree = renderDlg();
    assert.equal(findNodes(dlgTree, (n) => Boolean(n.props?.['data-model-id'])).length, 8);
    driver.unmount();

    // 单分组不显示筛选条
    const singleGroupHtml = renderToStaticMarkup(
      React.createElement(GroupedModelSelect, {
        id: 'single-model-sel',
        value: 'anthropic/claude-opus-4.8',
        provider: 'anthropic',
        groups: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'anthropic/claude-opus-4.8', name: 'Opus 4.8' }] }],
        ariaLabel: '单组模型',
        labels: { unbound: '未绑定', offline: '离线', catalogUnavailable: '不可用', searchPlaceholder: '搜索', emptySearch: '无结果' },
        onChange: () => {},
      }),
    );
    assert.ok(!singleGroupHtml.includes('data-provider-filter-strip'));

    const groups = [
      { id: 'anthropic', name: 'Anthropic', models: [{ id: 'anthropic/claude-opus-4.8 (200K)', name: 'Opus 4.8' }] },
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
    const renderSelect = (value = 'anthropic/claude-opus-4.8 (200K)') =>
      selectDriver.render(
        React.createElement(GroupedModelSelect, {
          id: 'bot-primary-model',
          value,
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
    sTree = renderSelect();
    const providerFilter = () => findNodes(sTree, n => n.props?.['data-testid'] === 'model-provider-filter')[0];
    assert.ok(providerFilter());
    const portalOption = { closest: selector => selector === '.model-provider-menu' ? fakeHost : null };
    documentHandlers.get('mousedown')({ target: portalOption });
    documentHandlers.get('keydown')({ key: 'Escape', target: portalOption });
    sTree = renderSelect();
    assert.ok(providerFilter(), '在提供方浮层内点选或按 Escape 不能关闭外面的模型选择器');
    documentHandlers.get('mousedown')({ target: fakeHost });
    sTree = renderSelect();
    assert.equal(providerFilter(), undefined, '点击外部区域时关闭模型选择器');
    findNodes(sTree, n => n.props?.id === 'bot-primary-model')[0].props.onClick();
    sTree = renderSelect();
    sTree = renderSelect();
    assert.equal(findNodes(sTree, (n) => n.props?.['data-model-group'] === 'anthropic')[0].props.disabled, false);
    const choose = value => {
      const menu = providerFilter();
      assert.ok(menu.props.groups[0].options.some(option => option.value === (value ?? '')));
      menu.props.onChange(value ?? '');
      sTree = renderSelect();
    };
    choose('openai');
    assert.equal(findNodes(sTree, (n) => Boolean(n.props?.['data-model-group'])).length, 1);
    assert.equal(findNodes(sTree, (n) => n.props?.['data-model-group'] === 'openai')[0].props.disabled, true);
    choose(null);
    assert.equal(findNodes(sTree, (n) => Boolean(n.props?.['data-model-group'])).length, 2);
    const search = findNodes(sTree, n => n.props?.['data-grouped-model-search'] === 'true')[0];
    search.props.onChange({ target: { value: 'claude' }, currentTarget: { value: 'claude' } });
    sTree = renderSelect();
    assert.equal(providerFilter(), undefined);
    search.props.onChange({ target: { value: '' }, currentTarget: { value: '' } });
    sTree = renderSelect();
    choose('openai');
    const optBtn = findNodes(sTree, (n) => n.props?.['data-model-option'] === 'openai/gpt-5.4')[0];
    optBtn.props.onClick();
    assert.deepEqual(picked, [['openai/gpt-5.4', 'openai']]);
    // 重新打开验证 activeProviderFilter 已归位
    sTree = renderSelect();
    findNodes(sTree, (n) => n.props?.id === 'bot-primary-model')[0].props.onClick();
    sTree = renderSelect();
    assert.equal(findNodes(sTree, (n) => Boolean(n.props?.['data-model-group'])).length, 2);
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

test('模型档位更新后偏好回退默认，移动端按钮与弹层一致', () => {
  setLocale('zh-CN');
  const props = {
    selectedModel: 'm', currentProvider: 'p', reasoningLevel: 'high', availableModels: ['m'],
    modelDetails: [
      { id: 'm', provider: 'other', reasoningEfforts: ['high'] },
      { id: 'm', provider: 'p', reasoningEfforts: ['medium'] },
    ],
    onSelectReasoning() {}, onSelectModel() {}, onSend() {}, onClose() {}, attachments: [], placeholder: '',
  };
  const sheet = renderToStaticMarkup(React.createElement(MobileModelPickerSheet, { ...props, open: true }));
  assert.match(sheet, /data-level="medium"/);
  assert.doesNotMatch(sheet, /data-level="high"/);
  assert.match(sheet, /aria-valuetext="default"/);
  for (const currentProvider of ['p', '']) {
    const html = renderToStaticMarkup(React.createElement(MobileMorphingComposer, { ...props, currentProvider }));
    assert.ok(html.includes('m-composer__model-level">' + (currentProvider ? '默认' : '高') + '<'));
  }
  assert.equal(reasoningLevelToIndex('max', ['none', 'default', 'medium']), 1);
});

test('动态刻度使用实际数量计算键盘边界，缺失标签时仍能操作轨道', () => {
  const dom = createMockScrubberDom();
  dom.stops.splice(2, 3, createFakeElement('button', { 'data-level': 'medium' }));
  const changes = [];
  const handle = mountReasoningDepthScrubber(dom.root, { initialLevel: 'default', onSelectLevel: level => changes.push(level) });
  dom.track.dispatch('keydown', { key: 'End', preventDefault() {} });
  assert.deepEqual(changes, ['medium']);
  assert.equal(dom.track.getAttribute('aria-valuemax'), '2');
  handle.dispose();
  dom.stops.length = 0;
  const fallback = mountReasoningDepthScrubber(dom.root, { initialLevel: 'medium', onSelectLevel: level => changes.push(level) });
  assert.equal(dom.track.getAttribute('aria-valuenow'), '3');
  fallback.dispose();
});
