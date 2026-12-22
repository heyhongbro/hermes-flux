import * as React from 'react';
import { Search, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { BotSelector } from './BotSelector.js';
import { EmptyState } from './EmptyState.js';
import { ModelVendorIcon } from './ModelSelector.js';
import { SearchField } from './SearchField.js';
import { SegmentedControl } from './SegmentedControl.js';

export interface BotRosterGatewayOption {
  readonly id: string;
  readonly name: string;
  readonly offline?: boolean;
}

export interface BotRosterItem {
  readonly key: string;
  readonly id: string;
  readonly gatewayId: string;
  readonly gatewayName: string;
  readonly displayName: string;
  readonly avatar?: string;
  readonly modelId: string;
  readonly modelLabel: string;
  readonly providerName?: string;
  readonly isDefault?: boolean;
  readonly hasDraft?: boolean;
  readonly isOffline?: boolean;
}

export interface BotRosterListProps {
  readonly items: readonly BotRosterItem[];
  readonly gateways: readonly BotRosterGatewayOption[];
  readonly activeKey: string;
  readonly density?: 'desktop' | 'mobile';
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
  readonly gatewayScope: string;
  readonly onGatewayScopeChange: (value: string) => void;
  readonly onSelect: (item: BotRosterItem) => void;
  readonly onClose?: () => void;
  readonly searchInputRef?: React.Ref<HTMLInputElement>;
}

/**
 * 双端共享 BOT 花名册列表：桌面「切换 BOT」浮层与移动「全部 BOT」页共用唯一实现。
 */
export function BotRosterList({
  items,
  gateways,
  activeKey,
  density = 'desktop',
  searchQuery,
  onSearchQueryChange,
  gatewayScope,
  onGatewayScopeChange,
  onSelect,
  onClose,
  searchInputRef,
}: BotRosterListProps): React.ReactElement {
  const isMobile = density === 'mobile';
  const effectiveScope = gatewayScope !== 'all' && !gateways.some((g) => g.id === gatewayScope) ? 'all' : gatewayScope;
  const needle = searchQuery.trim().toLowerCase();

  const filtered = items.filter((item) => {
    if (effectiveScope !== 'all' && item.gatewayId !== effectiveScope) return false;
    if (!needle) return true;
    return [item.id, item.displayName, item.gatewayName, item.modelId, item.modelLabel, item.providerName ?? '']
      .join(' ')
      .toLowerCase()
      .includes(needle);
  });

  const renderStatusBadge = (item: BotRosterItem): React.ReactNode => {
    if (item.isOffline) {
      return (
        <Badge size="status" variant="destructive">
          {t('bot.statusOffline')}
        </Badge>
      );
    }
    if (item.hasDraft) {
      return (
        <Badge size="status" variant="secondary">
          {t('bot.statusDraft')}
        </Badge>
      );
    }
    if (item.isDefault) {
      return (
        <Badge size="status" variant="info">
          {t('bot.defaultBadge')}
        </Badge>
      );
    }
    return null;
  };

  return (
    <div className="flux-bot-roster" data-bot-roster-list="true" data-density={density}>
      <SearchField
        inputRef={searchInputRef}
        density={density}
        value={searchQuery}
        onChange={onSearchQueryChange}
        placeholder={t('bot.rosterSearchPlaceholder')}
        inputDataAttrs={{ 'data-bot-gallery-search': 'true' }}
      />

      {gateways.length > 1 ? (
        <div className="flux-bot-scope" data-bot-gateway-scope="true">
          <SegmentedControl
            value={effectiveScope}
            density={density}
            ariaLabel={t('bot.filterByGatewayAria')}
            onChange={onGatewayScopeChange}
            roleMode="radiogroup"
            fullWidth
            options={[
              { label: t('flow.all'), value: 'all', testId: 'bot-gw-tab-all' },
              ...gateways.map((gw) => ({
                label: gw.name,
                value: gw.id,
                testId: `bot-gw-tab-${gw.id}`,
              })),
            ]}
          />
        </div>
      ) : null}

      <div className="flux-bot-between flux-bot-cap">
        <span>
          {t('flow.bots')} · {filtered.length}
        </span>
        {!isMobile && onClose ? (
          <Button
            type="button"
            density={density}
            variant="ghost"
            size="icon-sm"
            aria-label={t('settings.close')}
            title={t('settings.close')}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <div className="flux-bot-scroll flux-bot-grow scrollbar-thin">
        {filtered.length > 0 ? (
          <BotSelector
            density={density}
            variant="list"
            listStyle="cards"
            listRole="group"
            avatarSize={isMobile ? 44 : 36}
            value={activeKey}
            profiles={filtered.map((item) => {
              const badge = renderStatusBadge(item);
              const ariaText = [item.displayName, item.gatewayName, item.modelLabel].filter(Boolean).join(' · ');
              return {
                key: item.key,
                id: item.key,
                avatarId: item.id,
                displayName: item.displayName,
                avatar: item.avatar,
                subtitle: (
                  <span className="flux-bot-roster-meta">
                    {item.gatewayName ? (
                      <span className="flux-bot-room">
                        {item.gatewayName}{' '}
                        <span className="flux-bot-sep">·</span>
                        {isMobile && badge ? <span className="flux-bot-narrow-tag">{badge}</span> : null}
                      </span>
                    ) : null}
                    <span className="flux-bot-model-line">
                      {item.modelId ? (
                        <ModelVendorIcon
                          modelId={item.modelId}
                          providerName={item.providerName}
                          size={14}
                          title={item.providerName}
                        />
                      ) : null}
                      <span className="flux-bot-model-text">{item.modelLabel}</span>
                    </span>
                  </span>
                ),
                trailing: isMobile && badge ? <span className="flux-bot-wide-tag">{badge}</span> : badge,
                dataAttributes: {
                  title: ariaText,
                  'aria-label': ariaText,
                  'data-bot-card': item.id,
                  'data-bot-gateway': item.gatewayId,
                },
              };
            })}
            onChange={(key) => {
              const hit = items.find((item) => item.key === key);
              if (hit) onSelect(hit);
            }}
          />
        ) : (
          <EmptyState
            icon={<Search size={20} />}
            title={t('bot.galleryEmptySearch')}
            description={t('bot.galleryEmptySearchHint')}
            actions={
              <Button
                type="button"
                density={density}
                size="action"
                variant="outline"
                data-bot-gallery-reset="true"
                onClick={() => {
                  onSearchQueryChange('');
                  onGatewayScopeChange('all');
                }}
              >
                {t('bot.galleryResetSearch')}
              </Button>
            }
          />
        )}
      </div>
    </div>
  );
}
