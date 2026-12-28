import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Bot,
  CalendarClock,
  ChevronLeft,
  Maximize2,
  Minimize2,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Sun,
  Plug,
  Sparkles,
  Mail,
  X,
} from 'lucide-react';
import { automationJobKey, createInitialSlotValues, type CronJobItem } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Select } from '../primitives/Select.js';
import { Badge } from '../primitives/Badge.js';
import { Dialog, DialogContent, DialogTitle } from '../primitives/Dialog.js';
import { RightInspectorShell } from '../patterns/RightInspectorShell.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import { BotSelector } from '../patterns/BotSelector.js';
import type { MobileAutomationOverlayState, MobileAutomationScreenProps } from './MobileAutomationScreen.js';
import type { AutomationDashboardProps } from './AutomationDashboard.js';
import { scheduleTemplates } from './templates.js';
import { TaskEditor } from './TaskEditor.js';
import { JobSwitch, RunButton, TaskDetail } from './TaskDetail.js';
import { formatRelativeFireLabel, formatScheduleHuman, resolveBlueprintText } from './scheduleLabels.js';
import { compileBlueprint, isRunning, owners, profiles, tr, visibleJobs, type Density } from './workspaceModel.js';

type Props = AutomationDashboardProps & Partial<MobileAutomationScreenProps> & { mobile?: boolean };
type Page = MobileAutomationOverlayState;

function JobRow({
  snapshot: s,
  actions: a,
  job,
  density,
  open,
}: AutomationDashboardProps & { job: CronJobItem; density: Density; open: () => void }) {
  const [gateway, bot] = owners(s, job);
  const running = isRunning(s, job);
  const issue = job.lastDeliveryError || job.lastError || job.lastFireError;
  const props = { snapshot: s, actions: a, density, job };
  const status = running ? 'live' : !job.enabled ? 'paused' : issue ? 'error' : 'active';
  const scheduleSuffix = !job.enabled
    ? tr('statusPaused')
    : job.overdue
      ? tr('lateShort')
      : formatRelativeFireLabel(job.nextRunAt);
  const text =
    job.lastStatus === 'delivery_failed'
      ? 'statusDeliveryFailed'
      : job.lastStatus === 'blocked_config'
        ? 'statusBlockedConfig'
        : 'statusError';
  return (
    <article className="job-row" data-status={status} data-testid={'cron-job-card-' + job.jobId} onClick={open}>
      <div className="row-head">
        <button type="button" className="job-title" title={job.name}>
          <span />
          {job.name}
        </button>
        <div className="job-tools" onClick={(e) => e.stopPropagation()}>
          {(density === 'desktop' || running) && <RunButton {...props} inline />}
          <JobSwitch {...props} />
        </div>
      </div>
      <div className="row-time" title={issue ?? undefined}>
        {running ? (
          tr('statusRunning')
        ) : (
          <>
            {issue && <span>{tr(text)} · </span>}
            {formatScheduleHuman(job.schedule)}
            {!issue && scheduleSuffix ? ' · ' + scheduleSuffix : null}
          </>
        )}
      </div>
      <div className="job-owner" data-testid="automation-owner">
        <span>
          <Monitor size={14} />
          {gateway}
        </span>
        <span>
          <Bot size={14} />
          {bot}
        </span>
      </div>
    </article>
  );
}

export function AutomationWorkspace({
  snapshot: s,
  actions: a,
  mobile = false,
  overlay,
  onChangeOverlay,
  onOpenSettingsGateway,
}: Props) {
  const density = mobile ? 'mobile' : 'desktop';
  const [local, navigate] = React.useState<Page>(null);
  const [advanced, setAdvanced] = React.useState(false);
  const [searching, search] = React.useState(false);
  const filtering = overlay?.kind === 'filters';
  const sheet = (open: boolean) => onChangeOverlay?.(open ? { kind: 'filters' } : null);
  const [term, query] = React.useState('');
  const [filter, facet] = React.useState('all');
  const [tab, selectTab] = React.useState(s.activeTab);
  React.useEffect(() => selectTab(s.activeTab), [s.activeTab]);
  const active = a.onSelectTab ? s.activeTab : tab;
  const jobsTab = active === 'jobs';
  const page = mobile ? (filtering ? null : overlay) : local;
  function show(next: Page) {
    if (next?.kind !== 'launch') setAdvanced(false);
    if (mobile && onChangeOverlay) onChangeOverlay(next);
    else navigate(next);
  }
  const back = () => show(page?.picker ? { ...page, picker: undefined } : (page?.previous ?? null));
  const jobs = visibleJobs(s);
  const connected = s.gatewayConnected;
  const selected = page && 'jobKey' in page ? jobs.find((j) => automationJobKey(j) === page.jobKey) : undefined;
  const blueprints = s.blueprintsState.status === 'ready' ? s.blueprintsState.data : [];
  const builtin = scheduleTemplates();
  const catalog = [
    ...builtin,
    ...blueprints.filter((bp) => bp.origin === 'gateway' && !builtin.some((local) => local.slug === bp.slug)),
  ];
  const needle = term.trim().toLowerCase();
  const rows = jobs.filter(
    (j) =>
      (s.profileFilter === 'all' || j.profile === s.profileFilter) &&
      (filter === 'all' ||
        (filter === 'active'
          ? j.enabled && j.status !== 'error'
          : filter === 'paused'
            ? !j.enabled
            : j.status === 'error')) &&
      [j.name, j.jobId, j.schedule, j.promptFull, j.profile, ...owners(s, j), ...j.skills]
        .join(' ')
        .toLowerCase()
        .includes(needle),
  );
  const templates = catalog.filter(
    (bp) =>
      (filter === 'all' || filter === bp.group || (filter === 'plugin' && bp.origin === 'gateway')) &&
      [bp.slug, ...Object.values(resolveBlueprintText(bp)), ...(bp.tags ?? [])]
        .join(' ')
        .toLowerCase()
        .includes(needle),
  );
  const state = jobsTab ? s.jobsState : s.blueprintsState;
  const clear = () => {
    query('');
    facet('all');
    a.onSelectProfileFilter?.('all');
  };
  const changeTab = (v: typeof tab) => {
    clear();
    search(false);
    selectTab(v);
    a.onSelectTab?.(v);
  };
  const open = (jobKey: string) => show({ kind: 'detail', jobKey, previous: page });
  const tabs = (
    <FilterTabs
      density={density}
      variant={mobile ? 'pill' : 'underline'}
      value={active}
      onChange={changeTab}
      ariaLabel={tr('wbTitle')}
      align={mobile ? 'equal' : 'start'}
      trailing={
        mobile ? undefined : (
          <small>
            {jobs.filter((j) => j.enabled).length} {tr('kpiActive')}
          </small>
        )
      }
      options={[
        { id: 'jobs', label: tr('tabJobs'), ...(mobile ? {} : { count: jobs.length }) },
        { id: 'blueprints', label: tr('tabBlueprints'), ...(mobile ? {} : { count: catalog.length }) },
      ]}
    />
  );
  const placeholder = tr(jobsTab ? 'searchJobs' : 'searchBps');
  const input = (
    <Input
      type="search"
      density={density}
      value={term}
      placeholder={placeholder}
      aria-label={placeholder}
      data-testid="automation-search-input"
      onChange={(e) => query(e.target.value)}
    />
  );
  const filters = (
    <div className="auto-facets">
      <Select
        density={density}
        variant="ghost"
        size="sm"
        ariaLabel={tr('filtersBtn')}
        value={filter}
        onChange={facet}
        data-testid={jobsTab ? 'automation-status-filter' : 'automation-category-filter'}
        groups={[
          {
            label: '',
            options: jobsTab
              ? (['filterAll', 'filterActive', 'filterPaused', 'filterError'] as const).map((k) => ({
                  value: k.slice(6).toLowerCase(),
                  label: tr(k),
                }))
              : (['catAll', 'catDaily', 'catWeekly', 'catEmail', 'catGeneral', 'catPlugin'] as const).map((k) => ({
                  value: k.slice(3).toLowerCase(),
                  label: tr(k),
                })),
          },
        ]}
      />
      {jobsTab && (
        <BotSelector
          variant="select"
          triggerVariant="ghost"
          size="sm"
          align="end"
          density={density}
          selectTestId="automation-profile-filter"
          profiles={profiles(s)}
          value={s.profileFilter}
          includeAll
          allLabel={tr('allBots')}
          onChange={(v) => a.onSelectProfileFilter?.(v)}
        />
      )}
    </div>
  );
  const tools = (
    <>
      <Button
        density={density}
        variant="ghost"
        size={mobile ? 'icon' : 'icon-xs'}
        aria-label={tr('refresh')}
        data-testid="automation-refresh-btn"
        onClick={a.onRefresh}
      >
        <RefreshCw size={mobile ? 17 : 15} />
      </Button>
      <Button
        density={density}
        variant={mobile ? 'ghost' : 'outline'}
        disabled={!connected}
        size={mobile ? 'icon' : 'xs'}
        aria-label={tr('newJob')}
        data-testid={mobile ? 'mobile-automation-create-trigger' : 'automation-create-trigger'}
        onClick={() => show({ kind: 'create' })}
      >
        <Plus size={mobile ? 19 : 15} />
        {!mobile && tr('newLabel')}
      </Button>
      {!mobile && (
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={a.onToggleFullscreen}
          aria-label={t(s.isFullscreen ? 'automation.exitFullscreen' : 'automation.expandFullscreen')}
          data-testid="automation-fullscreen-btn"
        >
          {s.isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </Button>
      )}
    </>
  );
  const stale = jobs.some((j) => j.overdue || (!j.externalScheduler && (j.heartbeatAge ?? 0) > 180));
  const banner = !connected ? (
    <div className="auto-warning">
      {tr('labelOffline')}
      <Button
        density={density}
        variant="outline"
        size="sm"
        onClick={onOpenSettingsGateway ?? a.onOpenGatewaySettings}
      >
        {tr('connectAgain')}
      </Button>
    </div>
  ) : state.status === 'error' ? (
    <div role="alert">
      {state.message}
      <Button density={density} variant="link" onClick={a.onRefresh}>
        {tr('reload')}
      </Button>
    </div>
  ) : state.status === 'ready' && state.warning ? (
    <div role="alert">{state.warning}</div>
  ) : stale || s.gatewayRunning === false ? (
    <div className="auto-warning">{tr('stale')}</div>
  ) : null;
  const filtered = filter !== 'all' || term || (jobsTab && s.profileFilter !== 'all');
  const list = (
    <div className="auto-list">
      {mobile && filtered && (
        <Button variant="outline" size="sm" density="mobile" onClick={clear}>
          {term || tr('resetSearch')}
          <X size={12} />
        </Button>
      )}
      {state.status === 'loading' ? (
        <p role="status">{tr('loading')}</p>
      ) : !(jobsTab ? rows : templates).length ? (
        <EmptyState
          title={tr(filtered ? 'noMatches' : 'emptyTitle')}
          description={tr('emptyDesc')}
          actions={
            <Button
              density={density}
              variant="outline"
              size="sm"
              onClick={() => (filtered ? clear() : changeTab('blueprints'))}
            >
              {tr(filtered ? 'resetSearch' : 'browseBps')}
            </Button>
          }
        />
      ) : jobsTab ? (
        rows.map((j) => (
          <JobRow
            key={automationJobKey(j)}
            snapshot={s}
            actions={a}
            density={density}
            job={j}
            open={() => open(automationJobKey(j))}
          />
        ))
      ) : (
        templates.map((bp) => {
          const { title, description } = resolveBlueprintText(bp);
          const launch = () => show({ kind: 'launch', blueprint: bp });
          const Icon =
            bp.origin === 'gateway'
              ? Plug
              : bp.group === 'daily'
                ? Sun
                : bp.group === 'weekly'
                  ? CalendarClock
                  : bp.group === 'email'
                    ? Mail
                    : Sparkles;
          const sample = compileBlueprint(bp, createInitialSlotValues(bp.slots));
          return (
            <article
              onClick={mobile ? launch : undefined}
              key={JSON.stringify([bp.gatewayId, bp.availableProfiles, bp.origin, bp.slug])}
              className="job-row blueprint"
              data-testid={'blueprint-card-' + bp.slug}
            >
              <div className="row-head">
                <span className="task-symbol">
                  <Icon size={16} />
                </span>
                <strong>{title}</strong>
                {bp.origin === 'gateway' && (
                  <Badge variant="info" size="status">
                    {bp.plugin || tr('bpOriginPlugin')}
                  </Badge>
                )}
                <Button
                  variant="outline"
                  density={density}
                  size={mobile ? 'sm' : 'xs'}
                  disabled={!connected}
                  data-testid={'blueprint-launch-btn-' + bp.slug}
                  onClick={(e) => {
                    e.stopPropagation();
                    launch();
                  }}
                >
                  {tr('bpUseShort')}
                </Button>
              </div>
              <p>{description}</p>
              {mobile && <small>{formatScheduleHuman(sample.schedule)}</small>}
            </article>
          );
        })
      )}
    </div>
  );
  const title =
    page?.kind === 'launch' && !advanced
      ? resolveBlueprintText(page.blueprint).title
      : tr(page?.kind === 'edit' ? 'editTitle' : page?.kind === 'detail' ? 'taskDetails' : 'createTitle');
  const frame = page && (
    <>
      <header className="auto-bar" hidden={!mobile && !!page.picker}>
        {(mobile || !!page.previous) && (
          <Button variant="ghost" density={density} size="icon" aria-label={tr('back')} onClick={back}>
            <ArrowLeft size={18} />
          </Button>
        )}
        {mobile ? <h2>{title}</h2> : <DialogTitle>{title}</DialogTitle>}
        {page.kind === 'detail' && selected && (
          <div className="auto-enabled">
            {tr(selected.enabled ? 'enabled' : 'statusPaused')}
            <JobSwitch snapshot={s} job={selected} actions={a} density={density} />
          </div>
        )}
        {!mobile && (
          <Button variant="ghost" size="icon" aria-label={tr('closeWindow')} onClick={() => show(null)}>
            <X size={16} />
          </Button>
        )}
      </header>
      {'jobKey' in page && !selected ? (
        <EmptyState title={tr('unavailable')} />
      ) : page.kind === 'detail' && selected ? (
        <TaskDetail
          key={automationJobKey(selected)}
          snapshot={s}
          actions={a}
          job={selected}
          density={density}
          go={open}
          remove={() => show(null)}
          edit={() => show({ kind: 'edit', jobKey: automationJobKey(selected), previous: page })}
        />
      ) : (
        <TaskEditor
          onAdvanced={() => setAdvanced(true)}
          snapshot={s}
          actions={a}
          job={selected}
          density={density}
          blueprint={page.kind === 'launch' ? page.blueprint : undefined}
          back={back}
          picker={page.picker}
          setPicker={(picker) => show({ ...page, picker })}
          saved={(key) => show(key ? { kind: 'detail', jobKey: key, previous: page.previous?.previous } : null)}
        />
      )}
    </>
  );
  if (!mobile)
    return (
      <>
        <RightInspectorShell
          mode={s.isFullscreen ? 'fullscreen' : 'docked'}
          bordered={!s.isFullscreen}
          data-testid="automation-dashboard"
          className="auto-ds"
          title={tr('wbTitle')}
          leadingIcon={<CalendarClock size={14} />}
          ariaLabel={tr('wbTitle')}
          actions={tools}
          utilityBar={tabs}
          bodyClassName="flex flex-col"
        >
          {banner}
          <div className="auto-toolbar">
            {input}
            {filters}
          </div>
          {list}
        </RightInspectorShell>
        {page && (
          <Dialog
            open
            onOpenChange={(v) => {
              if (!v) show(null);
            }}
          >
            <DialogContent
              portal={false}
              className="auto-ds auto-modal"
              surface="card"
              aria-describedby={undefined}
              onEscapeKeyDown={(e) => {
                if (page.picker || page.previous) {
                  e.preventDefault();
                  back();
                }
              }}
            >
              {frame}
            </DialogContent>
          </Dialog>
        )}
      </>
    );
  // The mobile swipe track is three viewports wide. Keep both sheets and pages in the shell portal.
  const layer = filtering ? (
    <Dialog open onOpenChange={sheet}>
      <DialogContent
        portal={false}
        mobileSheet
        className="auto-ds auto-filter-sheet"
        aria-describedby={undefined}
      >
        <DialogTitle>{tr('filtersBtn')}</DialogTitle>
        {filters}
        <footer className="auto-footer">
          <Button density="mobile" size="action" variant="outline" onClick={clear}>
            {tr('resetBtn')}
          </Button>
          <Button density="mobile" size="action" onClick={() => sheet(false)}>
            {tr('done')}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  ) : page && (
    <div
      className="m-bot-subpage m-no-swipe auto-ds auto-phone auto-overlay"
      data-open="true"
      data-flux-island=""
      data-testid="mobile-automation-overlay"
    >
      {frame}
    </div>
  );
  return (
    <div className="m-auto-root auto-ds auto-phone" data-flux-island="" data-testid="mobile-automation-screen">
      <header className="auto-bar" data-searching={searching ? 'true' : 'false'}>
        {searching ? (
          <div className="auto-bar-search">
            <div className="auto-search-box">
              <Search size={15} aria-hidden="true" />
              <Input
                type="search"
                variant="ghost"
                size="sm"
                value={term}
                placeholder={placeholder}
                aria-label={placeholder}
                autoFocus
                data-testid="automation-search-input"
                onChange={(e) => query(e.target.value)}
                className="h-9 min-w-0 flex-1 px-0 text-aux"
              />
            </div>
            <Button
              density="mobile"
              size="sm"
              variant="ghost"
              data-testid="mobile-automation-search-done"
              onClick={() => search(false)}
            >
              {tr('done')}
            </Button>
          </div>
        ) : (
          <>
            <Button
              density="mobile"
              size="icon"
              variant="ghost"
              aria-label={tr('back')}
              data-testid="mobile-automation-back-btn"
              onClick={a.onClose}
            >
              <ChevronLeft size={20} strokeWidth={2} />
            </Button>
            <div className="auto-bar-tabs">{tabs}</div>
            <div className="auto-bar-actions">
              <Button
                density="mobile"
                size="icon"
                variant="ghost"
                className="auto-search-btn rounded-full"
                aria-label={tr('searchBtn')}
                data-testid="mobile-automation-search-btn"
                data-active={term ? 'true' : 'false'}
                onClick={() => search(true)}
              >
                <Search size={18} />
              </Button>
              <Button
                density="mobile"
                variant="default"
                disabled={!connected}
                size="icon"
                className="auto-create-btn rounded-full"
                aria-label={tr('newJob')}
                data-testid="mobile-automation-create-trigger"
                onClick={() => show({ kind: 'create' })}
              >
                <Plus size={17} strokeWidth={2.25} />
              </Button>
            </div>
          </>
        )}
      </header>
      {banner}
      {list}
      {layer && typeof document !== 'undefined'
        ? createPortal(layer, document.querySelector('.m-shell') ?? document.body)
        : layer}
    </div>
  );
}
