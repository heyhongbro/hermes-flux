import * as React from 'react';
import type { GatewayPluginUpdateSummary, TitlebarConnectionStatus } from '@hermes-flux/core';
import type { ActivityIndicatorVariant } from '../tokens/activityIndicator.js';
import type { TitlebarGatewayHealthItem } from './GatewayHealthPopover.js';
import type { AppUpdateSnapshot } from './settings/settingsModel.js';
import type { LeftRailProfile } from './leftRailModel.js';
import { RailEntityRow, type RailEntityRowProps } from './RailEntityRow.js';
import { GroupedLeftRail } from './GroupedLeftRail.js';
import type { GroupedLeftRailModel } from './groupedLeftRailModel.js';

export { RailEntityRow, type RailEntityRowProps };

export interface LeftRailProps {
  /** 单栏分组视图模型（BOT → 群聊 → 普通会话）。 */
  groupedModel: GroupedLeftRailModel;
  collapsed: boolean;
  searchQuery: string;
  editingGroupRoomId?: string;
  editingGroupGatewayId?: string;
  /** 左轨会话指示器动效变体（默认为 surf-ribbon 极光绸浪点阵）。 */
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
  pluginUpdateSummary?: GatewayPluginUpdateSummary;
  onOpenSettings?: () => void;
  onDownloadUpdate?: () => void;
  onInstallUpdate?: () => void;
  onOpenAbout?: () => void;
  onReconnectGateway?: (gatewayId: string) => void;
  onDisconnectGateway?: (gatewayId: string) => void;
  onManageGateways?: () => void;
  onManageGatewayPluginUpdate?: (gatewayId?: string) => void;
}

/**
 * 左侧栏统一入口（桌面端统一采用单栏分组列表 GroupedLeftRail）。
 */
export function LeftRail(props: LeftRailProps): React.ReactElement {
  return <GroupedLeftRail {...props} />;
}
