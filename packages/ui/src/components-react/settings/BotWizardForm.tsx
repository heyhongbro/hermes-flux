import * as React from 'react';
import { t } from '../../i18n/index.js';
import { Textarea } from '../primitives/Textarea.js';
import { Input } from '../primitives/Input.js';
import { Button } from '../primitives/Button.js';
import { Select } from '../primitives/Select.js';
import { Switch } from '../primitives/Switch.js';
import { SegmentedControl } from '../patterns/SegmentedControl.js';
import { GatewaySwitcher } from '../patterns/GatewaySwitcher.js';
import type { SettingsActions, SettingsSnapshot } from './settingsModel.js';

export function BotWizardForm({ settingsSnapshot, settingsActions, density, hideMobileTitle = false }: {
  settingsSnapshot: SettingsSnapshot;
  settingsActions: SettingsActions;
  density: 'desktop' | 'mobile';
  hideMobileTitle?: boolean;
}): React.ReactElement {
  const { wizard, roster } = settingsSnapshot.botManagement;
  const { gateways = [], selectedGatewayId } = settingsSnapshot;
  const target = gateways.find(g => g.id === selectedGatewayId) ?? gateways[0];
  const offline = Boolean(target && target.status !== 'connected');
  const draft = wizard.draft;
  const closeWizard = (): void => {
    if (!wizard.busy) settingsActions.onCloseBotWizard();
  };
  return (
    <div className="flux-flow-page">
      {density === 'mobile' && !hideMobileTitle && <h1 className="text-title font-semibold" data-testid="mobile-wizard-title">{t('flow.newBot')}</h1>}
      {gateways.length > 1 && <div className="flex flex-col gap-2 text-aux">
        <span>{t('flow.target')}</span>
        <GatewaySwitcher gateways={gateways} selectedGatewayId={selectedGatewayId} variant={density === 'mobile' ? 'segments' : 'bar'} density={density}
          onSelectGateway={wizard.busy ? undefined : gatewayId => {
            if (gatewayId === selectedGatewayId) return;
            settingsActions.onBotWizardDraftChange({ cloneFrom: '' });
            settingsActions.onSelectSettingsGateway?.(gatewayId);
          }} />
      </div>}
      {offline && <p role="alert">{t('flow.unavailable')}</p>}
      <SegmentedControl
        density={density}
        fullWidth
        disabled={wizard.busy}
        roleMode="radiogroup"
        ariaLabel={t('mobile.botHub.wizardTitle')}
        value={draft.mode}
        onChange={(mode) => {
          if (mode === 'blank') {
            settingsActions.onBotWizardDraftChange({ mode: 'blank' });
          } else {
            settingsActions.onBotWizardDraftChange({
              mode: 'clone',
              cloneFrom: draft.cloneFrom || roster[0]?.id || '',
            });
          }
        }}
        options={[
          { value: 'blank', label: t('mobile.botHub.wizardBlank') },
          { value: 'clone', label: t('mobile.botHub.wizardClone') },
        ]}
      />

      <div data-testid={density === 'mobile' ? 'mobile-bot-wizard-form-card' : undefined} className={density === 'mobile' ? 'flex flex-col gap-5 rounded-panel border border-border-subtle bg-card p-4' : 'flex flex-col gap-5'}>
        {draft.mode === 'clone' && roster.length > 0 ? (
          <>
            <div className="flex flex-col gap-2 text-aux">
              <span className="text-caption text-muted-foreground">{t('bot.cloneFrom')}</span>
              <Select
                density={density}
                disabled={wizard.busy}
                ariaLabel={t('bot.cloneFrom')}
                value={draft.cloneFrom}
                groups={[
                  {
                    label: '',
                    options: roster.map((item) => ({
                      value: item.id,
                      label: item.displayName || item.id,
                    })),
                  },
                ]}
                onChange={(next) => settingsActions.onBotWizardDraftChange({ cloneFrom: next })}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-body text-foreground">{t('bot.cloneChannels')}</span>
              <Switch
                density={density}
                disabled={wizard.busy}
                checked={draft.cloneChannels}
                onCheckedChange={(next) => settingsActions.onBotWizardDraftChange({ cloneChannels: next })}
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-body text-foreground">{t('bot.mirrorCredentials')}</span>
              <Switch
                density={density}
                disabled={wizard.busy}
                checked={draft.mirrorCredentials}
                onCheckedChange={(next) => settingsActions.onBotWizardDraftChange({ mirrorCredentials: next })}
              />
            </div>
          </>
        ) : null}
        <label className="flex flex-col gap-2 text-aux">
          <span className="text-caption text-muted-foreground">{t('bot.idLabel')}</span>
          <Input
            type="text"
            density={density}
            disabled={wizard.busy}
            value={draft.name}
            placeholder={t('bot.idPlaceholder')}
            onChange={(e) => settingsActions.onBotWizardDraftChange({ name: e.target.value })}
          />
          {density === 'mobile' && <small className="text-caption text-muted-foreground">{t('bot.idError')}</small>}
        </label>
        <label className="flex flex-col gap-2 text-aux">
          <span className="text-caption text-muted-foreground">{t('bot.nameLabel')}</span>
          <Input
            type="text"
            density={density}
            disabled={wizard.busy}
            value={draft.displayName}
            placeholder={t('bot.namePlaceholder')}
            onChange={(e) => settingsActions.onBotWizardDraftChange({ displayName: e.target.value })}
          />
        </label>
        <label className="flex flex-col gap-2 text-aux">
          <span className="text-caption text-muted-foreground">{t('bot.descLabel')}</span>
          {density === 'mobile' ? (
            <Textarea rows={3} disabled={wizard.busy} value={draft.description} placeholder={t('bot.descPlaceholder')}
              onChange={(e) => settingsActions.onBotWizardDraftChange({ description: e.target.value })} />
          ) : <Input
            type="text"
            density={density}
            disabled={wizard.busy}
            value={draft.description}
            placeholder={t('bot.descPlaceholder')}
            onChange={(e) => settingsActions.onBotWizardDraftChange({ description: e.target.value })}
          />}
        </label>

        {wizard.error ? <div className="text-aux text-destructive" role="alert">{wizard.error}</div> : null}
      </div>

      <div className="flux-flow-actions">
        <Button
          type="button"
          variant={density === 'mobile' ? 'ghost' : 'outline'}
          density={density}
          data-testid="mobile-bot-wizard-cancel"
          disabled={wizard.busy}
          onClick={closeWizard}
        >
          {t('common.cancel')}
        </Button>
        <Button
          type="button"
          variant="default"
          density={density}
          data-testid="mobile-bot-wizard-submit"
          disabled={wizard.busy || Boolean(settingsSnapshot.botManagement.exitPrompt) || offline || !draft.name.trim() || (draft.mode === 'clone' && !roster.some(r => r.id === draft.cloneFrom))}
          onClick={() => void settingsActions.onSubmitCreateBot()}
        >
          {wizard.busy ? t('bot.wizardCreating') : t('bot.wizardSubmit')}
        </Button>
      </div>
    </div>
  );
}
