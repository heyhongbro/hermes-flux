import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { InputDock } from './InputDock.js';
import type { InputDockProps } from './inputDockModel.js';

export interface InputDockMountHandle {
  update(): void;
  unmount(): void;
}

/**
 * 桌面输入舱持久 React Root 挂载器（仅挂载 `#react-input-dock-host` 内部，
 * 保护 textarea DOM 与 IME 选区在快照变更时不被 outerHTML 销毁）。
 */
export function mountInputDock(
  host: HTMLElement,
  getSnapshot: () => InputDockProps | null,
  createRootForHost: (element: HTMLElement) => { render(value: React.ReactElement | null): void; unmount(): void } = createRoot,
): InputDockMountHandle {
  if (!host || !host.isConnected) {
    throw new Error('InputDock host must be connected before mounting');
  }
  const root = createRootForHost(host);
  const renderSnapshot = (): React.ReactElement | null => {
    const snap = getSnapshot();
    return snap ? <InputDock {...snap} /> : null;
  };
  root.render(renderSnapshot());
  return {
    update: () => root.render(renderSnapshot()),
    unmount: () => root.unmount(),
  };
}
