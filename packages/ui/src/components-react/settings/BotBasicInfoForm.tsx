import * as React from 'react';
import { ChevronRight, Copy, Server } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Switch } from '../primitives/Switch.js';
import { Textarea } from '../primitives/Textarea.js';
import { ModelVendorIcon } from '../patterns/ModelSelector.js';
import { SettingField, SettingRow } from './SettingRow.js';

export interface BotBasicInfoFormProps {
  readonly density: 'desktop' | 'mobile';
  readonly botId: string;
  readonly displayName: string;
  readonly description: string;
  readonly modelId: string;
  readonly modelLabel: string;
  readonly providerLabel: string;
  readonly isDefault: boolean;
  readonly gatewayName?: string;
  readonly disabled: boolean;
  readonly showModelPicker?: boolean;
  readonly onDisplayNameChange: (value: string) => void;
  readonly onDescriptionChange: (value: string) => void;
  readonly onOpenModelPicker?: () => void;
  readonly onDefaultChange: (checked: boolean) => void;
  readonly onCopyId: () => void;
}

/**
 * BOT 基本信息表单（桌面「基本信息」页签与移动端「基本信息」子页共用）。
 * 完整保留设置搜索锚点：bot-name / bot-desc / bot-model / bot-default / bot-id。
 */
export function BotBasicInfoForm({
  density,
  botId,
  displayName,
  description,
  modelId,
  modelLabel,
  providerLabel,
  isDefault,
  gatewayName,
  disabled,
  showModelPicker = density === 'desktop',
  onDisplayNameChange,
  onDescriptionChange,
  onOpenModelPicker,
  onDefaultChange,
  onCopyId,
}: BotBasicInfoFormProps): React.ReactElement {
  const isMobile = density === 'mobile';
  const wrapRow = (row: React.ReactNode): React.ReactNode =>
    isMobile ? <div className="flux-bot-row-flush">{row}</div> : row;

  return (
    <div className="flux-bot-fields" data-testid="bot-basic-info-form">
      {isMobile ? (
        <SettingField label={t('bot.nameLabel')} htmlFor="bot-display-name" anchorId="bot-name">
          <Input
            id="bot-display-name"
            type="text"
            density={density}
            disabled={disabled}
            value={displayName}
            placeholder={t('bot.namePlaceholder')}
            onChange={(event) => onDisplayNameChange(event.target.value)}
          />
        </SettingField>
      ) : null}

      <SettingField label={t('bot.descLabel')} htmlFor="bot-description" anchorId="bot-desc">
        <Textarea
          id="bot-description"
          rows={3}
          disabled={disabled}
          value={description}
          placeholder={t('bot.descPlaceholder')}
          onChange={(event) => onDescriptionChange(event.target.value)}
        />
      </SettingField>

      {showModelPicker && onOpenModelPicker ? (
        <SettingField label={t('bot.primaryModel')} htmlFor="bot-model" anchorId="bot-model">
          <button
            type="button"
            id="bot-model"
            data-testid="bot-model-picker-trigger"
            className="flux-bot-modelpick"
            disabled={disabled}
            onClick={onOpenModelPicker}
          >
            {modelId ? (
              <ModelVendorIcon modelId={modelId} providerName={providerLabel} size={20} title={providerLabel} />
            ) : null}
            <span className="flux-bot-grow">
              <strong className="block truncate font-medium text-foreground">{modelLabel}</strong>
              {providerLabel ? <small className="flux-bot-subtext truncate">{providerLabel}</small> : null}
            </span>
            <span className="flux-bot-value">{t('bot.changeModelAction')}</span>
            <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          </button>
        </SettingField>
      ) : null}

      {isMobile ? (
        <>
          {wrapRow(
            <SettingRow
              label={t('bot.setDefault')}
              hint={t('bot.setDefaultHint')}
              density={density}
              anchorId="bot-default"
              disabled={disabled}
              onLabelActivate={() => onDefaultChange(!isDefault)}
            >
              <Switch
                id="bot-set-default"
                density={density}
                checked={isDefault}
                disabled={disabled}
                aria-label={t('bot.setDefault')}
                data-bot-default-switch="true"
                onCheckedChange={onDefaultChange}
              />
            </SettingRow>,
          )}

          {wrapRow(
            <SettingRow label={t('bot.idLabel')} density={density} anchorId="bot-id">
              <span className="flux-bot-mono text-aux text-muted-foreground" data-bot-id-value="true">
                {botId}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                density={density}
                data-bot-copy-id="true"
                aria-label={t('bot.copyId')}
                title={t('bot.copyId')}
                onClick={onCopyId}
              >
                <Copy size={16} aria-hidden="true" />
              </Button>
            </SettingRow>,
          )}

          {gatewayName
            ? wrapRow(
                <SettingRow label={t('bot.gatewayBelongsTo')} density={density}>
                  <span className="inline-flex items-center gap-2 text-aux text-muted-foreground">
                    <Server size={14} aria-hidden="true" />
                    <span>{gatewayName}</span>
                  </span>
                </SettingRow>,
              )
            : null}
        </>
      ) : null}
    </div>
  );
}
