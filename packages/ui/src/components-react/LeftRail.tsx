import * as React from 'react';
import { Layers, Plus, Search, Users } from 'lucide-react';
import { t } from '../i18n/index.js';
import { useMotionPresence } from '../motion/index.js';
import type { LeftRailLayoutMode } from '../tokens/leftRailLayout.js';
import { Button } from './primitives/Button.js';
import { Input } from './primitives/Input.js';
import { Skeleton } from './primitives/Skeleton.js';
import { Tooltip } from './primitives/Tooltip.js';
import { ActivityIndicator } from './primitives/ActivityIndicator.js';
import type { ActivityIndicatorVariant } from '../tokens/activityIndicator.js';
import { deriveGatewayMonogram, type TitlebarConnectionStatus } from '@hermes-flux/core';
import type { TitlebarGatewayHealthItem } from './GatewayHealthPopover.js';
import type { AppUpdateSnapshot } from './settings/settingsModel.js';
import {
  buildEntityGatewayBadge,
  isBotFocused,
  isAgentScopeActive,
  isGroupFocused,
  isSessionFocused,
  toSnippet,
  type LeftRailGroupRoom,
  type LeftRailModel,
  type LeftRailProfile,
  type LeftRailSession,
} from './leftRailModel.js';
import {
  Avatar,
  CollageAvatar,
  RailEntityRow,
  RenameGroup,
  type RailEntityRowProps,
  type RailRowHoverAction,
} from './RailEntityRow.js';
import {
  RailDoneFooterSection,
  RailOrgContainerSection,
  buildDoneHoverAction,
} from './RailOrgContainers.js';
import { formatGatewayRouteLabel } from './GatewayHealthPopover.js';
import { GroupedLeftRail } from './GroupedLeftRail.js';
import type { GroupedLeftRailModel } from './groupedLeftRailModel.js';
import { RailBrandFooter } from './RailBrandFooter.js';

export { RailEntityRow, type RailEntityRowProps };

export interface LeftRailProps {
  model: LeftRailModel;
  /** 左侧栏布局模式：默认 'dual-rail'（微轨+抽屉），可选 'grouped'（单栏 BOT/群聊/会话分组）。 */
  layout?: LeftRailLayoutMode;
  /** 'grouped' 模式专用视图模型；仅当 layout === 'grouped' 时由壳层计算提供。 */
  groupedModel?: GroupedLeftRailModel;
  collapsed: boolean;
  searchQuery: string;
  editingGroupRoomId?: string;
  editingGroupGatewayId?: string;
  /** 左轨会话指示器动效变体（默认为 cloud 积雨流云点阵）。 */
  activityVariant?: ActivityIndicatorVariant;
  /** 群聊拼图头像的成员资产来源；缺省时回退确定性字母块，不影响行可用性。 */
  groupAvatars?: LeftRailProfile[];
  onSelectSession: (sessionId: string, botName?: string, gatewayId?: string) => void;
  onSelectBot: (profileName: string, gatewayId?: string) => void;
  onSelectGroup: (roomId: string, gatewayId?: string) => void;
  onOpenSessionMenu: (sessionId: string, title: string, x: number, y: number, profile?: string, gatewayId?: string) => void;
  onOpenBotMenu: (profileName: string, x: number, y: number, gatewayId?: string) => void;
  onOpenGroupMenu: (roomId: string, name: string, x: number, y: number, gatewayId?: string) => void;
  onSearchChange: (value: string) => void;
  /** PR-3d：新建入口按甲板分型，会话 header 传 session、群聊 header 传 group。 */
  onNewChat: (kind: 'session' | 'group') => void;
  onToggleBots?: () => void;
  onToggleSessions: () => void;
  onToggleGroups: () => void;
  onStartGroupRename: (roomId: string, gatewayId?: string) => void;
  onConfirmGroupRename: (roomId: string, name: string, gatewayId?: string) => void;
  onCancelGroupRename: () => void;
  onResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void;
  onToggleContainer?: (containerId: string) => void;
  onToggleDoneSection?: () => void;
  onRetryDoneSection?: () => void;
  onRequestMarkDone?: (entityKind: 'session' | 'group', id: string, title: string, profile?: string, gatewayId?: string) => void;
  onRestoreDone?: (entityKind: 'session' | 'group', id: string, profile?: string, gatewayId?: string) => void;
  onOpenFolderMenu?: (folderId: string, name: string, x: number, y: number) => void;
  onOpenRailMenu?: (x: number, y: number) => void;
  onNewChatInContainer?: (kind: 'session' | 'group', containerId: string) => void;
  gatewayConnected?: boolean;
  connectionStatus?: TitlebarConnectionStatus;
  gateways?: readonly TitlebarGatewayHealthItem[];
  appUpdate?: AppUpdateSnapshot;
  onOpenSettings?: () => void;
  onDownloadUpdate?: () => void;
  onInstallUpdate?: () => void;
  onOpenAbout?: () => void;
  onReconnectGateway?: (gatewayId: string) => void;
  onDisconnectGateway?: (gatewayId: string) => void;
  onManageGateways?: () => void;
}

function isEditingGroup(
  editingRoomId: string | undefined,
  editingGatewayId: string | undefined,
  roomId: string,
  gatewayId?: string,
): boolean {
  return editingRoomId === roomId && (!editingGatewayId || !gatewayId || editingGatewayId === gatewayId);
}

/**
 * 微轨 Agent 骨架的几何类。
 * 【约束与规则 (Rules)】必须与 AgentStationItem 的站点卡逐像素一致，
 * 直接复用同一个 size-station-card（真值 --geo-station-card），数据到达时不得产生布局跳动。
 */
const STATION_SKELETON_CLASS = 'size-station-card shrink-0 rounded-panel';

/** 微轨 Agent 按钮单一实现，消灭大总管与其他 Agent 的双标分裂 */
const AgentStationItem = React.memo(function AgentStationItem({
  agent,
  active,
  isMultiGateway = false,
  activityVariant,
  onClick,
  onContextMenu,
}: {
  agent: LeftRailProfile;
  active: boolean;
  isMultiGateway?: boolean;
  activityVariant?: ActivityIndicatorVariant;
  onClick: () => void;
  onContextMenu: (event: React.MouseEvent) => void;
}): React.ReactElement {
  const displayTitle = agent.displayName || agent.name;
  const hostBadgeChar = isMultiGateway && agent.gatewayLabel ? deriveGatewayMonogram(agent.gatewayLabel) : '';
  const buttonEl = <Button
    variant="ghost"
    size="icon"
    className={`station-agent-badge rail-pinned-bot-row relative size-station-card shrink-0 rounded-panel border p-0 transition-all duration-150 ${active ? 'active border-primary bg-primary-subtle' : 'border-transparent bg-transparent hover:bg-card-hover/70'}${agent.gatewayOffline ? ' opacity-60' : ''}`}
    data-profile={agent.name}
    data-station-profile={agent.name}
    {...(agent.gatewayId ? { 'data-gateway-id': agent.gatewayId } : {})}
    title={isMultiGateway ? undefined : t('rail.enterBotChat', { name: displayTitle })}
    onClick={onClick}
    onContextMenu={onContextMenu}
  >
    {/* 头像尺寸随站点卡同比缩放：宽度真值只有 --geo-station-avatar 一处，
        组件不再传死像素，否则窄/宽视口下头像与卡片内边距会漂移。 */}
    <Avatar profile={agent} size="var(--geo-station-avatar, 36px)" />
    <ActivityIndicator
      state={agent.activityState === 'waiting' || agent.hasChildWaitingPrompt ? 'waiting' : agent.activityState}
      waitingReason={agent.waitingReason}
      transition={agent.activityTransition}
      transitionToken={agent.activityTransitionToken}
      placement="corner"
      entityKind="bot"
      variant={activityVariant}
    />
    {hostBadgeChar ? (
      <span
        aria-hidden="true"
        data-station-host-badge={hostBadgeChar}
        className="pointer-events-none absolute bottom-0 right-0 flex size-4 items-center justify-center rounded-inner border border-border-subtle bg-sidebar font-code text-micro font-semibold text-muted-foreground"
      >
        {hostBadgeChar}
      </span>
    ) : null}
  </Button>;

  if (!isMultiGateway) return buttonEl;
  const routeLabel = formatGatewayRouteLabel(agent.gatewayRouteLabel);
  const gwDesc = agent.gatewayLabel
    ? routeLabel
      ? `${displayTitle} · ${agent.gatewayLabel} (${routeLabel})`
      : `${displayTitle} · ${agent.gatewayLabel}`
    : displayTitle;
  return <Tooltip content={gwDesc} placement="right">{buttonEl}</Tooltip>;
// Why: DualRailLeftRail 在多/单网关间切换外部容器节点，React 会重新挂载 AgentStationItem，comparator 无需冗余比较 isMultiGateway。
}, (prev, next) =>
  prev.agent === next.agent &&
  prev.active === next.active &&
  prev.activityVariant === next.activityVariant);

/**
 * 会话行（消费统一的 RailEntityRow 组件）。
 * 双轨经典模式下普通会话不支持头像，样式完全作为全局统一基准。
 */
const SessionRow = React.memo(function SessionRow({
  session,
  active,
  compact,
  isMultiGateway = false,
  activityVariant,
  hoverAction,
  className,
  onSelect,
  onMenu,
}: {
  session: LeftRailSession;
  active: boolean;
  compact?: boolean;
  isMultiGateway?: boolean;
  activityVariant?: ActivityIndicatorVariant;
  hoverAction?: RailRowHoverAction;
  className?: string;
  onSelect: () => void;
  onMenu: (x: number, y: number) => void;
}): React.ReactElement {
  const subtitle = toSnippet(session.preview) || toSnippet(session.title);
  return <RailEntityRow
    className={className ? `session-item ${className}` : 'session-item'}
    active={active}
    compact={compact}
    title={session.title}
    subtitle={subtitle}
    gatewayBadge={buildEntityGatewayBadge(isMultiGateway, session.gatewayLabel, session.gatewayOffline)}
    gatewayOffline={session.gatewayOffline}
    timestamp={session.timestamp}
    timeFallback={session.time}
    activityState={session.activityState}
    waitingReason={session.waitingReason}
    activityTransition={session.activityTransition}
    activityTransitionToken={session.activityTransitionToken}
    entityKind="session"
    activityVariant={activityVariant}
    hoverAction={hoverAction}
    onClick={onSelect}
    onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); onMenu(event.clientX, event.clientY); }}
    dataAttributes={{
      'data-id': session.id,
      'data-title': session.title,
      'data-bot': session.botName || '',
      ...(session.gatewayId ? { 'data-gateway-id': session.gatewayId } : {}),
    }}
  />;
}, (prev, next) =>
  prev.session === next.session &&
  prev.active === next.active &&
  prev.compact === next.compact &&
  prev.isMultiGateway === next.isMultiGateway &&
  prev.activityVariant === next.activityVariant &&
  prev.hoverAction?.label === next.hoverAction?.label &&
  prev.className === next.className);

/**
 * 群聊行（消费统一的 RailEntityRow 组件）。
 * 传入多人拼贴头像 CollageAvatar，其余尺寸排版与普通会话 100% 对齐。
 */
const GroupRow = React.memo(function GroupRow({
  group,
  profiles,
  active,
  editing,
  isMultiGateway = false,
  activityVariant,
  hoverAction,
  className,
  onSelect,
  onMenu,
  onConfirmRename,
  onCancelRename,
}: {
  group: LeftRailGroupRoom;
  profiles: LeftRailProfile[];
  active: boolean;
  editing: boolean;
  isMultiGateway?: boolean;
  activityVariant?: ActivityIndicatorVariant;
  hoverAction?: RailRowHoverAction;
  className?: string;
  onSelect: () => void;
  onMenu: (x: number, y: number) => void;
  onConfirmRename: (name: string) => void;
  onCancelRename: () => void;
}): React.ReactElement {
  if (editing) {
    return <div className="rail-group-item rail-group-inline-rename-wrap active flex min-h-12 items-center rounded-card bg-card-active px-2" data-room-id={group.roomId}>
      <RenameGroup initialName={group.name} roomId={group.roomId} onConfirm={onConfirmRename} onCancel={onCancelRename} />
    </div>;
  }
  const subtitle = toSnippet(group.lastMessage) || t('rail.groupsMembers', { count: String(group.members.length) });
  return <RailEntityRow
    className={className ? `rail-group-item ${className}` : 'rail-group-item'}
    active={active}
    avatar={<CollageAvatar members={group.members} profiles={profiles} size={36} gatewayId={group.gatewayId} />}
    title={group.name}
    subtitle={subtitle}
    gatewayBadge={buildEntityGatewayBadge(isMultiGateway, group.gatewayLabel, group.gatewayOffline, group.crossGateway)}
    gatewayOffline={group.gatewayOffline}
    timestamp={group.updatedAt || group.createdAt}
    activityState={group.activityState}
    waitingReason={group.waitingReason}
    activityTransition={group.activityTransition}
    activityTransitionToken={group.activityTransitionToken}
    entityKind="group"
    activityVariant={activityVariant}
    hoverAction={hoverAction}
    onClick={onSelect}
    onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); onMenu(event.clientX, event.clientY); }}
    dataAttributes={{
      'data-room-id': group.roomId,
      ...(group.gatewayId ? { 'data-gateway-id': group.gatewayId } : {}),
    }}
  />;
}, (prev, next) =>
  prev.group === next.group &&
  prev.profiles === next.profiles &&
  prev.active === next.active &&
  prev.editing === next.editing &&
  prev.isMultiGateway === next.isMultiGateway &&
  prev.activityVariant === next.activityVariant &&
  prev.hoverAction?.label === next.hoverAction?.label &&
  prev.className === next.className);

/**
 * 左侧 dual-rail 经典形态组件实现。
 * 约束与规则：与 GroupedLeftRail 共用同一个 RailEntityRow / RenameGroup，禁止双份实现。
 */
function DualRailLeftRail(props: LeftRailProps): React.ReactElement {
  const { model } = props;
  const focus = model.currentFocus;
  const profile = model.selectedAgent;
  /** Agent 域未就绪：微轨与主工位卡只出骨架，任何默认助理身份都不得出现。 */
  const profilesLoading = model.profilesPhase === 'loading';
  /** 会话域未就绪：会话区只出骨架行，"暂无历史会话"是数据到达后才能下的结论。 */
  const sessionsLoading = model.sessionsPhase === 'loading';
  const drawerPresence = useMotionPresence(!props.collapsed);
  // 微轨几何：内层微轨无条件补偿 1px 右边框 —— border-box 下该边框会吃掉内容区 1px，
  // 否则站点卡（--geo-station-card，随微轨宽度等比缩放）在（真值 clamp(56px, 3.5vw, 56px) 减 1px）
  // 的内容区里左右留白各差 0.5px。
  // fallback 与 :root 真值一致，避免变量缺失时退回旧值造成几何漂移。
  // 内外层必须引用同一常量，禁止第二条同构写法。
  const microRailWidth = 'calc(var(--geo-micro-rail, clamp(56px, 3.5vw, 56px)) + 1px)';
  const railWidth = props.collapsed ? microRailWidth : 'var(--rail-w-left, 264px)';

  const activeSession = focus.type === 'session'
    ? model.activeSessions.find(
      (s) => s.id === focus.sessionId && (!focus.gatewayId || !s.gatewayId || s.gatewayId === focus.gatewayId),
    )
    : undefined;
  const isAgentActive = (name: string, gatewayId?: string): boolean => isAgentScopeActive({
    agentName: name,
    agentGatewayId: gatewayId,
    focus,
    selectedAgentName: model.selectedAgent.name,
    selectedAgentGatewayId: model.selectedAgent.gatewayId,
    activeSessionBotName: activeSession?.botName,
    activeSessionGatewayId: activeSession?.gatewayId,
  });

  const openBotMenu = (event: React.MouseEvent, name: string, gatewayId?: string): void => {
    event.preventDefault();
    event.stopPropagation();
    props.onOpenBotMenu(name, event.clientX, event.clientY, gatewayId);
  };

  return <aside
    id="flux-left-rail"
    className={`flux-left-rail relative flex h-full flex-row border-r border-border-subtle bg-sidebar overflow-hidden ${props.collapsed ? 'rail-collapsed' : ''}`}
    style={{ flex: `0 0 ${railWidth}`, width: railWidth, minWidth: railWidth, maxWidth: railWidth }}
    data-testid="react-left-rail"
  >
    <div id="flux-station-rail" className="flex shrink-0 flex-col items-center gap-2 border-r border-border-subtle bg-sidebar py-2" style={{ width: microRailWidth }} aria-busy={profilesLoading}>
      {profilesLoading ? <>
        {/* 与真实结构同形：首卡在滚动区外，其余在 flex-1 滚动区内，骨架不得让布局跳动。 */}
        <Skeleton slot="agent" className={STATION_SKELETON_CLASS} />
        <div className="station-agents-scroll flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto py-1 scrollbar-none" style={{ scrollbarWidth: 'none' }}>
          <Skeleton slot="agent" className={STATION_SKELETON_CLASS} />
          <Skeleton slot="agent" className={STATION_SKELETON_CLASS} />
        </div>
      </> : model.isMultiGateway ? (
        <div className="station-agents-scroll flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto py-1 scrollbar-none" style={{ scrollbarWidth: 'none' }}>
          {model.allAgents.map((agent) => <AgentStationItem
            key={`${agent.gatewayId || ''}::${agent.name}`}
            agent={agent}
            active={isAgentActive(agent.name, agent.gatewayId)}
            isMultiGateway
            activityVariant={props.activityVariant}
            onClick={() => props.onSelectBot(agent.name, agent.gatewayId)}
            onContextMenu={(event) => openBotMenu(event, agent.name, agent.gatewayId)}
          />)}
        </div>
      ) : <>
        <AgentStationItem
          agent={model.defaultAgent}
          active={isAgentActive(model.defaultAgent.name, model.defaultAgent.gatewayId)}
          activityVariant={props.activityVariant}
          onClick={() => (
            model.defaultAgent.gatewayId
              ? props.onSelectBot('default', model.defaultAgent.gatewayId)
              : props.onSelectBot('default')
          )}
          onContextMenu={(event) => openBotMenu(event, 'default', model.defaultAgent.gatewayId)}
        />
        <div className="station-agents-scroll flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto py-1 scrollbar-none" style={{ scrollbarWidth: 'none' }}>
          {model.otherAgents.map((agent) => <AgentStationItem
            key={agent.name}
            agent={agent}
            active={isAgentActive(agent.name, agent.gatewayId)}
            activityVariant={props.activityVariant}
            onClick={() => (
              agent.gatewayId
                ? props.onSelectBot(agent.name, agent.gatewayId)
                : props.onSelectBot(agent.name)
            )}
            onContextMenu={(event) => openBotMenu(event, agent.name, agent.gatewayId)}
          />)}
        </div>
      </>}
      {/* 微轨底部导航区整体拔除（用户 2026-11-13 定案）。
          PR-3d 曾删掉"新建会话 +"与"‹ 折叠"；本次再删群聊 Users 与工程项目 Folder 两个入口。
          依据：群聊/会话本就并列渲染在同一抽屉里，群聊入口只做"切回聊天甲板"的复位动作，
          是同一状态的第二实现；项目甲板暂无可用数据源，留着只有空态。
          入口收编去向：群聊 ➔ 抽屉内"群聊"分节；折叠 ➔ 顶栏 PanelLeft 与 Ctrl+B。
          群聊 running/unread 汇总信号随按钮一并移除，抽屉内群聊行仍各自保留角标。 */}
    </div>

    {drawerPresence.isMounted && <div
      className="flux-context-drawer flex min-w-0 flex-1 flex-col overflow-hidden bg-sidebar"
      {...drawerPresence.motionProps}
    >
      <div className="flex flex-col gap-2 p-2 pb-1">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" size={13} />
          {/* 静止态无边框无底色，与侧栏背景融为一体（用户 2026-11-20 裁决，对标参考实现）；
              聚焦后才浮出 1px 描边。禁止恢复常驻边框/常驻底色。
              聚焦描边由 Input 基类的 focus-visible:border-border-strong 提供——文本输入在
              点击时同样命中 :focus-visible，且 --border-strong 才够 2.16:1 的可辨对比；
              这里只显式压平基类的 2px ring（搜索框是过滤器，不是主操作）。
              hover 用 --border 而非 --border-subtle：后者在深色皮肤上只有 6% 白，等于没有反馈。 */}
          <Input
            id="session-search-input"
            className="h-8 rounded-card border border-transparent bg-transparent pl-7 pr-2 text-aux transition-colors placeholder:text-muted-foreground hover:border-border focus:bg-transparent focus-visible:ring-0"
            placeholder={t('rail.searchPlaceholder')}
            value={props.searchQuery}
            onChange={(event) => props.onSearchChange(event.currentTarget.value)}
          />
        </label>
        {profilesLoading
          ? <RailEntityRow
            active={false}
            loading
            skeletonSlot="agent-card"
            avatar={<Skeleton className="size-9 shrink-0 rounded-pill" />}
            title=""
          />
          : <RailEntityRow
            className="rail-pinned-bot-row rail-primary-agent-card"
            active={isBotFocused(focus, profile.name, profile.gatewayId)}
            avatar={<Avatar profile={profile} size={36} />}
            title={profile.displayName || profile.name}
            subtitle={toSnippet(profile.lastMessage || profile.description) || t('rail.defaultBotSnippet')}
            gatewayBadge={buildEntityGatewayBadge(model.isMultiGateway && model.showGatewayBadge, profile.gatewayLabel, profile.gatewayOffline)}
            gatewayOffline={profile.gatewayOffline}
            timestamp={profile.timestamp}
            timeFallback={profile.lastTime}
            activityState={profile.activityState}
            waitingReason={profile.waitingReason}
            activityTransition={profile.activityTransition}
            activityTransitionToken={profile.activityTransitionToken}
            entityKind="bot"
            activityVariant={props.activityVariant}
            titleAttr={t('rail.enterBotChat', { name: profile.displayName || profile.name })}
            onClick={() => props.onSelectBot(profile.name, profile.gatewayId)}
            onContextMenu={(event) => openBotMenu(event, profile.name, profile.gatewayId)}
            dataAttributes={{
              'data-primary-bot': profile.name,
              'data-profile': profile.name,
              ...(profile.gatewayId ? { 'data-gateway-id': profile.gatewayId } : {}),
            }}
          />}
      </div>

      <div id="session-list-container" className="session-scroll-area scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3 mr-[var(--geo-resize-handle)]"
        onContextMenu={(event) => {
          if (!props.onOpenRailMenu) return;
          if (
            event.target instanceof Element &&
            event.target.closest(
              '[data-section="bots"], [data-entity-row], [data-container-id], .rail-pinned-bot-row, .session-item, .rail-group-item, button, input',
            )
          ) {
            return;
          }
          event.preventDefault();
          props.onOpenRailMenu(event.clientX, event.clientY);
        }}
      >
        {model.error && <div id="session-list-error" role="alert" className="m-1 rounded-card border border-border-strong bg-panel p-2 text-aux text-foreground">{model.error}</div>}

        {[...model.projectContainers, ...model.folderContainers].map((bucket) => (
          <RailOrgContainerSection
            key={bucket.containerId}
            kind={bucket.kind}
            id={bucket.id}
            containerId={bucket.containerId}
            name={bucket.name}
            color={bucket.color}
            expanded={bucket.effectiveExpanded}
            isSearching={Boolean(props.searchQuery.trim())}
            isEmpty={bucket.items.length === 0}
            onToggle={() => props.onToggleContainer?.(bucket.containerId)}
            onNewChat={
              props.onNewChatInContainer
                ? () => props.onNewChatInContainer?.('session', bucket.containerId)
                : undefined
            }
            onOpenFolderMenu={
              bucket.kind === 'folder' && props.onOpenFolderMenu
                ? (x, y) => props.onOpenFolderMenu?.(bucket.id, bucket.name, x, y)
                : undefined
            }
          >
            {bucket.items.map((item) =>
              item.kind === 'group' ? (
                <GroupRow
                  key={`group-${item.group.gatewayId || 'default'}-${item.group.roomId}`}
                  group={item.group}
                  profiles={props.groupAvatars || []}
                  active={isGroupFocused(focus, item.group.roomId, item.group.gatewayId)}
                  editing={isEditingGroup(props.editingGroupRoomId, props.editingGroupGatewayId, item.group.roomId, item.group.gatewayId)}
                  isMultiGateway={model.isMultiGateway && model.showGatewayBadge}
                  activityVariant={props.activityVariant}
                  hoverAction={buildDoneHoverAction({
                    isDone: false,
                    title: item.group.name,
                    onRequestMarkDone: props.onRequestMarkDone
                      ? () => props.onRequestMarkDone?.('group', item.group.roomId, item.group.name, undefined, item.group.gatewayId)
                      : undefined,
                  })}
                  onSelect={() => props.onSelectGroup(item.group.roomId, item.group.gatewayId)}
                  onMenu={(x, y) => props.onOpenGroupMenu(item.group.roomId, item.group.name, x, y, item.group.gatewayId)}
                  onConfirmRename={(name) => props.onConfirmGroupRename(item.group.roomId, name, item.group.gatewayId)}
                  onCancelRename={props.onCancelGroupRename}
                />
              ) : (
                <SessionRow
                  key={`session-${item.session.gatewayId || 'default'}-${item.session.botName || 'default'}-${item.session.id}`}
                  session={item.session}
                  active={isSessionFocused(focus, item.session.id, item.session.gatewayId)}
                  isMultiGateway={model.isMultiGateway && model.showGatewayBadge}
                  activityVariant={props.activityVariant}
                  hoverAction={buildDoneHoverAction({
                    isDone: false,
                    title: item.session.title,
                    onRequestMarkDone: props.onRequestMarkDone
                      ? () => props.onRequestMarkDone?.('session', item.session.id, item.session.title, item.session.botName, item.session.gatewayId)
                      : undefined,
                  })}
                  onSelect={() => props.onSelectSession(item.session.id, item.session.botName, item.session.gatewayId)}
                  onMenu={(x, y) => props.onOpenSessionMenu(item.session.id, item.session.title, x, y, item.session.botName, item.session.gatewayId)}
                />
              ),
            )}
          </RailOrgContainerSection>
        ))}

        {model.unassignedGroups.length > 0 && <section className="mb-2">
          {/* PR-3d 用户定案：header 字号行高放大一档，删 ⌄/› 文本箭头（折叠态由列表显隐与点击整行表达），
              右侧 + 为新建群聊入口。 */}
          <div className="flex w-full items-center justify-between gap-1 px-2 py-1 text-muted-foreground hover:text-foreground transition-colors mb-1">
            <button type="button" id="rail-groups-accordion-trigger" className="flex min-h-7 min-w-0 flex-1 items-center gap-2 text-left text-body font-semibold transition-colors" onClick={props.onToggleGroups}>
              <Users size={13} className="opacity-75 shrink-0" />
              <span>{t('rail.groups')}</span>
            </button>
            <Tooltip content={t('rail.newGroup')}>
              <Button variant="ghost" size="icon" className="rail-new-group-btn relative size-6 shrink-0 rounded-card p-0 text-muted-foreground hover:bg-card-hover hover:text-foreground transition-colors after:absolute after:-inset-1 after:content-['']" data-tooltip={t('rail.newGroup')} aria-label={t('rail.newGroup')} onClick={() => props.onNewChat('group')}>
                <Plus size={13} />
              </Button>
            </Tooltip>
          </div>
          <div id="rail-groups-nested-list" className="flex flex-col gap-2" style={{ display: model.isGroupsOpen ? 'flex' : 'none' }}>
            {model.unassignedGroups.map((group) => <GroupRow
              key={`${group.gatewayId || 'default'}-${group.roomId}`}
              group={group}
              profiles={props.groupAvatars || []}
              active={isGroupFocused(focus, group.roomId, group.gatewayId)}
              editing={isEditingGroup(props.editingGroupRoomId, props.editingGroupGatewayId, group.roomId, group.gatewayId)}
              isMultiGateway={model.isMultiGateway && model.showGatewayBadge}
              activityVariant={props.activityVariant}
              hoverAction={buildDoneHoverAction({
                isDone: false,
                title: group.name,
                onRequestMarkDone: props.onRequestMarkDone
                  ? () => props.onRequestMarkDone?.('group', group.roomId, group.name, undefined, group.gatewayId)
                  : undefined,
              })}
              onSelect={() => props.onSelectGroup(group.roomId, group.gatewayId)}
              onMenu={(x, y) => props.onOpenGroupMenu(group.roomId, group.name, x, y, group.gatewayId)}
              onConfirmRename={(name) => props.onConfirmGroupRename(group.roomId, name, group.gatewayId)}
              onCancelRename={props.onCancelGroupRename}
            />)}
          </div>
        </section>}

        <section className="mb-2">
          {/* 会话 header 同构：放大字号、删箭头、右侧 + 新建会话（复用 NewTaskModal solo 态）。 */}
          <div className="flex w-full items-center justify-between gap-1 px-2 py-1 text-muted-foreground hover:text-foreground transition-colors mb-1">
            <button type="button" id="rail-sessions-accordion-trigger" className="flex min-h-7 min-w-0 flex-1 items-center gap-2 text-left text-body font-semibold transition-colors" onClick={props.onToggleSessions}>
              <Layers size={13} className="opacity-75 shrink-0" />
              <span>{t('rail.conversations')}</span>
            </button>
            <Tooltip content={t('rail.newChat')}>
              <Button variant="ghost" size="icon" className="rail-new-session-btn relative size-6 shrink-0 rounded-card p-0 text-muted-foreground hover:bg-card-hover hover:text-foreground transition-colors after:absolute after:-inset-1 after:content-['']" data-tooltip={t('rail.newChat')} aria-label={t('rail.newChat')} onClick={() => props.onNewChat('session')}>
                <Plus size={13} />
              </Button>
            </Tooltip>
          </div>
          <div id="rail-sessions-nested-list" className="flex flex-col gap-2" style={{ display: model.isSessionsOpen ? 'flex' : 'none' }}>
            {sessionsLoading
              ? <>{[0, 1, 2, 3].map((slot) => <RailEntityRow key={`session-skeleton-${slot}`} className="session-item" active={false} loading title="" />)}</>
              : model.unassignedSessions.length > 0
                ? model.unassignedSessions.map((session) => <SessionRow
                  key={`${session.gatewayId || 'default'}-${session.botName || 'default'}-${session.id}`}
                  session={session}
                  active={isSessionFocused(focus, session.id, session.gatewayId)}
                  isMultiGateway={model.isMultiGateway && model.showGatewayBadge}
                  activityVariant={props.activityVariant}
                  hoverAction={buildDoneHoverAction({
                    isDone: false,
                    title: session.title,
                    onRequestMarkDone: props.onRequestMarkDone
                      ? () => props.onRequestMarkDone?.('session', session.id, session.title, session.botName, session.gatewayId)
                      : undefined,
                  })}
                  onSelect={() => props.onSelectSession(session.id, session.botName, session.gatewayId)}
                  onMenu={(x, y) => props.onOpenSessionMenu(session.id, session.title, x, y, session.botName, session.gatewayId)}
                />)
                : model.projectContainers.length === 0 && model.folderContainers.length === 0
                  ? <div className="flex flex-col items-center gap-1 px-2 py-5 text-center">
                    <span className="text-aux text-muted-foreground">{model.error ? t('rail.errorTitle') : t('rail.emptyTitle')}</span>
                    <span className="text-caption text-muted-foreground">{model.error ? t('rail.errorSub') : t('rail.emptySub')}</span>
                  </div>
                  : null}
          </div>
        </section>
      </div>

      {model.showDoneSection && (
        <RailDoneFooterSection
          expanded={model.doneEffectiveExpanded}
          loading={model.doneLoading}
          error={model.doneError}
          isEmpty={model.doneItems.length === 0}
          onToggle={props.onToggleDoneSection ?? (() => props.onToggleContainer?.('done'))}
          onRetry={props.onRetryDoneSection}
        >
          {model.doneItems.map((entry) =>
            entry.kind === 'group' ? (
              <GroupRow
                key={`done-group-${entry.group.gatewayId || 'default'}-${entry.group.roomId}`}
                group={entry.group}
                profiles={props.groupAvatars || []}
                active={isGroupFocused(focus, entry.group.roomId, entry.group.gatewayId)}
                editing={isEditingGroup(props.editingGroupRoomId, props.editingGroupGatewayId, entry.group.roomId, entry.group.gatewayId)}
                isMultiGateway={model.isMultiGateway && model.showGatewayBadge}
                activityVariant={props.activityVariant}
                className="opacity-75"
                hoverAction={buildDoneHoverAction({
                  isDone: true,
                  title: entry.group.name,
                  onRestoreDone: props.onRestoreDone
                    ? () => props.onRestoreDone?.('group', entry.group.roomId, undefined, entry.group.gatewayId)
                    : undefined,
                })}
                onSelect={() => props.onSelectGroup(entry.group.roomId, entry.group.gatewayId)}
                onMenu={(x, y) => props.onOpenGroupMenu(entry.group.roomId, entry.group.name, x, y, entry.group.gatewayId)}
                onConfirmRename={(name) => props.onConfirmGroupRename(entry.group.roomId, name, entry.group.gatewayId)}
                onCancelRename={props.onCancelGroupRename}
              />
            ) : (
              <SessionRow
                key={`done-session-${entry.session.gatewayId || 'default'}-${entry.session.botName || 'default'}-${entry.session.id}`}
                session={entry.session}
                active={isSessionFocused(focus, entry.session.id, entry.session.gatewayId)}
                compact
                isMultiGateway={model.isMultiGateway && model.showGatewayBadge}
                activityVariant={props.activityVariant}
                className="opacity-75"
                hoverAction={buildDoneHoverAction({
                  isDone: true,
                  title: entry.session.title,
                  onRestoreDone: props.onRestoreDone
                    ? () => props.onRestoreDone?.('session', entry.session.id, entry.session.botName, entry.session.gatewayId)
                    : undefined,
                })}
                onSelect={() => props.onSelectSession(entry.session.id, entry.session.botName, entry.session.gatewayId)}
                onMenu={(x, y) => props.onOpenSessionMenu(entry.session.id, entry.session.title, x, y, entry.session.botName, entry.session.gatewayId)}
              />
            ),
          )}
        </RailDoneFooterSection>
      )}

      <RailBrandFooter
        gatewayConnected={props.gatewayConnected}
        connectionStatus={props.connectionStatus}
        gateways={props.gateways}
        appUpdate={props.appUpdate}
        onOpenSettings={props.onOpenSettings}
        onDownloadUpdate={props.onDownloadUpdate}
        onInstallUpdate={props.onInstallUpdate}
        onOpenAbout={props.onOpenAbout}
        onReconnectGateway={props.onReconnectGateway}
        onDisconnectGateway={props.onDisconnectGateway}
        onManageGateways={props.onManageGateways}
      />
    </div>}

    {/* 拖拽把手挂在 aside 直属层级：抽屉自身 overflow: hidden，放在抽屉内会被裁掉，
        导致命中测试落到抽屉上、物理拖拽完全失效（本次实测确认）。
        宽度与 hover 高亮一律由 styles.css 的 --geo-resize-handle 真值源驱动，组件内禁止再写宽度或偏移类；
        right-0 让把手完整落在轨道内，与右轨对称（历史坑：骑跨边界使蓝带视觉加宽）。
        滚动容器以 mr-[var(--geo-resize-handle)] 让出把手带：全局滚动条宽恰为 6px，若与把手全量重叠，
        pointer capture 会劫走滑块拖拽（双审 P1 命中竞态），滚动条必须落在把手带之外。 */}
    {!props.collapsed && <div className="rail-resize-handle absolute right-0 top-0 z-50 h-full cursor-col-resize touch-none" data-rail-handle="left" role="separator" aria-orientation="vertical" tabIndex={0} title={t('rail.resizeHandleTitle')} onPointerDown={props.onResizeStart} />}
  </aside>;
}

/**
 * 左侧栏统一入口（dual-rail / grouped 双形态按快照布局分发）。
 */
export function LeftRail(props: LeftRailProps): React.ReactElement {
  if (props.layout === 'grouped' && props.groupedModel) {
    return <GroupedLeftRail {...props} groupedModel={props.groupedModel} />;
  }
  return <DualRailLeftRail {...props} />;
}
