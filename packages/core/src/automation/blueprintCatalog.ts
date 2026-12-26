/**
 * 自动化蓝图目录、内置模板、槽位校验与提示词编译 (packages/core/src/automation/blueprintCatalog.ts)
 *
 * 【设计意图 (Why)】
 *   支持「网关原生蓝图 REST 目录 + 内置精选蓝图」双层合并：
 *   当网关提供 `/api/cron/blueprints`（或 `/api/blueprints`）时，以 `slug` 为主键覆盖内置模板；
 *   当旧版网关暂未提供该 REST 端点（404/405/501）时，内置蓝图仍可独立填写槽位并创建 Cron 任务，
 *   同时明确标注来源为 `builtin` 还是 `gateway`。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / 零 React；
 *   - 内置蓝图通过 `titleKey` / `descriptionKey` / `promptTemplateKey` 接入全端 i18n。
 */

import type {
  BlueprintCategory,
  BlueprintItem,
  BlueprintSlotDef,
  BlueprintSlotOption,
  BlueprintSlotType,
} from './types.js';

export const BUILTIN_BLUEPRINTS: readonly BlueprintItem[] = Object.freeze([
  {
    slug: 'morning-brief',
    category: 'briefing',
    origin: 'builtin',
    titleKey: 'automation.bp.morningBriefTitle',
    descriptionKey: 'automation.bp.morningBriefDesc',
    defaultSchedule: '0 8 * * 1-5',
    defaultDeliver: 'origin',
    defaultContinuity: false,
    promptTemplateKey: 'automation.bp.morningBriefPrompt',
    tags: ['daily', 'digest'],
    slots: [
      {
        key: 'focus',
        type: 'text',
        required: true,
        defaultValue: 'GitHub, Calendar, Priority Alerts',
        labelKey: 'automation.bp.slotFocusLabel',
        placeholderKey: 'automation.bp.slotFocusPlaceholder',
      },
      {
        key: 'tone',
        type: 'select',
        defaultValue: 'concise',
        labelKey: 'automation.bp.slotToneLabel',
        options: [
          { value: 'concise', labelKey: 'automation.bp.optConcise' },
          { value: 'detailed', labelKey: 'automation.bp.optDetailed' },
          { value: 'executive', labelKey: 'automation.bp.optExecutive' },
        ],
      },
      {
        key: 'timezone',
        type: 'text',
        defaultValue: 'Asia/Shanghai',
        labelKey: 'automation.bp.slotTimezoneLabel',
        placeholderKey: 'automation.bp.slotTimezonePlaceholder',
      },
    ],
  },
  {
    slug: 'pr-triage',
    category: 'engineering',
    origin: 'builtin',
    titleKey: 'automation.bp.prTriageTitle',
    descriptionKey: 'automation.bp.prTriageDesc',
    defaultSchedule: '0 9 * * 1-5',
    defaultDeliver: 'origin',
    defaultContinuity: false,
    promptTemplateKey: 'automation.bp.prTriagePrompt',
    tags: ['git', 'review'],
    slots: [
      {
        key: 'repo',
        type: 'text',
        required: true,
        defaultValue: '.',
        labelKey: 'automation.bp.slotRepoLabel',
        placeholderKey: 'automation.bp.slotRepoPlaceholder',
      },
      {
        key: 'checks',
        type: 'select',
        defaultValue: 'ci-and-diff',
        labelKey: 'automation.bp.slotChecksLabel',
        options: [
          { value: 'ci-and-diff', labelKey: 'automation.bp.optCiAndDiff' },
          { value: 'security-only', labelKey: 'automation.bp.optSecurityOnly' },
          { value: 'stale-prs', labelKey: 'automation.bp.optStalePrs' },
        ],
      },
    ],
  },
  {
    slug: 'nightly-audit',
    category: 'engineering',
    origin: 'builtin',
    titleKey: 'automation.bp.nightlyAuditTitle',
    descriptionKey: 'automation.bp.nightlyAuditDesc',
    defaultSchedule: '0 2 * * *',
    defaultDeliver: 'local',
    defaultContinuity: false,
    promptTemplateKey: 'automation.bp.nightlyAuditPrompt',
    tags: ['tests', 'security'],
    slots: [
      {
        key: 'workspace',
        type: 'text',
        required: true,
        defaultValue: '.',
        labelKey: 'automation.bp.slotWorkspaceLabel',
        placeholderKey: 'automation.bp.slotWorkspacePlaceholder',
      },
      {
        key: 'command',
        type: 'text',
        defaultValue: 'npm test',
        labelKey: 'automation.bp.slotCommandLabel',
        placeholderKey: 'automation.bp.slotCommandPlaceholder',
      },
    ],
  },
  {
    slug: 'weekly-digest',
    category: 'briefing',
    origin: 'builtin',
    titleKey: 'automation.bp.weeklyDigestTitle',
    descriptionKey: 'automation.bp.weeklyDigestDesc',
    defaultSchedule: '0 17 * * 5',
    defaultDeliver: 'origin',
    defaultContinuity: true,
    promptTemplateKey: 'automation.bp.weeklyDigestPrompt',
    tags: ['weekly', 'summary'],
    slots: [
      {
        key: 'scope',
        type: 'text',
        required: true,
        defaultValue: 'git commits, completed tasks, blockers',
        labelKey: 'automation.bp.slotScopeLabel',
        placeholderKey: 'automation.bp.slotScopePlaceholder',
      },
      {
        key: 'audience',
        type: 'select',
        defaultValue: 'team',
        labelKey: 'automation.bp.slotAudienceLabel',
        options: [
          { value: 'personal', labelKey: 'automation.bp.optPersonal' },
          { value: 'team', labelKey: 'automation.bp.optTeam' },
          { value: 'stakeholders', labelKey: 'automation.bp.optStakeholders' },
        ],
      },
    ],
  },
  {
    slug: 'dep-watch',
    category: 'monitoring',
    origin: 'builtin',
    titleKey: 'automation.bp.depWatchTitle',
    descriptionKey: 'automation.bp.depWatchDesc',
    defaultSchedule: '0 9 * * 1',
    defaultDeliver: 'origin',
    defaultContinuity: false,
    promptTemplateKey: 'automation.bp.depWatchPrompt',
    tags: ['dependencies', 'cve'],
    slots: [
      {
        key: 'ecosystem',
        type: 'select',
        defaultValue: 'npm',
        labelKey: 'automation.bp.slotEcosystemLabel',
        options: [
          { value: 'npm', label: 'npm / Node.js' },
          { value: 'pip', label: 'pip / Python' },
          { value: 'cargo', label: 'Cargo / Rust' },
          { value: 'all', labelKey: 'automation.bp.optAllEcosystems' },
        ],
      },
      {
        key: 'severity',
        type: 'select',
        defaultValue: 'high',
        labelKey: 'automation.bp.slotSeverityLabel',
        options: [
          { value: 'critical', labelKey: 'automation.bp.optCritical' },
          { value: 'high', labelKey: 'automation.bp.optHighPlus' },
          { value: 'all', labelKey: 'automation.bp.optAllFindings' },
        ],
      },
    ],
  },
  {
    slug: 'web-monitor',
    category: 'monitoring',
    origin: 'builtin',
    titleKey: 'automation.bp.webMonitorTitle',
    descriptionKey: 'automation.bp.webMonitorDesc',
    defaultSchedule: '0 * * * *',
    defaultDeliver: 'origin',
    defaultContinuity: true,
    promptTemplateKey: 'automation.bp.webMonitorPrompt',
    tags: ['uptime', 'watch'],
    slots: [
      {
        key: 'target',
        type: 'text',
        required: true,
        defaultValue: '',
        labelKey: 'automation.bp.slotTargetLabel',
        placeholderKey: 'automation.bp.slotTargetPlaceholder',
      },
      {
        key: 'condition',
        type: 'text',
        required: true,
        defaultValue: 'status != 200 or significant content diff',
        labelKey: 'automation.bp.slotConditionLabel',
        placeholderKey: 'automation.bp.slotConditionPlaceholder',
      },
    ],
  },
  {
    slug: 'memory-distill',
    category: 'knowledge',
    origin: 'builtin',
    titleKey: 'automation.bp.memoryDistillTitle',
    descriptionKey: 'automation.bp.memoryDistillDesc',
    defaultSchedule: '0 3 * * 0',
    defaultDeliver: 'local',
    defaultContinuity: true,
    promptTemplateKey: 'automation.bp.memoryDistillPrompt',
    tags: ['memory', 'skills'],
    slots: [
      {
        key: 'window_days',
        type: 'number',
        defaultValue: '7',
        labelKey: 'automation.bp.slotWindowDaysLabel',
        placeholderKey: 'automation.bp.slotWindowDaysPlaceholder',
      },
      {
        key: 'goal',
        type: 'textarea',
        defaultValue: 'Extract reusable procedures, project conventions, and recurring fixes',
        labelKey: 'automation.bp.slotGoalLabel',
        placeholderKey: 'automation.bp.slotGoalPlaceholder',
      },
    ],
  },
  {
    slug: 'custom-routine',
    category: 'custom',
    origin: 'builtin',
    titleKey: 'automation.bp.customRoutineTitle',
    descriptionKey: 'automation.bp.customRoutineDesc',
    defaultSchedule: '0 9 * * *',
    defaultDeliver: 'origin',
    defaultContinuity: false,
    promptTemplateKey: 'automation.bp.customRoutinePrompt',
    tags: ['custom', 'prompt'],
    slots: [
      {
        key: 'instruction',
        type: 'textarea',
        required: true,
        defaultValue: '',
        labelKey: 'automation.bp.slotInstructionLabel',
        placeholderKey: 'automation.bp.slotInstructionPlaceholder',
      },
      {
        key: 'output_format',
        type: 'select',
        defaultValue: 'markdown',
        labelKey: 'automation.bp.slotOutputFormatLabel',
        options: [
          { value: 'markdown', label: 'Markdown' },
          { value: 'bullets', labelKey: 'automation.bp.optBullets' },
          { value: 'json', label: 'JSON' },
        ],
      },
    ],
  },
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeCategory(raw: unknown): BlueprintCategory {
  const val = readStr(raw).toLowerCase();
  if (val === 'briefing' || val === 'digest' || val === 'report') return 'briefing';
  if (val === 'engineering' || val === 'dev' || val === 'code' || val === 'ci') return 'engineering';
  if (val === 'monitoring' || val === 'alert' || val === 'watch') return 'monitoring';
  if (val === 'knowledge' || val === 'memory' || val === 'learning') return 'knowledge';
  return 'custom';
}

function normalizeSlotType(raw: unknown): BlueprintSlotType {
  const val = readStr(raw).toLowerCase();
  if (val === 'textarea' || val === 'multiline') return 'textarea';
  if (val === 'select' || val === 'enum' || val === 'choice') return 'select';
  if (val === 'number' || val === 'int' || val === 'integer') return 'number';
  if (val === 'time') return 'time';
  return 'text';
}

function normalizeSlotOptions(raw: unknown): BlueprintSlotOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: BlueprintSlotOption[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ value: item.trim(), label: item.trim() });
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const value = readStr(rec.value) || readStr(rec.id);
    if (!value) continue;
    out.push({
      value,
      label: readStr(rec.label) || value,
    });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeSlots(raw: unknown): BlueprintSlotDef[] {
  if (!Array.isArray(raw)) return [];
  const out: BlueprintSlotDef[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const key = readStr(rec.key) || readStr(rec.name) || readStr(rec.id);
    if (!key) continue;
    const options = normalizeSlotOptions(rec.options ?? rec.choices);
    const type = options && !rec.type ? 'select' : normalizeSlotType(rec.type);
    const defaultRaw = rec.default ?? rec.defaultValue;
    const defaultValue =
      typeof defaultRaw === 'string'
        ? defaultRaw
        : typeof defaultRaw === 'number'
          ? String(defaultRaw)
          : undefined;
    out.push({
      key,
      type,
      required: Boolean(rec.required),
      defaultValue,
      label: readStr(rec.label) || key,
      placeholder: readStr(rec.placeholder) || undefined,
      description: readStr(rec.description) || undefined,
      options,
    });
  }
  return out;
}

export function normalizeGatewayBlueprints(raw: unknown): BlueprintItem[] {
  const root = asRecord(raw);
  const rawList = Array.isArray(raw)
    ? raw
    : root && Array.isArray(root.blueprints)
      ? root.blueprints
      : root && Array.isArray(root.items)
        ? root.items
        : root && Array.isArray(root.catalog)
          ? root.catalog
          : [];

  const out: BlueprintItem[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const slug = readStr(rec.key) || readStr(rec.slug) || readStr(rec.name) || readStr(rec.id);
    if (!slug) continue;
    const lowerSlug = slug.toLowerCase();
    if (seen.has(lowerSlug)) continue;
    seen.add(lowerSlug);

    const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => readStr(t)).filter(Boolean) : undefined;

    out.push({
      slug,
      category: normalizeCategory(rec.category),
      origin: 'gateway',
      title: readStr(rec.title) || readStr(rec.display_name) || slug,
      description: readStr(rec.description) || readStr(rec.summary) || '',
      defaultSchedule: readStr(rec.default_schedule) || readStr(rec.schedule) || '0 9 * * *',
      defaultDeliver: readStr(rec.default_deliver) || readStr(rec.deliver) || undefined,
      defaultContinuity: Boolean(rec.continuity ?? rec.default_continuity),
      promptTemplate: readStr(rec.prompt_template) || readStr(rec.prompt) || '',
      ...(rec.key
        ? {
            nativeKey: slug,
            plugin: readStr(rec.plugin),
            group: readStr(rec.category),
            skills: Array.isArray(rec.skills) ? rec.skills.map(readStr) : [],
          }
        : {}),
      slots: normalizeSlots(
        rec.slots ??
          (Array.isArray(rec.fields)
            ? rec.fields.map((raw) => {
                const f = asRecord(raw);
                return (
                  f && {
                    ...f,
                    description: f.help,
                    required: !f.optional,
                    type: Array.isArray(f.options) && f.options.length ? 'select' : f.type,
                  }
                );
              })
            : []),
      ),
      tags,
    });
  }

  return out;
}

export function mergeBlueprintCatalog(
  gatewayItems: readonly BlueprintItem[],
  builtinItems: readonly BlueprintItem[] = BUILTIN_BLUEPRINTS,
): BlueprintItem[] {
  const merged: BlueprintItem[] = [];
  const seen = new Set<string>();
  for (const gw of gatewayItems) {
    const key = gw.slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(gw);
  }
  for (const bi of builtinItems) {
    const key = bi.slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(bi);
  }
  return merged;
}

export function createInitialSlotValues(slots: readonly BlueprintSlotDef[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const slot of slots) {
    values[slot.key] = slot.defaultValue ?? '';
  }
  return values;
}

export function validateBlueprintSlots(
  slots: readonly BlueprintSlotDef[],
  values: Readonly<Record<string, string>>,
): { readonly valid: boolean; readonly missingKeys: string[] } {
  const missingKeys: string[] = [];
  for (const slot of slots) {
    const val = (values[slot.key] ?? '').trim();
    if (slot.required && !val) {
      missingKeys.push(slot.key);
    }
  }
  return {
    valid: missingKeys.length === 0,
    missingKeys,
  };
}

export function renderBlueprintPrompt(
  template: string,
  slots: readonly BlueprintSlotDef[],
  values: Readonly<Record<string, string>>,
): string {
  const effectiveMap = new Map<string, string>();
  for (const slot of slots) {
    const val = (values[slot.key] ?? slot.defaultValue ?? '').trim();
    effectiveMap.set(slot.key, val);
  }
  for (const [k, v] of Object.entries(values)) {
    if (!effectiveMap.has(k)) effectiveMap.set(k, v.trim());
  }

  let output = template;
  for (const [key, val] of effectiveMap.entries()) {
    const token = new RegExp(`\\{\\{\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g');
    output = output.replace(token, val);
  }
  return output.trim();
}

function formatSlashArgValue(raw: string): string {
  if (!raw) return '""';
  if (/[\s"'=]/.test(raw)) {
    return `"${raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return raw;
}

export function buildBlueprintSlashCommand(
  slug: string,
  slots: readonly BlueprintSlotDef[],
  values: Readonly<Record<string, string>>,
  scheduleOverride?: string,
): string {
  const parts = [`/blueprint ${slug.trim()}`];
  for (const slot of slots) {
    const val = (values[slot.key] ?? slot.defaultValue ?? '').trim();
    if (!val) continue;
    parts.push(`${slot.key}=${formatSlashArgValue(val)}`);
  }
  const sched = scheduleOverride?.trim();
  if (sched) {
    parts.push(`schedule=${formatSlashArgValue(sched)}`);
  }
  return parts.join(' ');
}

export function filterBlueprints(
  items: readonly BlueprintItem[],
  filter: {
    readonly query?: string;
    readonly category?: 'all' | BlueprintCategory;
  },
  resolveText?: (item: BlueprintItem) => { readonly title: string; readonly description: string },
): BlueprintItem[] {
  const needle = (filter.query || '').trim().toLowerCase();
  const category = filter.category ?? 'all';
  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (!needle) return true;
    const resolved = resolveText ? resolveText(item) : null;
    const haystack = [
      item.slug,
      resolved?.title ?? item.title ?? '',
      resolved?.description ?? item.description ?? '',
      ...(item.tags ?? []),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(needle);
  });
}
