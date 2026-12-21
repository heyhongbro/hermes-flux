/**
 * 中间对话舱静态渲染辅助（仅供服务端/测试与 CDP Harness 使用）。
 *
 * 【约束与规则 (Rules)】
 *   本模块禁止被 renderer 入口导入；它只允许出现在测试与静态验收路径，避免把 `react-dom/server` 拖进浏览器产物。
 */
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  ContextGaugeUsage,
  MiddlePodProps,
  SideAgentCapsuleView,
} from '../../lib/middlePodHelpers.js';
import { ContextGauge } from './ContextGauge.js';
import { SideAgentCapsule } from './SideAgentCapsule.js';
import { ConversationCanvas } from './ConversationCanvas.js';
import { MiddlePod } from './MiddlePod.js';

export function renderContextGaugeHtml(usage?: ContextGaugeUsage): string {
  return renderToStaticMarkup(React.createElement(ContextGauge, { usage }));
}

export function renderSideAgentCapsuleHtml(capsule: SideAgentCapsuleView): string {
  return renderToStaticMarkup(React.createElement(SideAgentCapsule, { capsule }));
}

export function renderConversationCanvasHtml(props: MiddlePodProps): string {
  return renderToStaticMarkup(React.createElement(ConversationCanvas, props));
}

export function renderMiddlePodHtml(props: MiddlePodProps): string {
  return renderToStaticMarkup(React.createElement(MiddlePod, props));
}
