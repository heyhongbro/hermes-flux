/**
 * React 对话区挂载桥
 *
 * 设计意图(Why)：
 *   与左轨同构：宿主只挂一次 createRoot，之后只推 props；宿主节点绝不被 innerHTML/outerHTML 覆写。
 *
 * 防范的历史坑(Pitfall)：
 *   模板时代每帧替换宿主 outerHTML，导致滚动位置、折叠状态与输入焦点被重建。
 *
 * 约束与规则(Rules)：
 *   1. 挂载前宿主必须已连接；
 *   2. 同一宿主只允许一个 root；
 *   3. 全量 render 路径不得触碰该宿主。
 */

import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConversationStage } from './ConversationStage.js';
import { ConversationMessageList } from './ConversationMessageList.js';
import { PromptNavigatorRail } from './PromptNavigatorRail.js';
import { AgentPresence, type AgentPresenceSnapshot } from '../AgentPresence.js';
import { ScrollToEndButton } from './ScrollToEndButton.js';
import { MediaLightbox, type MediaLightboxItem } from './MediaLightbox.js';
import type { ConversationActions, ConversationSnapshot } from './types.js';
import type { PromptNavigatorActions, PromptNavigatorSnapshot } from '../../lib/promptNavigator.js';

export interface ConversationMount {
  update: () => void;
  unmount: () => void;
}

export function mountConversation(
  host: HTMLElement,
  getSnapshot: () => ConversationSnapshot,
  options: { actions?: ConversationActions; onboarding?: () => ReactNode; dock?: () => ReactNode } = {}
): ConversationMount {
  if (!host.isConnected) throw new Error('Conversation host must be connected before mounting');
  const root: Root = createRoot(host);

  const update = (): void => {
    root.render(
      <ConversationStage
        snapshot={getSnapshot()}
        actions={options.actions}
        onboarding={options.onboarding?.()}
        dock={options.dock?.()}
      />
    );
  };

  update();
  return {
    update,
    unmount: () => root.unmount(),
  };
}

/**
 * 提示词导航轨挂载：只接管轨道，pod / 滚动容器 / 输入舱仍由宿主模板提供。
 *
 * 【设计意图 (Why)】
 *   轨道必须挂在 `.flux-middle-pod` 的常驻 host 上，与标题栏、左轨、消息列表同构：
 *   宿主只推快照，组件内部状态（高亮、面板、轮播）不会因为一次 render 被重建。
 *
 * 【防范的历史坑 (Pitfall)】
 *   挂进 `#conversation-stream` 会在 `activeStream.innerHTML = renderConversationCanvas(...)`
 *   时连宿主一起销毁，轨道从此不再出现。
 *
 * 【约束与规则 (Rules)】同一 host 只允许一个 root；宿主要求已连接。
 */
export function mountPromptNavigator(
  host: HTMLElement,
  getSnapshot: () => PromptNavigatorSnapshot,
  actions: PromptNavigatorActions
): ConversationMount {
  if (!host.isConnected) throw new Error('Prompt navigator host must be connected before mounting');
  const root: Root = createRoot(host);

  const update = (): void => {
    root.render(<PromptNavigatorRail snapshot={getSnapshot()} actions={actions} />);
  };

  update();
  return {
    update,
    unmount: () => root.unmount(),
  };
}

/**
 * 在场指示器挂载：只接管悬浮层，pod / 滚动容器 / 输入舱仍由宿主模板提供。
 *
 * 【设计意图 (Why)】
 *   指示器必须与标题栏、左轨、消息列表同构：宿主只推快照，组件内部的眨眼时钟、
 *   文字交叉淡入等状态不会因为宿主每帧 `render()` 被重建。流式期间宿主每帧都在重绘，
 *   若把指示器塞进模板字符串，眨眼节拍会被每帧重置成「永远睁眼」。
 *
 * 【防范的历史坑 (Pitfall)】
 *   挂进 `#conversation-stream` 会在 `activeStream.innerHTML = renderConversationCanvas(...)`
 *   时连宿主一起销毁，指示器从此不再出现（与 `mountPromptNavigator` 同一条血泪教训）。
 *
 * 【约束与规则 (Rules)】同一 host 只允许一个 root；宿主要求已连接。
 */
export function mountAgentPresence(
  host: HTMLElement,
  getSnapshot: () => AgentPresenceSnapshot
): ConversationMount {
  if (!host.isConnected) throw new Error('Agent presence host must be connected before mounting');
  const root: Root = createRoot(host);

  const update = (): void => {
    root.render(<AgentPresence snapshot={getSnapshot()} />);
  };

  update();
  return {
    update,
    unmount: () => root.unmount(),
  };
}

/**
 * 嵌入式消息列表挂载：只接管列表，main / 滚动容器 / 输入舱仍由宿主模板提供。
 */
export function mountMessageList(
  host: HTMLElement,
  getSnapshot: () => ConversationSnapshot
): ConversationMount {
  if (!host.isConnected) throw new Error('Message list host must be connected before mounting');
  const root: Root = createRoot(host);

  const update = (): void => {
    root.render(<ConversationMessageList snapshot={getSnapshot()} />);
  };

  update();
  return {
    update,
    unmount: () => root.unmount(),
  };
}

/**
 * 「回到底部」按钮挂载：宿主只推快照，按钮结构稳定。
 *
 * 【约束与规则 (Rules)】同一 host 只允许一个 root；宿主要求已连接；
 *   显隐与无障碍态不走 React，由 scrollEndController 直接写 dataset。
 */
export function mountScrollToEndButton(
  host: HTMLElement,
  getSnapshot: () => {
    label: string;
    ariaLabel: string;
    onClick: () => void;
    onCommit?: () => void;
  }
): ConversationMount {
  if (!host.isConnected) throw new Error('Scroll-to-end host must be connected before mounting');
  const root: Root = createRoot(host);

  const update = (): void => {
    root.render(<ScrollToEndButton {...getSnapshot()} />);
  };

  update();
  return {
    update,
    unmount: () => root.unmount(),
  };
}

export interface DesktopLightboxSnapshot {
  items: readonly MediaLightboxItem[];
  initialIndex: number;
  onClose: () => void;
  onDownload?: (item: MediaLightboxItem) => void;
  onShare?: (item: MediaLightboxItem) => void;
  resolveMediaUrl?: (pathOrUrl: string) => Promise<string | null>;
}

/**
 * 桌面端全屏媒体灯箱挂载桥（与对话流、右侧成果物侧边栏共用唯一灯箱实例）。
 */
export function mountMediaLightbox(
  host: HTMLElement,
  getSnapshot: () => DesktopLightboxSnapshot | null,
): ConversationMount {
  if (!host.isConnected) throw new Error('MediaLightbox host must be connected before mounting');
  const root: Root = createRoot(host);

  const update = (): void => {
    const snap = getSnapshot();
    if (!snap || snap.items.length === 0) {
      root.render(null);
      return;
    }
    root.render(
      <MediaLightbox
        items={snap.items}
        initialIndex={snap.initialIndex}
        onClose={snap.onClose}
        onDownload={snap.onDownload}
        onShare={snap.onShare}
        resolveMediaUrl={snap.resolveMediaUrl}
      />,
    );
  };

  update();
  return {
    update,
    unmount: () => root.unmount(),
  };
}
