import * as React from 'react';
import {
  AlertCircle,
  Clock,
  Copy,
  FileCode2,
  Pause,
  Play,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  computeNextCronRuns,
  type CronJobItem,
  type CronRunState,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../primitives/Dialog.js';
import { Surface } from '../primitives/Surface.js';
import { formatCompactTimestamp, formatScheduleHuman } from './scheduleLabels.js';
import type { AutomationMutationResult, AutomationProfileOption } from './types.js';

export interface CronJobDetailPanelProps {
  readonly job: CronJobItem;
  readonly profileOption?: AutomationProfileOption;
  readonly busy?: boolean;
  readonly runState?: CronRunState;
  readonly variant?: 'desktop' | 'mobile' | 'docked';
  readonly onClose: () => void;
  readonly onTogglePause: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onDelete: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onRunNow: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onCancelRun?: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onCopyText: (text: string) => Promise<boolean>;
  readonly onNotify: (message: string) => void;
}

export function CronJobDetailPanel({
  job,
  profileOption,
  busy = false,
  runState,
  variant = 'desktop',
  onClose,
  onTogglePause,
  onDelete,
  onRunNow,
  onCancelRun,
  onCopyText,
  onNotify,
}: CronJobDetailPanelProps): React.ReactElement {
  const profileLabel = profileOption?.displayName || job.profile;
  const profileAvatarHtml = React.useMemo(
    () => renderBotAvatar(job.profile, profileLabel, profileOption?.avatar, 16, 'circle'),
    [job.profile, profileLabel, profileOption?.avatar],
  );
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  React.useEffect(() => {
    setConfirmOpen(false);
    setDeleting(false);
  }, [job.jobId]);

  const upcomingRuns = React.useMemo(
    () => computeNextCronRuns(job.schedule, Date.now(), 3),
    [job.schedule],
  );
  const humanSchedule = formatScheduleHuman(job.schedule);
  const isRunningNow =
    runState?.phase === 'submitting' || runState?.phase === 'queued' || runState?.phase === 'running';
  const diagnosticText = job.lastError || job.lastFireError || job.lastDeliveryError;

  const handleCopyCommand = async (): Promise<void> => {
    const cmd = `/cron ${job.name}`;
    const copied = await onCopyText(cmd);
    if (copied) {
      onNotify(t('automation.copiedCronCmd'));
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    setDeleting(true);
    try {
      const res = await onDelete(job);
      if (res.ok) {
        setConfirmOpen(false);
        onClose();
      } else if (res.message) {
        onNotify(res.message);
      }
    } finally {
      setDeleting(false);
    }
  };

  const runBannerLabel = runState
    ? runState.phase === 'submitting'
      ? t('automation.submittingLabel')
      : runState.phase === 'queued'
        ? t('automation.queuedLabel')
        : runState.phase === 'running'
          ? t('automation.runningLabel')
          : runState.phase === 'completed'
            ? t('automation.runCompletedLabel')
            : runState.phase === 'cancelled'
              ? t('automation.runCancelledLabel')
              : runState.message || t('automation.runFailedLabel')
    : null;

  return (
    <div
      data-testid={`cron-detail-panel-${job.jobId}`}
      className={cn(
        'flex flex-col gap-4',
        variant === 'desktop'
          ? 'h-full w-96 shrink-0 overflow-y-auto border-l border-border-subtle bg-panel p-4 scrollbar-thin'
          : 'w-full pb-6',
      )}
    >
      {/* 头部标题与关闭 */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-micro uppercase tracking-wide text-muted-foreground">
            {t('automation.detailTitle')}
          </span>
          <h3 className="m-0 break-words text-title font-semibold text-foreground">
            {job.name}
          </h3>
          <div className="flex flex-wrap items-center gap-1">
            <Badge variant={job.status === 'error' ? 'destructive' : job.enabled ? 'default' : 'secondary'}>
              {job.status === 'error'
                ? t('automation.statusError')
                : job.enabled
                  ? t('automation.statusActive')
                  : t('automation.statusPaused')}
            </Badge>
            <span className="flux-auto-profile-pill" title={profileLabel}>
              <span
                className="flux-auto-avatar"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: profileAvatarHtml }}
              />
              <span className="truncate">{profileLabel}</span>
            </span>
            {job.noAgent ? (
              <Badge variant="outline" className="gap-1 text-micro text-secondary-foreground">
                <Terminal size={10} aria-hidden="true" />
                {t('automation.modeScriptOnly')}
              </Badge>
            ) : job.script || job.monitorScript ? (
              <Badge variant="outline" className="gap-1 text-micro text-secondary-foreground">
                <FileCode2 size={10} aria-hidden="true" />
                {t('automation.modeScriptAgent')}
              </Badge>
            ) : null}
          </div>
        </div>
        {variant === 'desktop' ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('automation.detailCloseAria')}
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {/* 手动执行状态条 */}
      {runState && runBannerLabel ? (
        <Surface level="card" padding="normal" bordered className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {isRunningNow ? (
              <RefreshCw size={13} className="shrink-0 animate-spin text-primary" aria-hidden="true" />
            ) : null}
            <span className="truncate text-aux text-foreground">{runBannerLabel}</span>
          </div>
          {isRunningNow && onCancelRun && runState.sessionId && runState.admissionId ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                void onCancelRun(job);
              }}
            >
              {t('automation.cancelRunBtn')}
            </Button>
          ) : null}
        </Surface>
      ) : null}

      {/* 主操作按钮行 */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size={variant === 'mobile' ? 'default' : 'sm'}
          disabled={busy || isRunningNow}
          data-testid="cron-detail-run-btn"
          onClick={() => {
            void onRunNow(job);
          }}
        >
          <Play size={13} aria-hidden="true" />
          {t('automation.runNowBtn')}
        </Button>

        <Button
          type="button"
          variant="secondary"
          size={variant === 'mobile' ? 'default' : 'sm'}
          disabled={busy}
          data-testid="cron-detail-toggle-btn"
          onClick={() => {
            void onTogglePause(job);
          }}
        >
          {job.enabled ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
          {job.enabled ? t('automation.pauseBtn') : t('automation.resumeBtn')}
        </Button>

        <Button
          type="button"
          variant="outline"
          size={variant === 'mobile' ? 'default' : 'sm'}
          onClick={() => {
            void handleCopyCommand();
          }}
        >
          <Copy size={13} aria-hidden="true" />
          {t('automation.copyCronCmdBtn')}
        </Button>

        <Button
          type="button"
          variant="destructive"
          size={variant === 'mobile' ? 'default' : 'sm'}
          disabled={busy}
          data-testid="cron-detail-delete-btn"
          onClick={() => setConfirmOpen(true)}
        >
          <Trash2 size={13} aria-hidden="true" />
          {t('automation.deleteBtn')}
        </Button>
      </div>

      {/* 故障诊断信息 */}
      {diagnosticText || job.pausedReason ? (
        <Surface level="card" padding="normal" bordered className="flex flex-col gap-1 border-border-strong">
          <div className="flex items-center gap-2 text-aux font-medium text-destructive">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{t('automation.detailErrorTitle')}</span>
          </div>
          {diagnosticText ? (
            <p className="m-0 break-words font-code text-caption text-foreground">{diagnosticText}</p>
          ) : null}
          {job.pausedReason ? (
            <p className="m-0 text-caption text-muted-foreground">
              {t('automation.detailPausedReason', { reason: job.pausedReason })}
            </p>
          ) : null}
        </Surface>
      ) : null}

      {/* 调度频率与未来触发时间 */}
      <Surface level="card" padding="normal" bordered className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-aux font-semibold text-foreground">{t('automation.detailScheduleTitle')}</span>
          <span className="font-code text-caption text-muted-foreground">{job.schedule || '—'}</span>
        </div>
        <span className="text-aux text-secondary-foreground">{humanSchedule}</span>
        {upcomingRuns.length > 0 ? (
          <div className="flex flex-col gap-1 border-t border-border-subtle pt-2">
            {upcomingRuns.map((ts, idx) => (
              <div key={`${ts}-${idx}`} className="flex items-center justify-between text-caption text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <Clock size={11} aria-hidden="true" />
                  #{idx + 1}
                </span>
                <span className="font-code text-foreground">{formatCompactTimestamp(ts)}</span>
              </div>
            ))}
          </div>
        ) : (
          <span className="text-caption text-muted-foreground">{t('automation.detailUpcomingEmpty')}</span>
        )}
      </Surface>

      {/* 完整执行指令 */}
      <div className="flex flex-col gap-2">
        <span className="text-aux font-semibold text-foreground">{t('automation.detailPromptTitle')}</span>
        <div className="rounded-card border border-border-subtle bg-code p-3 font-code text-aux leading-relaxed text-foreground whitespace-pre-wrap break-words">
          {job.promptFull || job.promptPreview || '—'}
        </div>
      </div>

      {/* 元数据表 */}
      <Surface level="card" padding="normal" bordered className="grid grid-cols-2 gap-3 text-caption">
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">{t('automation.detailMetaProfile')}</span>
          <span className="inline-flex items-center gap-2 truncate font-medium text-foreground">
            <span
              className="flux-auto-avatar"
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: profileAvatarHtml }}
            />
            <span className="truncate">{profileLabel}</span>
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">{t('automation.detailMetaModel')}</span>
          <span className="truncate font-code text-foreground">{job.model || t('automation.detailMetaDefault')}</span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">{t('automation.detailMetaDeliver')}</span>
          <span className="truncate font-code text-foreground">{job.deliver || '—'}</span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">{t('automation.detailMetaRepeat')}</span>
          <span className="font-code text-foreground">
            {job.repeat !== null ? String(job.repeat) : t('automation.detailMetaUnlimited')}
          </span>
        </div>
        <div className="col-span-2 flex flex-col gap-1">
          <span className="text-muted-foreground">{t('automation.detailMetaContinuity')}</span>
          <span className="text-foreground">
            {job.continuity ? t('automation.detailContinuityOn') : t('automation.detailContinuityOff')}
          </span>
        </div>
        {job.workdir ? (
          <div className="col-span-2 flex flex-col gap-1">
            <span className="text-muted-foreground">{t('automation.detailMetaWorkdir')}</span>
            <span className="break-all font-code text-foreground">{job.workdir}</span>
          </div>
        ) : null}
        {job.script || job.monitorScript ? (
          <div className="col-span-2 flex flex-col gap-1">
            <span className="text-muted-foreground">{t('automation.scriptLabel')}</span>
            <span className="break-all font-code text-foreground">{job.script || job.monitorScript}</span>
          </div>
        ) : null}
      </Surface>

      {/* 删除二次确认对话框 */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent portal={false} className="max-w-md">
          <DialogTitle className="text-section font-semibold text-foreground">
            {t('automation.deleteConfirmTitle')}
          </DialogTitle>
          <DialogDescription className="text-aux text-muted-foreground">
            {t('automation.deleteConfirmBody', { name: job.name })}
          </DialogDescription>
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" size="sm" disabled={deleting} onClick={() => setConfirmOpen(false)}>
              {t('automation.cancelBtn')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleting}
              data-testid="cron-confirm-delete-btn"
              onClick={() => {
                void handleConfirmDelete();
              }}
            >
              {t('automation.confirmDeleteBtn')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
