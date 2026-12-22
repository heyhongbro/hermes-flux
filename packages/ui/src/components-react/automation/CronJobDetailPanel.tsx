import * as React from 'react';
import {
  AlertCircle,
  Clock,
  Copy,
  FileCode2,
  Pencil,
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
import { ModalShell } from '../patterns/ModalShell.js';
import { Switch } from '../primitives/Switch.js';
import { formatCompactTimestamp, formatScheduleHuman } from './scheduleLabels.js';
import type { AutomationMutationResult, AutomationProfileOption } from './types.js';

export interface CronJobDetailPanelProps {
  readonly job: CronJobItem;
  readonly profileOption?: AutomationProfileOption;
  readonly busy?: boolean;
  readonly runState?: CronRunState;
  readonly variant?: 'desktop' | 'mobile' | 'docked';
  readonly onClose: () => void;
  readonly onEdit?: (job: CronJobItem) => void;
  readonly onTogglePause: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onDelete: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onRunNow: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onCancelRun?: (job: CronJobItem) => Promise<AutomationMutationResult>;
  readonly onCopyText: (text: string) => Promise<boolean>;
  readonly onNotify: (message: string) => void;
}

/**
 * 定时任务详情检查器（Linear key-value 属性表 + 提示词块 + 底栏操作）。
 */
export function CronJobDetailPanel({
  job,
  profileOption,
  busy = false,
  runState,
  variant = 'desktop',
  onClose,
  onEdit,
  onTogglePause,
  onDelete,
  onRunNow,
  onCancelRun,
  onCopyText,
  onNotify,
}: CronJobDetailPanelProps): React.ReactElement {
  const isMobile = variant === 'mobile';
  const density = isMobile ? 'mobile' : 'desktop';
  const toolSize = isMobile ? 'toolbar' : 'xs';
  const toolIconSize = isMobile ? 14 : 13;
  const sectionPadX = isMobile ? 'px-0' : variant === 'docked' ? 'px-3' : 'px-4';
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
  const isScriptJob = Boolean(job.noAgent || job.script || job.monitorScript);

  const handleEditClick = (): void => {
    if (isScriptJob) {
      onNotify(t('automation.editScriptUnsupported'));
      return;
    }
    onEdit?.(job);
  };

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
        'box-border flex min-w-0 max-w-full flex-col overflow-x-hidden',
        variant === 'desktop'
          ? 'h-full w-96 shrink-0 gap-4 overflow-y-auto border-l border-border-subtle bg-panel py-4 scrollbar-thin'
          : variant === 'docked'
            ? 'w-full gap-4 py-3'
            : 'w-full gap-5 pb-6',
      )}
    >
      {/* 头部标题、状态徽记与内联启用开关 */}
      <div className={cn('flex items-start justify-between gap-3', sectionPadX)}>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {variant === 'desktop' ? (
            <div className="flex flex-col gap-0">
              <span className="text-micro uppercase tracking-wide text-muted-foreground">
                {t('automation.detailTitle')}
              </span>
              <h3 className="m-0 break-words text-section font-semibold text-foreground">
                {job.name}
              </h3>
            </div>
          ) : variant === 'mobile' ? (
            <h3 className="m-0 break-words text-title font-semibold text-foreground">
              {job.name}
            </h3>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={job.status === 'error' ? 'destructive' : job.enabled ? 'default' : 'secondary'}>
              {job.status === 'error'
                ? t('automation.statusError')
                : job.enabled
                  ? t('automation.statusActive')
                  : t('automation.statusPaused')}
            </Badge>
            <span className="inline-flex max-w-full items-center gap-1 rounded-inner border border-border-subtle bg-secondary px-2 py-0 text-caption text-secondary-foreground" title={profileLabel}>
              <span
                className="inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-full"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: profileAvatarHtml }}
              />
              <span className="truncate">{profileLabel}</span>
            </span>
            {job.noAgent ? (
              <Badge variant="outline" className="gap-1">
                <Terminal size={10} aria-hidden="true" />
                {t('automation.modeScriptOnly')}
              </Badge>
            ) : job.script || job.monitorScript ? (
              <Badge variant="outline" className="gap-1">
                <FileCode2 size={10} aria-hidden="true" />
                {t('automation.modeScriptAgent')}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Switch
            checked={job.enabled}
            disabled={busy}
            density="desktop"
            data-testid="cron-detail-toggle-btn"
            aria-label={t('automation.scheduleToggleAria')}
            onCheckedChange={() => {
              void onTogglePause(job);
            }}
          />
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
      </div>

      {/* 手动执行状态条 */}
      {runState && runBannerLabel ? (
        <div className={sectionPadX}>
          <div className="flex items-center justify-between gap-2 rounded-panel border border-border-subtle bg-card px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              {isRunningNow ? (
                <RefreshCw size={13} className="shrink-0 animate-spin text-primary" aria-hidden="true" />
              ) : null}
              <span className="truncate text-aux text-foreground">{runBannerLabel}</span>
            </div>
            {isRunningNow && onCancelRun && (runState.sessionId || runState.admissionId) ? (
              <Button
                type="button"
                variant="outline"
                size={toolSize}
                density={density}
                data-testid="cron-detail-cancel-run-btn"
                onClick={() => {
                  void onCancelRun(job);
                }}
              >
                {t('automation.cancelRunBtn')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 手机工具换行时为上下两行的触控区留出间距 */}
      <div className={cn('flex flex-wrap items-center gap-2', isMobile && 'gap-y-4', sectionPadX)}>
        <Button
          type="button"
          size={toolSize}
          density={density}
          disabled={busy || isRunningNow}
          data-testid="cron-detail-run-btn"
          onClick={() => {
            void onRunNow(job);
          }}
        >
          <Play size={toolIconSize} aria-hidden="true" />
          {t('automation.runNowBtn')}
        </Button>

        <Button
          type="button"
          variant={isMobile ? 'outline' : 'secondary'}
          size={toolSize}
          density={density}
          disabled={busy || !onEdit}
          data-testid="cron-detail-edit-btn"
          onClick={handleEditClick}
        >
          <Pencil size={isMobile ? 12 : toolIconSize} aria-hidden="true" />
          {t('automation.editBtn')}
        </Button>

        <Button
          type="button"
          variant="ghost"
          size={toolSize}
          density={density}
          data-testid="cron-detail-copy-btn"
          aria-label={t('automation.copyCronCmdBtn')}
          onClick={() => {
            void handleCopyCommand();
          }}
        >
          <Copy size={toolIconSize} aria-hidden="true" />
          {isMobile ? t('automation.copyShortBtn') : t('automation.copyCronCmdBtn')}
        </Button>
      </div>

      {/* 故障诊断卡片 */}
      {diagnosticText || job.pausedReason ? (
        <div className={sectionPadX}>
          <div className="flex min-w-0 flex-col gap-2 rounded-panel border border-border-strong bg-card p-4">
            <div className="flex items-center gap-2 text-aux font-medium text-destructive">
              <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('automation.detailErrorTitle')}</span>
            </div>
            {diagnosticText ? (
              <p className="m-0 whitespace-pre-wrap break-all font-code text-caption leading-relaxed text-foreground">
                {diagnosticText}
              </p>
            ) : null}
            {job.pausedReason ? (
              <p className="m-0 break-words text-caption text-muted-foreground">
                {t('automation.detailPausedReason', { reason: job.pausedReason })}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 分组卡片 1：调度计划与未来触发 */}
      <div className={cn('flex flex-col gap-2', sectionPadX)}>
        <span className="text-caption font-medium text-muted-foreground">
          {t('automation.detailScheduleTitle')}
        </span>
        <div className="flex min-w-0 flex-col gap-3 rounded-panel border border-border-subtle bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-semibold text-foreground">{humanSchedule}</span>
            <span className="rounded-inner bg-secondary px-2 py-1 font-code text-caption text-muted-foreground">
              {job.schedule || '—'}
            </span>
          </div>
          <div className="flex flex-col gap-2 border-t border-border-subtle pt-3">
            <span className="text-caption text-muted-foreground">{t('automation.nextRunLabel')}</span>
            {upcomingRuns.length > 0 ? (
              <div className="flex flex-col gap-2">
                {upcomingRuns.map((ts, idx) => (
                  <div key={`${ts}-${idx}`} className="flex items-center justify-between gap-2 font-code text-aux">
                    <span className="inline-flex items-center gap-2 text-muted-foreground">
                      <Clock size={12} className="shrink-0" aria-hidden="true" />
                      <span>{`#${idx + 1}`}</span>
                    </span>
                    <span className="text-foreground">{formatCompactTimestamp(ts)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <span className="text-aux text-muted-foreground">{t('automation.detailUpcomingEmpty')}</span>
            )}
          </div>
        </div>
      </div>

      {/* 分组卡片 2：执行指令 */}
      <div className={cn('flex flex-col gap-2', sectionPadX)}>
        <span className="text-caption font-medium text-muted-foreground">
          {t('automation.detailPromptTitle')}
        </span>
        <div className="rounded-panel border border-border-subtle bg-card p-4 font-code text-aux leading-relaxed text-foreground whitespace-pre-wrap break-words">
          {job.promptFull || job.promptPreview || '—'}
        </div>
      </div>

      {/* 分组卡片 3：双列呼吸感运行配置 */}
      <div className={cn('flex flex-col gap-2', sectionPadX)}>
        <span className="text-caption font-medium text-muted-foreground">
          {t('automation.detailSectionConfig')}
        </span>
        <div className="rounded-panel border border-border-subtle bg-card p-4">
          <dl className="m-0 grid grid-cols-2 gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              <dt className="text-caption text-muted-foreground">{t('automation.detailMetaProfile')}</dt>
              <dd className="m-0 flex min-w-0 items-center gap-2 text-aux font-medium text-foreground">
                <span
                  className="inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-full"
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: profileAvatarHtml }}
                />
                <span className="truncate">{profileLabel}</span>
              </dd>
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <dt className="text-caption text-muted-foreground">{t('automation.detailMetaModel')}</dt>
              <dd className="m-0 truncate font-code text-aux text-foreground">
                {job.model || t('automation.detailMetaDefault')}
              </dd>
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <dt className="text-caption text-muted-foreground">{t('automation.detailMetaDeliver')}</dt>
              <dd className="m-0 truncate font-code text-aux text-foreground">{job.deliver || '—'}</dd>
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <dt className="text-caption text-muted-foreground">{t('automation.detailMetaRepeat')}</dt>
              <dd className="m-0 font-code text-aux text-foreground">
                {job.repeat !== null ? String(job.repeat) : t('automation.detailMetaUnlimited')}
              </dd>
            </div>

            <div className="col-span-2 flex min-w-0 flex-col gap-1">
              <dt className="text-caption text-muted-foreground">{t('automation.detailMetaContinuity')}</dt>
              <dd className="m-0 text-aux text-foreground">
                {job.continuity ? t('automation.detailContinuityOn') : t('automation.detailContinuityOff')}
              </dd>
            </div>

            {job.workdir ? (
              <div className="col-span-2 flex min-w-0 flex-col gap-1">
                <dt className="text-caption text-muted-foreground">{t('automation.detailMetaWorkdir')}</dt>
                <dd className="m-0 break-all font-code text-aux text-foreground">{job.workdir}</dd>
              </div>
            ) : null}

            {job.script || job.monitorScript ? (
              <div className="col-span-2 flex min-w-0 flex-col gap-1">
                <dt className="text-caption text-muted-foreground">{t('automation.scriptLabel')}</dt>
                <dd className="m-0 break-all font-code text-aux text-foreground">
                  {job.script || job.monitorScript}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      </div>

      {/* 底部安静删除区 */}
      <div className={cn('flex justify-end border-t border-border-subtle pt-3', sectionPadX)}>
        <Button
          type="button"
          variant="destructive"
          size={isMobile ? 'action' : 'xs'}
          density={density}
          disabled={busy}
          data-testid="cron-detail-delete-btn"
          onClick={() => setConfirmOpen(true)}
        >
          <Trash2 size={13} aria-hidden="true" />
          {isMobile ? t('automation.deleteTaskBtn') : t('automation.deleteBtn')}
        </Button>
      </div>

      {/* 删除二次确认对话框 */}
      <ModalShell
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        showClose={false}
        size="md"
        maxHeight="none"
        scrollableBody={false}
        title={t('automation.deleteConfirmTitle')}
        description={t('automation.deleteConfirmBody', { name: job.name })}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              size="action"
              density={density}
              disabled={deleting}
              onClick={() => setConfirmOpen(false)}
            >
              {t('automation.cancelBtn')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="action"
              density={density}
              disabled={deleting}
              data-testid="cron-confirm-delete-btn"
              onClick={() => {
                void handleConfirmDelete();
              }}
            >
              {t('automation.confirmDeleteBtn')}
            </Button>
          </>
        }
      >
        {null}
      </ModalShell>
    </div>
  );
}
