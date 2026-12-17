import * as React from 'react';
import { AlertCircle, FileCode2, Play, RefreshCw, Terminal } from 'lucide-react';
import type { CronJobItem, CronRunState } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Button } from '../primitives/Button.js';
import { Switch } from '../primitives/Switch.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { formatRelativeFireLabel, formatScheduleHuman } from './scheduleLabels.js';
import type { AutomationProfileOption } from './types.js';

export interface CronJobCardProps {
  readonly job: CronJobItem;
  readonly profileOption?: AutomationProfileOption;
  readonly selected?: boolean;
  readonly busy?: boolean;
  readonly runState?: CronRunState;
  readonly density?: 'desktop' | 'mobile';
  readonly compact?: boolean;
  readonly onSelect: (job: CronJobItem) => void;
  readonly onTogglePause: (job: CronJobItem) => void;
  readonly onRunNow: (job: CronJobItem) => void;
}

/**
 * 定时任务单条行组件（Linear hairline 行式设计，桌面与移动端共用同一交互结构）。
 *
 * 【视觉契约】
 * - 桌面 idle 时 Run Now 随 hover/focus-within 渐显；一旦进入 `isRunningNow` 立即常驻防遮挡。
 * - 移动端 (`density="mobile"`) 所有操作保持常驻可见且满足 `>= 44px` 触控热区。
 * - 副标题优先展示故障诊断，无错误时展示人类可读频率、倒计时与归属 Bot 标签。
 */
export function CronJobCard({
  job,
  profileOption,
  selected = false,
  busy = false,
  runState,
  density = 'desktop',
  compact: _compact = false,
  onSelect,
  onTogglePause,
  onRunNow,
}: CronJobCardProps): React.ReactElement {
  const isMobile = density === 'mobile';
  const isRunningNow =
    runState?.phase === 'submitting' || runState?.phase === 'queued' || runState?.phase === 'running';

  const nextRel = formatRelativeFireLabel(job.nextRunAt);
  const humanSchedule = formatScheduleHuman(job.schedule);
  const profileLabel = profileOption?.displayName || job.profile;
  const profileAvatarHtml = React.useMemo(
    () => renderBotAvatar(job.profile, profileLabel, profileOption?.avatar, 16, 'circle'),
    [job.profile, profileLabel, profileOption?.avatar],
  );
  const diagnosticText = job.lastError || job.lastFireError || job.lastDeliveryError;
  const isErrorState = job.status === 'error' || Boolean(diagnosticText);
  const hasScript = Boolean(job.script || job.monitorScript);

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={isMobile ? `mobile-cron-card-${job.jobId}` : `cron-job-card-${job.jobId}`}
      data-selected={selected ? 'true' : 'false'}
      data-density={density}
      onClick={() => onSelect(job)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(job);
        }
      }}
      className={cn(
        'group box-border flex w-full cursor-pointer flex-col gap-1 border-b border-border-subtle text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
        isMobile ? 'min-h-14 px-4 py-3' : 'px-3 py-2',
        selected ? 'bg-card-active' : 'hover:bg-card-hover',
      )}
    >
      {/* 第一行：状态点 + 标题 + 模式徽记 + Run Now + Switch */}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={cn(
              'size-2 shrink-0 rounded-full',
              isErrorState ? 'bg-destructive' : job.enabled ? 'bg-success' : 'bg-muted-foreground',
            )}
            aria-hidden="true"
          />
          <span
            className={cn(
              'min-w-0 truncate font-medium text-foreground',
              isMobile ? 'text-section' : 'text-body',
            )}
          >
            {job.name}
          </span>
          {job.noAgent ? (
            <span
              data-testid="cron-mode-script-only"
              title={t('automation.modeScriptOnly')}
              className="inline-flex shrink-0 items-center gap-1 rounded-inner bg-secondary px-1 py-0 text-micro text-secondary-foreground"
            >
              <Terminal size={10} aria-hidden="true" />
              <span className="hidden sm:inline">{t('automation.modeScriptOnly')}</span>
            </span>
          ) : hasScript ? (
            <span
              data-testid="cron-mode-script-agent"
              title={t('automation.modeScriptAgent')}
              className="inline-flex shrink-0 items-center gap-1 rounded-inner bg-secondary px-1 py-0 text-micro text-secondary-foreground"
            >
              <FileCode2 size={10} aria-hidden="true" />
              <span className="hidden sm:inline">{t('automation.modeScriptAgent')}</span>
            </span>
          ) : null}
        </div>

        <div
          className={cn('flex shrink-0 items-center', isMobile ? 'gap-4' : 'gap-2')}
          onClick={(event) => event.stopPropagation()}
        >
          <Tooltip content={t('automation.runNowBtn')} placement="top">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              density={density}
              disabled={busy || isRunningNow}
              data-testid={`cron-run-btn-${job.jobId}`}
              aria-label={`${t('automation.runNowBtn')} ${job.name}`}
              onClick={() => onRunNow(job)}
              className={cn(
                !isMobile &&
                  !isRunningNow &&
                  'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100',
              )}
            >
              {isRunningNow ? (
                <RefreshCw size={isMobile ? 15 : 13} className="animate-spin text-primary" aria-hidden="true" />
              ) : (
                <Play size={isMobile ? 15 : 13} aria-hidden="true" />
              )}
            </Button>
          </Tooltip>

          <Switch
            density={density}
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

      {/* 第二行：故障优先 / 频率 + 倒计时 + Bot 标签 */}
      <div className="flex min-w-0 items-center justify-between gap-2 pl-4 text-caption">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isErrorState ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-destructive">
              <AlertCircle size={12} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{diagnosticText || t('automation.statusError')}</span>
            </span>
          ) : job.pausedReason ? (
            <span className="truncate text-muted-foreground">{job.pausedReason}</span>
          ) : (
            <>
              <span className="truncate font-code text-muted-foreground">{humanSchedule}</span>
              <span className="shrink-0 text-muted-foreground">·</span>
              <span className="truncate text-muted-foreground">
                {job.enabled && nextRel ? nextRel : t('automation.statusPaused')}
              </span>
            </>
          )}
        </div>

        <span
          className="inline-flex max-w-28 shrink-0 items-center gap-1 text-micro text-secondary-foreground"
          data-testid={isMobile ? 'mobile-cron-profile-pill' : 'cron-job-profile-pill'}
          title={profileLabel}
        >
          <span
            className="inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-full"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: profileAvatarHtml }}
          />
          <span className="truncate">{profileLabel}</span>
        </span>
      </div>
    </div>
  );
}
