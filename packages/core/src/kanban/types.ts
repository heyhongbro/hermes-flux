/**
 * Hermes Gateway Kanban 插件领域模型（跨桌面/移动共享）
 */

export type KanbanColumnId =
  | 'backlog'
  | 'ready'
  | 'running'
  | 'review'
  | 'blocked'
  | 'done'
  | 'archived';

export type KanbanBucketId = 'active' | 'todo' | 'done' | 'all';

export interface KanbanBoardMeta {
  readonly gatewayId: string;
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly isCurrent?: boolean;
  readonly total?: number;
  readonly assignees?: readonly string[];
}

export interface KanbanTaskProgress {
  readonly done: number;
  readonly total: number;
}

export interface KanbanTaskItem {
  readonly id: string;
  readonly gatewayId: string;
  readonly boardSlug: string;
  readonly boardName: string;
  readonly title: string;
  readonly body?: string;
  readonly status: KanbanColumnId;
  readonly rawStatus: string;
  readonly assignee?: string;
  readonly priority?: number;
  readonly latestSummary?: string;
  readonly commentCount: number;
  readonly progress: KanbanTaskProgress | null;
  readonly blockKind?: string;
  readonly blockRecurrences?: number;
  readonly consecutiveFailures?: number;
  readonly lastFailureError?: string;
  readonly workspaceKind?: string;
  readonly workspacePath?: string;
  readonly branchName?: string;
  readonly parentIds?: readonly string[];
  readonly childIds?: readonly string[];
  readonly createdAt?: number;
  readonly startedAt?: number;
  readonly completedAt?: number;
  readonly updatedAt?: number;
}

export interface KanbanCommentItem {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly createdAt?: number;
}

export interface KanbanRunItem {
  readonly id: string;
  readonly profile?: string;
  readonly status: string;
  readonly outcome?: string;
  readonly summary?: string;
  readonly error?: string;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

export interface KanbanLinkTask {
  readonly id: string;
  readonly title: string;
  readonly status: KanbanColumnId;
}

export interface KanbanAttachmentItem {
  readonly id: string;
  readonly filename: string;
  readonly storedPath?: string;
  readonly size?: number;
}

export interface KanbanChildResult {
  readonly id: string;
  readonly title: string;
  readonly status: KanbanColumnId;
  readonly latestSummary?: string;
  readonly result?: string;
}

export interface KanbanEventItem {
  readonly id: string;
  readonly kind: string;
  readonly detail?: string;
  readonly createdAt?: number;
}

export interface KanbanTaskDetail {
  readonly task: KanbanTaskItem;
  readonly comments: readonly KanbanCommentItem[];
  readonly runs: readonly KanbanRunItem[];
  readonly children: readonly KanbanLinkTask[];
  readonly parents: readonly KanbanLinkTask[];
  readonly attachments: readonly KanbanAttachmentItem[];
  readonly childResults: readonly KanbanChildResult[];
  readonly events: readonly KanbanEventItem[];
  readonly result?: string;
}

export interface KanbanWorkerLog {
  readonly exists: boolean;
  readonly sizeBytes: number;
  readonly content: string;
  readonly truncated: boolean;
}

export interface KanbanCreateDraft {
  readonly gatewayId?: string;
  readonly boardSlug?: string;
  readonly title: string;
  readonly body?: string;
  readonly assignee?: string;
  readonly autoStart?: boolean;
  readonly mode?: 'direct' | 'decompose';
}

export type KanbanGatewayCapabilityStatus = 'unknown' | 'supported' | 'unsupported';

export interface KanbanGatewayCapabilities {
  readonly orchestration: KanbanGatewayCapabilityStatus;
  readonly decompose: KanbanGatewayCapabilityStatus;
}

export interface KanbanOrchestrationSettings {
  readonly gatewayId: string;
  readonly orchestratorProfile?: string;
  readonly defaultAssignee?: string;
  readonly resolvedOrchestrator?: string;
  readonly resolvedDefaultAssignee?: string;
  readonly autoDecompose?: boolean;
}

export interface KanbanProfileRosterItem {
  readonly name: string;
  readonly isDefault: boolean;
  readonly model?: string;
  readonly provider?: string;
  readonly description: string;
  readonly descriptionAuto: boolean;
  readonly skillCount: number;
}

export interface KanbanDecomposeResult {
  readonly ok: boolean;
  readonly taskId: string;
  readonly reason?: string;
  readonly fanout: number;
  readonly childIds: readonly string[];
  readonly newTitle?: string;
}

export interface KanbanPendingCreateDraft {
  readonly title: string;
  readonly body: string;
  readonly gatewayId?: string;
  readonly assignee?: string;
  readonly mode: 'direct' | 'decompose';
  readonly nonce: number;
}

export interface KanbanCounts {
  readonly active: number;
  readonly review: number;
  readonly blocked: number;
  readonly todo: number;
  readonly done: number;
  readonly all: number;
}

export interface KanbanTaskFilter {
  readonly bucket: KanbanBucketId;
  readonly query?: string;
  readonly gatewayId?: string;
  readonly assignee?: string;
}

export type KanbanLoadState<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: T; readonly warning?: string }
  | { readonly status: 'error'; readonly message: string };
