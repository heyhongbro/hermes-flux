import React from 'react';
import { RotateCw } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Surface } from '../primitives/Surface.js';
import { MarkdownBlock } from '../conversation/MarkdownBlock.js';
import type { AppUpdateSnapshot, SettingsActions } from './settingsModel.js';

export interface UpdatePanelProps {
  density?: 'desktop' | 'mobile';
  update?: AppUpdateSnapshot;
  actions?: Pick<
    SettingsActions,
    | 'onCheckForUpdates'
    | 'onDownloadUpdate'
    | 'onInstallUpdate'
    | 'onOpenUpdateUrl'
    | 'onCopyAltStoreSource'
  >;
}

/**
 * 跨端更新检查与跨版本更新日志展示面板（桌面 About 与移动端关于页共享）。
 */
export function UpdatePanel({ density = 'desktop', update, actions }: UpdatePanelProps): React.ReactElement {
  const status = update?.status ?? 'idle';
  const isChecking = status === 'checking';
  const isDownloading = status === 'downloading';
  const isIosSideload = update?.platformKey === 'ios-ipa';

  const statusText = (() => {
    switch (status) {
      case 'checking':
        return t('settings.updateChecking');
      case 'up-to-date':
        return t('settings.updateUpToDate');
      case 'available':
        return t('settings.updateAvailable', { version: update?.latestVersion || '' });
      case 'downloading':
        return t('settings.updateDownloading', { percent: String(update?.downloadPercent ?? 0) });
      case 'downloaded':
        return t('settings.updateAvailable', { version: update?.latestVersion || '' });
      case 'error':
        return t('settings.updateError', { message: update?.errorMessage || '' });
      default:
        return '';
    }
  })();

  const altStoreDeepLink = update?.altStoreSourceUrl
    ? `altstore://source?url=${encodeURIComponent(update.altStoreSourceUrl)}`
    : '';

  return (
    <Surface
      level="flat"
      padding="loose"
      bordered={false}
      specular={false}
      className="flex flex-col gap-3"
      data-testid="settings-update-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-1">
          <span className="text-body font-semibold text-foreground">{t('settings.updateTitle')}</span>
          {statusText ? (
            <span
              className={status === 'error' ? 'text-caption text-destructive' : 'text-caption text-muted-foreground'}
              data-testid="settings-update-status"
            >
              {statusText}
            </span>
          ) : null}
        </div>
        {actions?.onCheckForUpdates ? (
          <Button
            density={density}
            type="button"
            variant="outline"
            size="xs"
            disabled={isChecking || isDownloading}
            onClick={() => actions.onCheckForUpdates?.()}
            data-testid="settings-update-check-btn"
          >
            {isChecking ? t('settings.updateChecking') : t('settings.updateCheckBtn')}
          </Button>
        ) : null}
      </div>

      {update?.forceUpdate ? (
        <div
          className="rounded-card border border-destructive/40 bg-destructive/10 px-3 py-2 text-caption text-destructive"
          data-testid="settings-update-force-banner"
        >
          {t('settings.updateForceNotice')}
        </div>
      ) : null}

      {update?.combinedNotesMarkdown ? (
        <div className="flex flex-col gap-2">
          <span className="text-caption font-medium text-secondary-foreground">
            {t('settings.updateReleaseNotes')}
          </span>
          <div
            className="max-h-56 overflow-y-auto rounded-card border border-border/60 bg-background/50 px-3 py-3 text-caption leading-relaxed text-foreground"
            data-testid="settings-update-notes"
          >
            <MarkdownBlock content={update.combinedNotesMarkdown} className="text-caption leading-relaxed" />
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {status === 'available' && update?.canAutoInstall && actions?.onDownloadUpdate ? (
          <Button
            density={density}
            type="button"
            variant="default"
            size="sm"
            onClick={() => actions.onDownloadUpdate?.()}
            data-testid="settings-update-download-btn"
          >
            {t('settings.updateDownloadBtn')}
          </Button>
        ) : null}

        {status === 'available' && !update?.canAutoInstall && update?.downloadUrl && actions?.onOpenUpdateUrl ? (
          <Button
            density={density}
            type="button"
            variant="default"
            size="sm"
            onClick={() => actions.onOpenUpdateUrl?.(update.downloadUrl!)}
            data-testid="settings-update-open-url-btn"
          >
            {t('settings.updateOpenDownloadBtn')}
          </Button>
        ) : null}

        {status === 'downloaded' && actions?.onInstallUpdate ? (
          <Button
            density={density}
            type="button"
            variant="default"
            size="sm"
            onClick={() => actions.onInstallUpdate?.()}
            data-testid="settings-update-install-btn"
          >
            <RotateCw className="size-4" aria-hidden="true" />
            {t('settings.updateInstallBtn')}
          </Button>
        ) : null}

        {isIosSideload && altStoreDeepLink && actions?.onOpenUpdateUrl ? (
          <Button
            density={density}
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => actions.onOpenUpdateUrl?.(altStoreDeepLink)}
            data-testid="settings-update-altstore-btn"
          >
            {t('settings.updateAltStoreBtn')}
          </Button>
        ) : null}

        {isIosSideload && update?.altStoreSourceUrl && actions?.onCopyAltStoreSource ? (
          <Button
            density={density}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => actions.onCopyAltStoreSource?.(update.altStoreSourceUrl!)}
            data-testid="settings-update-copy-source-btn"
          >
            {t('settings.updateCopySourceBtn')}
          </Button>
        ) : null}
      </div>
    </Surface>
  );
}
