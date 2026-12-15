import * as React from 'react';
import {
  AlertTriangle,
  ArrowLeft,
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
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Skeleton } from '../primitives/Skeleton.js';
import { Surface } from '../primitives/Surface.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { SegmentedControl } from '../settings/SegmentedControl.js';
import { SettingsGatewayScopeBar } from '../settings/SettingsGatewayScopeBar.js';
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

export function AutomationDashboard({
  snapshot,
  actions,
}: AutomationDashboardProps): React.ReactElement | null {
  const [localTab, setLocalTab] = React.useState<AutomationViewTab>(snapshot.activeTab);
  const [query, setQuery] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<CronStatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = React.useState<BlueprintCategoryFilter>('all');
  const [selectedJobKey, setSelectedJobKey] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [launchingBlueprint, setLaunchingBlueprint] = React.useState<BlueprintItem | null>(null);

  React.useEffect(() => {
    setLocalTab(snapshot.activeTab);
  }, [snapshot.activeTab]);

  const activeTab = actions.onSelectTab ? snapshot.activeTab : localTab;
  const handleTabChange = (next: AutomationViewTab): void => {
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

  const jobCountByProfile = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const job of jobs) {
      const key = job.profile.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [jobs]);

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

  const selectedJob: CronJobItem | null =
    selectedJobKey
      ? jobs.find((j) => `${j.profile}::${j.jobId}` === selectedJobKey) ?? null
      : null;

  const nextFireLabel =
    metrics.nextFireAtMs !== null
      ? formatRelativeFireLabel(metrics.nextFireAtMs) || t('automation.kpiNextNone')
      : t('automation.kpiNextNone');

  const isFullscreen = Boolean(snapshot.isFullscreen);

  const dockedDetailMode = !isFullscreen && activeTab === 'jobs' && Boolean(selectedJob);

  const mainContent = dockedDetailMode && selectedJob ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-panel px-4 py-2">
        <button
          type="button"
          data-testid="automation-docked-back-btn"
          onClick={() => setSelectedJobKey(null)}
          className="inline-flex items-center gap-1 rounded-inner border-0 bg-transparent px-2 py-1 text-aux font-medium text-secondary-foreground hover:bg-card-hover hover:text-foreground cursor-pointer"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          <span>{t('automation.backToListAria')}</span>
        </button>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <CronJobDetailPanel
          job={selectedJob}
          profileOption={profileById.get(selectedJob.profile.toLowerCase())}
          busy={pendingSet.has(selectedJob.jobId)}
          runState={snapshot.runStatesByJobId[selectedJob.jobId]}
          variant="docked"
          onClose={() => setSelectedJobKey(null)}
          onTogglePause={actions.onTogglePauseJob}
          onDelete={actions.onDeleteJob}
          onRunNow={actions.onRunJobNow}
          onCancelRun={actions.onCancelJobRun}
          onCopyText={actions.onCopyText}
          onNotify={actions.onNotify}
        />
      </div>
    </div>
  ) : (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div
        className={cn(
          'scrollbar-thin flex min-w-0 flex-1 flex-col overflow-y-auto',
          isFullscreen ? 'gap-4 px-6 py-4' : 'gap-3 px-4 py-3',
        )}
      >
        {/* 网关状态警示 */}
        {!snapshot.gatewayConnected ? (
          <Surface
            level="card"
            padding="normal"
            bordered
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 text-aux text-foreground">
              <AlertTriangle size={15} className="shrink-0 text-warning" aria-hidden="true" />
              <span>{t('automation.gatewayOfflineBanner')}</span>
            </div>
            <Button type="button" size="xs" variant="secondary" onClick={actions.onOpenGatewaySettings}>
              {t('automation.connectGatewayBtn')}
            </Button>
          </Surface>
        ) : snapshot.gatewayRunning === false ? (
          <Surface level="card" padding="normal" bordered className="flex items-center gap-2 text-aux text-foreground">
            <AlertTriangle size={15} className="shrink-0 text-warning" aria-hidden="true" />
            <span>{t('automation.gatewaySchedulerPausedBanner')}</span>
          </Surface>
        ) : null}

        {/* 4 格摘要指标带 */}
        <div className={cn('grid gap-2', isFullscreen ? 'grid-cols-2 gap-3 lg:grid-cols-4' : 'grid-cols-4')}>
          <Surface level="panel" padding="normal" bordered className="flex flex-col gap-1">
            <span className="truncate text-caption text-muted-foreground">{t('automation.kpiActive')}</span>
            <span className="font-code text-section font-semibold text-foreground">{metrics.active}</span>
          </Surface>
          <Surface level="panel" padding="normal" bordered className="flex flex-col gap-1">
            <span className="truncate text-caption text-muted-foreground">{t('automation.kpiPaused')}</span>
            <span className="font-code text-section font-semibold text-foreground">{metrics.paused}</span>
          </Surface>
          <Surface level="panel" padding="normal" bordered className="flex flex-col gap-1">
            <span className="truncate text-caption text-muted-foreground">{t('automation.kpiAttention')}</span>
            <span
              className={cn(
                'font-code text-section font-semibold',
                metrics.error > 0 ? 'text-destructive' : 'text-foreground',
              )}
            >
              {metrics.error}
            </span>
          </Surface>
          <Surface level="panel" padding="normal" bordered className="flex flex-col gap-1">
            <span className="truncate text-caption text-muted-foreground">{t('automation.kpiNextFire')}</span>
            <span className="truncate font-code text-aux font-semibold text-foreground">
              {nextFireLabel}
            </span>
          </Surface>
        </div>

        {/* 视图切换 + 搜索 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            ariaLabel={t('automation.title')}
            value={activeTab}
            onChange={handleTabChange}
            options={[
              { value: 'jobs', label: `${t('automation.tabJobs')} (${jobs.length})` },
              { value: 'blueprints', label: `${t('automation.tabBlueprints')} (${blueprints.length})` },
            ]}
          />

          <div className={cn('relative max-w-full', isFullscreen ? 'w-72' : 'w-full sm:w-52')}>
            <Search
              size={13}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              size="sm"
              data-testid="automation-search-input"
              value={query}
              placeholder={
                activeTab === 'jobs'
                  ? t('automation.searchJobsPlaceholder')
                  : t('automation.searchBlueprintsPlaceholder')
              }
              onChange={(e) => setQuery(e.currentTarget.value)}
              className="pl-8"
            />
          </div>
        </div>

        {/* 多智能体头像轻筛选栏（仅定时任务且存在多个智能体时显示） */}
        {activeTab === 'jobs' && actions.onSelectProfileFilter && snapshot.profiles.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('automation.profileFilterAria')} data-testid="automation-profile-filter-strip">
            <button
              type="button"
              data-testid="automation-profile-chip-all"
              data-active={(snapshot.profileFilter || 'all') === 'all' ? 'true' : 'false'}
              className="flux-auto-profile-chip pl-3"
              onClick={() => actions.onSelectProfileFilter?.('all')}
            >
              <span>{t('automation.allProfiles')}</span>
              <span className="font-code text-micro text-muted-foreground">{jobs.length}</span>
            </button>
            {snapshot.profiles.map((p) => {
              const active = (snapshot.profileFilter || 'all').toLowerCase() === p.id.toLowerCase();
              const label = p.displayName || p.id;
              const avatarHtml = renderBotAvatar(p.id, label, p.avatar, 16, 'circle');
              const count = jobCountByProfile.get(p.id.toLowerCase()) ?? 0;
              return (
                <button
                  key={p.id}
                  type="button"
                  data-testid={`automation-profile-chip-${p.id}`}
                  data-active={active ? 'true' : 'false'}
                  className="flux-auto-profile-chip"
                  onClick={() => actions.onSelectProfileFilter?.(p.id)}
                >
                  <span
                    className="flux-auto-avatar"
                    aria-hidden="true"
                    dangerouslySetInnerHTML={{ __html: avatarHtml }}
                  />
                  <span className="max-w-28 truncate">{label}</span>
                  <span className="font-code text-micro text-muted-foreground">{count}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {/* 状态/分类筛选胶囊 */}
        <div className="flex flex-wrap items-center gap-1" role="group">
          {activeTab === 'jobs'
            ? STATUS_FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`cron-filter-${opt.id}`}
                  onClick={() => setStatusFilter(opt.id)}
                  className={cn(
                    'h-7 rounded-full border px-3 text-caption transition-colors',
                    statusFilter === opt.id
                      ? 'border-border-strong bg-card-active font-medium text-foreground'
                      : 'border-border-subtle bg-transparent text-muted-foreground hover:bg-card-hover hover:text-foreground',
                  )}
                >
                  {t(opt.labelKey)}
                </button>
              ))
            : BLUEPRINT_CATEGORY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`bp-cat-${opt.id}`}
                  onClick={() => setCategoryFilter(opt.id)}
                  className={cn(
                    'h-7 rounded-full border px-3 text-caption transition-colors',
                    categoryFilter === opt.id
                      ? 'border-border-strong bg-card-active font-medium text-foreground'
                      : 'border-border-subtle bg-transparent text-muted-foreground hover:bg-card-hover hover:text-foreground',
                  )}
                >
                  {t(opt.labelKey)}
                </button>
              ))}
        </div>

        {/* 主体网格区域 */}
        {activeTab === 'jobs' ? (
          snapshot.jobsState.status === 'loading' ? (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {[0, 1, 2, 3].map((slot) => (
                <Surface key={slot} level="card" padding="loose" bordered className="flex flex-col gap-3">
                  <Skeleton className="h-5 w-40 rounded-inner" />
                  <Skeleton className="h-4 w-28 rounded-inner" />
                  <Skeleton className="h-8 w-full rounded-inner" />
                </Surface>
              ))}
            </div>
          ) : snapshot.jobsState.status === 'error' ? (
            <Surface level="card" padding="loose" bordered className="flex flex-col items-center gap-3 py-8 text-center">
              <AlertTriangle size={20} className="text-destructive" aria-hidden="true" />
              <div className="flex flex-col gap-1">
                <span className="text-section font-semibold text-foreground">{t('automation.jobsErrorTitle')}</span>
                <span className="text-aux text-muted-foreground">{snapshot.jobsState.message}</span>
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={actions.onRefresh}>
                {t('automation.retryBtn')}
              </Button>
            </Surface>
          ) : jobs.length === 0 ? (
            <Surface level="panel" padding="loose" bordered className="flex flex-col items-center gap-3 py-10 text-center">
              <span className="flex size-10 items-center justify-center rounded-panel border border-primary-border bg-primary-subtle text-foreground">
                <CalendarClock size={20} aria-hidden="true" />
              </span>
              <div className="flex max-w-md flex-col gap-1">
                <span className="text-section font-semibold text-foreground">{t('automation.jobsEmptyTitle')}</span>
                <span className="text-aux text-muted-foreground">{t('automation.jobsEmptyDesc')}</span>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <Button type="button" size="sm" variant="secondary" onClick={() => handleTabChange('blueprints')}>
                  <Layers size={14} aria-hidden="true" />
                  {t('automation.browseBlueprintsBtn')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!snapshot.gatewayConnected}
                  onClick={() => setCreateOpen(true)}
                >
                  <Plus size={14} aria-hidden="true" />
                  {t('automation.newJobBtn')}
                </Button>
              </div>
            </Surface>
          ) : filteredJobs.length === 0 ? (
            <Surface level="panel" padding="loose" bordered className="py-8 text-center text-aux text-muted-foreground">
              {t('automation.jobsSearchEmpty')}
            </Surface>
          ) : (
            <div
              className={cn(
                'grid grid-cols-1 gap-3',
                isFullscreen ? (selectedJob ? 'xl:grid-cols-2' : 'md:grid-cols-2 xl:grid-cols-3') : '',
              )}
            >
              {filteredJobs.map((job) => {
                const key = `${job.profile}::${job.jobId}`;
                return (
                  <CronJobCard
                    key={key}
                    job={job}
                    profileOption={profileById.get(job.profile.toLowerCase())}
                    compact={!isFullscreen}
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
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((slot) => (
              <Surface key={slot} level="card" padding="loose" bordered className="flex flex-col gap-3">
                <Skeleton className="h-6 w-44 rounded-inner" />
                <Skeleton className="h-8 w-full rounded-inner" />
                <Skeleton className="h-6 w-24 rounded-inner" />
              </Surface>
            ))}
          </div>
        ) : filteredBlueprints.length === 0 ? (
          <Surface level="panel" padding="loose" bordered className="py-8 text-center text-aux text-muted-foreground">
            {t('automation.blueprintsEmpty')}
          </Surface>
        ) : (
          <div
            className={cn(
              'grid grid-cols-1 gap-3',
              isFullscreen ? 'md:grid-cols-2 xl:grid-cols-3' : '',
            )}
          >
            {filteredBlueprints.map((bp) => (
              <BlueprintCard
                key={bp.slug}
                blueprint={bp}
                onLaunch={(picked) => setLaunchingBlueprint(picked)}
              />
            ))}
          </div>
        )}
      </div>

      {/* 全屏模式下右侧任务详情滑出抽屉 */}
      {isFullscreen && activeTab === 'jobs' && selectedJob ? (
        <CronJobDetailPanel
          job={selectedJob}
          profileOption={profileById.get(selectedJob.profile.toLowerCase())}
          busy={pendingSet.has(selectedJob.jobId)}
          runState={snapshot.runStatesByJobId[selectedJob.jobId]}
          variant="desktop"
          onClose={() => setSelectedJobKey(null)}
          onTogglePause={actions.onTogglePauseJob}
          onDelete={actions.onDeleteJob}
          onRunNow={actions.onRunJobNow}
          onCancelRun={actions.onCancelJobRun}
          onCopyText={actions.onCopyText}
          onNotify={actions.onNotify}
        />
      ) : null}
    </div>
  );

  return (
    <section
      data-testid="automation-dashboard"
      data-flux-island=""
      data-layout-mode={isFullscreen ? 'fullscreen' : 'docked'}
      aria-label={t('automation.title')}
      className="flux-automation-pod text-foreground"
    >
      {/* 顶栏 */}
      <header
        className={cn(
          'flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-panel',
          isFullscreen ? 'px-6 py-3' : 'px-4 py-2',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'flex shrink-0 items-center justify-center rounded-card border border-primary-border bg-primary-subtle text-foreground',
              isFullscreen ? 'size-9' : 'size-7',
            )}
          >
            <Sparkles size={isFullscreen ? 16 : 14} aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-col">
            <h1 className={cn('m-0 truncate font-semibold text-foreground', isFullscreen ? 'text-title' : 'text-section')}>
              {t('automation.title')}
            </h1>
            {isFullscreen ? (
              <p className="m-0 truncate text-caption text-muted-foreground">
                {t('automation.subtitle')}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Tooltip content={t('automation.refreshBtn')} placement="bottom">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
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
            size="sm"
            disabled={!snapshot.gatewayConnected}
            data-testid="automation-new-job-btn"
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
                size="icon-sm"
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
              size="icon-sm"
              data-testid="automation-close-btn"
              aria-label={t('automation.closeAria')}
              onClick={actions.onClose}
            >
              <X size={15} aria-hidden="true" />
            </Button>
          </Tooltip>
        </div>
      </header>

      {/* 多网关作用域切换条 */}
      {snapshot.gateways && snapshot.gateways.length >= 2 ? (
        <div className={cn('flex min-h-0 flex-1 flex-col overflow-hidden pt-3', isFullscreen ? 'px-6' : 'px-4')}>
          <SettingsGatewayScopeBar
            gateways={snapshot.gateways}
            selectedGatewayId={snapshot.selectedGatewayId}
            onSelectGateway={actions.onSelectGateway}
            onConnectGateway={actions.onConnectGateway}
            onToggleGatewayEnabled={actions.onToggleGatewayEnabled}
            onOpenGatewaySettings={actions.onOpenGatewaySettings}
            fillHeight
          >
            {mainContent}
          </SettingsGatewayScopeBar>
        </div>
      ) : (
        mainContent
      )}

      {/* 弹窗：新建定时任务 */}
      <CronJobCreateDialog
        open={createOpen}
        profiles={snapshot.profiles}
        initialProfile={snapshot.profileFilter}
        onCancel={() => setCreateOpen(false)}
        onSubmit={actions.onCreateJob}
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
    </section>
  );
}
