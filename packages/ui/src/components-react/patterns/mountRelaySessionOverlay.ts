import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  RelaySessionStatusBar,
  type RelaySessionStatusBarProps,
} from './RelaySessionStatusBar.js';
import {
  RelayClientLimitModal,
  type RelayClientLimitModalProps,
} from './RelayClientLimitModal.js';

export interface RelayOverlayMountHandle {
  update(): void;
  unmount(): void;
}

type CreateRootLike = (container: Element | DocumentFragment) => Pick<Root, 'render' | 'unmount'>;

export function mountRelaySessionStatusBar(
  host: HTMLElement,
  getProps: () => RelaySessionStatusBarProps,
  createRootFn: CreateRootLike = createRoot,
): RelayOverlayMountHandle {
  if (!host || !host.isConnected) {
    throw new Error('Relay session status bar host must be connected before mounting');
  }
  const root = createRootFn(host);
  const renderCurrent = (): void => {
    root.render(React.createElement(RelaySessionStatusBar, getProps()));
  };
  renderCurrent();
  return {
    update: renderCurrent,
    unmount: () => {
      root.unmount();
    },
  };
}

export function mountRelayClientLimitModal(
  host: HTMLElement,
  getProps: () => RelayClientLimitModalProps,
  createRootFn: CreateRootLike = createRoot,
): RelayOverlayMountHandle {
  if (!host || !host.isConnected) {
    throw new Error('Relay client limit modal host must be connected before mounting');
  }
  const root = createRootFn(host);
  const renderCurrent = (): void => {
    root.render(React.createElement(RelayClientLimitModal, getProps()));
  };
  renderCurrent();
  return {
    update: renderCurrent,
    unmount: () => {
      root.unmount();
    },
  };
}
