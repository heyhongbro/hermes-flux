export function installDomStub() {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    raf: globalThis.requestAnimationFrame,
    gcs: globalThis.getComputedStyle,
    htmlElement: globalThis.HTMLElement,
  };
  const elements = new Map();
  const makeEl = (id) => ({
    id,
    innerHTML: '',
    className: '',
    style: { setProperty() {}, getPropertyValue: () => '', removeProperty() {} },
    dataset: {},
    children: [],
    childElementCount: 0,
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild() {},
    removeChild() {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    blur() {},
    click() {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
  });
  // 只保留渲染根与滚动容器：React 岛宿主保持 null，让 render 走真实字符串画布分支，
  // 避免在 Node 里真的 createRoot 挂载 React（无 DOM 内核，必然抛 "not a DOM element"）。
  for (const id of ['flux-app-root', 'conversation-stream']) {
    elements.set(id, makeEl(id));
  }
  // 让第二次 render 走增量分支：全量分支的判据是根节点里能否找到 .flux-body-container。
  const bodyContainer = makeEl('flux-body-container');
  let bodyProbeCount = 0;
  elements.get('flux-app-root').querySelector = (selector) => {
    if (selector !== '.flux-body-container') return null;
    bodyProbeCount += 1;
    return bodyProbeCount > 1 ? bodyContainer : null;
  };
  const rootAttrs = new Map();
  const rootProps = new Map();
  globalThis.document = {
    getElementById: (id) => elements.get(id) ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
    removeEventListener() {},
    documentElement: {
      style: {
        setProperty(name, value) { rootProps.set(name, value); },
        getPropertyValue: () => '',
        removeProperty() {},
      },
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute(name, value) { rootAttrs.set(name, value); },
      getAttribute: () => null,
      removeAttribute() {},
    },
    body: makeEl('body'),
    head: makeEl('head'),
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
  globalThis.getComputedStyle = () => ({ paddingBottom: '0px', getPropertyValue: () => '' });
  globalThis.HTMLElement = saved.htmlElement ?? class HTMLElement {};
  return {
    elements,
    rootAttrs,
    rootProps,
    restore: () => {
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.requestAnimationFrame = saved.raf;
      globalThis.getComputedStyle = saved.gcs;
      globalThis.HTMLElement = saved.htmlElement;
    },
  };
}
