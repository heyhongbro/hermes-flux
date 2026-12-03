/**
 * 桌面与移动端共享的新建项目弹窗 (CreateProjectDialog)
 *
 * 【设计意图 (Why)】
 *   设置页「项目」主视图只保留已配置项目列表与「新建项目」入口按钮，避免把文件树和
 *   新建文件夹控件常驻平铺在列表下方；点击「新建项目」后再弹出本弹窗集中完成目录选取与创建。
 *
 * 【约束与规则 (Rules)】
 *   1. 使用语义高度 `max-h-modal-md`（禁止任意值高度类）；
 *   2. 移动端按钮热区遵循 `>=44px` 规范，底部与头部不出现 `xs` 尺寸按钮；
 *   3. 所有可见文案均走 `t()` 字典。
 */

import * as React from 'react';
import { Plus, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import { Input } from '../primitives/Input.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { ProjectDirectoryPicker, remapPathPrefix } from './ProjectDirectoryPicker.js';
import { SettingField, SettingTwoColumn } from './SettingRow.js';
import type { SettingsActions } from './settingsModel.js';

export interface CreateProjectDialogProps {
  open: boolean;
  variant: 'desktop' | 'mobile';
  isConnected: boolean;
  onClose: () => void;
  onCreateProject: NonNullable<SettingsActions['onCreateProject']>;
  onBrowseProjectDirectory?: SettingsActions['onBrowseProjectDirectory'];
  onCreateProjectDirectory?: SettingsActions['onCreateProjectDirectory'];
  onRenameProjectDirectory?: SettingsActions['onRenameProjectDirectory'];
  submitTestId?: string;
}

export function CreateProjectDialog({
  open,
  variant,
  isConnected,
  onClose,
  onCreateProject,
  onBrowseProjectDirectory,
  onCreateProjectDirectory,
  onRenameProjectDirectory,
  submitTestId = 'settings-project-add-btn',
}: CreateProjectDialogProps): React.ReactElement | null {
  const [nameDraft, setNameDraft] = React.useState('');
  const [pathDraft, setPathDraft] = React.useState('');
  const [creating, setCreating] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setNameDraft('');
    setPathDraft('');
    setFormError(null);
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (creating || !isConnected) return;
    const cleanName = nameDraft.trim();
    const cleanPath = pathDraft.trim();
    if (!cleanName || !cleanPath) {
      setFormError(t('settings.projectsValidationEmpty'));
      return;
    }
    setCreating(true);
    setFormError(null);
    try {
      const result = await onCreateProject({ name: cleanName, path: cleanPath });
      if (result.ok) {
        setNameDraft('');
        setPathDraft('');
        onClose();
      } else {
        setFormError(result.message || t('settings.loadFailed'));
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !creating) onClose();
      }}
    >
      <DialogContent
        portal={false}
        data-testid="create-project-dialog"
        className="flex max-h-modal-md w-full max-w-xl flex-col gap-0 overflow-hidden rounded-window p-0"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 px-5 pb-2 pt-5">
          <div className="min-w-0">
            <DialogTitle className="text-section font-semibold text-foreground">
              {t('settings.projectsCreateTitle')}
            </DialogTitle>
            <DialogDescription className="mt-1 text-caption text-muted-foreground">
              {t('settings.projectsEmptyDesc')}
            </DialogDescription>
          </div>
          <Tooltip content={t('settings.close')} placement="bottom">
            <span className="inline-flex shrink-0">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={creating}
                aria-label={t('settings.close')}
                onClick={onClose}
              >
                <X size={14} aria-hidden="true" />
              </Button>
            </span>
          </Tooltip>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="flex flex-col gap-3">
              {formError ? (
                <div role="alert" className="rounded-panel border border-destructive bg-card px-3 py-2 text-caption text-destructive">
                  {formError}
                </div>
              ) : null}

              <SettingTwoColumn>
                <SettingField label={t('settings.projectsNameLabel')} htmlFor="settings-project-name">
                  <Input
                    id="settings-project-name"
                    size="sm"
                    disabled={!isConnected || creating}
                    value={nameDraft}
                    placeholder={t('settings.projectsNamePlaceholder')}
                    onChange={(e) => {
                      setNameDraft(e.currentTarget.value);
                      setFormError(null);
                    }}
                  />
                </SettingField>
                <SettingField label={t('settings.projectsPathLabel')} htmlFor="settings-project-path">
                  <Input
                    id="settings-project-path"
                    size="sm"
                    disabled={!isConnected || creating}
                    value={pathDraft}
                    placeholder={t('settings.projectsPathPlaceholder')}
                    onChange={(e) => {
                      setPathDraft(e.currentTarget.value);
                      setFormError(null);
                    }}
                  />
                </SettingField>
              </SettingTwoColumn>

              <ProjectDirectoryPicker
                variant={variant}
                value={pathDraft}
                disabled={creating}
                isConnected={isConnected}
                onBrowse={onBrowseProjectDirectory}
                onCreateDirectory={onCreateProjectDirectory}
                onRenameDirectory={onRenameProjectDirectory}
                onSelectPath={(selectedPath, folderName) => {
                  setPathDraft(selectedPath);
                  setFormError(null);
                  if (!nameDraft.trim() && folderName) {
                    setNameDraft(folderName);
                  }
                }}
                onPathRenamed={(oldPath, newPath) => {
                  setPathDraft((prev) => remapPathPrefix(prev, oldPath, newPath));
                }}
              />
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 px-5 py-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={creating}
              onClick={onClose}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!isConnected || creating || !nameDraft.trim() || !pathDraft.trim()}
              data-testid={submitTestId}
            >
              <Plus aria-hidden="true" size={12} />
              {creating ? t('settings.projectsCreating') : t('settings.projectsCreateBtn')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
