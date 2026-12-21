import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { StatusBar, type StatusBarProps } from './StatusBar.js';
import { Titlebar, type TitlebarProps } from './Titlebar.js';
import { LeftRail, type LeftRailProps } from './LeftRail.js';
import { NewChatDialog } from './NewChatDialog.js';
import type { NewChatDialogActions, NewChatDialogSnapshot } from './newChatModel.js';
import { RightPodRoot } from './status/RightPodRoot.js';
import type { RightPodActions, RightPodSnapshot } from './status/types.js';
import { InteractivePromptHost, type InteractivePromptHostProps } from './interactive/InteractivePromptHost.js';
import { BackgroundPromptTopPill, type BackgroundPromptTopPillProps } from './interactive/BackgroundPromptTopPill.js';
import { ConfirmModal, type ConfirmModalProps } from './ConfirmModal.js';
import { ContextMenu, type ContextMenuViewProps } from './ContextMenu.js';
import { InspectorFilesPane, type InspectionPodProps } from './inspector/InspectionPod.js';
import { ConversationCanvas } from './middle-pod/ConversationCanvas.js';
import type { MiddlePodProps } from '../lib/middlePodHelpers.js';

export type { RightPodActions, RightPodSnapshot };
export type InteractivePromptHostSnapshot = InteractivePromptHostProps;
export type InteractiveTopPillSnapshot = BackgroundPromptTopPillProps;
export type StatusBarSnapshot = Omit<StatusBarProps, 'onClickStatus'>;
export type TitlebarSnapshot = Omit<TitlebarProps, 'onMinimize' | 'onMaximize' | 'onClose' | 'onToggleLeftRail' | 'onToggleInspector' | 'onOpenSettings' | 'onNewChat' | 'onReconnectGateway' | 'onDisconnectGateway' | 'onManageGateways' | 'onManageGatewayPluginUpdate'>;
export type ShellActions = Pick<TitlebarProps, 'onMinimize' | 'onMaximize' | 'onClose' | 'onToggleLeftRail' | 'onToggleInspector' | 'onOpenSettings' | 'onNewChat' | 'onReconnectGateway' | 'onDisconnectGateway' | 'onManageGateways' | 'onManageGatewayPluginUpdate'>;
export type LeftRailSnapshot = Omit<LeftRailProps, 'onSelectSession' | 'onSelectBot' | 'onSelectGroup' | 'onOpenSessionMenu' | 'onOpenBotMenu' | 'onOpenGroupMenu' | 'onSearchChange' | 'onNewChat' | 'onToggleBots' | 'onToggleSessions' | 'onToggleGroups' | 'onStartGroupRename' | 'onConfirmGroupRename' | 'onCancelGroupRename' | 'onResizeStart' | 'onToggleContainer' | 'onToggleDoneSection' | 'onRetryDoneSection' | 'onRequestMarkDone' | 'onRestoreDone' | 'onOpenFolderMenu' | 'onOpenRailMenu' | 'onNewChatInContainer' | 'onOpenSettings' | 'onDownloadUpdate' | 'onInstallUpdate' | 'onOpenAbout' | 'onReconnectGateway' | 'onDisconnectGateway' | 'onManageGateways' | 'onManageGatewayPluginUpdate'>;
export type LeftRailActions = Pick<LeftRailProps, 'onSelectSession' | 'onSelectBot' | 'onSelectGroup' | 'onOpenSessionMenu' | 'onOpenBotMenu' | 'onOpenGroupMenu' | 'onSearchChange' | 'onNewChat' | 'onToggleBots' | 'onToggleSessions' | 'onToggleGroups' | 'onStartGroupRename' | 'onConfirmGroupRename' | 'onCancelGroupRename' | 'onResizeStart' | 'onToggleContainer' | 'onToggleDoneSection' | 'onRetryDoneSection' | 'onRequestMarkDone' | 'onRestoreDone' | 'onOpenFolderMenu' | 'onOpenRailMenu' | 'onNewChatInContainer' | 'onOpenSettings' | 'onDownloadUpdate' | 'onInstallUpdate' | 'onOpenAbout' | 'onReconnectGateway' | 'onDisconnectGateway' | 'onManageGateways' | 'onManageGatewayPluginUpdate'>;

function createUpdater(
  host: HTMLElement,
  initial: React.ReactElement,
  createRootForHost: (element: HTMLElement) => { render(value: React.ReactElement): void } = createRoot,
): (element: React.ReactElement) => void {
  return createShellMountUpdater(host, initial, createRootForHost);
}

export function getTitlebarSnapshot(snapshot: TitlebarSnapshot): TitlebarSnapshot {
  return { ...snapshot };
}

export function getStatusBarSnapshot(snapshot: StatusBarSnapshot): StatusBarSnapshot {
  return { ...snapshot };
}

export function createShellMountUpdater<T>(
  host: HTMLElement | null,
  initial: T,
  createRootForHost: (element: HTMLElement) => { render(value: T): void },
): (value: T) => void {
  if (!host || !host.isConnected) throw new Error('React shell host must be connected before mounting');
  const root = createRootForHost(host);
  root.render(initial);
  return (value) => root.render(value);
}

/** React 岛只持有具名宿主，避免后续模板局部更新销毁组件与事件。 */
export function mountStatusBar(host: HTMLElement, getSnapshot: () => StatusBarSnapshot, onClickStatus: StatusBarProps['onClickStatus']): () => void {
  const update = createUpdater(host, <StatusBar {...getSnapshot()} onClickStatus={onClickStatus} />);
  return () => update(<StatusBar {...getSnapshot()} onClickStatus={onClickStatus} />);
}

/** 快照更新只改变 props，平台操作通过壳传入的真实回调执行。 */
export function mountTitlebar(host: HTMLElement, getSnapshot: () => TitlebarSnapshot, actions: ShellActions): () => void {
  const render = (): React.ReactElement => <Titlebar {...getSnapshot()} {...actions} />;
  const update = createUpdater(host, render());
  return () => update(render());
}

/**
 * 左轨挂载桥。
 * 【设计意图】快照与回调分离：壳层每次 render 只推新快照，React 侧按 props diff 更新，宿主节点引用不变。
 * 【防范的历史坑】模板时代每帧对 #flux-left-rail 做 outerHTML 替换，导致搜索输入、滚动位置、行内重命名被重建。
 * 【约束与规则】挂载前宿主必须已连接（createShellMountUpdater 内断言），且该宿主不得再被任何 innerHTML 覆写。
 */
export function mountLeftRail(host: HTMLElement, getSnapshot: () => LeftRailSnapshot, actions: LeftRailActions): () => void {
  const render = (): React.ReactElement => <LeftRail {...getSnapshot()} {...actions} />;
  const update = createUpdater(host, render());
  return () => update(render());
}

/**
 * 右侧状态栏与子 Agent 监控持久挂载桥（仅挂载 #react-right-pod-host 内部，宿主只切 data-pod-mode）。
 */
export function mountRightPod(host: HTMLElement, getSnapshot: () => RightPodSnapshot, actions: RightPodActions): () => void {
  const render = (): React.ReactElement => <RightPodRoot snapshot={getSnapshot()} actions={actions} />;
  const update = createUpdater(host, render());
  return () => update(render());
}

/**
 * 新建会话/群聊 React 弹窗持久挂载桥（portal={false} 挂载于独立 [data-flux-island] 宿主）。
 */
export function mountNewChatDialog(
  host: HTMLElement,
  getSnapshot: () => NewChatDialogSnapshot,
  actions: NewChatDialogActions,
): () => void {
  const render = (): React.ReactElement => <NewChatDialog snapshot={getSnapshot()} actions={actions} />;
  const update = createUpdater(host, render());
  return () => update(render());
}

/** 输入舱上方可折叠交互停靠卡宿主挂载桥（仅挂载 #react-interactive-prompt-host）。 */
export function mountInteractivePromptHost(
  host: HTMLElement,
  getSnapshot: () => InteractivePromptHostSnapshot,
  createRootForHost: (element: HTMLElement) => { render(value: React.ReactElement): void } = createRoot,
): () => void {
  const render = (): React.ReactElement => <InteractivePromptHost {...getSnapshot()} />;
  const update = createUpdater(host, render(), createRootForHost);
  return () => update(render());
}

/** 后台会话等待处理顶部提醒胶囊挂载桥（仅挂载 #react-interactive-top-pill-host）。 */
export function mountInteractiveTopPill(
  host: HTMLElement,
  getSnapshot: () => InteractiveTopPillSnapshot,
  createRootForHost: (element: HTMLElement) => { render(value: React.ReactElement): void } = createRoot,
): () => void {
  const render = (): React.ReactElement => <BackgroundPromptTopPill {...getSnapshot()} />;
  const update = createUpdater(host, render(), createRootForHost);
  return () => update(render());
}

/** 全局二次确认 / 输入弹窗持久挂载桥（仅挂载 #react-confirm-modal-host）。 */
export function mountConfirmModal(
  host: HTMLElement,
  getProps: () => ConfirmModalProps,
  createRootForHost: (element: HTMLElement) => { render(value: React.ReactElement): void } = createRoot,
): () => void {
  const render = (): React.ReactElement => <ConfirmModal {...getProps()} />;
  const update = createUpdater(host, render(), createRootForHost);
  return () => update(render());
}

/** 全局右键上下文菜单持久挂载桥（仅挂载 #react-context-menu-host）。 */
export function mountContextMenu(
  host: HTMLElement,
  getProps: () => ContextMenuViewProps,
  createRootForHost: (element: HTMLElement) => { render(value: React.ReactElement): void } = createRoot,
): () => void {
  const render = (): React.ReactElement => <ContextMenu {...getProps()} />;
  const update = createUpdater(host, render(), createRootForHost);
  return () => update(render());
}

/**
 * 右侧检查舱文件面板持久挂载桥（仅挂载 `#flux-inspector-files-host`）。
 * 更新时使用 `flushSync` 同步提交，确保随后的 `fileViewerService.bindEvents()` 立即可查到控件节点。
 */
export function mountInspectorFilesPane(
  host: HTMLElement,
  getProps: () => InspectionPodProps,
  createRootForHost: (element: HTMLElement) => { render(value: React.ReactElement): void } = createRoot,
): () => void {
  const render = (): React.ReactElement => <InspectorFilesPane {...getProps()} />;
  const useSync = createRootForHost === createRoot && typeof document !== 'undefined';
  const update = useSync
    ? flushSync(() => createUpdater(host, render(), createRootForHost))
    : createUpdater(host, render(), createRootForHost);
  return () => {
    if (useSync) {
      flushSync(() => update(render()));
    } else {
      update(render());
    }
  };
}

/**
 * 中间对话画布骨架持久挂载桥（仅挂载 `#conversation-stream`）。
 * 使用 `flushSync` 同步提交，确保随后的 `syncReactMessageList` / `syncReactOnboarding` 立即可查到宿主锚点。
 */
export function mountConversationCanvas(
  host: HTMLElement,
  getProps: () => MiddlePodProps,
  createRootForHost: (element: HTMLElement) => { render(value: React.ReactElement): void } = createRoot,
): () => void {
  const render = (): React.ReactElement => <ConversationCanvas {...getProps()} />;
  const useSync = createRootForHost === createRoot && typeof document !== 'undefined';
  const update = useSync
    ? flushSync(() => createUpdater(host, render(), createRootForHost))
    : createUpdater(host, render(), createRootForHost);
  return () => {
    if (useSync) {
      flushSync(() => update(render()));
    } else {
      update(render());
    }
  };
}
