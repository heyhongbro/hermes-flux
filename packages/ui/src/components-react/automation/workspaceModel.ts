import {
  automationJobKey,
  cronOptions,
  type BlueprintItem,
  type CronJobItem,
  type CronJobCreateDraft,
  type CronOptions,
} from '@hermes-flux/core';
import { t, type I18nKey } from '../../i18n/index.js';
import type { AutomationDashboardSnapshot } from './types.js';
import { resolveBlueprintText } from './scheduleLabels.js';

export type Label = I18nKey extends infer Key ? (Key extends `automation.ds.${infer Text}` ? Text : never) : never;
export const tr = (key: Label, params?: Record<string, string | number>) => t(`automation.ds.${key}`, params);
export type Density = 'desktop' | 'mobile';
export type Draft = CronJobCreateDraft & {
  gatewayId: string;
  options: CronOptions;
  mode: 'agent' | 'script_agent' | 'script_only';
  paused: boolean;
  repeatMode: string;
  deliver: string;
};
export const channels = (value: string) =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
export const destination = (token: string) => {
  const [channel, ...rest] = token.split(':');
  const label =
    channel === 'local'
      ? tr('localDest')
      : channel === 'origin'
        ? tr('originDest')
        : channel === 'bot-chat'
          ? tr('botChat')
          : channel.charAt(0).toUpperCase() + channel.slice(1);
  return [label, ...rest].join(' ');
};
export function profiles(snapshot: AutomationDashboardSnapshot, id?: string) {
  const list = snapshot.profiles.filter((p) => !id || !p.gatewayId || id === p.gatewayId);
  return list.length
    ? [...new Map(list.map((p) => [p.id, p])).values()]
    : [{ id: 'default', displayName: 'Default' }];
}
export function gatewayLabel(s: AutomationDashboardSnapshot, id?: string) {
  const name = s.gateways?.find((g) => g.id === id)?.name;
  if (!name) return id ?? '';
  return s.gateways?.some((g) => g.id !== id && g.name === name) ? name + ' · ' + id : name;
}
export function owners(s: AutomationDashboardSnapshot, j: CronJobItem) {
  return [
    gatewayLabel(s, j.gatewayId),
    profiles(s, j.gatewayId).find((p) => p.id === j.profile)?.displayName ?? j.profile,
  ];
}
export function isRunning(s: AutomationDashboardSnapshot, job: CronJobItem) {
  const phase = s.runStatesByJobId[automationJobKey(job)]?.phase;
  return ['claimed', 'running', 'queued', 'submitting'].includes(job.live || phase || '');
}
export function visibleJobs(s: AutomationDashboardSnapshot) {
  return s.jobsState.status === 'ready' ? s.jobsState.data : [];
}
export function makeDraft(s: AutomationDashboardSnapshot, j?: CronJobItem, bp?: BlueprintItem): Draft {
  const online = s.gateways?.filter((g) => g.enabled && g.status === 'connected') ?? [];
  const gatewayId =
    j?.gatewayId ?? bp?.gatewayId ?? (online.find((g) => g.id === s.selectedGatewayId) ?? online[0])?.id ?? '';
  const list = profiles(s, gatewayId).filter((p) => !bp?.availableProfiles || bp.availableProfiles.includes(p.id));
  const profile =
    j?.profile ??
    (list.find((p) => p.id === s.profileFilter) ?? list[0])?.id ??
    bp?.availableProfiles?.[0] ??
    'default';
  const repeat =
    String(j?.repeat ?? '')
      .split('/')
      .pop()
      ?.trim() ?? '';
  const options =
    j?.options ??
    cronOptions({ skills: bp?.skills ?? j?.skills, script: j?.script, model: j?.model, provider: j?.provider });
  return {
    gatewayId,
    profile,
    name: j?.name ?? (bp ? resolveBlueprintText(bp).title : ''),
    mode: j?.noAgent ? 'script_only' : j?.script ? 'script_agent' : 'agent',
    paused: j ? !j.enabled : false,
    prompt: j?.promptFull ?? '',
    schedule: j?.schedule ?? 'every 30m',
    deliver: j?.deliver || bp?.defaultDeliver || 'local',
    continuity: j?.continuity ?? bp?.defaultContinuity ?? false,
    repeatMode: Number(repeat) > 1 ? 'count' : repeat === '1' ? 'once' : 'unlimited',
    repeat,
    options,
  };
}
export function compileBlueprint(item: BlueprintItem, values: Record<string, string>) {
  const [hour, minute] = (values.time || '08:00').split(':');
  const day = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].indexOf(values.day);
  const dow =
    day >= 0
      ? String(day)
      : values.recurrence === 'weekdays'
        ? '1-5'
        : values.recurrence === 'weekends'
          ? '0,6'
          : '*';
  const vars: Record<string, string> = {
    ...values,
    hour: String(Number(hour)),
    minute: String(Number(minute)),
    dow,
  };
  const fill = (s: string) => s.replace(/\{\{?(\w+)\}\}?/g, (_, key: string) => vars[key] ?? '');
  return { schedule: fill(item.defaultSchedule), prompt: fill(resolveBlueprintText(item).promptTemplate) };
}
export function buildDraft(d: Draft): CronJobCreateDraft {
  const options = {
    ...d.options,
    no_agent: d.mode === 'script_only',
    paused_reason: d.paused ? d.options.paused_reason : null,
  };
  if (d.mode === 'agent') {
    options.script = null;
    options.interpreter = null;
  }
  if (options.no_agent) options.skills = [];
  const prompt = options.no_agent ? '' : d.prompt.trim();
  const name = d.name.trim() || prompt.slice(0, 24) || options.skills[0] || options.script || '';
  return {
    gatewayId: d.gatewayId,
    profile: d.profile,
    name,
    prompt,
    options,
    schedule: d.schedule,
    deliver: d.deliver,
    paused: d.paused,
    continuity: d.continuity,
    repeat: d.repeatMode === 'count' ? d.repeat : d.repeatMode === 'once' ? '1' : '',
  };
}
