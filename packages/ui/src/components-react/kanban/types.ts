import type {
  KanbanBoardMeta,
  KanbanBucketId,
  KanbanCreateDraft,
  KanbanGatewayCapabilities,
  KanbanLoadState,
  KanbanOrchestrationSettings,
  KanbanPendingCreateDraft,
  KanbanProfileRosterItem,
  KanbanTaskDetail,
  KanbanTaskItem,
  KanbanWorkerLog,
} from '@hermes-flux/core';
import type { GatewaySwitcherItem } from '../patterns/GatewaySwitcher.js';
import type { MediaLightboxItem } from '../conversation/MediaLightbox.js';

export type KanbanViewMode = 'tasks' | 'board';

export type KanbanMobileOverlayState =
  | null
  | { readonly kind: 'detail'; readonly taskKey: string }
  | { readonly kind: 'filters' }
  | { readonly kind: 'create' }
  | { readonly kind: 'orchestration'; readonly gatewayId?: string };

export interface KanbanMutationResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly taskId?: string;
}

export interface KanbanProfileOption {
  readonly id: string;
  readonly gatewayId?: string;
  readonly displayName: string;
  readonly avatar?: string;
}

export interface KanbanWorkspaceSnapshot {
  readonly isOpen: boolean;
  readonly isFullscreen: boolean;
  readonly viewMode: KanbanViewMode;
  readonly bucket: KanbanBucketId;
  readonly gatewayFilter: string;
  readonly selectedBoardKey: string;
  readonly selectedTaskKey: string | null;
  readonly gatewayConnected: boolean;
  readonly gateways?: readonly GatewaySwitcherItem[];
  readonly boards: readonly KanbanBoardMeta[];
  readonly tasksState: KanbanLoadState<readonly KanbanTaskItem[]>;
  readonly detailState: KanbanLoadState<KanbanTaskDetail | null>;
  readonly logState: KanbanLoadState<KanbanWorkerLog | null>;
  readonly pendingTaskKeys: readonly string[];
  readonly decomposingTaskKeys?: readonly string[];
  readonly pluginUnavailableGatewayIds: readonly string[];
  readonly profiles: readonly KanbanProfileOption[];
  readonly orchestrationByGateway?: Readonly<Record<string, KanbanLoadState<KanbanOrchestrationSettings>>>;
  readonly rosterByGateway?: Readonly<Record<string, KanbanLoadState<readonly KanbanProfileRosterItem[]>>>;
  readonly capabilitiesByGateway?: Readonly<Record<string, KanbanGatewayCapabilities>>;
  readonly pendingCreateDraft?: KanbanPendingCreateDraft | null;
}

export interface KanbanWorkspaceActions {
  readonly onClose: () => void;
  readonly onToggleFullscreen: () => void;
  readonly onSelectViewMode: (mode: KanbanViewMode) => void;
  readonly onSelectBucket: (bucket: KanbanBucketId) => void;
  readonly onSelectGatewayFilter: (gatewayId: string) => void;
  readonly onSelectBoard: (boardKey: string) => void;
  readonly onSelectTask: (taskKey: string | null) => void;
  readonly onLoadLog: (task: KanbanTaskItem, options?: { silent?: boolean }) => Promise<void> | void;
  readonly onRefresh: () => void;
  readonly onCreateTask: (draft: KanbanCreateDraft) => Promise<KanbanMutationResult>;
  readonly onDecomposeTask?: (task: KanbanTaskItem) => Promise<KanbanMutationResult>;
  readonly onAbortTask?: (task: KanbanTaskItem, reason?: string) => Promise<KanbanMutationResult>;
  readonly onAssignTask?: (task: KanbanTaskItem, assignee: string) => Promise<KanbanMutationResult>;
  readonly onApproveTask: (task: KanbanTaskItem) => Promise<KanbanMutationResult>;
  readonly onRequestChanges: (task: KanbanTaskItem, feedback: string) => Promise<KanbanMutationResult>;
  readonly onRetryBlockedTask: (task: KanbanTaskItem) => Promise<KanbanMutationResult>;
  readonly onStartTask: (task: KanbanTaskItem) => Promise<KanbanMutationResult>;
  readonly onArchiveTask: (task: KanbanTaskItem) => Promise<KanbanMutationResult>;
  readonly onAddComment: (task: KanbanTaskItem, body: string) => Promise<KanbanMutationResult>;
  readonly onLoadOrchestration?: (gatewayId: string) => Promise<void> | void;
  readonly onSaveOrchestration?: (
    gatewayId: string,
    patch: { orchestratorProfile?: string; defaultAssignee?: string },
  ) => Promise<KanbanMutationResult>;
  readonly onSaveProfileDescription?: (
    gatewayId: string,
    profileName: string,
    description: string,
  ) => Promise<KanbanMutationResult>;
  readonly onAutoDescribeProfile?: (
    gatewayId: string,
    profileName: string,
    overwrite?: boolean,
  ) => Promise<{ ok: boolean; description?: string; message?: string }>;
  readonly onConsumePendingCreateDraft?: (nonce: number) => void;
  readonly onContinueInChat?: (task: KanbanTaskItem, detail?: KanbanTaskDetail | null) => Promise<void> | void;
  readonly onOpenFile?: (task: KanbanTaskItem, filePath: string, previewUrl?: string) => Promise<void> | void;
  readonly resolveMediaUrl?: (gatewayId: string, pathOrUrl: string) => Promise<string | null>;
  readonly onOpenMediaLightbox?: (items: readonly MediaLightboxItem[], initialIndex: number) => void;
  readonly onCopyText?: (text: string) => Promise<void> | void;
  readonly buildAttachmentUrl?: (task: KanbanTaskItem, attachmentId: string) => string | undefined;
  readonly onConnectGateway?: (gatewayId: string) => Promise<void> | void;
  readonly onOpenGatewaySettings: () => void;
  readonly onNotify: (message: string) => void;
}
