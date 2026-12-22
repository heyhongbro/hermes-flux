import * as React from 'react';
import { CRON_SCHEDULE_PRESETS } from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';

interface AutomationFormProps {
  mobile: boolean;
  children: React.ReactNode;
  onSubmit: React.FormEventHandler<HTMLFormElement>;
  onCancel: () => void;
  submitting: boolean;
  submitLabel: string;
  testIdPrefix: 'bp-launch' | 'cron-create';
  error?: string | null;
  desktopAction?: React.ReactNode;
}

export function AutomationForm({
  mobile, children, onSubmit, onCancel, submitting, submitLabel, testIdPrefix, error, desktopAction,
}: AutomationFormProps): React.ReactElement {
  const density = mobile ? 'mobile' : 'desktop';
  const actions = (
    <div className={mobile ? 'm-automation-actions' : 'flex flex-wrap items-center justify-end gap-2'}>
      <Button type="button" variant="ghost" size="action" density={density}
        data-testid={`${testIdPrefix}-cancel-btn`} disabled={submitting} onClick={onCancel}>
        {t('automation.cancelBtn')}
      </Button>
      <Button type="submit" size="action" density={density} disabled={submitting} data-testid={`${testIdPrefix}-submit-btn`}>
        {submitLabel}
      </Button>
    </div>
  );
  const alert = error ? (
    <div className="rounded-card border border-border-strong bg-card p-3 text-aux text-destructive" role="alert">
      {error}
    </div>
  ) : null;

  if (mobile) {
    return (
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={onSubmit}>
        <div className="m-bot-subpage__scroll m-automation-fields" data-testid="automation-form-scroll">{children}</div>
        {alert && <div className="shrink-0 px-5 pb-2">{alert}</div>}
        {actions}
      </form>
    );
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={onSubmit}>
      {children}
      {alert}
      {desktopAction ? (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-popover pb-1 pt-3">
          {desktopAction}
          {actions}
        </div>
      ) : <div className="pt-2">{actions}</div>}
    </form>
  );
}

export function CronSchedulePresets({ mobile, schedule, onSelect }: {
  mobile: boolean;
  schedule: string;
  onSelect: (cron: string) => void;
}): React.ReactElement {
  return (
    <div className={cn('flex flex-wrap gap-2', mobile && 'gap-y-4')}>
      {CRON_SCHEDULE_PRESETS.map((preset) => {
        const selected = schedule.trim() === preset.cron;
        const label = t(preset.labelKey as I18nKey);
        const props = {
          'data-testid': `cron-preset-${preset.id}`,
          'aria-pressed': selected,
          onClick: () => onSelect(preset.cron),
        };
        return mobile ? (
          <Button key={preset.id} type="button" density="mobile" size="toolbar"
            variant={selected ? 'default' : 'outline'} className="rounded-full" {...props}>
            {label}
          </Button>
        ) : (
          <button key={preset.id} type="button" {...props}
            className={cn(
              'min-h-7 rounded-full border px-3 py-1 text-caption transition-colors',
              selected
                ? 'border-primary-border bg-primary-subtle font-medium text-foreground'
                : 'border-border-subtle bg-secondary text-secondary-foreground hover:bg-card-hover',
            )}>
            {label}
          </button>
        );
      })}
    </div>
  );
}
