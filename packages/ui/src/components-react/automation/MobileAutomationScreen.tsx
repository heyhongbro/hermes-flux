import { AutomationWorkspace } from './AutomationWorkspace.js';
import type { Choice } from './TaskPicker.js';
/**
 * 移动端定时任务与蓝图视图 (MobileAutomationScreen)
 *
 * 【设计意图 (Why)】
 *   与桌面侧栏共享 `CronJobCard`、`BlueprintCard`、`GatewaySwitcher`、`BotSelector`、`FilterTabs`
 *   及 `Input`/`Button` 原语，仅通过 `density="mobile"` 放大触控热区 (`>= 44px`) 与底部抽屉。
 */

import * as React from 'react';
import { createPortal } from 'react-dom';
import { CalendarClock, Layers, Plus, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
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
import { ModalShell } from '../patterns/ModalShell.js';
import { BotSelector } from '../patterns/BotSelector.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import { GatewaySwitcher } from '../patterns/GatewaySwitcher.js';
import { MobileFloatingBackBar } from '../mobile/MobileMenuPrimitives.js';
import { BlueprintCard } from './BlueprintCard.js';
import { BlueprintLaunchForm } from './BlueprintLaunchDialog.js';
import { CronJobCard } from './CronJobCard.js';
import { CronJobCreateForm } from './CronJobCreateDialog.js';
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

export type MobileAutomationOverlayState = (
  | null
  | { readonly kind: 'detail'; readonly jobKey: string }
  | { readonly kind: 'edit'; readonly jobKey: string }
  | { readonly kind: 'filters' }
  | { readonly kind: 'create' }
  | { readonly kind: 'launch'; readonly blueprint: BlueprintItem }) & {readonly previous?: MobileAutomationOverlayState; readonly picker?:Choice} | null;

export interface MobileAutomationScreenProps {
  readonly snapshot: AutomationDashboardSnapshot;
  readonly actions: AutomationDashboardActions;
  readonly overlay: MobileAutomationOverlayState;
  readonly onChangeOverlay: (next: MobileAutomationOverlayState) => void;
  readonly onOpenSettingsGateway: () => void;
}

const STATUS_FILTERS: ReadonlyArray<{ id: CronStatusFilter; labelKey: I18nKey }> = [
  { id: 'all', labelKey: 'automation.filterAll' },
  { id: 'active', labelKey: 'automation.filterActive' },
  { id: 'paused', labelKey: 'automation.filterPaused' },
  { id: 'error', labelKey: 'automation.filterError' },
];

const BP_CATEGORIES: ReadonlyArray<{ id: BlueprintCategoryFilter; labelKey: I18nKey }> = [
  { id: 'all', labelKey: 'automation.catAll' },
  { id: 'briefing', labelKey: 'automation.catBriefing' },
  { id: 'engineering', labelKey: 'automation.catEngineering' },
  { id: 'monitoring', labelKey: 'automation.catMonitoring' },
  { id: 'knowledge', labelKey: 'automation.catKnowledge' },
  { id: 'custom', labelKey: 'automation.catCustom' },
];

export function MobileAutomationScreen(props:MobileAutomationScreenProps):React.ReactElement {
  // A legacy embedder can still supply one unscoped list. Never infer ownership for its rows.
  if (props.snapshot.aggregate || (props.snapshot.jobsState.status==='ready' && props.snapshot.jobsState.data.some(job=>job.gatewayId))) return <AutomationWorkspace {...props} mobile/>;
  return <MobileSingleGatewayAutomation {...props}/>;
}

function MobileSingleGatewayAutomation({
  snapshot,
  actions,
  overlay,
  onChangeOverlay,
  onOpenSettingsGateway,
}: MobileAutomationScreenProps): React.ReactElement {
  const [localTab, setLocalTab] = React.useState<AutomationViewTab>(snapshot.activeTab);
  const [query, setQuery] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<CronStatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = React.useState<BlueprintCategoryFilter>('all');
  const [filterSheetOpen, setFilterSheetOpen] = React.useState(false);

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

  const activeDetailJob: CronJobItem | null =
    overlay?.kind === 'detail' || overlay?.kind === 'edit'
      ? jobs.find((j) => `${j.profile}::${j.jobId}` === overlay.jobKey) ?? null
      : null;

  const nextFireText =
    metrics.nextFireAtMs !== null
      ? formatRelativeFireLabel(metrics.nextFireAtMs) || t('automation.kpiNextNone')
      : t('automation.kpiNextNone');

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

  const botOptions = React.useMemo(
    () =>
      snapshot.profiles.map((p) => ({
        id: p.id,
        displayName: p.displayName || p.id,
        avatar: p.avatar,
        count: jobCountsByProfile.get(p.id.toLowerCase()) ?? 0,
      })),
    [snapshot.profiles, jobCountsByProfile],
  );

  const hasProfileFilter = Boolean(snapshot.profileFilter && snapshot.profileFilter !== 'all');
  const activeFilterCount =
    activeTab === 'jobs'
      ? (hasProfileFilter ? 1 : 0) + (statusFilter !== 'all' ? 1 : 0)
      : categoryFilter !== 'all'
        ? 1
        : 0;

  const resetFilters = (): void => {
    if (activeTab === 'jobs') {
      setStatusFilter('all');
      if (hasProfileFilter) {
        actions.onSelectProfileFilter?.('all');
      }
    } else {
      setCategoryFilter('all');
    }
  };

  const overlayNode = overlay ? (
    <div
      className="m-bot-subpage m-no-swipe"
      data-flux-island=""
      data-open="true"
      data-testid="mobile-automation-overlay"
    >
      <MobileFloatingBackBar
        title={
          overlay.kind === 'create'
            ? t('automation.createTitle')
            : overlay.kind === 'edit'
              ? t('automation.editTitle')
              : overlay.kind === 'launch'
                ? resolveBlueprintText(overlay.blueprint).title
                : activeDetailJob?.name || t('automation.detailTitle')
        }
        backAriaLabel={t('mobile.settings.backAria')}
        onBack={() =>
          overlay.kind === 'edit'
            ? onChangeOverlay({ kind: 'detail', jobKey: overlay.jobKey })
            : onChangeOverlay(null)
        }
      />
      <div className={overlay.kind === 'detail' ? 'm-bot-subpage__scroll' : 'contents'}>
        {overlay.kind === 'detail' && activeDetailJob ? (
          <CronJobDetailPanel
            job={activeDetailJob}
            profileOption={profileById.get(activeDetailJob.profile.toLowerCase())}
            busy={pendingSet.has(activeDetailJob.jobId)}
            runState={snapshot.runStatesByJobId[activeDetailJob.jobId]}
            variant="mobile"
            onClose={() => onChangeOverlay(null)}
            onEdit={(job) => onChangeOverlay({ kind: 'edit', jobKey: `${job.profile}::${job.jobId}` })}
            onTogglePause={actions.onTogglePauseJob}
            onDelete={actions.onDeleteJob}
            onRunNow={actions.onRunJobNow}
            onCancelRun={actions.onCancelJobRun}
            onCopyText={actions.onCopyText}
            onNotify={actions.onNotify}
          />
        ) : overlay.kind === 'edit' && activeDetailJob ? (
          <CronJobCreateForm
            editingJob={activeDetailJob}
            profiles={snapshot.profiles}
            mobile
            onCancel={() => onChangeOverlay({ kind: 'detail', jobKey: overlay.jobKey })}
            onSuccess={() => onChangeOverlay(null)}
            onSubmit={async (draft) =>
              actions.onUpdateJob
                ? actions.onUpdateJob(activeDetailJob, draft)
                : actions.onCreateJob(draft)
            }
            onNotify={actions.onNotify}
          />
        ) : overlay.kind === 'create' ? (
          <CronJobCreateForm
            profiles={snapshot.profiles}
            initialProfile={snapshot.profileFilter}
            mobile
            onCancel={() => onChangeOverlay(null)}
            onSubmit={actions.onCreateJob}
            onNotify={actions.onNotify}
          />
        ) : overlay.kind === 'launch' ? (
          <BlueprintLaunchForm
            blueprint={overlay.blueprint}
            profiles={snapshot.profiles}
            initialProfile={snapshot.profileFilter}
            mobile
            onCancel={() => onChangeOverlay(null)}
            onCreateJob={actions.onCreateJob}
            onPrefillChat={actions.onPrefillChatCommand}
            onNotify={actions.onNotify}
          />
        ) : null}
      </div>
    </div>
  ) : null;

  const overlayPortalHost =
    overlayNode && typeof document !== 'undefined'
      ? (document.querySelector('.m-shell') ?? document.body)
      : null;

  return (
    <div className="m-auto-root" data-flux-island="" data-testid="mobile-automation-screen">
      <div className="m-home__scroll m-auto-scroll">
        {!snapshot.gatewayConnected ? (
          <button
            type="button"
            className="m-home__offline-banner"
            onClick={onOpenSettingsGateway}
          >
            <span className="m-home__offline-text">{t('automation.gatewayOfflineBanner')}</span>
            <span className="m-home__offline-action">{t('automation.connectGatewayBtn')}</span>
          </button>
        ) : null}

        {/* 顶行：Linear 下划线页签 + 紧凑网关胶囊 + 刷新 */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border-subtle">
          <FilterTabs
            variant="underline"
            density="mobile"
            value={activeTab}
            onChange={setTab}
            ariaLabel={t('automation.title')}
            className="min-w-0 flex-1"
            options={[
              {
                id: 'jobs',
                label: t('automation.tabJobs'),
                count: jobs.length,
                testId: 'mobile-auto-tab-jobs',
              },
              {
                id: 'blueprints',
                label: t('automation.tabBlueprints'),
                count: blueprints.length,
                testId: 'mobile-auto-tab-blueprints',
              },
            ]}
            trailing={
              <div className="flex shrink-0 items-center gap-1">
                <GatewaySwitcher
                  variant="toolbar"
                  density="mobile"
                  gateways={snapshot.gateways}
                  selectedGatewayId={snapshot.selectedGatewayId}
                  onSelectGateway={actions.onSelectGateway}
                  selectClassName="max-w-28"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  density="mobile"
                  data-testid="mobile-auto-refresh-btn"
                  aria-label={t('automation.refreshBtn')}
                  onClick={actions.onRefresh}
                >
                  <RefreshCw
                    size={15}
                    className={snapshot.jobsState.status === 'loading' ? 'animate-spin' : undefined}
                    aria-hidden="true"
                  />
                </Button>
              </div>
            }
          />
        </div>

        {/* 次行：紧凑搜索框 + 合并筛选抽屉触发器 */}
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-card border border-border-subtle bg-input px-3 focus-within:border-border-strong">
            <Search size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <Input
              type="search"
              variant="ghost"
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
              className="h-9 min-w-0 flex-1 px-0 text-aux"
            />
          </div>

          <button
            type="button"
            data-testid="mobile-auto-filter-btn"
            data-active={activeFilterCount > 0 ? 'true' : 'false'}
            aria-expanded={filterSheetOpen}
            aria-label={t('automation.filtersBtn')}
            onClick={() => setFilterSheetOpen(true)}
            className={cn(
              'box-border inline-flex h-11 shrink-0 cursor-pointer items-center gap-1 rounded-card border px-3 text-aux transition-colors',
              activeFilterCount > 0
                ? 'border-border-strong bg-card-active font-medium text-foreground'
                : 'border-border-subtle bg-card text-foreground hover:bg-card-hover',
            )}
          >
            <SlidersHorizontal size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>{t('automation.filtersBtn')}</span>
            {activeFilterCount > 0 ? (
              <span className="font-code text-micro text-foreground">{activeFilterCount}</span>
            ) : null}
          </button>
        </div>

        {/* 超轻单行摘要（无盒框、无多余分割线，零空间占用；异常项可直接点按过滤） */}
        {activeTab === 'jobs' || activeFilterCount > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-caption text-muted-foreground">
            <div className="flex min-w-0 items-center gap-3">
              {activeTab === 'jobs' ? (
                <>
                  <span>
                    {t('automation.kpiActive')}{' '}
                    <strong className="font-code font-semibold text-foreground">{metrics.active}</strong>
                  </span>
                  {metrics.paused > 0 ? (
                    <span>
                      {t('automation.kpiPaused')}{' '}
                      <strong className="font-code font-semibold text-foreground">{metrics.paused}</strong>
                    </span>
                  ) : null}
                  {metrics.error > 0 ? (
                    <button
                      type="button"
                      onClick={() => setStatusFilter((prev) => (prev === 'error' ? 'all' : 'error'))}
                      className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-caption font-medium text-destructive"
                    >
                      <span>{t('automation.kpiAttention')}</span>
                      <strong className="font-code font-semibold">{metrics.error}</strong>
                    </button>
                  ) : null}
                </>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {activeFilterCount > 0 ? (
                <button
                  type="button"
                  data-testid="mobile-auto-inline-reset"
                  onClick={resetFilters}
                  className="cursor-pointer border-0 bg-transparent p-0 text-caption font-medium text-primary"
                >
                  {t('automation.filtersReset')}
                </button>
              ) : null}
              {activeTab === 'jobs' ? (
                <span className="truncate font-code text-micro text-muted-foreground">{nextFireText}</span>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* 合并筛选底部 Sheet：智能体 + 任务状态 / 蓝图分类集中一屏 */}
        <ModalShell
          open={filterSheetOpen}
          onOpenChange={setFilterSheetOpen}
          mobileSheet
          portal
          hideHeader
          showClose={false}
          maxHeight="none"
          scrollableBody={false}
          title={t('automation.filtersBtn')}
          srDescription={t('automation.filtersBtn')}
          bodyClassName="flex flex-col gap-4 p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-section font-semibold text-foreground">
              {t('automation.filtersBtn')}
            </span>
            {activeFilterCount > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                density="mobile"
                data-testid="mobile-auto-filter-reset"
                onClick={resetFilters}
              >
                {t('automation.filtersReset')}
              </Button>
            ) : null}
          </div>

          {activeTab === 'jobs' && actions.onSelectProfileFilter && snapshot.profiles.length > 1 ? (
            <div className="flex flex-col gap-2">
              <span className="text-caption font-medium text-muted-foreground">
                {t('automation.filterProfileLabel')}
              </span>
              <BotSelector
                mode="filter"
                variant="list"
                density="mobile"
                profiles={botOptions}
                value={snapshot.profileFilter || 'all'}
                onChange={(profileId) => actions.onSelectProfileFilter?.(profileId)}
                includeAll
                showCounts
                allCount={jobs.length}
                stripTestId="mobile-auto-profile-filter"
                chipTestIdPrefix="mobile-auto-profile-chip"
                className="max-h-56 overflow-y-auto rounded-panel border border-border-subtle bg-card"
              />
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <span className="text-caption font-medium text-muted-foreground">
              {activeTab === 'jobs'
                ? t('automation.filterStatusLabel')
                : t('automation.filterCategoryLabel')}
            </span>
            <div className="grid grid-cols-2 gap-2">
              {activeTab === 'jobs'
                ? STATUS_FILTERS.map((f) => {
                    const active = statusFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        data-testid={`mobile-auto-status-opt-${f.id}`}
                        data-active={active ? 'true' : 'false'}
                        onClick={() => setStatusFilter(f.id)}
                        className={cn(
                          'box-border flex min-h-11 cursor-pointer items-center justify-center rounded-card border px-3 text-aux transition-colors',
                          active
                            ? 'border-border-strong bg-card-active font-semibold text-foreground'
                            : 'border-border-subtle bg-card text-foreground hover:bg-card-hover',
                        )}
                      >
                        {t(f.labelKey)}
                      </button>
                    );
                  })
                : BP_CATEGORIES.map((c) => {
                    const active = categoryFilter === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        data-testid={`mobile-auto-cat-opt-${c.id}`}
                        data-active={active ? 'true' : 'false'}
                        onClick={() => setCategoryFilter(c.id)}
                        className={cn(
                          'box-border flex min-h-11 cursor-pointer items-center justify-center rounded-card border px-3 text-aux transition-colors',
                          active
                            ? 'border-border-strong bg-card-active font-semibold text-foreground'
                            : 'border-border-subtle bg-card text-foreground hover:bg-card-hover',
                        )}
                      >
                        {t(c.labelKey)}
                      </button>
                    );
                  })}
            </div>
          </div>

          <Button
            type="button"
            density="mobile"
            size="action"
            data-testid="mobile-auto-filter-done"
            fullWidth
            onClick={() => setFilterSheetOpen(false)}
          >
            {t('automation.filtersDone')}
          </Button>
        </ModalShell>

        {/* 主列表（复用同一套 CronJobCard / BlueprintCard，移动端 density="mobile"） */}
        {activeTab === 'jobs' ? (
          snapshot.jobsState.status === 'loading' ? (
            <EmptyState size="compact" title={t('automation.jobsLoading')} />
          ) : snapshot.jobsState.status === 'error' ? (
            <div className="m-bot-banner m-bot-banner--error" role="alert">
              <span className="m-bot-banner__text">{snapshot.jobsState.message}</span>
              <Button type="button" variant="secondary" density="mobile" size="action" onClick={actions.onRefresh}>
                {t('automation.retryBtn')}
              </Button>
            </div>
          ) : jobs.length === 0 ? (
            <EmptyState
              icon={<CalendarClock size={22} aria-hidden="true" />}
              title={t('automation.jobsEmptyTitle')}
              description={t('automation.jobsEmptyDesc')}
              actions={
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    density="mobile"
                    size="action"
                    onClick={() => setTab('blueprints')}
                  >
                    <Layers size={15} aria-hidden="true" />
                    {t('automation.browseBlueprintsBtn')}
                  </Button>
                  <Button
                    type="button"
                    density="mobile"
                    size="action"
                    disabled={!snapshot.gatewayConnected}
                    onClick={() => onChangeOverlay({ kind: 'create' })}
                  >
                    <Plus size={15} aria-hidden="true" />
                    {t('automation.newJobBtn')}
                  </Button>
                </>
              }
            />
          ) : filteredJobs.length === 0 ? (
            <EmptyState size="compact" title={t('automation.jobsSearchEmpty')} />
          ) : (
            <div className="flex flex-col border-t border-border-subtle">
              {filteredJobs.map((job) => {
                const key = `${job.profile}::${job.jobId}`;
                return (
                  <CronJobCard
                    key={key}
                    job={job}
                    density="mobile"
                    profileOption={profileById.get(job.profile.toLowerCase())}
                    busy={pendingSet.has(job.jobId)}
                    runState={snapshot.runStatesByJobId[job.jobId]}
                    onSelect={() => onChangeOverlay({ kind: 'detail', jobKey: key })}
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
        ) : filteredBlueprints.length === 0 ? (
          <EmptyState size="compact" title={t('automation.blueprintsEmpty')} />
        ) : (
          <div className="flex flex-col border-t border-border-subtle">
            {filteredBlueprints.map((bp) => (
              <BlueprintCard
                key={bp.slug}
                blueprint={bp}
                density="mobile"
                onLaunch={(picked) => onChangeOverlay({ kind: 'launch', blueprint: picked })}
              />
            ))}
          </div>
        )}
      </div>

      {/* 二级全屏哑光覆盖页：Portal 到 .m-shell 避开 .m-shell__track 300% transform 捕获 */}
      {overlayNode ? (overlayPortalHost ? createPortal(overlayNode, overlayPortalHost) : overlayNode) : null}
    </div>
  );
}
