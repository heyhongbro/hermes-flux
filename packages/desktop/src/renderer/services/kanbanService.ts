/**
 * 多网关任务看板应用服务 (services/kanbanService.ts)
 *
 * 【设计意图 (Why)】
 *   - 跨所有已连接网关聚合 Kanban 看板与任务列表，代数 generation fence 拦截过期异步响应；
 *   - 断线时保留该网关最后一次缓存的任务（供 UI 如实展示「离线缓存」）；
 *   - 404/405/501 插件缺失时记录到 `pluginUnavailableGatewayIds` 并平滑降级；
 *   - 看板打开时按 8s（详情打开时 4s）轮询刷新，dispose() 时清理全部定时器。
 */

import {
  buildKanbanDraftFromMessage,
  kanbanBoardKey,
  kanbanTaskKey,
  type KanbanBoardMeta,
  type KanbanBucketId,
  type KanbanCreateDraft,
  type KanbanGatewayCapabilities,
  type KanbanTaskItem,
} from '@hermes-flux/core';
import type { KanbanMutationResult, KanbanViewMode, t as uiT } from '@hermes-flux/ui';
import type { AutomationHttpProxyFn } from '../automationRest.js';
import type { AutomationRestConnectionTarget } from './automationService.js';
import { createKanbanRestClient, isKanbanPluginMissingError, type KanbanRestClient } from '../kanbanRest.js';
import type { AppState } from '../state/appState.js';

export interface KanbanServiceDeps {
  readonly getState: () => AppState;
  readonly render: () => void;
  readonly t: (key: Parameters<typeof uiT>[0], params?: Record<string, string | number>) => string;
  readonly showToast: (message: string) => void;
  readonly getConnectedGatewayIds: () => readonly string[];
  readonly getRestTarget: (gatewayId: string) => AutomationRestConnectionTarget | null;
  readonly getHttpProxy: () => AutomationHttpProxyFn | null;
  readonly onOpenDesktopRightPod?: () => void;
  readonly onCloseDesktopRightPod?: () => void;
  readonly onToggleDesktopFullscreen?: () => void;
  readonly boardPollMs?: number;
  readonly detailPollMs?: number;
  readonly runningPollMs?: number;
}

export interface KanbanService {
  openWorkspace(): void;
  closeWorkspace(): void;
  toggleFullscreen(): void;
  selectViewMode(mode: KanbanViewMode): void;
  selectBucket(bucket: KanbanBucketId): void;
  selectGatewayFilter(gatewayId: string): void;
  selectBoard(boardKey: string): void;
  selectTask(taskKey: string | null): void;
  ensureLoaded(options?: { force?: boolean }): Promise<void>;
  refresh(options?: { silent?: boolean }): Promise<void>;
  loadTaskDetail(task: KanbanTaskItem, options?: { silent?: boolean }): Promise<void>;
  loadTaskLog(task: KanbanTaskItem, options?: { silent?: boolean }): Promise<void>;
  createTask(draft: KanbanCreateDraft): Promise<KanbanMutationResult>;
  decomposeTask(task: KanbanTaskItem): Promise<KanbanMutationResult>;
  abortTask(task: KanbanTaskItem, reason?: string): Promise<KanbanMutationResult>;
  assignTask(task: KanbanTaskItem, assignee: string): Promise<KanbanMutationResult>;
  approveTask(task: KanbanTaskItem): Promise<KanbanMutationResult>;
  requestChanges(task: KanbanTaskItem, feedback: string): Promise<KanbanMutationResult>;
  retryBlockedTask(task: KanbanTaskItem): Promise<KanbanMutationResult>;
  startTask(task: KanbanTaskItem): Promise<KanbanMutationResult>;
  archiveTask(task: KanbanTaskItem): Promise<KanbanMutationResult>;
  addComment(task: KanbanTaskItem, body: string): Promise<KanbanMutationResult>;
  loadOrchestration(gatewayId: string): Promise<void>;
  saveOrchestration(
    gatewayId: string,
    patch: { orchestratorProfile?: string; defaultAssignee?: string },
  ): Promise<KanbanMutationResult>;
  saveProfileDescription(
    gatewayId: string,
    profileName: string,
    description: string,
  ): Promise<KanbanMutationResult>;
  autoDescribeProfile(
    gatewayId: string,
    profileName: string,
    overwrite?: boolean,
  ): Promise<{ ok: boolean; description?: string; message?: string }>;
  requestCreateFromMessage(options: {
    content: string;
    gatewayId?: string;
    assignee?: string;
    onOpenWorkspace?: () => void;
  }): void;
  consumePendingCreateDraft(nonce: number): void;
  dispose(): void;
}

export function createKanbanService(deps: KanbanServiceDeps): KanbanService {
  let loadGeneration = 0;
  let detailGeneration = 0;
  let logGeneration = 0;
  let pendingDraftNonce = 0;
  const orchestrationGenByGateway = new Map<string, number>();
  const rosterGenByGateway = new Map<string, number>();
  let disposed = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  const boardPollMs = deps.boardPollMs ?? 8000;
  const detailPollMs = deps.detailPollMs ?? 4000;
  const runningPollMs = deps.runningPollMs ?? 2500;

  const setCapability = (
    gatewayId: string,
    patch: Partial<KanbanGatewayCapabilities>,
  ): void => {
    const st = deps.getState();
    const prev: KanbanGatewayCapabilities = st.kanbanCapabilitiesByGateway[gatewayId] ?? {
      orchestration: 'unknown',
      decompose: 'unknown',
    };
    st.kanbanCapabilitiesByGateway = {
      ...st.kanbanCapabilitiesByGateway,
      [gatewayId]: { ...prev, ...patch },
    };
  };

  const setDecomposing = (taskKey: string, decomposing: boolean): void => {
    const st = deps.getState();
    const next = new Set(st.kanbanDecomposingTaskKeys);
    if (decomposing) next.add(taskKey);
    else next.delete(taskKey);
    st.kanbanDecomposingTaskKeys = [...next];
    deps.render();
  };

  const stopPolling = (): void => {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const resolveRest = (gatewayId: string): KanbanRestClient | null => {
    const proxy = deps.getHttpProxy();
    const target = deps.getRestTarget(gatewayId);
    if (!proxy || !target?.baseUrl) return null;
    return createKanbanRestClient({
      baseUrl: target.baseUrl,
      gatewayId,
      ...(target.ticket ? { ticket: target.ticket } : {}),
      proxy,
    });
  };

  const getCachedTasks = (): readonly KanbanTaskItem[] => {
    const st = deps.getState();
    return st.kanbanTasksState.status === 'ready' ? st.kanbanTasksState.data : [];
  };

  const schedulePoll = (): void => {
    stopPolling();
    if (disposed || !deps.getState().isKanbanOpen) return;
    const st = deps.getState();
    const selectedKey = st.kanbanSelectedTaskKey;
    const selected = selectedKey
      ? getCachedTasks().find((item) => kanbanTaskKey(item) === selectedKey)
      : undefined;
    const isHot = Boolean(
      selectedKey &&
        ((selected && selected.status === 'running') || st.kanbanDecomposingTaskKeys.includes(selectedKey)),
    );
    const delay = isHot ? runningPollMs : selectedKey ? detailPollMs : boardPollMs;
    pollTimer = setTimeout(() => {
      if (disposed || !deps.getState().isKanbanOpen) return;
      void refresh({ silent: true });
      const activeKey = deps.getState().kanbanSelectedTaskKey;
      if (activeKey) {
        const activeTask = getCachedTasks().find((item) => kanbanTaskKey(item) === activeKey);
        if (activeTask) {
          void loadTaskDetail(activeTask, { silent: true });
          if (activeTask.status === 'running') {
            void loadTaskLog(activeTask, { silent: true });
          }
        }
      }
      schedulePoll();
    }, delay);
  };

  const setPending = (taskKey: string, pending: boolean): void => {
    const st = deps.getState();
    const next = new Set(st.kanbanPendingTaskKeys);
    if (pending) next.add(taskKey);
    else next.delete(taskKey);
    st.kanbanPendingTaskKeys = [...next];
    deps.render();
  };

  const refresh = async (options?: { silent?: boolean }): Promise<void> => {
    if (disposed) return;
    const st = deps.getState();
    const gen = ++loadGeneration;
    const connectedIds = deps.getConnectedGatewayIds();
    const silent = Boolean(options?.silent);

    if (connectedIds.length === 0) {
      if (getCachedTasks().length === 0) {
        st.kanbanTasksState = { status: 'ready', data: [] };
      }
      st.kanbanPluginUnavailableGatewayIds = [];
      deps.render();
      return;
    }

    if (!silent && st.kanbanTasksState.status !== 'ready') {
      st.kanbanTasksState = { status: 'loading' };
      deps.render();
    }

    const nextBoards: KanbanBoardMeta[] = [];
    const nextTasks: KanbanTaskItem[] = [];
    const missingPlugin: string[] = [];
    const refreshedGateways = new Set<string>();
    const errors: string[] = [];

    await Promise.all(
      connectedIds.map(async (gwId) => {
        const client = resolveRest(gwId);
        if (!client) return;
        try {
          const { boards } = await client.fetchBoards();
          const effectiveBoards: KanbanBoardMeta[] =
            boards.length > 0
              ? boards
              : [{ gatewayId: gwId, slug: 'default', name: 'Default', isCurrent: true }];
          const boardEntries = await Promise.all(
            effectiveBoards.map(async (board) => {
              try {
                const snap = await client.fetchBoardSnapshot(board.slug, board.name);
                return { board: snap.assignees.length > 0 ? { ...board, assignees: snap.assignees } : board, tasks: snap.tasks };
              } catch (err) {
                if (isKanbanPluginMissingError(err)) {
                  if (!missingPlugin.includes(gwId)) missingPlugin.push(gwId);
                  return null;
                }
                throw err;
              }
            }),
          );
          for (const entry of boardEntries) {
            if (!entry) {
              nextBoards.push(...[]);
              continue;
            }
            nextBoards.push(entry.board);
            nextTasks.push(...entry.tasks);
          }
          if (boardEntries.every((entry) => entry === null)) {
            nextBoards.push(...effectiveBoards);
          }
          refreshedGateways.add(gwId);
        } catch (err) {
          if (isKanbanPluginMissingError(err)) {
            if (!missingPlugin.includes(gwId)) missingPlugin.push(gwId);
            return;
          }
          errors.push(err instanceof Error ? err.message : String(err));
        }
      }),
    );

    if (disposed || gen !== loadGeneration) return;

    // Preserve cached tasks from offline or transiently failed gateways
    const preservedBoards = st.kanbanBoards.filter((b) => !refreshedGateways.has(b.gatewayId));
    const preservedTasks = getCachedTasks().filter((item) => !refreshedGateways.has(item.gatewayId));
    const mergedBoards = [...nextBoards, ...preservedBoards];
    const mergedTasks = [...nextTasks, ...preservedTasks];

    st.kanbanBoards = mergedBoards;
    st.kanbanPluginUnavailableGatewayIds = missingPlugin;
    if (!st.kanbanSelectedBoardKey && mergedBoards.length > 0) {
      const preferred = mergedBoards.find((b) => b.isCurrent) ?? mergedBoards[0];
      st.kanbanSelectedBoardKey = kanbanBoardKey(preferred.gatewayId, preferred.slug);
    }

    if (mergedTasks.length === 0 && errors.length > 0 && refreshedGateways.size === 0) {
      st.kanbanTasksState = { status: 'error', message: errors[0] };
    } else {
      st.kanbanTasksState = { status: 'ready', data: mergedTasks };
    }
    deps.render();
  };

  const ensureLoaded = async (options?: { force?: boolean }): Promise<void> => {
    const st = deps.getState();
    st.isKanbanOpen = true;
    schedulePoll();
    if (!options?.force && st.kanbanTasksState.status === 'ready') return;
    await refresh();
  };

  const loadTaskDetail = async (task: KanbanTaskItem, options?: { silent?: boolean }): Promise<void> => {
    const st = deps.getState();
    const client = resolveRest(task.gatewayId);
    if (!client) return;
    const gen = ++detailGeneration;
    if (!options?.silent) {
      st.kanbanDetailState = { status: 'loading' };
      deps.render();
    }
    try {
      const detail = await client.fetchTaskDetail(task.boardSlug, task.boardName, task.id);
      if (disposed || gen !== detailGeneration) return;
      st.kanbanDetailState = { status: 'ready', data: detail };
      deps.render();
    } catch (err) {
      if (disposed || gen !== detailGeneration) return;
      if (!options?.silent) {
        st.kanbanDetailState = {
          status: 'error',
          message: err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed'),
        };
        deps.render();
      }
    }
  };

  const loadTaskLog = async (task: KanbanTaskItem, options?: { silent?: boolean }): Promise<void> => {
    const st = deps.getState();
    const client = resolveRest(task.gatewayId);
    if (!client) return;
    const gen = ++logGeneration;
    if (!options?.silent) {
      st.kanbanLogState = { status: 'loading' };
      deps.render();
    }
    try {
      const log = await client.fetchTaskLog(task.boardSlug, task.id);
      if (disposed || gen !== logGeneration) return;
      st.kanbanLogState = { status: 'ready', data: log };
      deps.render();
    } catch (err) {
      if (disposed || gen !== logGeneration) return;
      if (!options?.silent) {
        st.kanbanLogState = {
          status: 'error',
          message: err instanceof Error ? err.message : deps.t('kanban.logsError'),
        };
        deps.render();
      }
    }
  };

  const mutateTask = async (
    task: KanbanTaskItem,
    successNoticeKey: Parameters<typeof uiT>[0],
    fn: (client: KanbanRestClient) => Promise<void>,
    afterOk?: () => string | void,
  ): Promise<KanbanMutationResult> => {
    const client = resolveRest(task.gatewayId);
    if (!client) {
      const msg = deps.t('kanban.noticeDeviceOffline');
      deps.showToast(msg);
      return { ok: false, message: msg };
    }
    const key = kanbanTaskKey(task);
    setPending(key, true);
    try {
      await fn(client);
      const nextSelectedKey = afterOk?.();
      deps.showToast(deps.t(successNoticeKey));
      await refresh({ silent: true });
      const activeKey = deps.getState().kanbanSelectedTaskKey;
      if (nextSelectedKey && activeKey === nextSelectedKey) {
        const nextTask = getCachedTasks().find((item) => kanbanTaskKey(item) === nextSelectedKey);
        deps.getState().kanbanLogState = { status: 'idle' };
        if (nextTask) await loadTaskDetail(nextTask);
      } else if (activeKey === key) {
        await loadTaskDetail(task, { silent: true });
      }
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed');
      deps.showToast(msg);
      return { ok: false, message: msg };
    } finally {
      setPending(key, false);
    }
  };

  return {
    openWorkspace() {
      const st = deps.getState();
      st.isKanbanOpen = true;
      st.isAutomationOpen = false;
      deps.onOpenDesktopRightPod?.();
      deps.render();
      void ensureLoaded();
      schedulePoll();
    },
    closeWorkspace() {
      const st = deps.getState();
      st.isKanbanOpen = false;
      stopPolling();
      deps.onCloseDesktopRightPod?.();
      deps.render();
    },
    toggleFullscreen() {
      deps.onToggleDesktopFullscreen?.();
      deps.render();
    },
    selectViewMode(mode) {
      deps.getState().kanbanViewMode = mode;
      deps.render();
    },
    selectBucket(bucket) {
      deps.getState().kanbanBucket = bucket;
      deps.render();
    },
    selectGatewayFilter(gatewayId) {
      deps.getState().kanbanGatewayFilter = gatewayId;
      deps.render();
    },
    selectBoard(boardKey) {
      deps.getState().kanbanSelectedBoardKey = boardKey;
      deps.render();
    },
    selectTask(taskKey) {
      const st = deps.getState();
      st.kanbanSelectedTaskKey = taskKey;
      st.kanbanLogState = { status: 'idle' };
      if (!taskKey) {
        st.kanbanDetailState = { status: 'idle' };
        deps.render();
        schedulePoll();
        return;
      }
      const task = getCachedTasks().find((item) => kanbanTaskKey(item) === taskKey);
      deps.render();
      if (task) {
        void loadTaskDetail(task);
        if (task.status === 'running') void loadTaskLog(task);
      }
      schedulePoll();
    },
    ensureLoaded,
    refresh,
    loadTaskDetail,
    loadTaskLog,
    async createTask(draft) {
      const st = deps.getState();
      const targetBoard =
        st.kanbanBoards.find(
          (b) => (!draft.gatewayId || b.gatewayId === draft.gatewayId) && (!draft.boardSlug || b.slug === draft.boardSlug),
        ) ?? st.kanbanBoards[0];
      const gwId = draft.gatewayId || targetBoard?.gatewayId || deps.getConnectedGatewayIds()[0];
      const slug = draft.boardSlug || targetBoard?.slug || 'default';
      if (!gwId) {
        return { ok: false, message: deps.t('kanban.disconnectedTitle') };
      }
      const client = resolveRest(gwId);
      if (!client) {
        return { ok: false, message: deps.t('kanban.noticeDeviceOffline') };
      }
      try {
        const created = await client.createTask(slug, draft);
        const taskId = created.taskId;
        if (draft.mode !== 'decompose' || !taskId) {
          deps.showToast(created.warning ?? deps.t('kanban.noticeCreated'));
          await refresh({ silent: true });
          return { ok: true, ...(taskId ? { taskId } : {}) };
        }
        const createdKey = `${gwId}::${slug}::${taskId}`;
        setPending(createdKey, true);
        setDecomposing(createdKey, true);
        st.kanbanSelectedTaskKey = createdKey;
        await refresh({ silent: true });
        schedulePoll();
        try {
          const result = await client.decomposeTask(slug, taskId);
          setCapability(gwId, { decompose: 'supported' });
          if (!result.ok) {
            deps.showToast(
              deps.t('kanban.noticeDecomposeFailed', { reason: result.reason || deps.t('kanban.noticeActionFailed') }),
            );
          } else {
            const count = result.fanout || result.childIds.length;
            deps.showToast(deps.t('kanban.noticeDecomposed', { count }));
          }
        } catch (err) {
          if (isKanbanPluginMissingError(err)) {
            setCapability(gwId, { decompose: 'unsupported' });
            deps.showToast(deps.t('kanban.decomposeUnsupported'));
          } else {
            const msg = err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed');
            deps.showToast(deps.t('kanban.noticeDecomposeFailed', { reason: msg }));
          }
        } finally {
          setDecomposing(createdKey, false);
          setPending(createdKey, false);
        }
        await refresh({ silent: true });
        const refreshed = getCachedTasks().find((item) => kanbanTaskKey(item) === createdKey);
        if (refreshed && st.kanbanSelectedTaskKey === createdKey) {
          await loadTaskDetail(refreshed, { silent: true });
        }
        schedulePoll();
        return { ok: true, taskId };
      } catch (err) {
        const msg = err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed');
        return { ok: false, message: msg };
      }
    },
    async decomposeTask(task) {
      const client = resolveRest(task.gatewayId);
      if (!client) {
        const msg = deps.t('kanban.noticeDeviceOffline');
        deps.showToast(msg);
        return { ok: false, message: msg };
      }
      const key = kanbanTaskKey(task);
      setPending(key, true);
      setDecomposing(key, true);
      try {
        const result = await client.decomposeTask(task.boardSlug, task.id);
        setCapability(task.gatewayId, { decompose: 'supported' });
        if (!result.ok) {
          const msg = deps.t('kanban.noticeDecomposeFailed', {
            reason: result.reason || deps.t('kanban.noticeActionFailed'),
          });
          deps.showToast(msg);
          return { ok: false, message: msg };
        }
        const count = result.fanout || result.childIds.length;
        deps.showToast(deps.t('kanban.noticeDecomposed', { count }));
        await refresh({ silent: true });
        if (deps.getState().kanbanSelectedTaskKey === key) {
          await loadTaskDetail(task, { silent: true });
        }
        return { ok: true };
      } catch (err) {
        if (isKanbanPluginMissingError(err)) {
          setCapability(task.gatewayId, { decompose: 'unsupported' });
          const msg = deps.t('kanban.decomposeUnsupported');
          deps.showToast(msg);
          return { ok: false, message: msg };
        }
        const msg = err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed');
        deps.showToast(deps.t('kanban.noticeDecomposeFailed', { reason: msg }));
        return { ok: false, message: msg };
      } finally {
        setDecomposing(key, false);
        setPending(key, false);
      }
    },
    abortTask(task, reason) {
      return mutateTask(task, 'kanban.noticeAborted', async (client) => {
        await client.abortTask(task.boardSlug, task.id, reason);
      });
    },
    async loadOrchestration(gatewayId) {
      if (disposed || !gatewayId) return;
      const client = resolveRest(gatewayId);
      if (!client) return;
      const st = deps.getState();
      const orchGen = (orchestrationGenByGateway.get(gatewayId) ?? 0) + 1;
      const rosterGen = (rosterGenByGateway.get(gatewayId) ?? 0) + 1;
      orchestrationGenByGateway.set(gatewayId, orchGen);
      rosterGenByGateway.set(gatewayId, rosterGen);
      st.kanbanOrchestrationByGateway = {
        ...st.kanbanOrchestrationByGateway,
        [gatewayId]: { status: 'loading' },
      };
      st.kanbanRosterByGateway = {
        ...st.kanbanRosterByGateway,
        [gatewayId]: { status: 'loading' },
      };
      deps.render();

      await Promise.all([
        (async () => {
          try {
            const data = await client.fetchOrchestration();
            if (disposed || orchestrationGenByGateway.get(gatewayId) !== orchGen) return;
            setCapability(gatewayId, { orchestration: 'supported' });
            st.kanbanOrchestrationByGateway = {
              ...st.kanbanOrchestrationByGateway,
              [gatewayId]: { status: 'ready', data },
            };
          } catch (err) {
            if (disposed || orchestrationGenByGateway.get(gatewayId) !== orchGen) return;
            if (isKanbanPluginMissingError(err)) {
              setCapability(gatewayId, { orchestration: 'unsupported' });
            }
            st.kanbanOrchestrationByGateway = {
              ...st.kanbanOrchestrationByGateway,
              [gatewayId]: {
                status: 'error',
                message: err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed'),
              },
            };
          }
        })(),
        (async () => {
          try {
            const data = await client.fetchProfileRoster();
            if (disposed || rosterGenByGateway.get(gatewayId) !== rosterGen) return;
            st.kanbanRosterByGateway = {
              ...st.kanbanRosterByGateway,
              [gatewayId]: { status: 'ready', data },
            };
          } catch (err) {
            if (disposed || rosterGenByGateway.get(gatewayId) !== rosterGen) return;
            if (isKanbanPluginMissingError(err)) {
              setCapability(gatewayId, { orchestration: 'unsupported' });
            }
            st.kanbanRosterByGateway = {
              ...st.kanbanRosterByGateway,
              [gatewayId]: {
                status: 'error',
                message: err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed'),
              },
            };
          }
        })(),
      ]);
      if (!disposed) deps.render();
    },
    async saveOrchestration(gatewayId, patch) {
      const client = resolveRest(gatewayId);
      if (!client) {
        const msg = deps.t('kanban.noticeDeviceOffline');
        deps.showToast(msg);
        return { ok: false, message: msg };
      }
      try {
        const data = await client.saveOrchestration(patch);
        setCapability(gatewayId, { orchestration: 'supported' });
        const st = deps.getState();
        st.kanbanOrchestrationByGateway = {
          ...st.kanbanOrchestrationByGateway,
          [gatewayId]: { status: 'ready', data },
        };
        deps.showToast(deps.t('kanban.noticeOrchestrationSaved'));
        deps.render();
        return { ok: true };
      } catch (err) {
        if (isKanbanPluginMissingError(err)) {
          setCapability(gatewayId, { orchestration: 'unsupported' });
        }
        const msg = err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed');
        deps.showToast(msg);
        return { ok: false, message: msg };
      }
    },
    async saveProfileDescription(gatewayId, profileName, description) {
      const client = resolveRest(gatewayId);
      if (!client) {
        const msg = deps.t('kanban.noticeDeviceOffline');
        deps.showToast(msg);
        return { ok: false, message: msg };
      }
      try {
        await client.saveProfileDescription(profileName, description);
        const st = deps.getState();
        const prev = st.kanbanRosterByGateway[gatewayId];
        if (prev?.status === 'ready') {
          st.kanbanRosterByGateway = {
            ...st.kanbanRosterByGateway,
            [gatewayId]: {
              status: 'ready',
              data: prev.data.map((item) =>
                item.name === profileName ? { ...item, description, descriptionAuto: false } : item,
              ),
            },
          };
        }
        deps.showToast(deps.t('kanban.noticeProfileSaved', { name: profileName }));
        deps.render();
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed');
        deps.showToast(msg);
        return { ok: false, message: msg };
      }
    },
    async autoDescribeProfile(gatewayId, profileName, overwrite = false) {
      const client = resolveRest(gatewayId);
      if (!client) {
        const msg = deps.t('kanban.noticeDeviceOffline');
        deps.showToast(msg);
        return { ok: false, message: msg };
      }
      try {
        const res = await client.autoDescribeProfile(profileName, overwrite);
        if (!res.ok) {
          const msg = res.reason || deps.t('kanban.noticeActionFailed');
          deps.showToast(msg);
          return { ok: false, message: msg };
        }
        const st = deps.getState();
        const prev = st.kanbanRosterByGateway[gatewayId];
        if (prev?.status === 'ready' && res.description !== undefined) {
          st.kanbanRosterByGateway = {
            ...st.kanbanRosterByGateway,
            [gatewayId]: {
              status: 'ready',
              data: prev.data.map((item) =>
                item.name === profileName ? { ...item, description: res.description ?? '', descriptionAuto: true } : item,
              ),
            },
          };
        }
        deps.showToast(deps.t('kanban.noticeProfileAutoGenerated', { name: profileName }));
        deps.render();
        return { ok: true, ...(res.description !== undefined ? { description: res.description } : {}) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : deps.t('kanban.noticeActionFailed');
        deps.showToast(msg);
        return { ok: false, message: msg };
      }
    },
    requestCreateFromMessage(options) {
      const draft = buildKanbanDraftFromMessage(options.content);
      if (!draft.body) return;
      const st = deps.getState();
      pendingDraftNonce += 1;
      st.kanbanPendingCreateDraft = {
        title: draft.title,
        body: draft.body,
        mode: draft.mode,
        ...(options.gatewayId ? { gatewayId: options.gatewayId } : {}),
        ...(options.assignee ? { assignee: options.assignee } : {}),
        nonce: pendingDraftNonce,
      };
      if (options.onOpenWorkspace) {
        options.onOpenWorkspace();
      } else {
        st.isKanbanOpen = true;
        st.isAutomationOpen = false;
        deps.onOpenDesktopRightPod?.();
        void ensureLoaded();
      }
      deps.render();
    },
    consumePendingCreateDraft(nonce) {
      const st = deps.getState();
      if (st.kanbanPendingCreateDraft?.nonce === nonce) {
        st.kanbanPendingCreateDraft = null;
        deps.render();
      }
    },
    assignTask(task, assignee) {
      return mutateTask(task, 'kanban.noticeAssigned', async (client) => {
        await client.assignTask(
          task.boardSlug,
          task.id,
          assignee,
          task.status === 'ready' || task.status === 'backlog',
        );
      });
    },
    approveTask(task) {
      return mutateTask(
        task,
        'kanban.noticeApproved',
        async (client) => {
          await client.moveTaskStatus(task.boardSlug, task.id, 'done');
        },
        () => {
          const st = deps.getState();
          if (st.inspectorFullscreen && st.kanbanViewMode === 'tasks') {
            const nextTodo = getCachedTasks().find(
              (item) =>
                kanbanTaskKey(item) !== kanbanTaskKey(task) &&
                (item.status === 'review' || item.status === 'blocked'),
            );
            const nextKey = nextTodo ? kanbanTaskKey(nextTodo) : null;
            st.kanbanSelectedTaskKey = nextKey;
            st.kanbanDetailState = { status: 'idle' };
            st.kanbanLogState = { status: 'idle' };
            return nextKey ?? undefined;
          }
          st.kanbanSelectedTaskKey = null;
          st.kanbanDetailState = { status: 'idle' };
          st.kanbanLogState = { status: 'idle' };
          return undefined;
        },
      );
    },
    requestChanges(task, feedback) {
      return mutateTask(task, 'kanban.noticeChangesRequested', async (client) => {
        if (feedback) {
          await client.addComment(task.boardSlug, task.id, feedback);
        }
        await client.moveTaskStatus(task.boardSlug, task.id, 'ready');
      });
    },
    retryBlockedTask(task) {
      return mutateTask(task, 'kanban.noticeRetried', async (client) => {
        try {
          await client.reclaimTask(task.boardSlug, task.id);
        } catch (err) {
          // gate-degrade: 仅当老版本插件缺少 reclaim 端点（404/405/501）时降级为 PATCH status
          if (!isKanbanPluginMissingError(err)) throw err;
        }
        await client.moveTaskStatus(task.boardSlug, task.id, 'ready');
      });
    },
    startTask(task) {
      return mutateTask(task, 'kanban.noticeStarted', async (client) => {
        await client.moveTaskStatus(task.boardSlug, task.id, 'ready');
      });
    },
    archiveTask(task) {
      return mutateTask(
        task,
        'kanban.noticeArchived',
        async (client) => {
          await client.moveTaskStatus(task.boardSlug, task.id, 'archived');
        },
        () => {
          deps.getState().kanbanSelectedTaskKey = null;
        },
      );
    },
    addComment(task, body) {
      return mutateTask(task, 'kanban.noticeCommentSent', async (client) => {
        await client.addComment(task.boardSlug, task.id, body);
      });
    },
    dispose() {
      disposed = true;
      stopPolling();
    },
  };
}
