import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ChevronRight,
  SquareCheckBig,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import {
  KANBAN_COLUMN_ORDER,
  computeKanbanCounts,
  filterKanbanTasks,
  kanbanBoardKey,
  kanbanTaskKey,
  parseKanbanBoardKey,
  type KanbanBucketId,
  type KanbanColumnId,
  type KanbanTaskItem,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Select, type SelectGroup } from '../primitives/Select.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { Switch } from '../primitives/Switch.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { BotSelector, type BotSelectorOption } from '../patterns/BotSelector.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import { GatewayOptionContent, GatewaySwitcher, GatewayTriggerContent } from '../patterns/GatewaySwitcher.js';
import { RightInspectorShell } from '../patterns/RightInspectorShell.js';
import { SearchField } from '../patterns/SearchField.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { KanbanCreateModal, type KanbanCreateMode } from './KanbanCreateModal.js';
import { KanbanMobileFilterSheet } from './KanbanMobileFilterSheet.js';
import { KanbanOrchestrationModal } from './KanbanOrchestrationModal.js';
import { KanbanTaskCard, statusLabelKey } from './KanbanTaskCard.js';
import { KanbanTaskDetailView } from './KanbanTaskDetail.js';
import type {
  KanbanMobileOverlayState,
  KanbanViewMode,
  KanbanWorkspaceActions,
  KanbanWorkspaceSnapshot,
} from './types.js';

export interface KanbanWorkspaceProps {
  readonly snapshot: KanbanWorkspaceSnapshot;
  readonly actions: KanbanWorkspaceActions;
  readonly mobile?: boolean;
  readonly overlay?: KanbanMobileOverlayState;
  readonly onChangeOverlay?: (next: KanbanMobileOverlayState) => void;
}

const RAW_HOST_RE = /^(?:https?:\/\/|localhost(?::\d+)?$|(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?$)/i;

function friendlyGatewayName(name?: string): string | undefined {
  const clean = name?.trim();
  if (!clean || RAW_HOST_RE.test(clean)) return undefined;
  return clean;
}

function todoSummary(review: number, blocked: number, active: number): string {
  if (review > 0 && blocked > 0) return t('kanban.summaryReviewBlocked', { review, blocked });
  if (review > 0) return t('kanban.summaryReview', { count: review });
  if (blocked > 0) return t('kanban.summaryBlocked', { count: blocked });
  return t('kanban.summaryActive', { count: active });
}

export function KanbanWorkspace({
  snapshot: s,
  actions: a,
  mobile = false,
  overlay = null,
  onChangeOverlay,
}: KanbanWorkspaceProps): React.ReactElement {
  const density = mobile ? 'mobile' : 'desktop';
  const [query, setQuery] = React.useState('');
  const [botFilter, setBotFilter] = React.useState('all');
  const [hideEmptyCols, setHideEmptyCols] = React.useState(true);
  const [searching, setSearching] = React.useState(false);
  const [quickText, setQuickText] = React.useState('');
  const [quickExpanded, setQuickExpanded] = React.useState(false);
  const [quickMode, setQuickMode] = React.useState<KanbanCreateMode>('direct');
  const [quickAssignee, setQuickAssignee] = React.useState('');
  const [createOpen, setCreateOpen] = React.useState(false);
  const [draftTitle, setDraftTitle] = React.useState('');
  const [draftBody, setDraftBody] = React.useState('');
  const [draftMode, setDraftMode] = React.useState<KanbanCreateMode>('direct');
  const [draftFromChat, setDraftFromChat] = React.useState(false);
  const [draftBoardKey, setDraftBoardKey] = React.useState(s.selectedBoardKey);
  const [draftAssignee, setDraftAssignee] = React.useState('');
  const [orchOpen, setOrchOpen] = React.useState(false);
  const [orchGatewayId, setOrchGatewayId] = React.useState<string | undefined>(undefined);
  const [feedbackMode, setFeedbackMode] = React.useState(false);
  const [feedbackDraft, setFeedbackDraft] = React.useState('');
  const [abortConfirmOpen, setAbortConfirmOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const lastConsumedNonceRef = React.useRef<number>(0);

  const gateways = s.gateways ?? [];
  const isMultiDevice = gateways.length > 1;
  const gatewayById = React.useMemo(
    () => new Map(gateways.map((gw) => [gw.id, gw])),
    [gateways],
  );
  const offlineGateways = React.useMemo(
    () => gateways.filter((gw) => gw.enabled && gw.status !== 'connected'),
    [gateways],
  );

  React.useEffect(() => {
    if (!draftBoardKey && s.selectedBoardKey) {
      setDraftBoardKey(s.selectedBoardKey);
    }
  }, [draftBoardKey, s.selectedBoardKey]);

  const tasks = s.tasksState.status === 'ready' ? s.tasksState.data : [];
  const counts = React.useMemo(() => computeKanbanCounts(tasks), [tasks]);
  const pendingSet = React.useMemo(() => new Set(s.pendingTaskKeys), [s.pendingTaskKeys]);
  const decomposingSet = React.useMemo(() => new Set(s.decomposingTaskKeys ?? []), [s.decomposingTaskKeys]);
  const filteredTasks = React.useMemo(
    () =>
      filterKanbanTasks(tasks, {
        bucket: s.bucket,
        query,
        gatewayId: isMultiDevice ? s.gatewayFilter : undefined,
        assignee: botFilter,
      }),
    [tasks, s.bucket, query, isMultiDevice, s.gatewayFilter, botFilter],
  );

  const { childrenByParentKey, parentByChildKey } = React.useMemo(() => {
    const byBoardId = new Map<string, KanbanTaskItem>();
    for (const item of tasks) {
      byBoardId.set(`${item.gatewayId}::${item.boardSlug}::${item.id}`, item);
    }
    const childrenMap = new Map<string, KanbanTaskItem[]>();
    const parentMap = new Map<string, KanbanTaskItem>();
    const addLink = (parent: KanbanTaskItem, child: KanbanTaskItem): void => {
      const pKey = kanbanTaskKey(parent);
      const cKey = kanbanTaskKey(child);
      if (pKey === cKey) return;
      const list = childrenMap.get(pKey) ?? [];
      if (!list.some((x) => kanbanTaskKey(x) === cKey)) list.push(child);
      childrenMap.set(pKey, list);
      if (!parentMap.has(cKey)) parentMap.set(cKey, parent);
    };
    for (const item of tasks) {
      for (const pid of item.parentIds ?? []) {
        const parent = byBoardId.get(`${item.gatewayId}::${item.boardSlug}::${pid}`);
        if (parent) addLink(parent, item);
      }
      for (const cid of item.childIds ?? []) {
        const child = byBoardId.get(`${item.gatewayId}::${item.boardSlug}::${cid}`);
        if (child) addLink(item, child);
      }
    }
    return { childrenByParentKey: childrenMap, parentByChildKey: parentMap };
  }, [tasks]);

  const visibleListTasks = React.useMemo(() => {
    if (s.bucket === 'todo' || query.trim()) return filteredTasks;
    const filteredKeys = new Set(filteredTasks.map((t) => kanbanTaskKey(t)));
    return filteredTasks.filter((item) => {
      const parent = parentByChildKey.get(kanbanTaskKey(item));
      if (!parent) return true;
      return !filteredKeys.has(kanbanTaskKey(parent));
    });
  }, [filteredTasks, s.bucket, query, parentByChildKey]);

  const isTaskOffline = (task: KanbanTaskItem): boolean => {
    const gw = gatewayById.get(task.gatewayId);
    return Boolean(gw && gw.status !== 'connected');
  };

  const activeTaskKey = mobile && overlay?.kind === 'detail' ? overlay.taskKey : s.selectedTaskKey;
  const selectedTask = activeTaskKey
    ? tasks.find((item) => kanbanTaskKey(item) === activeTaskKey) ?? null
    : null;

  React.useEffect(() => {
    setFeedbackMode(false);
    setFeedbackDraft('');
    setAbortConfirmOpen(false);
  }, [activeTaskKey]);

  const boardGroups = React.useMemo<SelectGroup[]>(() => {
    if (!isMultiDevice) {
      return [
        {
          label: '',
          options: s.boards.map((b) => ({
            value: kanbanBoardKey(b.gatewayId, b.slug),
            label: b.name,
          })),
        },
      ];
    }
    return gateways
      .map((gw) => ({
        label: gw.name,
        options: s.boards
          .filter((b) => b.gatewayId === gw.id)
          .map((b) => ({
            value: kanbanBoardKey(b.gatewayId, b.slug),
            label: gw.status === 'connected' ? b.name : `${b.name}${t('kanban.deviceOfflineSuffix')}`,
          })),
      }))
      .filter((g) => g.options.length > 0);
  }, [isMultiDevice, gateways, s.boards]);

  const firstOnlineBoardKey = React.useMemo(() => {
    for (const b of s.boards) {
      const gw = gatewayById.get(b.gatewayId);
      if (!gw || gw.status === 'connected') return kanbanBoardKey(b.gatewayId, b.slug);
    }
    return s.selectedBoardKey;
  }, [s.boards, gatewayById, s.selectedBoardKey]);

  const activeBoardKey = s.selectedBoardKey || firstOnlineBoardKey;
  const parsedActiveBoard = parseKanbanBoardKey(activeBoardKey);
  const activeBoard = s.boards.find((b) => kanbanBoardKey(b.gatewayId, b.slug) === activeBoardKey);

  const resolveProfileMeta = React.useCallback(
    (gatewayId: string, assignee?: string) => {
      if (!assignee) return undefined;
      const lower = assignee.toLowerCase();
      const exact = s.profiles.find(
        (p) => p.gatewayId === gatewayId && p.id.toLowerCase() === lower,
      );
      const fallback = exact ?? s.profiles.find((p) => !p.gatewayId && p.id.toLowerCase() === lower) ?? s.profiles.find((p) => p.id.toLowerCase() === lower);
      if (!fallback) return undefined;
      return { id: fallback.id, displayName: fallback.displayName || fallback.id, avatar: fallback.avatar };
    },
    [s.profiles],
  );

  const getAssigneeOptions = React.useCallback(
    (gatewayId?: string, boardSlug?: string): BotSelectorOption[] => {
      const seen = new Set<string>();
      const out: BotSelectorOption[] = [];
      const board = s.boards.find(
        (b) => (!gatewayId || b.gatewayId === gatewayId) && (!boardSlug || b.slug === boardSlug),
      );
      const resolvedGwId = gatewayId || board?.gatewayId;
      const gwName =
        isMultiDevice && resolvedGwId ? friendlyGatewayName(gatewayById.get(resolvedGwId)?.name) : undefined;
      const profileMap = new Map<string, { displayName: string; avatar?: string; subtitle?: string }>();
      for (const p of s.profiles) {
        if (resolvedGwId && p.gatewayId && p.gatewayId !== resolvedGwId) continue;
        const pGwName =
          isMultiDevice && p.gatewayId ? friendlyGatewayName(gatewayById.get(p.gatewayId)?.name) : gwName;
        profileMap.set(p.id, {
          displayName: p.displayName || p.id,
          avatar: p.avatar,
          subtitle: pGwName,
        });
      }
      for (const name of board?.assignees ?? []) {
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const prof = profileMap.get(name);
        out.push({
          id: name,
          displayName: prof?.displayName ?? name,
          avatar: prof?.avatar,
          subtitle: prof?.subtitle ?? gwName,
        });
      }
      for (const [id, prof] of profileMap) {
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          displayName: prof.displayName,
          avatar: prof.avatar,
          subtitle: prof.subtitle ?? gwName,
        });
      }
      if (out.length === 0 && s.gatewayConnected) {
        out.push({
          id: 'default',
          displayName: t('kanban.defaultOrchestratorName'),
          ...(gwName ? { subtitle: gwName } : {}),
        });
      }
      return out;
    },
    [s.boards, s.profiles, s.gatewayConnected, gatewayById, isMultiDevice],
  );

  const filterBotOptions = React.useMemo<BotSelectorOption[]>(() => {
    const seen = new Set<string>();
    const out: BotSelectorOption[] = [];
    for (const p of s.profiles) {
      const key = `${p.gatewayId ?? ''}:${p.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const gwName = isMultiDevice && p.gatewayId ? friendlyGatewayName(gatewayById.get(p.gatewayId)?.name) : undefined;
      out.push({
        key,
        id: p.id,
        displayName: p.displayName || p.id,
        avatar: p.avatar,
        subtitle: gwName,
      });
    }
    return out;
  }, [s.profiles, gatewayById, isMultiDevice]);

  const pickDefaultAssignee = (opts: readonly BotSelectorOption[]): string =>
    opts.find((opt) => opt.id === 'default')?.id ?? opts[0]?.id ?? '';

  const parsedQuickBoard = parseKanbanBoardKey(firstOnlineBoardKey);
  const quickAssigneeOptions = React.useMemo(
    () => getAssigneeOptions(parsedQuickBoard?.gatewayId, parsedQuickBoard?.boardSlug),
    [getAssigneeOptions, parsedQuickBoard?.gatewayId, parsedQuickBoard?.boardSlug],
  );
  const parsedDraftBoard = parseKanbanBoardKey(draftBoardKey || firstOnlineBoardKey);
  const draftAssigneeOptions = React.useMemo(
    () => getAssigneeOptions(parsedDraftBoard?.gatewayId, parsedDraftBoard?.boardSlug),
    [getAssigneeOptions, parsedDraftBoard?.gatewayId, parsedDraftBoard?.boardSlug],
  );

  React.useEffect(() => {
    setQuickAssignee((prev) =>
      prev && quickAssigneeOptions.some((opt) => opt.id === prev)
        ? prev
        : pickDefaultAssignee(quickAssigneeOptions),
    );
  }, [quickAssigneeOptions]);

  React.useEffect(() => {
    setDraftAssignee((prev) =>
      prev && draftAssigneeOptions.some((opt) => opt.id === prev)
        ? prev
        : pickDefaultAssignee(draftAssigneeOptions),
    );
  }, [draftAssigneeOptions]);

  const openTask = (task: KanbanTaskItem): void => {
    const key = kanbanTaskKey(task);
    a.onSelectTask(key);
    if (mobile && onChangeOverlay) {
      onChangeOverlay({ kind: 'detail', taskKey: key });
    }
  };

  const closeTask = (): void => {
    a.onSelectTask(null);
    setFeedbackMode(false);
    if (mobile && onChangeOverlay) {
      onChangeOverlay(null);
    }
  };

  const openCreate = (): void => {
    setDraftTitle('');
    setDraftBody('');
    setDraftMode('direct');
    setDraftFromChat(false);
    setDraftBoardKey(firstOnlineBoardKey);
    const parsedTarget = parseKanbanBoardKey(firstOnlineBoardKey);
    setDraftAssignee(pickDefaultAssignee(getAssigneeOptions(parsedTarget?.gatewayId, parsedTarget?.boardSlug)));
    if (mobile && onChangeOverlay) {
      onChangeOverlay({ kind: 'create' });
    } else {
      setCreateOpen(true);
    }
  };

  const openOrchestration = (gatewayId?: string): void => {
    const resolvedGw = gatewayId || parsedActiveBoard?.gatewayId || gateways.find((g) => g.status === 'connected')?.id;
    setOrchGatewayId(resolvedGw);
    if (mobile && onChangeOverlay) {
      onChangeOverlay({ kind: 'orchestration', ...(resolvedGw ? { gatewayId: resolvedGw } : {}) });
    } else {
      setOrchOpen(true);
    }
  };

  const selectTaskByKey = (taskKey: string): void => {
    a.onSelectTask(taskKey);
    if (mobile && onChangeOverlay) {
      onChangeOverlay({ kind: 'detail', taskKey });
    }
  };

  React.useEffect(() => {
    const draft = s.pendingCreateDraft;
    if (!draft || draft.nonce <= lastConsumedNonceRef.current) return;
    lastConsumedNonceRef.current = draft.nonce;
    setDraftTitle(draft.title);
    setDraftBody(draft.body);
    setDraftMode(draft.mode);
    setDraftFromChat(true);
    const targetBoard =
      s.boards.find((b) => draft.gatewayId && b.gatewayId === draft.gatewayId) ??
      s.boards.find((b) => kanbanBoardKey(b.gatewayId, b.slug) === firstOnlineBoardKey) ??
      s.boards[0];
    const bKey = targetBoard ? kanbanBoardKey(targetBoard.gatewayId, targetBoard.slug) : firstOnlineBoardKey;
    setDraftBoardKey(bKey);
    if (draft.assignee) setDraftAssignee(draft.assignee);
    if (mobile && onChangeOverlay) {
      onChangeOverlay({ kind: 'create' });
    } else {
      setCreateOpen(true);
    }
    a.onConsumePendingCreateDraft?.(draft.nonce);
  }, [s.pendingCreateDraft, s.boards, firstOnlineBoardKey, mobile, onChangeOverlay, a.onConsumePendingCreateDraft]);

  const submitCreate = async (
    title: string,
    body: string,
    mode: KanbanCreateMode,
    targetBoardKey: string,
    assignee: string,
  ): Promise<void> => {
    const clean = title.trim();
    if (!clean) {
      a.onNotify(t('kanban.createTitleRequired'));
      return;
    }
    const parsed = parseKanbanBoardKey(targetBoardKey || firstOnlineBoardKey);
    if (parsed) {
      const gw = gatewayById.get(parsed.gatewayId);
      if (gw && gw.status !== 'connected') {
        a.onNotify(t('kanban.noticeDeviceOffline'));
        return;
      }
    }
    setBusy(true);
    try {
      const resolvedAssignee = assignee || pickDefaultAssignee(getAssigneeOptions(parsed?.gatewayId, parsed?.boardSlug));
      const res = await a.onCreateTask({
        ...(parsed ? { gatewayId: parsed.gatewayId, boardSlug: parsed.boardSlug } : {}),
        title: clean,
        ...(body.trim() ? { body: body.trim() } : {}),
        ...(mode === 'direct' && resolvedAssignee ? { assignee: resolvedAssignee } : {}),
        mode,
        autoStart: mode === 'direct',
      });
      if (res.ok) {
        setQuickText('');
        setQuickExpanded(false);
        setCreateOpen(false);
        setDraftTitle('');
        setDraftBody('');
        setDraftFromChat(false);
        if (mobile && onChangeOverlay) {
          if (mode === 'decompose' && res.taskId && parsed) {
            onChangeOverlay({
              kind: 'detail',
              taskKey: `${parsed.gatewayId}::${parsed.boardSlug}::${res.taskId}`,
            });
          } else {
            onChangeOverlay(null);
          }
        }
      } else if (res.message) {
        a.onNotify(res.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAutoDescribeEmptyAndSubmit = async (
    gatewayId: string,
    emptyProfiles: readonly string[],
  ): Promise<void> => {
    if (a.onAutoDescribeProfile) {
      for (const name of emptyProfiles) {
        await a.onAutoDescribeProfile(gatewayId, name, false);
      }
    }
    await submitCreate(draftTitle, draftBody, 'decompose', draftBoardKey, draftAssignee);
  };

  const clearFilters = (): void => {
    setQuery('');
    setBotFilter('all');
    a.onSelectGatewayFilter('all');
  };

  const hasFilters = Boolean(query.trim()) || botFilter !== 'all' || (isMultiDevice && s.gatewayFilter !== 'all');
  const allPluginMissing =
    s.gatewayConnected &&
    s.tasksState.status === 'ready' &&
    tasks.length === 0 &&
    s.pluginUnavailableGatewayIds.length > 0 &&
    gateways.filter((g) => g.status === 'connected').every((g) => s.pluginUnavailableGatewayIds.includes(g.id));

  const tabs = (
    <FilterTabs<KanbanBucketId>
      density={density}
      value={s.bucket}
      onChange={a.onSelectBucket}
      ariaLabel={t('kanban.title')}
      align={mobile ? 'equal' : 'start'}
      options={[
        { id: 'active', label: t('kanban.bucketActive'), count: counts.active, testId: 'kanban-bucket-active' },
        { id: 'todo', label: t('kanban.bucketTodo'), count: counts.todo, testId: 'kanban-bucket-todo' },
        { id: 'done', label: t('kanban.bucketDone'), count: counts.done, testId: 'kanban-bucket-done' },
        { id: 'all', label: t('kanban.bucketAll'), count: counts.all, testId: 'kanban-bucket-all' },
      ]}
    />
  );

  const offlineBanner =
    offlineGateways.length > 0 ? (
      <div className="kanban-offline-banner" role="status" data-testid="kanban-offline-banner">
        <span>{t('kanban.offlineBanner', { names: offlineGateways.map((g) => g.name).join(t('kanban.listSeparator')) })}</span>
        {a.onConnectGateway && offlineGateways[0] ? (
          <Button
            density={density}
            variant="outline"
            size={mobile ? 'sm' : 'xs'}
            className="shrink-0 whitespace-nowrap"
            data-testid="kanban-reconnect-btn"
            onClick={() => void a.onConnectGateway?.(offlineGateways[0].id)}
          >
            {t('kanban.reconnect')}
          </Button>
        ) : null}
      </div>
    ) : null;

  const listBody = !s.gatewayConnected && tasks.length === 0 ? (
    <EmptyState
      size="compact"
      data-testid="kanban-disconnected-state"
      icon={<Server size={18} aria-hidden="true" />}
      title={t('kanban.disconnectedTitle')}
      description={t('kanban.disconnectedDesc')}
      actions={
        <Button density={density} variant="outline" size="sm" data-testid="kanban-open-settings-btn" onClick={a.onOpenGatewaySettings}>
          {t('kanban.openDeviceSettings')}
        </Button>
      }
    />
  ) : s.tasksState.status === 'loading' && tasks.length === 0 ? (
    <div className="kanban-list" role="status" aria-label={t('kanban.loading')} data-testid="kanban-loading">
      {[0, 1, 2].map((idx) => (
        <div key={idx} className="kanban-card">
          <Skeleton className="h-4 w-20 rounded-inner" />
          <Skeleton className="h-4 w-3/4 rounded-inner" />
          <Skeleton className="h-3 w-1/2 rounded-inner" />
        </div>
      ))}
    </div>
  ) : s.tasksState.status === 'error' && tasks.length === 0 ? (
    <EmptyState
      size="compact"
      tone="error"
      data-testid="kanban-error-state"
      title={t('kanban.errorTitle')}
      description={s.tasksState.message}
      actions={
        <Button density={density} variant="outline" size="sm" data-testid="kanban-reload-btn" onClick={a.onRefresh}>
          {t('kanban.reload')}
        </Button>
      }
    />
  ) : allPluginMissing ? (
    <EmptyState
      size="compact"
      data-testid="kanban-plugin-missing"
      icon={<SquareCheckBig size={18} aria-hidden="true" />}
      title={t('kanban.pluginMissingTitle')}
      description={t('kanban.pluginMissingDesc')}
    />
  ) : filteredTasks.length === 0 ? (
    <EmptyState
      size="compact"
      icon={hasFilters ? <Search size={18} aria-hidden="true" /> : <SquareCheckBig size={18} aria-hidden="true" />}
      title={t(hasFilters ? 'kanban.noMatchTitle' : 'kanban.emptyTitle')}
      description={t(hasFilters ? 'kanban.noMatchDesc' : 'kanban.emptyDesc')}
      actions={
        hasFilters ? (
          <Button density={density} variant="outline" size={mobile ? 'sm' : 'xs'} data-testid="kanban-clear-filters-btn" onClick={clearFilters}>
            {t('kanban.clearFilters')}
          </Button>
        ) : undefined
      }
    />
  ) : (
    <div className="kanban-list">
      {visibleListTasks.map((task) => {
        const key = kanbanTaskKey(task);
        const childTasks = s.bucket === 'todo' ? undefined : childrenByParentKey.get(key);
        const parentTask = s.bucket === 'todo' ? parentByChildKey.get(key) : undefined;
        return (
          <KanbanTaskCard
            key={key}
            task={task}
            density={density}
            deviceName={gatewayById.get(task.gatewayId)?.name}
            assigneeProfile={resolveProfileMeta(task.gatewayId, task.assignee)}
            resolveAssigneeProfile={resolveProfileMeta}
            childTasks={childTasks}
            parentTask={parentTask}
            isDecomposing={decomposingSet.has(key)}
            showDeviceMeta={isMultiDevice}
            offline={isTaskOffline(task)}
            selected={activeTaskKey === key}
            pending={pendingSet.has(key)}
            onOpen={() => openTask(task)}
            onSelectTask={selectTaskByKey}
            onStart={() => void a.onStartTask(task)}
          />
        );
      })}
      {s.bucket === 'active' && counts.todo > 0 ? (
        <Button
          type="button"
          density={density}
          variant="outline"
          fullWidth
          className="kanban-hint-row justify-between"
          data-testid="kanban-todo-hint-row"
          onClick={() => a.onSelectBucket('todo')}
        >
          <span>{t('kanban.todoHintRow', { summary: todoSummary(counts.review, counts.blocked, counts.active) })}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );

  const quickAsk = (
    <div className={cn('kanban-quick-ask', quickExpanded && 'is-expanded')}>
      <div className="kanban-quick-ask-row">
        <span className="kanban-quick-ask-icon">
          <Sparkles size={14} aria-hidden="true" />
        </span>
        <div className="kanban-flex-input">
          <Input
            variant="ghost"
            size="sm"
            value={quickText}
            placeholder={t('kanban.quickAskPlaceholder')}
            aria-label={t('kanban.quickAskAria')}
            data-testid="kanban-quick-ask-input"
            onFocus={() => setQuickExpanded(true)}
            onChange={(e) => {
              setQuickText(e.target.value);
              if (!quickExpanded) setQuickExpanded(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && quickText.trim()) {
                e.preventDefault();
                void submitCreate(quickText, '', quickMode, firstOnlineBoardKey, quickAssignee);
              }
            }}
          />
        </div>
        <Button
          variant="default"
          size="xs"
          className="shrink-0 whitespace-nowrap"
          disabled={busy || !quickText.trim() || !s.gatewayConnected}
          data-testid="kanban-quick-ask-submit"
          onClick={() => void submitCreate(quickText, '', quickMode, firstOnlineBoardKey, quickAssignee)}
        >
          {quickMode === 'decompose' ? t('kanban.decomposeBtn') : t('kanban.actionDispatch')}
        </Button>
      </div>
      {quickExpanded ? (
        <div className="kanban-quick-ask-opts">
          <SegmentedControl<KanbanCreateMode>
            ariaLabel={t('kanban.quickAskAria')}
            value={quickMode}
            onChange={setQuickMode}
            options={[
              { value: 'direct', label: t('kanban.modeDirect'), testId: 'kanban-quick-mode-direct' },
              { value: 'decompose', label: t('kanban.modeDecompose'), testId: 'kanban-quick-mode-decompose' },
            ]}
          />
          {quickMode === 'direct' ? (
            quickAssigneeOptions.length > 0 ? (
              <BotSelector
                mode="single"
                variant="select"
                size="xs"
                align="end"
                includeAll={false}
                ariaLabel={t('kanban.agentLabel')}
                profiles={quickAssigneeOptions}
                value={quickAssignee}
                onChange={setQuickAssignee}
                selectTestId="kanban-quick-ask-assignee"
                className="w-auto max-w-44 shrink-0"
                contentClassName="w-64"
              />
            ) : null
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="shrink-0 whitespace-nowrap"
              data-testid="kanban-quick-orch-btn"
              onClick={() => openOrchestration(parsedQuickBoard?.gatewayId)}
            >
              <Settings2 size={12} aria-hidden="true" />
              {t('kanban.orchestrationShort')}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );

  const desktopToolbar = (
    <div className="kanban-toolbar">
      <div className="kanban-flex-input">
        <SearchField
          className="w-full"
          value={query}
          onChange={setQuery}
          placeholder={t('kanban.searchPlaceholder')}
          inputDataAttrs={{ 'data-testid': 'kanban-search-input' }}
        />
      </div>
      <GatewaySwitcher
        variant="toolbar"
        triggerVariant="field"
        size="sm"
        fit="auto"
        includeAll
        showHost={false}
        allLabel={t('kanban.allDevices')}
        gateways={gateways}
        selectedGatewayId={s.gatewayFilter}
        onSelectGateway={a.onSelectGatewayFilter}
        data-testid="kanban-device-filter"
        selectClassName="max-w-36"
      />
    </div>
  );

  const headerActions = (
    <>
      <Tooltip content={t('kanban.refreshBtn')} placement="bottom">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('kanban.refreshBtn')}
          data-testid="kanban-refresh-btn"
          onClick={a.onRefresh}
        >
          <RefreshCw size={14} aria-hidden="true" />
        </Button>
      </Tooltip>
      <Button
        variant="outline"
        size="xs"
        disabled={!s.gatewayConnected}
        data-testid="kanban-new-btn"
        onClick={openCreate}
      >
        <Plus size={13} aria-hidden="true" />
        {s.isFullscreen ? t('kanban.newBtn') : t('kanban.newLabel')}
      </Button>
      <Tooltip content={t(s.isFullscreen ? 'kanban.exitFullscreen' : 'kanban.expandFullscreen')} placement="bottom">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t(s.isFullscreen ? 'kanban.exitFullscreen' : 'kanban.expandFullscreen')}
          data-testid="kanban-fullscreen-btn"
          onClick={a.onToggleFullscreen}
        >
          {s.isFullscreen ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
        </Button>
      </Tooltip>
      <Tooltip content={t('kanban.closeAria')} placement="bottom">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('kanban.closeAria')}
          data-testid="kanban-close-btn"
          onClick={a.onClose}
        >
          <X size={15} aria-hidden="true" />
        </Button>
      </Tooltip>
    </>
  );

  const createDialog = (
    <KanbanCreateModal
      open={createOpen}
      mobile={false}
      busy={busy}
      title={draftTitle}
      body={draftBody}
      mode={draftMode}
      boardKey={draftBoardKey}
      assignee={draftAssignee}
      fromChat={draftFromChat}
      boardGroups={boardGroups}
      boards={s.boards}
      isMultiDevice={isMultiDevice}
      gatewayById={gatewayById}
      assigneeOptions={draftAssigneeOptions}
      orchestrationByGateway={s.orchestrationByGateway}
      rosterByGateway={s.rosterByGateway}
      capabilitiesByGateway={s.capabilitiesByGateway}
      onOpenChange={setCreateOpen}
      onChangeTitle={setDraftTitle}
      onChangeBody={setDraftBody}
      onChangeMode={setDraftMode}
      onChangeBoardKey={setDraftBoardKey}
      onChangeAssignee={setDraftAssignee}
      onOpenOrchestration={(gwId) => openOrchestration(gwId)}
      onAutoDescribeEmptyAndSubmit={handleAutoDescribeEmptyAndSubmit}
      onLoadOrchestration={a.onLoadOrchestration}
      onSubmit={() => void submitCreate(draftTitle, draftBody, draftMode, draftBoardKey, draftAssignee)}
    />
  );

  const orchestrationDialog = (
    <KanbanOrchestrationModal
      open={orchOpen}
      mobile={false}
      gateways={gateways}
      initialGatewayId={orchGatewayId}
      profiles={s.profiles}
      orchestrationByGateway={s.orchestrationByGateway}
      rosterByGateway={s.rosterByGateway}
      capabilitiesByGateway={s.capabilitiesByGateway}
      actions={a}
      onOpenChange={setOrchOpen}
    />
  );

  if (!mobile) {
    if (!s.isFullscreen) {
      return (
        <>
          <RightInspectorShell
            mode="docked"
            bordered={false}
            data-testid="kanban-workspace"
            className="kanban-shell"
            title={selectedTask ? t('kanban.detailTitle') : t('kanban.title')}
            leadingIcon={selectedTask ? undefined : <SquareCheckBig size={14} aria-hidden="true" />}
            backAction={
              selectedTask
                ? { ariaLabel: t('kanban.backToListAria'), testId: 'kanban-detail-back-btn', onClick: closeTask }
                : undefined
            }
            ariaLabel={t('kanban.title')}
            actions={selectedTask ? (
              <>
                <Tooltip content={t('kanban.expandFullscreen')} placement="bottom">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    data-testid="kanban-fullscreen-btn"
                    aria-label={t('kanban.expandFullscreen')}
                    onClick={a.onToggleFullscreen}
                  >
                    <Maximize2 size={14} aria-hidden="true" />
                  </Button>
                </Tooltip>
                <Tooltip content={t('kanban.closeAria')} placement="bottom">
                  <Button variant="ghost" size="icon-xs" data-testid="kanban-close-btn" aria-label={t('kanban.closeAria')} onClick={a.onClose}>
                    <X size={15} aria-hidden="true" />
                  </Button>
                </Tooltip>
              </>
            ) : headerActions}
            utilityBar={selectedTask ? undefined : tabs}
            bodyClassName="kanban-body"
          >
            {selectedTask ? (
              <KanbanTaskDetailView
                task={selectedTask}
                detailState={s.detailState}
                logState={s.logState}
                density="desktop"
                isDockedDesktop
                deviceName={gatewayById.get(selectedTask.gatewayId)?.name}
                assigneeProfile={resolveProfileMeta(selectedTask.gatewayId, selectedTask.assignee)}
                resolveAssigneeProfile={resolveProfileMeta}
                allTasks={tasks}
                capabilities={s.capabilitiesByGateway?.[selectedTask.gatewayId]}
                isDecomposing={decomposingSet.has(kanbanTaskKey(selectedTask))}
                showDeviceMeta={isMultiDevice}
                offline={isTaskOffline(selectedTask)}
                pending={pendingSet.has(kanbanTaskKey(selectedTask))}
                feedbackMode={feedbackMode}
                feedbackDraft={feedbackDraft}
                onChangeFeedbackMode={setFeedbackMode}
                onChangeFeedbackDraft={setFeedbackDraft}
                abortConfirmOpen={abortConfirmOpen}
                onChangeAbortConfirmOpen={setAbortConfirmOpen}
                onOpenOrchestration={openOrchestration}
                assignees={getAssigneeOptions(selectedTask.gatewayId, selectedTask.boardSlug)}
                actions={a}
              />
            ) : (
              <div className="kanban-content">
                {offlineBanner}
                {desktopToolbar}
                {quickAsk}
                {listBody}
              </div>
            )}
          </RightInspectorShell>
          {createDialog}
          {orchestrationDialog}
        </>
      );
    }

    const boardTasks = tasks.filter((item) =>
      parsedActiveBoard
        ? item.gatewayId === parsedActiveBoard.gatewayId && item.boardSlug === parsedActiveBoard.boardSlug
        : true,
    );
    const colsToShow = hideEmptyCols
      ? KANBAN_COLUMN_ORDER.filter((col) => boardTasks.some((item) => item.status === col))
      : KANBAN_COLUMN_ORDER;
    const hiddenColCount = KANBAN_COLUMN_ORDER.length - colsToShow.length;

    return (
      <>
        <RightInspectorShell
          mode="fullscreen"
          bordered={false}
          data-testid="kanban-workspace"
          className="kanban-shell"
          title={t('kanban.title')}
          leadingIcon={<SquareCheckBig size={14} aria-hidden="true" />}
          ariaLabel={t('kanban.title')}
          actions={headerActions}
          bodyClassName="kanban-fs-body"
        >
          <div className="kanban-fs-toolbar">
            <div className="kanban-fs-toolbar-group">
              <SegmentedControl<KanbanViewMode>
                ariaLabel={t('kanban.title')}
                value={s.viewMode}
                onChange={a.onSelectViewMode}
                options={[
                  { value: 'tasks', label: t('kanban.viewListCount', { count: counts.all }), testId: 'kanban-view-tasks-btn' },
                  { value: 'board', label: t('kanban.viewBoard'), testId: 'kanban-view-board-btn' },
                ]}
              />
              {s.viewMode === 'board' && (isMultiDevice || s.boards.length > 1) && boardGroups.some((g) => g.options.length > 0) ? (
                <Select
                  variant="field"
                  size="sm"
                  fit="auto"
                  data-testid="kanban-board-picker"
                  value={activeBoardKey}
                  ariaLabel={t('kanban.targetBoardLabel')}
                  onChange={a.onSelectBoard}
                  className="max-w-60"
                  contentClassName="w-72"
                  groups={boardGroups}
                  renderValue={(val) => {
                    const parsed = parseKanbanBoardKey(val);
                    const gw = isMultiDevice && parsed ? gatewayById.get(parsed.gatewayId) : undefined;
                    const board = parsed ? s.boards.find((b) => b.gatewayId === parsed.gatewayId && b.slug === parsed.boardSlug) : undefined;
                    return gw ? <GatewayTriggerContent gateway={gw} extraLabel={board?.name} /> : <span className="truncate">{board?.name ?? val}</span>;
                  }}
                  renderOption={(opt) => {
                    const parsed = parseKanbanBoardKey(opt.value);
                    const gw = isMultiDevice && parsed ? gatewayById.get(parsed.gatewayId) : undefined;
                    const board = parsed ? s.boards.find((b) => b.gatewayId === parsed.gatewayId && b.slug === parsed.boardSlug) : undefined;
                    return gw ? <GatewayOptionContent gateway={gw} mobile={false} extraLabel={board?.name} showHost={false} /> : <span className="truncate">{opt.label}</span>;
                  }}
                />
              ) : null}
            </div>
            <div className="flex items-center gap-3">
              {s.viewMode === 'board' ? (
                <>
                  <label className="kanban-switch-label">
                    <Switch data-testid="kanban-hide-empty-cols-switch" checked={hideEmptyCols} onCheckedChange={setHideEmptyCols} />
                    <span>{t('kanban.hideEmptyCols')}</span>
                  </label>
                  {hideEmptyCols && hiddenColCount > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="shrink-0 whitespace-nowrap"
                      data-testid="kanban-expand-empty-cols-btn"
                      onClick={() => setHideEmptyCols(false)}
                    >
                      + {t('kanban.expandEmptyCols', { count: hiddenColCount })}
                    </Button>
                  ) : null}
                </>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="kanban-fs-orch-btn"
                onClick={() => openOrchestration(parsedActiveBoard?.gatewayId)}
              >
                <Settings2 size={13} aria-hidden="true" />
                {t('kanban.orchestrationSettings')}
              </Button>
            </div>
          </div>

          {s.viewMode === 'tasks' ? (
            <div className="kanban-fs-split">
              <div className="kanban-fs-list">
                <div className="kanban-tabs-bar">{tabs}</div>
                <div className="kanban-content">
                  {offlineBanner}
                  {desktopToolbar}
                  {quickAsk}
                  {listBody}
                </div>
              </div>
              <div className="kanban-fs-detail">
                {selectedTask ? (
                  <KanbanTaskDetailView
                    task={selectedTask}
                    detailState={s.detailState}
                    logState={s.logState}
                    density="desktop"
                    deviceName={gatewayById.get(selectedTask.gatewayId)?.name}
                    assigneeProfile={resolveProfileMeta(selectedTask.gatewayId, selectedTask.assignee)}
                    resolveAssigneeProfile={resolveProfileMeta}
                    allTasks={tasks}
                    capabilities={s.capabilitiesByGateway?.[selectedTask.gatewayId]}
                    isDecomposing={decomposingSet.has(kanbanTaskKey(selectedTask))}
                    showDeviceMeta={isMultiDevice}
                    offline={isTaskOffline(selectedTask)}
                    pending={pendingSet.has(kanbanTaskKey(selectedTask))}
                    feedbackMode={feedbackMode}
                    feedbackDraft={feedbackDraft}
                    onChangeFeedbackMode={setFeedbackMode}
                    onChangeFeedbackDraft={setFeedbackDraft}
                    abortConfirmOpen={abortConfirmOpen}
                    onChangeAbortConfirmOpen={setAbortConfirmOpen}
                    onOpenOrchestration={openOrchestration}
                    assignees={getAssigneeOptions(selectedTask.gatewayId, selectedTask.boardSlug)}
                    actions={a}
                  />
                ) : (
                  <EmptyState
                    icon={<SquareCheckBig size={20} aria-hidden="true" />}
                    title={t('kanban.selectTaskTitle')}
                    description={t('kanban.selectTaskDesc')}
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="kanban-board-wrap">
              {activeBoard && isMultiDevice && gatewayById.get(activeBoard.gatewayId)?.status !== 'connected' ? (
                <div className="kanban-board-banner">{offlineBanner}</div>
              ) : null}
              <div className={cn('kanban-board-cols', colsToShow.length <= 3 && 'is-few')}>
                {colsToShow.map((col: KanbanColumnId) => {
                  const colTasks = boardTasks.filter((item) => item.status === col);
                  const countText =
                    col === 'running'
                      ? t('kanban.colCountLimit', { count: colTasks.length, limit: 3 })
                      : t('kanban.colCount', { count: colTasks.length });
                  return (
                    <section key={col} className="kanban-board-col" data-testid={`kanban-col-${col}`}>
                      <div className="kanban-board-col-head">
                        <span className="kanban-board-col-title">{t(statusLabelKey(col))}</span>
                        <span className="kanban-board-col-count tabular-nums">{countText}</span>
                      </div>
                      <div className="kanban-board-col-body">
                        {colTasks.length > 0 ? (
                          colTasks.map((task) => {
                            const key = kanbanTaskKey(task);
                            return (
                              <KanbanTaskCard
                                key={key}
                                task={task}
                                density="desktop"
                                deviceName={gatewayById.get(task.gatewayId)?.name}
                                assigneeProfile={resolveProfileMeta(task.gatewayId, task.assignee)}
                                offline={isTaskOffline(task)}
                                selected={activeTaskKey === key}
                                pending={pendingSet.has(key)}
                                onOpen={() => openTask(task)}
                                onStart={() => void a.onStartTask(task)}
                              />
                            );
                          })
                        ) : (
                          <div className="kanban-empty-col">{t('kanban.emptyCol')}</div>
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
              {selectedTask ? (
                <aside className="kanban-fs-drawer" data-testid="kanban-fs-drawer">
                  <RightInspectorShell
                    mode="docked"
                    bordered={false}
                    className="kanban-shell"
                    title={t('kanban.detailTitle')}
                    ariaLabel={t('kanban.detailTitle')}
                    actions={
                      <Tooltip content={t('kanban.closeAria')} placement="bottom">
                        <Button variant="ghost" size="icon-xs" data-testid="kanban-drawer-close-btn" aria-label={t('kanban.closeAria')} onClick={closeTask}>
                          <X size={15} aria-hidden="true" />
                        </Button>
                      </Tooltip>
                    }
                    bodyClassName="kanban-body"
                  >
                    <KanbanTaskDetailView
                      task={selectedTask}
                      detailState={s.detailState}
                      logState={s.logState}
                      density="desktop"
                      deviceName={gatewayById.get(selectedTask.gatewayId)?.name}
                      assigneeProfile={resolveProfileMeta(selectedTask.gatewayId, selectedTask.assignee)}
                      resolveAssigneeProfile={resolveProfileMeta}
                      allTasks={tasks}
                      capabilities={s.capabilitiesByGateway?.[selectedTask.gatewayId]}
                      isDecomposing={decomposingSet.has(kanbanTaskKey(selectedTask))}
                      showDeviceMeta={isMultiDevice}
                      offline={isTaskOffline(selectedTask)}
                      pending={pendingSet.has(kanbanTaskKey(selectedTask))}
                      feedbackMode={feedbackMode}
                      feedbackDraft={feedbackDraft}
                      onChangeFeedbackMode={setFeedbackMode}
                      onChangeFeedbackDraft={setFeedbackDraft}
                      abortConfirmOpen={abortConfirmOpen}
                      onChangeAbortConfirmOpen={setAbortConfirmOpen}
                      onOpenOrchestration={openOrchestration}
                      assignees={getAssigneeOptions(selectedTask.gatewayId, selectedTask.boardSlug)}
                      actions={a}
                    />
                  </RightInspectorShell>
                </aside>
              ) : null}
            </div>
          )}
        </RightInspectorShell>
        {createDialog}
        {orchestrationDialog}
      </>
    );
  }

  // Mobile Workspace
  const offlineSelected = selectedTask ? isTaskOffline(selectedTask) : false;
  const mobileBacklogCanDecompose = Boolean(
    selectedTask &&
      selectedTask.status === 'backlog' &&
      a.onDecomposeTask &&
      s.capabilitiesByGateway?.[selectedTask.gatewayId]?.decompose !== 'unsupported',
  );
  const mobileLayer =
    overlay?.kind === 'filters' ? (
      <KanbanMobileFilterSheet
        open
        isMultiDevice={isMultiDevice}
        hasFilters={hasFilters}
        gateways={gateways}
        gatewayFilter={s.gatewayFilter}
        botFilter={botFilter}
        filterBotOptions={filterBotOptions}
        onSelectGatewayFilter={a.onSelectGatewayFilter}
        onChangeBotFilter={setBotFilter}
        onClearFilters={clearFilters}
        onOpenOrchestration={() => openOrchestration(parsedActiveBoard?.gatewayId)}
        onClose={() => onChangeOverlay?.(null)}
      />
    ) : overlay?.kind === 'orchestration' ? (
      <KanbanOrchestrationModal
        open
        mobile
        gateways={gateways}
        initialGatewayId={overlay.gatewayId ?? orchGatewayId}
        profiles={s.profiles}
        orchestrationByGateway={s.orchestrationByGateway}
        rosterByGateway={s.rosterByGateway}
        capabilitiesByGateway={s.capabilitiesByGateway}
        actions={a}
        onOpenChange={(open) => !open && onChangeOverlay?.(null)}
      />
    ) : overlay?.kind === 'create' ? (
      <KanbanCreateModal
        open
        mobile
        busy={busy}
        title={draftTitle}
        body={draftBody}
        mode={draftMode}
        boardKey={draftBoardKey}
        assignee={draftAssignee}
        fromChat={draftFromChat}
        boardGroups={boardGroups}
        boards={s.boards}
        isMultiDevice={isMultiDevice}
        gatewayById={gatewayById}
        assigneeOptions={draftAssigneeOptions}
        orchestrationByGateway={s.orchestrationByGateway}
        rosterByGateway={s.rosterByGateway}
        capabilitiesByGateway={s.capabilitiesByGateway}
        onOpenChange={(open) => !open && onChangeOverlay?.(null)}
        onChangeTitle={setDraftTitle}
        onChangeBody={setDraftBody}
        onChangeMode={setDraftMode}
        onChangeBoardKey={setDraftBoardKey}
        onChangeAssignee={setDraftAssignee}
        onOpenOrchestration={(gwId) => openOrchestration(gwId)}
        onAutoDescribeEmptyAndSubmit={handleAutoDescribeEmptyAndSubmit}
        onLoadOrchestration={a.onLoadOrchestration}
        onSubmit={() => void submitCreate(draftTitle, draftBody, draftMode, draftBoardKey, draftAssignee)}
      />
    ) : overlay?.kind === 'detail' && selectedTask ? (
      <div className="m-bot-subpage m-no-swipe kanban-mobile-overlay" data-open="true" data-testid="mobile-kanban-detail">
        <header className="kanban-mobile-bar">
          <Button density="mobile" variant="ghost" size="icon" aria-label={t('kanban.backToListAria')} onClick={closeTask}>
            <ArrowLeft size={18} aria-hidden="true" />
          </Button>
          <h2>{t('kanban.detailTitle')}</h2>
        </header>
        <div className="kanban-mobile-scroll">
          <KanbanTaskDetailView
            task={selectedTask}
            detailState={s.detailState}
            logState={s.logState}
            density="mobile"
            deviceName={gatewayById.get(selectedTask.gatewayId)?.name}
            assigneeProfile={resolveProfileMeta(selectedTask.gatewayId, selectedTask.assignee)}
            resolveAssigneeProfile={resolveProfileMeta}
            allTasks={tasks}
            capabilities={s.capabilitiesByGateway?.[selectedTask.gatewayId]}
            isDecomposing={decomposingSet.has(kanbanTaskKey(selectedTask))}
            showDeviceMeta={isMultiDevice}
            offline={offlineSelected}
            pending={pendingSet.has(kanbanTaskKey(selectedTask))}
            feedbackMode={feedbackMode}
            feedbackDraft={feedbackDraft}
            onChangeFeedbackMode={setFeedbackMode}
            onChangeFeedbackDraft={setFeedbackDraft}
            abortConfirmOpen={abortConfirmOpen}
            onChangeAbortConfirmOpen={setAbortConfirmOpen}
            onOpenOrchestration={openOrchestration}
            hideMobileFooterActions
            assignees={getAssigneeOptions(selectedTask.gatewayId, selectedTask.boardSlug)}
            actions={a}
          />
        </div>
        {selectedTask.status === 'running' && a.onAbortTask ? (
          <footer className="kanban-mobile-foot" data-testid="mobile-kanban-footer">
            <Button
              density="mobile"
              variant="destructive"
              size="action"
              fullWidth
              data-testid="mobile-kanban-abort-btn"
              disabled={busy || offlineSelected || pendingSet.has(kanbanTaskKey(selectedTask))}
              onClick={() => setAbortConfirmOpen(true)}
            >
              {t('kanban.abortRunning')}
            </Button>
          </footer>
        ) : selectedTask.status === 'review' ? (
          <footer className="kanban-mobile-foot" data-testid="mobile-kanban-footer">
            {feedbackMode ? (
              <>
                <Button density="mobile" variant="outline" size="action" className="flex-1" data-testid="mobile-kanban-cancel-feedback-btn" onClick={() => setFeedbackMode(false)}>
                  {t('kanban.cancel')}
                </Button>
                <Button
                  density="mobile"
                  variant="default"
                  size="action"
                  className="flex-1"
                  data-testid="mobile-kanban-submit-feedback-btn"
                  disabled={busy || offlineSelected || pendingSet.has(kanbanTaskKey(selectedTask))}
                  onClick={() => {
                    void a.onRequestChanges(selectedTask, feedbackDraft.trim()).then((res) => {
                      if (res.ok) {
                        setFeedbackMode(false);
                        setFeedbackDraft('');
                      }
                    });
                  }}
                >
                  {t('kanban.actionSubmitFeedback')}
                </Button>
              </>
            ) : (
              <>
                <Button
                  density="mobile"
                  variant="outline"
                  size="action"
                  className="flex-1"
                  data-testid="mobile-kanban-request-changes-btn"
                  disabled={busy || offlineSelected || pendingSet.has(kanbanTaskKey(selectedTask))}
                  onClick={() => setFeedbackMode(true)}
                >
                  {t('kanban.actionRequestChanges')}
                </Button>
                <Button
                  density="mobile"
                  variant="default"
                  size="action"
                  className="flex-1"
                  data-testid="mobile-kanban-approve-btn"
                  disabled={busy || offlineSelected || pendingSet.has(kanbanTaskKey(selectedTask))}
                  onClick={() => {
                    void a.onApproveTask(selectedTask).then((res) => {
                      if (res.ok) onChangeOverlay?.(null);
                    });
                  }}
                >
                  {t('kanban.actionApprove')}
                </Button>
              </>
            )}
          </footer>
        ) : selectedTask.status === 'blocked' ? (
          <footer className="kanban-mobile-foot" data-testid="mobile-kanban-footer">
            <Button
              density="mobile"
              variant="destructive"
              size="action"
              fullWidth
              data-testid="mobile-kanban-retry-btn"
              disabled={busy || offlineSelected || pendingSet.has(kanbanTaskKey(selectedTask))}
              onClick={() => void a.onRetryBlockedTask(selectedTask)}
            >
              {offlineSelected ? t('kanban.actionRetryOffline') : t('kanban.actionRetry')}
            </Button>
          </footer>
        ) : selectedTask.status === 'backlog' ? (
          <footer className="kanban-mobile-foot" data-testid="mobile-kanban-footer">
            {mobileBacklogCanDecompose ? (
              <>
                <Button
                  density="mobile"
                  variant="outline"
                  size="action"
                  className="flex-1"
                  data-testid="mobile-kanban-start-btn"
                  disabled={busy || offlineSelected || pendingSet.has(kanbanTaskKey(selectedTask))}
                  onClick={() => void a.onStartTask(selectedTask)}
                >
                  {t('kanban.actionStart')}
                </Button>
                <Button
                  density="mobile"
                  variant="default"
                  size="action"
                  className="flex-1"
                  data-testid="mobile-kanban-decompose-btn"
                  disabled={
                    busy ||
                    offlineSelected ||
                    pendingSet.has(kanbanTaskKey(selectedTask)) ||
                    decomposingSet.has(kanbanTaskKey(selectedTask))
                  }
                  onClick={() => void a.onDecomposeTask?.(selectedTask)}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  {decomposingSet.has(kanbanTaskKey(selectedTask))
                    ? t('kanban.decomposingHint')
                    : t('kanban.decomposeBtn')}
                </Button>
              </>
            ) : (
              <Button
                density="mobile"
                variant="default"
                size="action"
                fullWidth
                data-testid="mobile-kanban-start-btn"
                disabled={busy || offlineSelected || pendingSet.has(kanbanTaskKey(selectedTask))}
                onClick={() => void a.onStartTask(selectedTask)}
              >
                {t('kanban.actionStart')}
              </Button>
            )}
          </footer>
        ) : selectedTask.status === 'done' ? (
          <footer className="kanban-mobile-foot" data-testid="mobile-kanban-footer">
            <Button
              density="mobile"
              variant="outline"
              size="action"
              fullWidth
              data-testid="mobile-kanban-archive-btn"
              disabled={busy || offlineSelected || pendingSet.has(kanbanTaskKey(selectedTask))}
              onClick={() => {
                void a.onArchiveTask(selectedTask).then((res) => {
                  if (res.ok) onChangeOverlay?.(null);
                });
              }}
            >
              {t('kanban.actionArchive')}
            </Button>
          </footer>
        ) : null}
      </div>
    ) : null;

  return (
    <div className="kanban-mobile-root" data-flux-island="" data-testid="mobile-kanban-screen">
      <header className="kanban-mobile-bar">
        {searching ? (
          <>
            <div className="kanban-flex-input">
              <SearchField
                density="mobile"
                className="w-full"
                value={query}
                onChange={setQuery}
                placeholder={t('kanban.searchPlaceholder')}
              />
            </div>
            <Button density="mobile" variant="ghost" size="sm" className="shrink-0 whitespace-nowrap" onClick={() => setSearching(false)}>
              {t('kanban.done')}
            </Button>
          </>
        ) : (
          <>
            <Button
              density="mobile"
              variant="ghost"
              size="icon"
              aria-label={t('kanban.backToChatsAria')}
              data-testid="mobile-kanban-back-btn"
              onClick={a.onClose}
            >
              <ArrowLeft size={18} aria-hidden="true" />
            </Button>
            <h2>{t('kanban.title')}</h2>
            <Button
              density="mobile"
              variant="ghost"
              size="icon"
              aria-label={t('kanban.searchBtn')}
              onClick={() => setSearching(true)}
            >
              <Search size={17} aria-hidden="true" />
            </Button>
            <Button
              density="mobile"
              variant="ghost"
              size="icon"
              aria-label={t('kanban.filtersBtn')}
              data-testid="mobile-kanban-filter-btn"
              onClick={() => onChangeOverlay?.({ kind: 'filters' })}
            >
              <SlidersHorizontal size={17} aria-hidden="true" />
            </Button>
            <Button
              density="mobile"
              variant="ghost"
              size="icon"
              aria-label={t('kanban.newBtn')}
              data-testid="mobile-kanban-create-btn"
              onClick={openCreate}
            >
              <Plus size={19} aria-hidden="true" />
            </Button>
          </>
        )}
      </header>
      <div className="kanban-mobile-tabs-bar">{tabs}</div>
      <div className="kanban-mobile-list">
        {offlineBanner}
        {listBody}
      </div>
      {mobileLayer && typeof document !== 'undefined'
        ? createPortal(mobileLayer, document.querySelector('.m-shell') ?? document.body)
        : mobileLayer}
    </div>
  );
}
