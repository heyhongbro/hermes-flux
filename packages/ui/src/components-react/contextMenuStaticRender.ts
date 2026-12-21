/**
 * 右键菜单静态渲染辅助（仅供服务端/测试使用）。
 *
 * 【约束与规则 (Rules)】
 *   本模块禁止被 renderer 入口导入；它只允许出现在测试与静态验收路径，避免把 `react-dom/server` 拖进浏览器产物。
 */
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContextMenu, type ContextMenuProps } from './ContextMenu.js';

export function renderContextMenuHtml(ctx?: ContextMenuProps): string {
  if (!ctx) return '';
  return renderToStaticMarkup(React.createElement(ContextMenu, { menu: ctx }));
}
