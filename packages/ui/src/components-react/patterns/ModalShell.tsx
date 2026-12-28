import * as React from 'react';
import { X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  type DialogContentProps,
} from '../primitives/Dialog.js';
import { Tooltip } from '../primitives/Tooltip.js';

export type ModalShellSize = 'flow' | 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'sheet-xl';
export type ModalShellMaxHeight = 'sm' | 'md' | 'lg' | 'xl' | 'none';

const SIZE_MAP: Record<ModalShellSize, string> = {
  flow: 'max-w-flow',
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  'sheet-xl': 'h-modal-xl w-modal-xl max-w-none',
};

const HEIGHT_MAP: Record<Exclude<ModalShellMaxHeight, 'none'>, string> = {
  sm: 'max-h-modal-sm',
  md: 'max-h-modal-md',
  lg: 'max-h-modal-lg',
  xl: 'max-h-modal-xl',
};

export interface ModalShellProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly srDescription?: string;
  readonly leading?: React.ReactNode;
  readonly titleMeta?: React.ReactNode;
  readonly headerExtra?: React.ReactNode;
  readonly subHeader?: React.ReactNode;
  readonly showClose?: boolean;
  readonly closeDisabled?: boolean;
  readonly closeAriaLabel?: string;
  readonly onClose?: () => void;
  readonly footerLeft?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly footerNotice?: React.ReactNode;
  readonly footerStacked?: boolean;
  readonly size?: ModalShellSize;
  readonly maxHeight?: ModalShellMaxHeight;
  readonly portal?: boolean;
  readonly mobileSheet?: boolean;
  readonly scrollableBody?: boolean;
  readonly onSubmit?: (event: React.FormEvent<HTMLFormElement>) => void;
  readonly formTestId?: string;
  readonly bodyClassName?: string;
  readonly bodyDataAttrs?: Record<string, string>;
  readonly contentClassName?: string;
  readonly overlayClassName?: string;
  readonly contentDataAttrs?: Record<string, string>;
  readonly hideHeader?: boolean;
  readonly onEscapeKeyDown?: DialogContentProps['onEscapeKeyDown'];
  readonly 'data-testid'?: string;
  readonly children: React.ReactNode;
}

/**
 * 全站统一弹窗与底部抽屉骨架（Desktop Dialog + Mobile Sheet 同源容器）。
 *
 * 锁定顶栏（标题/描述/可选图标与关闭按钮）、可选子栏（Tabs/搜索）、可滚动内容区、
 * 以及底部提示条与右对齐操作底栏，消除手写弹窗各不相同的 padding 与分隔线漂移。
 */
export function ModalShell({
  open,
  onOpenChange,
  title,
  description,
  srDescription,
  leading,
  titleMeta,
  headerExtra,
  subHeader,
  showClose = true,
  closeDisabled = false,
  closeAriaLabel,
  onClose,
  footerLeft,
  footer,
  footerNotice,
  footerStacked = false,
  size = 'lg',
  maxHeight = 'md',
  portal = false,
  mobileSheet = false,
  scrollableBody = true,
  onSubmit,
  formTestId,
  bodyClassName,
  bodyDataAttrs,
  contentClassName,
  overlayClassName,
  contentDataAttrs,
  hideHeader = false,
  onEscapeKeyDown,
  'data-testid': dataTestId,
  children,
}: ModalShellProps): React.ReactElement | null {
  if (!open) return null;

  const flow = size === 'flow';
  const closeLabel = closeAriaLabel ?? t('settings.close');
  const handleCloseClick = (): void => {
    if (onClose) onClose();
    else onOpenChange(false);
  };

  const hasSubHeader = Boolean(subHeader);
  const hasBody = children !== undefined && children !== null && children !== false;
  const hasFooter = footer !== undefined && footer !== null && footer !== false;
  const hasFooterNotice = footerNotice !== undefined && footerNotice !== null && footerNotice !== false;

  const bodyEl = hasBody ? (
    <div
      {...bodyDataAttrs}
      className={cn(
        scrollableBody ? 'scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 py-4' : 'px-5 py-3',
        flow && mobileSheet && 'px-4 pb-5 pt-3',
        bodyClassName,
      )}
    >
      {children}
    </div>
  ) : null;

  const footerSection = (
    <>
      {hasFooterNotice ? (
        <div className="shrink-0 border-t border-border-subtle px-5 py-2">{footerNotice}</div>
      ) : null}
      {hasFooter ? (
        <div
          className={cn(
            'flex shrink-0 flex-wrap items-center gap-3 px-5 py-3',
            scrollableBody ? 'border-t border-border-subtle' : 'pb-5 pt-3',
            footerStacked
              ? 'flex-col items-stretch gap-2 px-4'
              : footerLeft
                ? 'justify-between'
                : 'justify-end',
          )}
        >
          {footerLeft ? <div className="min-w-0">{footerLeft}</div> : null}
          {footerStacked ? (
            <div className="flex w-full flex-col gap-2">{footer}</div>
          ) : (
            <div className={cn('flex flex-wrap items-center justify-end gap-3', mobileSheet && 'w-full')}>{footer}</div>
          )}
        </div>
      ) : null}
    </>
  );

  const bodyAndFooter = onSubmit ? (
    <form onSubmit={onSubmit} data-testid={formTestId} className="flex min-h-0 flex-1 flex-col">
      {bodyEl}
      {footerSection}
    </form>
  ) : (
    <>
      {bodyEl}
      {footerSection}
    </>
  );

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        portal={portal}
        mobileSheet={mobileSheet}
        data-flow-sheet={flow && mobileSheet ? 'true' : undefined}
        overlayClassName={overlayClassName}
        onEscapeKeyDown={onEscapeKeyDown}
        data-testid={dataTestId}
        {...contentDataAttrs}
        className={cn(
          'flex w-full flex-col gap-0 overflow-hidden rounded-window p-0',
          !mobileSheet && SIZE_MAP[size],
          maxHeight !== 'none' && HEIGHT_MAP[maxHeight],
          contentClassName,
        )}
      >
        {hideHeader ? (
          <>
            <DialogTitle className="sr-only">{title}</DialogTitle>
            <DialogDescription className="sr-only">
              {srDescription ?? (typeof description === 'string' ? description : title)}
            </DialogDescription>
          </>
        ) : (
          <div
            className={cn(
              'flex shrink-0 items-start justify-between gap-4 px-5 pb-3 pt-5',
              flow && (mobileSheet ? 'px-4 pt-3 pb-0' : 'pb-0'),
              !flow && scrollableBody && !hasSubHeader && 'border-b border-border-subtle',
            )}
          >
            <div className="flex min-w-0 flex-1 items-start gap-3">
              {leading ? <div className="shrink-0">{leading}</div> : null}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle className={cn('font-semibold text-foreground', flow ? 'break-words text-dialog' : 'truncate text-section')}>
                    {title}
                  </DialogTitle>
                  {titleMeta}
                </div>
                {description !== undefined ? (
                  <DialogDescription className={cn('mt-1 break-words leading-relaxed text-muted-foreground', flow ? 'text-description' : 'text-caption')}>
                    {description}
                  </DialogDescription>
                ) : srDescription ? (
                  <DialogDescription className="sr-only">{srDescription}</DialogDescription>
                ) : null}
                {headerExtra ? <div className="mt-2">{headerExtra}</div> : null}
              </div>
            </div>

            {showClose ? (
              <Tooltip content={closeLabel} placement="bottom">
                <span className="inline-flex shrink-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size={mobileSheet ? 'icon' : 'icon-xs'}
                    density={mobileSheet ? 'mobile' : 'desktop'}
                    disabled={closeDisabled}
                    aria-label={closeLabel}
                    onClick={handleCloseClick}
                  >
                    <X size={14} aria-hidden="true" />
                  </Button>
                </span>
              </Tooltip>
            ) : null}
          </div>
        )}

        {hasSubHeader ? (
          <div className="shrink-0 border-b border-border-subtle px-5 py-3">{subHeader}</div>
        ) : null}

        {bodyAndFooter}
      </DialogContent>
    </Dialog>
  );
}
