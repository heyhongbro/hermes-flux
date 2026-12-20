import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusIndicator, type StatusBarProps } from '../../components-react/StatusBar.js';

/** Standalone 22px embed. The app shell places the same indicator in its own layout. */
export function renderStatusBar(props: Omit<StatusBarProps, 'onClickStatus'> & {
  onClickStatus?: () => void;
  onOpenSettings?: () => void;
}): string {
  const indicator = renderToStaticMarkup(createElement(StatusIndicator, props));
  return `<footer class="flux-status-bar" id="app-status-bar" style="height: 22px; min-height: 22px;">${indicator}</footer>`;
}
