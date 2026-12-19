import * as React from 'react';
import { Bot as BotIcon, ChevronRight, Search } from 'lucide-react';
import { isBotDraftDirty, type BotDraftState } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Surface } from '../primitives/Surface.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { GatewayScopeGuard } from '../patterns/GatewaySwitcher.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { resolveBotAvatar, resolveBotDisplayTitle } from './botPanelLogic.js';
import type { SettingsSnapshot } from './settingsModel.js';

export interface BotGalleryViewProps {
  view: SettingsSnapshot['botManagement'];
  gateways?: SettingsSnapshot['gateways'];
  selectedGatewayId?: string;
  onSelectGateway?: (gatewayId: string) => void;
  onConnectGateway?: (gatewayId: string) => void;
  onToggleGatewayEnabled?: (gatewayId: string, enabled: boolean) => void;
  onOpenGatewaySettings?: (gatewayId?: string) => void;
  onSelectBot: (botId: string) => void;
}

export function BotGalleryView({
  view,
  gateways = [],
  selectedGatewayId,
  onSelectGateway,
  onConnectGateway,
  onToggleGatewayEnabled,
  onOpenGatewaySettings,
  onSelectBot,
}: BotGalleryViewProps): React.ReactElement {
  const [query, setQuery] = React.useState('');
  const [gatewayScope, setGatewayScope] = React.useState<'all' | string>('all');

  const hasMultiGateway = gateways.length >= 2;
  const activeGw = gateways.find((g) => g.id === selectedGatewayId) ?? gateways[0];
  const activeGwName = activeGw?.name ?? '';

  const filteredRoster = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return view.roster;
    return view.roster.filter((item) => {
      const modelLabel = item.model ? presentModel(item.model).name : '';
      return (
        item.id.toLowerCase().includes(q) ||
        item.displayName.toLowerCase().includes(q) ||
        modelLabel.toLowerCase().includes(q)
      );
    });
  }, [view.roster, query]);

  const handleGatewayTabChange = (nextScope: string): void => {
    setGatewayScope(nextScope);
    if (nextScope !== 'all' && nextScope !== selectedGatewayId) {
      onSelectGateway?.(nextScope);
    }
  };

  const renderCard = (item: SettingsSnapshot['botManagement']['roster'][number], gwName: string): React.ReactElement => {
    const isActive = item.id === view.activeBotId;
    const draft: BotDraftState | undefined = isActive ? view.activeDraft : undefined;
    const dirty = Boolean(item.hasDraft || (isActive && view.activeDetail && draft && isBotDraftDirty(view.activeDetail, draft)));
    const title = resolveBotDisplayTitle(item.displayName, item.id, draft);
    const avatarUrl = resolveBotAvatar(item.avatar, draft);
    const avatarHtml = renderBotAvatar(item.id, title, avatarUrl, '100%', 'circle');
    const modelId = (draft?.model ?? item.model).trim();
    const modelTitle = modelId ? presentModel(modelId).name : t('bot.modelUnbound');
    const isDefault = draft ? draft.isDefault : item.isDefault;

    return (
      <Surface
        key={item.id}
        level="card"
        bordered
        padding="normal"
        data-bot-card={item.id}
        tabIndex={0}
        role="button"
        aria-label={title}
        onClick={() => onSelectBot(item.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelectBot(item.id);
          }
        }}
        className="group flex cursor-pointer flex-col gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              data-bot-avatar="true"
              className="flex size-10 shrink-0 aspect-square items-center justify-center overflow-hidden rounded-full"
              // eslint-disable-next-line react/no-danger
              dangerouslySetInnerHTML={{ __html: avatarHtml }}
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-section font-semibold text-foreground">{title}</span>
                {isDefault ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-inner border border-border-subtle bg-panel px-2 text-micro font-medium text-foreground">
                    <span aria-hidden="true" className="size-2 rounded-full bg-success" />
                    {t('bot.defaultBadge')}
                  </span>
                ) : null}
                {dirty ? (
                  <span
                    aria-label={t('bot.unsavedDot')}
                    className="size-2 shrink-0 rounded-full bg-warning"
                  />
                ) : null}
              </div>
              {gwName ? (
                <div className="truncate text-caption text-muted-foreground">{gwName}</div>
              ) : null}
            </div>
          </div>
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100"
          />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-3 text-caption text-muted-foreground">
          <span className="truncate font-medium text-foreground">{modelTitle}</span>
          <span className="shrink-0 text-caption font-medium text-muted-foreground group-hover:text-foreground">
            {t('bot.galleryConfigure')} →
          </span>
        </div>
      </Surface>
    );
  };

  const singleOfflineGuard =
    hasMultiGateway &&
    gatewayScope !== 'all' &&
    activeGw &&
    (activeGw.status !== 'connected' || activeGw.enabled === false);

  return (
    <div data-bot-view="gallery" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-col gap-4 px-6 pb-4 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-hero font-semibold tracking-tight text-foreground">
            {t('bot.galleryTitle')}
          </h2>
          <div className="relative w-56">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 size-3 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              size="sm"
              value={query}
              data-bot-gallery-search="true"
              aria-label={t('bot.gallerySearchPlaceholder')}
              placeholder={t('bot.gallerySearchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
              className="pl-8"
            />
          </div>
        </div>

        {hasMultiGateway ? (
          <div data-bot-gateway-scope="true" className="flex items-center border-b border-border-subtle pb-3">
            <SegmentedControl
              ariaLabel={t('bot.galleryAllGateways')}
              roleMode="radiogroup"
              value={gatewayScope}
              onChange={handleGatewayTabChange}
              options={[
                { value: 'all', label: t('bot.galleryAllGateways'), testId: 'bot-gw-tab-all' },
                ...gateways.map((gw) => ({
                  value: gw.id,
                  label: gw.name,
                  testId: `bot-gw-tab-${gw.id}`,
                })),
              ]}
            />
          </div>
        ) : null}
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-6 pb-8">
        {singleOfflineGuard ? (
          <GatewayScopeGuard
            gateways={[...gateways]}
            selectedGatewayId={selectedGatewayId}
            onConnectGateway={onConnectGateway}
            onToggleGatewayEnabled={onToggleGatewayEnabled}
            onOpenGatewaySettings={onOpenGatewaySettings ?? (() => {})}
            fillHeight
          >
            {null}
          </GatewayScopeGuard>
        ) : filteredRoster.length === 0 ? (
          <EmptyState
            icon={<BotIcon aria-hidden="true" className="size-6" />}
            title={t('bot.galleryEmptySearch')}
            description={t('bot.galleryEmptySearchHint')}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-bot-gallery-reset="true"
                onClick={() => setQuery('')}
              >
                {t('bot.galleryResetSearch')}
              </Button>
            }
          />
        ) : hasMultiGateway && gatewayScope === 'all' ? (
          <div className="flex flex-col gap-6">
            {gateways.map((gw) => {
              const isSelectedGw = gw.id === activeGw?.id;
              if (!isSelectedGw) {
                return (
                  <div key={gw.id} className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-aux">
                        <span
                          aria-hidden="true"
                          className={`size-2 rounded-full ${
                            gw.status === 'connected' ? 'bg-success' : 'bg-muted-foreground'
                          }`}
                        />
                        <span className="font-semibold text-foreground">{gw.name}</span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => handleGatewayTabChange(gw.id)}
                      >
                        {t('bot.galleryConfigure')}
                      </Button>
                    </div>
                  </div>
                );
              }
              return (
                <div key={gw.id} className="flex flex-col gap-3">
                  <div className="flex items-center gap-2 text-aux">
                    <span
                      aria-hidden="true"
                      className={`size-2 rounded-full ${
                        gw.status === 'connected' ? 'bg-success' : 'bg-muted-foreground'
                      }`}
                    />
                    <span className="font-semibold text-foreground">{gw.name}</span>
                  </div>
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {filteredRoster.map((item) => renderCard(item, gw.name))}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {filteredRoster.map((item) => renderCard(item, activeGwName))}
          </div>
        )}
      </div>
    </div>
  );
}
