import {
  mountRelayClientLimitModal,
  mountRelaySessionStatusBar,
  type RelayOverlayMountHandle,
} from '@hermes-flux/ui';
import type { RelaySessionLimitController } from './relaySessionLimitController.js';

export type RelaySessionOverlaySource = Pick<
  RelaySessionLimitController,
  'isStatusBarActive' | 'getStatusBarProps' | 'getModalProps'
>;

export interface RelaySessionOverlaySync {
  sync(): void;
  dispose(): void;
}

export interface RelaySessionOverlaySyncDeps {
  readonly mountBar?: typeof mountRelaySessionStatusBar;
  readonly mountModal?: typeof mountRelayClientLimitModal;
}

/**
 * Mounts and updates the Desktop Cloud Relay status bar and limit modal React islands
 * without pushing `renderCoordinator.ts` past the 1500-line module ceiling.
 */
export function createRelaySessionOverlaySync(
  getController: () => RelaySessionOverlaySource | undefined,
  deps?: RelaySessionOverlaySyncDeps,
): RelaySessionOverlaySync {
  const mountBarFn = deps?.mountBar ?? mountRelaySessionStatusBar;
  const mountModalFn = deps?.mountModal ?? mountRelayClientLimitModal;
  let relayBarHandle: RelayOverlayMountHandle | null = null;
  let relayBarHost: HTMLElement | null = null;
  let lastRelayBarKey = '';
  let relayModalHandle: RelayOverlayMountHandle | null = null;
  let relayModalHost: HTMLElement | null = null;
  let lastRelayModalKey = '';

  function disposeBar(): void {
    if (relayBarHandle) {
      relayBarHandle.unmount();
      relayBarHandle = null;
    }
    relayBarHost = null;
    lastRelayBarKey = '';
  }

  function disposeModal(): void {
    if (relayModalHandle) {
      relayModalHandle.unmount();
      relayModalHandle = null;
    }
    relayModalHost = null;
    lastRelayModalKey = '';
  }

  function sync(): void {
    const ctrl = getController();
    if (!ctrl || typeof document === 'undefined') return;

    const barProps = ctrl.getStatusBarProps('desktop');
    if (barProps.mode === 'hidden') {
      disposeBar();
      document.getElementById('react-conv-relay-bar-host')?.remove();
    } else {
      let host = document.getElementById('react-conv-relay-bar-host');
      const middlePod = document.querySelector?.('.flux-middle-pod') ?? null;
      if (!host && middlePod && typeof document.createElement === 'function') {
        host = document.createElement('div');
        host.id = 'react-conv-relay-bar-host';
        host.dataset.fluxIsland = 'true';
        if (host.style) {
          host.style.position = 'relative';
          host.style.zIndex = '35';
        }
        const stream = middlePod.querySelector?.('#conversation-stream') ?? null;
        if (stream && typeof middlePod.insertBefore === 'function') {
          middlePod.insertBefore(host, stream);
        } else if (typeof middlePod.appendChild === 'function') {
          middlePod.appendChild(host);
        }
      }
      if (host && host.isConnected && (host as { nodeType?: unknown }).nodeType === 1) {
        const barKey = `${barProps.mode}|${barProps.gatewayName ?? ''}|${barProps.current ?? 0}|${barProps.limit ?? 0}|${barProps.canSwitchDirect ? 1 : 0}|${barProps.connectedVia ?? ''}|${barProps.disconnectedDeviceLabel ?? ''}`;
        if (!relayBarHandle || relayBarHost !== host) {
          if (relayBarHandle) relayBarHandle.unmount();
          relayBarHost = host;
          lastRelayBarKey = barKey;
          relayBarHandle = mountBarFn(host, () => ctrl.getStatusBarProps('desktop'));
        } else if (lastRelayBarKey !== barKey) {
          lastRelayBarKey = barKey;
          relayBarHandle.update();
        }
      }
    }

    const modalProps = ctrl.getModalProps(false);
    if (!modalProps.open) {
      disposeModal();
      document.getElementById('react-relay-limit-modal-host')?.remove();
      return;
    }
    let mHost = document.getElementById('react-relay-limit-modal-host');
    if (
      !mHost &&
      document.body &&
      typeof document.createElement === 'function' &&
      typeof document.body.appendChild === 'function'
    ) {
      mHost = document.createElement('div');
      mHost.id = 'react-relay-limit-modal-host';
      mHost.dataset.fluxIsland = 'true';
      document.body.appendChild(mHost);
    }
    if (mHost && mHost.isConnected && (mHost as { nodeType?: unknown }).nodeType === 1) {
      const mKey = `${modalProps.open ? 1 : 0}|${modalProps.current}|${modalProps.limit}|${modalProps.canSwitchDirect ? 1 : 0}|${modalProps.busyDeviceId ?? ''}|${modalProps.busyPhase ?? ''}|${modalProps.error?.kind ?? ''}|${modalProps.error?.message ?? ''}|${modalProps.cooldownRemainingSec ?? 0}|${modalProps.sessions.map((s) => `${s.deviceId}:${s.lastSeenMs ?? 0}`).join(',')}`;
      if (!relayModalHandle || relayModalHost !== mHost) {
        if (relayModalHandle) relayModalHandle.unmount();
        relayModalHost = mHost;
        lastRelayModalKey = mKey;
        relayModalHandle = mountModalFn(mHost, () => ctrl.getModalProps(false));
      } else if (lastRelayModalKey !== mKey) {
        lastRelayModalKey = mKey;
        relayModalHandle.update();
      }
    }
  }

  return {
    sync,
    dispose: () => {
      disposeBar();
      disposeModal();
      if (typeof document !== 'undefined') {
        document.getElementById('react-conv-relay-bar-host')?.remove();
        document.getElementById('react-relay-limit-modal-host')?.remove();
      }
    },
  };
}
