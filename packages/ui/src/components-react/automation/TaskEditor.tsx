import * as React from 'react';
import {
  Bot,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Layers,
  Link,
  Monitor,
  SlidersHorizontal,
} from 'lucide-react';
import {
  automationJobKey,
  buildBlueprintSlashCommand,
  createInitialSlotValues,
  validateBlueprintSlots,
  type BlueprintItem,
  type CronJobItem,
  type CronOptions,
} from '@hermes-flux/core';
import { Input } from '../primitives/Input.js';
import { Textarea } from '../primitives/Textarea.js';
import { Select } from '../primitives/Select.js';
import { Button } from '../primitives/Button.js';
import { Switch } from '../primitives/Switch.js';
import { Badge } from '../primitives/Badge.js';
import {
  buildDraft,
  compileBlueprint,
  makeDraft,
  gatewayLabel,
  profiles,
  tr,
  visibleJobs,
  type Density,
  type Draft,
  type Label,
} from './workspaceModel.js';
import { resolveBlueprintOptionLabel, resolveBlueprintSlotText, resolveBlueprintText } from './scheduleLabels.js';
import { ChoiceRow, TaskPicker, type Choice } from './TaskPicker.js';
import { PlanPreview, validPlan } from './ScheduleBuilder.js';
import type { AutomationDashboardActions, AutomationDashboardSnapshot } from './types.js';

export function TaskEditor({
  snapshot,
  actions,
  density,
  job,
  blueprint,
  back,
  saved,
  setPicker,
  picker,
  onAdvanced,
}: {
  snapshot: AutomationDashboardSnapshot;
  actions: AutomationDashboardActions;
  density: Density;
  job?: CronJobItem;
  blueprint?: BlueprintItem;
  back: () => void;
  saved: (key?: string) => void;
  picker?: Choice;
  setPicker: (key?: Choice) => void;
  onAdvanced: () => void;
}) {
  const [d, set] = React.useState(() => makeDraft(snapshot, job, blueprint));
  const [values, slots] = React.useState(() => createInitialSlotValues(blueprint?.slots ?? []));
  const [advanced, expand] = React.useState(false);
  const [transfer, edit] = React.useState(false);
  const [error, warn] = React.useState('');
  const [busy, pending] = React.useState(false);
  const viewport = React.useRef<HTMLDivElement>(null);
  const more = React.useRef<HTMLButtonElement>(null);
  const bp = transfer ? undefined : blueprint;
  const o = d.options;
  const slotValues = bp?.slots.some((slot) => slot.key === 'deliver') ? { ...values, deliver: d.deliver } : values;
  const merged = bp ? { ...d, ...compileBlueprint(bp, slotValues) } : d;
  const slash = bp
    ? buildBlueprintSlashCommand(bp.slug, bp.slots, slotValues, bp.nativeKey ? undefined : merged.schedule)
    : '';
  const upstream = visibleJobs(snapshot).filter(
    (j) => j.gatewayId === d.gatewayId && j.profile === d.profile && j.jobId !== job?.jobId,
  );
  const profilesHere = profiles(snapshot, d.gatewayId).filter(
    (p) => !bp?.availableProfiles || bp.availableProfiles.includes(p.id),
  );
  const gateways = snapshot.gateways ?? [];
  const online = gateways.some((g) => g.id === d.gatewayId && g.enabled && g.status === 'connected');
  const mobile = density === 'mobile';
  React.useLayoutEffect(() => {
    const el = more.current,
      box = viewport.current;
    if (advanced && el && box)
      box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
  }, [advanced]);
  function update(next: Partial<Draft>) {
    set({ ...d, ...next });
    warn('');
  }
  function option(next: Partial<CronOptions>) {
    update({ options: { ...o, ...next } });
  }
  function owner(gatewayId: string, profile: string) {
    update({
      gatewayId,
      profile,
      deliver: 'local',
      options: {
        ...o,
        failure_deliver: null,
        skills: [],
        context_from: [],
        enabled_toolsets: null,
        provider: null,
        model: null,
        base_url: null,
        pinned: false,
      },
    });
    actions.onNotify(tr('gwReset'));
  }
  function field(label: Label, key: keyof CronOptions, placeholder = '', type = 'text') {
    return (
      <label className="field">
        <span>{tr(label)}</span>
        <Input
          density={density}
          type={type}
          min={type === 'number' ? 0 : undefined}
          value={String(o[key] ?? '')}
          placeholder={placeholder}
          data-testid={'cron-' + key}
          onChange={(e) =>
            option({
              [key]: e.target.value ? (type === 'number' ? Number(e.target.value) : e.target.value) : null,
            })
          }
        />
      </label>
    );
  }
  function select(label: Label, value: string, items: [string, Label][], onChange: (v: string) => void) {
    return (
      <div className="field">
        <span>{tr(label)}</span>
        <Select
          density={density}
          value={value}
          onChange={onChange}
          data-testid={'cron-select-' + label}
          ariaLabel={tr(label)}
          groups={[{ label: '', options: items.map(([v, l]) => ({ value: v, label: tr(l) })) }]}
        />
      </div>
    );
  }
  function toggle(label: Label, hint: Label, checked: boolean, change: (v: boolean) => void) {
    return (
      <div className="switch-row">
        <div>
          {tr(label)}
          <small>{tr(hint)}</small>
        </div>
        <Switch density={density} checked={checked} onCheckedChange={change} aria-label={tr(label)} />
      </div>
    );
  }
  const row = (kind: Choice) => <ChoiceRow kind={kind} draft={d} upstream={upstream} open={setPicker} />;
  const name = (
    <label className="field">
      <span>{tr('nameLabel')}</span>
      <Input
        data-testid="cron-create-name"
        density={density}
        value={d.name}
        placeholder={tr('namePlaceholder')}
        onChange={(e) => update({ name: e.target.value })}
      />
    </label>
  );
  const ownerFields = (
    <div className="editor-pair">
      <div className="editor-select">
        <Monitor size={16} />
        {tr('gatewayLabel')}
        {job || bp?.gatewayId ? (
          <span>{gatewayLabel(snapshot, d.gatewayId)}</span>
        ) : (
          <Select
            density={density}
            variant="ghost"
            align="end"
            ariaLabel={tr('gatewayLabel')}
            value={d.gatewayId}
            groups={[
              {
                label: '',
                options: gateways.map((g) => ({
                  value: g.id,
                  label: gatewayLabel(snapshot, g.id),
                  disabled: !g.enabled || g.status !== 'connected',
                })),
              },
            ]}
            onChange={(id) => owner(id, profiles(snapshot, id)[0].id)}
          />
        )}
      </div>
      <div className="editor-select">
        <Bot size={16} />
        {tr('botLabel')}
        {job ? (
          <span title={tr('profileLocked')}>
            {profilesHere.find((p) => p.id === d.profile)?.displayName ?? d.profile}
          </span>
        ) : (
          <Select
            variant="ghost"
            align="end"
            groups={[{
              label: '',
              options: profilesHere.map(({ id, displayName }) => ({ value: id, label: displayName || id })),
            }]}
            value={d.profile}
            density={density}
            ariaLabel={tr('botLabel')}
            onChange={(v) => owner(d.gatewayId, v)}
          />
        )}
      </div>
    </div>
  );
  const configured = [
    o.model,
    o.base_url,
    o.reasoning_effort,
    o.pinned,
    o.workdir,
    o.monitor_script || o.monitor_url,
    d.continuity,
    o.attach_to_session,
    o.context_from.length,
    o.enabled_toolsets != null,
    d.repeatMode !== 'unlimited',
    o.grace_minutes != null,
    o.catch_up != null,
    o.wrap_response != null,
    d.paused,
  ].filter(Boolean).length;

  function fail(msg: string) {
    warn(msg);
    if (viewport.current) viewport.current.scrollTop = 0;
  }
  async function submit() {
    if (busy || !online) return;
    const data = buildDraft(merged);
    if (bp && !validateBlueprintSlots(bp.slots, slotValues).valid) return fail(tr('required'));
    if (d.mode !== 'agent' && !o.script?.trim()) return fail(tr('scriptRequired'));
    if (bp?.nativeKey) {
      data.blueprint = { blueprint: bp.nativeKey, values: { ...slotValues } };
    }
    if (!data.blueprint && !data.prompt && !data.options?.script && !o.skills.length) return fail(tr('badTask'));
    if (!data.blueprint && !validPlan(data.schedule)) return fail(tr('scheduleMissing'));
    if (
      (d.repeatMode === 'count' && (!Number.isInteger(Number(d.repeat)) || Number(d.repeat) < 1)) ||
      (o.grace_minutes != null && (o.grace_minutes < 0 || !Number.isInteger(o.grace_minutes)))
    )
      return fail(tr('limitError'));
    pending(true);
    try {
      const result = job ? await actions.onUpdateJob?.(job, data) : await actions.onCreateJob(data);
      if (!result?.ok) {
        if (result?.jobId) {
          actions.onNotify(result.message || tr('partial'));
          return saved(automationJobKey({ ...data, jobId: result.jobId }));
        }
        return fail(result?.message || tr('unavailable'));
      }
      const jobId = result.jobId ?? job?.jobId;
      saved(jobId ? automationJobKey({ ...data, jobId }) : undefined);
    } catch (err) {
      fail(String(err));
    } finally {
      pending(false);
    }
  }
  return (
    <>
      <div
        className="auto-scroll auto-editor"
        data-testid="automation-form-scroll"
        ref={viewport}
        hidden={!!picker && !mobile}
      >
        {(!online || error) && <div role="alert">{error || tr('offlineBanner')}</div>}
        {bp ? (
          <>
            <div>
              <Badge>{bp.plugin || tr('bpOriginBuiltin')}</Badge> <code>{bp.slug}</code>
              <p>{resolveBlueprintText(bp).description}</p>
            </div>
            <section data-editor-card="target">
              {name}
              {ownerFields}
            </section>
            <section data-editor-card="params">
              <h3>{tr('fieldTitle')}</h3>
              {bp.slots
                .filter((slot) => slot.key !== 'deliver')
                .map((slot) => {
                  const { label, placeholder, description } = resolveBlueprintSlotText(slot);
                  const value = values[slot.key] ?? '';
                  const change = (v: string) => {
                    slots({ ...values, [slot.key]: v });
                    warn('');
                  };
                  const props = {
                    density,
                    value,
                    placeholder,
                    'aria-label': label,
                    'data-testid': 'bp-slot-' + slot.key,
                  };
                  return (
                    <div className="field" key={slot.key}>
                      <span>{label}</span>
                      {slot.type === 'select' ? (
                        <Select
                          {...props}
                          ariaLabel={label}
                          groups={[
                            {
                              label: '',
                              options: (slot.options ?? []).map((opt) => ({
                                value: opt.value,
                                label: resolveBlueprintOptionLabel(opt),
                              })),
                            },
                          ]}
                          onChange={change}
                        />
                      ) : slot.type === 'textarea' ? (
                        <Textarea
                          value={value}
                          placeholder={placeholder}
                          aria-label={label}
                          onChange={(e) => change(e.target.value)}
                        />
                      ) : (
                        <Input {...props} type={slot.type} onChange={(e) => change(e.target.value)} />
                      )}
                      {description && <small>{description}</small>}
                    </div>
                  );
                })}
              {row('delivery')}
            </section>
            <section data-editor-card="preview">
              <PlanPreview expr={merged.schedule} />
              <p data-testid="bp-launch-prompt-preview">{merged.prompt || slash}</p>
              <Button
                variant="ghost"
                size="sm"
                density={density}
                data-testid="bp-launch-prefill-btn"
                onClick={() => actions.onPrefillChatCommand(slash, d.profile, d.gatewayId)}
              >
                {tr('bpLaunchSlash')}
              </Button>
            </section>
          </>
        ) : (
          <>
            <section data-editor-card="content">
              {name}
              <div className="field">
                <div className="editor-mode">
                  <span>{tr('taskContent')}</span>
                  <Select
                    density={density}
                    size="sm"
                    variant="ghost"
                    align="end"
                    ariaLabel={tr('executionMode')}
                    value={d.mode}
                    groups={[
                      {
                        label: '',
                        options: [
                          { value: 'agent', label: tr('agentMode') },
                          { value: 'script_agent', label: tr('hybridMode') },
                          { value: 'script_only', label: tr('scriptMode') },
                        ],
                      },
                    ]}
                    onChange={(mode) => update({ mode: mode as Draft['mode'] })}
                  />
                </div>
                {d.mode !== 'agent' && (
                  <div className="field-row">
                    {field('scriptPathLabel', 'script', 'scripts/task.py')}
                    <div className="field">
                      <span>{tr('interpreterLabel')}</span>
                      <Select
                        density={density}
                        ariaLabel={tr('interpreterLabel')}
                        value={o.interpreter || 'auto'}
                        groups={[
                          {
                            label: '',
                            options: ['auto', 'python3', 'bash', 'node'].map((value) => ({ value, label: value })),
                          },
                        ]}
                        onChange={(v) => option({ interpreter: v === 'auto' ? null : v })}
                      />
                    </div>
                  </div>
                )}
                {d.mode !== 'script_only' && (
                  <Textarea
                    rows={3}
                    data-testid="cron-create-prompt"
                    aria-label={tr('taskContent')}
                    value={d.prompt}
                    onChange={(e) => update({ prompt: e.target.value })}
                    placeholder={tr('contentHint')}
                  />
                )}
                {job?.previewOnly && <small>{tr('previewOnly')}</small>}
              </div>
            </section>
            <section data-editor-card="execution" className="editor-rows">
              {ownerFields}
              <div className="editor-pair">
                {row('schedule')}
                {d.mode !== 'script_only' && row('skills')}
              </div>
            </section>
            <section data-editor-card="notifications" className="editor-rows">
              <div className="editor-pair">
                {row('delivery')}
                {row('failure')}
              </div>
            </section>
            <button
              type="button"
              ref={more}
              data-editor-card="advanced"
              aria-expanded={advanced}
              data-testid="automation-advanced"
              onClick={() => expand(!advanced)}
            >
              <SlidersHorizontal size={16} />
              {tr('advanced')}
              {configured > 0 && <Badge>{configured}</Badge>}
              {advanced ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </button>
            {advanced && (
              <>
                <section data-editor-card="model">
                  <h3>
                    <Layers size={16} />
                    {tr('modelCard')}
                  </h3>
                  {row('model')}
                  <div className="field-row">
                    {field('baseUrlLabel', 'base_url', 'https://api.example.com/v1')}
                    {select(
                      'thinking',
                      o.reasoning_effort ?? '',
                      [
                        ['', 'defaults'],
                        ['low', 'lowEffort'],
                        ['medium', 'mediumEffort'],
                        ['high', 'highEffort'],
                      ],
                      (v) => option({ reasoning_effort: v || null }),
                    )}
                  </div>
                  {toggle('pinModel', 'pinHint', o.pinned, (pinned) =>
                    option(pinned ? { pinned } : { pinned, model: null, provider: null }),
                  )}
                </section>
                <section data-editor-card="workspace">
                  <h3>
                    <Monitor size={16} />
                    {tr('workspaceCard')}
                  </h3>
                  {field('workdirLabel', 'workdir', '/absolute/project/path')}
                  <div className="field-row">
                    {field('monitorScript', 'monitor_script', 'watchdogs/diff.py')}
                    {field('monitorUrl', 'monitor_url', 'https://example.com/health')}
                  </div>
                </section>
                <section data-editor-card="context">
                  <h3>
                    <Link size={16} />
                    {tr('contextCard')}
                  </h3>
                  {toggle('continuityLabel', 'continuityHint', !!d.continuity, (continuity) =>
                    update({ continuity }),
                  )}
                  {toggle('sessionLabel', 'sessionHint', o.attach_to_session, (attach_to_session) =>
                    option({ attach_to_session }),
                  )}
                  <div className="editor-pair">
                    {row('upstream')}
                    {row('tools')}
                  </div>
                </section>
                <section data-editor-card="policy">
                  <h3>
                    <CalendarClock size={16} />
                    {tr('scheduleCard')}
                  </h3>
                  <div className="field-row">
                    {select(
                      'repeatLimit',
                      d.repeatMode,
                      [
                        ['unlimited', 'noLimit'],
                        ['once', 'onceOnly'],
                        ['count', 'setLimit'],
                      ],
                      (repeatMode) => update({ repeatMode }),
                    )}
                    {field('graceLabel', 'grace_minutes', '15', 'number')}
                  </div>
                  {d.repeatMode === 'count' && (
                    <label className="field">
                      {tr('runLimit')}
                      <Input
                        type="number"
                        density={density}
                        min={1}
                        data-testid="cron-create-repeat"
                        value={d.repeat}
                        onChange={(e) => update({ repeat: e.target.value })}
                      />
                    </label>
                  )}
                  <div className="field-row">
                    {select(
                      'missed',
                      String(o.catch_up ?? ''),
                      [
                        ['', 'defaults'],
                        ['true', 'catchOnce'],
                        ['false', 'skipMissed'],
                      ],
                      (v) => option({ catch_up: v === '' ? null : v === 'true' }),
                    )}
                    {select(
                      'format',
                      String(o.wrap_response ?? ''),
                      [
                        ['', 'defaults'],
                        ['true', 'withHeader'],
                        ['false', 'bodyOnly'],
                      ],
                      (v) => option({ wrap_response: v === '' ? null : v === 'true' }),
                    )}
                  </div>
                  {toggle(job ? 'pauseTask' : 'createPaused', 'pauseHint', d.paused, (paused) =>
                    update({ paused }),
                  )}
                  {d.paused && field('pausedReason', 'paused_reason', tr('reasonHint'))}
                </section>
              </>
            )}
          </>
        )}
      </div>
      <footer className="auto-footer" hidden={!!picker && !mobile}>
        <Button
          density={density}
          variant="outline"
          size="action"
          data-testid={bp ? 'bp-launch-cancel-btn' : 'cron-create-cancel-btn'}
          onClick={back}
        >
          {tr('cancel')}
        </Button>
        {bp && (
          <Button
            density={density}
            size="action"
            variant="outline"
            onClick={() => {
              update(merged);
              edit(true);
              onAdvanced();
              if (viewport.current) viewport.current.scrollTop = 0;
            }}
          >
            {tr('bpLaunchAdvanced')}
          </Button>
        )}
        <Button
          density={density}
          size="action"
          data-testid={bp ? 'bp-launch-submit-btn' : 'cron-create-submit-btn'}
          disabled={busy || !online}
          onClick={() => void submit()}
        >
          {tr(bp ? 'bpLaunchDeploy' : job ? 'save' : 'create')}
        </Button>
      </footer>
      {picker && (
        <TaskPicker
          density={density}
          actions={actions}
          kind={picker}
          draft={d}
          upstream={upstream}
          close={() => setPicker()}
          apply={(next) => {
            update(next);
            setPicker();
          }}
        />
      )}
    </>
  );
}
