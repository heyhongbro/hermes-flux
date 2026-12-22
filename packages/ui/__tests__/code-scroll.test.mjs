import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../dist/i18n/index.js';

test('代码框在流式替换后重新绑定，正文、滚动条与尺寸双向同步', async () => {
  let Block;
  let resize;
  const observed = new Set();
  class Observer {
    constructor(callback) { resize = callback; }
    observe(el) { observed.add(el); }
    disconnect() { observed.clear(); }
  }
  class Element {
    dataset = {};
    querySelector(selector) { return selector.includes('pre.') ? this.pre : this.bar; }
  }
  const globals = {
    HTMLElement: Element, ResizeObserver: Observer,
    customElements: {
      get: () => Block,
      define: (tag, ctor) => { assert.equal(tag, 'flux-code-block'); Block = ctor; },
    },
  };
  const saved = new Map();
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  try {
    const { renderCodeBlockHtml } = await import('../dist/components-react/patterns/CodeBlock.js?scroll');
    setLocale('en-US');
    const html = renderCodeBlockHtml('text" onclick="x', '&lt;x&gt;');
    assert.match(html, /aria-label="Scroll code horizontally"/);
    assert.doesNotMatch(html, / onclick="x/);
    assert.match(html, /&lt;x&gt;<\/code>/);
    assert.match(renderCodeBlockHtml('text', 'a'), /aria-label="Copy"/);
    const block = new Block();
    block.connectedCallback();
    block.disconnectedCallback();
    assert.equal(observed.size, 0);
    const pre = block.pre = Object.assign(new EventTarget(), {
      classList: { toggle(name, on) { this[name] = on; } },
      clientWidth: 0, scrollWidth: 800, scrollLeft: 0, firstElementChild: {},
    });
    const bar = block.bar = Object.assign(new EventTarget(), {
      style: { setProperty(name, value) { this[name] = value; } },
    });
    block.connectedCallback();
    assert.deepEqual(observed, new Set([pre, pre.firstElementChild]));
    resize();
    assert.equal(bar.hidden, true);
    pre.clientWidth = 200;
    resize();
    assert.equal(bar.hidden, false);
    assert.equal(block.dataset.gestureIgnore, 'pan-x');
    assert.equal(bar.max, '600');
    assert.equal(pre.classList['has-left'], false);
    assert.equal(pre.classList['has-right'], true);
    assert.equal(bar.style['--thumb-width'], '25%');
    bar.valueAsNumber = 420;
    bar.dispatchEvent(new Event('input'));
    assert.equal(pre.scrollLeft, 420);
    pre.scrollLeft = 280;
    pre.dispatchEvent(new Event('scroll'));
    assert.equal(bar.value, '280');
    pre.scrollLeft = 600;
    pre.dispatchEvent(new Event('scroll'));
    assert.equal(pre.classList['has-right'], false);
    assert.equal(pre.classList['has-left'], true);
    pre.clientWidth = 800;
    resize();
    assert.equal(bar.hidden, true);
    assert.equal(block.dataset.gestureIgnore, undefined);
    block.disconnectedCallback();
    assert.equal(observed.size, 0);
    pre.scrollLeft = 0;
    bar.dispatchEvent(new Event('input'));
    pre.dispatchEvent(new Event('scroll'));
    assert.equal(pre.scrollLeft, 0);
    assert.equal(bar.value, '600');
    block.connectedCallback();
    pre.scrollWidth = 1600;
    resize();
    assert.equal(bar.max, '800');
    assert.equal(bar.value, '0');
    block.disconnectedCallback();
  } finally {
    setLocale('zh-CN');
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
