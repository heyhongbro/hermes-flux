/**
 * 移动端三屏连续跟手手势总壳层与挂载桥 (MobileWorkspaceShell)
 *
 * 【设计意图 (Why)】
 *   1. 三屏连续 1:1 跟手横向画布：左屏（会话列表首屏）⇄ 中屏（无顶栏对话舞台）⇄ 右屏（无顶栏检查舱）；
 *      使用 CSS Transform (`translate3d`) 与 `cubic-bezier(0.22, 1, 0.36, 1)` 阻尼过渡，
 *      边缘提供 `0.28` 橡皮筋阻力，代码横向滚动区与浮层自动豁免拖拽手势；
 *   2. 背景层级联景深动效：唤起新建会话页 / 子代理抽屉 / 长按操作面板时，主画布等比下沉至 `scale(0.935)`；
 *      全屏推入设置页时主画布平滑左移 `-26%` 视差退让；
 *   3. 统一接入 `hermes-mobile-back` 事件总线，经由纯状态机 `reduceMobileBackAction` 逐级消费
 *      Android 物理返回键与 iOS 返回手势。
 */

import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Folder,
  FolderGit2,
  FolderInput,
  FolderPlus,
  Pencil,
  Pin,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { t } from '../../i18n/index.js';
import { fluxAppearance, fluxSurface } from '../../tokens/flux.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { ModalShell } from '../patterns/ModalShell.js';
import type {
  MobileActionSheetState,
  MobileActionSheetStep,
  MobileWorkspaceActions,
  MobileWorkspaceSnapshot,
} from './types.js';
import {
  computeSwipeMove,
  reduceMobileBackAction,
  resolveSwipeReleaseEndX,
  resolveTrackTransform,
  settleSwipeRelease,
  type SwipeLockAxis,
} from './mobileShellModel.js';
import { MobileHomeScreen } from './MobileHomeScreen.js';
import { MobileOnboardingScreen } from './MobileOnboardingScreen.js';
import { MobileConversationScreen } from './MobileConversationScreen.js';
import { MobileModelPickerSheet } from './MobileMorphingComposer.js';
import { MobileApprovalModeSheet } from './MobileApprovalModeSheet.js';
import { MobileInspectorScreen } from './MobileInspectorScreen.js';
import { MobileNewChatSheet } from './MobileNewChatSheet.js';
import { MobileSubagentSheet } from './MobileSubagentSheet.js';
import { MobileSettingsPage } from './MobileSettingsPage.js';
import { MobileBotSubpagePanel, MobileBotWizardSheet } from './MobileBotSubpage.js';
import type { MobileAutomationOverlayState } from '../automation/MobileAutomationScreen.js';
import type { KanbanMobileOverlayState } from '../kanban/types.js';
import { ConnectionStatusPill } from '../ConnectionStatusPill.js';
import { RelayClientLimitModal } from '../patterns/RelayClientLimitModal.js';
import { MediaLightbox } from '../conversation/MediaLightbox.js';

export interface MobileWorkspaceShellProps {
  snapshot: MobileWorkspaceSnapshot;
  actions: MobileWorkspaceActions;
}

function shouldIgnoreSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('[data-gesture-ignore="pan-x"], .m-no-swipe, input, textarea, select, video, audio')) {
    return true;
  }
  const scrollBlock = target.closest('pre, code, .conv-code-block, table');
  if (scrollBlock && scrollBlock.scrollWidth > scrollBlock.clientWidth + 4) {
    return true;
  }
  return false;
}

export function MobileWorkspaceShell({ snapshot, actions }: MobileWorkspaceShellProps): React.ReactElement {
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const [dragOffsetPx, setDragOffsetPx] = React.useState(0);
  const [isDragging, setIsDragging] = React.useState(false);
  const [renameMode, setRenameMode] = React.useState(false);
  const [renameDraft, setRenameDraft] = React.useState('');
  const [sheetStep, setSheetStep] = React.useState<MobileActionSheetStep>('menu');
  const [folderNameDraft, setFolderNameDraft] = React.useState('');
  const [pendingMoveTarget, setPendingMoveTarget] = React.useState<MobileActionSheetState | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = React.useState(false);
  const [approvalPickerOpen, setApprovalPickerOpen] = React.useState(false);
  const [projectPickerOpen, setProjectPickerOpen] = React.useState(false);
  const [targetPickerOpen, setTargetPickerOpen] = React.useState(false);
  const [automationOverlay, setAutomationOverlay] = React.useState<MobileAutomationOverlayState>(null);
  const [kanbanOverlay, setKanbanOverlay] = React.useState<KanbanMobileOverlayState>(null);
  const [hubMenuOpen, setHubMenuOpen] = React.useState(false);
  const hubDetailBack = React.useRef<(() => void) | null>(null);
  const settingsNestedBackRef = React.useRef<(() => void) | null>(null);
  const [hasSettingsNestedBack, setHasSettingsNestedBack] = React.useState(false);
  const botNestedBackRef = React.useRef<(() => void) | null>(null);
  const [hasBotNestedBack, setHasBotNestedBack] = React.useState(false);

  const handleSettingsNestedBackStateChange = React.useCallback((handler: (() => void) | null) => {
    settingsNestedBackRef.current = handler;
    setHasSettingsNestedBack(Boolean(handler));
  }, []);

  const handleBotNestedBackStateChange = React.useCallback((handler: (() => void) | null) => {
    botNestedBackRef.current = handler;
    setHasBotNestedBack(Boolean(handler));
  }, []);

  const dragRef = React.useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    lastX: number;
    lastTime: number;
    locked: SwipeLockAxis;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startTime: 0,
    lastX: 0,
    lastTime: 0,
    locked: 'none',
  });

  React.useEffect(() => {
    setRenameMode(false);
    setRenameDraft(snapshot.actionSheet?.title || '');
    setSheetStep(snapshot.actionSheet?.step || 'menu');
    setFolderNameDraft('');
    setPendingMoveTarget(null);
  }, [snapshot.actionSheet]);

  React.useEffect(() => {
    if (!snapshot.newChatOpen) {
      setTargetPickerOpen(false);
      setProjectPickerOpen(false);
    }
  }, [snapshot.newChatOpen]);

  const [pendingCreateNonceSeen, setPendingCreateNonceSeen] = React.useState(0);
  React.useEffect(() => {
    const nonce = snapshot.kanbanSnapshot?.pendingCreateDraft?.nonce ?? 0;
    if (nonce > 0 && nonce !== pendingCreateNonceSeen) {
      setPendingCreateNonceSeen(nonce);
      if (snapshot.homeTab === 'kanban') {
        setKanbanOverlay({ kind: 'create' });
      }
    }
  }, [snapshot.kanbanSnapshot?.pendingCreateDraft?.nonce, snapshot.homeTab, pendingCreateNonceSeen]);

  React.useEffect(() => {
    if (snapshot.homeTab !== 'automation') {
      setAutomationOverlay(null);
    }
    if (snapshot.homeTab !== 'kanban') {
      setKanbanOverlay(null);
    }
    if (snapshot.homeTab !== 'chats' || snapshot.activePane !== 'home') {
      setHubMenuOpen(false);
    }
  }, [snapshot.homeTab, snapshot.activePane]);

  const botWizardOpen = Boolean(snapshot.settingsSnapshot.botManagement?.wizard?.open);
  const mediaLightboxOpen = Boolean(snapshot.mediaLightbox && snapshot.mediaLightbox.items.length > 0);
  const anySheetOpen =
    snapshot.newChatOpen ||
    Boolean(snapshot.subagentSheet) ||
    Boolean(snapshot.actionSheet) ||
    botWizardOpen ||
    mediaLightboxOpen ||
    approvalPickerOpen;

  const hasExpandedInteractiveDock =
    Boolean(snapshot.interactivePrompts && snapshot.interactivePrompts.length > 0) &&
    !snapshot.interactiveDockCollapsed;

  // Android 物理返回键 / 系统返回统一归约分发
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleMobileBack = (event: Event): void => {
      const outcome = reduceMobileBackAction({
        activePane: snapshot.activePane,
        homeTab: snapshot.homeTab,
        mediaLightboxOpen,
        hasActionSheet: Boolean(snapshot.actionSheet),
        actionSheetStep: sheetStep,
        hasModelSheet: modelPickerOpen,
        hasApprovalSheet: approvalPickerOpen,
        hasSubagentSheet: Boolean(snapshot.subagentSheet),
        hasExpandedInteractiveDock,
        botWizardOpen,
        newChatOpen: snapshot.newChatOpen,
        newChatStep: snapshot.newChatStep,
        newChatTargetPickerOpen: targetPickerOpen,
        newChatProjectPickerOpen: projectPickerOpen,
        searchOpen: snapshot.searchOpen,
        hubMenuOpen,
        settingsOpen: snapshot.settingsOpen,
        settingsSubpage: snapshot.settingsSubpage,
        settingsNestedBack: hasSettingsNestedBack,
        botSubpage: snapshot.botSubpage,
        botNestedBack: hasBotNestedBack,
        automationOverlayOpen: Boolean(automationOverlay),
        inspectorSubagentOpen: Boolean(snapshot.inspectorSubagentOpen),
        kanbanOverlayOpen: snapshot.activePane === 'home' && Boolean(kanbanOverlay),
        inspectorReaderOpen: snapshot.inspectorReaderOpen,
      });

      if (!outcome.handled) return;
      event.preventDefault();

      switch (outcome.effect) {
        case 'closeMediaLightbox':
          actions.onCloseMediaLightbox?.();
          break;
        case 'actionSheetBackToMenu':
          setSheetStep('menu');
          setPendingMoveTarget(null);
          break;
        case 'closeActionSheet':
          actions.onCloseActionSheet();
          break;
        case 'closeModelSheet':
          setModelPickerOpen(false);
          break;
        case 'closeApprovalSheet':
          setApprovalPickerOpen(false);
          break;
        case 'closeSubagentSheet':
          actions.onCloseSubagentSheet();
          break;
        case 'collapseInteractiveDock':
          actions.onToggleInteractiveDockCollapsed?.(true);
          break;
        case 'closeBotWizard':
          if (!snapshot.settingsSnapshot.botManagement?.wizard?.busy) {
            actions.settingsActions.onCloseBotWizard();
          }
          break;
        case 'closeNewChatTargetPicker':
          setTargetPickerOpen(false);
          break;
        case 'closeNewChatProjectPicker':
          setProjectPickerOpen(false);
          break;
        case 'newChatBackToCompose':
          actions.onSetNewChatStep('compose');
          break;
        case 'closeNewChatSheet':
          actions.onCloseNewChat();
          break;
        case 'closeSearch':
          actions.onCloseSearch();
          break;
        case 'closeHubMenu':
          setHubMenuOpen(false);
          break;
        case 'settingsNestedBack':
          settingsNestedBackRef.current?.();
          break;
        case 'settingsBackToRoot':
          actions.onSelectSettingsSubpage(null);
          break;
        case 'closeSettings':
          actions.onCloseSettings();
          break;
        case 'botNestedBack':
          botNestedBackRef.current?.();
          break;
        case 'botBackToRoot':
          actions.onSelectBotSubpage(null);
          break;
        case 'closeAutomationOverlay':
          setAutomationOverlay(current=>current?.picker?{...current,picker:undefined}:current?.previous??null);
          break;
        case 'closeInspectorSubagent':
          actions.onCloseInspectorSubagent?.();
          break;
        case 'closeKanbanOverlay':
          setKanbanOverlay(null);
          actions.kanbanActions?.onSelectTask(null);
          break;
        case 'closeInspectorReader':
          actions.onCloseInspectorReader();
          break;
        case 'navigatePane':
          actions.onSelectPane(outcome.nextPane);
          break;
        case 'switchHomeTab':
          if (snapshot.homeTab === 'bots' && hubDetailBack.current) hubDetailBack.current();
          else actions.onSelectHomeTab(outcome.nextTab);
          break;
      }
    };

    window.addEventListener('hermes-mobile-back', handleMobileBack);
    return () => window.removeEventListener('hermes-mobile-back', handleMobileBack);
  }, [snapshot, actions, modelPickerOpen, approvalPickerOpen, hasExpandedInteractiveDock, targetPickerOpen, projectPickerOpen, sheetStep, botWizardOpen, automationOverlay, kanbanOverlay, hubMenuOpen, hasSettingsNestedBack, hasBotNestedBack]);

  const isMobileOnboardingActive =
    !snapshot.gatewayConnected &&
    !snapshot.gatewayConnecting &&
    (snapshot.connectionPhase === undefined || snapshot.connectionPhase === 'unconfigured') &&
    snapshot.allProfiles.length === 0 &&
    snapshot.homeModel.sessionsSection.items.length === 0 &&
    (snapshot.settingsSnapshot.gateways?.length ?? 0) === 0 &&
    !snapshot.settingsSnapshot.gateway.url.trim();

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (
      isMobileOnboardingActive ||
      anySheetOpen ||
      snapshot.settingsOpen ||
      snapshot.searchOpen ||
      hubMenuOpen ||
      snapshot.homeTab !== 'chats' ||
      snapshot.botSubpage !== null ||
      automationOverlay !== null ||
      (snapshot.activePane === 'home' && kanbanOverlay !== null)
    ) {
      return;
    }
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (shouldIgnoreSwipeTarget(event.target)) return;

    dragRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: Date.now(),
      lastX: event.clientX,
      lastTime: Date.now(),
      locked: 'none',
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== event.pointerId) return;

    const move = computeSwipeMove({
      activePane: snapshot.activePane,
      dx: event.clientX - drag.startX,
      dy: event.clientY - drag.startY,
      locked: drag.locked,
    });
    drag.locked = move.nextLocked;
    if (move.stopTracking) {
      drag.active = false;
      return;
    }
    if (move.didLockHorizontal) {
      setIsDragging(true);
      try {
        event.currentTarget?.setPointerCapture?.(event.pointerId);
      // gate-degrade: 宿主或浏览器拒绝捕获 pointerId 时按普通滑动降级
      } catch {
      }
    }
    if (move.nextLocked !== 'horizontal') return;
    drag.lastX = event.clientX;
    drag.lastTime = Date.now();
    setDragOffsetPx(move.dragOffsetPx);
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== event.pointerId) return;
    const wasHorizontal = drag.locked === 'horizontal';
    drag.active = false;
    drag.locked = 'none';
    setIsDragging(false);
    try {
      event.currentTarget?.releasePointerCapture?.(event.pointerId);
    // gate-degrade: 未曾锁定时 releasePointerCapture 会抛错，按无操作降级
    } catch {
      // 未锁定时释放捕获静默忽略
    }

    if (!wasHorizontal) {
      setDragOffsetPx(0);
      return;
    }

    const endX = resolveSwipeReleaseEndX(event.type, event.clientX, drag.lastX);
    const nextPane = settleSwipeRelease({
      activePane: snapshot.activePane,
      totalDx: endX - drag.startX,
      durationMs: Date.now() - drag.startTime,
      viewportWidth: viewportRef.current?.clientWidth || 390,
    });

    setDragOffsetPx(0);
    if (nextPane !== snapshot.activePane) {
      actions.onSelectPane(nextPane);
    }
  };

  const trackTransform = resolveTrackTransform(snapshot.activePane, isDragging, dragOffsetPx);

  const resolveWaitingEntityLabel = React.useCallback(
    (summary: { entityType: 'session' | 'bot' | 'group'; entityId: string }): string => {
      if (summary.entityType === 'bot') {
        const hit = snapshot.allProfiles.find((p) => p.name === summary.entityId);
        return hit?.displayName || hit?.name || summary.entityId;
      }
      if (summary.entityType === 'group') {
        const fromSection = snapshot.homeModel.groupsSection.items.find((g) => g.id === summary.entityId);
        if (fromSection?.title) return fromSection.title;
        for (const bucket of [...snapshot.homeModel.projectSections, ...snapshot.homeModel.folderSections]) {
          const hit = bucket.items.find((item) => item.kind === 'group' && item.id === summary.entityId);
          if (hit?.title) return hit.title;
        }
        return summary.entityId;
      }
      const fromSess = snapshot.homeModel.sessionsSection.items.find((s) => s.id === summary.entityId);
      if (fromSess?.title) return fromSess.title;
      for (const bucket of [...snapshot.homeModel.projectSections, ...snapshot.homeModel.folderSections]) {
        const hit = bucket.items.find((item) => item.kind === 'session' && item.id === summary.entityId);
        if (hit?.title) return hit.title;
      }
      return summary.entityId;
    },
    [snapshot.allProfiles, snapshot.homeModel],
  );

  const activeSheet = snapshot.actionSheet;

  return (
    <div
      className="m-shell"
      style={fluxSurface(snapshot.settingsSnapshot?.theme, 'mobile', snapshot.settingsSnapshot?.fontPrefs?.sizeScale)}
      data-variant={fluxAppearance(snapshot.settingsSnapshot?.theme)}
      data-testid="mobile-workspace-shell"
      data-active-pane={snapshot.activePane}
      data-sheet-open={anySheetOpen ? 'true' : 'false'}
      data-settings-open={snapshot.settingsOpen ? 'true' : 'false'}
    >
      <div
        ref={viewportRef}
        className="m-shell__main"
        data-sunk={anySheetOpen ? 'true' : 'false'}
        data-pushed={snapshot.settingsOpen ? 'true' : 'false'}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <div
          className="m-shell__track"
          data-dragging={isDragging ? 'true' : 'false'}
          style={{ transform: trackTransform }}
        >
          <MobileHomeScreen
            hubDetailBack={hubDetailBack}
            homeTab={snapshot.homeTab}
            model={snapshot.homeModel}
            allProfiles={snapshot.allProfiles}
            groupAvatars={snapshot.groupAvatars}
            activeBotName={snapshot.activeBotName}
            gatewayConnected={snapshot.gatewayConnected}
            gatewayConnecting={snapshot.gatewayConnecting}
            connectionPhase={snapshot.connectionPhase}
            searchOpen={snapshot.searchOpen}
            settingsSnapshot={snapshot.settingsSnapshot}
            modelDetails={snapshot.modelDetails}
            learningState={snapshot.learningState}
            onSelectHomeTab={actions.onSelectHomeTab}
            onSelectBotSubpage={actions.onSelectBotSubpage}
            onOpenSettings={actions.onOpenSettings}
            onOpenSettingsGateway={() => actions.onOpenSettingsSubpage('gateway')}
            onOpenSearch={actions.onOpenSearch}
            onCloseSearch={actions.onCloseSearch}
            onSearchChange={actions.onSearchChange}
            onOpenNewChat={actions.onOpenNewChat}
            onToggleSection={actions.onToggleSection}
            onToggleContainer={actions.onToggleContainer}
            onToggleDoneSection={actions.onToggleDoneSection}
            onRetryDoneSection={actions.onRetryDoneSection}
            onSelectBot={actions.onSelectBot}
            onSelectGroup={actions.onSelectGroup}
            onSelectSession={actions.onSelectSession}
            onOpenActionSheet={actions.onOpenActionSheet}
            onHapticSelection={actions.onHapticSelection}
            settingsActions={actions.settingsActions}
            backgroundWaitingSummaries={snapshot.backgroundWaitingSummaries}
            resolveWaitingEntityLabel={resolveWaitingEntityLabel}
            onSelectWaitingSummary={actions.onSelectWaitingSummary}
            automationSnapshot={snapshot.automationSnapshot}
            automationActions={actions.automationActions}
            automationOverlay={automationOverlay}
            onChangeAutomationOverlay={setAutomationOverlay}
            onOpenBotAutomation={actions.onOpenBotAutomation}
            kanbanSnapshot={snapshot.kanbanSnapshot}
            kanbanActions={actions.kanbanActions}
            kanbanOverlay={snapshot.activePane === 'home' ? kanbanOverlay : null}
            onChangeKanbanOverlay={setKanbanOverlay}
            hubMenuOpen={hubMenuOpen}
            onChangeHubMenuOpen={setHubMenuOpen}
          />

          <MobileConversationScreen
            gatewayConnected={snapshot.gatewayConnected}
            activeEntityGatewayOffline={snapshot.activeEntityGatewayOffline}
            connectionPhase={snapshot.connectionPhase}
            connectionReconnectAttempt={snapshot.connectionReconnectAttempt}
            connectionAuthError={snapshot.connectionAuthError}
            connectionReason={snapshot.connectionReason}
            relaySessionBar={snapshot.relaySessionBar}
            onRetryConnect={actions.onRetryConnect}
            activeFocus={snapshot.activeFocus}
            activeBotDisplayName={snapshot.activeBotDisplayName}
            isStreaming={snapshot.isStreaming}
            messagesCount={snapshot.messagesCount}
            selectedModel={snapshot.selectedModel}
            currentProvider={snapshot.currentProvider}
            approvalMode={snapshot.approvalMode}
            interactivePrompts={snapshot.interactivePrompts}
            activeInteractivePromptKey={snapshot.activeInteractivePromptKey}
            interactiveDockCollapsed={snapshot.interactiveDockCollapsed}
            backgroundWaitingSummaries={snapshot.backgroundWaitingSummaries}
            resolveWaitingEntityLabel={resolveWaitingEntityLabel}
            availableModels={snapshot.availableModels}
            modelDetails={snapshot.modelDetails}
            attachments={snapshot.attachments}
            dockNotice={snapshot.dockNotice}
            sideAgentCapsules={snapshot.sideAgentCapsules}
            onSendMessage={actions.onSendMessage}
            onInterruptTurn={actions.onInterruptTurn}
            onSelectModel={actions.onSelectModel}
            onOpenApprovalSheet={
              actions.onSelectApprovalMode ? () => setApprovalPickerOpen(true) : undefined
            }
            onReplyInteractive={actions.onReplyInteractive}
            onLockClarifyAnswer={actions.onLockClarifyAnswer}
            onOpenInteractiveExternalUrl={actions.onOpenInteractiveExternalUrl}
            onWakeConnection={actions.onWakeConnection}
            onToggleInteractiveDockCollapsed={actions.onToggleInteractiveDockCollapsed}
            onSelectInteractivePrompt={actions.onSelectInteractivePrompt}
            onSelectWaitingSummary={actions.onSelectWaitingSummary}
            onRefreshModels={actions.onRefreshModels}
            onOpenAttachmentPicker={actions.onOpenAttachmentPicker}
            onRemoveAttachment={actions.onRemoveAttachment}
            onOpenSettings={actions.onOpenSettings}
            forceModelPickerOpen={snapshot.newChatOpen ? false : modelPickerOpen}
            onModelPickerOpenChange={setModelPickerOpen}
            externalModelPicker={true}
            onStageReady={actions.onStageReady}
            onOpenInspector={() => actions.onSelectPane('inspector')}
            rollbackBanner={snapshot.rollbackBanner}
            onCancelRollback={actions.onCancelRollback}
            composerDraftOverride={snapshot.stageComposerDraft}
            slashItems={snapshot.slashItems}
            slashPopperOpen={snapshot.slashPopperOpen}
            mentionItems={snapshot.mentionItems}
            mentionPopperOpen={snapshot.mentionPopperOpen}
            composerBadges={snapshot.composerBadges}
            onComposerDraftChange={actions.onComposerDraftChange}
            onSelectComposerSlashItem={actions.onSelectComposerSlashItem}
            onSelectComposerMentionItem={actions.onSelectComposerMentionItem}
            onRemoveComposerBadge={actions.onRemoveComposerBadge}
            onDismissComposerPoppers={actions.onDismissComposerPoppers}
          />

          <MobileInspectorScreen
            activeFocus={snapshot.activeFocus}
            activeTab={snapshot.inspectorTab}
            subagentDetailOpen={snapshot.inspectorSubagentOpen}
            subagentStatus={snapshot.subagentStatus}
            readerOpen={snapshot.inspectorReaderOpen}
            readerItem={snapshot.inspectorReaderItem}
            artifacts={snapshot.artifacts}
            gitDiffs={snapshot.gitDiffs}
            openFiles={snapshot.openFiles}
            fileTreeState={snapshot.fileTreeState}
            fileTreeExpandedPaths={snapshot.fileTreeExpandedPaths}
            fileTreeFilterQuery={snapshot.fileTreeFilterQuery}
            activeFilePath={snapshot.activeFilePath}
            workspaceRoot={snapshot.workspaceRoot}
            workspaceRootName={snapshot.workspaceRootName}
            resolveMediaUrl={actions.resolveMediaUrl}
            memories={snapshot.memories}
            inspectorBotProfile={snapshot.inspectorBotProfile}
            inspectorBotLabel={snapshot.inspectorBotLabel}
            learningState={snapshot.learningState}
            learningDetail={snapshot.learningDetail}
            groupMembers={snapshot.groupMembers}
            onSelectTab={actions.onSelectInspectorTab}
            onOpenSubagent={actions.onOpenInspectorSubagent}
            onCloseSubagentDetail={actions.onCloseInspectorSubagent}
            onInterruptSubagent={actions.onInterruptInspectorSubagent}
            onSteerSubagent={actions.onSteerInspectorSubagent}
            onCopySubagentText={actions.onCopyInspectorSubagentText}
            onQuoteSubagentToMain={actions.onQuoteSubagentToMain}
            onOpenSubagentFile={actions.onOpenSubagentFile}
            onOpenItem={actions.onOpenInspectorItem}
            onCloseReader={actions.onCloseInspectorReader}
            onCopyText={actions.onCopyInspectorText}
            onLoadFileTree={actions.onLoadFileTree}
            onToggleFileTreeDir={actions.onToggleFileTreeDir}
            onFilterFileTree={actions.onFilterFileTree}
            onOpenWorkspaceFile={actions.onOpenWorkspaceFile}
            onOpenArtifactFile={actions.onOpenArtifactFile}
            onDownloadInspectorFile={actions.onDownloadInspectorFile}
            onShareInspectorFile={actions.onShareInspectorFile}
            onDownloadArtifacts={actions.onDownloadArtifacts}
            onShareArtifacts={actions.onShareArtifacts}
            onOpenMediaLightbox={actions.onOpenMediaLightbox}
            onEnsureLearning={actions.onEnsureLearning}
            onRefreshLearning={actions.onRefreshLearning}
            onLoadLearningDetail={actions.onLoadLearningDetail}
            onEditLearningNode={actions.onEditLearningNode}
            onDeleteLearningNode={actions.onDeleteLearningNode}
            onInspectSkill={actions.settingsActions.onInspectSkill}
            onNotify={actions.settingsActions.onNotify}
          />
        </div>
      </div>

      <MobileNewChatSheet
        open={snapshot.newChatOpen}
        step={snapshot.newChatStep}
        targetKind={snapshot.newChatTargetKind}
        targetBot={snapshot.newChatTargetBot}
        groupMembers={snapshot.newChatGroupMembers}
        groupName={snapshot.newChatGroupName}
        allProfiles={snapshot.allProfiles}
        projects={snapshot.projects}
        selectedProjectId={snapshot.newChatProjectId}
        gateways={snapshot.gateways}
        selectedGatewayId={snapshot.newChatGatewayId}
        stats={snapshot.newChatStats}
        gatewayConnected={snapshot.gatewayConnected}
        selectedModel={snapshot.selectedModel}
        currentProvider={snapshot.currentProvider}
        availableModels={snapshot.availableModels}
        modelDetails={snapshot.modelDetails}
        attachments={snapshot.attachments}
        dockNotice={snapshot.dockNotice}
        onClose={actions.onCloseNewChat}
        onSetStep={actions.onSetNewChatStep}
        onSelectBot={actions.onSelectNewChatBot}
        onSetGroupMembers={actions.onSetNewChatGroupMembers}
        onSetGroupName={actions.onSetNewChatGroupName}
        onSelectProject={actions.onSelectNewChatProject}
        onRefreshProjects={actions.onRefreshNewChatProjects}
        onSelectGateway={actions.onSelectNewChatGateway}
        onSubmitFirstMessage={actions.onSubmitNewChatMessage}
        onSelectModel={actions.onSelectModel}
        onRefreshModels={actions.onRefreshModels}
        onOpenAttachmentPicker={actions.onOpenAttachmentPicker}
        onRemoveAttachment={actions.onRemoveAttachment}
        forceModelPickerOpen={snapshot.newChatOpen ? modelPickerOpen : false}
        onModelPickerOpenChange={setModelPickerOpen}
        externalModelPicker={true}
        targetPicker={{ open: targetPickerOpen, onOpenChange: setTargetPickerOpen }}
        forceProjectPickerOpen={snapshot.newChatOpen ? projectPickerOpen : false}
        onProjectPickerOpenChange={setProjectPickerOpen}
      />

      <MobileModelPickerSheet
        open={modelPickerOpen}
        selectedModel={snapshot.selectedModel}
        currentProvider={snapshot.currentProvider}
        reasoningLevel={snapshot.reasoningLevel}
        availableModels={snapshot.availableModels}
        modelDetails={snapshot.modelDetails}
        favoriteModels={snapshot.favoriteModels}
        recentModels={snapshot.recentModels}
        onSelectModel={actions.onSelectModel}
        onToggleFavorite={actions.onToggleFavoriteModel}
        onSelectReasoning={actions.onSelectReasoning}
        onClose={() => setModelPickerOpen(false)}
        onRefreshModels={actions.onRefreshModels}
      />

      <MobileApprovalModeSheet
        open={approvalPickerOpen}
        approvalMode={snapshot.approvalMode ?? 'smart'}
        onSelectApprovalMode={(mode) => actions.onSelectApprovalMode?.(mode)}
        onClose={() => setApprovalPickerOpen(false)}
      />

      <MobileSubagentSheet
        sheet={snapshot.subagentSheet}
        isStreaming={snapshot.isStreaming}
        onClose={actions.onCloseSubagentSheet}
        onInterruptTurn={actions.onInterruptTurn}
      />

      {isMobileOnboardingActive ? (
        <MobileOnboardingScreen
          settingsSnapshot={snapshot.settingsSnapshot}
          settingsActions={actions.settingsActions}
          onOpenSettings={actions.onOpenSettings}
        />
      ) : null}

      <MobileSettingsPage
        open={snapshot.settingsOpen}
        subpage={snapshot.settingsSubpage}
        appearancePref={snapshot.appearancePref}
        snapshot={snapshot.settingsSnapshot}
        onClose={actions.onCloseSettings}
        onSelectSubpage={actions.onSelectSettingsSubpage}
        onSetAppearancePreference={actions.onSetAppearancePreference}
        onSetConversationOrgPrefs={
          actions.onSetConversationOrgPrefs ?? actions.settingsActions.onConversationOrgPrefsChange
        }
        onNestedBackStateChange={handleSettingsNestedBackStateChange}
        settingsActions={actions.settingsActions}
      />

      <MobileBotSubpagePanel
        subpage={snapshot.botSubpage}
        settingsSnapshot={snapshot.settingsSnapshot}
        settingsActions={actions.settingsActions}
        onBack={() => actions.onSelectBotSubpage(null)}
        onOpenBotChat={actions.onSelectBot}
        onOpenProviders={() => actions.onOpenSettingsSubpage('providers')}
        onOpenGateway={() => actions.onOpenSettingsSubpage('gateway')}
        learningState={snapshot.learningState}
        learningDetail={snapshot.learningDetail}
        onEnsureLearning={actions.onEnsureLearning}
        onRefreshLearning={actions.onRefreshLearning}
        onLoadLearningDetail={actions.onLoadLearningDetail}
        onEditLearningNode={actions.onEditLearningNode}
        onDeleteLearningNode={actions.onDeleteLearningNode}
        onCopyText={actions.onCopyInspectorText}
        onNestedBackStateChange={handleBotNestedBackStateChange}
      />

      <MobileBotWizardSheet
        settingsSnapshot={snapshot.settingsSnapshot}
        settingsActions={actions.settingsActions}
      />

      {snapshot.mediaLightbox && snapshot.mediaLightbox.items.length > 0 ? (
        <MediaLightbox
          items={snapshot.mediaLightbox.items}
          initialIndex={snapshot.mediaLightbox.initialIndex}
          onClose={() => actions.onCloseMediaLightbox?.()}
          onDownload={actions.onDownloadMediaItem}
          onShare={actions.onShareMediaItem}
          resolveMediaUrl={actions.resolveMediaUrl}
        />
      ) : null}

      {!isMobileOnboardingActive &&
      snapshot.connectionPhase !== undefined &&
      !(snapshot.relaySessionBar && snapshot.relaySessionBar.mode !== 'hidden') &&
      (snapshot.activePane !== 'stage' || snapshot.settingsOpen || snapshot.botSubpage !== null) &&
      !(snapshot.settingsOpen && snapshot.settingsSubpage === 'gateway') ? (
        <div className="m-conn-floating-host">
          <ConnectionStatusPill
            phase={snapshot.connectionPhase}
            attempt={snapshot.connectionReconnectAttempt}
            isAuthError={snapshot.connectionAuthError}
            reason={snapshot.connectionReason}
            layout="floating"
            onRetry={actions.onRetryConnect}
            onOpenSettings={() => actions.onOpenSettingsSubpage('gateway')}
          />
        </div>
      ) : null}

      {activeSheet ? (() => {
        const isActionSheetMainMenu = sheetStep === 'menu' && !renameMode;
        return (
        <ModalShell
          open
          onOpenChange={(next) => {
            if (!next) actions.onCloseActionSheet();
          }}
          portal
          mobileSheet
          hideHeader={isActionSheetMainMenu}
          showClose={false}
          maxHeight="none"
          leading={
            !isActionSheetMainMenu ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                density="mobile"
                aria-label={t('mobile.settings.backAria')}
                onClick={() => {
                  if (renameMode) {
                    setRenameMode(false);
                  } else {
                    setSheetStep('menu');
                    setPendingMoveTarget(null);
                  }
                }}
              >
                <ChevronLeft size={18} />
              </Button>
            ) : undefined
          }
          title={
            renameMode
              ? t('mobile.actionSheet.rename')
              : sheetStep === 'confirm-done'
                ? t('mobile.actionSheet.confirmDoneTitle')
                : sheetStep === 'confirm-delete-session'
                  ? t('ctx.deleteSessionTitle')
                  : sheetStep === 'move-folder'
                    ? t('mobile.actionSheet.moveFolderTitle')
                    : sheetStep === 'new-folder'
                      ? t('mobile.actionSheet.newFolder')
                      : sheetStep === 'confirm-delete-folder'
                        ? t('ctx.confirmDeleteFolderTitle')
                        : activeSheet.title
          }
          srDescription={t('mobile.actionSheet.title')}
          closeAriaLabel={t('mobile.common.close')}
          data-testid="mobile-action-sheet"
          contentClassName="m-bottom-sheet m-action-sheet m-no-swipe"
          bodyClassName="p-0"
          scrollableBody={false}
        >
            {renameMode ? (
              <div className="m-action-sheet__rename">
                <Input
                  type="text"
                  density="mobile"
                  className="m-matte-input"
                  value={renameDraft}
                  placeholder={t('mobile.actionSheet.renamePrompt')}
                  onChange={(e) => setRenameDraft(e.target.value)}
                />
                <div className="m-settings-btn-row">
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="outline"
                    data-testid="mobile-action-rename-cancel"
                    onClick={() => setRenameMode(false)}
                  >
                    {t('mobile.actionSheet.cancel')}
                  </Button>
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="default"
                    data-testid="mobile-action-rename-submit"
                    onClick={() => {
                      const trimmed = renameDraft.trim();
                      if (trimmed) {
                        if (activeSheet.kind === 'folder' && actions.onActionRenameFolder) {
                          actions.onActionRenameFolder(activeSheet.id, trimmed);
                        } else {
                          actions.onActionRename(activeSheet, trimmed);
                        }
                      }
                      actions.onCloseActionSheet();
                    }}
                  >
                    {t('mobile.actionSheet.rename')}
                  </Button>
                </div>
              </div>
            ) : sheetStep === 'confirm-done' ? (
              <div className="m-action-sheet__rename" data-testid="mobile-action-confirm-done">
                <p className="m-action-sheet__confirm-desc">
                  {t('mobile.actionSheet.confirmDoneMessage', { name: activeSheet.title })}
                </p>
                <div className="m-settings-btn-row">
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="outline"
                    onClick={() => setSheetStep('menu')}
                  >
                    {t('mobile.actionSheet.cancel')}
                  </Button>
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="default"
                    data-testid="mobile-action-confirm-done-btn"
                    onClick={() => {
                      if (actions.onActionMarkDone) {
                        actions.onActionMarkDone(activeSheet);
                      } else {
                        actions.onActionArchive(activeSheet);
                      }
                      setSheetStep('menu');
                      actions.onCloseActionSheet();
                    }}
                  >
                    {t('mobile.actionSheet.confirmDoneBtn')}
                  </Button>
                </div>
              </div>
            ) : sheetStep === 'confirm-delete-session' ? (
              <div className="m-action-sheet__rename" data-testid="mobile-action-confirm-delete-session">
                <div className="m-action-sheet__confirm-row">
                  <span className="m-action-sheet__warn-icon" aria-hidden="true">
                    <AlertTriangle size={16} />
                  </span>
                  <p className="m-action-sheet__confirm-desc">
                    {t('ctx.confirmDeleteSession', { name: activeSheet.title })}
                  </p>
                </div>
                <div className="m-settings-btn-row">
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="outline"
                    data-testid="mobile-action-confirm-delete-session-cancel"
                    onClick={() => setSheetStep('menu')}
                  >
                    {t('mobile.actionSheet.cancel')}
                  </Button>
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="destructive"
                    data-testid="mobile-action-confirm-delete-session-btn"
                    onClick={() => {
                      actions.onActionDelete(activeSheet);
                      setSheetStep('menu');
                      actions.onCloseActionSheet();
                    }}
                  >
                    {t('mobile.actionSheet.delete')}
                  </Button>
                </div>
              </div>
            ) : sheetStep === 'confirm-delete-folder' ? (
              <div className="m-action-sheet__rename" data-testid="mobile-action-confirm-delete-folder">
                <div className="m-action-sheet__confirm-row">
                  <span className="m-action-sheet__warn-icon" aria-hidden="true">
                    <AlertTriangle size={16} />
                  </span>
                  <p className="m-action-sheet__confirm-desc">
                    {t('mobile.actionSheet.confirmDeleteFolder', { name: activeSheet.title })}
                  </p>
                </div>
                <div className="m-settings-btn-row">
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="outline"
                    onClick={() => setSheetStep('menu')}
                  >
                    {t('mobile.actionSheet.cancel')}
                  </Button>
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="destructive"
                    data-testid="mobile-action-confirm-delete-folder-btn"
                    onClick={() => {
                      actions.onActionDeleteFolder?.(activeSheet.id);
                      setSheetStep('menu');
                      actions.onCloseActionSheet();
                    }}
                  >
                    {t('mobile.actionSheet.deleteFolder')}
                  </Button>
                </div>
              </div>
            ) : sheetStep === 'new-folder' ? (
              <div className="m-action-sheet__rename" data-testid="mobile-action-new-folder">
                <Input
                  type="text"
                  density="mobile"
                  className="m-matte-input"
                  value={folderNameDraft}
                  placeholder={t('ctx.folderNamePrompt')}
                  onChange={(e) => setFolderNameDraft(e.target.value)}
                />
                <div className="m-settings-btn-row">
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="outline"
                    onClick={() => {
                      setPendingMoveTarget(null);
                      setSheetStep('menu');
                    }}
                  >
                    {t('mobile.actionSheet.cancel')}
                  </Button>
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    variant="default"
                    data-testid="mobile-action-new-folder-submit"
                    disabled={!folderNameDraft.trim()}
                    onClick={() => {
                      const trimmed = folderNameDraft.trim();
                      if (trimmed) {
                        actions.onActionCreateFolder?.(trimmed, pendingMoveTarget);
                      }
                      setPendingMoveTarget(null);
                      setSheetStep('menu');
                      actions.onCloseActionSheet();
                    }}
                  >
                    {t('mobile.actionSheet.newFolder')}
                  </Button>
                </div>
              </div>
            ) : sheetStep === 'move-folder' ? (
              (() => {
                const moveProjects = (snapshot.projects || []).filter((proj) => !proj.archived && Boolean(proj.id));
                const moveFolders = snapshot.folders || [];
                return (
                  <div className="m-action-sheet__groups" data-testid="mobile-action-move-folder">
                    {moveProjects.length > 0 || moveFolders.length > 0 ? (
                      <div className="m-menu-card">
                        {moveProjects.map((proj) => {
                          const containerId = proj.id.startsWith('prj:') ? proj.id : `prj:${proj.id}`;
                          const selected = activeSheet.currentContainerId === containerId;
                          return (
                            <button
                              key={containerId}
                              type="button"
                              className="m-sheet-option"
                              data-active={selected ? 'true' : 'false'}
                              data-folder-target={containerId}
                              onClick={() => {
                                actions.onActionMoveToFolder?.(activeSheet, containerId);
                                actions.onCloseActionSheet();
                              }}
                            >
                              <FolderGit2 size={16} aria-hidden="true" />
                              <span className="m-sheet-option__title">{proj.name}</span>
                              {selected ? <Check size={16} className="m-sheet-option__check" /> : null}
                            </button>
                          );
                        })}
                        {moveFolders.map((folder) => {
                          const selected = activeSheet.currentContainerId === folder.id;
                          return (
                            <button
                              key={folder.id}
                              type="button"
                              className="m-sheet-option"
                              data-active={selected ? 'true' : 'false'}
                              data-folder-target={folder.id}
                              onClick={() => {
                                actions.onActionMoveToFolder?.(activeSheet, folder.id);
                                actions.onCloseActionSheet();
                              }}
                            >
                              <Folder size={16} aria-hidden="true" />
                              <span className="m-sheet-option__title">{folder.name}</span>
                              {selected ? <Check size={16} className="m-sheet-option__check" /> : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    <div className="m-menu-card">
                      {activeSheet.currentContainerId ? (
                        <button
                          type="button"
                          className="m-sheet-option"
                          onClick={() => {
                            actions.onActionMoveToFolder?.(activeSheet, null);
                            actions.onCloseActionSheet();
                          }}
                        >
                          <X size={16} aria-hidden="true" />
                          <span className="m-sheet-option__title">{t('mobile.actionSheet.removeFromFolder')}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="m-sheet-option"
                        data-sheet-action="move-create-folder"
                        onClick={() => {
                          setPendingMoveTarget(activeSheet);
                          setFolderNameDraft('');
                          setSheetStep('new-folder');
                        }}
                      >
                        <FolderPlus size={16} aria-hidden="true" />
                        <span className="m-sheet-option__title">{t('mobile.actionSheet.newFolder')}</span>
                        <ChevronRight size={16} className="m-sheet-option__chevron" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="m-action-sheet__groups">
                <div className="m-menu-card">
                  {activeSheet.kind !== 'folder' ? (
                    <button
                      type="button"
                      className="m-sheet-option"
                      data-sheet-action="open"
                      onClick={() => {
                        actions.onActionOpen(activeSheet);
                        actions.onCloseActionSheet();
                      }}
                    >
                      <ExternalLink size={16} aria-hidden="true" />
                      <span className="m-sheet-option__title">{t('mobile.actionSheet.open')}</span>
                    </button>
                  ) : null}

                  {activeSheet.kind !== 'bot' ? (
                    <button
                      type="button"
                      className="m-sheet-option"
                      data-sheet-action="rename"
                      onClick={() => setRenameMode(true)}
                    >
                      <Pencil size={16} aria-hidden="true" />
                      <span className="m-sheet-option__title">
                        {activeSheet.kind === 'folder'
                          ? t('mobile.actionSheet.renameFolder')
                          : t('mobile.actionSheet.rename')}
                      </span>
                    </button>
                  ) : null}

                  {activeSheet.kind === 'session' ? (
                    <button
                      type="button"
                      className="m-sheet-option"
                      data-sheet-action="pin"
                      onClick={() => {
                        actions.onActionPin(activeSheet);
                        actions.onCloseActionSheet();
                      }}
                    >
                      <Pin size={16} aria-hidden="true" />
                      <span className="m-sheet-option__title">{t('mobile.actionSheet.pin')}</span>
                    </button>
                  ) : null}

                  {activeSheet.kind === 'folder' ? (
                    <button
                      type="button"
                      className="m-sheet-option"
                      data-sheet-action="new-folder"
                      onClick={() => {
                        setPendingMoveTarget(null);
                        setFolderNameDraft('');
                        setSheetStep('new-folder');
                      }}
                    >
                      <FolderPlus size={16} aria-hidden="true" />
                      <span className="m-sheet-option__title">{t('mobile.actionSheet.newFolder')}</span>
                      <ChevronRight size={16} className="m-sheet-option__chevron" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                {activeSheet.kind === 'session' || activeSheet.kind === 'group' ? (
                  <div className="m-menu-card">
                    {!activeSheet.isDone ? (
                      <button
                        type="button"
                        className="m-sheet-option"
                        data-sheet-action="mark-done"
                        onClick={() => setSheetStep('confirm-done')}
                      >
                        <Check size={16} aria-hidden="true" />
                        <span className="m-sheet-option__title">{t('mobile.actionSheet.markDone')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="m-sheet-option"
                        data-sheet-action="restore-done"
                        onClick={() => {
                          if (actions.onActionRestoreDone) {
                            actions.onActionRestoreDone(activeSheet);
                          } else {
                            actions.onActionArchive(activeSheet);
                          }
                          actions.onCloseActionSheet();
                        }}
                      >
                        <RotateCcw size={16} aria-hidden="true" />
                        <span className="m-sheet-option__title">{t('mobile.actionSheet.restoreActive')}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="m-sheet-option"
                      data-sheet-action="move-folder"
                      onClick={() => setSheetStep('move-folder')}
                    >
                      <FolderInput size={16} aria-hidden="true" />
                      <span className="m-sheet-option__title">{t('mobile.actionSheet.moveToFolder')}</span>
                      <ChevronRight size={16} className="m-sheet-option__chevron" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className="m-sheet-option"
                      data-sheet-action="new-folder"
                      onClick={() => {
                        setPendingMoveTarget(null);
                        setFolderNameDraft('');
                        setSheetStep('new-folder');
                      }}
                    >
                      <FolderPlus size={16} aria-hidden="true" />
                      <span className="m-sheet-option__title">{t('mobile.actionSheet.newFolder')}</span>
                      <ChevronRight size={16} className="m-sheet-option__chevron" aria-hidden="true" />
                    </button>
                  </div>
                ) : null}

                {activeSheet.kind !== 'bot' ? (
                  <div className="m-menu-card">
                    {activeSheet.kind === 'session' ? (
                      <button
                        type="button"
                        className="m-sheet-option m-sheet-option--danger"
                        data-sheet-action="delete"
                        onClick={() => setSheetStep('confirm-delete-session')}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                        <span className="m-sheet-option__title">{t('mobile.actionSheet.delete')}</span>
                      </button>
                    ) : activeSheet.kind === 'group' ? (
                      <button
                        type="button"
                        className="m-sheet-option m-sheet-option--danger"
                        data-sheet-action="disband"
                        onClick={() => {
                          actions.onActionDisband(activeSheet);
                          actions.onCloseActionSheet();
                        }}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                        <span className="m-sheet-option__title">{t('mobile.actionSheet.disband')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="m-sheet-option m-sheet-option--danger"
                        data-sheet-action="delete-folder"
                        onClick={() => setSheetStep('confirm-delete-folder')}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                        <span className="m-sheet-option__title">{t('mobile.actionSheet.deleteFolder')}</span>
                      </button>
                    )}
                  </div>
                ) : null}

                {activeSheet.kind === 'bot' ? (
                  <div className="m-action-sheet__protected">
                    <ShieldAlert size={15} aria-hidden="true" />
                    <span>{t('mobile.actionSheet.protectedHint')}</span>
                  </div>
                ) : null}
              </div>
            )}
        </ModalShell>
        );
      })() : null}
      {snapshot.relayLimitModal?.open ? (
        <RelayClientLimitModal {...snapshot.relayLimitModal} mobileSheet portal />
      ) : null}
    </div>
  );
}

export interface MobileWorkspaceMount {
  update: () => void;
  unmount: () => void;
}

/**
 * 移动端表现壳单根挂载桥：宿主只推新快照，保持 `#conversation-stream` 与内部节点引用稳定。
 */
export function mountMobileWorkspaceShell(
  host: HTMLElement,
  getSnapshot: () => MobileWorkspaceSnapshot,
  actions: MobileWorkspaceActions,
  createRootFn: (container: Element | DocumentFragment) => Pick<Root, 'render' | 'unmount'> = createRoot,
): MobileWorkspaceMount {
  if (!host || !host.isConnected) {
    throw new Error('Mobile workspace host must be connected before mounting');
  }
  const root = createRootFn(host);
  const renderShell = (): void => {
    root.render(<MobileWorkspaceShell snapshot={getSnapshot()} actions={actions} />);
  };
  renderShell();
  return {
    update: renderShell,
    unmount: () => root.unmount(),
  };
}
