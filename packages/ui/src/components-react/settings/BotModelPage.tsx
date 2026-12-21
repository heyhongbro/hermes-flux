import * as React from 'react';
import { ArrowLeft, Check } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { ModelVendorIcon } from '../patterns/ModelSelector.js';
import { ProvidersAdminPanel } from './ProvidersAdminPanel.js';
import type { SettingsActions, SettingsSnapshot } from './settingsModel.js';

export function BotModelPage({ snapshot, actions, model, provider, onClose, onApply }: {
  snapshot: SettingsSnapshot;
  actions: SettingsActions;
  model: string;
  provider?: string;
  onClose: () => void;
  onApply: (model: string, provider: string) => void;
}): React.ReactElement {
  const [manage, setManage] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [choice, setChoice] = React.useState({ model, provider });
  const models = snapshot.botManagement.availableModels;
  const selected = models.find(m => m.id === choice.model && m.provider === choice.provider);
  const groups = new Map<string, typeof models>();
  for (const row of models) {
    if (![row.id, row.name, row.provider, row.providerName].some(v => v?.toLowerCase().includes(query.toLowerCase().trim()))) continue;
    const list = groups.get(row.provider) ?? [];
    list.push(row);
    groups.set(row.provider, list);
  }
  return (
    <section className="flux-flow-page min-h-0 flex-1" data-testid="bot-model-page">
      <div className="flex items-center justify-between gap-4">
        <Button type="button" variant="ghost" size="sm" data-testid="bot-model-cancel"
          onClick={() => manage ? setManage(false) : onClose()}>
          <ArrowLeft size={16} />{manage ? t('flow.models') : t('flow.back')}
        </Button>
        {manage ? <strong>{t('settings.providersTitle')}</strong> :
          <Button type="button" variant="outline" size="sm" onClick={() => setManage(true)}>
            {t('mobile.botHub.manageProviders')}
          </Button>}
      </div>
      {manage ? <div className="min-h-0 overflow-y-auto scrollbar-thin">
        <ProvidersAdminPanel snapshot={snapshot} actions={actions} />
      </div> : <>
        <h2 className="text-title font-semibold">{t('flow.models')}</h2>
        <Input type="search" aria-label={t('bot.modelSearchPlaceholder')} placeholder={t('bot.modelSearchPlaceholder')}
          value={query} onChange={event => setQuery(event.target.value)} />
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
          {!groups.size && <p className="text-muted-foreground">{t(models.length ? 'bot.modelEmptySearch' : 'bot.modelCatalogHint')}</p>}
          {Array.from(groups, ([id, rows]) => <section key={id} className="mb-5">
            <h3 className="py-2 text-caption text-muted-foreground">{rows[0].providerName || id}</h3>
            {rows.map(row => <button type="button" key={row.id} className="flux-catalog-row" aria-pressed={selected === row}
              onClick={() => setChoice({ model: row.id, provider: row.provider })}>
              <ModelVendorIcon modelId={row.id} size={20} />
              <span className="min-w-0 flex-1"><strong className="block truncate">{row.name || row.id}</strong>
                <small className="block truncate text-muted-foreground">{row.id}</small></span>
              {selected === row && <Check size={18} aria-hidden />}
            </button>)}
          </section>)}
        </div>
        <div className="flux-flow-actions">
          <Button type="button" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="button" disabled={!selected} onClick={() => selected && onApply(selected.id, selected.provider)}>
            {t('flow.select')}
          </Button>
        </div>
      </>}
    </section>
  );
}
