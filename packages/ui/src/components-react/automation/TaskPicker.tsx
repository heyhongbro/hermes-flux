import * as React from 'react';
import {
  ArrowLeft,
  Bell,
  CalendarClock,
  Check,
  ChevronRight,
  Layers,
  Link,
  Send,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { AutomationOption, AutomationResource, CronJobItem } from '@hermes-flux/core';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Select } from '../primitives/Select.js';
import { Dialog, DialogContent, DialogTitle } from '../primitives/Dialog.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { ModelOptionRow, ModelSearchBar } from '../patterns/ModelSelector.js';
import type { AutomationDashboardActions } from './types.js';
import { channels, destination, tr, type Draft, type Density } from './workspaceModel.js';
import { ScheduleBuilder, validPlan } from './ScheduleBuilder.js';
import { formatScheduleHuman } from './scheduleLabels.js';

const labels = {
  schedule: 'scheduleLabel',
  skills: 'skillNames',
  delivery: 'channels',
  failure: 'alertTo',
  model: 'runtimeModel',
  tools: 'toolsets',
  upstream: 'upstream',
} as const;
const icons = {
  schedule: CalendarClock,
  skills: Sparkles,
  delivery: Send,
  failure: Bell,
  model: Layers,
  tools: SlidersHorizontal,
  upstream: Link,
};
export type Choice = keyof typeof labels;
function values(key: Choice, d: Draft) {
  const o = d.options;
  switch (key) {
    case 'schedule':
      return o.timezone ? [formatScheduleHuman(d.schedule), o.timezone] : [formatScheduleHuman(d.schedule)];
    case 'delivery':
      return channels(d.deliver);
    case 'failure':
      return o.failure_deliver ? [o.failure_deliver] : [];
    case 'skills':
      return o.skills;
    case 'model':
      return o.model ? [o.model] : [];
    case 'tools':
      return o.enabled_toolsets ?? [];
    case 'upstream':
      return o.context_from;
  }
}
export function ChoiceRow({
  kind,
  draft,
  upstream,
  open,
}: {
  kind: Choice;
  draft: Draft;
  upstream: readonly CronJobItem[];
  open: (k: Choice) => void;
}) {
  const Icon = icons[kind];
  const picked = values(kind, draft);
  const empty =
    kind === 'failure'
      ? 'useTargets'
      : kind === 'model'
        ? 'defaults'
        : kind === 'tools'
          ? draft.options.enabled_toolsets
            ? 'noTools'
            : 'allTools'
          : 'chooseOption';
  return (
    <button
      type="button"
      className="choice-row"
      data-picker={kind}
      data-testid={'automation-choose-' + kind}
      onClick={() => open(kind)}
    >
      <Icon size={16} />
      <span>{tr(labels[kind])}</span>
      <span className="choice-value">
        {picked.length
          ? picked.map((v, i) => (
              <span
                key={i}
                className={kind === 'delivery' ? 'task-dest' : kind === 'skills' ? 'task-skill' : undefined}
              >
                {kind === 'delivery' || kind === 'failure'
                  ? destination(v)
                  : kind === 'upstream'
                    ? (upstream.find((j) => j.jobId === v)?.name ?? v)
                    : v}
              </span>
            ))
          : tr(empty)}
      </span>
      <ChevronRight size={16} />
    </button>
  );
}

export function useOptions(
  actions: AutomationDashboardActions,
  resource: AutomationResource | undefined,
  gateway: string,
  profile: string,
  jobId?: string,
  version?: number,
) {
  const [data, set] = React.useState<{ items: AutomationOption[]; error?: string; busy?: boolean }>({ items: [] });
  const [nonce, retry] = React.useReducer((n) => n + 1, 0);
  const load = actions.readOptions;
  React.useEffect(() => {
    if (!load || !resource) return;
    let current = true;
    set({ items: [], busy: true });
    void load(resource, gateway, profile, jobId).then(
      (items) => {
        if (current) set({ items });
      },
      (err) => {
        if (current) set({ items: [], error: String(err) });
      },
    );
    return () => {
      current = false;
    };
  }, [load, resource, gateway, profile, jobId, nonce, version]);
  return { ...data, retry };
}

export function TaskPicker({
  density,
  kind,
  draft,
  upstream,
  actions,
  close,
  apply,
}: {
  density: Density;
  kind: Choice;
  draft: Draft;
  upstream: readonly CronJobItem[];
  actions: AutomationDashboardActions;
  close: () => void;
  apply: (d: Draft) => void;
}) {
  const mobile = density === 'mobile';
  const [d, set] = React.useState(draft);
  const [query, search] = React.useState('');
  const [source, filter] = React.useState('');
  const [manual, input] = React.useState('');
  const [warning, warn] = React.useState('');
  const [mode, access] = React.useState(
    !d.options.enabled_toolsets ? 'allTools' : d.options.enabled_toolsets.length ? 'chooseTools' : 'noTools',
  );
  const picked = values(kind, d);
  const delivery = kind === 'failure' || kind === 'delivery';
  const resource = kind === 'upstream' || kind === 'schedule' ? undefined : delivery ? 'delivery' : kind;
  const { items, error, busy, retry } = useOptions(actions, resource, d.gatewayId, d.profile);
  const choices: AutomationOption[] =
    kind === 'upstream'
      ? upstream.map((j) => ({ id: j.jobId, name: j.name, description: j.schedule }))
      : items.slice();
  if (delivery) {
    for (const id of ['local', 'origin', 'bot-chat', 'bot-chat:' + d.profile]) {
      if (!choices.some((c) => c.id === id)) choices.push({ id, name: destination(id) });
    }
    if (kind === 'failure') choices.unshift({ id: '', name: tr('useTargets') });
  }
  if (kind === 'model') choices.unshift({ id: '', name: tr('defaults') });
  for (const id of picked) if (!choices.some((c) => c.id === id)) choices.push({ id, name: id });
  const matching = choices.filter(
    (c) =>
      (!source || source === c.provider) &&
      [c.name, c.id, c.description, c.provider].join(' ').toLowerCase().includes(query.toLowerCase()),
  );
  function choose({ id, provider }: AutomationOption) {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    const options = { ...d.options };
    if (kind === 'model') {
      options.model = id || null;
      options.pinned = !!id;
      options.provider = provider ?? null;
    }
    if (kind === 'failure') options.failure_deliver = id || null;
    if (kind === 'skills') options.skills = next;
    if (kind === 'tools') options.enabled_toolsets = next;
    if (kind === 'upstream') options.context_from = next;
    set({ ...d, options, deliver: kind === 'delivery' ? next.join(',') : d.deliver });
    warn('');
  }
  function add() {
    const id = manual.trim();
    if (!id || /[\s,]/.test(id) || (delivery && !/^[^:]+:.+/.test(id))) return warn(tr('badAddress'));
    if (picked.includes(id)) return warn(tr('twice'));
    choose({ id, name: id });
    input('');
  }
  const valid =
    kind === 'schedule'
      ? validPlan(d.schedule)
      : kind === 'delivery'
        ? !!d.deliver
        : kind !== 'tools' || mode !== 'chooseTools' || !!picked.length;
  const heading = tr(labels[kind]);
  const title = (
    <header className="auto-bar">
      <Button density={density} variant="ghost" size="icon" aria-label={tr('back')} onClick={close}>
        <ArrowLeft size={16} />
      </Button>
      {mobile ? <DialogTitle>{heading}</DialogTitle> : <h2>{heading}</h2>}
      <small>{d.profile}</small>
    </header>
  );
  const content = (
    <div className="auto-picker" data-testid="automation-picker">
      {title}
      <div className="auto-scroll">
        {kind === 'schedule' ? (
          <ScheduleBuilder
            density={density}
            expr={d.schedule}
            zone={d.options.timezone}
            onChange={(schedule, timezone) => set({ ...d, schedule, options: { ...d.options, timezone } })}
          />
        ) : (
          <>
            {kind === 'tools' && (
              <SegmentedControl
                density={density}
                ariaLabel={tr('toolMode')}
                value={mode}
                options={(['allTools', 'noTools', 'chooseTools'] as const).map((value) => ({
                  value,
                  label: tr(value),
                }))}
                onChange={(v) => {
                  access(v);
                  set({
                    ...d,
                    options: {
                      ...d.options,
                      enabled_toolsets:
                        v === 'allTools' ? null : v === 'noTools' ? [] : (draft.options.enabled_toolsets ?? []),
                    },
                  });
                }}
              />
            )}
            {(kind !== 'tools' || mode === 'chooseTools') && (
              <>
                {kind === 'model' ? (
                  <div className="field-row">
                    <ModelSearchBar
                      value={query}
                      onChange={search}
                      placeholder={tr('findOption')}
                      density={density}
                    />
                    <Select
                      density={density}
                      value={source}
                      ariaLabel={tr('provider')}
                      groups={[
                        {
                          label: '',
                          options: [...new Set(choices.map((c) => c.provider ?? ''))].map((value) => ({
                            value,
                            label: value || tr('providerAll'),
                          })),
                        },
                      ]}
                      onChange={filter}
                    />
                  </div>
                ) : (
                  <Input
                    density={density}
                    type="search"
                    aria-label={tr('findOption')}
                    placeholder={tr('findOption')}
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                )}
                {busy && <p role="status">{tr('loading')}</p>}
                {error && (
                  <div role="alert">
                    {error}
                    <Button variant="link" density={density} onClick={retry}>
                      {tr('reload')}
                    </Button>
                  </div>
                )}
                {!busy && !matching.length && <p>{tr('noOptions')}</p>}
                <div className="option-list">
                  {matching.map((item) => {
                    const selected = item.id
                      ? picked.includes(item.id) &&
                        (kind !== 'model' || !d.options.provider || item.provider === d.options.provider)
                      : !picked.length;
                    return (
                      <button
                        type="button"
                        key={(item.provider ?? '') + ':' + item.id}
                        data-testid={'automation-option-' + item.id}
                        aria-pressed={selected}
                        className="option-item"
                        onClick={() => choose(item)}
                      >
                        {kind === 'model' && item.id ? (
                          <ModelOptionRow
                            modelId={item.id}
                            providerName={item.provider ?? ''}
                            selected={selected}
                          />
                        ) : (
                          <>
                            <span>
                              {item.id === 'local' ? tr('localDest') : item.name}
                              {item.missingHome && <small className="task-warning">{tr('homeUnset')}</small>}
                              {item.description && <small>{item.description}</small>}
                            </span>
                            {selected && <Check size={16} />}
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
                {(delivery || kind === 'upstream' || kind === 'skills' || kind === 'tools') && (
                  <div className="choice-manual">
                    <Input
                      density={density}
                      aria-label={tr('addLabel')}
                      placeholder={delivery ? 'platform:chat_id' : kind === 'upstream' ? tr('taskId') : heading}
                      value={manual}
                      onChange={(e) => input(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          add();
                        }
                      }}
                    />
                    <Button variant="outline" density={density} size="sm" onClick={add}>
                      {tr('addLabel')}
                    </Button>
                  </div>
                )}
                {warning && <p role="alert">{warning}</p>}
              </>
            )}
          </>
        )}
      </div>
      <footer className="auto-footer">
        {kind !== 'schedule' && <small>{tr('pickedCount', { n: picked.length })}</small>}
        <Button density={density} size="action" variant="outline" onClick={close}>
          {tr('cancel')}
        </Button>
        <Button
          density={density}
          size="action"
          data-testid="automation-apply"
          disabled={!valid}
          onClick={() => apply(d)}
        >
          {tr('done')}
        </Button>
      </footer>
    </div>
  );
  return mobile ? (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent
        portal={false}
        mobileSheet
        surface="card"
        aria-describedby={undefined}
        className="auto-ds auto-sheet"
      >
        {content}
      </DialogContent>
    </Dialog>
  ) : (
    content
  );
}
