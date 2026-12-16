/**
 * 移动端定时任务与蓝图视图 (MobileAutomationScreen)
 *
 * 【设计意图 (Why)】
 *   与桌面侧栏共享 `CronJobCard`、`BlueprintCard`、`GatewaySwitcher`、`BotSelector`、`FilterTabs`
 *   及 `Input`/`Button` 原语，仅通过 `density="mobile"` 放大触控热区 (`>= 44px`) 与底部抽屉。
 */

import * as React from 'react';
import { CalendarClock, Layers, Plus, RefreshCw, Search } from 'lucide-react';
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

export type MobileAutomationOverlayState =
  | null
  | { readonly kind: 'detail'; readonly jobKey: string }
  | { readonly kind: 'create' }
  | { readonly kind: 'launch'; readonly blueprint: BlueprintItem };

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

export function MobileAutomationScreen({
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
    overlay?.kind === 'detail'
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

  const botOptions = React.useMemo(
    () =>
      snapshot.profiles.map((p) => ({
        id: p.id,
        displayName: p.displayName || p.id,
        avatar: p.avatar,
      })),
    [snapshot.profiles],
  );

  return (
    <div className="m-auto-root" data-testid="mobile-automation-screen">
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

        {/* 多网关切换器（单网关自动隐身） */}
        <GatewaySwitcher
          variant="sheet"
          density="mobile"
          gateways={snapshot.gateways}
          selectedGatewayId={snapshot.selectedGatewayId}
          onSelectGateway={actions.onSelectGateway}
        />

        {/* 单行轻量状态摘要 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 text-aux text-muted-foreground">
          <div className="flex items-center gap-3">
            <span>
              {t('automation.kpiActive')}{' '}
              <strong className="font-code font-semibold text-foreground">{metrics.active}</strong>
            </span>
            <span>
              {t('automation.kpiPaused')}{' '}
              <strong className="font-code font-semibold text-foreground">{metrics.paused}</strong>
            </span>
            {metrics.error > 0 ? (
              <span className="text-destructive">
                {t('automation.kpiAttention')}{' '}
                <strong className="font-code font-semibold">{metrics.error}</strong>
              </span>
            ) : null}
          </div>
          <span className="truncate font-code text-caption text-muted-foreground">{nextFireText}</span>
        </div>

        {/* 二级分段切换：定时任务 | 蓝图目录 + 刷新按钮 */}
        <div className="flex shrink-0 items-center gap-2">
          <FilterTabs
            variant="segmented"
            density="mobile"
            value={activeTab}
            onChange={setTab}
            ariaLabel={t('automation.title')}
            className="flex-1"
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
          />

          <Button
            type="button"
            variant="ghost"
            size="icon"
            density="mobile"
            aria-label={t('automation.refreshBtn')}
            onClick={actions.onRefresh}
          >
            <RefreshCw
              size={17}
              className={snapshot.jobsState.status === 'loading' ? 'animate-spin' : undefined}
              aria-hidden="true"
            />
          </Button>
        </div>

        {/* 搜索框（统一 primitives/Input density="mobile"） */}
        <div className="relative flex shrink-0 items-center">
          <Search
            size={15}
            className="pointer-events-none absolute left-3 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            density="mobile"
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
            className="pl-9"
          />
        </div>

        {/* 多智能体轻筛选栏 */}
        {activeTab === 'jobs' && actions.onSelectProfileFilter && snapshot.profiles.length > 1 ? (
          <div data-gesture-ignore="pan-x" className="m-no-swipe shrink-0">
            <BotSelector
              mode="filter"
              variant="chips"
              density="mobile"
              profiles={botOptions}
              value={snapshot.profileFilter || 'all'}
              onChange={(profileId) => actions.onSelectProfileFilter?.(profileId)}
              includeAll
              stripTestId="mobile-auto-profile-chips"
              chipTestIdPrefix="mobile-auto-profile-chip"
            />
          </div>
        ) : null}

        {/* 状态 / 分类筛选胶囊条 (>= 44px 热区 + 防误滑) */}
        <div
          className="scrollbar-none m-no-swipe flex shrink-0 items-center gap-2 overflow-x-auto"
          data-gesture-ignore="pan-x"
        >
          {activeTab === 'jobs'
            ? STATUS_FILTERS.map((f) => {
                const active = statusFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    data-active={active ? 'true' : 'false'}
                    onClick={() => setStatusFilter(f.id)}
                    className={cn(
                      'inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full border px-4 text-aux font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-border-strong bg-card-active text-foreground'
                        : 'border-border-subtle bg-card text-muted-foreground hover:bg-card-hover',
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
                    data-active={active ? 'true' : 'false'}
                    onClick={() => setCategoryFilter(c.id)}
                    className={cn(
                      'inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full border px-4 text-aux font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-border-strong bg-card-active text-foreground'
                        : 'border-border-subtle bg-card text-muted-foreground hover:bg-card-hover',
                    )}
                  >
                    {t(c.labelKey)}
                  </button>
                );
              })}
        </div>

        {/* 主列表（复用同一套 CronJobCard / BlueprintCard，移动端 density="mobile"） */}
        {activeTab === 'jobs' ? (
          snapshot.jobsState.status === 'loading' ? (
            <EmptyState size="compact" title={t('automation.jobsLoading')} />
          ) : snapshot.jobsState.status === 'error' ? (
            <div className="m-bot-banner m-bot-banner--error" role="alert">
              <span className="m-bot-banner__text">{snapshot.jobsState.message}</span>
              <Button type="button" variant="secondary" density="mobile" onClick={actions.onRefresh}>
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
                    onClick={() => setTab('blueprints')}
                  >
                    <Layers size={15} aria-hidden="true" />
                    {t('automation.browseBlueprintsBtn')}
                  </Button>
                  <Button
                    type="button"
                    density="mobile"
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

      {/* 二级全屏哑光覆盖页：任务详情 / 新建任务 / 蓝图部署 */}
      {overlay ? (
        <div className="m-bot-subpage m-no-swipe" data-open="true" data-testid="mobile-automation-overlay">
          <MobileFloatingBackBar
            title={
              overlay.kind === 'create'
                ? t('automation.createTitle')
                : overlay.kind === 'launch'
                  ? resolveBlueprintText(overlay.blueprint).title
                  : activeDetailJob?.name || t('automation.detailTitle')
            }
            backAriaLabel={t('mobile.settings.backAria')}
            onBack={() => onChangeOverlay(null)}
          />
          <div className="m-bot-subpage__scroll">
            {overlay.kind === 'detail' && activeDetailJob ? (
              <CronJobDetailPanel
                job={activeDetailJob}
                profileOption={profileById.get(activeDetailJob.profile.toLowerCase())}
                busy={pendingSet.has(activeDetailJob.jobId)}
                runState={snapshot.runStatesByJobId[activeDetailJob.jobId]}
                variant="mobile"
                onClose={() => onChangeOverlay(null)}
                onTogglePause={actions.onTogglePauseJob}
                onDelete={actions.onDeleteJob}
                onRunNow={actions.onRunJobNow}
                onCancelRun={actions.onCancelJobRun}
                onCopyText={actions.onCopyText}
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
      ) : null}
    </div>
  );
}
