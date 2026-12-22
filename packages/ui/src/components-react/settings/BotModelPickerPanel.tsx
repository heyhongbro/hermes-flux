import * as React from 'react';
import { Check, Search, Server } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { ModelVendorIcon } from '../patterns/ModelSelector.js';
import { SearchField } from '../patterns/SearchField.js';
import type { BotModelOption } from './settingsModel.js';

export interface BotModelPickerPanelProps {
  readonly density: 'desktop' | 'mobile';
  readonly botId: string;
  readonly botName: string;
  readonly botAvatar?: string;
  readonly gatewayName?: string;
  readonly currentModel: string;
  readonly currentProvider?: string;
  readonly availableModels: readonly BotModelOption[];
  readonly disabled?: boolean;
  readonly onApply: (modelId: string, provider: string) => void;
  readonly onCancel: () => void;
  readonly onOpenProviders?: () => void;
}

/**
 * BOT 主模型选择子页（桌面与移动共用，严格对齐 Flux-DS2-BOT.html）。
 */
export function BotModelPickerPanel({
  density,
  botId,
  botName,
  botAvatar,
  gatewayName,
  currentModel,
  currentProvider,
  availableModels,
  disabled = false,
  onApply,
  onCancel,
  onOpenProviders,
}: BotModelPickerPanelProps): React.ReactElement {
  const [query, setQuery] = React.useState('');
  const [choice, setChoice] = React.useState<{ id: string; provider: string }>(() => {
    const exact = availableModels.find(
      (row) => row.id === currentModel && (!currentProvider || row.provider === currentProvider),
    );
    return exact ? { id: exact.id, provider: exact.provider } : { id: currentModel, provider: currentProvider ?? '' };
  });

  React.useEffect(() => {
    const exact = availableModels.find(
      (row) => row.id === currentModel && (!currentProvider || row.provider === currentProvider),
    );
    setChoice(
      exact ? { id: exact.id, provider: exact.provider } : { id: currentModel, provider: currentProvider ?? '' },
    );
    setQuery('');
  }, [botId, currentModel, currentProvider, availableModels]);

  const needle = query.trim().toLowerCase();
  const filtered = React.useMemo(
    () =>
      availableModels.filter((row) => {
        if (!needle) return true;
        return [row.id, row.name, row.provider, row.providerName].join(' ').toLowerCase().includes(needle);
      }),
    [availableModels, needle],
  );

  const selectedInFiltered = filtered.find(
    (row) => row.id === choice.id && (!choice.provider || row.provider === choice.provider),
  );
  const currentModelOffline =
    Boolean(currentModel) &&
    availableModels.length > 0 &&
    !availableModels.some((row) => row.id === currentModel && (!currentProvider || row.provider === currentProvider));

  const avatarHtml = renderBotAvatar(botId, botName, botAvatar, 40, 'circle');

  return (
    <div className="flux-bot-col flux-bot-grow" data-testid="bot-model-page">
      <div className="flux-bot-padded flux-bot-scroll flux-bot-grow scrollbar-thin">
        <div className="flux-bot-summary">
          <span
            aria-hidden="true"
            className="flux-bot-face"
            // eslint-disable-next-line react/no-danger
            dangerouslySetInnerHTML={{ __html: avatarHtml }}
          />
          <div className="min-w-0 flex-1">
            <strong className="block truncate font-semibold text-foreground">{botName || botId}</strong>
            <div className="flux-bot-source">
              {gatewayName ? (
                <>
                  <Server size={14} aria-hidden="true" />
                  {gatewayName}
                  <span>·</span>
                </>
              ) : null}
              @{botId}
            </div>
          </div>
        </div>

        <SearchField
          density={density}
          value={query}
          onChange={setQuery}
          placeholder={t('bot.modelSearchInputPlaceholder')}
          inputDataAttrs={{ 'data-testid': 'bot-model-search' }}
        />

        {currentModelOffline ? (
          <div className="flux-bot-notice mt-4 rounded-card text-aux text-foreground">
            <span>{t('bot.modelOffline', { model: currentModel })}</span>
          </div>
        ) : null}

        {availableModels.length === 0 ? (
          <EmptyState
            icon={<Search size={20} />}
            title={t('bot.modelCatalogUnavailable')}
            description={t('bot.modelCatalogHint')}
            actions={
              onOpenProviders ? (
                <Button
                  type="button"
                  density={density}
                  size="action"
                  variant="outline"
                  onClick={onOpenProviders}
                >
                  {t('mobile.botHub.manageProviders')}
                </Button>
              ) : undefined
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Search size={20} />}
            title={t('bot.modelEmptySearch')}
            actions={
              <Button
                type="button"
                density={density}
                size="action"
                variant="outline"
                onClick={() => setQuery('')}
              >
                {t('bot.modelClearSearch')}
              </Button>
            }
          />
        ) : (
          <div className="flux-bot-choices" role="group" aria-label={t('flow.models')}>
            {filtered.map((row) => {
              const isSelected =
                row.id === choice.id && (!choice.provider || row.provider === choice.provider);
              const isCurrent =
                row.id === currentModel && (!currentProvider || row.provider === currentProvider);
              const providerDisplay = row.providerName || row.provider;
              return (
                <button
                  key={`${row.provider}\0${row.id}`}
                  type="button"
                  className="flux-bot-option"
                  aria-pressed={isSelected}
                  data-model-option={row.id}
                  disabled={disabled}
                  onClick={() => setChoice({ id: row.id, provider: row.provider })}
                >
                  <ModelVendorIcon
                    modelId={row.id}
                    providerName={providerDisplay}
                    size={20}
                    title={providerDisplay}
                  />
                  <span className="flux-bot-grow">
                    <b className="truncate text-foreground">{row.name || row.id}</b>
                    <small className="flux-bot-subtext truncate">
                      {providerDisplay ? `${providerDisplay} · ${row.id}` : row.id}
                    </small>
                  </span>
                  {isCurrent ? (
                    <Badge variant="secondary" size="status">
                      {t('bot.modelCurrentBadge')}
                    </Badge>
                  ) : null}
                  {isSelected ? <Check size={16} aria-hidden="true" className="shrink-0" /> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flux-bot-footer">
        <Button
          type="button"
          density={density}
          size="action"
          variant="outline"
          data-testid="bot-model-cancel"
          disabled={disabled}
          onClick={onCancel}
        >
          {t('common.cancel')}
        </Button>
        <Button
          type="button"
          density={density}
          size="action"
          variant="default"
          data-testid="bot-model-apply"
          disabled={disabled || !selectedInFiltered}
          onClick={() => {
            if (selectedInFiltered) onApply(selectedInFiltered.id, selectedInFiltered.provider);
          }}
        >
          {t('bot.modelApplyBtn')}
        </Button>
      </div>
    </div>
  );
}
