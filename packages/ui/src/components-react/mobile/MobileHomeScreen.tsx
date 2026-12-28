/**
 * 移动端首屏：对话列表 + Bot Hub 双视图切换与悬浮顶栏 (MobileHomeScreen)
 *
 * 【设计意图 (Why)】
 *   1. 顶部全面取消传统实底矩形顶栏，升级为高透气“悬浮胶囊控制群”：
 *      - 左上悬浮胶囊切换器：[对话气泡] ⇄ [4点 Bot Hub 图标]；
 *      - 右上悬浮圆形按钮群：在「对话」页呈现 [搜索] [+] [设置]；在「Bot」页呈现 [新建 Bot +] [设置]；
 *   2. 「对话」页维持三段无分割线可折叠列表（智能体 / 群聊 / 普通会话）与统一 `MobileEntityRow`；
 *   3. 「Bot」页承接专职数字员工中心 `MobileBotHubScreen`（跨网关目录 + 分组能力菜单）。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 顶部悬浮控制群位于内容上方，所有滚动区必须预留顶部安全距离，且控制胶囊与分段按钮须声明 `.m-no-swipe` 与 `>=44px` 热区；
 *   2. 禁止用 `--panel` 叠压白底卡片造成浅色模式 `jade-white` 对比丢失。
 *
 * 【约束与规则 (Rules)】
 *   - 严格三态会话隔离（Bot / 群聊 / 普通会话）与 i18n 全覆盖。
 */

import * as React from 'react';
import type { BackgroundWaitingSummary, GatewayConnectionPhase, LearningLoadState } from '@hermes-flux/core';
import { Bot, CalendarClock, CheckCircle2, ChevronRight, SquareCheckBig, Folder, MessagesSquare, Plus, Search, Settings, Users } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { renderBotAvatar, renderGroupCollageAvatar } from '../../utils/botAvatar.js';
import { ActivityIndicator } from '../primitives/ActivityIndicator.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { buildEntityGatewayBadge, type LeftRailProfile } from '../leftRailModel.js';
import { hasPendingAppUpdate, type SettingsActions, type SettingsSnapshot } from '../settings/settingsModel.js';
import type {
  MobileBotSubpage,
  MobileHomeContainerEntryVM,
  MobileHomeModel,
  MobileHomeTab,
  MobileOrgContainerSectionVM,
} from './mobileShellModel.js';
import { MobileEntityRow } from './MobileEntityRow.js';
import { MobileBotHubScreen } from './MobileBotHubScreen.js';
import { MobileFloatingBackBar } from './MobileMenuPrimitives.js';
import {
  MobileAutomationScreen,
  type MobileAutomationOverlayState,
} from '../automation/MobileAutomationScreen.js';
import type { AutomationDashboardActions, AutomationDashboardSnapshot } from '../automation/types.js';
import { KanbanWorkspace } from '../kanban/KanbanWorkspace.js';
import type { KanbanMobileOverlayState, KanbanWorkspaceActions, KanbanWorkspaceSnapshot } from '../kanban/types.js';
import type { MobileActionSheetState, MobileModelOption } from './types.js';

export interface MobileHomeScreenProps {
  homeTab: MobileHomeTab;
  model: MobileHomeModel;
  allProfiles: LeftRailProfile[];
  groupAvatars: LeftRailProfile[];
  activeBotName: string;
  gatewayConnected: boolean;
  gatewayConnecting: boolean;
  connectionPhase?: GatewayConnectionPhase;
  searchOpen: boolean;
  settingsSnapshot: SettingsSnapshot;
  modelDetails: MobileModelOption[];
  learningState?: LearningLoadState;
  hubDetailBack?: React.MutableRefObject<(() => void) | null>;
  onSelectHomeTab: (tab: MobileHomeTab) => void;
  onSelectBotSubpage: (subpage: Exclude<MobileBotSubpage, null>) => void;
  onOpenSettings: () => void;
  onOpenSettingsGateway: () => void;
  onOpenSearch: () => void;
  onCloseSearch: () => void;
  onSearchChange: (value: string) => void;
  onOpenNewChat: () => void;
  onToggleSection: (section: 'bots' | 'groups' | 'sessions') => void;
  onToggleContainer?: (containerId: string) => void;
  onToggleDoneSection?: () => void;
  onRetryDoneSection?: () => void;
  onSelectBot: (botName: string, gatewayId?: string) => void;
  onSelectGroup: (roomId: string, gatewayId?: string) => void;
  onSelectSession: (sessionId: string, botName?: string, gatewayId?: string) => void;
  onOpenActionSheet: (sheet: MobileActionSheetState) => void;
  onHapticSelection?: () => void;
  settingsActions: SettingsActions;
  backgroundWaitingSummaries?: readonly BackgroundWaitingSummary[];
  resolveWaitingEntityLabel?: (summary: BackgroundWaitingSummary) => string;
  onSelectWaitingSummary?: (summary: BackgroundWaitingSummary) => void;
  automationSnapshot?: AutomationDashboardSnapshot;
  automationActions?: AutomationDashboardActions;
  automationOverlay?: MobileAutomationOverlayState;
  onChangeAutomationOverlay?: (next: MobileAutomationOverlayState) => void;
  onOpenBotAutomation?: (botName: string, gatewayId?: string) => void;
  kanbanSnapshot?: KanbanWorkspaceSnapshot;
  kanbanActions?: KanbanWorkspaceActions;
  kanbanOverlay?: KanbanMobileOverlayState;
  onChangeKanbanOverlay?: (next: KanbanMobileOverlayState) => void;
  hubMenuOpen?: boolean;
  onChangeHubMenuOpen?: (open: boolean) => void;
}

const FOLDER_LONG_PRESS_MS = 480;
const FOLDER_MOVE_CANCEL_PX = 8;

/** 支持短按折叠、长按或右键打开操作菜单的移动端容器标题栏。 */
function MobileContainerHeader({
  bucket,
  onToggle,
  onLongPress,
}: {
  bucket: MobileOrgContainerSectionVM;
  onToggle: () => void;
  onLongPress?: () => void;
}): React.ReactElement {
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPosRef = React.useRef<{ x: number; y: number } | null>(null);
  const longPressedRef = React.useRef(false);

  const clearTimer = (): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  React.useEffect(() => clearTimer, []);

  return (
    <button
      type="button"
      className="m-section__header"
      aria-expanded={bucket.effectiveExpanded}
      onClick={() => {
        if (longPressedRef.current) {
          longPressedRef.current = false;
          return;
        }
        onToggle();
      }}
      onContextMenu={
        onLongPress
          ? (event) => {
              event.preventDefault();
              onLongPress();
            }
          : undefined
      }
      onPointerDown={
        onLongPress
          ? (event) => {
              if (event.button !== 0 && event.pointerType === 'mouse') return;
              longPressedRef.current = false;
              startPosRef.current = { x: event.clientX, y: event.clientY };
              clearTimer();
              timerRef.current = setTimeout(() => {
                longPressedRef.current = true;
                onLongPress();
              }, FOLDER_LONG_PRESS_MS);
            }
          : undefined
      }
      onPointerMove={
        onLongPress
          ? (event) => {
              if (!startPosRef.current || timerRef.current === null) return;
              const dx = event.clientX - startPosRef.current.x;
              const dy = event.clientY - startPosRef.current.y;
              if (Math.hypot(dx, dy) > FOLDER_MOVE_CANCEL_PX) {
                clearTimer();
              }
            }
          : undefined
      }
      onPointerUp={clearTimer}
      onPointerCancel={clearTimer}
    >
      <span className="m-section__title"><Folder size={15} aria-hidden="true" />{bucket.name}</span>
      <span className="m-section__tail">
        <ChevronRight size={14} className="m-section__chevron" aria-hidden="true" />
      </span>
    </button>
  );
}

/** 4 点棱形排列的 Bot Hub 图标（对齐参考图左上角分段开关形态） */
function BotHubDotsIcon(): React.ReactElement {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="5.5" r="2.2" />
      <circle cx="5.5" cy="12" r="2.2" />
      <circle cx="18.5" cy="12" r="2.2" />
      <circle cx="12" cy="18.5" r="2.2" />
    </svg>
  );
}

export function MobileHomeScreen({
  homeTab,
  model,
  allProfiles,
  groupAvatars,
  activeBotName,
  gatewayConnected,
  gatewayConnecting,
  connectionPhase,
  searchOpen,
  settingsSnapshot,
  modelDetails,
  learningState,
  hubDetailBack,
  onSelectHomeTab,
  onSelectBotSubpage,
  onOpenSettings,
  onOpenSettingsGateway,
  onOpenSearch,
  onCloseSearch,
  onSearchChange,
  onOpenNewChat,
  onToggleSection,
  onToggleContainer,
  onToggleDoneSection,
  onRetryDoneSection,
  onSelectBot,
  onSelectGroup,
  onSelectSession,
  onOpenActionSheet,
  onHapticSelection,
  settingsActions,
  backgroundWaitingSummaries = [],
  resolveWaitingEntityLabel,
  onSelectWaitingSummary,
  automationSnapshot,
  automationActions,
  automationOverlay = null,
  onChangeAutomationOverlay,
  onOpenBotAutomation,
  kanbanSnapshot,
  kanbanActions,
  kanbanOverlay = null,
  onChangeKanbanOverlay,
  hubMenuOpen,
  onChangeHubMenuOpen,
}: MobileHomeScreenProps): React.ReactElement {
  const hasAppUpdate = hasPendingAppUpdate(settingsSnapshot?.appUpdate);
  const hasPluginUpdate = Boolean(
    settingsSnapshot?.pluginUpdateSummary?.hasUpdates ||
      settingsSnapshot?.gateways?.some((gw) => gw.pluginUpdate?.updateAvailable),
  );
  const hasAnyUpdate = hasAppUpdate || hasPluginUpdate;
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const [localOverlay, setLocalOverlay] = React.useState<MobileAutomationOverlayState>(null);
  const [localHubMenuOpen, setLocalHubMenuOpen] = React.useState(false);
  const effectiveOverlay = onChangeAutomationOverlay ? automationOverlay : localOverlay;
  const setEffectiveOverlay = onChangeAutomationOverlay ?? setLocalOverlay;
  const effectiveHubMenuOpen = hubMenuOpen !== undefined ? hubMenuOpen : localHubMenuOpen;
  const setEffectiveHubMenuOpen = onChangeHubMenuOpen ?? setLocalHubMenuOpen;

  const fallbackAutomationSnapshot: AutomationDashboardSnapshot = React.useMemo(
    () =>
      automationSnapshot ?? {
        isOpen: true,
        activeTab: 'jobs',
        gatewayConnected,
        profileFilter: 'all',
        profiles: allProfiles.map((p) => ({
          id: p.name,
          displayName: p.displayName || p.name,
          avatar: p.avatar,
          isDefault: p.isDefault,
        })),
        jobsState: { status: 'ready', data: [] },
        blueprintsState: { status: 'ready', data: [] },
        runStatesByJobId: {},
        pendingJobIds: [],
      },
    [automationSnapshot, gatewayConnected, allProfiles],
  );

  const fallbackAutomationActions: AutomationDashboardActions = React.useMemo(
    () =>
      automationActions ?? {
        onClose: () => onSelectHomeTab('chats'),
        onOpenGatewaySettings: onOpenSettingsGateway,
        onRefresh: () => {},
        onCreateJob: async () => ({ ok: false }),
        onTogglePauseJob: async () => ({ ok: false }),
        onDeleteJob: async () => ({ ok: false }),
        onRunJobNow: async () => ({ ok: false }),
        onPrefillChatCommand: () => {},
        onCopyText: async () => false,
        onNotify: () => {},
      },
    [automationActions, onSelectHomeTab, onOpenSettingsGateway],
  );

  const automationJobs =
    fallbackAutomationSnapshot.jobsState.status === 'ready'
      ? fallbackAutomationSnapshot.jobsState.data
      : [];
  const activeBotCronCount = React.useMemo(() => {
    const viewBotId = settingsSnapshot?.botManagement?.activeBotId || activeBotName;
    if (!viewBotId || (!fallbackAutomationSnapshot.aggregate && fallbackAutomationSnapshot.selectedGatewayId && settingsSnapshot?.selectedGatewayId &&
        settingsSnapshot?.selectedGatewayId !== fallbackAutomationSnapshot.selectedGatewayId)) return 0;
    const lower = viewBotId.toLowerCase();
    return automationJobs.filter((j) => j.enabled && j.profile.toLowerCase() === lower && (!j.gatewayId || j.gatewayId === (settingsSnapshot?.selectedGatewayId || fallbackAutomationSnapshot.selectedGatewayId))).length;
  }, [automationJobs, fallbackAutomationSnapshot.aggregate, fallbackAutomationSnapshot.selectedGatewayId, settingsSnapshot?.selectedGatewayId, settingsSnapshot?.botManagement?.activeBotId, activeBotName]);

  const activeAutomationCount = React.useMemo(
    () => automationJobs.filter((j) => j.enabled).length,
    [automationJobs],
  );
  const kanbanTasks =
    kanbanSnapshot?.tasksState.status === 'ready' ? kanbanSnapshot.tasksState.data : [];
  const kanbanMeta = React.useMemo(() => {
    const review = kanbanTasks.filter((item) => item.status === 'review').length;
    const blocked = kanbanTasks.filter((item) => item.status === 'blocked').length;
    const active = kanbanTasks.filter(
      (item) => item.status === 'backlog' || item.status === 'ready' || item.status === 'running',
    ).length;
    if (review > 0 && blocked > 0) return t('kanban.summaryReviewBlocked', { review, blocked });
    if (review > 0) return t('kanban.summaryReview', { count: review });
    if (blocked > 0) return t('kanban.summaryBlocked', { count: blocked });
    return t('kanban.summaryActive', { count: active });
  }, [kanbanTasks]);
  const botsCount = settingsSnapshot?.botManagement?.roster?.length || allProfiles.length;

  React.useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const {
    botsSection,
    projectSections = [],
    folderSections = [],
    groupsSection,
    sessionsSection,
    doneSection,
  } = model;
  const showDone = model.showDoneSection ?? false;
  const showRowSubtitle = model.showRowSubtitle === true;
  const avatarSize = showRowSubtitle ? 40 : 32;

  const renderOrgRow = (row: MobileHomeContainerEntryVM, keyPrefix: string): React.ReactElement => {
    if (row.kind === 'group') {
      return (
        <MobileEntityRow
          key={`${keyPrefix}-group-${row.gatewayId || 'default'}-${row.id}`}
          kind="group"
          entityId={row.id}
          title={row.title}
          subtitle={row.subtitle || t('mobile.home.groupMembersCount', { count: row.members.length })}
          showRowSubtitle={showRowSubtitle}
          timeText={row.timeText}
          avatarHtml={renderGroupCollageAvatar(row.members, groupAvatars, avatarSize, row.gatewayId)}
          isActive={false}
          gatewayBadge={buildEntityGatewayBadge(
            model.isMultiGateway && model.showGatewayBadge,
            row.gatewayLabel,
            row.gatewayOffline,
            row.crossGateway,
          )}
          gatewayOffline={Boolean(model.isMultiGateway && row.gatewayOffline)}
          activityState={row.activityState}
          waitingReason={row.waitingReason}
          activityTransition={row.activityTransition}
          activityTransitionToken={row.activityTransitionToken}
          onSelect={() => onSelectGroup(row.id, row.gatewayId)}
          onLongPress={() =>
            onOpenActionSheet({
              kind: 'group',
              id: row.id,
              title: row.title,
              gatewayId: row.gatewayId,
              isDone: row.isDone,
              currentContainerId: row.containerId ?? null,
            })
          }
        />
      );
    }
    return (
      <MobileEntityRow
        key={`${keyPrefix}-session-${row.gatewayId || 'default'}-${row.ownerBotName || 'default'}-${row.id}`}
        kind="session"
        entityId={row.id}
        title={row.title}
        subtitle={row.subtitle}
        showRowSubtitle={showRowSubtitle}
        timeText={row.timeText}
        avatarHtml={renderBotAvatar(
          row.ownerBotName,
          row.ownerBotDisplayName,
          row.ownerAvatarUrl,
          avatarSize,
          'circle',
        )}
        isActive={false}
        isPinned={row.isPinned}
        gatewayBadge={buildEntityGatewayBadge(model.isMultiGateway && model.showGatewayBadge, row.gatewayLabel, row.gatewayOffline)}
        gatewayOffline={Boolean(model.isMultiGateway && row.gatewayOffline)}
        activityState={row.activityState}
        waitingReason={row.waitingReason}
        activityTransition={row.activityTransition}
        activityTransitionToken={row.activityTransitionToken}
        onSelect={() => onSelectSession(row.id, row.ownerBotName, row.gatewayId)}
        onLongPress={() =>
          onOpenActionSheet({
            kind: 'session',
            id: row.id,
            title: row.title,
            botName: row.actionProfile,
            gatewayId: row.gatewayId,
            isDone: row.isDone,
            currentContainerId: row.containerId ?? null,
            hasCwdProjectMatch: row.hasCwdProjectMatch,
          })
        }
      />
    );
  };

  return (
    <section className="m-pane m-home" aria-label={t('mobile.section.sessions')}>
      {homeTab === 'bots' || homeTab === 'kanban' ? null : homeTab === 'automation' ? fallbackAutomationSnapshot.aggregate ? null : (
        <MobileFloatingBackBar
          title={t('automation.title')}
          backAriaLabel={t('automation.backToChatsAria')}
          backTestId="mobile-automation-back-btn"
          onBack={() => onSelectHomeTab('chats')}
          rightAction={
            <Button
              type="button"
              variant="ghost"
              size="icon"
              density="mobile"
              className="m-float-circle-btn rounded-full"
              data-testid="mobile-automation-create-trigger"
              aria-label={t('automation.newJobBtn')}
              onClick={() => setEffectiveOverlay({ kind: 'create' })}
            >
              <Plus size={20} strokeWidth={1.95} />
            </Button>
          }
        />
      ) : (
        <header className="m-float-topbar">
          {searchOpen ? (
            <div className="m-float-search-bar m-no-swipe">
              <Search size={16} className="m-home__search-icon" aria-hidden="true" />
              <Input
                ref={searchInputRef}
                type="search"
                variant="ghost"
                density="mobile"
                className="m-home__search-input"
                value={model.searchQuery}
                placeholder={t('mobile.home.searchPlaceholder')}
                onChange={(e) => onSearchChange(e.target.value)}
              />
              <Button
                type="button"
                variant="ghost"
                size="action"
                density="mobile"
                className="m-home__search-cancel"
                onClick={onCloseSearch}
              >
                {t('mobile.home.cancelSearch')}
              </Button>
            </div>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                density="mobile"
                className="m-float-circle-btn m-no-swipe rounded-full"
                data-testid="mobile-hub-menu-trigger"
                data-active={effectiveHubMenuOpen ? 'true' : 'false'}
                aria-label={t('automation.hubMenuAria')}
                aria-haspopup="menu"
                aria-expanded={effectiveHubMenuOpen}
                onClick={() => setEffectiveHubMenuOpen(!effectiveHubMenuOpen)}
              >
                <BotHubDotsIcon />
              </Button>

              <div className="m-float-topbar__right m-no-swipe">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  density="mobile"
                  className="m-float-circle-btn rounded-full"
                  data-testid="mobile-search-trigger"
                  aria-label={t('mobile.home.searchAria')}
                  onClick={() => {
                    setEffectiveHubMenuOpen(false);
                    onOpenSearch();
                  }}
                >
                  <Search size={18} strokeWidth={1.85} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  density="mobile"
                  className="m-float-circle-btn rounded-full"
                  data-testid="mobile-new-chat-trigger"
                  aria-label={t('mobile.home.newChatAria')}
                  onClick={() => {
                    setEffectiveHubMenuOpen(false);
                    onOpenNewChat();
                  }}
                >
                  <Plus size={20} strokeWidth={1.95} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  density="mobile"
                  className="m-float-circle-btn rounded-full"
                  data-testid="mobile-settings-trigger"
                  aria-label={hasAnyUpdate ? t('mobile.home.settingsUpdateAria') : t('mobile.home.settingsAria')}
                  onClick={() => {
                    setEffectiveHubMenuOpen(false);
                    onOpenSettings();
                  }}
                >
                  <Settings size={18} strokeWidth={1.85} />
                  {hasAnyUpdate ? (
                    <span
                      className="m-float-circle-btn__update-dot"
                      data-testid="mobile-settings-update-dot"
                      aria-hidden="true"
                    />
                  ) : null}
                </Button>
              </div>
            </>
          )}
        </header>
      )}

      {homeTab === 'chats' && effectiveHubMenuOpen ? (
        <>
          <div
            className="m-hub-menu-backdrop m-no-swipe"
            data-testid="mobile-hub-menu-backdrop"
            onClick={() => setEffectiveHubMenuOpen(false)}
          />
          <nav
            className="m-hub-menu-popover m-no-swipe"
            data-gesture-ignore="pan-x"
            data-testid="mobile-hub-menu-popover"
            role="menu"
            aria-label={t('automation.hubMenuAria')}
          >
            <button
              type="button"
              role="menuitem"
              className="m-hub-menu-item"
              data-testid="mobile-hub-menu-bots"
              onClick={() => {
                setEffectiveHubMenuOpen(false);
                onSelectHomeTab('bots');
              }}
            >
              <span className="m-hub-menu-item__icon" aria-hidden="true">
                <Bot size={18} strokeWidth={1.85} />
              </span>
              <span className="m-hub-menu-item__title">{t('mobile.home.tabBots')}</span>
              <span className="m-hub-menu-item__meta">
                {t('automation.hubMenuBotsSummary', { count: String(botsCount) })}
              </span>
              <ChevronRight size={15} className="m-hub-menu-item__chevron" aria-hidden="true" />
            </button>

            <button
              type="button"
              role="menuitem"
              className="m-hub-menu-item"
              data-testid="mobile-hub-menu-automation"
              onClick={() => {
                setEffectiveHubMenuOpen(false);
                fallbackAutomationActions.onSelectProfileFilter?.('all');
                onSelectHomeTab('automation');
              }}
            >
              <span className="m-hub-menu-item__icon" aria-hidden="true">
                <CalendarClock size={18} strokeWidth={1.85} />
              </span>
              <span className="m-hub-menu-item__title">{t('automation.navLabel')}</span>
              <span className="m-hub-menu-item__meta">
                {activeAutomationCount > 0
                  ? t('automation.hubMenuJobsActive', { count: String(activeAutomationCount) })
                  : t('automation.hubMenuBlueprints')}
              </span>
              <ChevronRight size={15} className="m-hub-menu-item__chevron" aria-hidden="true" />
            </button>

            <Button
              type="button"
              role="menuitem"
              variant="ghost"
              density="mobile"
              fullWidth
              className="m-hub-menu-item justify-start"
              data-testid="mobile-hub-menu-kanban"
              onClick={() => {
                setEffectiveHubMenuOpen(false);
                onSelectHomeTab('kanban');
              }}
            >
              <span className="m-hub-menu-item__icon" aria-hidden="true">
                <SquareCheckBig size={18} strokeWidth={1.85} />
              </span>
              <span className="m-hub-menu-item__title">{t('kanban.navLabel')}</span>
              <span className="m-hub-menu-item__meta">{kanbanMeta}</span>
              <ChevronRight size={15} className="m-hub-menu-item__chevron" aria-hidden="true" />
            </Button>
          </nav>
        </>
      ) : null}

      {homeTab === 'bots' ? (
        <MobileBotHubScreen
          key="bots"
          detailBack={hubDetailBack}
          onBackToChats={() => onSelectHomeTab('chats')}
          allProfiles={allProfiles}
          activeBotName={activeBotName}
          gatewayConnected={gatewayConnected}
          connectionPhase={connectionPhase}
          settingsSnapshot={settingsSnapshot}
          modelDetails={modelDetails}
          learningState={learningState}
          onSelectBotSubpage={onSelectBotSubpage}
          onOpenBotChat={onSelectBot}
          onOpenSettingsGateway={onOpenSettingsGateway}
          onOpenBotAutomation={onOpenBotAutomation}
          botCronCount={activeBotCronCount}
          onHapticSelection={onHapticSelection}
          settingsActions={settingsActions}
        />
      ) : homeTab === 'kanban' && kanbanSnapshot && kanbanActions ? (
        <KanbanWorkspace
          key="kanban"
          mobile
          snapshot={kanbanSnapshot}
          actions={{ ...kanbanActions, onClose: () => onSelectHomeTab('chats') }}
          overlay={kanbanOverlay}
          onChangeOverlay={onChangeKanbanOverlay}
        />
      ) : homeTab === 'automation' ? (
        <MobileAutomationScreen
          key="automation"
          snapshot={fallbackAutomationSnapshot}
          actions={fallbackAutomationSnapshot.aggregate ? {...fallbackAutomationActions,onClose:()=>onSelectHomeTab('chats')} : fallbackAutomationActions}
          overlay={effectiveOverlay}
          onChangeOverlay={setEffectiveOverlay}
          onOpenSettingsGateway={onOpenSettingsGateway}
        />
      ) : (
        <div className="m-home__scroll">
        {!gatewayConnected &&
        (connectionPhase === undefined || connectionPhase === 'unconfigured') ? (
          <button
            type="button"
            className="m-home__offline-banner"
            onClick={onOpenSettings}
          >
            <span className="m-home__offline-text">
              {gatewayConnecting ? t('mobile.settings.statusConnecting') : t('mobile.home.offlineTitle')}
            </span>
            <span className="m-home__offline-action">{t('mobile.home.offlineAction')}</span>
          </button>
        ) : null}

        {backgroundWaitingSummaries.length > 0 && onSelectWaitingSummary ? (
          <button
            type="button"
            className="m-waiting-banner m-no-swipe"
            data-testid="mobile-home-waiting-banner"
            onClick={() => onSelectWaitingSummary(backgroundWaitingSummaries[0])}
          >
            <span className="flux-interact__status-dot" aria-hidden="true" />
            <span className="m-waiting-banner__text">
              {t('interactive.mobileHomeWaiting', {
                count: String(backgroundWaitingSummaries.reduce((acc, item) => acc + item.promptCount, 0)),
                entity: resolveWaitingEntityLabel
                  ? resolveWaitingEntityLabel(backgroundWaitingSummaries[0])
                  : backgroundWaitingSummaries[0].entityId,
              })}
            </span>
            <span className="m-waiting-banner__cta">{t('interactive.jumpToWaiting')}</span>
          </button>
        ) : null}

        {/* 1. 智能体分区 */}
        <div className="m-section" data-section="bots" data-expanded={botsSection.effectiveExpanded ? 'true' : 'false'}>
          <button
            type="button"
            className="m-section__header"
            aria-expanded={botsSection.effectiveExpanded}
            onClick={() => onToggleSection('bots')}
          >
            <span className="m-section__title"><Bot size={15} aria-hidden="true" />{t(botsSection.titleKey)}</span>
            <span className="m-section__tail">
              {botsSection.headerStatus ? (
                <ActivityIndicator
                  state={botsSection.headerStatus.state}
                  waitingReason={botsSection.headerStatus.waitingReason}
                  placement="inline"
                  entityKind="bot"
                  variant="surf-ribbon"
                />
              ) : null}
              <ChevronRight size={14} className="m-section__chevron" aria-hidden="true" />
            </span>
          </button>

          <div className="m-section__body" data-expanded={botsSection.effectiveExpanded ? 'true' : 'false'}>
            <div className="m-section__body-inner">
              {botsSection.items.length === 0 ? (
                !model.isSearching ? <div className="m-section__empty">{t('mobile.home.emptyBots')}</div> : null
              ) : (
                botsSection.items.map((row) => (
                  <MobileEntityRow
                    key={`bot-${row.gatewayId || 'default'}-${row.id}`}
                    kind="bot"
                    entityId={row.id}
                    title={row.title}
                    subtitle={row.subtitle}
                    showRowSubtitle={showRowSubtitle}
                    timeText={row.timeText}
                    avatarHtml={renderBotAvatar(row.profile.name, row.profile.displayName, row.avatarUrl, avatarSize, 'circle')}
                    isActive={false}
                    gatewayBadge={buildEntityGatewayBadge(model.isMultiGateway && model.showGatewayBadge, row.gatewayLabel, row.gatewayOffline)}
                    gatewayOffline={Boolean(model.isMultiGateway && row.gatewayOffline)}
                    activityState={row.activityState}
                    waitingReason={row.waitingReason}
                    activityTransition={row.activityTransition}
                    activityTransitionToken={row.activityTransitionToken}
                    onSelect={() => onSelectBot(row.id, row.gatewayId)}
                    onLongPress={() =>
                      onOpenActionSheet({ kind: 'bot', id: row.id, title: row.title, gatewayId: row.gatewayId, isProtected: true })
                    }
                  />
                ))
              )}
            </div>
          </div>
        </div>

        {/* 2. 扁平顶级项目与自定义文件夹 */}
        {[...projectSections, ...folderSections].map((bucket) => (
          <div
            key={bucket.containerId}
            className="m-section"
            data-section={bucket.kind}
            data-container-id={bucket.containerId}
            data-expanded={bucket.effectiveExpanded ? 'true' : 'false'}
          >
            <MobileContainerHeader
              bucket={bucket}
              onToggle={() => onToggleContainer?.(bucket.containerId)}
              onLongPress={
                bucket.kind === 'folder'
                  ? () => onOpenActionSheet({ kind: 'folder', id: bucket.id, title: bucket.name })
                  : undefined
              }
            />
            <div className="m-section__body" data-expanded={bucket.effectiveExpanded ? 'true' : 'false'}>
              <div className="m-section__body-inner">
                {bucket.items.length === 0 ? (
                  bucket.kind === 'folder' && !model.isSearching ? (
                    <div className="m-section__empty">{t('mobile.home.folderEmpty')}</div>
                  ) : null
                ) : (
                  bucket.items.map((row) => renderOrgRow(row, bucket.containerId))
                )}
              </div>
            </div>
          </div>
        ))}

        {/* 3. 未归类群聊分区（群聊列表为空或全部已归入项目/文件夹时自动隐藏整个群聊分区） */}
        {groupsSection.items.length > 0 && (
          <div className="m-section" data-section="groups" data-expanded={groupsSection.effectiveExpanded ? 'true' : 'false'}>
            <button
              type="button"
              className="m-section__header"
              aria-expanded={groupsSection.effectiveExpanded}
              onClick={() => onToggleSection('groups')}
            >
              <span className="m-section__title"><Users size={15} aria-hidden="true" />{t(groupsSection.titleKey)}</span>
              <span className="m-section__tail">
                {groupsSection.headerStatus ? (
                  <ActivityIndicator
                    state={groupsSection.headerStatus.state}
                    waitingReason={groupsSection.headerStatus.waitingReason}
                    placement="inline"
                    entityKind="group"
                    variant="surf-ribbon"
                  />
                ) : null}
                <ChevronRight size={14} className="m-section__chevron" aria-hidden="true" />
              </span>
            </button>

            <div className="m-section__body" data-expanded={groupsSection.effectiveExpanded ? 'true' : 'false'}>
              <div className="m-section__body-inner">
                {groupsSection.items.map((row) => renderOrgRow(row, 'unassigned'))}
              </div>
            </div>
          </div>
        )}

        {/* 4. 未归类普通会话分区（大标题不显示状态动画，头像继承归属 Bot 头像） */}
        <div className="m-section" data-section="sessions" data-expanded={sessionsSection.effectiveExpanded ? 'true' : 'false'}>
          <button
            type="button"
            className="m-section__header"
            aria-expanded={sessionsSection.effectiveExpanded}
            onClick={() => onToggleSection('sessions')}
          >
            <span className="m-section__title"><MessagesSquare size={15} aria-hidden="true" />{t(sessionsSection.titleKey)}</span>
            <span className="m-section__tail">
              <ChevronRight size={14} className="m-section__chevron" aria-hidden="true" />
            </span>
          </button>

          <div className="m-section__body" data-expanded={sessionsSection.effectiveExpanded ? 'true' : 'false'}>
            <div className="m-section__body-inner">
              {sessionsSection.items.length === 0 ? (
                !model.isSearching && projectSections.length === 0 && folderSections.length === 0 ? (
                  <div className="m-section__empty">{t('mobile.home.emptySessions')}</div>
                ) : null
              ) : (
                sessionsSection.items.map((row) => renderOrgRow(row, 'unassigned'))
              )}
            </div>
          </div>
        </div>

        {/* 5. 可滚动末尾「已完成」归档折叠区（默认折叠、标题无数字、行无内联按钮） */}
        {showDone && doneSection ? (
          <div
            className="m-section m-section--done"
            data-section="done"
            data-expanded={doneSection.effectiveExpanded ? 'true' : 'false'}
          >
            <button
              type="button"
              className="m-section__header"
              data-testid="mobile-done-toggle"
              aria-expanded={doneSection.effectiveExpanded}
              onClick={() => (onToggleDoneSection ?? (() => onToggleContainer?.('done')))()}
            >
              <span className="m-section__title"><CheckCircle2 size={15} aria-hidden="true" />{t(doneSection.titleKey)}</span>
              <span className="m-section__tail">
                <ChevronRight size={14} className="m-section__chevron" aria-hidden="true" />
              </span>
            </button>

            <div className="m-section__body" data-expanded={doneSection.effectiveExpanded ? 'true' : 'false'}>
              <div className="m-section__body-inner">
                {doneSection.loading ? (
                  <div className="m-section__empty">{t('rail.doneLoading')}</div>
                ) : doneSection.error ? (
                  <div className="m-bot-banner m-bot-banner--error m-done-banner" role="alert">
                    <span className="m-bot-banner__text">{doneSection.error}</span>
                    {onRetryDoneSection ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="action"
                        density="mobile"
                        className="shrink-0"
                        data-testid="mobile-done-retry"
                        onClick={onRetryDoneSection}
                      >
                        {t('rail.doneRetry')}
                      </Button>
                    ) : null}
                  </div>
                ) : doneSection.items.length === 0 ? (
                  !model.isSearching ? (
                    <div className="m-section__empty">{t('mobile.home.doneEmpty')}</div>
                  ) : null
                ) : (
                  doneSection.items.map((row) => renderOrgRow(row, 'done'))
                )}
              </div>
            </div>
          </div>
        ) : null}

        {model.isSearching && !model.hasAnyResult ? (
          <div className="m-home__search-empty">{t('mobile.home.emptySearch')}</div>
        ) : null}
        </div>
      )}
    </section>
  );
}
