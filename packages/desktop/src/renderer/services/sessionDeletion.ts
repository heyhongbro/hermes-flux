import { normalizeOrgProfileName, SessionLifecycleService, type HermesGatewayClient } from '@hermes-flux/core';
import type { SessionOperationDeps } from './sessionOperationService.js';

type State = ReturnType<SessionOperationDeps['getState']>;

export function isFocusedSession(state: State, id: string, gatewayId?: string, profile?: string): boolean {
  const activeGw = state.activeFocus?.gatewayId || state.activeGatewayId;
  return state.activeSessionId === id && (!gatewayId || !activeGw || gatewayId === activeGw) &&
    (!profile || normalizeOrgProfileName(profile) === normalizeOrgProfileName(state.profileName));
}

export function deleteRemoteSession(
  deps: SessionOperationDeps,
  rpc: HermesGatewayClient,
  id: string,
  gatewayId: string | undefined,
  profile: string | undefined,
  sharedId: boolean,
) {
  const state = deps.getState();
  const activeGw = state.activeFocus?.gatewayId || state.activeGatewayId;
  const sameGateway = !gatewayId || !activeGw || gatewayId === activeGw;
  const target = profile ? { profile } : [
    sameGateway ? state.profileName : '', 'default',
    ...state.profiles.filter(p => !gatewayId || !p.gatewayId || p.gatewayId === gatewayId).map(p => p.name),
  ];
  const slotProxy = gatewayId ? deps.getSessionRestProxy?.(gatewayId) : undefined;
  const primaryUrl = deps.getEffectiveUrl(state.gatewayUrl);
  const targetUrl = deps.getGatewayUrlForGateway?.(gatewayId) || primaryUrl;
  const usePrimary = !slotProxy && !(gatewayId && deps.getSessionRestProxy) &&
    targetUrl.replace(/\/+$/, '').toLowerCase() === primaryUrl.replace(/\/+$/, '').toLowerCase();

  // 句柄按网关和存储 ID 索引。同网关重号时，只有当前焦点能确定 live 句柄的归属。
  const registry = deps.getSessionHandleRegistryForGateway?.(gatewayId) ?? (sameGateway ? deps.sessionHandleRegistry : undefined);
  const focused = isFocusedSession(state, id, gatewayId, profile);
  const liveSessionId = (focused && state.activeLiveSessionId) ||
    (!sharedId ? registry?.getRegisteredLiveId?.(id) : undefined) || undefined;
  const lifecycle = new SessionLifecycleService({
    rpc,
    platformBridge: usePrimary ? deps.getDesktopApi?.() : undefined,
    restFallback: slotProxy ? (path, opts) => slotProxy({ path, method: opts?.method }) : undefined,
    baseUrl: () => targetUrl,
    ticket: () => deps.getTicketForGateway?.(gatewayId) ?? (deps.getCurrentTicket() ?? ''),
    onLiveClosed: liveId => {
      if (registry?.getRegisteredLiveId?.(id) === liveId) registry.unregister(id);
      const current = deps.getState();
      if (current.activeLiveSessionId === liveId && isFocusedSession(current, id, gatewayId, profile)) {
        current.activeLiveSessionId = '';
      }
    },
  });
  return lifecycle.deleteSession(id, target, { liveSessionId });
}
