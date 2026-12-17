/**
 * 定时任务与自动化蓝图应用服务 (services/automationService.ts)
 *
 * 【设计意图 (Why)】
 *   作为看板唯一的数据与状态机编排层：
 *   - 主通道调用网关 WS RPC (`cron.manage` / `cron.submit` / `cron.status` / `cron.cancel`)；
 *   - 旧版网关返回 `-32601` 时自动平滑降级到 `/api/cron/*` REST；
 *   - 蓝图目录合并网关 `GET /api/cron/blueprints` 与内置 `BUILTIN_BLUEPRINTS`；
 *   - 严格通过代数 generation fence 拦截切网关 / 重复刷新产生的过期异步响应。
 *
 * 【约束与规则 (Rules)】
 *   - `cron.manage` 的 `pause`/`resume`/`remove` 必须将任务 ID 放在 `name` 字段，严禁传 `job_id`；
 *   - 所有定时轮询与防抖器必须在 `dispose()` 时全部清理，禁止悬挂定时器。
 */

import {
  BUILTIN_BLUEPRINTS,
  mergeBlueprintCatalog,
  mergeMultiProfileCronJobs,
  normalizeCronListResult,
  normalizeGatewayBlueprints,
  type CronCancelResult,
  type CronJobCreateDraft,
  type CronJobItem,
  type CronManageParams,
  type CronManageResult,
  type CronRunPhase,
  type CronRunState,
  type CronStatusResult,
  type CronSubmitResult,
  type HermesGatewayClient,
} from '@hermes-flux/core';
import type { AutomationMutationResult, AutomationViewTab, t as uiT } from '@hermes-flux/ui';
import {
  createAutomationRestClient,
  describeAutomationRestError,
  isAutomationRestEndpointMissing,
  type AutomationHttpProxyFn,
  type AutomationRestClient,
} from '../automationRest.js';
import type { AppState } from '../state/appState.js';

export interface AutomationRestConnectionTarget {
  readonly baseUrl: string;
  readonly ticket?: string;
}

export interface AutomationServiceDeps {
  getState: () => AppState;
  render: () => void;
  t: (key: Parameters<typeof uiT>[0], params?: Record<string, string | number>) => string;
  showToast: (message: string) => void;
  describeRpcError: (err: unknown) => string;
  getGatewayClient: () => HermesGatewayClient | null;
  getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  resolveFocusedGatewayId?: (state: AppState) => string | undefined;
  getRestTarget?: (gatewayId?: string) => AutomationRestConnectionTarget | null;
  getHttpProxy?: () => AutomationHttpProxyFn | null;
  onOpenDesktopRightPod?: () => void;
  onCloseDesktopRightPod?: () => void;
  onToggleDesktopFullscreen?: () => void;
  debounceMs?: number;
  pollIntervalMs?: number;
  maxStatusPolls?: number;
  nowMs?: () => number;
}

export interface AutomationService {
  openDashboard(options?: {
    tab?: AutomationViewTab;
    profileFilter?: string;
    gatewayId?: string;
  }): void;
  closeDashboard(): void;
  selectTab(tab: AutomationViewTab): void;
  selectProfileFilter(profile: string): void;
  selectGateway(gatewayId: string): void;
  ensureLoaded(options?: { force?: boolean }): Promise<void>;
  loadJobs(options?: { force?: boolean; silent?: boolean }): Promise<void>;
  loadBlueprints(options?: { force?: boolean }): Promise<void>;
  createJob(draft: CronJobCreateDraft): Promise<AutomationMutationResult>;
  updateJob(originalJob: CronJobItem, draft: CronJobCreateDraft): Promise<AutomationMutationResult>;
  togglePauseJob(job: CronJobItem): Promise<AutomationMutationResult>;
  deleteJob(job: CronJobItem): Promise<AutomationMutationResult>;
  runJobNow(job: CronJobItem): Promise<AutomationMutationResult>;
  cancelJobRun(job: CronJobItem): Promise<AutomationMutationResult>;
  toggleFullscreen(): void;
  handleCronChanged(gatewayId?: string): void;
  dispose(): void;
}

function isRpcMethodNotFound(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && err.includes('-32601');
  }
  const record = err as Record<string, unknown>;
  if (record.code === -32601) return true;
  const msg = typeof record.message === 'string' ? record.message : '';
  return msg.includes('-32601') || msg.toLowerCase().includes('method not found');
}

function mapSubmitOrStatusPhase(status: string | undefined): CronRunPhase {
  const normalized = (status ?? '').trim().toLowerCase();
  if (normalized === 'completed' || normalized === 'done' || normalized === 'succeeded' || normalized === 'ok') {
    return 'completed';
  }
  if (normalized === 'failed' || normalized === 'error' || normalized === 'rejected' || normalized === 'missing') {
    return 'failed';
  }
  if (normalized === 'cancelled' || normalized === 'canceled' || normalized === 'aborted') {
    return 'cancelled';
  }
  if (normalized === 'running') {
    return 'running';
  }
  if (normalized === 'queued' || normalized === 'accepted') {
    return 'queued';
  }
  return 'queued';
}

function assertCronManageSuccess(res: CronManageResult): void {
  if (res.success === false) {
    throw new Error(res.error?.trim() || 'cron.manage failed');
  }
}

function isTerminalRunPhase(phase: CronRunPhase): boolean {
  return phase === 'completed' || phase === 'failed' || phase === 'cancelled';
}

export function createAutomationService(deps: AutomationServiceDeps): AutomationService {
  let jobsGeneration = 0;
  let blueprintsGeneration = 0;
  let disposed = false;
  let requestCounter = 0;
  let cronChangedTimer: ReturnType<typeof setTimeout> | null = null;
  const pollTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pollErrorCounts = new Map<string, number>();
  let lastLoadedProfilesKey = '';

  const debounceMs = deps.debounceMs ?? 250;
  const pollIntervalMs = deps.pollIntervalMs ?? 1500;
  const maxStatusPolls = deps.maxStatusPolls ?? 20;
  const now = (): number => (deps.nowMs ? deps.nowMs() : Date.now());

  const nextRequestId = (): string => {
    requestCounter += 1;
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return `cron_${globalThis.crypto.randomUUID()}`;
    }
    return `cron_${now().toString(36)}_${requestCounter}`;
  };

  const resolveTargetGatewayId = (): string | undefined => {
    const state = deps.getState();
    return (
      state.automationGatewayId ||
      state.settingsGatewayId ||
      deps.resolveFocusedGatewayId?.(state) ||
      state.activeGatewayId ||
      undefined
    );
  };

  const resolveRpcClient = (gatewayId?: string): HermesGatewayClient | null => {
    const gwId = gatewayId ?? resolveTargetGatewayId();
    if (deps.getClientForGateway) {
      return deps.getClientForGateway(gwId) ?? (gwId ? null : deps.getGatewayClient());
    }
    return deps.getGatewayClient();
  };

  const resolveRestClient = (gatewayId?: string): AutomationRestClient | null => {
    const proxy = deps.getHttpProxy?.();
    const target = deps.getRestTarget?.(gatewayId ?? resolveTargetGatewayId());
    if (!proxy || !target?.baseUrl) return null;
    return createAutomationRestClient({
      baseUrl: target.baseUrl,
      ...(target.ticket ? { ticket: target.ticket } : {}),
      proxy,
    });
  };

  const isTargetGatewayConnected = (gatewayId?: string): boolean => {
    const client = resolveRpcClient(gatewayId);
    if (client) {
      if (typeof client.getState === 'function') {
        const fsmState = client.getState();
        return fsmState === 'CONNECTED';
      }
      return true;
    }
    return deps.getState().gatewayConnected;
  };

  const addPendingJobId = (jobId: string): void => {
    const state = deps.getState();
    if (!state.automationPendingJobIds.includes(jobId)) {
      state.automationPendingJobIds = [...state.automationPendingJobIds, jobId];
      deps.render();
    }
  };

  const removePendingJobId = (jobId: string): void => {
    const state = deps.getState();
    if (state.automationPendingJobIds.includes(jobId)) {
      state.automationPendingJobIds = state.automationPendingJobIds.filter((id) => id !== jobId);
      deps.render();
    }
  };

  const clearPollTimer = (jobId: string): void => {
    const existing = pollTimers.get(jobId);
    if (existing !== undefined) {
      clearTimeout(existing);
      pollTimers.delete(jobId);
    }
  };

  const setRunState = (jobId: string, next: CronRunState): void => {
    const state = deps.getState();
    state.automationRunStates = {
      ...state.automationRunStates,
      [jobId]: next,
    };
    deps.render();
  };

  const scheduleRunStatusPoll = (
    jobId: string,
    gatewayId: string | undefined,
    sessionId: string | undefined,
    admissionId: string | undefined,
    attempt: number,
  ): void => {
    clearPollTimer(jobId);
    if (disposed || (!sessionId && !admissionId)) {
      return;
    }
    if (attempt >= maxStatusPolls) {
      pollErrorCounts.delete(jobId);
      const current = deps.getState().automationRunStates[jobId];
      if (current && !isTerminalRunPhase(current.phase)) {
        setRunState(jobId, {
          ...current,
          phase: 'failed',
          updatedAtMs: now(),
          message: deps.t('automation.runFailedLabel'),
        });
        void loadJobs({ force: true, silent: true });
      }
      return;
    }
    const timer = setTimeout(() => {
      pollTimers.delete(jobId);
      if (disposed) return;
      void pollRunStatusOnce(jobId, gatewayId, sessionId, admissionId, attempt);
    }, pollIntervalMs);
    pollTimers.set(jobId, timer);
  };

  const pollRunStatusOnce = async (
    jobId: string,
    gatewayId: string | undefined,
    sessionId: string | undefined,
    admissionId: string | undefined,
    attempt: number,
  ): Promise<void> => {
    if (disposed) return;
    const client = resolveRpcClient(gatewayId);
    const current = deps.getState().automationRunStates[jobId];
    if (!client || !current || isTerminalRunPhase(current.phase)) {
      return;
    }
    try {
      const res = await client.call<CronStatusResult>('cron.status', {
        ...(sessionId ? { session_id: sessionId } : {}),
        ...(admissionId ? { admission_id: admissionId } : {}),
      });
      if (disposed) return;
      pollErrorCounts.delete(jobId);
      const nextPhase = mapSubmitOrStatusPhase(res.status);
      const msg = typeof res.message === 'string' && res.message.trim() ? res.message.trim() : undefined;
      setRunState(jobId, {
        ...current,
        phase: nextPhase,
        updatedAtMs: now(),
        ...(msg ? { message: msg } : {}),
      });
      if (isTerminalRunPhase(nextPhase)) {
        void loadJobs({ force: true, silent: true });
      } else {
        scheduleRunStatusPoll(jobId, gatewayId, sessionId, admissionId, attempt + 1);
      }
    } catch (err) {
      if (disposed) return;
      const errCount = (pollErrorCounts.get(jobId) ?? 0) + 1;
      pollErrorCounts.set(jobId, errCount);
      if (errCount >= 3) {
        pollErrorCounts.delete(jobId);
        setRunState(jobId, {
          ...current,
          phase: 'failed',
          updatedAtMs: now(),
          message: deps.describeRpcError(err),
        });
        return;
      }
      scheduleRunStatusPoll(jobId, gatewayId, sessionId, admissionId, attempt + 1);
    }
  };

  const resolveTargetProfiles = (state: AppState, gatewayId: string | undefined): string[] => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const p of state.profiles) {
      if (gatewayId && p.gatewayId && p.gatewayId !== gatewayId) continue;
      const trimmed = p.name.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(trimmed);
    }
    if (names.length > 0) return names;
    const fallback = (state.profileName || 'default').trim() || 'default';
    return [fallback];
  };

  async function loadJobs(options?: { force?: boolean; silent?: boolean }): Promise<void> {
    if (disposed) return;
    const state = deps.getState();
    const targetGw = resolveTargetGatewayId();
    const client = resolveRpcClient(targetGw);
    const restClient = resolveRestClient(targetGw);
    const connected = isTargetGatewayConnected(targetGw);

    if (!connected || (!client && !restClient)) {
      jobsGeneration += 1;
      lastLoadedProfilesKey = '';
      if (state.automationJobsState.status !== 'ready' || options?.force) {
        state.automationJobsState = { status: 'idle' };
        state.automationGatewayRunning = undefined;
        deps.render();
      }
      return;
    }

    const targetProfiles = resolveTargetProfiles(state, targetGw);
    const profilesKey = `${targetGw || ''}::${targetProfiles.join(',')}`;
    if (!options?.force && state.automationJobsState.status === 'ready' && profilesKey === lastLoadedProfilesKey) {
      return;
    }

    const gen = ++jobsGeneration;
    if (!options?.silent && state.automationJobsState.status !== 'ready') {
      state.automationJobsState = { status: 'loading' };
      deps.render();
    }

    try {
      let normalized: { jobs: CronJobItem[]; gatewayRunning?: boolean };
      if (client) {
        if (targetProfiles.length <= 1) {
          const singleProfile = targetProfiles[0] || 'default';
          try {
            const rpcResult = await client.call<CronManageResult>('cron.manage', {
              action: 'list',
              include_disabled: true,
              profile: singleProfile,
            });
            assertCronManageSuccess(rpcResult);
            normalized = normalizeCronListResult(rpcResult, singleProfile);
          } catch (rpcErr) {
            if (!isRpcMethodNotFound(rpcErr) || !restClient) {
              throw rpcErr;
            }
            const restResult = await restClient.fetchJobs();
            normalized = normalizeCronListResult({
              jobs: restResult.jobs,
              ...(restResult.running !== undefined ? { gateway_running: restResult.running } : {}),
            });
          }
        } else {
          const settled = await Promise.allSettled(
            targetProfiles.map(async (profileName) => {
              const rpcResult = await client.call<CronManageResult>('cron.manage', {
                action: 'list',
                include_disabled: true,
                profile: profileName,
              });
              assertCronManageSuccess(rpcResult);
              return { profile: profileName, result: normalizeCronListResult(rpcResult, profileName) };
            }),
          );
          const fulfilled = settled.filter(
            (r): r is PromiseFulfilledResult<{ profile: string; result: ReturnType<typeof normalizeCronListResult> }> =>
              r.status === 'fulfilled',
          );
          if (fulfilled.length === 0) {
            const rejectedReasons = settled
              .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
              .map((r) => r.reason);
            const allNotFound =
              rejectedReasons.length > 0 && rejectedReasons.every((reason) => isRpcMethodNotFound(reason));
            if (allNotFound && restClient) {
              const restResult = await restClient.fetchJobs();
              normalized = normalizeCronListResult({
                jobs: restResult.jobs,
                ...(restResult.running !== undefined ? { gateway_running: restResult.running } : {}),
              });
            } else {
              throw rejectedReasons[0] ?? new Error('cron.manage failed');
            }
          } else {
            const batches = fulfilled.map((f) => ({ profile: f.value.profile, jobs: f.value.result.jobs }));
            const runningFlags = fulfilled
              .map((f) => f.value.result.gatewayRunning)
              .filter((v): v is boolean => typeof v === 'boolean');
            const gatewayRunning = runningFlags.includes(false)
              ? false
              : runningFlags.includes(true)
                ? true
                : undefined;
            normalized = {
              jobs: mergeMultiProfileCronJobs(batches),
              ...(gatewayRunning !== undefined ? { gatewayRunning } : {}),
            };
          }
        }
      } else if (restClient) {
        const restResult = await restClient.fetchJobs();
        normalized = normalizeCronListResult({
          jobs: restResult.jobs,
          ...(restResult.running !== undefined ? { gateway_running: restResult.running } : {}),
        });
      } else {
        normalized = { jobs: [] };
      }

      if (disposed || gen !== jobsGeneration) return;
      lastLoadedProfilesKey = profilesKey;
      state.automationJobsState = { status: 'ready', data: normalized.jobs };
      state.automationGatewayRunning = normalized.gatewayRunning;
      deps.render();
    } catch (err) {
      if (disposed || gen !== jobsGeneration) return;
      const msg = isRpcMethodNotFound(err)
        ? deps.describeRpcError(err)
        : describeAutomationRestError(err, deps.t) || deps.describeRpcError(err);
      if (!options?.silent || state.automationJobsState.status !== 'ready') {
        state.automationJobsState = { status: 'error', message: msg };
      }
      deps.render();
    }
  }

  async function loadBlueprints(options?: { force?: boolean }): Promise<void> {
    if (disposed) return;
    const state = deps.getState();
    if (!options?.force && state.automationBlueprintsState.status === 'ready') {
      return;
    }
    const targetGw = resolveTargetGatewayId();
    const restClient = resolveRestClient(targetGw);
    const connected = isTargetGatewayConnected(targetGw);
    const gen = ++blueprintsGeneration;

    if (!connected || !restClient) {
      state.automationBlueprintsState = {
        status: 'ready',
        data: BUILTIN_BLUEPRINTS,
      };
      deps.render();
      return;
    }

    if (state.automationBlueprintsState.status !== 'ready') {
      state.automationBlueprintsState = { status: 'loading' };
      deps.render();
    }

    try {
      const res = await restClient.fetchBlueprints();
      if (disposed || gen !== blueprintsGeneration) return;
      const gatewayBlueprints = normalizeGatewayBlueprints(res.blueprints);
      state.automationBlueprintsState = {
        status: 'ready',
        data: mergeBlueprintCatalog(gatewayBlueprints, BUILTIN_BLUEPRINTS),
      };
      deps.render();
    } catch (err) {
      if (disposed || gen !== blueprintsGeneration) return;
      if (isAutomationRestEndpointMissing(err)) {
        state.automationBlueprintsState = {
          status: 'ready',
          data: BUILTIN_BLUEPRINTS,
        };
      } else {
        state.automationBlueprintsState = {
          status: 'ready',
          data: BUILTIN_BLUEPRINTS,
          warning: describeAutomationRestError(err, deps.t),
        };
      }
      deps.render();
    }
  }

  async function ensureLoaded(options?: { force?: boolean }): Promise<void> {
    await Promise.all([loadJobs(options), loadBlueprints(options)]);
  }

  async function createJob(draft: CronJobCreateDraft): Promise<AutomationMutationResult> {
    const targetGw = resolveTargetGatewayId();
    const client = resolveRpcClient(targetGw);
    if (!client) {
      const msg = deps.t('automation.gatewayOfflineBanner');
      deps.showToast(msg);
      return { ok: false, message: msg };
    }
    const trimmedName = draft.name.trim();
    const params: CronManageParams = {
      action: 'add',
      name: trimmedName,
      schedule: draft.schedule.trim(),
      prompt: draft.prompt.trim(),
      profile: draft.profile.trim(),
      ...(draft.deliver?.trim() ? { deliver: draft.deliver.trim() } : {}),
      ...(draft.repeat?.trim() ? { repeat: draft.repeat.trim() } : {}),
      ...(draft.continuity ? { continuity: true } : {}),
    };
    try {
      const res = await client.call<CronManageResult>('cron.manage', params);
      assertCronManageSuccess(res);
      const okMsg = deps.t('automation.jobCreatedNotice', { name: trimmedName });
      deps.showToast(okMsg);
      await loadJobs({ force: true, silent: true });
      return { ok: true, message: okMsg };
    } catch (err) {
      const msg = deps.describeRpcError(err);
      deps.showToast(msg);
      return { ok: false, message: msg };
    }
  }

  async function updateJob(
    originalJob: CronJobItem,
    draft: CronJobCreateDraft,
  ): Promise<AutomationMutationResult> {
    if (originalJob.noAgent || originalJob.script || originalJob.monitorScript) {
      const msg = deps.t('automation.editScriptUnsupported');
      deps.showToast(msg);
      return { ok: false, message: msg };
    }
    const targetGw = resolveTargetGatewayId();
    const client = resolveRpcClient(targetGw);
    if (!client) {
      const msg = deps.t('automation.gatewayOfflineBanner');
      deps.showToast(msg);
      return { ok: false, message: msg };
    }
    const trimmedName = draft.name.trim();
    const trimmedProfile = draft.profile.trim();
    const addParams: CronManageParams = {
      action: 'add',
      name: trimmedName,
      schedule: draft.schedule.trim(),
      prompt: draft.prompt.trim(),
      profile: trimmedProfile,
      ...(draft.deliver?.trim() ? { deliver: draft.deliver.trim() } : {}),
      ...(draft.repeat?.trim() ? { repeat: draft.repeat.trim() } : {}),
      ...(draft.continuity ? { continuity: true } : {}),
    };
    addPendingJobId(originalJob.jobId);
    try {
      const addRes = await client.call<CronManageResult>('cron.manage', addParams);
      assertCronManageSuccess(addRes);

      if (!originalJob.enabled) {
        const createdObj =
          addRes && typeof addRes.job === 'object' && addRes.job !== null
            ? (addRes.job as Record<string, unknown>)
            : null;
        const createdId =
          (typeof createdObj?.id === 'string' && createdObj.id.trim()) ||
          (typeof createdObj?.job_id === 'string' && createdObj.job_id.trim()) ||
          trimmedName;
        const pauseRes = await client.call<CronManageResult>('cron.manage', {
          action: 'pause',
          name: createdId,
          ...(trimmedProfile ? { profile: trimmedProfile } : {}),
        });
        assertCronManageSuccess(pauseRes);
      }

      const rmRes = await client.call<CronManageResult>('cron.manage', {
        action: 'remove',
        name: originalJob.jobId,
        ...(originalJob.profile ? { profile: originalJob.profile } : {}),
      });
      assertCronManageSuccess(rmRes);

      clearPollTimer(originalJob.jobId);
      const okMsg = deps.t('automation.jobUpdatedNotice', { name: trimmedName });
      deps.showToast(okMsg);
      await loadJobs({ force: true, silent: true });
      return { ok: true, message: okMsg };
    } catch (err) {
      const msg = deps.describeRpcError(err);
      deps.showToast(msg);
      return { ok: false, message: msg };
    } finally {
      removePendingJobId(originalJob.jobId);
    }
  }

  async function togglePauseJob(job: CronJobItem): Promise<AutomationMutationResult> {
    const targetGw = resolveTargetGatewayId();
    const client = resolveRpcClient(targetGw);
    if (!client) {
      const msg = deps.t('automation.gatewayOfflineBanner');
      deps.showToast(msg);
      return { ok: false, message: msg };
    }
    const nextAction = job.enabled ? 'pause' : 'resume';
    addPendingJobId(job.jobId);
    try {
      // 契约规定 pause/resume/remove 均通过 name 字段传递任务标识
      const res = await client.call<CronManageResult>('cron.manage', {
        action: nextAction,
        name: job.jobId,
        ...(job.profile ? { profile: job.profile } : {}),
      });
      assertCronManageSuccess(res);
      const okMsg = deps.t(job.enabled ? 'automation.jobPausedNotice' : 'automation.jobResumedNotice', {
        name: job.name,
      });
      deps.showToast(okMsg);
      await loadJobs({ force: true, silent: true });
      return { ok: true, message: okMsg };
    } catch (err) {
      const msg = deps.describeRpcError(err);
      deps.showToast(msg);
      return { ok: false, message: msg };
    } finally {
      removePendingJobId(job.jobId);
    }
  }

  async function deleteJob(job: CronJobItem): Promise<AutomationMutationResult> {
    const targetGw = resolveTargetGatewayId();
    const client = resolveRpcClient(targetGw);
    if (!client) {
      const msg = deps.t('automation.gatewayOfflineBanner');
      deps.showToast(msg);
      return { ok: false, message: msg };
    }
    addPendingJobId(job.jobId);
    try {
      const res = await client.call<CronManageResult>('cron.manage', {
        action: 'remove',
        name: job.jobId,
        ...(job.profile ? { profile: job.profile } : {}),
      });
      assertCronManageSuccess(res);
      clearPollTimer(job.jobId);
      const okMsg = deps.t('automation.jobDeletedNotice', { name: job.name });
      deps.showToast(okMsg);
      await loadJobs({ force: true, silent: true });
      return { ok: true, message: okMsg };
    } catch (err) {
      const msg = deps.describeRpcError(err);
      deps.showToast(msg);
      return { ok: false, message: msg };
    } finally {
      removePendingJobId(job.jobId);
    }
  }

  async function runJobNow(job: CronJobItem): Promise<AutomationMutationResult> {
    const targetGw = resolveTargetGatewayId();
    const client = resolveRpcClient(targetGw);
    const restClient = resolveRestClient(targetGw);
    if (!client && !restClient) {
      const msg = deps.t('automation.gatewayOfflineBanner');
      deps.showToast(msg);
      return { ok: false, message: msg };
    }

    const requestId = nextRequestId();
    const startedAtMs = now();
    clearPollTimer(job.jobId);
    pollErrorCounts.delete(job.jobId);
    setRunState(job.jobId, {
      jobId: job.jobId,
      phase: 'submitting',
      requestId,
      startedAtMs,
      updatedAtMs: startedAtMs,
    });
    addPendingJobId(job.jobId);

    try {
      if (client) {
        try {
          const res = await client.call<CronSubmitResult & { status?: string; message?: string }>('cron.submit', {
            job_id: job.jobId,
            request_id: requestId,
          });
          const rawStatus = typeof res.status === 'string' ? res.status : undefined;
          const phase = mapSubmitOrStatusPhase(rawStatus);
          const msg = typeof res.message === 'string' && res.message.trim() ? res.message.trim() : undefined;
          setRunState(job.jobId, {
            jobId: job.jobId,
            phase,
            requestId,
            ...(res.session_id ? { sessionId: res.session_id } : {}),
            ...(res.admission_id ? { admissionId: res.admission_id } : {}),
            startedAtMs,
            updatedAtMs: now(),
            ...(msg ? { message: msg } : {}),
          });
          const okMsg = deps.t('automation.jobSubmittedNotice');
          deps.showToast(okMsg);
          if (isTerminalRunPhase(phase)) {
            void loadJobs({ force: true, silent: true });
          } else if (res.session_id || res.admission_id) {
            scheduleRunStatusPoll(job.jobId, targetGw, res.session_id, res.admission_id, 0);
          }
          return { ok: true, message: okMsg };
        } catch (rpcErr) {
          if (!isRpcMethodNotFound(rpcErr) || !restClient) {
            throw rpcErr;
          }
        }
      }

      if (!restClient) {
        throw new Error(deps.t('automation.jobRunUnsupported'));
      }
      await restClient.runJob(job.jobId, job.profile);
      setRunState(job.jobId, {
        jobId: job.jobId,
        phase: 'queued',
        requestId,
        startedAtMs,
        updatedAtMs: now(),
      });
      const okMsg = deps.t('automation.jobSubmittedNotice');
      deps.showToast(okMsg);
      void loadJobs({ force: true, silent: true });
      return { ok: true, message: okMsg };
    } catch (err) {
      const msg = isAutomationRestEndpointMissing(err) || isRpcMethodNotFound(err)
        ? deps.t('automation.jobRunUnsupported')
        : deps.describeRpcError(err);
      setRunState(job.jobId, {
        jobId: job.jobId,
        phase: 'failed',
        requestId,
        startedAtMs,
        updatedAtMs: now(),
        message: msg,
      });
      deps.showToast(msg);
      return { ok: false, message: msg };
    } finally {
      removePendingJobId(job.jobId);
    }
  }

  async function cancelJobRun(job: CronJobItem): Promise<AutomationMutationResult> {
    const targetGw = resolveTargetGatewayId();
    const client = resolveRpcClient(targetGw);
    const runState = deps.getState().automationRunStates[job.jobId];
    if (!client || !runState || (!runState.sessionId && !runState.admissionId)) {
      return { ok: false };
    }
    clearPollTimer(job.jobId);
    addPendingJobId(job.jobId);
    try {
      const res = await client.call<CronCancelResult>('cron.cancel', {
        ...(runState.sessionId ? { session_id: runState.sessionId } : {}),
        ...(runState.admissionId ? { admission_id: runState.admissionId } : {}),
      });
      if (!res.ok) {
        return { ok: false };
      }
      setRunState(job.jobId, {
        ...runState,
        phase: 'cancelled',
        updatedAtMs: now(),
      });
      void loadJobs({ force: true, silent: true });
      return { ok: true };
    } catch (err) {
      const msg = deps.describeRpcError(err);
      deps.showToast(msg);
      return { ok: false, message: msg };
    } finally {
      removePendingJobId(job.jobId);
    }
  }

  function handleCronChanged(gatewayId?: string): void {
    if (disposed) return;
    const activeGw = resolveTargetGatewayId();
    if (gatewayId && activeGw && gatewayId !== activeGw) {
      return;
    }
    if (cronChangedTimer !== null) {
      clearTimeout(cronChangedTimer);
    }
    cronChangedTimer = setTimeout(() => {
      cronChangedTimer = null;
      if (disposed) return;
      void loadJobs({ force: true, silent: true });
    }, debounceMs);
  }

  function openDashboard(options?: {
    tab?: AutomationViewTab;
    profileFilter?: string;
    gatewayId?: string;
  }): void {
    const state = deps.getState();
    state.isAutomationOpen = true;
    if (options?.tab) {
      state.automationTab = options.tab;
    }
    if (options?.profileFilter !== undefined) {
      state.automationProfileFilter = options.profileFilter;
    }
    if (options?.gatewayId !== undefined && options.gatewayId !== state.automationGatewayId) {
      state.automationGatewayId = options.gatewayId;
      lastLoadedProfilesKey = '';
      state.automationJobsState = { status: 'idle' };
      state.automationBlueprintsState = { status: 'idle' };
    }
    deps.onOpenDesktopRightPod?.();
    deps.render();
    void ensureLoaded();
  }

  function closeDashboard(): void {
    const state = deps.getState();
    const wasOpen = state.isAutomationOpen;
    state.isAutomationOpen = false;
    if (deps.onCloseDesktopRightPod) {
      deps.onCloseDesktopRightPod();
    } else if (wasOpen) {
      deps.render();
    }
  }

  function toggleFullscreen(): void {
    deps.onToggleDesktopFullscreen?.();
  }

  function selectTab(tab: AutomationViewTab): void {
    const state = deps.getState();
    state.automationTab = tab;
    deps.render();
    if (tab === 'blueprints' && state.automationBlueprintsState.status === 'idle') {
      void loadBlueprints();
    } else if (tab === 'jobs' && state.automationJobsState.status === 'idle') {
      void loadJobs();
    }
  }

  function selectProfileFilter(profile: string): void {
    const state = deps.getState();
    state.automationProfileFilter = profile || 'all';
    deps.render();
  }

  function selectGateway(gatewayId: string): void {
    const state = deps.getState();
    if (state.automationGatewayId === gatewayId) return;
    state.automationGatewayId = gatewayId;
    lastLoadedProfilesKey = '';
    state.automationProfileFilter = 'all';
    state.automationJobsState = { status: 'idle' };
    state.automationBlueprintsState = { status: 'idle' };
    state.automationRunStates = {};
    deps.render();
    void ensureLoaded({ force: true });
  }

  function dispose(): void {
    disposed = true;
    jobsGeneration += 1;
    blueprintsGeneration += 1;
    if (cronChangedTimer !== null) {
      clearTimeout(cronChangedTimer);
      cronChangedTimer = null;
    }
    for (const timer of pollTimers.values()) {
      clearTimeout(timer);
    }
    pollTimers.clear();
    pollErrorCounts.clear();
  }

  return {
    openDashboard,
    closeDashboard,
    selectTab,
    selectProfileFilter,
    selectGateway,
    ensureLoaded,
    loadJobs,
    loadBlueprints,
    createJob,
    updateJob,
    togglePauseJob,
    deleteJob,
    runJobNow,
    cancelJobRun,
    toggleFullscreen,
    handleCronChanged,
    dispose,
  };
}
