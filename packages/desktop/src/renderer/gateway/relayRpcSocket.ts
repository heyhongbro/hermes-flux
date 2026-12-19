import {
  createBrowserRpcSocket,
  isRelaySyntheticUrl,
  RPC_SOCKET_READY_STATE,
  type IRpcSocket,
  type RpcSocketCloseEvent,
  type RpcSocketEventInput,
  type RpcSocketFactory,
  type RpcSocketMessageEvent,
} from '@hermes-flux/core';
import type { HermesDesktopBridge } from '../../preload/index.js';
import type { RelayRpcEventPayload } from '../../main/relayAccountService.js';

export function createDesktopRelaySocketFactory(
  getDesktopApi: () => HermesDesktopBridge | undefined,
): RpcSocketFactory {
  return (url: string): IRpcSocket => {
    if (!isRelaySyntheticUrl(url)) {
      return createBrowserRpcSocket(url);
    }

    const desktopApi = getDesktopApi();
    if (
      !desktopApi?.relayRpcOpen ||
      !desktopApi?.relayRpcSend ||
      !desktopApi?.relayRpcClose ||
      !desktopApi?.onRelayRpcEvent
    ) {
      throw new Error('Desktop Relay RPC bridge is unavailable');
    }

    let readyState: number = RPC_SOCKET_READY_STATE.CONNECTING;
    let socketId: number | null = null;
    let closedEarly = false;
    const pendingSends: string[] = [];
    const pendingEvents: RelayRpcEventPayload[] = [];
    let unsubscribe: (() => void) | null = null;

    const dispatchEvent = (ev: RelayRpcEventPayload): void => {
      if (ev.kind === 'open') {
        readyState = RPC_SOCKET_READY_STATE.OPEN;
        while (pendingSends.length > 0) {
          const item = pendingSends.shift();
          if (item !== undefined && socketId !== null) {
            void desktopApi.relayRpcSend?.(socketId, item);
          }
        }
        sock.onopen?.(undefined as RpcSocketEventInput);
        return;
      }
      if (ev.kind === 'message') {
        sock.onmessage?.({ data: ev.data ?? '' } as RpcSocketMessageEvent & RpcSocketEventInput);
        return;
      }
      if (ev.kind === 'error') {
        sock.onerror?.(undefined as RpcSocketEventInput);
        return;
      }
      if (ev.kind === 'close') {
        readyState = RPC_SOCKET_READY_STATE.CLOSED;
        unsubscribe?.();
        unsubscribe = null;
        const closePayload =
          ev.code !== undefined || ev.reason
            ? { ...(ev.code !== undefined ? { code: ev.code } : {}), ...(ev.reason ? { reason: ev.reason } : {}) }
            : undefined;
        sock.onclose?.((closePayload ?? {}) as RpcSocketCloseEvent & RpcSocketEventInput);
      }
    };

    const sock: IRpcSocket = {
      get readyState(): number {
        return readyState;
      },
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(data: string): void {
        if (readyState !== RPC_SOCKET_READY_STATE.OPEN || socketId === null) {
          if (readyState === RPC_SOCKET_READY_STATE.CONNECTING) {
            pendingSends.push(data);
          }
          return;
        }
        void desktopApi.relayRpcSend?.(socketId, data);
      },
      close(code?: number, reason?: string): void {
        if (readyState === RPC_SOCKET_READY_STATE.CLOSED) return;
        readyState = RPC_SOCKET_READY_STATE.CLOSING;
        if (socketId !== null) {
          void desktopApi.relayRpcClose?.(socketId, code, reason);
        } else {
          closedEarly = true;
        }
        readyState = RPC_SOCKET_READY_STATE.CLOSED;
        unsubscribe?.();
        unsubscribe = null;
      },
    };

    unsubscribe = desktopApi.onRelayRpcEvent((ev) => {
      if (socketId === null) {
        if (pendingEvents.length < 64) {
          pendingEvents.push(ev);
        }
        return;
      }
      if (ev.socketId !== socketId) return;
      dispatchEvent(ev);
    });

    void desktopApi
      .relayRpcOpen(url)
      .then((id) => {
        if (closedEarly || readyState === RPC_SOCKET_READY_STATE.CLOSED) {
          void desktopApi.relayRpcClose?.(id, 1000, 'closed_before_open');
          return;
        }
        socketId = id;
        while (pendingEvents.length > 0) {
          const queued = pendingEvents.shift();
          if (queued && queued.socketId === id) {
            dispatchEvent(queued);
          }
        }
      })
      .catch((err: unknown) => {
        readyState = RPC_SOCKET_READY_STATE.CLOSED;
        unsubscribe?.();
        unsubscribe = null;
        const reason = err instanceof Error ? err.message : String(err ?? '');
        sock.onerror?.((reason ? { message: reason } : undefined) as RpcSocketEventInput);
        sock.onclose?.((reason ? { code: 1006, reason } : undefined) as RpcSocketEventInput);
      });

    return sock;
  };
}
