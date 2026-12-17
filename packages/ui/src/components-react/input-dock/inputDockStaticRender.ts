/**
 * 输入舱静态 HTML 渲染桥（仅供测试、SSR、及 Controller 局部兼容路径使用，禁止被浏览器主入口静态依赖）。
 */
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DockAttachmentTray,
  DockComposerBadges,
  DockMentionPopper,
  DockModelPickerTree,
  DockModelSourceRail,
  DockNoticeBar,
  DockQueueTray,
  DockRollbackNoticeBar,
  DockSlashPopper,
  InputDock,
} from './InputDock.js';
import type {
  ComposerBadgeItem,
  InputAttachmentItem,
  InputDockProps,
  InputQueuedItem,
  MentionReferenceOption,
  RollbackBannerView,
  SlashCommandOption,
} from './inputDockModel.js';

export function renderRollbackNoticeBar(banner?: RollbackBannerView | null): string {
  return renderToStaticMarkup(React.createElement(DockRollbackNoticeBar, { banner }));
}

export function renderDockNoticeBar(notice?: string): string {
  return renderToStaticMarkup(React.createElement(DockNoticeBar, { notice }));
}

export function renderQueueTray(queued?: InputQueuedItem[]): string {
  return renderToStaticMarkup(React.createElement(DockQueueTray, { queued }));
}

export function renderAttachmentTray(attachments?: InputAttachmentItem[]): string {
  return renderToStaticMarkup(React.createElement(DockAttachmentTray, { attachments }));
}

export function renderComposerBadges(badges?: ComposerBadgeItem[]): string {
  return renderToStaticMarkup(React.createElement(DockComposerBadges, { badges }));
}

export function renderSlashPopper(items?: SlashCommandOption[], open = false): string {
  return renderToStaticMarkup(React.createElement(DockSlashPopper, { items, open }));
}

export function renderMentionPopper(items?: MentionReferenceOption[], open = false): string {
  return renderToStaticMarkup(React.createElement(DockMentionPopper, { items, open }));
}

export function renderModelSourceRail(props: InputDockProps): string {
  return renderToStaticMarkup(React.createElement(DockModelSourceRail, { props }));
}

export function renderModelPickerTree(props: InputDockProps): string {
  return renderToStaticMarkup(React.createElement(DockModelPickerTree, { props }));
}

export function renderModelPickerMenu(props: InputDockProps): string {
  return renderModelPickerTree(props);
}

export function renderInputDock(props: InputDockProps): string {
  return renderToStaticMarkup(React.createElement(InputDock, props));
}
