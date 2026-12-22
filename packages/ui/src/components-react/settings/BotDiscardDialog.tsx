import * as React from 'react';
import { t } from '../../i18n/index.js';
import { Button } from '../primitives/Button.js';
import { ModalShell } from '../patterns/ModalShell.js';

export interface BotDiscardDialogProps {
  readonly open: boolean;
  readonly density: 'desktop' | 'mobile';
  readonly busy?: boolean;
  readonly onKeepDraft: () => void;
  readonly onDiscard: () => void;
  readonly onStay: () => void;
}

/**
 * 未保存草稿离场决策弹窗（桌面与移动共用，严格对齐 Flux-DS2-BOT.html）。
 * 移动端开启 portal 逃逸外层 transform 容器；桌面端停留在 SettingsModal 内部。
 */
export function BotDiscardDialog({
  open,
  density,
  busy = false,
  onKeepDraft,
  onDiscard,
  onStay,
}: BotDiscardDialogProps): React.ReactElement | null {
  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onStay();
      }}
      portal={density === 'mobile'}
      size="sm"
      showClose={false}
      scrollableBody={false}
      bodyClassName="pb-5"
      title={t('bot.discardConfirmTitle')}
      description={t('bot.discardKeepHint')}
      data-testid="bot-discard-dialog"
    >
      <div className="flux-bot-decide" data-density={density}>
        <Button
          type="button"
          density={density}
          size="action"
          variant="default"
          disabled={busy}
          data-bot-exit-choice="keep"
          onClick={onKeepDraft}
        >
          {t('bot.keepDraftBtn')}
        </Button>
        <Button
          type="button"
          density={density}
          size="action"
          variant="destructive"
          disabled={busy}
          data-bot-exit-choice="discard"
          onClick={onDiscard}
        >
          {t('bot.discardBtn')}
        </Button>
        <Button
          type="button"
          density={density}
          size="action"
          variant="outline"
          disabled={busy}
          data-bot-exit-choice="stay"
          onClick={onStay}
        >
          {t('common.cancel')}
        </Button>
      </div>
    </ModalShell>
  );
}
