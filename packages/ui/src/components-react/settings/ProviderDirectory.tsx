import * as React from 'react';
import type { ProviderView } from '@hermes-flux/core';
import { ChevronRight, Search } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { cn } from '../../lib/utils.js';
import type { FluxDensity } from '../../tokens/flux.js';
import { Badge } from '../primitives/Badge.js';
import { Input } from '../primitives/Input.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { ProviderVendorIcon } from '../patterns/ModelSelector.js';
import { SettingsSectionHeading } from './SettingsSectionHeading.js';

function AvailabilityDot({ availability }: { availability: ProviderView['availability'] }): React.ReactElement {
  const tone =
    availability === 'active'
      ? 'bg-success'
      : availability === 'ready'
        ? 'bg-success/70'
        : availability === 'error'
          ? 'bg-destructive'
          : 'bg-faint';
  const label =
    availability === 'active'
      ? t('settings.providerAvailabilityActive')
      : availability === 'ready'
        ? t('settings.providerAvailabilityReady')
        : availability === 'error'
          ? t('settings.providerAvailabilityError')
          : t('settings.providerAvailabilityNotConfigured');
  return (
    <Tooltip content={label} placement="top">
      <span
        className={`mt-1 size-2 shrink-0 rounded-full ${tone}`}
        role="img"
        aria-label={label}
      />
    </Tooltip>
  );
}

export function describeDetail(view: ProviderView): string {
  if (view.kind === 'custom') return '';
  if (view.detail === 'deviceCode') return '';
  if (view.detail === 'externalCli') return '';
  return view.detail
    .split(' · ')
    .map((part) => part.trim())
    .filter((part) => part && !isEndpointLocation(part))
    .join(' · ');
}

/** 像 URL 或文件路径的片段：列表行不承担"配置在哪"的展示职责。 */
function isEndpointLocation(text: string): boolean {
  return /^(https?|wss?|ftp|file):/i.test(text)
    || text.startsWith('/')
    || text.startsWith('~/')
    || text.startsWith('.\\')
    || text.startsWith('./')
    || text.startsWith('..\\')
    || text.startsWith('../')
    || text.startsWith('\\\\')
    || /^[A-Za-z]:[\\/]/.test(text);
}


export function resolveProviderAvailabilityBadge(availability: ProviderView['availability']): {
  variant: 'success' | 'info' | 'destructive' | 'secondary';
  label: string;
} {
  if (availability === 'active') {
    return { variant: 'success', label: t('settings.providerAvailabilityActive') };
  }
  if (availability === 'ready') {
    return { variant: 'info', label: t('settings.providerAvailabilityReady') };
  }
  if (availability === 'error') {
    return { variant: 'destructive', label: t('settings.providerAvailabilityError') };
  }
  return { variant: 'secondary', label: t('settings.providerAvailabilityNotConfigured') };
}

export function ProviderMark({
  view,
  showDot = true,
}: {
  view: Pick<ProviderView, 'id' | 'name'> & Partial<Pick<ProviderView, 'availability'>>;
  showDot?: boolean;
}): React.ReactElement {
  return <span className="flux-resource-icon">
    <ProviderVendorIcon providerSlug={view.id} providerName={view.name} size={20}
      suppressBadge={!/^[\p{L}\p{N}]/u.test(view.name.trim())} />
    {showDot && view.availability && <AvailabilityDot availability={view.availability} />}
  </span>;
}

export function scopeLabel(view: ProviderView): string {
  const enabled = view.agents.filter(a => a.state === 'ready' || a.state === 'active').length;
  const total = view.agents.length;
  return enabled && enabled === total ? t('settings.providerBindingScopeAll')
    : t('settings.providerBindingScopeCount', { enabled, total });
}

export type DirectoryTab = 'providers' | 'models';

export function DirectoryTools({ views, density, tab, setTab, query, setQuery, action }: {
  views: readonly ProviderView[];
  density: FluxDensity;
  tab: DirectoryTab;
  setTab: (tab: DirectoryTab) => void;
  query: string;
  setQuery: (query: string) => void;
  action: React.ReactNode;
}): React.ReactElement | null {
  if (density === 'mobile') return null;
  return <>
    <FilterTabs<DirectoryTab> className="h-10" value={tab} onChange={setTab} ariaLabel={t('settings.sectionProviders')}
      density={density} align="start" hairline trailing={action}
      options={[
        { id: 'providers', label: t('directory.providers'), count: views.length, testId: 'directory-providers' },
        { id: 'models', label: t('directory.models'), count: views.reduce((n,v) => n + v.models.length, 0), testId: 'directory-models' },
      ]} />
    <div className="relative flex items-center">
      <Search size={16} aria-hidden className="pointer-events-none absolute left-3 text-muted-foreground" />
      <Input type="search" density={density} className="pl-9" value={query} onChange={event => setQuery(event.target.value)}
        data-testid="provider-search-input" aria-label={t('flow.providerSearch')} placeholder={t('flow.providerSearch')} />
    </div>
  </>;
}

export function ProviderDirectory({ views, density, tab, query, open }: {
  views: readonly ProviderView[];
  density: FluxDensity;
  tab: DirectoryTab;
  query: string;
  open: (view: ProviderView) => void;
}): React.ReactElement {
  const needle = query.trim().toLowerCase();
  const matches = (s: string) => s.toLowerCase().includes(needle);
  const results = views.flatMap(view => {
    const match = matches(view.name) || matches(view.id);
    const models = match ? view.models : view.models.filter(id => matches(id) || matches(presentModel(id,view.name).name));
    if (!match && !models.length) return [];
    return [{view, models, match}];
  });
  if (density === 'mobile') {
    const mobileGroups = (['subscription', 'custom'] as const).map((kind) => ({
      key: kind,
      title: t(kind === 'subscription' ? 'directory.subscriptions' : 'directory.custom'),
      items: results.filter(({ view }) => view.kind === kind),
    }));
    if (!mobileGroups.some((g) => g.items.length)) {
      return <EmptyState size="compact" title={t(needle ? 'flow.noMatch' : 'settings.providersEmpty')} />;
    }
    return (
      <div className="flex flex-col gap-5">
        {mobileGroups.map((group) => !group.items.length ? null : (
          <section key={group.key} className="flex min-w-0 flex-col gap-2">
            <SettingsSectionHeading density="mobile" title={group.title} meta={group.items.length} />
            <div className="flex flex-col gap-2">
              {group.items.map(({ view, models, match }) => {
                const badge = resolveProviderAvailabilityBadge(view.availability);
                const isError = view.availability === 'error';
                const errorDetail = isError ? view.agents.find((a) => a.state === 'error')?.detail?.trim() : undefined;
                const matchedText = needle && !match && models.length > 0
                  ? [
                      models
                        .slice(0, 2)
                        .map((id) => {
                          const displayName = presentModel(id, view.name).name;
                          return displayName.toLowerCase().includes(needle) ? displayName : id;
                        })
                        .join(' · '),
                      view.models.length > 1 ? t('settings.providerModels', { count: view.models.length }) : '',
                    ].filter(Boolean).join(' · ')
                  : '';
                const subtitle = matchedText
                  || (isError ? errorDetail || scopeLabel(view) : '')
                  || [
                    view.models.length > 0 ? t('settings.providerModels', { count: view.models.length }) : describeDetail(view),
                    scopeLabel(view),
                  ].filter(Boolean).join(' · ');
                return (
                  <button
                    key={view.key}
                    type="button"
                    className="provider-card"
                    data-density="mobile"
                    data-provider-key={view.key}
                    data-testid={`provider-manage-${view.id}`}
                    onClick={() => open(view)}
                  >
                    <ProviderMark view={view} showDot={false} />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <strong className="min-w-0 truncate text-section font-semibold text-foreground">{view.name}</strong>
                        <Badge variant={badge.variant} size="status" className="shrink-0">
                          {badge.label}
                        </Badge>
                      </span>
                      <span
                        className={cn(
                          'mt-1 block truncate text-aux tabular-nums',
                          isError && !matchedText ? 'text-destructive' : 'text-muted-foreground',
                        )}
                      >
                        {subtitle}
                      </span>
                    </span>
                    <ChevronRight size={16} aria-hidden className="shrink-0 text-muted-foreground" />
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    );
  }
  const groups = tab === 'providers'
    ? (['subscription','custom'] as const).map(kind => ({
      key: kind, title: t(kind === 'subscription' ? 'directory.subscriptions' : 'directory.custom'),
      rows: results.filter(({view}) => view.kind === kind).map(({view,models,match}) => ({
        view, id: '', title: view.name, subtitle: !match ? presentModel(models[0],view.name).name :
          [describeDetail(view),t('settings.providerModels',{count: models.length})].filter(Boolean).join(' · '),
      })),
    }))
    : results.map(({view,models}) => ({
      key: view.key, title: view.name,
      rows: models.map(id => ({ view, id, title: presentModel(id,view.name).name, subtitle: id })),
    }));
  if (!groups.some(g => g.rows.length)) return <EmptyState size="compact" title={t(needle ? 'flow.noMatch' : 'settings.providerNoModels')} />;
  return <div className="mt-1 flex flex-col gap-8">
    {groups.map(group => !group.rows.length ? null : (
      <section key={group.key} className="flex min-w-0 flex-col gap-2">
        <SettingsSectionHeading density={density} title={group.title} meta={group.rows.length} />
        <div className="provider-group">
          {group.rows.map(({view,id,title,subtitle}) => (
            <button key={id || view.key} type="button" className="provider-line" data-density={density} data-provider-key={view.key}
              data-testid={id ? `provider-model-${view.id}-${id}` : `provider-manage-${view.id}`} onClick={() => open(view)}>
              <ProviderMark view={view} />
              <span className="min-w-0 flex-1">
                <strong className="block truncate font-semibold">{title}</strong>
                <span className="mt-1 block truncate text-aux text-muted-foreground">{title === subtitle ? view.name : subtitle}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1 text-aux tabular-nums text-muted-foreground">
                {id ? <span className="max-w-20 truncate">{view.name}</span> : scopeLabel(view)}<ChevronRight size={16} aria-hidden />
              </span>
            </button>
          ))}
        </div>
      </section>
    ))}
  </div>;
}
