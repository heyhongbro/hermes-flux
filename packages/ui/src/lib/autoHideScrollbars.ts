/**
 * Hermes Flux 全局滑动显影、静默淡出滚动条控制器 (Auto-Hide Scrollbars)
 *
 * 【设计意图 (Why)】
 *   桌面端各滚动区（对话区、文件检查器、会话列表、设置弹窗、下拉浮层、状态舱）
 *   默认保持零视觉噪音的透明滑块；仅在用户实际滚动时显现，停留片刻后平滑淡出消失。
 *   通过 document 捕获阶段委托监听 `scroll` 事件（`scroll` 不冒泡但可在捕获阶段拦截），
 *   用 `data-flux-scrolling` 属性与 `--flux-sb-alpha` 百分比变量驱动全站滚动条显隐，
 *   无需为每个滚动容器单独挂载 React hook 或修改业务组件。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. `::-webkit-scrollbar-thumb` 在 Chromium 中不支持 CSS `transition`，直接写 `transition`
 *      无效；因此使用 `requestAnimationFrame` 驱动 `--flux-sb-alpha` 实现平滑二次方缓出淡出；
 *   2. 重复挂载或未清理定时器会导致内存泄漏与状态残留；采用幂等单例挂载 + 完整卸载清理；
 *   3. `scroll` 事件的 `target` 可能是 `document` / `window`（整页滚动）或任意 `HTMLElement`
 *      （局部滚动容器），需统一映射为真实承载属性的元素节点。
 *
 * 【约束与规则 (Rules)】
 *   1. 纯 UI 表现层逻辑，零 Node / Electron / Core 依赖；
 *   2. 尊重 `prefers-reduced-motion: reduce`，开启减弱动画时立即收起不走逐帧动画；
 *   3. 严格 TypeScript，禁止类型逃逸或空 catch。
 */

export interface AutoHideScrollbarsOptions {
  /** 停止滚动后保持显影的延迟毫秒数，默认 650ms */
  idleDelayMs?: number;
  /** 淡出动画时长毫秒数，默认 320ms */
  fadeDurationMs?: number;
  /** 滚动期间滑块透明度百分比（0~100），默认 28 */
  activeAlphaPercent?: number;
}

interface ScrollEntry {
  idleTimer: ReturnType<typeof setTimeout> | null;
  fadeRaf: number | null;
}

const DEFAULT_OPTIONS: Required<AutoHideScrollbarsOptions> = {
  idleDelayMs: 650,
  fadeDurationMs: 320,
  activeAlphaPercent: 28,
};

let isMounted = false;
let cleanupHandler: (() => void) | null = null;
const activeEntries = new Map<HTMLElement, ScrollEntry>();

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function resolveScrollTarget(target: EventTarget | null): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  if (target === document || (typeof window !== 'undefined' && target === window)) {
    return document.documentElement;
  }
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
    return target;
  }
  // 兼容无全局 HTMLElement 构造器的轻量测试桩对象（duck-type 校验最小 DOM 接口）
  if (
    target &&
    typeof target === 'object' &&
    'nodeType' in target &&
    (target as { nodeType: unknown }).nodeType === 1 &&
    'setAttribute' in target &&
    'style' in target
  ) {
    return target as HTMLElement;
  }
  return null;
}

function clearEntryTimers(entry: ScrollEntry): void {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  if (entry.fadeRaf !== null) {
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(entry.fadeRaf);
    }
    entry.fadeRaf = null;
  }
}

function finishFadeOut(el: HTMLElement): void {
  const entry = activeEntries.get(el);
  if (entry) {
    clearEntryTimers(entry);
    activeEntries.delete(el);
  }
  el.removeAttribute('data-flux-scrolling');
  el.style.removeProperty('--flux-sb-alpha');
}

function startFadeOut(el: HTMLElement, resolved: Required<AutoHideScrollbarsOptions>): void {
  const entry = activeEntries.get(el);
  if (!entry) return;
  entry.idleTimer = null;

  if (
    resolved.fadeDurationMs <= 0 ||
    typeof requestAnimationFrame !== 'function' ||
    prefersReducedMotion()
  ) {
    finishFadeOut(el);
    return;
  }

  el.setAttribute('data-flux-scrolling', 'fading');
  const startTime = nowMs();

  const step = (frameTime?: number): void => {
    const current = activeEntries.get(el);
    if (!current) return;

    const currentTime = typeof frameTime === 'number' ? frameTime : nowMs();
    const elapsed = Math.max(0, currentTime - startTime);
    const progress = Math.min(1, elapsed / resolved.fadeDurationMs);
    const eased = 1 - (1 - progress) * (1 - progress);
    const alpha = Number((resolved.activeAlphaPercent * (1 - eased)).toFixed(1));

    if (progress >= 1 || alpha <= 0.1) {
      finishFadeOut(el);
      return;
    }

    el.style.setProperty('--flux-sb-alpha', `${alpha}%`);
    current.fadeRaf = requestAnimationFrame(step);
  };

  entry.fadeRaf = requestAnimationFrame(step);
}

/**
 * 挂载全局滑动显影滚动条控制器（幂等单例）。
 * 返回卸载函数；无 document（SSR/Node）时返回空操作函数。
 */
export function mountAutoHideScrollbars(options: AutoHideScrollbarsOptions = {}): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  if (isMounted && cleanupHandler) {
    return cleanupHandler;
  }

  const resolved: Required<AutoHideScrollbarsOptions> = {
    idleDelayMs: options.idleDelayMs ?? DEFAULT_OPTIONS.idleDelayMs,
    fadeDurationMs: options.fadeDurationMs ?? DEFAULT_OPTIONS.fadeDurationMs,
    activeAlphaPercent: options.activeAlphaPercent ?? DEFAULT_OPTIONS.activeAlphaPercent,
  };

  const handleScroll = (event: Event): void => {
    const el = resolveScrollTarget(event.target);
    if (!el) return;

    let entry = activeEntries.get(el);
    if (!entry) {
      entry = { idleTimer: null, fadeRaf: null };
      activeEntries.set(el, entry);
    } else {
      clearEntryTimers(entry);
    }

    if (el.getAttribute('data-flux-scrolling') !== 'true') {
      el.setAttribute('data-flux-scrolling', 'true');
    }
    el.style.setProperty('--flux-sb-alpha', `${resolved.activeAlphaPercent}%`);

    entry.idleTimer = setTimeout(() => {
      startFadeOut(el, resolved);
    }, resolved.idleDelayMs);
  };

  document.addEventListener('scroll', handleScroll, { capture: true, passive: true });
  isMounted = true;

  cleanupHandler = () => {
    document.removeEventListener('scroll', handleScroll, { capture: true });
    for (const el of Array.from(activeEntries.keys())) {
      finishFadeOut(el);
    }
    activeEntries.clear();
    isMounted = false;
    cleanupHandler = null;
  };

  return cleanupHandler;
}

/** 卸载全局滑动显影滚动条控制器并清理所有残留状态 */
export function unmountAutoHideScrollbars(): void {
  if (cleanupHandler) {
    cleanupHandler();
  }
}
