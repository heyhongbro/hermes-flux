import * as React from 'react';
import { Server, Upload } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { BOT_PRESET_AVATARS, rasterizePresetAvatarToDataUrl } from '../../utils/botPresetAvatars.js';
import { AvatarProcessingError, cropAvatarToDataUrl } from '../../utils/cropAvatar.js';
import { Button } from '../primitives/Button.js';

export interface BotAvatarPickerPanelProps {
  readonly density: 'desktop' | 'mobile';
  readonly botId: string;
  readonly botName: string;
  readonly botAvatar?: string;
  readonly gatewayName?: string;
  readonly canReset?: boolean;
  readonly disabled?: boolean;
  readonly cropAvatarFn?: (file: File) => Promise<string>;
  readonly onSelectAvatarDataUrl: (dataUrl: string) => void;
  readonly onResetAvatar?: () => void;
}

/**
 * BOT 头像选择子页（6 款预设头像 + 本地图片裁剪上传 + 恢复默认头像）。
 */
export function BotAvatarPickerPanel({
  density,
  botId,
  botName,
  botAvatar,
  gatewayName,
  canReset = false,
  disabled = false,
  cropAvatarFn = cropAvatarToDataUrl,
  onSelectAvatarDataUrl,
  onResetAvatar,
}: BotAvatarPickerPanelProps): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const handleSelectPreset = async (previewDataUrl: string): Promise<void> => {
    if (disabled || busy) return;
    setError(undefined);
    setBusy(true);
    try {
      const dataUrl = await rasterizePresetAvatarToDataUrl(previewDataUrl);
      onSelectAvatarDataUrl(dataUrl);
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || disabled || busy) return;
    setError(undefined);
    setBusy(true);
    try {
      const dataUrl = await cropAvatarFn(file);
      onSelectAvatarDataUrl(dataUrl);
    } catch (err) {
      if (err instanceof AvatarProcessingError) {
        if (err.code === 'too-large') setError(t('bot.avatarTooLarge'));
        else if (err.code === 'invalid-type') setError(t('bot.avatarInvalidType'));
        else setError(t('bot.avatarCropFailed'));
      } else {
        setError(t('bot.avatarCropFailed'));
      }
    } finally {
      setBusy(false);
    }
  };

  const summaryAvatarHtml = renderBotAvatar(botId, botName, botAvatar, 40, 'circle');

  return (
    <div className="flux-bot-padded flux-bot-scroll flux-bot-grow scrollbar-thin" data-testid="bot-avatar-picker">
      <div className="flux-bot-summary">
        <span
          aria-hidden="true"
          className="flux-bot-face"
          // eslint-disable-next-line react/no-danger
          dangerouslySetInnerHTML={{ __html: summaryAvatarHtml }}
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

      <div className="flux-bot-faces" role="group" aria-label={t('bot.changeAvatar')}>
        {BOT_PRESET_AVATARS.map((preset) => {
          const faceHtml = renderBotAvatar(preset.id, preset.id, preset.previewDataUrl, 68, 'circle');
          return (
            <button
              key={preset.id}
              type="button"
              data-avatar-preset={preset.id}
              aria-label={preset.id}
              disabled={disabled || busy}
              className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              onClick={() => void handleSelectPreset(preset.previewDataUrl)}
            >
              <span
                aria-hidden="true"
                className="flux-bot-face"
                // eslint-disable-next-line react/no-danger
                dangerouslySetInnerHTML={{ __html: faceHtml }}
              />
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-3">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="sr-only"
          data-testid="bot-avatar-file-input"
          onChange={(event) => void handleFileChange(event)}
        />
        <Button
          type="button"
          density={density}
          size="action"
          variant="outline"
          data-testid="bot-avatar-upload-btn"
          disabled={disabled || busy}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={16} aria-hidden="true" />
          <span>{t('bot.uploadAvatarBtn')}</span>
        </Button>

        {canReset && onResetAvatar ? (
          <Button
            type="button"
            density={density}
            size="action"
            variant="ghost"
            data-testid="bot-avatar-reset-btn"
            disabled={disabled || busy}
            onClick={onResetAvatar}
          >
            <span>{t('bot.avatarReset')}</span>
          </Button>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-center text-aux text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
