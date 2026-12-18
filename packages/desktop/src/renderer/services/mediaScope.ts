/**
 * 渲染层媒体与文件预览来源作用域共享解析器 (packages/desktop/src/renderer/services/mediaScope.ts)
 *
 * 【设计意图 (Why)】
 *   统一在 `fileViewerService`、`previewAssetCoordinator` 与 `mediaResolver` 之间共享
 *   `resolveScopedMediaProfile` 与 `buildOpenFileTabKey`，确保：
 *   1. 当显式 `scope` 对象传入时直接消费 `scope.profile`，绝不回读已切换的 `state.activeFocus`；
 *   2. 多网关同路径文件通过 `${gatewayId}::${path}` 复合键隔离。
 */

import type { AppState } from '../state/appState.js';

export interface MediaScopeContext {
  gatewayId?: string;
  gatewayUrl?: string;
  profile?: string;
  sessionId?: string;
  signal?: AbortSignal;
}

export interface OpenFileOrigin {
  gatewayId: string;
  gatewayUrl: string;
  profile: string;
  sessionId?: string;
}

export function buildOpenFileTabKey(gatewayId: string | undefined, filePath: string): string {
  return `${gatewayId ?? ''}::${filePath}`;
}

/**
 * 解析当前或指定作用域下的有效 Bot Profile。
 *
 * 规则：若第二个参数为显式 `scope` 对象，则严格以 `scope` 为真值源（禁止回读 `state.activeFocus`）。
 */
export function resolveScopedMediaProfile(
  state: AppState,
  scopeOrGatewayId?: string | MediaScopeContext,
): string | undefined {
  if (typeof scopeOrGatewayId === 'object' && scopeOrGatewayId !== null) {
    if (scopeOrGatewayId.profile !== undefined) {
      const explicit = scopeOrGatewayId.profile.trim();
      return explicit || undefined;
    }
    const targetGatewayId = scopeOrGatewayId.gatewayId || undefined;
    const targetSessionId = scopeOrGatewayId.sessionId ?? state.activeSessionId;
    const matchedSession =
      targetSessionId && Array.isArray(state.sessions)
        ? state.sessions.find(
            (s) => s.id === targetSessionId && (!targetGatewayId || !s.gatewayId || s.gatewayId === targetGatewayId),
          )
        : undefined;
    if (matchedSession?.botName) {
      return matchedSession.botName;
    }
    const rawProfile = (state.profileName || '').trim();
    if (!rawProfile || rawProfile === 'default') {
      return rawProfile || undefined;
    }
    if (
      Array.isArray(state.profiles) &&
      state.profiles.length > 0 &&
      targetGatewayId &&
      (state.gatewayCount ?? 1) > 1
    ) {
      const scopedProfiles = state.profiles.filter((p) => !p.gatewayId || p.gatewayId === targetGatewayId);
      const validOnTarget = scopedProfiles.some((p) => p.name.trim().toLowerCase() === rawProfile.toLowerCase());
      if (!validOnTarget) {
        return undefined;
      }
    }
    return rawProfile;
  }

  const targetGatewayId = scopeOrGatewayId;
  if (state.activeFocus?.type === 'bot' && state.activeFocus.botName) {
    return state.activeFocus.botName;
  }
  if (state.activeFocus?.type === 'group') {
    return undefined;
  }
  const activeSession = Array.isArray(state.sessions)
    ? state.sessions.find(
        (s) => s.id === state.activeSessionId && (!targetGatewayId || !s.gatewayId || s.gatewayId === targetGatewayId),
      )
    : undefined;
  if (activeSession?.botName) {
    return activeSession.botName;
  }
  const rawProfile = (state.profileName || '').trim();
  if (!rawProfile || rawProfile === 'default') {
    return rawProfile || undefined;
  }
  if (
    Array.isArray(state.profiles) &&
    state.profiles.length > 0 &&
    targetGatewayId &&
    (state.gatewayCount ?? 1) > 1
  ) {
    const scopedProfiles = state.profiles.filter((p) => !p.gatewayId || p.gatewayId === targetGatewayId);
    const validOnTarget = scopedProfiles.some((p) => p.name.trim().toLowerCase() === rawProfile.toLowerCase());
    if (!validOnTarget) {
      return undefined;
    }
  }
  return rawProfile;
}
