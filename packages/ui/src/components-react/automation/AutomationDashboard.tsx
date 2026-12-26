import { AutomationWorkspace } from './AutomationWorkspace.js';
import * as React from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Layers,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  computeAutomationMetrics,
  filterBlueprints,
  filterCronJobs,
  sortCronJobs,
  type BlueprintCategory,
  type BlueprintItem,
  type CronJobItem,
} from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Select } from '../primitives/Select.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { BotSelector } from '../patterns/BotSelector.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import { GatewaySwitcher } from '../patterns/GatewaySwitcher.js';
import { RightInspectorShell } from '../patterns/RightInspectorShell.js';
import { BlueprintCard } from './BlueprintCard.js';
import { BlueprintLaunchDialog } from './BlueprintLaunchDialog.js';
import { CronJobCard } from './CronJobCard.js';
import { CronJobCreateDialog } from './CronJobCreateDialog.js';
import { CronJobDetailPanel } from './CronJobDetailPanel.js';
import { formatRelativeFireLabel, resolveBlueprintText } from './scheduleLabels.js';
import type {
  AutomationDashboardActions,
  AutomationDashboardSnapshot,
  AutomationProfileOption,
  AutomationViewTab,
  BlueprintCategoryFilter,
  CronStatusFilter,
} from './types.js';

export interface AutomationDashboardProps {
  readonly snapshot: AutomationDashboardSnapshot;
  readonly actions: AutomationDashboardActions;
}

const STATUS_FILTER_OPTIONS: ReadonlyArray<{ id: CronStatusFilter; labelKey: I18nKey }> = [
  { id: 'all', labelKey: 'automation.filterAll' },
  { id: 'active', labelKey: 'automation.filterActive' },
  { id: 'paused', labelKey: 'automation.filterPaused' },
  { id: 'error', labelKey: 'automation.filterError' },
];

const BLUEPRINT_CATEGORY_OPTIONS: ReadonlyArray<{ id: BlueprintCategoryFilter; labelKey: I18nKey }> = [
  { id: 'all', labelKey: 'automation.catAll' },
  { id: 'briefing', labelKey: 'automation.catBriefing' },
  { id: 'engineering', labelKey: 'automation.catEngineering' },
  { id: 'monitoring', labelKey: 'automation.catMonitoring' },
  { id: 'knowledge', labelKey: 'automation.catKnowledge' },
  { id: 'custom', labelKey: 'automation.catCustom' },
];

/**
 * 定时任务与蓝图自动化看板（桌面端右侧侧栏 + 全屏双形态，复用统一 RightInspectorShell）。
 */
export function AutomationDashboard(props:AutomationDashboardProps):React.ReactElement|null {
  // A legacy embedder can still supply one unscoped list. Never infer ownership for its rows.
  if (props.snapshot.aggregate || (props.snapshot.jobsState.status==='ready' && props.snapshot.jobsState.data.some(job=>job.gatewayId))) return props.snapshot.isOpen ? <AutomationWorkspace {...props}/> : null;
  return <SingleGatewayDashboard {...props}/>;
}

function SingleGatewayDashboard({
  snapshot,
  actions,
}: AutomationDashboardProps): React.ReactElement | null {
  const [localTab, setLocalTab] = React.useState<AutomationViewTab>(snapshot.activeTab);
  const [query, setQuery] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<CronStatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = React.useState<BlueprintCategoryFilter>('all');
  const [selectedJobKey, setSelectedJobKey] = React.useState<string | null>(null);
  const [editingJob, setEditingJob] = React.useState<CronJobItem | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [launchingBlueprint, setLaunchingBlueprint] = React.useState<BlueprintItem | null>(null);

  React.useEffect(() => {
    setLocalTab(snapshot.activeTab);
  }, [snapshot.activeTab]);

  const activeTab = actions.onSelectTab ? snapshot.activeTab : localTab;
  const setTab = (next: AutomationViewTab): void => {
    setQuery('');
    if (actions.onSelectTab) {
      actions.onSelectTab(next);
    } else {
      setLocalTab(next);
    }
  };

  const jobs = snapshot.jobsState.status === 'ready' ? snapshot.jobsState.data : [];

  const profileById = React.useMemo(() => {
    const map = new Map<string, AutomationProfileOption>();
    for (const p of snapshot.profiles) {
      map.set(p.id.toLowerCase(), p);
    }
    return map;
  }, [snapshot.profiles]);

  const jobCountsByProfile = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const j of jobs) {
      const k = j.profile.toLowerCase();
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  }, [jobs]);

  const botSelectorProfiles = React.useMemo(
    () =>
      snapshot.profiles.map((p) => ({
        id: p.id,
        displayName: p.displayName || p.id,
        avatar: p.avatar,
        count: jobCountsByProfile.get(p.id.toLowerCase()) ?? 0,
      })),
    [snapshot.profiles, jobCountsByProfile],
  );

  if (!snapshot.isOpen) return null;

  const blueprints = snapshot.blueprintsState.status === 'ready' ? snapshot.blueprintsState.data : [];
  const metrics = computeAutomationMetrics(jobs);
  const pendingSet = new Set(snapshot.pendingJobIds);

  const filteredJobs = sortCronJobs(
    filterCronJobs(jobs, {
      query,
      status: statusFilter,
      profile: snapshot.profileFilter,
    }),
  );

  const filteredBlueprints = filterBlueprints(
    blueprints,
    {
      query,
      category: categoryFilter === 'all' ? 'all' : (categoryFilter as BlueprintCategory),
    },
    resolveBlueprintText,
  );

  const selectedJob = selectedJobKey
    ? jobs.find((j) => `${j.profile}::${j.jobId}` === selectedJobKey) ?? null
    : null;

  const nextFireText =
    metrics.nextFireAtMs !== null
      ? formatRelativeFireLabel(metrics.nextFireAtMs) || t('automation.kpiNextNone')
      : t('automation.kpiNextNone');

  const isFullscreen = Boolean(snapshot.isFullscreen);
  const dockedDetailMode = !isFullscreen && activeTab === 'jobs' && Boolean(selectedJob);

  const headerActions = (
    <div className="flex shrink-0 items-center gap-1">
      <GatewaySwitcher
        variant="toolbar"
        gateways={snapshot.gateways}
        selectedGatewayId={snapshot.selectedGatewayId}
        onSelectGateway={actions.onSelectGateway}
        selectClassName={isFullscreen ? "max-w-36" : "max-w-24"}
      />

      <Tooltip content={t('automation.refreshBtn')} placement="bottom">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-testid="automation-refresh-btn"
          aria-label={t('automation.refreshBtn')}
          onClick={actions.onRefresh}
        >
          <RefreshCw
            size={14}
            className={snapshot.jobsState.status === 'loading' ? 'animate-spin' : undefined}
            aria-hidden="true"
          />
        </Button>
      </Tooltip>

      <Button
        type="button"
        variant={isFullscreen ? 'default' : 'ghost'}
        size={isFullscreen ? 'xs' : 'icon-xs'}
        disabled={!snapshot.gatewayConnected}
        data-testid="automation-new-job-btn"
        aria-label={t('automation.newJobBtn')}
        onClick={() => setCreateOpen(true)}
      >
        <Plus size={14} aria-hidden="true" />
        {isFullscreen ? t('automation.newJobBtn') : null}
      </Button>

      {actions.onToggleFullscreen ? (
        <Tooltip
          content={isFullscreen ? t('automation.exitFullscreen') : t('automation.expandFullscreen')}
          placement="bottom"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-testid="automation-fullscreen-btn"
            aria-label={isFullscreen ? t('automation.exitFullscreen') : t('automation.expandFullscreen')}
            aria-pressed={isFullscreen}
            onClick={actions.onToggleFullscreen}
          >
            {isFullscreen ? (
              <Minimize2 size={14} aria-hidden="true" />
            ) : (
              <Maximize2 size={14} aria-hidden="true" />
            )}
          </Button>
        </Tooltip>
      ) : null}

      <Tooltip content={t('automation.closeAria')} placement="bottom">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-testid="automation-close-btn"
          aria-label={t('automation.closeAria')}
          onClick={actions.onClose}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      </Tooltip>
    </div>
  );

  const filterSelectGroups =
    activeTab === 'jobs'
      ? [
          {
            label: '',
            options: STATUS_FILTER_OPTIONS.map((opt) => ({
              value: opt.id,
              label: t(opt.labelKey),
            })),
          },
        ]
      : [
          {
            label: '',
            options: BLUEPRINT_CATEGORY_OPTIONS.map((opt) => ({
              value: opt.id,
              label: t(opt.labelKey),
            })),
          },
        ];

  const scheduleSummary = metrics.active + ' ' + t('automation.kpiActive') + ' · ' + nextFireText;
  const utilityBar = (
    <FilterTabs
      value={activeTab}
      onChange={setTab}
      variant="underline"
      className={isFullscreen ? 'w-auto shrink-0' : undefined}
      ariaLabel={isFullscreen ? t('automation.title') : t('automation.title') + ' · ' + scheduleSummary}
      trailing={isFullscreen ? undefined : (
        <span data-testid="automation-schedule-summary" className="flux-schedule-summary text-caption tabular-nums text-muted-foreground">
          {scheduleSummary}
        </span>
      )}
      options={[
        { id: 'jobs', label: t('automation.tabJobs'), count: jobs.length },
        { id: 'blueprints', label: t('automation.tabBlueprints'), count: blueprints.length },
      ]}
    />
  );

  const filters = (
    <div className="flux-job-filters">
      <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-card border border-border-subtle bg-input px-2 focus-within:border-border-strong">
        <Search size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input
          variant="ghost"
          size="xs"
          data-testid="automation-search-input"
          value={query}
          placeholder={
            activeTab === 'jobs'
              ? t('automation.searchJobsPlaceholder')
              : t('automation.searchBlueprintsPlaceholder')
          }
          aria-label={
            activeTab === 'jobs'
              ? t('automation.searchJobsPlaceholder')
              : t('automation.searchBlueprintsPlaceholder')
          }
          onChange={(e) => setQuery(e.currentTarget.value)}
          className="h-7 min-w-0 flex-1 px-0 text-caption"
        />
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {activeTab === 'jobs' && actions.onSelectProfileFilter && snapshot.profiles.length > 1 ? (
          <BotSelector
            mode="filter"
            variant="select"
            triggerVariant="subtle"
            size="sm"
            align="end"
            profiles={botSelectorProfiles}
            value={snapshot.profileFilter || 'all'}
            onChange={(profileId) => actions.onSelectProfileFilter?.(profileId)}
            includeAll
            showCounts
            allCount={jobs.length}
            selectTestId="automation-profile-filter"
            className="w-auto max-w-36 shrink-0"
            contentClassName="w-56"
          />
        ) : null}
        <Select
          variant="subtle"
          size="sm"
          align="end"
          data-testid={activeTab === 'jobs' ? 'automation-status-filter' : 'automation-category-filter'}
          ariaLabel={activeTab === 'jobs' ? t('automation.filterAll') : t('automation.catAll')}
          value={activeTab === 'jobs' ? statusFilter : categoryFilter}
          groups={filterSelectGroups}
          onChange={(val) => {
            if (activeTab === 'jobs') {
              setStatusFilter(val as CronStatusFilter);
            } else {
              setCategoryFilter(val as BlueprintCategoryFilter);
            }
          }}
          className="w-auto max-w-28 shrink-0"
          contentClassName="w-40"
        />
      </div>
    </div>
  );

  const listBody = (
    <div className="flex min-w-0 flex-col">
      {/* 网关状态警示 */}
      {!snapshot.gatewayConnected ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-panel px-3 py-2">
          <div className="flex min-w-0 items-center gap-2 text-aux text-destructive">
            <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{t('automation.gatewayOfflineBanner')}</span>
          </div>
          <Button type="button" size="xs" variant="secondary" onClick={actions.onOpenGatewaySettings}>
            {t('automation.connectGatewayBtn')}
          </Button>
        </div>
      ) : snapshot.gatewayRunning === false ? (
        <div className="flex items-center gap-2 border-b border-border-subtle bg-panel px-3 py-2 text-aux text-foreground">
          <AlertTriangle size={14} className="shrink-0 text-warning" aria-hidden="true" />
          <span>{t('automation.gatewaySchedulerPausedBanner')}</span>
        </div>
      ) : null}

      {/* 全屏摘要指标条（侧栏模式移除占空间 KPI 墙，移入顶栏摘要） */}
      {isFullscreen ? (
        <div className="flex flex-wrap items-center gap-6 border-b border-border-subtle bg-panel px-4 py-2 text-aux">
          <span className="inline-flex items-center gap-2 text-muted-foreground">
            <span>{t('automation.kpiActive')}</span>
            <span className="font-code font-semibold text-foreground">{metrics.active}</span>
          </span>
          <span className="inline-flex items-center gap-2 text-muted-foreground">
            <span>{t('automation.kpiPaused')}</span>
            <span className="font-code font-semibold text-foreground">{metrics.paused}</span>
          </span>
          <span className="inline-flex items-center gap-2 text-muted-foreground">
            <span>{t('automation.kpiAttention')}</span>
            <span className={cn('font-code font-semibold', metrics.error > 0 ? 'text-destructive' : 'text-foreground')}>
              {metrics.error}
            </span>
          </span>
          <span className="inline-flex items-center gap-2 text-muted-foreground">
            <span>{t('automation.kpiNextFire')}</span>
            <span className="font-code font-semibold text-foreground">{nextFireText}</span>
          </span>
        </div>
      ) : null}

      {/* 列表主体 */}
      {activeTab === 'jobs' ? (
        snapshot.jobsState.status === 'loading' ? (
          <div className="flex flex-col divide-y divide-border-subtle">
            {[0, 1, 2, 3].map((slot) => (
              <div key={slot} className="flex flex-col gap-2 px-3 py-3">
                <Skeleton className="h-4 w-40 rounded-inner" />
                <Skeleton className="h-3 w-56 rounded-inner" />
              </div>
            ))}
          </div>
        ) : snapshot.jobsState.status === 'error' ? (
          <EmptyState
            size={isFullscreen ? 'default' : 'compact'}
            tone="error"
            icon={<AlertTriangle size={18} aria-hidden="true" />}
            title={t('automation.jobsErrorTitle')}
            description={snapshot.jobsState.message}
            actions={
              <Button type="button" size="xs" variant="outline" onClick={actions.onRefresh}>
                <RefreshCw size={12} aria-hidden="true" />
                {t('automation.retryBtn')}
              </Button>
            }
          />
        ) : jobs.length === 0 ? (
          <EmptyState
            size={isFullscreen ? 'default' : 'compact'}
            icon={<CalendarClock size={18} aria-hidden="true" />}
            title={t('automation.jobsEmptyTitle')}
            description={t('automation.jobsEmptyDesc')}
            actions={
              <>
                <Button type="button" size="xs" variant="secondary" onClick={() => setTab('blueprints')}>
                  <Layers size={13} aria-hidden="true" />
                  {t('automation.browseBlueprintsBtn')}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={!snapshot.gatewayConnected}
                  onClick={() => setCreateOpen(true)}
                >
                  <Plus size={13} aria-hidden="true" />
                  {t('automation.newJobBtn')}
                </Button>
              </>
            }
          />
        ) : filteredJobs.length === 0 ? (
          <EmptyState size="compact" title={t('automation.jobsSearchEmpty')} />
        ) : (
          <div className="flex flex-col gap-1 p-2">
            {filteredJobs.map((job) => {
              const key = `${job.profile}::${job.jobId}`;
              return (
                <CronJobCard
                  key={key}
                  job={job}
                  profileOption={profileById.get(job.profile.toLowerCase())}
                  selected={selectedJobKey === key}
                  busy={pendingSet.has(job.jobId)}
                  runState={snapshot.runStatesByJobId[job.jobId]}
                  onSelect={(picked) => {
                    const pickedKey = `${picked.profile}::${picked.jobId}`;
                    setSelectedJobKey((prev) => (prev === pickedKey ? null : pickedKey));
                  }}
                  onTogglePause={(target) => {
                    void actions.onTogglePauseJob(target);
                  }}
                  onRunNow={(target) => {
                    void actions.onRunJobNow(target);
                  }}
                />
              );
            })}
          </div>
        )
      ) : snapshot.blueprintsState.status === 'loading' ? (
        <div className="flex flex-col divide-y divide-border-subtle">
          {[0, 1, 2, 3].map((slot) => (
            <div key={slot} className="flex flex-col gap-2 px-3 py-3">
              <Skeleton className="h-5 w-44 rounded-inner" />
              <Skeleton className="h-4 w-full rounded-inner" />
            </div>
          ))}
        </div>
      ) : filteredBlueprints.length === 0 ? (
        <EmptyState size="compact" title={t('automation.blueprintsEmpty')} />
      ) : (
        <div
          className={cn(
            isFullscreen ? 'grid grid-cols-1 gap-3 p-3 md:grid-cols-2 xl:grid-cols-3' : 'flex flex-col gap-1 p-2',
          )}
        >
          {filteredBlueprints.map((bp) => (
            <BlueprintCard key={bp.slug} blueprint={bp} onLaunch={setLaunchingBlueprint} />
          ))}
        </div>
      )}
    </div>
  );

  const shellContent = dockedDetailMode && selectedJob ? (
    <RightInspectorShell
      mode="docked"
      bordered
      data-testid="automation-dashboard"
      className="flux-automation-pod"
      backAction={{
        ariaLabel: t('automation.detailCloseAria'),
        testId: 'automation-docked-back-btn',
        onClick: () => setSelectedJobKey(null),
      }}
      title={selectedJob.name}
      actions={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('automation.closeAria')}
          onClick={actions.onClose}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      }
    >
      <CronJobDetailPanel
        job={selectedJob}
        profileOption={profileById.get(selectedJob.profile.toLowerCase())}
        busy={pendingSet.has(selectedJob.jobId)}
        runState={snapshot.runStatesByJobId[selectedJob.jobId]}
        variant="docked"
        onClose={() => setSelectedJobKey(null)}
        onEdit={(job) => setEditingJob(job)}
        onTogglePause={actions.onTogglePauseJob}
        onDelete={actions.onDeleteJob}
        onRunNow={actions.onRunJobNow}
        onCancelRun={actions.onCancelJobRun}
        onCopyText={actions.onCopyText}
        onNotify={actions.onNotify}
      />
    </RightInspectorShell>
  ) : (
    <RightInspectorShell
      mode={isFullscreen ? 'fullscreen' : 'docked'}
      bordered={!isFullscreen}
      data-testid="automation-dashboard"
      className="flux-automation-pod"
      leadingIcon={<Sparkles size={14} aria-hidden="true" />}
      title={t('automation.title')}
      summary={isFullscreen ? t('automation.subtitle') : undefined}
      actions={headerActions}
      ariaLabel={t('automation.title')}
      navigation={isFullscreen ? undefined : utilityBar}
      utilityBar={isFullscreen ? <>{utilityBar}{filters}</> : filters}
    >
      {isFullscreen && activeTab === 'jobs' && selectedJob ? (
        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1 overflow-y-auto scrollbar-thin">{listBody}</div>
          <CronJobDetailPanel
            job={selectedJob}
            profileOption={profileById.get(selectedJob.profile.toLowerCase())}
            busy={pendingSet.has(selectedJob.jobId)}
            runState={snapshot.runStatesByJobId[selectedJob.jobId]}
            variant="desktop"
            onClose={() => setSelectedJobKey(null)}
            onEdit={(job) => setEditingJob(job)}
            onTogglePause={actions.onTogglePauseJob}
            onDelete={actions.onDeleteJob}
            onRunNow={actions.onRunJobNow}
            onCancelRun={actions.onCancelJobRun}
            onCopyText={actions.onCopyText}
            onNotify={actions.onNotify}
          />
        </div>
      ) : (
        listBody
      )}
    </RightInspectorShell>
  );

  return (
    <>
      {shellContent}

      {/* 弹窗：新建定时任务 */}
      <CronJobCreateDialog
        open={createOpen}
        profiles={snapshot.profiles}
        initialProfile={snapshot.profileFilter}
        onCancel={() => setCreateOpen(false)}
        onSubmit={actions.onCreateJob}
        onNotify={actions.onNotify}
      />

      {/* 弹窗：编辑定时任务 */}
      <CronJobCreateDialog
        open={Boolean(editingJob)}
        editingJob={editingJob}
        profiles={snapshot.profiles}
        onCancel={() => setEditingJob(null)}
        onSubmit={async (draft) => {
          if (!editingJob) return { ok: false };
          const res = actions.onUpdateJob
            ? await actions.onUpdateJob(editingJob, draft)
            : await actions.onCreateJob(draft);
          if (res.ok) {
            setSelectedJobKey(null);
          }
          return res;
        }}
        onNotify={actions.onNotify}
      />

      {/* 弹窗：配置与部署蓝图 */}
      {launchingBlueprint ? (
        <BlueprintLaunchDialog
          open
          blueprint={launchingBlueprint}
          profiles={snapshot.profiles}
          initialProfile={snapshot.profileFilter}
          onCancel={() => setLaunchingBlueprint(null)}
          onCreateJob={actions.onCreateJob}
          onPrefillChat={actions.onPrefillChatCommand}
          onNotify={actions.onNotify}
        />
      ) : null}
    </>
  );
}
