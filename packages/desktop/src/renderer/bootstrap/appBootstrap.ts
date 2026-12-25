/**
 * Hermes Flux D18 启动自举与模块组装中心 (App Bootstrap)
 *
 * 【设计意图 (Why)】
 * 统管客户端渲染层的冷启动初始化流水线、全局事件监听器装配（Focus、Visibility、Resize）、
 * 视口布局位移诊断（Layout Shift Diagnostics）、静态资源与字体预热、
 * 双轨拖拽几何夹取持久化状态机、以及脱网本地调试演示模式（Conversation Demo Mode）。
 * 彻底终结 index.ts 底部数百行杂乱初始化的历史包袱，提供清晰的生命周期闭环。
 *
 * 【防范的历史坑 (Pitfall)】
 * 1. 左右轨宽度恢复必须经由 clampRail 夹取校验，防止用户历史残留越界宽度存档导致布局挤扁；
 * 2. 窗口切换 focus 监听必须带 5 秒冷却防抖，避免桌面端频繁切换前后台时密集无意义地冲击网关 RPC；
 * 3. Electron 预创建窗口可能在后台冷启动，必须显式同步一次 visibilityState 至 dataset.appHidden；
 * 4. 演示模式必须带上真实的模型目录指纹结构，避免无网络时模型选择器折叠卡死。
 *
 * 【约束与规则 (Rules)】
 * - 严格单向依赖，禁止反向 import index.ts；
 * - 0 as any，保持全栈严格类型推导；
 * - 遵循三要素中文注释规范。
 */

import {
  DEFAULT_CACHE_GATEWAY_ID,
  normalizeModelCatalog,
  modelCatalogFingerprint,
  toBcp47Locale,
  type HermesGatewayClient,
  type ModelDetail,
} from '@hermes-flux/core';
import {
  mountFileTypeSprite,
  mountGlobalTooltip,
  mountAutoHideScrollbars,
  warmUpHighlighting,
  applyFontPreferences,
  setLocale,
  type FontPreferences,
} from '@hermes-flux/ui';
import { readSystemLocaleTag, type AppState } from '../state/appState.js';
import type { HermesDesktopBridge } from '../../preload/index.js';
import {
  GATEWAY_REGISTRY_STORAGE_KEY,
  hydrateSingleGatewaySecret,
  loadGatewayConfigs,
  saveGatewayConfigs,
  upsertGatewayConfig,
} from '../gateway/gatewayRegistryStore.js';

export const LEFT_RAIL_WIDTH = { min: 264, max: 480, defaultValue: 264 } as const;
export const RIGHT_RAIL_WIDTH = { min: 380, defaultValue: 640 } as const;
export const STATUS_RAIL_WIDTH = { min: 264, max: 400, defaultValue: 352 } as const;
export const SUBAGENT_RAIL_WIDTH = { min: 360, max: 560, defaultValue: 420 } as const;
export const INSPECTOR_TREE_WIDTH = { min: 200, max: 520, defaultValue: 280 } as const;
export const INSPECTOR_TREE_STORAGE_KEY = 'hermes_flux_inspector_tree_w';

export function clampInspectorTreeWidth(
  raw: string | number | null | undefined,
  maxOverride?: number,
): number {
  const maxW =
    typeof maxOverride === 'number' && Number.isFinite(maxOverride)
      ? Math.max(INSPECTOR_TREE_WIDTH.min, Math.min(INSPECTOR_TREE_WIDTH.max, Math.round(maxOverride)))
      : INSPECTOR_TREE_WIDTH.max;
  const parsed = typeof raw === 'number' ? raw : parseFloat(String(raw ?? ''));
  if (!Number.isFinite(parsed)) return Math.min(maxW, INSPECTOR_TREE_WIDTH.defaultValue);
  return Math.round(Math.max(INSPECTOR_TREE_WIDTH.min, Math.min(maxW, parsed)));
}

export function clampStatusRailWidth(raw: string | number | null | undefined): number {
  const parsed = typeof raw === 'number' ? raw : parseFloat(String(raw ?? ''));
  if (!Number.isFinite(parsed)) return STATUS_RAIL_WIDTH.defaultValue;
  return Math.round(Math.min(STATUS_RAIL_WIDTH.max, Math.max(STATUS_RAIL_WIDTH.min, parsed)));
}

export function clampSubagentRailWidth(raw: string | number | null | undefined): number {
  const parsed = typeof raw === 'number' ? raw : parseFloat(String(raw ?? ''));
  if (!Number.isFinite(parsed)) return SUBAGENT_RAIL_WIDTH.defaultValue;
  return Math.round(Math.min(SUBAGENT_RAIL_WIDTH.max, Math.max(SUBAGENT_RAIL_WIDTH.min, parsed)));
}

export function resolveRightRailSpec(podMode?: string): {
  cssVar: '--rail-w-right' | '--rail-w-status' | '--rail-w-subagent';
  minW: number;
  maxW: number;
  defaultW: number;
  storageKey: string;
} {
  if (podMode === 'status') {
    return {
      cssVar: '--rail-w-status',
      minW: STATUS_RAIL_WIDTH.min,
      maxW: STATUS_RAIL_WIDTH.max,
      defaultW: STATUS_RAIL_WIDTH.defaultValue,
      storageKey: 'hermes_flux_rail_w_status',
    };
  }
  if (podMode === 'subagent') {
    return {
      cssVar: '--rail-w-subagent',
      minW: SUBAGENT_RAIL_WIDTH.min,
      maxW: SUBAGENT_RAIL_WIDTH.max,
      defaultW: SUBAGENT_RAIL_WIDTH.defaultValue,
      storageKey: 'hermes_flux_rail_w_subagent',
    };
  }
  const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
  return {
    cssVar: '--rail-w-right',
    minW: RIGHT_RAIL_WIDTH.min,
    maxW: Math.max(RIGHT_RAIL_WIDTH.min, Math.round(vw * 0.85)),
    defaultW: RIGHT_RAIL_WIDTH.defaultValue,
    storageKey: 'hermes_flux_rail_w_right',
  };
}

export function clampLeftRailWidth(raw: string | null): number {
  const parsed = raw ? Number.parseFloat(raw) : NaN;
  if (!Number.isFinite(parsed)) return LEFT_RAIL_WIDTH.defaultValue;
  return Math.round(Math.max(LEFT_RAIL_WIDTH.min, Math.min(LEFT_RAIL_WIDTH.max, parsed)));
}

export function clampRail(raw: string | null, minW: number, maxW: number, fallback: number): number {
  const parsed = raw ? Number.parseFloat(raw) : NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.round(Math.max(minW, Math.min(maxW, parsed)));
}

export function restoreRailWidths(): { left: number; right: number } {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof localStorage === 'undefined') {
    return { left: LEFT_RAIL_WIDTH.defaultValue, right: RIGHT_RAIL_WIDTH.defaultValue };
  }
  const railMaxW = Math.max(RIGHT_RAIL_WIDTH.min, Math.round(window.innerWidth * 0.85));
  const restoredLeft = clampLeftRailWidth(localStorage.getItem('hermes_flux_rail_w_left') || localStorage.getItem('hermes_aura_rail_w_left'));
  document.documentElement.style.setProperty('--rail-w-left', `${restoredLeft}px`);
  localStorage.setItem('hermes_flux_rail_w_left', String(restoredLeft));

  const rawRight = localStorage.getItem('hermes_flux_rail_w_right') || localStorage.getItem('hermes_aura_rail_w_right');
  const restoredRight = clampRail(rawRight, RIGHT_RAIL_WIDTH.min, railMaxW, RIGHT_RAIL_WIDTH.defaultValue);
  document.documentElement.style.setProperty('--rail-w-right', `${restoredRight}px`);
  localStorage.setItem('hermes_flux_rail_w_right', String(restoredRight));

  const restoredStatus = clampStatusRailWidth(localStorage.getItem('hermes_flux_rail_w_status'));
  document.documentElement.style.setProperty('--rail-w-status', `${restoredStatus}px`);
  localStorage.setItem('hermes_flux_rail_w_status', String(restoredStatus));

  const restoredSubagent = clampSubagentRailWidth(localStorage.getItem('hermes_flux_rail_w_subagent'));
  document.documentElement.style.setProperty('--rail-w-subagent', `${restoredSubagent}px`);
  localStorage.setItem('hermes_flux_rail_w_subagent', String(restoredSubagent));

  const restoredTree = clampInspectorTreeWidth(localStorage.getItem(INSPECTOR_TREE_STORAGE_KEY));
  document.documentElement.style.setProperty('--inspector-tree-w', `${restoredTree}px`);
  localStorage.setItem(INSPECTOR_TREE_STORAGE_KEY, String(restoredTree));

  return { left: restoredLeft, right: restoredRight };
}

export function resetLeftRailWidth(): void {
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--rail-w-left', `${LEFT_RAIL_WIDTH.defaultValue}px`);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('hermes_flux_rail_w_left', String(LEFT_RAIL_WIDTH.defaultValue));
    }
  }
}

export function beginLeftRailResize(event: React.PointerEvent<HTMLDivElement>): void {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget;
  const startX = event.clientX;
  const cssVar = '--rail-w-left';
  const startWidth = clampLeftRailWidth(
    getComputedStyle(document.documentElement).getPropertyValue(cssVar) || String(LEFT_RAIL_WIDTH.defaultValue),
  );
  try {
    handle.setPointerCapture(event.pointerId);
  // gate-degrade: PointerCapture 在部分无头或断开指针时可安全忽略
  } catch {}

  document.documentElement.setAttribute('data-rail-resizing', 'left');
  let currentW = startWidth;
  let rafId = 0;

  const onPointerMove = (moveEv: PointerEvent) => {
    currentW = clampLeftRailWidth(String(startWidth + (moveEv.clientX - startX)));
    if (!rafId) {
      rafId = requestAnimationFrame(() => {
        document.documentElement.style.setProperty(cssVar, `${currentW}px`);
        rafId = 0;
      });
    }
  };

  const onPointerUp = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    try {
      handle.releasePointerCapture(event.pointerId);
    // gate-degrade: 指针可能已被回收
    } catch {}
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    const settled = clampLeftRailWidth(String(currentW));
    document.documentElement.style.setProperty(cssVar, `${settled}px`);
    localStorage.setItem('hermes_flux_rail_w_left', String(settled));
    requestAnimationFrame(() => document.documentElement.removeAttribute('data-rail-resizing'));
  };

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
}

export function bindRailResizeEvents(): void {
  if (typeof document === 'undefined') return;

  document.querySelectorAll<HTMLElement>('.rail-resize-handle').forEach((handle) => {
    if (handle.dataset.railHandle === 'left') {
      handle.ondblclick = (e) => {
        e.stopPropagation();
        resetLeftRailWidth();
      };
      return;
    }
    const getRightSpec = () =>
      resolveRightRailSpec(
        typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('flux-inspector-pod')?.dataset?.podMode
          : undefined,
      );

    handle.ondblclick = (e) => {
      e.stopPropagation();
      const { cssVar, defaultW, storageKey } = getRightSpec();
      document.documentElement.style.setProperty(cssVar, `${defaultW}px`);
      localStorage.setItem(storageKey, String(defaultW));
    };

    handle.onpointerdown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const { cssVar, minW, maxW, defaultW, storageKey } = getRightSpec();

      try {
        handle.setPointerCapture(ev.pointerId);
      // gate-degrade: PointerCapture 容错处理
      } catch {}

      const startX = ev.clientX;
      const parsed = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(cssVar));
      const startWidth = Number.isFinite(parsed) ? Math.max(minW, Math.min(maxW, parsed)) : defaultW;
      document.documentElement.setAttribute('data-rail-resizing', 'right');

      let currentW = startWidth;
      let rafId = 0;

      const onPointerMove = (moveEv: PointerEvent) => {
        const delta = (moveEv.clientX - startX) * -1;
        currentW = Math.max(minW, Math.min(maxW, startWidth + delta));
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            document.documentElement.style.setProperty(cssVar, `${Math.round(currentW)}px`);
            rafId = 0;
          });
        }
      };

      const onPointerUp = (upEv: PointerEvent) => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        try {
          handle.releasePointerCapture(upEv.pointerId);
        // gate-degrade: 释放失败不影响
        } catch {}
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        const clamped = Math.round(Math.max(minW, Math.min(maxW, currentW)));
        document.documentElement.style.setProperty(cssVar, `${clamped}px`);
        localStorage.setItem(storageKey, String(clamped));
        requestAnimationFrame(() => document.documentElement.removeAttribute('data-rail-resizing'));
      };

      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    };
  });
}

export function bindInspectorTreeResizeHandle(): void {
  if (typeof document === 'undefined') return;
  const handles =
    typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll<HTMLElement>('[data-inspector-tree-handle="true"]'))
      : typeof document.querySelector === 'function'
        ? ([document.querySelector<HTMLElement>('[data-inspector-tree-handle="true"]')].filter(
            Boolean,
          ) as HTMLElement[])
        : [];
  if (handles.length === 0) return;

  for (const handle of handles) {
    const resolveMaxWidth = (): number => {
      const winEl =
        typeof handle.closest === 'function'
          ? (handle.closest('.inspector-floating-window') ?? handle.closest('#flux-inspector-pod'))
          : null;
      const rectW =
        winEl && typeof winEl.getBoundingClientRect === 'function'
          ? winEl.getBoundingClientRect().width
          : 0;
      if (Number.isFinite(rectW) && rectW > 0) {
        return Math.max(
          INSPECTOR_TREE_WIDTH.min,
          Math.min(INSPECTOR_TREE_WIDTH.max, Math.round(rectW * 0.65)),
        );
      }
      return INSPECTOR_TREE_WIDTH.max;
    };

    const applyWidth = (width: number, persist: boolean): number => {
      const clamped = clampInspectorTreeWidth(width, resolveMaxWidth());
      document.documentElement.style.setProperty('--inspector-tree-w', `${clamped}px`);
      if (persist && typeof localStorage !== 'undefined') {
        localStorage.setItem(INSPECTOR_TREE_STORAGE_KEY, String(clamped));
      }
      return clamped;
    };

    handle.ondblclick = (e) => {
      e.stopPropagation();
      applyWidth(INSPECTOR_TREE_WIDTH.defaultValue, true);
    };

    handle.onkeydown = (ev: KeyboardEvent) => {
      const cur = clampInspectorTreeWidth(
        getComputedStyle(document.documentElement).getPropertyValue('--inspector-tree-w'),
        resolveMaxWidth(),
      );
      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        applyWidth(cur + 16, true);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        applyWidth(cur - 16, true);
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        applyWidth(INSPECTOR_TREE_WIDTH.defaultValue, true);
      }
    };

    handle.onpointerdown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();

      try {
        handle.setPointerCapture(ev.pointerId);
      // gate-degrade: PointerCapture 容错处理
      } catch {}

      const maxW = resolveMaxWidth();
      const startX = ev.clientX;
      const startWidth = clampInspectorTreeWidth(
        getComputedStyle(document.documentElement).getPropertyValue('--inspector-tree-w'),
        maxW,
      );
      document.documentElement.setAttribute('data-rail-resizing', 'inspector-tree');

      let currentW = startWidth;
      let rafId = 0;

      const onPointerMove = (moveEv: PointerEvent) => {
        currentW = clampInspectorTreeWidth(startWidth + (moveEv.clientX - startX), maxW);
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            document.documentElement.style.setProperty('--inspector-tree-w', `${currentW}px`);
            rafId = 0;
          });
        }
      };

      const onPointerUp = (upEv: PointerEvent) => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        try {
          handle.releasePointerCapture(upEv.pointerId);
        // gate-degrade: 释放失败不影响
        } catch {}
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        applyWidth(currentW, true);
        requestAnimationFrame(() => document.documentElement.removeAttribute('data-rail-resizing'));
      };

      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    };
  }
}

export function isConversationDemoMode(): boolean {
  if (typeof location === 'undefined') return false;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return false;
  return new URLSearchParams(location.search).get('demo') === 'conversation';
}

export function injectConversationDemo(state: AppState): void {
  state.gatewayConnected = true;
  state.gatewayConnecting = false;
  state.profileName = 'default';
  const demoEntries = normalizeModelCatalog({
    providers: [
      {
        slug: 'cpa',
        name: 'cpa',
        models: ['anthropic/claude-opus-5', 'gemini-3.8-flash', 'deepseek-v4.1-flash', 'qwen3-max'],
      },
      { slug: 'nous', name: 'Nous Portal', models: ['zai/glm-5.2', 'kimi-k2', 'openrouter/sonoma-sky'] },
      { slug: 'xai-oauth', name: 'xAI Grok OAuth', models: ['grok-4.20'] },
    ],
  });
  state.modelCatalog = demoEntries;
  state.availableModels = demoEntries.map((entry) => entry.id);
  state.modelDetails = demoEntries.map<ModelDetail>((entry) => ({
    id: entry.id,
    provider: entry.providerSlug,
    name: entry.displayName,
    displayName: entry.displayName,
  }));
  state.modelCatalogHash = modelCatalogFingerprint(demoEntries);
  state.currentProvider = 'cpa';
  state.selectedModel = 'gemini-3.8-flash';
  state.activeFocus = { type: 'session', sessionId: 'demo-session' };
  state.hasOlderMessages = true;
  state.messages = [
    { id: 'demo-u1', role: 'user', content: 'Review the new conversation layout, spacing and bubble width.', timestamp: '10:24' },
    {
      id: 'demo-a1',
      role: 'assistant',
      content:
        'The structure is now Stage → Stream → Turn → Message.\n\n- User bubble right-aligned, max 80% / 820px\n- Assistant full width\n- Turn gap independent from message gap\n\nTool capsules and card containers mount into Turn next.',
      thought: 'Check container hierarchy first, then padding and width.',
      thoughtDurationMs: 1800,
      model: 'deepseek-v4.1-flash',
      durationMs: 2400,
      timestamp: '10:25',
      sender: 'Default',
      toolCalls: [
        { id: 'demo-t1', name: 'shell', status: 'completed', args: 'npm test', output: '664 passing', durationMs: 1200 },
        { id: 'demo-t2', name: 'read_file', status: 'completed', args: 'packages/ui/src/styles/conversation.css', durationMs: 80 },
        { id: 'demo-t3', name: 'grep', status: 'failed', args: 'ghost-token', output: 'no matches', durationMs: 40 },
      ],
    },
    { id: 'demo-a2', role: 'assistant', content: 'Streaming writes through ref, so the tree does not re-render.', timestamp: '10:25', sender: 'Default' },
    { id: 'demo-u2', role: 'user', content: 'Second user message for alignment and spacing.', timestamp: '10:26' },
    {
      id: 'demo-a3',
      role: 'assistant',
      content: 'Final assistant message, used to check the turn footer position.',
      model: 'deepseek-v4.1-flash',
      durationMs: 1200,
      timestamp: '10:27',
      sender: 'Default',
    },
  ];
}

export function installLayoutShiftDiagnostics(logCallback?: (info: Record<string, unknown>) => void): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as Array<PerformanceEntry & { value?: number; hadRecentInput?: boolean }>) {
        const value = entry.value ?? 0;
        if (value < 0.0005 || entry.hadRecentInput) continue;
        const stream = typeof document !== 'undefined' ? document.getElementById('conversation-stream') : null;
        logCallback?.({
          value: Math.round(value * 1000) / 1000,
          scrollTop: stream ? Math.round(stream.scrollTop) : null,
          scrollHeight: stream ? stream.scrollHeight : null,
        });
      }
    });
    observer.observe({ type: 'layout-shift', buffered: true });
  // gate-degrade: Chromium 专有性能观测，缺失时静默降级
  } catch {}
}

interface NetworkInformationLike {
  readonly type?: string;
  readonly effectiveType?: string;
  readonly rtt?: number;
  readonly downlink?: number;
  addEventListener?: (t: string, fn: () => void) => void;
  removeEventListener?: (t: string, fn: () => void) => void;
}

export interface AppBootstrapDeps {
  getState: () => AppState;
  render: () => void;
  getDesktopApi: () => HermesDesktopBridge | undefined;
  getGatewayClient: () => HermesGatewayClient | null;
  connect: () => void;
  hydrateRelayAccount?: () => Promise<void>;
  syncRelayAccount?: () => Promise<void> | void;
  restoreCacheToState: () => Promise<void>;
  refreshProfilesFromServer: () => Promise<void>;
  onWakeOrRetry?: (reason: string) => Promise<unknown> | void;
  onAppPause?: () => void;
  onNetworkOffline?: () => void;
  syncSystemWindow: () => Promise<void>;
  fontPreferences: FontPreferences;
  logBoot: (info: Record<string, unknown>) => void;
  logLayoutShift?: (info: Record<string, unknown>) => void;
}

export interface AppBootstrap {
  init(): Promise<void>;
  setupGlobalEventListeners(): () => void;
  restoreRailWidths(): { left: number; right: number };
  bindRailResizeEvents(): void;
  beginLeftRailResize(event: React.PointerEvent<HTMLDivElement>): void;
  resetLeftRailWidth(): void;
  isConversationDemoMode(): boolean;
  injectConversationDemo(): void;
}

export function createAppBootstrap(deps: AppBootstrapDeps): AppBootstrap {
  const {
    getState,
    render,
    getDesktopApi,
    getGatewayClient,
    connect,
    hydrateRelayAccount,
    syncRelayAccount,
    restoreCacheToState,
    refreshProfilesFromServer,
    onWakeOrRetry,
    onAppPause,
    onNetworkOffline,
    syncSystemWindow,
    fontPreferences,
    logBoot,
    logLayoutShift,
  } = deps;

  function setupGlobalEventListeners(): () => void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return () => {};
    }

    let wakeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    let lastMobileResumeWakeAt = -Infinity;
    const MOBILE_RESUME_COALESCE_MS = 1000;

    const invokeWake = (reason: string): void => {
      if (onWakeOrRetry) {
        void onWakeOrRetry(reason);
        return;
      }
      const state = getState();
      const gatewayClient = getGatewayClient();
      if (gatewayClient && !state.isStreaming) {
        void refreshProfilesFromServer();
      }
    };

    const triggerForegroundCheck = (reason: string, opts?: { immediate?: boolean }): void => {
      if (
        !opts?.immediate &&
        (reason === 'focus' || reason === 'visibility') &&
        Date.now() - lastMobileResumeWakeAt < MOBILE_RESUME_COALESCE_MS
      ) {
        return;
      }
      if (wakeDebounceTimer) {
        clearTimeout(wakeDebounceTimer);
        wakeDebounceTimer = null;
      }
      if (opts?.immediate) {
        if (reason === 'mobile-resume') {
          lastMobileResumeWakeAt = Date.now();
        }
        invokeWake(reason);
        return;
      }
      wakeDebounceTimer = setTimeout(() => {
        wakeDebounceTimer = null;
        invokeWake(reason);
      }, 250);
      wakeDebounceTimer.unref?.();
    };

    const syncPageHiddenAttr = (): void => {
      if (document.visibilityState === 'hidden') {
        document.documentElement.dataset.pageHidden = 'true';
      } else {
        delete document.documentElement.dataset.pageHidden;
      }
    };
    syncPageHiddenAttr();

    const onFocus = (): void => {
      triggerForegroundCheck('focus');
    };
    const onVisibilityChange = (): void => {
      document.documentElement.dataset.appHidden = String(document.visibilityState === 'hidden');
      syncPageHiddenAttr();
      if (document.visibilityState === 'visible') {
        triggerForegroundCheck('visibility');
      } else {
        lastMobileResumeWakeAt = -Infinity;
        onAppPause?.();
      }
    };
    const onPageShow = (event: PageTransitionEvent): void => {
      if (event.persisted) {
        triggerForegroundCheck('pageshow', { immediate: true });
      }
    };
    const onOnline = (): void => {
      triggerForegroundCheck('online', { immediate: true });
    };
    const onOffline = (): void => {
      onNetworkOffline?.();
    };
    const onMobileResume = (): void => {
      triggerForegroundCheck('mobile-resume', { immediate: true });
    };
    const onMobilePause = (): void => {
      lastMobileResumeWakeAt = -Infinity;
      onAppPause?.();
    };
    let lastMobileNetConnected: boolean | null = null;
    let lastMobileNetType: string | null = null;

    const onMobileNetworkChange = (event: Event): void => {
      const detail = (
        event as CustomEvent<{ connected?: boolean; connectionType?: string; previousType?: string }>
      ).detail;
      const connected = Boolean(detail?.connected);
      const nextType = detail?.connectionType || null;
      const prevType = detail?.previousType || null;
      if (!connected) {
        if (lastMobileNetConnected === false) return;
        lastMobileNetConnected = false;
        lastMobileNetType = nextType;
        onNetworkOffline?.();
        return;
      }
      const unchangedOnlineInterface =
        lastMobileNetConnected !== false &&
        nextType !== null &&
        (nextType === lastMobileNetType || nextType === prevType);
      lastMobileNetConnected = true;
      if (nextType !== null) lastMobileNetType = nextType;
      if (unchangedOnlineInterface) return;
      triggerForegroundCheck('mobile-network-change', { immediate: true });
    };

    const netConn =
      typeof navigator !== 'undefined'
        ? (navigator as { connection?: NetworkInformationLike }).connection
        : undefined;
    const hasNetInfoTelemetry = Boolean(
      netConn && ('type' in netConn || 'effectiveType' in netConn || 'rtt' in netConn || 'downlink' in netConn),
    );
    let lastNetConnType = netConn?.type;

    const onNetInfoChange = (): void => {
      if ((window as { hermesMobile?: unknown }).hermesMobile) return;
      if (hasNetInfoTelemetry) {
        const currentType = netConn?.type;
        if (currentType === lastNetConnType) return;
        lastNetConnType = currentType;
        if (currentType === 'none') return;
      }
      triggerForegroundCheck('netinfo-change', { immediate: true });
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('hermes-mobile-resume', onMobileResume);
    window.addEventListener('hermes-mobile-pause', onMobilePause);
    window.addEventListener('hermes-mobile-network-change', onMobileNetworkChange);

    netConn?.addEventListener?.('change', onNetInfoChange);

    const offPower = getDesktopApi()?.onPowerEvent?.((kind) => {
      if (kind === 'suspend') {
        onAppPause?.();
      } else {
        triggerForegroundCheck(`power-${kind}`, { immediate: true });
      }
    });

    return () => {
      if (wakeDebounceTimer) {
        clearTimeout(wakeDebounceTimer);
        wakeDebounceTimer = null;
      }
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('hermes-mobile-resume', onMobileResume);
      window.removeEventListener('hermes-mobile-pause', onMobilePause);
      window.removeEventListener('hermes-mobile-network-change', onMobileNetworkChange);
      netConn?.removeEventListener?.('change', onNetInfoChange);
      offPower?.();
    };
  }

  async function init(): Promise<void> {
    const state = getState();
    const desktopApi = getDesktopApi();

    logBoot({
      theme: state.theme,
      lang: state.lang,
      systemLocale: readSystemLocaleTag(),
      platform: typeof navigator !== 'undefined' ? navigator.platform : 'unknown',
      electron: typeof navigator !== 'undefined' ? navigator.userAgent.includes('Electron') : false,
    });

    installLayoutShiftDiagnostics(logLayoutShift);

    if (typeof document !== 'undefined') {
      mountFileTypeSprite();
      mountGlobalTooltip();
      mountAutoHideScrollbars();
      applyFontPreferences(fontPreferences);
      setLocale(toBcp47Locale(state.lang));
      desktopApi?.setSystemLocale?.(state.lang);
      warmUpHighlighting();
      document.documentElement.dataset.appHidden = String(document.visibilityState === 'hidden');
    }

    if (isConversationDemoMode()) {
      injectConversationDemo(state);
      render();
      return;
    }

    restoreRailWidths();

    if (desktopApi) {
      await syncSystemWindow();
      let hasExplicitRegistry = false;
      try {
        hasExplicitRegistry = typeof localStorage !== 'undefined' && localStorage.getItem(GATEWAY_REGISTRY_STORAGE_KEY) !== null;
      } catch {
        hasExplicitRegistry = false;
      }
      if (desktopApi?.getDefaultGatewayConfig && !hasExplicitRegistry) {
        try {
          const def = await desktopApi.getDefaultGatewayConfig();
          if (def) {
            const savedUrl = typeof localStorage !== 'undefined'
              ? (localStorage.getItem('hermes_flux_gateway_url') || localStorage.getItem('hermes_aura_gateway_url'))
              : null;
            if (def.url && !savedUrl) {
              state.gatewayUrl = def.url;
              if (typeof localStorage !== 'undefined' && loadGatewayConfigs().length === 0) {
                let hostName = 'Gateway';
                try { hostName = new URL(def.url).hostname || 'Gateway'; } catch { hostName = 'Gateway'; }
                const seeded = upsertGatewayConfig([], { id: DEFAULT_CACHE_GATEWAY_ID, name: hostName, url: def.url, enabled: true, routeKind: 'direct' });
                saveGatewayConfigs(seeded);
                state.activeGatewayId = DEFAULT_CACHE_GATEWAY_ID;
                state.gatewayCount = 1;
              }
            }
            const savedProfile = typeof localStorage !== 'undefined'
              ? (localStorage.getItem('hermes_flux_profile') || localStorage.getItem('hermes_aura_profile'))
              : null;
            if (def.profile && !savedProfile) state.profileName = def.profile;
          }
        } catch (e) {
          console.warn('[Desktop PAL] Default config sync note:', e);
        }
      }
    }

    const [hydratedPassword] = await Promise.all([
      hydrateSingleGatewaySecret({
        gatewayUrl: state.gatewayUrl,
        username: state.username,
        gatewayId: state.activeGatewayId,
        initialPassword: state.password,
        storage: typeof localStorage !== 'undefined' ? localStorage : null,
        secretBridge: desktopApi,
      }),
      hydrateRelayAccount?.(),
    ]);
    state.password = hydratedPassword;

    await restoreCacheToState();
    connect();
    void syncRelayAccount?.();

    setupGlobalEventListeners();
  }

  return {
    init,
    setupGlobalEventListeners,
    restoreRailWidths,
    bindRailResizeEvents,
    beginLeftRailResize,
    resetLeftRailWidth,
    isConversationDemoMode,
    injectConversationDemo: () => injectConversationDemo(getState()),
  };
}
