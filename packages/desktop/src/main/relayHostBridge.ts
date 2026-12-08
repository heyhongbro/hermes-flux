import {
  isRelaySyntheticUrl,
  RelayTunnelManager,
  type RelayClientSessionConfig,
  type RelayTunnelClient,
} from '@hermes-flux/core';

export interface DesktopRelayHostBridge {
  readonly manager: RelayTunnelManager;
  readonly fetchImpl: typeof fetch;
  registerSession(config: RelayClientSessionConfig): RelayTunnelClient;
  isRelayUrl(rawUrl?: string): boolean;
  disposeAll(): void;
}

/**
 * Electron 主进程 Relay 托管桥：
 * 拦截 `https://<instanceId>.relay.hermes.internal/*` 虚拟 Origin 请求并转入纯 TS E2EE 隧道，
 * 直连/局域网 URL 零改动透传原生 `fetch`。
 */
export function createDesktopRelayHostBridge(
  fallbackFetch: typeof fetch = (input, init) => globalThis.fetch(input, init),
): DesktopRelayHostBridge {
  const manager = new RelayTunnelManager();
  const fetchImpl = manager.createFetchAdapter(fallbackFetch);
  return {
    manager,
    fetchImpl,
    registerSession: (config) => manager.registerSession(config),
    isRelayUrl: (rawUrl) => isRelaySyntheticUrl(rawUrl),
    disposeAll: () => manager.disposeAll(),
  };
}
