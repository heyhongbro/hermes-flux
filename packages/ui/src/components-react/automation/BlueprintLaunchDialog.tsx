import * as React from 'react';
import { ChevronDown, ChevronRight, MessageSquarePlus } from 'lucide-react';
import {
  buildBlueprintSlashCommand,
  createInitialSlotValues,
  renderBlueprintPrompt,
  validateBlueprintSlots,
  validateCronSchedule,
  type BlueprintItem,
  type CronJobCreateDraft,
} from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { AutomationForm, CronSchedulePresets } from './AutomationForm.js';
import { BotSelector } from '../patterns/BotSelector.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Select } from '../primitives/Select.js';
import { Switch } from '../primitives/Switch.js';
import { Textarea } from '../primitives/Textarea.js';
import {
  formatScheduleHuman,
  resolveBlueprintOptionLabel,
  resolveBlueprintSlotText,
  resolveBlueprintText,
} from './scheduleLabels.js';
import type { AutomationMutationResult, AutomationProfileOption } from './types.js';

export interface BlueprintLaunchFormProps {
  readonly blueprint: BlueprintItem;
  readonly profiles: readonly AutomationProfileOption[];
  readonly initialProfile?: string;
  readonly mobile?: boolean;
  readonly onCancel: () => void;
  readonly onCreateJob: (draft: CronJobCreateDraft) => Promise<AutomationMutationResult>;
  readonly onPrefillChat: (command: string, targetProfile?: string) => void;
  readonly onNotify: (message: string) => void;
}

export function BlueprintLaunchForm({
  blueprint,
  profiles,
  initialProfile,
  mobile = false,
  onCancel,
  onCreateJob,
  onPrefillChat,
  onNotify,
}: BlueprintLaunchFormProps): React.ReactElement {
  const bpText = resolveBlueprintText(blueprint);
  const defaultProfile =
    initialProfile && initialProfile !== 'all'
      ? initialProfile
      : profiles[0]?.id || 'default';

  const [jobName, setJobName] = React.useState(bpText.title);
  const [profile, setProfile] = React.useState(defaultProfile);
  const [schedule, setSchedule] = React.useState(blueprint.defaultSchedule);
  const [deliver, setDeliver] = React.useState(blueprint.defaultDeliver ?? 'origin');
  const [continuity, setContinuity] = React.useState(Boolean(blueprint.defaultContinuity));
  const [slotValues, setSlotValues] = React.useState<Record<string, string>>(() =>
    createInitialSlotValues(blueprint.slots),
  );
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    const resolved = resolveBlueprintText(blueprint);
    setJobName(resolved.title);
    setSchedule(blueprint.defaultSchedule);
    setDeliver(blueprint.defaultDeliver ?? 'origin');
    setContinuity(Boolean(blueprint.defaultContinuity));
    setSlotValues(createInitialSlotValues(blueprint.slots));
    setErrorMsg(null);
  }, [blueprint]);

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

  const compiledPrompt = React.useMemo(
    () => renderBlueprintPrompt(bpText.promptTemplate, blueprint.slots, slotValues),
    [bpText.promptTemplate, blueprint.slots, slotValues],
  );

  const submitLaunchDraft = async (draft: {
    readonly name: string;
    readonly profile: string;
    readonly schedule: string;
    readonly prompt: string;
    readonly deliver?: string;
    readonly continuity: boolean;
  }): Promise<void> => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await onCreateJob(draft);
      if (res.ok) {
        onNotify(t('automation.jobCreatedNotice', { name: draft.name }));
        onCancel();
      } else {
        setErrorMsg(res.message || t('settings.loadFailed'));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateCron = (e: React.FormEvent): void => {
    e.preventDefault();
    const slotCheck = validateBlueprintSlots(blueprint.slots, slotValues);
    if (!slotCheck.valid) {
      setErrorMsg(t('automation.launchSlotMissing', { keys: slotCheck.missingKeys.join(', ') }));
      return;
    }
    if (!jobName.trim()) {
      setErrorMsg(t('automation.validationNameRequired'));
      return;
    }
    const schedCheck = validateCronSchedule(schedule);
    if (!schedCheck.valid) {
      setErrorMsg(t('automation.validationScheduleSyntax'));
      return;
    }
    void submitLaunchDraft({
      name: jobName.trim(),
      profile,
      schedule: schedule.trim(),
      prompt: compiledPrompt || bpText.description || jobName.trim(),
      deliver: deliver.trim() || undefined,
      continuity,
    });
  };

  const handlePrefillChat = (): void => {
    const cmd = buildBlueprintSlashCommand(
      blueprint.slug,
      blueprint.slots,
      slotValues,
      schedule.trim(),
    );
    onPrefillChat(cmd, profile);
    onNotify(t('automation.prefillSentNotice'));
    onCancel();
  };

  const prefill = (
    <Button
      type="button"
      variant="outline"
      size={mobile ? 'toolbar' : 'action'}
      density={density}
      data-testid="bp-launch-prefill-btn"
      onClick={handlePrefillChat}
    >
      <MessageSquarePlus size={14} aria-hidden="true" />
      {t('automation.launchSendToChatBtn')}
    </Button>
  );

  return (
    <AutomationForm
      mobile={mobile}
      onSubmit={handleCreateCron}
      onCancel={onCancel}
      submitting={submitting}
      submitLabel={submitting ? t('automation.creatingBtn') : t('automation.launchCreateCronBtn')}
      testIdPrefix="bp-launch"
      desktopAction={mobile ? undefined : prefill}
      error={errorMsg}
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-aux font-medium text-foreground">{t('automation.fieldName')}</span>
          <Input
            density={density}
            data-testid="bp-launch-name"
            value={jobName}
            onChange={(e) => setJobName(e.currentTarget.value)}
          />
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

      {/* 参数槽位区 */}
      <div className="flex flex-col gap-3 rounded-card border border-border-subtle bg-secondary p-3">
        <span className="text-aux font-semibold text-foreground">{t('automation.launchSlotsHeading')}</span>
        {blueprint.slots.length === 0 ? (
          <p className="m-0 text-caption text-muted-foreground">{t('automation.launchNoSlots')}</p>
        ) : (
          blueprint.slots.map((slot) => {
            const sText = resolveBlueprintSlotText(slot);
            const val = slotValues[slot.key] ?? '';
            const setVal = (next: string): void => {
              setSlotValues((prev) => ({ ...prev, [slot.key]: next }));
            };

            return (
              <div key={slot.key} className="flex flex-col gap-1">
                <span className="text-aux font-medium text-foreground">
                  {sText.label}
                  {slot.required ? ' *' : ''}
                </span>
                {slot.type === 'select' && slot.options ? (
                  <Select
                    density={density}
                    ariaLabel={sText.label}
                    value={val}
                    groups={[
                      {
                        label: '',
                        options: slot.options.map((opt) => ({
                          value: opt.value,
                          label: resolveBlueprintOptionLabel(opt),
                        })),
                      },
                    ]}
                    onChange={setVal}
                    className="w-full"
                  />
                ) : slot.type === 'textarea' ? (
                  <Textarea
                    size="sm"
                    data-testid={`bp-slot-${slot.key}`}
                    value={val}
                    placeholder={sText.placeholder}
                    onChange={(e) => setVal(e.currentTarget.value)}
                  />
                ) : (
                  <Input
                    density={density}
                    type={slot.type === 'number' ? 'number' : slot.type === 'time' ? 'time' : 'text'}
                    data-testid={`bp-slot-${slot.key}`}
                    value={val}
                    placeholder={sText.placeholder}
                    onChange={(e) => setVal(e.currentTarget.value)}
                  />
                )}
              </div>
            );
          })
        )}
      </div>

      {/* 周期预设与表达式 */}
      <div className="flex flex-col gap-2">
        <span className="text-aux font-medium text-foreground">{t('automation.fieldSchedule')}</span>
        <CronSchedulePresets mobile={mobile} schedule={schedule} onSelect={setSchedule} />
        <div className="flex flex-col gap-1">
          <Input
            density={density}
            data-testid="bp-launch-schedule"
            className="font-code"
            value={schedule}
            onChange={(e) => setSchedule(e.currentTarget.value)}
          />
          <span className="text-caption text-muted-foreground">
            {t('automation.fieldSchedulePreview', { human: formatScheduleHuman(schedule) })}
          </span>
        </div>
      </div>

      {/* 投递目标与上下文开关 */}
      <label className="flex flex-col gap-1">
        <span className="text-aux font-medium text-foreground">{t('automation.fieldDeliver')}</span>
        <Input density={density} value={deliver} onChange={(e) => setDeliver(e.currentTarget.value)} />
      </label>

      <div className="flex items-center justify-between gap-3 rounded-card border border-border-subtle bg-secondary px-3 py-3">
        <div className="flex flex-col">
          <span className="text-body font-medium text-foreground">{t('automation.fieldContinuity')}</span>
          <span className="text-caption text-muted-foreground">{t('automation.fieldContinuityHint')}</span>
        </div>
        <Switch density={density} checked={continuity} onCheckedChange={setContinuity} />
      </div>

      {/* 实时编译提示词预览 */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-4">
        <Button
          type="button"
          variant="ghost"
          density={density}
          size={mobile ? 'toolbar' : 'xs'}
          data-testid="bp-launch-preview-btn"
          aria-expanded={previewOpen}
          onClick={() => setPreviewOpen((v) => !v)}
        >
          {previewOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <span>{t('automation.launchPromptPreview')}</span>
        </Button>
        {mobile && prefill}
      </div>
      {previewOpen ? (
        <div
          data-testid="bp-launch-prompt-preview"
          className="rounded-card border border-border-subtle bg-code p-3 font-code text-caption leading-relaxed text-foreground whitespace-pre-wrap break-words"
        >
          {compiledPrompt || '—'}
        </div>
      ) : null}
    </AutomationForm>
  );
}

export interface BlueprintLaunchDialogProps extends BlueprintLaunchFormProps {
  readonly open: boolean;
}

export function BlueprintLaunchDialog({
  open,
  blueprint,
  onCancel,
  ...rest
}: BlueprintLaunchDialogProps): React.ReactElement | null {
  if (!open) return null;
  const bpText = resolveBlueprintText(blueprint);
  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      showClose={false}
      size="xl"
      maxHeight="none"
      scrollableBody={false}
      contentClassName="flux-auto-dialog-scroll scrollbar-thin"
      bodyClassName="pt-0"
      title={t('automation.launchTitle', { title: bpText.title })}
      description={bpText.description}
    >
      <BlueprintLaunchForm blueprint={blueprint} onCancel={onCancel} {...rest} />
    </ModalShell>
  );
}
