import * as React from 'react';
import { t } from '../../i18n/index.js';
import { Textarea } from '../primitives/Textarea.js';
import { computeSoulByteLength, isSoulOverLimit } from './botPanelLogic.js';
import { SettingField } from './SettingRow.js';

export interface BotSoulEditorFormProps {
  readonly soul: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}

/**
 * BOT 角色设定（SOUL.md）编辑器（桌面与移动共用）。
 * 对齐 Flux-DS2-BOT.html：保留 64KB 软上限告警与 bot-soul 检索锚点。
 */
export function BotSoulEditorForm({
  soul,
  disabled,
  onChange,
}: BotSoulEditorFormProps): React.ReactElement {
  const overLimit = isSoulOverLimit(computeSoulByteLength(soul));
  return (
    <div className="flux-bot-fields flux-bot-soul-fill" data-testid="bot-soul-editor-form">
      <SettingField label="SOUL.md" htmlFor="bot-soul" className="min-h-0 flex-1">
        <Textarea
          id="bot-soul"
          disabled={disabled}
          aria-label={t('bot.soulEditorLabel')}
          value={soul}
          placeholder={t('bot.soulHint')}
          onChange={(event) => onChange(event.target.value)}
          className="min-h-60 flex-1 resize-none font-code"
        />
        <span className="flux-bot-cap">{t('bot.soulSaveHint')}</span>
        {overLimit ? (
          <p role="alert" className="text-aux text-destructive">
            {t('bot.soulLengthWarn')}
          </p>
        ) : null}
      </SettingField>
    </div>
  );
}
