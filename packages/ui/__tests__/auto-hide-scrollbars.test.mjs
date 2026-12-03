/**
 * 全局滑动显影、静默淡出滚动条控制器单测与样式契约测试
 * (packages/ui/__tests__/auto-hide-scrollbars.test.mjs)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mountAutoHideScrollbars,
  unmountAutoHideScrollbars,
} from '../dist/lib/autoHideScrollbars.js';

function createStubElement(id) {
  const attrs = new Map();
  const styles = new Map();
  return {
    id,
    nodeType: 1,
    attrs,
    styles,
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    style: {
      setProperty(name, value) {
        styles.set(name, String(value));
      },
      removeProperty(name) {
        styles.delete(name);
      },
    },
  };
}

function installDomEnv({ reducedMotion = false, withRaf = true } = {}) {
  const listeners = new Map();
  const docElement = createStubElement('html');
  const rafQueue = new Map();
  let rafSeq = 1;
  let now = 1000;

  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevPerformance = globalThis.performance;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  globalThis.document = {
    documentElement: docElement,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };

  globalThis.window = {
    matchMedia(query) {
      return {
        media: query,
        matches: reducedMotion,
      };
    },
  };

  globalThis.performance = {
    now: () => now,
  };

  if (withRaf) {
    globalThis.requestAnimationFrame = (cb) => {
      const id = rafSeq++;
      rafQueue.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
      rafQueue.delete(id);
    };
  } else {
    globalThis.requestAnimationFrame = undefined;
    globalThis.cancelAnimationFrame = undefined;
  }

  return {
    docElement,
    listeners,
    dispatchScroll(target) {
      const set = listeners.get('scroll');
      if (!set) return;
      for (const fn of Array.from(set)) {
        fn({ target });
      }
    },
    stepRaf(advanceMs) {
      now += advanceMs;
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) {
        cb(now);
      }
    },
    pendingRafCount() {
      return rafQueue.size;
    },
    restore() {
      unmountAutoHideScrollbars();
      globalThis.document = prevDocument;
      globalThis.window = prevWindow;
      globalThis.performance = prevPerformance;
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
    },
  };
}

test('autoHideScrollbars: 无 document 环境（SSR/Node）安全返回空操作函数', () => {
  const prevDocument = globalThis.document;
  globalThis.document = undefined;
  try {
    const cleanup = mountAutoHideScrollbars();
    assert.equal(typeof cleanup, 'function');
    cleanup();
    unmountAutoHideScrollbars();
  } finally {
    globalThis.document = prevDocument;
  }
});

test('autoHideScrollbars: 滚动显影 -> 空闲淡出 -> 再次滚动取消淡出并重算', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const env = installDomEnv();
  try {
    const cleanup1 = mountAutoHideScrollbars({
      idleDelayMs: 500,
      fadeDurationMs: 300,
      activeAlphaPercent: 30,
    });
    const cleanup2 = mountAutoHideScrollbars();
    assert.equal(cleanup1, cleanup2, '重复挂载必须返回同一个单例清理函数');
    assert.equal(env.listeners.get('scroll')?.size, 1);

    env.dispatchScroll(null);
    env.dispatchScroll({ nodeType: 3 });

    env.dispatchScroll(globalThis.document);
    assert.equal(env.docElement.attrs.get('data-flux-scrolling'), 'true');
    assert.equal(env.docElement.styles.get('--flux-sb-alpha'), '30%');
    t.mock.timers.tick(500);
    env.stepRaf(320);
    assert.equal(env.docElement.attrs.has('data-flux-scrolling'), false);
    assert.equal(env.pendingRafCount(), 0);

    const listEl = createStubElement('session-list-container');
    env.dispatchScroll(listEl);
    assert.equal(listEl.attrs.get('data-flux-scrolling'), 'true');
    assert.equal(listEl.styles.get('--flux-sb-alpha'), '30%');

    t.mock.timers.tick(300);
    env.dispatchScroll(listEl);
    assert.equal(listEl.attrs.get('data-flux-scrolling'), 'true');

    t.mock.timers.tick(300);
    assert.equal(listEl.attrs.get('data-flux-scrolling'), 'true');

    t.mock.timers.tick(200);
    assert.equal(listEl.attrs.get('data-flux-scrolling'), 'fading');
    assert.equal(env.pendingRafCount() > 0, true);

    env.stepRaf(150);
    assert.equal(listEl.attrs.get('data-flux-scrolling'), 'fading');
    const midAlpha = parseFloat(listEl.styles.get('--flux-sb-alpha') || '0');
    assert.ok(midAlpha > 0 && midAlpha < 30, `淡出中段透明度应介于 0~30%，实际为 ${midAlpha}`);

    env.dispatchScroll(listEl);
    assert.equal(listEl.attrs.get('data-flux-scrolling'), 'true');
    assert.equal(listEl.styles.get('--flux-sb-alpha'), '30%');
    assert.equal(env.pendingRafCount(), 0);

    t.mock.timers.tick(500);
    assert.equal(listEl.attrs.get('data-flux-scrolling'), 'fading');
    env.stepRaf(320);
    assert.equal(listEl.attrs.has('data-flux-scrolling'), false);
    assert.equal(listEl.styles.has('--flux-sb-alpha'), false);

    env.dispatchScroll(listEl);
    assert.equal(listEl.attrs.get('data-flux-scrolling'), 'true');
    cleanup1();
    assert.equal(listEl.attrs.has('data-flux-scrolling'), false);
    assert.equal(env.listeners.get('scroll')?.size, 0);
  } finally {
    env.restore();
    t.mock.timers.reset();
  }
});

test('autoHideScrollbars: prefers-reduced-motion 或无 rAF 时空闲后立即隐藏', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const envReduced = installDomEnv({ reducedMotion: true, withRaf: true });
  try {
    mountAutoHideScrollbars({ idleDelayMs: 400, fadeDurationMs: 300, activeAlphaPercent: 28 });
    const el = createStubElement('conv-stream');
    envReduced.dispatchScroll(el);
    assert.equal(el.attrs.get('data-flux-scrolling'), 'true');
    t.mock.timers.tick(400);
    assert.equal(el.attrs.has('data-flux-scrolling'), false);
    assert.equal(el.styles.has('--flux-sb-alpha'), false);
    assert.equal(envReduced.pendingRafCount(), 0);
  } finally {
    envReduced.restore();
  }

  const envNoRaf = installDomEnv({ reducedMotion: false, withRaf: false });
  try {
    mountAutoHideScrollbars({ idleDelayMs: 400, fadeDurationMs: 300, activeAlphaPercent: 28 });
    const el = createStubElement('settings-scroll');
    envNoRaf.dispatchScroll(el);
    t.mock.timers.tick(400);
    assert.equal(el.attrs.has('data-flux-scrolling'), false);
    assert.equal(el.styles.has('--flux-sb-alpha'), false);
  } finally {
    envNoRaf.restore();
    t.mock.timers.reset();
  }
});

test('autoHideScrollbars: 覆盖 window 目标、HTMLElement 实例与 fadeDurationMs=0 分支', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const env = installDomEnv();
  const prevHtmlElement = globalThis.HTMLElement;
  class FakeHtmlElement {
    constructor() {
      this.attrs = new Map();
      this.styles = new Map();
      this.style = {
        setProperty: (k, v) => this.styles.set(k, String(v)),
        removeProperty: (k) => this.styles.delete(k),
      };
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    removeAttribute(k) { this.attrs.delete(k); }
  }
  globalThis.HTMLElement = FakeHtmlElement;
  try {
    mountAutoHideScrollbars({ idleDelayMs: 200, fadeDurationMs: 0, activeAlphaPercent: 25 });
    env.dispatchScroll(globalThis.window);
    assert.equal(env.docElement.attrs.get('data-flux-scrolling'), 'true');
    t.mock.timers.tick(200);
    assert.equal(env.docElement.attrs.has('data-flux-scrolling'), false);

    const fakeEl = new FakeHtmlElement();
    env.dispatchScroll(fakeEl);
    assert.equal(fakeEl.attrs.get('data-flux-scrolling'), 'true');
    unmountAutoHideScrollbars();

    globalThis.window = {};
    mountAutoHideScrollbars({ idleDelayMs: 100, fadeDurationMs: 200, activeAlphaPercent: 20 });
    env.dispatchScroll(fakeEl);
    t.mock.timers.tick(100);
    assert.equal(fakeEl.attrs.get('data-flux-scrolling'), 'fading');
    env.stepRaf(50);
  } finally {
    globalThis.HTMLElement = prevHtmlElement;
    env.restore();
    t.mock.timers.reset();
  }
});

test('样式契约: 对话区/设置/弹窗/会话列表滚动条默认透明且仅在 [data-flux-scrolling] 时显影', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const desktopCss = fs.readFileSync(path.resolve(here, '../../desktop/src/renderer/styles.css'), 'utf8');
  const tailwindEntry = fs.readFileSync(path.resolve(here, '../src/tailwind-entry.css'), 'utf8');
  const conversationCss = fs.readFileSync(path.resolve(here, '../src/styles/conversation.css'), 'utf8');
  const statusPodCss = fs.readFileSync(path.resolve(here, '../src/styles/status-pod.css'), 'utf8');
  const leftRailTsx = fs.readFileSync(path.resolve(here, '../src/components-react/LeftRail.tsx'), 'utf8');
  const groupedRailTsx = fs.readFileSync(path.resolve(here, '../src/components-react/GroupedLeftRail.tsx'), 'utf8');

  assert.ok(desktopCss.includes('--flux-sb-alpha: 0%;'), 'desktop styles.css :root 必须定义 --flux-sb-alpha');
  assert.ok(desktopCss.includes('[data-flux-scrolling]::-webkit-scrollbar-thumb'), '全局滚动条必须由 [data-flux-scrolling] 显影');
  assert.equal(desktopCss.includes('#flux-left-rail *'), false, '左轨不得再无差别隐藏内部会话列表滚动条');
  assert.ok(tailwindEntry.includes('&[data-flux-scrolling]::-webkit-scrollbar-thumb'), 'scrollbar-thin 必须由 [data-flux-scrolling] 显影');
  assert.equal(tailwindEntry.includes('&:hover::-webkit-scrollbar-thumb'), false, 'scrollbar-thin 不得仅因 hover 常驻显影');
  assert.ok(conversationCss.includes('[data-flux-scrolling]::-webkit-scrollbar-thumb'), 'conversation.css 滚动条必须由 [data-flux-scrolling] 显影');
  assert.ok(statusPodCss.includes('[data-flux-scrolling]::-webkit-scrollbar-thumb'), 'status-pod.css 滚动条必须由 [data-flux-scrolling] 显影');
  assert.match(leftRailTsx, /id="session-list-container"[^>]*scrollbar-thin/, 'LeftRail 会话列表必须启用 scrollbar-thin');
  assert.match(groupedRailTsx, /id="session-list-container"[\s\S]{0,120}scrollbar-thin/, 'GroupedLeftRail 会话列表必须启用 scrollbar-thin');

  for (const [label, cssText] of [
    ['styles.css', desktopCss],
    ['tailwind-entry.css', tailwindEntry],
    ['conversation.css', conversationCss],
    ['status-pod.css', statusPodCss],
  ]) {
    const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(
      stripped.includes('@supports not selector(::-webkit-scrollbar)'),
      false,
      `${label} 禁止使用 @supports not selector(::-webkit-scrollbar)（Chromium 下为真会退化为原生白色滚动条）`,
    );
  }

  const compiledTailwindPath = path.resolve(here, '../../desktop/dist/renderer/tailwind.css');
  if (fs.existsSync(compiledTailwindPath)) {
    const compiledTailwind = fs.readFileSync(compiledTailwindPath, 'utf8');
    assert.ok(
      /@supports\s+not\s+\(\(-moz-appearance:\s*none\)\)\s*\{\s*\.scrollbar-thin\s*\{\s*scrollbar-width:\s*auto/.test(compiledTailwind),
      '编译后的 tailwind.css 必须在非 Firefox 引擎中将 .scrollbar-thin 的 scrollbar-width 还原为 auto',
    );
  }
});
