/**
 * 移动端定时任务与蓝图纯哑光视图 (MobileAutomationScreen)
 *
 * 【设计意图 (Why)】
 *   作为移动端首页第三主视角 (`homeTab === 'automation'`) 融入悬浮胶囊顶栏体系：
 *   1. 纯哑光扁平卡片 (`var(--card)`，零发光边、零 top specular)；
 *   2. 所有触控按钮与分段开关满足 >=44px 热区，横向筛选条声明 `.m-no-swipe` 防误触三屏切换；
 *   3. 详情查看、新建定时任务、蓝图槽位部署均以全屏哑光二级子页展开，顶部挂载共享 `MobileFloatingBackBar`
 *      并响应 Android 物理返回键。
 */

import * as React from 'react';
import {
  AlertCircle,
  CalendarClock,
  Clock,
  FileCode2,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Search,
  Terminal,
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
import { Switch } from '../primitives/Switch.js';
import { MobileFloatingBackBar } from '../mobile/MobileMenuPrimitives.js';
import { BlueprintLaunchForm } from './BlueprintLaunchDialog.js';
import { CronJobCreateForm } from './CronJobCreateDialog.js';
import { CronJobDetailPanel } from './CronJobDetailPanel.js';
import {
  formatRelativeFireLabel,
  formatScheduleHuman,
  resolveBlueprintText,
} from './scheduleLabels.js';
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

        {/* 2x2 哑光摘要胶囊 */}
        <div className="m-auto-kpi-grid">
          <div className="m-auto-kpi">
            <span className="m-auto-kpi__label">{t('automation.kpiActive')}</span>
            <span className="m-auto-kpi__value font-code">{metrics.active}</span>
          </div>
          <div className="m-auto-kpi">
            <span className="m-auto-kpi__label">{t('automation.kpiPaused')}</span>
            <span className="m-auto-kpi__value font-code">{metrics.paused}</span>
          </div>
          <div className="m-auto-kpi">
            <span className="m-auto-kpi__label">{t('automation.kpiAttention')}</span>
            <span className={cn('m-auto-kpi__value font-code', metrics.error > 0 && 'text-destructive')}>
              {metrics.error}
            </span>
          </div>
          <div className="m-auto-kpi">
            <span className="m-auto-kpi__label">{t('automation.kpiNextFire')}</span>
            <span className="m-auto-kpi__value m-auto-kpi__value--text font-code">{nextFireText}</span>
          </div>
        </div>

        {/* 二级分段切换：定时任务 | 蓝图目录 + 刷新按钮 */}
        <div className="m-auto-toolbar">
          <div className="m-auto-seg m-no-swipe" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'jobs'}
              data-active={activeTab === 'jobs' ? 'true' : 'false'}
              data-testid="mobile-auto-tab-jobs"
              className="m-auto-seg__btn"
              onClick={() => setTab('jobs')}
            >
              {`${t('automation.tabJobs')} (${jobs.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'blueprints'}
              data-active={activeTab === 'blueprints' ? 'true' : 'false'}
              data-testid="mobile-auto-tab-blueprints"
              className="m-auto-seg__btn"
              onClick={() => setTab('blueprints')}
            >
              {`${t('automation.tabBlueprints')} (${blueprints.length})`}
            </button>
          </div>

          <button
            type="button"
            className="m-icon-btn"
            aria-label={t('automation.refreshBtn')}
            onClick={actions.onRefresh}
          >
            <RefreshCw
              size={17}
              className={snapshot.jobsState.status === 'loading' ? 'animate-spin' : undefined}
              aria-hidden="true"
            />
          </button>
        </div>

        {/* 搜索框 */}
        <div className="m-auto-search">
          <Search size={15} className="text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            className="m-auto-search__input"
            value={query}
            placeholder={
              activeTab === 'jobs'
                ? t('automation.searchJobsPlaceholder')
                : t('automation.searchBlueprintsPlaceholder')
            }
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
        </div>

        {/* 多智能体头像轻筛选栏 */}
        {activeTab === 'jobs' && actions.onSelectProfileFilter && snapshot.profiles.length > 1 ? (
          <div className="m-auto-chips m-no-swipe" data-gesture-ignore="pan-x" data-testid="mobile-auto-profile-chips">
            <button
              type="button"
              data-active={(snapshot.profileFilter || 'all') === 'all' ? 'true' : 'false'}
              className="m-auto-chip"
              onClick={() => actions.onSelectProfileFilter?.('all')}
            >
              {t('automation.allProfiles')}
            </button>
            {snapshot.profiles.map((p) => {
              const label = p.displayName || p.id;
              const active = (snapshot.profileFilter || 'all').toLowerCase() === p.id.toLowerCase();
              const avatarHtml = renderBotAvatar(p.id, label, p.avatar, 16, 'circle');
              return (
                <button
                  key={p.id}
                  type="button"
                  data-active={active ? 'true' : 'false'}
                  className="m-auto-chip m-auto-profile-pill"
                  onClick={() => actions.onSelectProfileFilter?.(p.id)}
                >
                  <span
                    className="flux-auto-avatar"
                    aria-hidden="true"
                    dangerouslySetInnerHTML={{ __html: avatarHtml }}
                  />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {/* 筛选胶囊条 */}
        <div className="m-auto-chips m-no-swipe" data-gesture-ignore="pan-x">
          {activeTab === 'jobs'
            ? STATUS_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  data-active={statusFilter === f.id ? 'true' : 'false'}
                  className="m-auto-chip"
                  onClick={() => setStatusFilter(f.id)}
                >
                  {t(f.labelKey)}
                </button>
              ))
            : BP_CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  data-active={categoryFilter === c.id ? 'true' : 'false'}
                  className="m-auto-chip"
                  onClick={() => setCategoryFilter(c.id)}
                >
                  {t(c.labelKey)}
                </button>
              ))}
        </div>

        {/* 主列表 */}
        {activeTab === 'jobs' ? (
          snapshot.jobsState.status === 'loading' ? (
            <div className="m-auto-empty">{t('automation.jobsLoading')}</div>
          ) : snapshot.jobsState.status === 'error' ? (
            <div className="m-bot-banner m-bot-banner--error" role="alert">
              <span className="m-bot-banner__text">{snapshot.jobsState.message}</span>
              <button type="button" className="m-secondary-btn" onClick={actions.onRefresh}>
                {t('automation.retryBtn')}
              </button>
            </div>
          ) : jobs.length === 0 ? (
            <div className="m-auto-empty-card">
              <CalendarClock size={24} className="text-muted-foreground" aria-hidden="true" />
              <p className="m-auto-empty-card__title">{t('automation.jobsEmptyTitle')}</p>
              <p className="m-auto-empty-card__desc">{t('automation.jobsEmptyDesc')}</p>
              <div className="m-auto-empty-card__actions">
                <button
                  type="button"
                  className="m-secondary-btn"
                  onClick={() => setTab('blueprints')}
                >
                  <Layers size={15} aria-hidden="true" />
                  <span>{t('automation.browseBlueprintsBtn')}</span>
                </button>
                <button
                  type="button"
                  className="m-primary-btn"
                  disabled={!snapshot.gatewayConnected}
                  onClick={() => onChangeOverlay({ kind: 'create' })}
                >
                  <Plus size={15} aria-hidden="true" />
                  <span>{t('automation.newJobBtn')}</span>
                </button>
              </div>
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="m-auto-empty">{t('automation.jobsSearchEmpty')}</div>
          ) : (
            <div className="m-auto-list">
              {filteredJobs.map((job) => {
                const key = `${job.profile}::${job.jobId}`;
                const runState = snapshot.runStatesByJobId[job.jobId];
                const isRunningNow =
                  runState?.phase === 'submitting' ||
                  runState?.phase === 'queued' ||
                  runState?.phase === 'running';
                const busy = pendingSet.has(job.jobId);
                const nextRel = formatRelativeFireLabel(job.nextRunAt);
                return (
                  <div
                    key={key}
                    role="button"
                    tabIndex={0}
                    data-testid={`mobile-cron-card-${job.jobId}`}
                    className="m-auto-card"
                    onClick={() => onChangeOverlay({ kind: 'detail', jobKey: key })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onChangeOverlay({ kind: 'detail', jobKey: key });
                      }
                    }}
                  >
                    <div className="m-auto-card__head">
                      <div className="m-auto-card__title-wrap">
                        <span
                          className={cn(
                            'size-2 shrink-0 rounded-full',
                            job.status === 'error'
                              ? 'bg-destructive'
                              : job.enabled
                                ? 'bg-success'
                                : 'bg-muted-foreground',
                          )}
                          aria-hidden="true"
                        />
                        <span className="m-auto-card__title">{job.name}</span>
                      </div>
                      <div
                        className="flex shrink-0 items-center gap-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="m-icon-btn"
                          disabled={busy || isRunningNow}
                          aria-label={`${t('automation.runNowBtn')} ${job.name}`}
                          onClick={() => {
                            void actions.onRunJobNow(job);
                          }}
                        >
                          {isRunningNow ? (
                            <RefreshCw size={16} className="animate-spin text-primary" aria-hidden="true" />
                          ) : (
                            <Play size={16} aria-hidden="true" />
                          )}
                        </button>
                        <Switch
                          checked={job.enabled}
                          disabled={busy}
                          aria-label={
                            job.enabled
                              ? t('automation.pauseJobAria', { name: job.name })
                              : t('automation.resumeJobAria', { name: job.name })
                          }
                          onCheckedChange={() => {
                            void actions.onTogglePauseJob(job);
                          }}
                        />
                      </div>
                    </div>

                    <div className="m-auto-card__meta">
                      <span className="rounded-inner bg-secondary px-2 py-1 font-code text-caption text-foreground">
                        {job.schedule || '—'}
                      </span>
                      <span className="text-caption text-secondary-foreground">
                        {formatScheduleHuman(job.schedule)}
                      </span>
                      {(() => {
                        const prof = profileById.get(job.profile.toLowerCase());
                        const label = prof?.displayName || job.profile;
                        const avatarHtml = renderBotAvatar(job.profile, label, prof?.avatar, 16, 'circle');
                        return (
                          <span className="flux-auto-profile-pill" data-testid="mobile-cron-profile-pill">
                            <span
                              className="flux-auto-avatar"
                              aria-hidden="true"
                              dangerouslySetInnerHTML={{ __html: avatarHtml }}
                            />
                            <span className="truncate">{label}</span>
                          </span>
                        );
                      })()}
                      {job.noAgent ? (
                        <span className="inline-flex items-center gap-1 rounded-inner bg-secondary px-2 py-1 text-micro text-secondary-foreground">
                          <Terminal size={10} aria-hidden="true" />
                          {t('automation.modeScriptOnly')}
                        </span>
                      ) : job.script || job.monitorScript ? (
                        <span className="inline-flex items-center gap-1 rounded-inner bg-secondary px-2 py-1 text-micro text-secondary-foreground">
                          <FileCode2 size={10} aria-hidden="true" />
                          {t('automation.modeScriptAgent')}
                        </span>
                      ) : null}
                    </div>

                    {job.promptPreview ? (
                      <p className="m-auto-card__desc">{job.promptPreview}</p>
                    ) : null}

                    <div className="m-auto-card__foot">
                      {job.status === 'error' ? (
                        <span className="inline-flex min-w-0 items-center gap-1 text-caption text-destructive">
                          <AlertCircle size={12} className="shrink-0" aria-hidden="true" />
                          <span className="truncate">{job.lastError || job.lastFireError || t('automation.statusError')}</span>
                        </span>
                      ) : (
                        <span className="text-caption text-muted-foreground">
                          {job.enabled && nextRel ? nextRel : t('automation.statusPaused')}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : filteredBlueprints.length === 0 ? (
          <div className="m-auto-empty">{t('automation.blueprintsEmpty')}</div>
        ) : (
          <div className="m-auto-list">
            {filteredBlueprints.map((bp) => {
              const bpText = resolveBlueprintText(bp);
              return (
                <div
                  key={bp.slug}
                  data-testid={`mobile-bp-card-${bp.slug}`}
                  className="m-auto-card"
                >
                  <div className="m-auto-card__head">
                    <div className="m-auto-card__title-wrap">
                      <span className="m-auto-card__title">{bpText.title}</span>
                    </div>
                    <span className="rounded-full bg-secondary px-2 py-1 text-micro text-secondary-foreground">
                      {bp.origin === 'gateway' ? t('automation.originGateway') : t('automation.originBuiltin')}
                    </span>
                  </div>
                  <p className="m-auto-card__desc">{bpText.description}</p>
                  <div className="m-auto-card__foot">
                    <span className="inline-flex items-center gap-1 font-code text-caption text-muted-foreground">
                      <Clock size={12} aria-hidden="true" />
                      {formatScheduleHuman(bp.defaultSchedule)}
                    </span>
                    <button
                      type="button"
                      className="m-auto-cta-btn"
                      data-testid={`mobile-bp-launch-${bp.slug}`}
                      onClick={() => onChangeOverlay({ kind: 'launch', blueprint: bp })}
                    >
                      {t('automation.useBlueprintBtn')}
                    </button>
                  </div>
                </div>
              );
            })}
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
