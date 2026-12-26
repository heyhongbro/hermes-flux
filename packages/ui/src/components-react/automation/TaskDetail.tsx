import * as React from 'react';
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  Check,
  ChevronRight,
  Clock,
  Copy,
  History,
  Link,
  Mail,
  Monitor,
  Sun,
  Pencil,
  Play,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import {
  automationJobKey,
  previewCronTimes,
  cronOptions,
  type AutomationOption,
  type CronJobItem,
} from '@hermes-flux/core';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../primitives/Dialog.js';
import { Switch } from '../primitives/Switch.js';
import { formatCompactTimestamp, formatScheduleHuman } from './scheduleLabels.js';
import { useOptions } from './TaskPicker.js';
import {
  channels,
  destination,
  isRunning,
  owners,
  tr,
  visibleJobs,
  type Density,
  type Label,
} from './workspaceModel.js';
import type { AutomationDashboardSnapshot, AutomationDashboardActions } from './types.js';

type Props = {
  snapshot: AutomationDashboardSnapshot;
  actions: AutomationDashboardActions;
  job: CronJobItem;
  density: Density;
};

export function JobSwitch({ snapshot, actions, job, density }: Props) {
  return (
    <Switch
      density={density}
      aria-label={job.name}
      data-testid={'cron-toggle-' + job.jobId}
      checked={job.enabled}
      disabled={snapshot.pendingJobIds.includes(automationJobKey(job)) || !snapshot.gatewayConnected}
      onCheckedChange={() => void actions.onTogglePauseJob(job)}
    />
  );
}

export function RunButton({ snapshot, actions, job, density, inline }: Props & { inline?: boolean }) {
  const live = isRunning(snapshot, job);
  const Icon = live ? Square : Play;
  const label = tr(live ? 'stopRun' : 'runNow');
  return (
    <Button
      density={density}
      size={inline ? 'icon-xs' : density === 'mobile' ? 'sm' : 'action'}
      variant={inline ? 'ghost' : live ? 'outline' : 'default'}
      aria-label={label + ' ' + job.name}
      data-testid={inline ? 'cron-run-' + job.jobId : live ? 'cron-detail-cancel-run-btn' : 'cron-detail-run-btn'}
      disabled={
        !snapshot.gatewayConnected ||
        (snapshot.pendingJobIds.includes(automationJobKey(job)) &&
          snapshot.runStatesByJobId[automationJobKey(job)]?.phase !== 'running')
      }
      onClick={() => void (live ? actions.onCancelJobRun?.(job) : actions.onRunJobNow(job))}
    >
      <Icon size={14} />
      {!inline && label}
    </Button>
  );
}

function historyResult(run: AutomationOption) {
  const status = run.status;
  const result = (label: Label, tone = '', Icon = Clock) => ({ label: tr(label), tone, Icon });
  if (status === 'error' || status === 'failed' || status === 'timeout') return result('runFail', 'failed', X);
  if (status === 'incomplete') return result('runIncomplete', 'failed', X);
  if (status === 'blocked_config') return result('statusBlockedConfig', 'warn', AlertTriangle);
  if (status === 'missed') return result('runMissed', 'warn');
  if (status === 'cancelled' || status === 'canceled') return result('cancelled', '', Square);
  if (status === 'running') return result('statusRunning');
  if (status === 'queued' || status === 'claimed') return result('runQueued');
  if (status === 'delivery_failed' || run.delivery === 'delivery_failed' || run.delivery === 'failed')
    return result('statusDeliveryFailed', 'warn', AlertTriangle);
  if (run.description?.includes('[SILENT]') || run.delivery === 'skipped') return result('silent');
  if (status === 'completed' || status === 'success' || status === 'ok') return result('runOk', 'ok', Check);
  return result(status === 'ended' ? 'runEnded' : 'unknown');
}

export function TaskDetail({
  job: j,
  snapshot: s,
  actions: a,
  density,
  edit,
  remove,
  go,
}: Props & { edit: () => void; remove: () => void; go: (key: string) => void }) {
  const mobile = density === 'mobile';
  const size = mobile ? 'sm' : 'action';
  const [confirm, show] = React.useState(false);
  const [gateway, profile] = owners(s, j);
  const key = automationJobKey(j);
  const {
    items: runs,
    busy,
    error,
    retry,
  } = useOptions(a, 'runs', j.gatewayId ?? '', j.profile, j.jobId, s.runStatesByJobId[key]?.updatedAtMs);
  const destinations = channels(j.deliver || 'local');
  const { items: targets } = useOptions(
    a,
    destinations.some((id) => !['local', 'origin', 'bot-chat'].includes(id) && !id.includes(':'))
      ? 'delivery'
      : undefined,
    j.gatewayId ?? '',
    j.profile,
  );
  const o = j.options ?? cronOptions();
  const SymbolIcon = j.noAgent ? Terminal : j.icon === 'sun' ? Sun : j.icon === 'mail' ? Mail : CalendarClock;
  const icon = <SymbolIcon size={mobile ? 24 : 20} />;
  const notice = isRunning(s, j)
    ? tr('statusRunning')
    : j.lastDeliveryError || j.lastError || j.lastFireError || j.pausedReason;
  const copy = async (v: string) => a.onNotify(tr((await a.onCopyText(v)) ? 'copySuccess' : 'copyFail'));
  const card = mobile ? ' task-card' : '';
  const field = (label: Label, value: React.ReactNode, Icon?: typeof Bot) => (
    <div className="task-property">
      <dt>
        {Icon && <Icon size={16} />}
        {tr(label)}
      </dt>
      <dd>{value}</dd>
    </div>
  );
  const next =
    j.enabled && j.nextRunAt ? formatCompactTimestamp(j.nextRunAt) : tr(j.enabled ? 'noNext' : 'statusPaused');
  const future =
    j.nextRunAt && j.enabled
      ? [j.nextRunAt, ...previewCronTimes(j.schedule, Date.parse(j.nextRunAt), o.timezone, 2)]
      : [];
  const title = (
    <h2 className="task-title">
      {!mobile && <span className="task-symbol">{icon}</span>}
      {j.name}
    </h2>
  );
  const timing = (
    <>
      {field('scheduleLabel', formatScheduleHuman(j.schedule), CalendarClock)}
      {field('nextLabel', <span className={j.overdue ? 'task-warning' : ''}>{next}</span>, Clock)}
    </>
  );
  const routing = (
    <>
      {field(
        mobile ? 'channels' : 'sendLabel',
        destinations.map((id) => (
          <span className="task-dest" key={id}>
            {destination(id)}
            {targets.some((t) => t.id === id && t.missingHome) && (
              <small data-testid="automation-missing-home" role="status" className="task-warning">
                {' '}
                · {tr('homeUnset')}
              </small>
            )}
          </span>
        )),
        Send,
      )}
      {!!o.skills.length &&
        field(
          'skillNames',
          o.skills.map((id) => (
            <span className="task-skill" key={id}>
              {id}
            </span>
          )),
          Sparkles,
        )}
      {!!o.context_from.length &&
        field(
          'upstream',
          o.context_from.map((id) => {
            const parent = visibleJobs(s).find(
              (x) => x.jobId === id && x.gatewayId === j.gatewayId && x.profile === j.profile,
            );
            return parent && parent !== j ? (
              <Button
                density={density}
                variant="link"
                size={size}
                key={id}
                onClick={() => go(automationJobKey(parent))}
              >
                {parent.name}
                <ChevronRight size={12} />
              </Button>
            ) : (
              <code key={id}>{id}</code>
            );
          }),
          Link,
        )}
    </>
  );
  return (
    <div className="auto-scroll" data-testid={'cron-detail-panel-' + j.jobId}>
      <article className="task" data-scope={density}>
        <section className={'task-intro' + card}>
          {mobile ? (
            <div className="task-identity">
              <span className="task-symbol">{icon}</span>
              <div>
                {title}
                <dl className="task-owner">
                  <div>
                    <dt>
                      <Monitor size={14} />
                    </dt>
                    <dd>{gateway}</dd>
                  </div>
                  <div>
                    <dt>
                      <Bot size={14} />
                    </dt>
                    <dd>{profile}</dd>
                  </div>
                </dl>
              </div>
            </div>
          ) : (
            title
          )}
          {(j.promptFull || j.noAgent) && <p className="task-prompt">{j.promptFull || tr('scriptOnly')}</p>}
          {j.script && <code>{j.script}</code>}
          {notice && (
            <div
              role="status"
              className={'task-note ' + (isRunning(s, j) ? 'live' : j.status === 'error' ? 'error' : '')}
            >
              <AlertTriangle size={16} />
              <span>
                {!!j.failureStreak && tr('errorStreak', { n: j.failureStreak }) + ' · '}
                {notice}
              </span>
            </div>
          )}
          <div className="task-actions">
            <RunButton job={j} density={density} actions={a} snapshot={s} />
            <Button
              density={density}
              size={size}
              variant="outline"
              data-testid="cron-detail-edit-btn"
              disabled={!s.gatewayConnected}
              onClick={edit}
            >
              <Pencil size={mobile ? 12 : 14} />
              {tr('edit')}
            </Button>
            <Button
              density={density}
              size={size}
              variant="ghost"
              data-testid="cron-detail-copy-btn"
              aria-label={tr('copyCommand')}
              onClick={() => void copy('/cron ' + j.name)}
            >
              <Copy size={14} />
              <span>{tr('copyCommand')}</span>
            </Button>
          </div>
        </section>
        {mobile ? (
          <section className="task-card task-facts">
            <dl className="task-timing">{timing}</dl>
            {j.overdue && <div className="task-warning">{tr('checkScheduler')}</div>}
            <dl className="task-routing">{routing}</dl>
          </section>
        ) : (
          <dl className="task-facts">
            {timing}
            {field('gatewayLabel', gateway, Monitor)}
            {field('botLabel', profile, Bot)}
            {routing}
          </dl>
        )}
        <section className={'task-history' + card}>
          <h3>
            {mobile && <History size={16} />}
            {tr('secRuns')}
            <small>{tr('runCount', { n: runs.length })}</small>
          </h3>
          {error ? (
            <div role="alert">
              {error}
              <Button density={density} variant="link" onClick={retry}>
                {tr('reload')}
              </Button>
            </div>
          ) : (
            !runs.length && <p className="task-empty">{tr(busy ? 'loading' : 'noRuns')}</p>
          )}
          {runs.map((run) => {
            const { label: status, tone, Icon: RunIcon } = historyResult(run);
            const delivery =
              run.delivery === 'delivered' ? tr('sent') : run.delivery === 'unsent' ? tr('unsent') : undefined;
            return (
              <details key={run.id} className="run-row">
                <summary>
                  <span className="task-result">
                    <span className={'task-mark ' + tone}>
                      <RunIcon size={12} />
                    </span>
                    {status}
                  </span>
                  <time className="task-time">{formatCompactTimestamp(run.time)}</time>
                  <span className="task-duration">
                    {Number.isFinite(run.duration) ? ((run.duration ?? 0) / 1000).toFixed(1) + 's' : '—'}
                  </span>
                  <ChevronRight size={16} className="task-arrow" />
                </summary>
                <div className="task-report">
                  <strong>{run.name}</strong>
                  <p>{run.description}</p>
                  <span>
                    {status}
                    {delivery && ' · ' + delivery}
                  </span>
                  {run.sessionId && a.openRun && (
                    <Button
                      variant="link"
                      size={size}
                      density={density}
                      onClick={() => a.openRun?.(j, run.sessionId!)}
                    >
                      {tr('openInChat')}
                    </Button>
                  )}
                </div>
              </details>
            );
          })}
        </section>
        <details
          className={'task-config' + card}
          onToggle={(e) => {
            const node = e.currentTarget;
            if (node.open) node.scrollIntoView?.({ block: 'nearest' });
          }}
        >
          <summary data-testid="automation-more">
            <SlidersHorizontal size={16} />
            {tr('advancedDetails')}
            <ChevronRight size={16} className="task-arrow" />
          </summary>
          <div className="task-config-group">
            <h4>{tr('timingOptions')}</h4>
            <dl>
              {field('taskId', <code>{j.jobId}</code>)}
              {field('cronLabel', <code>{j.schedule}</code>)}
              {field('zoneLabel', o.timezone || tr('clockDefault'))}
              {j.externalScheduler && field('scheduler', tr('externalLabel'))}
              {!!future.length && field('nextThree', future.map((v) => formatCompactTimestamp(v)).join(' · '))}
              {field(
                'repeatLimit',
                j.repeat
                  ? (j.completedRuns ?? 0) + ' / ' + j.repeat
                  : tr('unlimitedRuns', { n: j.completedRuns ?? 0 }),
              )}
              {field('missed', tr(o.catch_up == null ? 'defaults' : o.catch_up ? 'catchOnce' : 'skipMissed'))}
              {o.grace_minutes != null && field('grace', tr('mins', { n: o.grace_minutes }))}
              {j.pausedReason && field('pausedReason', j.pausedReason)}
            </dl>
          </div>
          <div className="task-config-group">
            <h4>{tr('messageOptions')}</h4>
            <dl>
              {field('alertTo', o.failure_deliver ? destination(o.failure_deliver) : tr('useTargets'))}
              {field(
                'format',
                tr(o.wrap_response == null ? 'defaults' : o.wrap_response ? 'withHeader' : 'bodyOnly'),
              )}
            </dl>
          </div>
          <div className="task-config-group">
            <h4>{tr('runtimeOptions')}</h4>
            <dl>
              {j.script && field('interpreterLabel', o.interpreter || 'auto')}
              {o.monitor_script && field('monitorScript', o.monitor_script)}
              {o.monitor_url && field('monitorUrl', o.monitor_url)}
              {!j.noAgent &&
                field(
                  'runtimeModel',
                  [o.provider, o.model, o.pinned && tr('lockedModel')].filter(Boolean).join(' · ') ||
                    tr('defaults'),
                )}
              {o.base_url && field('baseUrlLabel', o.base_url)}
              {!j.noAgent && field('thinking', o.reasoning_effort || tr('defaults'))}
              {field('workdirLabel', o.workdir || tr('defaults'))}
              {field(
                'toolsets',
                o.enabled_toolsets == null ? tr('allTools') : o.enabled_toolsets.join(', ') || tr('noTools'),
              )}
              {field('continuityLabel', tr(j.continuity ? 'onLabel' : 'offLabel'))}
              {field('sessionLabel', tr(j.attachToSession ? 'onLabel' : 'offLabel'))}
            </dl>
          </div>
          <div className="task-tools">
            {j.promptFull && (
              <Button density={density} size={size} variant="outline" onClick={() => void copy(j.promptFull)}>
                {tr('copyPrompt')}
              </Button>
            )}
            <Button
              density={density}
              variant="ghost-destructive"
              size="action"
              data-testid="cron-detail-delete-btn"
              disabled={!s.gatewayConnected}
              onClick={() => show(true)}
            >
              {tr('deleteJob')}
            </Button>
          </div>
        </details>
      </article>
      <Dialog open={confirm} onOpenChange={show}>
        <DialogContent portal={false}>
          <DialogTitle>{tr('deleteTitle')}</DialogTitle>
          <DialogDescription>{tr('deleteHint', { name: j.name })}</DialogDescription>
          <div className="flex justify-end gap-2">
            <Button size="action" density={density} variant="outline" onClick={() => show(false)}>
              {tr('cancel')}
            </Button>
            <Button
              size="action"
              density={density}
              variant="destructive"
              disabled={s.pendingJobIds.includes(key)}
              data-testid="cron-confirm-delete-btn"
              onClick={async () => {
                if ((await a.onDeleteJob(j)).ok) remove();
              }}
            >
              {tr('confirmDelete')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
