import * as React from 'react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { Surface } from '../primitives/Surface.js';
import { ModalShell } from '../patterns/ModalShell.js';

/**
 * 移除 MCP 服务器二次确认弹窗（「BOT 能力矩阵」与「设置 › 扩展」共用唯一实现）。
 *
 * 【设计意图 (Why)】
 *   MCP 移除属于破坏性操作，两处入口必须共享同一套 Dialog 二次确认容器与
 *   语义属性，彻底消除同构 JSX 复制与属性漂移。
 *
 * 【约束与规则 (Rules)】
 *   1. 使用 `Dialog` 原语 + `portal={false}` + `max-h-modal-sm`；
 *   2. 声明 `data-mcp-remove-dialog="true"` 供 E2E 精确断言；
 *   3. 删除进行中（`busy === true`）禁止外部关闭，避免状态裂脑。
 */
export interface McpRemoveConfirmDialogProps {
  /** 待移除的 MCP 名称；为 null 时不渲染。 */
  serverName: string | null;
  /** 呈现形态：桌面弹窗或移动端全屏子页。 */
  presentation?: 'dialog' | 'page';
  /** 删除请求是否在途。 */
  busy: boolean;
  /** 取消或关闭回调。 */
  onCancel: () => void;
  /** 确认删除回调。 */
  onConfirm: () => void;
}

export function McpRemoveConfirmDialog({
  serverName,
  presentation = 'dialog',
  busy,
  onCancel,
  onConfirm,
}: McpRemoveConfirmDialogProps): React.ReactElement | null {
  if (!serverName) return null;

  if (presentation === 'page') {
    return (
      <div
        className="hf-nav-push flex flex-col gap-4 pb-6"
        data-mcp-remove-dialog="true"
        data-presentation="page"
      >
        <Surface level="card" padding="loose" bordered>
          <p className="text-body text-foreground">
            {t('bot.mcpRemoveConfirmBody', { name: serverName })}
          </p>
        </Surface>
        <div className="flex flex-col-reverse gap-2 pt-2">
          <Button
            variant="outline"
            density="mobile"
            size="action"
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="w-full"
          >
            {t('settings.cancel')}
          </Button>
          <Button
            variant="destructive"
            density="mobile"
            size="action"
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="w-full"
          >
            {busy ? t('bot.mcpRemoving') : t('bot.mcpRemoveBtn')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
      portal={false}
      size="md"
      maxHeight="sm"
      scrollableBody={false}
      showClose={false}
      contentDataAttrs={{ 'data-mcp-remove-dialog': 'true' }}
      title={t('bot.mcpRemoveConfirmTitle')}
      description={t('bot.mcpRemoveConfirmBody', { name: serverName })}
      footer={
        <>
          <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={onCancel}>
            {t('settings.cancel')}
          </Button>
          <Button variant="destructive" size="sm" type="button" disabled={busy} onClick={onConfirm}>
            {busy ? t('bot.mcpRemoving') : t('bot.mcpRemoveBtn')}
          </Button>
        </>
      }
    >
      {null}
    </ModalShell>
  );
}
