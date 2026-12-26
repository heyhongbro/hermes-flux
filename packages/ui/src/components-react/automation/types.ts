/**
 * 定时任务与自动化蓝图看板 UI 快照与动作契约 (packages/ui/src/components-react/automation/types.ts)
 */

import type {
  AutomationLoadState,
  AutomationResource,
  AutomationOption,
  BlueprintCategory,
  BlueprintItem,
  CronJobCreateDraft,
  CronJobItem,
  CronJobStatus,
  CronRunState,
} from '@hermes-flux/core';
import type { GatewaySwitcherItem } from '../patterns/GatewaySwitcher.js';

export type AutomationViewTab = 'jobs' | 'blueprints';
export type CronStatusFilter = 'all' | 'active' | 'paused' | 'error';
export type BlueprintCategoryFilter = 'all' | BlueprintCategory;

export interface AutomationProfileOption {
  readonly id: string;
  readonly gatewayId?: string;
  readonly displayName: string;
  readonly avatar?: string;
  readonly isDefault?: boolean;
}

export interface AutomationDashboardSnapshot {
  readonly aggregate?: boolean;
  readonly isOpen: boolean;
  readonly isFullscreen?: boolean;
  readonly activeTab: AutomationViewTab;
  readonly selectedGatewayId?: string;
  readonly gateways?: readonly GatewaySwitcherItem[];
  readonly gatewayConnected: boolean;
  readonly profileFilter: string;
  readonly profiles: readonly AutomationProfileOption[];
  readonly jobsState: AutomationLoadState<readonly CronJobItem[]>;
  readonly blueprintsState: AutomationLoadState<readonly BlueprintItem[]>;
  readonly runStatesByJobId: Readonly<Record<string, CronRunState>>;
  readonly pendingJobIds: readonly string[];
  readonly gatewayRunning?: boolean;
}

export interface AutomationMutationResult {
  readonly jobId?: string;
  readonly ok: boolean;
  readonly message?: string;
}

export interface AutomationDashboardActions {
  readonly readOptions?: (resource: AutomationResource, gatewayId: string, profile: string, jobId?: string) => Promise<AutomationOption[]>;
  readonly openRun?: (job: CronJobItem, sessionId: string) => void;
  readonly onClose: () => void;
  readonly onToggleFullscreen?: () => void;
  readonly onSelectTab?: (tab: AutomationViewTab) => void;
  readonly onSelectProfileFilter?: (profile: string) => void;
  readonly onSelectGateway?: (gatewayId: string) => void;
  readonly onConnectGateway?: (gatewayId: string) => Promise<void> | void;
  readonly onToggleGatewayEnabled?: (gatewayId: string, enabled: boolean) => Promise<void> | void;
  readonly onOpenGatewaySettings: () => void;
  readonly onRefresh: () => void;
  readonly onCreateJob: (draft: CronJobCreateDraft) => Promise<AutomationMutationResult>;
  readonly onUpdateJob?: (originalJob: CronJobItem, draft: CronJobCreateDraft) => Promise<AutomationMutationResult>;
  readonly onTogglePauseJob: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onDeleteJob: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onRunJobNow: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onCancelJobRun?: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onPrefillChatCommand: (command: string, targetProfile?: string, gatewayId?: string) => void;
  readonly onCopyText: (text: string) => Promise<boolean>;
  readonly onNotify: (message: string) => void;
}

export type { CronJobStatus };
