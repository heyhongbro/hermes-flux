import {
  isRelaySyntheticUrl,
  RelayTunnelManager,
  type IRpcSocket,
  type RelayClientSessionConfig,
  type RelayTunnelClient,
} from '@hermes-flux/core';

export interface MobileDeepLinkResult {
  readonly code: string;
  readonly state: string;
  readonly source: 'custom_scheme' | 'universal_link';
}

export interface MobileRelayBridge {
  readonly manager: RelayTunnelManager;
  readonly fetchImpl: typeof fetch;
  registerSession(config: RelayClientSessionConfig): RelayTunnelClient;
  openRpcSocket(wsUrl: string): IRpcSocket;
  isRelayUrl(rawUrl?: string): boolean;
  handleAppResume(): Promise<void>;
  disposeAll(): void;
}

export function parseDeepLinkCallback(rawUrl: string): MobileDeepLinkResult | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    const code = u.searchParams.get('code')?.trim() || '';
    const state = u.searchParams.get('state')?.trim() || '';
    if (!code) return null;
    if (u.protocol === 'hermesflux:' && u.hostname === 'auth' && u.pathname.startsWith('/callback')) {
      return { code, state, source: 'custom_scheme' };
    }
    if (
      u.protocol === 'https:' &&
      (u.hostname.toLowerCase() === 'cloud.hermesflux.com' ||
        u.hostname.toLowerCase() === 'accounts.hermesflux.com') &&
      u.pathname.startsWith('/app-callback')
    ) {
      return { code, state, source: 'universal_link' };
    }
    return null;
  // gate-degrade: 非法或非回调 Deep Link URL 安全忽略
  } catch {
    return null;
  }
}

export function createMobileRelayBridge(opts?: {
  fallbackFetch?: typeof fetch;
  onResumeReconnect?: () => Promise<void> | void;
}): MobileRelayBridge {
  const manager = new RelayTunnelManager();
  const fallback: typeof fetch =
    opts?.fallbackFetch ?? ((input, init) => globalThis.fetch(input, init));
  const fetchImpl = manager.createFetchAdapter(fallback);

  return {
    manager,
    fetchImpl,
    registerSession: (config) => manager.registerSession(config),
    openRpcSocket: (wsUrl) => manager.openRpcSocketForUrl(wsUrl),
    isRelayUrl: (rawUrl) => isRelaySyntheticUrl(rawUrl),
    async handleAppResume(): Promise<void> {
      await opts?.onResumeReconnect?.();
    },
    disposeAll: () => manager.disposeAll(),
  };
}
