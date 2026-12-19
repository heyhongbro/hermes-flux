import * as React from 'react';
import { Server } from 'lucide-react';
import { t } from '../../i18n/index.js';
import type { FluxDensity } from '../../tokens/flux.js';
import { ListRow } from '../primitives/ListRow.js';
import { EmptyState } from './EmptyState.js';
import { GatewaySwitcher, resolveGatewayStatusVisual, type GatewaySwitcherItem } from './GatewaySwitcher.js';

export interface GatewayResource {
  readonly gatewayId: string;
  /** Stable resource key within this gateway, including channel/profile when needed. */
  readonly id: string;
  readonly label: string;
  readonly icon?: React.ReactNode;
}

/** Never rely on a URL to distinguish otherwise identical sources. */
function sources(gateways: readonly GatewaySwitcherItem[]) {
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of gateways) {
    if (ids.has(id)) duplicates.add(id);
    if (id.trim()) ids.add(id);
  }
  const unique = gateways.filter(g => ids.has(g.id) && !duplicates.has(g.id));
  const counts = new Map<string, number>();
  for (const g of unique) counts.set(g.name, (counts.get(g.name) ?? 0) + 1);
  const ordinal = new Map([...ids].sort().map((id,i) => [id, i+1]));
  return unique.map(g => ({
    ...g, url: '', status: g.enabled ? g.status : 'disabled' as const,
    name: counts.get(g.name) === 1 ? g.name : ordinal.get(g.id) + ' · ' + g.name,
  }));
}

function Source({ gateway }: { gateway?: GatewaySwitcherItem }) {
  const status = gateway ? t(resolveGatewayStatusVisual(gateway.status).labelKey) : t('flux.unavailable');
  return (
    <span className="flex min-w-0 max-w-36 items-center gap-1 text-aux text-muted-foreground" title={gateway ? gateway.name + ' · ' + status : status}>
      <Server size={14} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{gateway?.name ?? status}</span>
      {gateway && gateway.status !== 'connected' && <span className="shrink-0">{status}</span>}
    </span>
  );
}

/** The parent supplies an already ordered list. The callback receives the original, scoped record. */
export function GatewayResources<T extends GatewayResource>({ gateways, resources, onOpen }: {
  gateways: readonly GatewaySwitcherItem[];
  resources: readonly T[];
  onOpen: (resource: T) => void;
}): React.ReactElement {
  const byId = new Map(sources(gateways).map(g => [g.id, g]));
  if (!resources.length) return <EmptyState size="compact" title={t('flux.noResources')} />;
  return (
    <div data-pattern="gateway-resources">
      {resources.map(row => {
        const gateway = byId.get(row.gatewayId);
        return (
          <ListRow key={JSON.stringify([row.gatewayId,row.id])} leading={row.icon}
            trailing={<Source gateway={gateway} />} disabled={gateway?.status !== 'connected'}
            onClick={() => onOpen(row)}>{row.label}</ListRow>
        );
      })}
    </div>
  );
}

export type GatewayScopeProps = {
  gateways: readonly GatewaySwitcherItem[];
  density?: FluxDensity;
  children: (gateway: GatewaySwitcherItem) => React.ReactNode;
} & (
  | { mode: 'bound'; selectedGatewayId: string }
  | { mode: 'selected'; selectedGatewayId?: string; presentation?: 'segments' | 'menu';
      onSelectGateway: (id: string) => void; 'data-testid'?: string }
);

/** The selected source is owned by the caller. A stale selection never implicitly authorizes a different source. */
export function GatewayScope(props: GatewayScopeProps): React.ReactElement {
  const choices = sources(props.gateways);
  const source = choices.find(g => g.id === props.selectedGatewayId);
  const active = source?.status === 'connected' ? props.gateways.find(g => g.id === source.id) : undefined;
  return (
    <div data-pattern="gateway-scope" className="min-w-0">
      {props.mode === 'selected' ? (
        <GatewaySwitcher gateways={choices} selectedGatewayId={source?.id}
          onSelectGateway={props.onSelectGateway} density={props.density} strictSelection
          variant={props.presentation === 'segments' ? 'segments' : 'toolbar'}
          data-testid={props['data-testid']} />
      ) : <Source gateway={source} />}
      {active ? <React.Fragment key={active.id}>{props.children(active)}</React.Fragment> :
        <EmptyState size="compact" title={source ? t(resolveGatewayStatusVisual(source.status).labelKey)
          : t(choices.length && props.mode === 'selected' ? 'flux.choose' : 'flux.unavailable')} />}
    </div>
  );
}
