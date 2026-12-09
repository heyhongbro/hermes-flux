import * as React from 'react';
import { AlertCircle, Clock, FileCode2, Play, RefreshCw, Repeat, Send, Sparkles, Terminal } from 'lucide-react';
import type { CronJobItem, CronRunState } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Surface } from '../primitives/Surface.js';
import { Switch } from '../primitives/Switch.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { formatCompactTimestamp, formatRelativeFireLabel, formatScheduleHuman } from './scheduleLabels.js';
import type { AutomationProfileOption } from './types.js';

export interface CronJobCardProps {
  readonly job: CronJobItem;
  readonly profileOption?: AutomationProfileOption;
  readonly compact?: boolean;
  readonly selected?: boolean;
  readonly busy?: boolean;
  readonly runState?: CronRunState;
  readonly onSelect: (job: CronJobItem) => void;
  readonly onTogglePause: (job: CronJobItem) => void;
  readonly onRunNow: (job: CronJobItem) => void;
}

const STATUS_DOT_CLASS: Record<CronJobItem['status'], string> = {
  active: 'bg-success',
  paused: 'bg-muted-foreground',
  error: 'bg-destructive',
  completed: 'bg-primary',
};

const STATUS_LABEL_KEY = {
  active: 'automation.statusActive',
  paused: 'automation.statusPaused',
  error: 'automation.statusError',
  completed: 'automation.statusCompleted',
} as const;

export function CronJobCard({
  job,
  profileOption,
  compact = false,
  selected = false,
  busy = false,
  runState,
  onSelect,
  onTogglePause,
  onRunNow,
}: CronJobCardProps): React.ReactElement {
  const isRunningNow =
    runState?.phase === 'submitting' || runState?.phase === 'queued' || runState?.phase === 'running';
  const humanSchedule = formatScheduleHuman(job.schedule);
  const nextRel = formatRelativeFireLabel(job.nextRunAt);
  const lastTime = formatCompactTimestamp(job.lastRunAt);
  const hasError = job.status === 'error';
  const profileLabel = profileOption?.displayName || job.profile;
  const profileAvatarHtml = React.useMemo(
    () => renderBotAvatar(job.profile, profileLabel, profileOption?.avatar, 16, 'circle'),
    [job.profile, profileLabel, profileOption?.avatar],
  );
  const hasScript = Boolean(job.script || job.monitorScript);

  return (
    <Surface
      level="card"
      padding={compact ? 'normal' : 'loose'}
      bordered
      specular
      data-testid={`cron-job-card-${job.jobId}`}
      data-selected={selected ? 'true' : 'false'}
      className={cn(
        'group flex cursor-pointer flex-col transition-colors hover:bg-card-hover',
        compact ? 'gap-2' : 'gap-3',
        selected && 'border-primary-border bg-card-active',
      )}
      onClick={() => onSelect(job)}
    >
      {/* 顶行：状态点 + 名称 + Bot 归属 + 快捷执行与启停开关 */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn('size-2 shrink-0 rounded-full', STATUS_DOT_CLASS[job.status])}
              aria-label={t(STATUS_LABEL_KEY[job.status])}
            />
            <span className="truncate text-section font-semibold text-foreground">
              {job.name}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <span
              className="flux-auto-profile-pill"
              data-testid="cron-job-profile-pill"
              title={profileLabel}
            >
              <span
                className="flux-auto-avatar"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: profileAvatarHtml }}
              />
              <span className="truncate">{profileLabel}</span>
            </span>
            {job.noAgent ? (
              <Badge variant="outline" className="gap-1 text-micro text-secondary-foreground" data-testid="cron-mode-script-only">
                <Terminal size={10} aria-hidden="true" />
                {t('automation.modeScriptOnly')}
              </Badge>
            ) : hasScript ? (
              <Badge variant="outline" className="gap-1 text-micro text-secondary-foreground" data-testid="cron-mode-script-agent">
                <FileCode2 size={10} aria-hidden="true" />
                {t('automation.modeScriptAgent')}
              </Badge>
            ) : null}
            {job.skill ? (
              <Badge variant="outline" className="gap-1 text-micro text-secondary-foreground">
                <Sparkles size={10} aria-hidden="true" />
                {job.skill}
              </Badge>
            ) : null}
            {job.continuity ? (
              <Badge variant="outline" className="text-micro text-secondary-foreground">
                {t('automation.continuityBadge')}
              </Badge>
            ) : null}
          </div>
        </div>

        <div
          className="flex shrink-0 items-center gap-2"
          onClick={(e) => e.stopPropagation()}
        >
          <Tooltip content={t('automation.runNowBtn')} placement="top">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={busy || isRunningNow}
              data-testid={`cron-run-btn-${job.jobId}`}
              aria-label={`${t('automation.runNowBtn')} ${job.name}`}
              onClick={() => onRunNow(job)}
            >
              {isRunningNow ? (
                <RefreshCw size={13} className="animate-spin text-primary" aria-hidden="true" />
              ) : (
                <Play size={13} aria-hidden="true" />
              )}
            </Button>
          </Tooltip>

          <Switch
            checked={job.enabled}
            disabled={busy}
            data-testid={`cron-toggle-${job.jobId}`}
            aria-label={
              job.enabled
                ? t('automation.pauseJobAria', { name: job.name })
                : t('automation.resumeJobAria', { name: job.name })
            }
            onCheckedChange={() => onTogglePause(job)}
          />
        </div>
      </div>

      {/* 调度周期条 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-inner bg-secondary px-2 py-1 font-code text-caption text-foreground">
          <Clock size={11} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          {job.schedule || '—'}
        </span>
        <span className="text-aux text-secondary-foreground">{humanSchedule}</span>
      </div>

      {/* 指令摘要 */}
      {job.promptPreview ? (
        <p className="flux-auto-clamp-2 m-0 text-aux text-muted-foreground">
          {job.promptPreview}
        </p>
      ) : null}

      {/* 底部元信息：上次运行 / 错误提示 / 下次触发倒计时 */}
      <div className="flex flex-nowrap items-center justify-between gap-2 border-t border-border-subtle pt-2 text-caption">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          {hasError ? (
            <span className="inline-flex min-w-0 flex-1 items-center gap-1 text-destructive">
              <AlertCircle size={12} className="shrink-0" aria-hidden="true" />
              <span className="truncate">
                {job.lastError || job.lastFireError || job.lastDeliveryError || t('automation.statusError')}
              </span>
            </span>
          ) : (
            <span className="truncate text-muted-foreground">
              {job.lastRunAt ? `${t('automation.lastRunLabel')} ${lastTime}` : t('automation.neverRun')}
            </span>
          )}
          {job.deliver ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
              <Send size={10} aria-hidden="true" />
              {job.deliver}
            </span>
          ) : null}
          {job.repeat !== null ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
              <Repeat size={10} aria-hidden="true" />
              {t('automation.repeatLabel', { count: String(job.repeat) })}
            </span>
          ) : null}
        </div>

        <span className="shrink-0 font-code text-caption text-secondary-foreground">
          {job.enabled && nextRel ? nextRel : t(STATUS_LABEL_KEY[job.status])}
        </span>
      </div>
    </Surface>
  );
}
