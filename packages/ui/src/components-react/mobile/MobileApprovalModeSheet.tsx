/**
 * 移动端会话审批模式选择器 (MobileApprovalModeSheet)
 *
 * 【设计意图 (Why)】
 *   与桌面 InputDock 审批开关保持同一三态（manual / smart / off），采用轻量纯哑光选项列表卡片，
 *   挂载于 `.m-shell` 根部避免横滑 `transform` 包含块裁切。仅在 Bot/普通会话中露出，群聊隐藏。
 */

import * as React from 'react';
import { Lock, ShieldCheck, Zap, type LucideIcon } from 'lucide-react';
import { t, type I18nKey } from '../../i18n/index.js';
import { ModalShell } from '../patterns/ModalShell.js';
import { OptionSwitcher, type OptionSwitcherItem } from '../patterns/OptionSwitcher.js';

export type MobileApprovalMode = 'manual' | 'smart' | 'off';

export interface MobileApprovalModeSheetProps {
  open: boolean;
  approvalMode: MobileApprovalMode;
  onSelectApprovalMode: (mode: MobileApprovalMode) => void;
  onClose: () => void;
}

const APPROVAL_OPTIONS: ReadonlyArray<{
  mode: MobileApprovalMode;
  icon: LucideIcon;
  labelKey: I18nKey;
  hintKey: I18nKey;
}> = [
  { mode: 'manual', icon: Lock, labelKey: 'dock.approvalManual', hintKey: 'dock.approvalManualHint' },
  { mode: 'smart', icon: ShieldCheck, labelKey: 'dock.approvalSmart', hintKey: 'dock.approvalSmartHint' },
  { mode: 'off', icon: Zap, labelKey: 'dock.approvalOff', hintKey: 'dock.approvalOffHint' },
];

export function MobileApprovalModeSheet({
  open,
  approvalMode,
  onSelectApprovalMode,
  onClose,
}: MobileApprovalModeSheetProps): React.ReactElement | null {
  if (!open) return null;

  return (
    <ModalShell
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      portal
      mobileSheet
      hideHeader
      showClose={false}
      maxHeight="none"
      title={t('dock.approval')}
      srDescription={t('dock.approval')}
      closeAriaLabel={t('mobile.common.close')}
      overlayClassName="m-sheet-overlay--approval"
      contentDataAttrs={{ 'data-sheet-kind': 'approval' }}
      data-testid="mobile-approval-picker-sheet"
      contentClassName="m-bottom-sheet m-approval-sheet m-no-swipe"
      bodyClassName="p-0"
      scrollableBody={false}
    >
      <div className="m-sheet-list">
        <OptionSwitcher<MobileApprovalMode>
          variant="card"
          elevated
          leadingStyle="tile"
          ariaLabel={t('dock.approval')}
          value={approvalMode}
          options={APPROVAL_OPTIONS.map<OptionSwitcherItem<MobileApprovalMode>>((opt) => {
            const Icon = opt.icon;
            return {
              value: opt.mode,
              label: t(opt.labelKey),
              description: t(opt.hintKey),
              leading: <Icon size={16} />,
              leadingClassName: opt.mode === 'off' ? 'm-approval-sheet__icon--off text-warning' : undefined,
              dataAttributes: { 'data-approval-mode': opt.mode },
            };
          })}
          onChange={(mode) => {
            onSelectApprovalMode(mode);
            onClose();
          }}
        />
      </div>
    </ModalShell>
  );
}
