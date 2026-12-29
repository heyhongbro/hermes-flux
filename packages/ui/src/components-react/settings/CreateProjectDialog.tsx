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
import { Plus } from 'lucide-react';
import type { GatewayCapabilityProfile } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { ProjectDirectoryPicker, remapPathPrefix } from './ProjectDirectoryPicker.js';
import { SettingField, SettingTwoColumn } from './SettingRow.js';
import type { SettingsActions } from './settingsModel.js';

export interface CreateProjectDialogProps {
  open: boolean;
  variant: 'desktop' | 'mobile';
  presentation?: 'dialog' | 'page';
  isConnected: boolean;
  gatewayId?: string;
  profileName?: string;
  capabilityProfile?: GatewayCapabilityProfile;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
  onCreateProject: NonNullable<SettingsActions['onCreateProject']>;
  onBrowseProjectDirectory?: SettingsActions['onBrowseProjectDirectory'];
  onCreateProjectDirectory?: SettingsActions['onCreateProjectDirectory'];
  onRenameProjectDirectory?: SettingsActions['onRenameProjectDirectory'];
  onRefreshCapabilityStatus?: SettingsActions['onRefreshProjectDirectoryCapability'];
  onReauthenticateGateway?: SettingsActions['onReauthenticateProjectDirectoryGateway'];
  submitTestId?: string;
}

export function CreateProjectDialog({
  open,
  variant,
  presentation = 'dialog',
  isConnected,
  gatewayId,
  profileName,
  capabilityProfile,
  onClose,
  onBusyChange,
  onCreateProject,
  onBrowseProjectDirectory,
  onCreateProjectDirectory,
  onRenameProjectDirectory,
  onRefreshCapabilityStatus,
  onReauthenticateGateway,
  submitTestId = 'settings-project-add-btn',
}: CreateProjectDialogProps): React.ReactElement | null {
  const [nameDraft, setNameDraft] = React.useState('');
  const [pathDraft, setPathDraft] = React.useState('');
  const [creating, setCreating] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const isPage = presentation === 'page';

  React.useEffect(() => {
    if (!open) return;
    setNameDraft('');
    setPathDraft('');
    setFormError(null);
  }, [open]);

  React.useEffect(() => () => {
    onBusyChange?.(false);
  }, [onBusyChange]);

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
    onBusyChange?.(true);
    setFormError(null);
    try {
      const result = await onCreateProject({ name: cleanName, path: cleanPath });
      if (result.ok) {
        setNameDraft('');
        setPathDraft('');
        setCreating(false);
        onBusyChange?.(false);
        onClose();
      } else {
        setFormError(result.message || t('settings.loadFailed'));
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setCreating(false);
      onBusyChange?.(false);
    }
  };

  const formBody = (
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
            size={isPage ? 'default' : 'sm'}
            density={isPage ? 'mobile' : 'desktop'}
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
            size={isPage ? 'default' : 'sm'}
            density={isPage ? 'mobile' : 'desktop'}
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
        gatewayId={gatewayId}
        profileName={profileName}
        capabilityProfile={capabilityProfile}
        onBrowse={onBrowseProjectDirectory}
        onCreateDirectory={onCreateProjectDirectory}
        onRenameDirectory={onRenameProjectDirectory}
        onRefreshCapabilityStatus={onRefreshCapabilityStatus}
        onReauthenticateGateway={onReauthenticateGateway}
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
  );

  if (isPage) {
    return (
      <form
        className="hf-nav-push flex flex-col gap-4 pb-6"
        data-testid="create-project-dialog"
        data-presentation="page"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <p className="px-1 text-caption leading-relaxed text-muted-foreground">
          {t('settings.projectsEmptyDesc')}
        </p>

        {formBody}

        <div className="flex flex-col-reverse gap-2 pt-2">
          <Button
            type="button"
            variant="ghost"
            size="action"
            density="mobile"
            fullWidth
            disabled={creating}
            onClick={onClose}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            size="action"
            density="mobile"
            fullWidth
            disabled={!isConnected || creating || !nameDraft.trim() || !pathDraft.trim()}
            data-testid={submitTestId}
          >
            <Plus aria-hidden="true" size={14} />
            {creating ? t('settings.projectsCreating') : t('settings.projectsCreateBtn')}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next && !creating) onClose();
      }}
      onClose={onClose}
      closeDisabled={creating}
      portal={false}
      size="xl"
      maxHeight="md"
      data-testid="create-project-dialog"
      title={t('settings.projectsCreateTitle')}
      description={t('settings.projectsEmptyDesc')}
      onSubmit={(e) => void handleSubmit(e)}
      footer={
        <>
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
        </>
      }
    >
      {formBody}
    </ModalShell>
  );
}
