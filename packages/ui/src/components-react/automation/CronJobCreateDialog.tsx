import * as React from 'react';
import {
  CRON_SCHEDULE_PRESETS,
  computeNextCronRuns,
  validateCronJobDraft,
  type CronJobCreateDraft,
  type CronJobItem,
  type CronJobValidationErrors,
} from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { BotSelector } from '../patterns/BotSelector.js';
import { Button } from '../primitives/Button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../primitives/Dialog.js';
import { Input } from '../primitives/Input.js';
import { Switch } from '../primitives/Switch.js';
import { Textarea } from '../primitives/Textarea.js';
import { formatCompactTimestamp, formatScheduleHuman } from './scheduleLabels.js';
import type { AutomationMutationResult, AutomationProfileOption } from './types.js';

export interface CronJobCreateFormProps {
  readonly profiles: readonly AutomationProfileOption[];
  readonly initialProfile?: string;
  readonly editingJob?: CronJobItem | null;
  readonly mobile?: boolean;
  readonly onCancel: () => void;
  readonly onSuccess?: () => void;
  readonly onSubmit: (draft: CronJobCreateDraft) => Promise<AutomationMutationResult>;
  readonly onNotify: (message: string) => void;
}

/** 将后端展示值转换为 `<input type="number">` 合法初值；非正整数或无上限哨兵转为空字符串。 */
function resolveInitialRepeatInput(repeat: number | string | null | undefined): string {
  if (repeat === null || repeat === undefined) return '';
  if (typeof repeat === 'number') {
    return Number.isInteger(repeat) && repeat >= 1 ? String(repeat) : '';
  }
  const s = repeat.trim();
  if (!s) return '';
  if (/^[1-9]\d*$/.test(s)) return s;
  if (s.toLowerCase() === 'once') return '1';
  const frac = s.match(/^\d+\s*\/\s*([1-9]\d*)$/);
  if (frac) return frac[1];
  return '';
}

export function CronJobCreateForm({
  profiles,
  initialProfile,
  editingJob,
  mobile = false,
  onCancel,
  onSuccess,
  onSubmit,
  onNotify,
}: CronJobCreateFormProps): React.ReactElement {
  const defaultProfile =
    initialProfile && initialProfile !== 'all'
      ? initialProfile
      : profiles[0]?.id || 'default';

  const [name, setName] = React.useState(editingJob?.name ?? '');
  const [profile, setProfile] = React.useState(editingJob?.profile || defaultProfile);
  const [schedule, setSchedule] = React.useState(editingJob?.schedule || '0 9 * * *');
  const [prompt, setPrompt] = React.useState(editingJob ? (editingJob.promptFull || editingJob.promptPreview || '') : '');
  const [deliver, setDeliver] = React.useState(editingJob ? (editingJob.deliver || 'origin') : 'origin');
  const [repeat, setRepeat] = React.useState(resolveInitialRepeatInput(editingJob?.repeat));
  const [continuity, setContinuity] = React.useState(Boolean(editingJob?.continuity));
  const [errors, setErrors] = React.useState<CronJobValidationErrors>({});
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    setName(editingJob?.name ?? '');
    setProfile(editingJob?.profile || defaultProfile);
    setSchedule(editingJob?.schedule || '0 9 * * *');
    setPrompt(editingJob ? (editingJob.promptFull || editingJob.promptPreview || '') : '');
    setDeliver(editingJob ? (editingJob.deliver || 'origin') : 'origin');
    setRepeat(resolveInitialRepeatInput(editingJob?.repeat));
    setContinuity(Boolean(editingJob?.continuity));
    setErrors({});
    setSubmitError(null);
  }, [editingJob, defaultProfile]);

  const density = mobile ? 'mobile' : 'desktop';
  const botOptions = React.useMemo(
    () =>
      (profiles.length > 0 ? profiles : [{ id: 'default', displayName: 'default' }]).map((p) => ({
        id: p.id,
        displayName: p.displayName || p.id,
        avatar: p.avatar,
      })),
    [profiles],
  );

  const nextRunPreview = React.useMemo(() => computeNextCronRuns(schedule, Date.now(), 1), [schedule]);
  const firstNextRun = nextRunPreview.length > 0 ? formatCompactTimestamp(nextRunPreview[0]) : null;
  const humanSchedule = formatScheduleHuman(schedule);

  const submitValidatedDraft = async (draft: CronJobCreateDraft): Promise<void> => {
    setErrors({});
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await onSubmit(draft);
      if (res.ok) {
        onNotify(
          t(editingJob ? 'automation.jobUpdatedNotice' : 'automation.jobCreatedNotice', {
            name: name.trim(),
          }),
        );
        (onSuccess ?? onCancel)();
      } else {
        setSubmitError(res.message || t('settings.loadFailed'));
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    const draft: CronJobCreateDraft = {
      name,
      profile,
      schedule,
      prompt,
      deliver: deliver.trim() || undefined,
      repeat: repeat.trim() || undefined,
      continuity,
    };
    const check = validateCronJobDraft(draft);
    if (!check.valid) {
      setErrors(check.errors);
      return;
    }
    void submitValidatedDraft(draft);
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-aux font-medium text-foreground">{t('automation.fieldName')}</span>
          <Input
            density={density}
            data-testid="cron-create-name"
            value={name}
            placeholder={t('automation.fieldNamePlaceholder')}
            onChange={(e) => {
              setName(e.currentTarget.value);
              if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
            }}
          />
          {errors.name ? (
            <span className="text-caption text-destructive">{t('automation.validationNameRequired')}</span>
          ) : null}
        </label>

        <div className="flex flex-col gap-1">
          <span className="text-aux font-medium text-foreground">{t('automation.fieldProfile')}</span>
          <BotSelector
            mode="single"
            variant="select"
            density={density}
            includeAll={false}
            ariaLabel={t('automation.fieldProfile')}
            profiles={botOptions}
            value={profile}
            onChange={setProfile}
            className="w-full"
          />
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-aux font-medium text-foreground">{t('automation.fieldSchedule')}</span>
        <div className="flex flex-wrap gap-2">
          {CRON_SCHEDULE_PRESETS.map((preset) => {
            const active = schedule.trim() === preset.cron;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`cron-preset-${preset.id}`}
                onClick={() => {
                  setSchedule(preset.cron);
                  if (errors.schedule) setErrors((prev) => ({ ...prev, schedule: undefined }));
                }}
                className={cn(
                  'rounded-full border px-3 py-1 text-caption transition-colors',
                  mobile ? 'min-h-11' : 'min-h-7',
                  active
                    ? 'border-primary-border bg-primary-subtle font-medium text-foreground'
                    : 'border-border-subtle bg-secondary text-secondary-foreground hover:bg-card-hover',
                )}
              >
                {t(preset.labelKey as I18nKey)}
              </button>
            );
          })}
        </div>
        <Input
          density={density}
          data-testid="cron-create-schedule"
          className="font-code"
          value={schedule}
          placeholder={t('automation.fieldSchedulePlaceholder')}
          onChange={(e) => {
            setSchedule(e.currentTarget.value);
            if (errors.schedule) setErrors((prev) => ({ ...prev, schedule: undefined }));
          }}
        />
        {errors.schedule ? (
          <span className="text-caption text-destructive">
            {errors.schedule === 'empty'
              ? t('automation.validationScheduleEmpty')
              : errors.schedule === 'out_of_range'
                ? t('automation.validationScheduleRange')
                : t('automation.validationScheduleSyntax')}
          </span>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground">
            <span>{t('automation.fieldSchedulePreview', { human: humanSchedule })}</span>
            {firstNextRun ? (
              <span className="font-code text-foreground">
                {`${t('automation.nextRunLabel')} ${firstNextRun}`}
              </span>
            ) : null}
          </div>
        )}
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-aux font-medium text-foreground">{t('automation.fieldPrompt')}</span>
        <Textarea
          data-testid="cron-create-prompt"
          size="default"
          className="resize-y"
          value={prompt}
          placeholder={t('automation.fieldPromptPlaceholder')}
          onChange={(e) => {
            setPrompt(e.currentTarget.value);
            if (errors.prompt) setErrors((prev) => ({ ...prev, prompt: undefined }));
          }}
        />
        {errors.prompt ? (
          <span className="text-caption text-destructive">{t('automation.validationPromptRequired')}</span>
        ) : null}
      </label>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-aux font-medium text-foreground">{t('automation.fieldDeliver')}</span>
          <Input
            density={density}
            data-testid="cron-create-deliver"
            value={deliver}
            placeholder={t('automation.fieldDeliverPlaceholder')}
            onChange={(e) => setDeliver(e.currentTarget.value)}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-aux font-medium text-foreground">{t('automation.fieldRepeat')}</span>
          <Input
            density={density}
            data-testid="cron-create-repeat"
            type="number"
            min={1}
            value={repeat}
            placeholder={t('automation.fieldRepeatPlaceholder')}
            onChange={(e) => {
              setRepeat(e.currentTarget.value);
              if (errors.repeat) setErrors((prev) => ({ ...prev, repeat: undefined }));
            }}
          />
          {errors.repeat ? (
            <span className="text-caption text-destructive">{t('automation.validationRepeatInvalid')}</span>
          ) : null}
        </label>
      </div>

      <div className="flex items-center justify-between gap-3 rounded-card border border-border-subtle bg-secondary p-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-aux font-medium text-foreground">{t('automation.fieldContinuity')}</span>
          <span className="text-caption text-muted-foreground">{t('automation.fieldContinuityHint')}</span>
        </div>
        <Switch density={density} checked={continuity} onCheckedChange={setContinuity} />
      </div>

      {submitError ? (
        <div className="rounded-card border border-border-strong bg-card p-3 text-aux text-destructive" role="alert">
          {submitError}
        </div>
      ) : null}

      <div className="flex items-center justify-end gap-2 pt-2">
        <Button type="button" variant="ghost" size={mobile ? 'default' : 'sm'} disabled={submitting} onClick={onCancel}>
          {t('automation.cancelBtn')}
        </Button>
        <Button
          type="submit"
          size={mobile ? 'default' : 'sm'}
          disabled={submitting}
          data-testid="cron-create-submit-btn"
        >
          {submitting
            ? t(editingJob ? 'automation.savingBtn' : 'automation.creatingBtn')
            : t(editingJob ? 'automation.saveChangesBtn' : 'automation.createSubmitBtn')}
        </Button>
      </div>
    </form>
  );
}

export interface CronJobCreateDialogProps extends CronJobCreateFormProps {
  readonly open: boolean;
}

export function CronJobCreateDialog({
  open,
  onCancel,
  editingJob,
  ...rest
}: CronJobCreateDialogProps): React.ReactElement | null {
  if (!open) return null;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent className="flux-auto-dialog-scroll max-w-xl scrollbar-thin">
        <div className="flex flex-col gap-1">
          <DialogTitle className="text-title font-semibold text-foreground">
            {t(editingJob ? 'automation.editTitle' : 'automation.createTitle')}
          </DialogTitle>
          <DialogDescription className="text-aux text-muted-foreground">
            {t(editingJob ? 'automation.editSubtitle' : 'automation.createSubtitle')}
          </DialogDescription>
        </div>
        <CronJobCreateForm onCancel={onCancel} editingJob={editingJob} {...rest} />
      </DialogContent>
    </Dialog>
  );
}
