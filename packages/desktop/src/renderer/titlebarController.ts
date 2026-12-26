/**
 * Hermes Flux D17 顶栏状态与窗口按键控制器 (Titlebar Controller)
 *
 * 【设计意图 (Why)】
 * 统一管理工作台顶部标题栏的快照派生（TitlebarSnapshot）、窗口最小化、最大化、关闭，
 * 以及宿主操作系统平台（Windows / macOS / Linux / Web）与全屏最大化状态机。
 * 将散落在 index.ts 中的窗口生命周期事件和标题解析逻辑解耦，
 * 提供纯净的单向依赖注入接口，确保顶栏状态机可被脱离 DOM 的单元测试覆盖。
 *
 * 【防范的历史坑 (Pitfall)】
 * 1. 标题与头像解析必须根据当前 activeFocus（Bot 主工位 / 群聊研讨室 / 会话）做领域分流，防范标题跳动；
 * 2. 窗口最大化在某些平台上异步返回 boolean，在其它平台上可能需二次查询 isMaximized() 确认，需双重兜底；
 * 3. 移动端/小屏与 Web 姿态下平台推导应避免误将移动浏览器当作 Windows 桌面。
 * 4. 顶栏延迟数字与深浅色切换按钮已由用户裁决删除（2026-11-20）：主题唯一入口是设置中心
 *    （settingsDataService）与 Ctrl/Cmd+,，本控制器不再持有第二条换肤真值面。
 *
 * 【约束与规则 (Rules)】
 * - 严格单向依赖，禁止反向 import index.ts；
 * - 0 as any，保持全栈严格类型推导；
 * - 遵循三要素中文注释规范。
 */

import {
  resolveTitlebarTitle,
  resolveTitlebarAvatar,
  resolveTitlebarConnectionStatus,
  toUpdateLocale,
  type GatewayPluginUpdateSummary,
} from '@hermes-flux/core';
import {
  getTitlebarSnapshot as createTitlebarSnapshot,
  type AppUpdateSnapshot,
  type LeftRailSnapshot,
  type TitlebarSnapshot,
  type I18nKey,
} from '@hermes-flux/ui';
import { attachPluginUpdatesToTitlebarGateways } from './services/pluginUpdateSummaryHelper.js';
import type { AppState } from './state/appState.js';
import type { HermesDesktopBridge } from '../preload/index.js';

export interface TitlebarControllerDeps {
  getState: () => AppState;
  render: () => void;
  getDesktopApi: () => HermesDesktopBridge | undefined;
  t: (key: I18nKey) => string;
  getRunningSubagentCount?: () => number;
  getPluginUpdateSummary?: () => GatewayPluginUpdateSummary | undefined;
}

export interface TitlebarController {
  getTitlebarSnapshot(): TitlebarSnapshot;
  onMinimizeWindow(): void;
  onMaximizeWindow(): Promise<void>;
  onCloseWindow(): void;
  syncSystemWindow(): Promise<void>;
  detectInitialPlatform(): 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'web';
}

export function mergeLeftRailFooterSnapshot(
  rail: LeftRailSnapshot,
  tb: TitlebarSnapshot,
  appUpdate?: AppUpdateSnapshot,
): LeftRailSnapshot {
  return {
    ...rail,
    gatewayConnected: tb.gatewayConnected,
    connectionStatus: tb.connectionStatus,
    gateways: tb.gateways,
    appUpdate,
    pluginUpdateSummary: tb.pluginUpdateSummary,
  };
}

export function buildLeftRailFooterFingerprint(
  tb: TitlebarSnapshot,
  appUpdate?: AppUpdateSnapshot,
): string {
  const gws = tb.gateways?.map((g) => `${g.gatewayId}:${g.status}:${g.connected}:${g.pluginUpdateAvailable ? 1 : 0}`).join(',') ?? '';
  const upd = appUpdate ? `${appUpdate.status}:${appUpdate.latestVersion ?? ''}:${appUpdate.downloadPercent ?? ''}` : '';
  const pupd = tb.pluginUpdateSummary ? `${tb.pluginUpdateSummary.hasUpdates ? 1 : 0}:${tb.pluginUpdateSummary.updateAvailableCount}:${tb.pluginUpdateSummary.updatingCount}:${tb.pluginUpdateSummary.restartManualCount}:${tb.pluginUpdateSummary.primaryGatewayId ?? ''}` : '';
  return `${tb.gatewayConnected}:${tb.connectionStatus}:${tb.gateways?.length ?? 0}:${gws}|${upd}|${pupd}`;
}

export function detectInitialPlatform(desktopApi?: HermesDesktopBridge): 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'web' {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent.toLowerCase();
    if (/android/.test(ua)) return 'android';
    if (/iphone|ipad|ipod/.test(ua)) return 'ios';
    if (!desktopApi && typeof window !== 'undefined' && window.innerWidth <= 768) {
      return /macintosh|mac os x/.test(ua) ? 'ios' : 'android';
    }
    if (/macintosh|mac os x/.test(ua)) return 'macos';
    if (/linux/.test(ua)) return 'linux';
    if (/windows/.test(ua)) return 'windows';
  }
  return desktopApi ? 'windows' : 'web';
}

export function createTitlebarController(deps: TitlebarControllerDeps): TitlebarController {
  const { getState, render, getDesktopApi, t } = deps;

  function getTitlebarSnapshot(): TitlebarSnapshot {
    const state = getState();
    const health = state.gatewayHealthSummary;
    const pluginUpdateSummary = deps.getPluginUpdateSummary?.();
    const resolvedConnected = health ? health.onlineCount > 0 : state.gatewayConnected;
    const resolvedStatus = health
      ? health.aggregateStatus
      : resolveTitlebarConnectionStatus(state.connectionPhase, state.gatewayConnected);
    const rawGateways = health
      ? health.slots.map((slot) => ({
          gatewayId: slot.gatewayId,
          name: slot.name,
          shortLabel: slot.shortLabel,
          status: slot.status,
          connected: slot.connected,
          latencyMs: slot.latencyMs,
          routeKind: slot.routeKind,
          reconnectAttempt: slot.reconnectAttempt,
          authError: slot.authError,
          reason: slot.reason,
        }))
      : undefined;
    const gateways = attachPluginUpdatesToTitlebarGateways(rawGateways, pluginUpdateSummary);
    return createTitlebarSnapshot({
      platform: state.platform,
      title: resolveTitlebarTitle({
        activeFocus: state.activeFocus,
        profiles: state.profiles,
        groupRooms: state.groupRooms,
        sessions: state.sessions,
        activeSessionId: state.activeSessionId,
        defaultTitle: t('titlebar.defaultTitle'),
        notConnectedTitle: state.connectionPhase === 'disabled' ? t('conn.allDisabled') : t('titlebar.notConnected'),
        defaultRoomName: t('group.defaultRoomName'),
        isConnected: resolvedConnected,
        profileName: state.profileName,
      }),
      isMaximized: state.isMaximized,
      gatewayConnected: resolvedConnected,
      connectionStatus: resolvedStatus,
      ...(gateways ? { gateways } : {}),
      ...(pluginUpdateSummary ? { pluginUpdateSummary } : {}),
      leftRailCollapsed: state.leftRailCollapsed,
      inspectorCollapsed: state.inspectorCollapsed,
      rightPodMode: state.rightPodMode?.kind ?? (state.inspectorCollapsed ? 'closed' : 'files'),
      runningSubagentCount: deps.getRunningSubagentCount?.() ?? 0,
      activeAvatar: resolveTitlebarAvatar({
        activeFocus: state.activeFocus,
        profiles: state.profiles,
        groupRooms: state.groupRooms,
        profileName: state.profileName,
        activeSessionId: state.activeSessionId,
        sessions: state.sessions,
        gatewayId: state.activeFocus?.gatewayId || state.activeGatewayId,
      }),
    });
  }

  function onMinimizeWindow(): void {
    const desktopApi = getDesktopApi();
    desktopApi?.minimize();
  }

  async function onMaximizeWindow(): Promise<void> {
    const desktopApi = getDesktopApi();
    if (!desktopApi) return;
    const result = await desktopApi.maximize();
    const state = getState();
    state.isMaximized = typeof result === 'boolean' ? result : await desktopApi.isMaximized();
    render();
  }

  function onCloseWindow(): void {
    const desktopApi = getDesktopApi();
    desktopApi?.close();
  }

  async function syncSystemWindow(): Promise<void> {
    const desktopApi = getDesktopApi();
    if (!desktopApi) return;
    try {
      const sys = await desktopApi.getSystemInfo();
      const state = getState();
      state.platform = sys.platform || 'windows';
      state.appVersion = typeof sys.appVersion === 'string' ? sys.appVersion : undefined;
      state.isMaximized = await desktopApi.isMaximized();
      state.isFullScreen = (await desktopApi.isFullScreen?.()) ?? false;

      desktopApi.onWindowStateChange((ws) => {
        state.isMaximized = ws.isMaximized;
        if (typeof ws.isFullScreen === 'boolean') {
          state.isFullScreen = ws.isFullScreen;
        }
        render();
      });

      const initialUpdate = await desktopApi.getUpdateState?.();
      if (initialUpdate && typeof initialUpdate === 'object') {
        state.appUpdate = initialUpdate as AppUpdateSnapshot;
      }
      desktopApi.onUpdateStateChange?.((next) => {
        if (next && typeof next === 'object') {
          state.appUpdate = next as AppUpdateSnapshot;
          render();
        }
      });
      void desktopApi.checkForUpdates?.({ locale: toUpdateLocale(state.lang) });
    } catch (e) {
      console.warn('[Desktop PAL] Sync note:', e);
    }
  }

  return {
    getTitlebarSnapshot,
    onMinimizeWindow,
    onMaximizeWindow,
    onCloseWindow,
    syncSystemWindow,
    detectInitialPlatform: () => detectInitialPlatform(getDesktopApi()),
  };
}
