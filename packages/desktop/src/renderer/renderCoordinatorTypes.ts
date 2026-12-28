/**
 * 渲染协调器接口与快照契约定义 (Render Coordinator Types)。
 */

import type { DeliverableItem } from '@hermes-flux/core';
import type {
  ConversationSnapshot,
  DataPhase,
  FontSizeScale,
  LeftRailActions,
  LeftRailSnapshot,
  MediaLightboxItem,
  PromptNavigatorActions,
  PromptNavigatorSnapshot,
  RenderInputDockSnapshot,
  RightPodActions,
  RightPodSnapshot,
  SettingsSectionId,
  TitlebarSnapshot,
  mountConnectionStatusPill,
} from '@hermes-flux/ui';
import type { ModalInteractionController } from './events/modalInteractionController.js';
import type { MessageWindowManager } from './messageWindowManager.js';
import type { MobileShellCoordinator } from './mobile/mobileShellCoordinator.js';
import type { RelaySessionLimitController } from './services/relaySessionLimitController.js';
import type { AppState } from './state/appState.js';
import type { StreamAnchor } from './viewport/streamViewportManager.js';

export interface RenderMessagesSnapshot {
  lang: string;
  sessionId: string;
  gatewayId?: string;
  count: number;
  lastMsgId: string;
  lastContentLen: number;
  isStreaming: boolean;
  gatewayConnected: boolean;
  gatewayConnecting: boolean;
  connectionPhase?: AppState['connectionPhase'];
  preserveShell?: boolean;
  hasOlder: boolean;
  isLoadingOlder: boolean;
  profileName: string;
  messagesPhase: DataPhase;
  rollbackActive: boolean;
  capsuleCount: number;
}

export type SessionEnterPendingProbe = () => boolean;
export type SessionEnterSettleProbe = (
  probeMessageId?: string,
  sessionId?: string,
  phase?: string,
  messagesCount?: number,
  authoritativeReady?: boolean
) => void;

export interface DesktopOnboardingChromeCallbacks {
  readonly onOpenSettings: () => void;
  readonly onMinimize?: () => void;
  readonly onMaximize?: () => void;
  readonly onClose?: () => void;
}

export interface RenderCoordinatorDeps {
  getState: () => AppState;
  getFontPreferences?: () => { sizeScale?: FontSizeScale } | undefined;
  messageWindowManager: MessageWindowManager;
  modalInteractionController: ModalInteractionController;
  isStreamingActiveForCurrentSession: () => boolean;
  resolveSessionKnownFiles: () => readonly string[];
  getVerifiedDeliverablePaths?: () => readonly string[];
  getSubagentWrittenPaths?: () => readonly string[];
  getSessionDeliverables?: () => readonly DeliverableItem[];
  scheduleDeliverableVerification?: () => void;
  clearDeliverables?: () => void;
  resolveMediaUrl?: (pathOrUrl: string) => Promise<string | null>;
  onOpenFile?: (filePath: string, previewUrl?: string) => void;
  onDownloadMediaItem?: (item: MediaLightboxItem) => void;
  onShareMediaItem?: (item: MediaLightboxItem) => void;
  onDownloadDeliverables?: (items: readonly { id: string; path: string; name?: string; previewUrl?: string; gatewayId?: string }[]) => void;
  onShareDeliverables?: (items: readonly { id: string; path: string; name?: string; previewUrl?: string; gatewayId?: string }[]) => void;

  // 标题栏操作
  getTitlebarSnapshot: () => TitlebarSnapshot;
  onMinimizeWindow?: () => void;
  onMaximizeWindow?: () => Promise<void>;
  onCloseWindow?: () => void;
  onToggleInspector?: () => void;
  isGatewayEnabled?: (gatewayId: string) => boolean;
  onReconnectGateway?: (gatewayId: string) => void;
  onDisconnectGateway?: (gatewayId: string) => void;
  onManageGateways?: () => void;
  onManageGatewayPluginUpdate?: (gatewayId?: string) => void;
  onDownloadUpdate?: () => void;
  onInstallUpdate?: () => void;

  // 右侧状态栏与检查舱
  getRightPodSnapshot?: () => RightPodSnapshot;
  getRightPodActions?: () => RightPodActions;

  // 左轨操作
  getLeftRailSnapshot: () => LeftRailSnapshot;
  createLeftRailActions: () => LeftRailActions;

  // 提示词导航轨操作
  getPromptNavigatorSnapshot: () => PromptNavigatorSnapshot;
  createPromptNavigatorActions: () => PromptNavigatorActions;
  /**
   * 挂载成功后把 React 的 update 句柄回注给 PromptNavigatorManager。
   *
   * 可选：旧调用方（单测/迁移期）可不提供，此时仅本地持有句柄、不推送快照。
   */
  setPromptNavigatorUpdateHandler?: (handler: (() => void) | null) => void;
  rebuildPromptEntries: () => void;
  syncPromptNavigatorMeta: () => void;
  syncPromptNavigator: () => void;

  // 设置中心、引导流程与自动化看板
  syncReactSettings: () => void;
  syncReactOnboarding?: (chrome?: DesktopOnboardingChromeCallbacks | null) => void;
  syncReactAutomation?: () => void;
  syncReactKanban?: () => void;
  syncReactArtifacts?: () => void;
  syncReactInputDock?: (visible: boolean, options?: { hasDraft?: boolean; force?: boolean }) => boolean;
  ensureSettingsSectionData: (section: SettingsSectionId) => void;

  // 在场指示器与连接胶囊
  syncAgentPresenceHost: () => void;
  syncAgentPresence: () => void;
  syncInteractiveHosts?: () => void;
  mountConnectionPill?: typeof mountConnectionStatusPill;
  relaySessionLimit?: Pick<RelaySessionLimitController, 'isStatusBarActive' | 'getStatusBarProps' | 'getModalProps'>;
  onRetryConnect?: () => Promise<void> | void;

  // 视口与滚动控制
  captureStreamAnchor: () => StreamAnchor;
  applyStreamAnchor: (anchor: StreamAnchor, pinBottom: boolean) => void;
  stabilizeStreamAnchor: (anchor: StreamAnchor) => void;
  isStreamNearBottom: (stream: HTMLElement | null) => boolean;
  syncStreamBottomInset: () => void;
  settleInitialBottom: () => void;
  isSessionEnterPending: SessionEnterPendingProbe;
  settleSessionEnter: SessionEnterSettleProbe;
  markProgrammaticScroll?: (stream: HTMLElement) => void;
  /**
   * React 提交后重新对齐 armed 的贴底意图（幂等、无参）。
   * 可选：旧调用方（单测/迁移期）不提供时，提交后驱动降级为不动作。
   */
  reassertActivePin?: () => void;

  // 事件与 Popper
  bindEvents: () => void;
  syncComposerPoppers: () => void;
  syncComposerBadges?: () => void;

  // 日志
  logRender?: {
    debug: (msg: string, meta?: unknown) => void;
  };

  /** 移动端表现壳薄协调器（当壳模式裁决为 mobile 时接管顶层挂载与视口交互） */
  mobileShellCoordinator?: MobileShellCoordinator;
  hasMobileBridge?: () => boolean;
}

export interface RenderCoordinator {
  render(): void;
  buildConversationSnapshot(): ConversationSnapshot;
  syncReactMessageList(force?: boolean): void;
  mountReactShellComponents(): void;
  syncRightPod(): void;
  syncTitlebar(): void;
  openMediaLightbox(items: readonly MediaLightboxItem[], initialIndex: number): void;
  closeMediaLightbox(): void;
  isMobileShellActive(): boolean;

  getCanvasStructureDirty(): boolean;
  setCanvasStructureDirty(val: boolean): void;
  getSuppressPinBottomOnce(): boolean;
  setSuppressPinBottomOnce(val: boolean): void;
  getPendingScrollToBottom(): boolean;
  setPendingScrollToBottom(val: boolean): void;
  getSessionSwitchPending(): boolean;
  setSessionSwitchPending(val: boolean): void;
  setLastMessagesSnapshot(snapshot: RenderMessagesSnapshot | null): void;
  getLastInputDockSnapshot(): RenderInputDockSnapshot | null;
  setLastInputDockSnapshot(snapshot: RenderInputDockSnapshot | null): void;
  getState(): AppState;
  setMobileShellCoordinator(coordinator: MobileShellCoordinator | undefined): void;
  dispose(): void;
}
