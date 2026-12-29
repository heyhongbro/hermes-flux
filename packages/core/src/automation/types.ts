/**
 * 定时任务与自动化蓝图领域模型类型定义 (packages/core/src/automation/types.ts)
 *
 * 【设计意图 (Why)】
 *   以强类型统一表达网关 `cron.*` 契约结果、前端归一化任务视图、运行状态机、
 *   以及自动化蓝图目录与槽位表单模型，使 core / ui / desktop / mobile 共享单一结构契约。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / 零 React / 零宿主依赖；
 *   - 严格类型约束，严禁类型逃逸。
 */

import type {
  CronAction,
  CronAdmissionParams,
  CronCancelResult,
  CronJobRow,
  CronManageParams,
  CronManageResult,
  CronRemovedJob,
  CronRunParams,
  CronStatusResult,
  CronSubmitResult,
} from '../rpc/contracts/gateway-contract.generated.js';

export type {
  CronAction,
  CronAdmissionParams,
  CronCancelResult,
  CronJobRow,
  CronManageParams,
  CronManageResult,
  CronRemovedJob,
  CronRunParams,
  CronStatusResult,
  CronSubmitResult,
};

export type CronJobStatus = 'active' | 'paused' | 'error' | 'completed';

/** Fields shared by the dashboard REST reader and the advanced job editor.
 * null inherits the gateway setting. An empty toolset explicitly disables tools. */
export interface CronOptions {
  timezone: string | null;
  skills: string[];
  failure_deliver: string | null;
  enabled_toolsets: string[] | null;
  context_from: string[];
  no_agent: boolean;
  script: string | null;
  interpreter: string | null;
  monitor_script: string | null;
  monitor_url: string | null;
  model: string | null;
  provider: string | null;
  pinned: boolean;
  base_url: string | null;
  reasoning_effort: string | null;
  workdir: string | null;
  attach_to_session: boolean;
  catch_up: boolean | null;
  wrap_response: boolean | null;
  grace_minutes: number | null;
  paused_reason: string | null;
}

export interface CronJobItem {
  readonly icon?: string;
  readonly gatewayId?: string;
  readonly options?: CronOptions;
  readonly previewOnly?: boolean;
  readonly live?: string;
  readonly externalScheduler?: boolean;
  readonly overdue?: boolean;
  readonly heartbeatAge?: number;
  readonly failureStreak?: number;
  readonly completedRuns?: number;
  readonly jobId: string;
  readonly name: string;
  readonly profile: string;
  readonly schedule: string;
  readonly promptPreview: string;
  readonly promptFull: string;
  readonly enabled: boolean;
  readonly status: CronJobStatus;
  readonly skill: string | null;
  readonly skills: readonly string[];
  readonly model: string | null;
  readonly provider: string | null;
  readonly deliver: string | null;
  readonly repeat: number | string | null;
  readonly continuity: boolean;
  readonly workdir: string | null;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastStatus: string | null;
  readonly lastError: string | null;
  readonly lastFireError: string | null;
  readonly lastDeliveryError: string | null;
  readonly pausedAt: string | null;
  readonly pausedReason: string | null;
  readonly noAgent: boolean;
  readonly attachToSession: boolean;
  readonly script: string | null;
  readonly monitorScript: string | null;
}

export type CronRunPhase = 'submitting' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';

export interface CronRunState {
  readonly jobId: string;
  readonly phase: CronRunPhase;
  readonly requestId: string;
  readonly sessionId?: string;
  readonly admissionId?: string;
  readonly startedAtMs: number;
  readonly updatedAtMs: number;
  readonly message?: string;
}

export interface CronJobCreateDraft {
  blueprint?: {blueprint:string; values:Record<string,string>};
  gatewayId?: string;
  options?: CronOptions;
  paused?: boolean;
  name: string;
  profile: string;
  schedule: string;
  prompt: string;
  deliver?: string;
  repeat?: string;
  continuity?: boolean;
}

export interface CronJobValidationErrors {
  name?: 'required';
  schedule?: 'empty' | 'invalid_syntax' | 'out_of_range';
  prompt?: 'required';
  repeat?: 'invalid_repeat';
}

export type AutomationLoadState<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: T; readonly warning?: string }
  | { readonly status: 'error'; readonly message: string };

export interface AutomationSummaryMetrics {
  readonly total: number;
  readonly active: number;
  readonly paused: number;
  readonly error: number;
  readonly nextFireJobId: string | null;
  readonly nextFireJobName: string | null;
  readonly nextFireAtMs: number | null;
}

export type BlueprintCategory = 'briefing' | 'engineering' | 'monitoring' | 'knowledge' | 'custom';

export type BlueprintSlotType = 'text' | 'textarea' | 'select' | 'number' | 'time';

export interface BlueprintSlotOption {
  readonly value: string;
  readonly label?: string;
  readonly labelKey?: string;
}

export interface BlueprintSlotDef {
  readonly key: string;
  readonly type: BlueprintSlotType;
  readonly required?: boolean;
  readonly defaultValue?: string;
  readonly label?: string;
  readonly labelKey?: string;
  readonly placeholder?: string;
  readonly placeholderKey?: string;
  readonly description?: string;
  readonly descriptionKey?: string;
  readonly options?: readonly BlueprintSlotOption[];
}

export type BlueprintOrigin = 'gateway' | 'builtin';

export interface BlueprintItem {
  readonly availableProfiles?: readonly string[];
  readonly gatewayId?: string;
  readonly plugin?: string;
  readonly skills?: readonly string[];
  readonly nativeKey?: string;
  readonly group?: string;
  readonly slug: string;
  readonly category: BlueprintCategory;
  readonly origin: BlueprintOrigin;
  readonly title?: string;
  readonly titleKey?: string;
  readonly description?: string;
  readonly descriptionKey?: string;
  readonly defaultSchedule: string;
  readonly defaultDeliver?: string;
  readonly defaultContinuity?: boolean;
  readonly promptTemplate?: string;
  readonly promptTemplateKey?: string;
  readonly slots: readonly BlueprintSlotDef[];
  readonly tags?: readonly string[];
}

export interface SchedulePreset {
  readonly id: string;
  readonly cron: string;
  readonly labelKey: string;
}

export type CronScheduleKind =
  | 'interval_minutes'
  | 'interval_hours'
  | 'interval_days'
  | 'hourly'
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'monthly'
  | 'custom';

export interface CronScheduleDescriptor {
  readonly kind: CronScheduleKind;
  readonly raw: string;
  readonly minute?: number;
  readonly hour?: number;
  readonly weekday?: number;
  readonly dayOfMonth?: number;
  readonly interval?: number;
}

export interface RelativeFireDelta {
  readonly direction: 'past' | 'future' | 'now';
  readonly unit: 'minute' | 'hour' | 'day';
  readonly value: number;
}

export type AutomationResource = 'runs' | 'skills' | 'delivery' | 'tools' | 'model';
export interface AutomationOption {
  id: string;
  name: string;
  description?: string;
  provider?: string;
  missingHome?: boolean;
  sessionId?: string;
  time?: number;
  duration?: number;
  status?: string;
  delivery?: string;
  revoked?: boolean;
  revokedReason?: string;
}
