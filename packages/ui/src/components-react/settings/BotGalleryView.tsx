import { ModelVendorIcon } from '../patterns/ModelSelector.js';
import * as React from 'react';
import { Bot as BotIcon, ChevronRight, Monitor, Plus, Search } from 'lucide-react';
import { isBotDraftDirty } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { GatewayScopeGuard } from '../patterns/GatewaySwitcher.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { resolveBotAvatar, resolveBotDisplayTitle } from './botPanelLogic.js';
import type { SettingsSnapshot } from './settingsModel.js';

export function useBotGalleryState() {
  const [query, setQuery] = React.useState('');
  const [scope, setScope] = React.useState('all');
  const scroll = React.useRef(0);
  return { query, setQuery, scope, setScope, scroll };
}

interface BotGalleryViewProps {
  view: SettingsSnapshot['botManagement'];
  directory?: SettingsSnapshot['botDirectory'];
  gateways?: SettingsSnapshot['gateways'];
  selectedGatewayId?: string;
  state: ReturnType<typeof useBotGalleryState>;
  density?: 'mobile' | 'desktop';
  onSelectBot: (botId: string, gatewayId?: string) => void;
  onRelayReauthorizeDevice?: import('./settingsModel.js').SettingsActions['onRelayReauthorizeDevice'];
  relayBusy?: boolean;
  onCreate?: () => void;
  onConnectGateway?: (gatewayId: string) => void;
  onToggleGatewayEnabled?: (gatewayId: string, enabled: boolean) => void;
  onOpenGatewaySettings: (gatewayId?: string) => void;
}

export function BotGalleryView({
  view, directory = [], gateways = [], selectedGatewayId, state, density = 'desktop',
  onRelayReauthorizeDevice, relayBusy, onSelectBot, onCreate, onConnectGateway, onToggleGatewayEnabled, onOpenGatewaySettings,
}: BotGalleryViewProps): React.ReactElement {
  const { query, setQuery, scope, setScope, scroll } = state;
  const viewport = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = scroll.current;
  }, [scroll]);
  const names = new Map(gateways.map(g => [g.id, g.name]));
  const active = selectedGatewayId || gateways[0]?.id || '';
  const filter = names.has(scope) ? scope : 'all';
  const entries = new Map<string, NonNullable<SettingsSnapshot['botDirectory']>[number]>();
  for (const item of directory) {
    if (!names.has(item.gatewayId) || (item.gatewayId === active && view.roster.length)) continue;
    entries.set(JSON.stringify([item.gatewayId, item.id]), item);
  }
  for (const item of view.roster) {
    entries.set(JSON.stringify([active, item.id]), { ...item, gatewayId: active });
  }
  const rows = Array.from(entries, ([key, item]) => {
    const draft = item.gatewayId === active && item.id === view.activeBotId ? view.activeDraft : undefined;
    const name = resolveBotDisplayTitle(item.displayName, item.id, draft);
    const source = names.get(item.gatewayId) || item.gatewayId;
    const model = (draft?.model ?? item.model ?? '').trim();
    const modelTitle = model ? presentModel(model).name : t('bot.modelUnbound');
    return { key, item, draft, name, source, model, modelTitle };
  }).sort((a, b) => Number(b.item.isDefault) - Number(a.item.isDefault)).filter(({ item, name, source, model, modelTitle }) =>
    (filter === 'all' || filter === item.gatewayId) &&
    [name, item.id, source, model, modelTitle].some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
  const scoped = gateways.find(g => g.id === (gateways.length === 1 ? active : filter));
  const mobile = density === 'mobile';
  return (
    <div data-bot-view="gallery" className="flux-directory" data-density={density}>
      {mobile && (
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 data-testid="mobile-bot-list-title" className="text-title font-semibold">{t('flow.bots')}</h1>
            {gateways.length > 0 && <p className="text-aux text-muted-foreground">{t('flow.from', { count: gateways.length })}</p>}
          </div>
          {onCreate && <Button type="button" variant="outline" size="action" density="mobile" className="shrink-0" data-testid="mobile-bot-create-trigger" onClick={onCreate}>
            <Plus size={14} aria-hidden="true" />{t('flow.newBot')}
          </Button>}
        </div>
      )}
      <div className="relative flex items-center gap-3">
        {mobile && <Search size={16} className="pointer-events-none absolute left-3 text-muted-foreground" aria-hidden="true" />}
        <Input density={density} className={mobile ? 'pl-9' : undefined} data-bot-gallery-search="true" aria-label={t('flow.search')}
          placeholder={t('flow.search')} value={query} onChange={event => setQuery(event.target.value)} />
        {!mobile && onCreate && <Button type="button" variant="outline" size="xs" density={density} className="shrink-0 whitespace-nowrap" data-testid="bot-create" onClick={onCreate}>
          <Plus size={14} aria-hidden="true" />{t('flow.newBot')}
        </Button>}
      </div>
      {gateways.length > 1 && (
        <div data-bot-gateway-scope="true" className="flex overflow-x-auto scrollbar-thin">
          <SegmentedControl density={density} ariaLabel={t('bot.galleryAllGateways')} roleMode="radiogroup"
            value={filter} onChange={setScope}
            options={[{ value: 'all', label: t(mobile ? 'flow.all' : 'bot.galleryAllGateways') + ' · ' + entries.size, testId: 'bot-gw-tab-all' },
              ...gateways.map(gw => ({ value: gw.id, label: gw.name + ' · ' + Array.from(entries.values()).filter(row => row.gatewayId === gw.id).length, testId: 'bot-gw-tab-' + gw.id }))]} />
        </div>
      )}
      {filter === 'all' && gateways.length > 1 && gateways.filter(g => g.status === 'auth_error').map(g =>
        <GatewayScopeGuard key={g.id} gateways={gateways} selectedGatewayId={g.id} density={density}
          onRelayReauthorizeDevice={onRelayReauthorizeDevice} relayBusy={relayBusy}
          onConnectGateway={onConnectGateway} onToggleGatewayEnabled={onToggleGatewayEnabled}
          onOpenGatewaySettings={onOpenGatewaySettings}>{null}</GatewayScopeGuard>)}
      <div ref={viewport} onScroll={event => { scroll.current = event.currentTarget.scrollTop; }}
        className="scrollbar-thin min-h-0 flex-1 overflow-y-auto pb-8">
        {scoped && scoped.status !== 'connected' ? (
          <GatewayScopeGuard includeSingle gateways={gateways} selectedGatewayId={scoped.id} density={density}
            onRelayReauthorizeDevice={onRelayReauthorizeDevice} relayBusy={relayBusy} onConnectGateway={onConnectGateway} onToggleGatewayEnabled={onToggleGatewayEnabled}
            onOpenGatewaySettings={onOpenGatewaySettings}>{null}</GatewayScopeGuard>
        ) : rows.length === 0 ? (
          <EmptyState icon={<BotIcon size={24} />} title={t(query ? 'bot.galleryEmptySearch' : 'bot.emptyRoster')}
            description={t(query ? 'bot.galleryEmptySearchHint' : 'bot.emptyRosterHint')}
            actions={query || filter !== 'all' ? <Button type="button" density={density}
              variant="outline" data-bot-gallery-reset="true" onClick={() => { setQuery(''); setScope('all'); }}>
              {t('bot.galleryResetSearch')}
            </Button> : undefined} />
        ) : (
          <>
            {!mobile && <div className="flux-directory-line flux-directory-head">
              <span>{t('flow.bots')} · {rows.length}</span><span>{t('flow.owner')}</span><span>{t('flow.model')}</span>
            </div>}
            {rows.map(({ key, item, draft, name, source, model, modelTitle }) => {
              const dirty = item.hasDraft || (draft && view.activeDetail && isBotDraftDirty(view.activeDetail, draft));
              const offline = gateways.some(g => g.id === item.gatewayId && g.status !== 'connected');
              return (
                <button key={key} className="flux-directory-line" type="button" data-bot-card={item.id}
                  aria-label={gateways.length > 1 ? name + ' · ' + source : name} data-bot-id={item.id} data-bot-gateway={item.gatewayId} disabled={view.isBusy}
                  onClick={() => offline ? onOpenGatewaySettings(item.gatewayId) : onSelectBot(item.id, item.gatewayId)}>
                  <span className="flex min-w-0 items-center gap-3">
                    <span data-bot-avatar="true" className="size-10 aspect-square shrink-0 overflow-hidden rounded-full"
                      dangerouslySetInnerHTML={{ __html: renderBotAvatar(item.id, name, resolveBotAvatar(item.avatar, draft), '100%', 'circle') }} />
                    <span className="min-w-0">
                      <span className="flux-directory-identity flex items-center gap-2">
                        <strong className="truncate font-medium">{name}</strong>
                        {(draft?.isDefault ?? item.isDefault) && <small className="flux-directory-badge">{t(mobile ? 'flow.primary' : 'bot.defaultBadge')}</small>}
                        {dirty && <span aria-label={t('bot.unsavedDot')} className="size-2 rounded-full bg-warning" />}
                      </span>
                      {mobile && <span data-bot-model={item.id} className="mt-1 block truncate text-caption text-muted-foreground" title={modelTitle}>{modelTitle}</span>}
                      {!mobile && name !== item.id && <span className="block truncate text-caption text-muted-foreground">{item.id}</span>}
                    </span>
                  </span>
                  <span className="flex min-w-0 items-center gap-1 text-aux text-muted-foreground" title={source}>
                    {mobile && source && <Monitor size={14} aria-hidden="true" className="shrink-0" />}
                    <span className="truncate">{source}{offline && ' · ' + t('flow.wait')}</span>
                  </span>
                  {!mobile && <span data-bot-model={item.id} className="flex min-w-0 items-center gap-2 text-aux text-secondary-foreground">
                    {model && <ModelVendorIcon modelId={model} size={16} />}
                    <span className="truncate" title={modelTitle}>{modelTitle}</span>
                  </span>}
                  <ChevronRight size={16} className="text-muted-foreground" />
                </button>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
