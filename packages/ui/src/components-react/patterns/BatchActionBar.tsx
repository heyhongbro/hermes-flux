import * as React from 'react';
import { Check, CheckSquare, Download, Share2, Square } from 'lucide-react';
import type { TooltipPlacement } from '../../lib/globalTooltip.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';
import { Tooltip } from '../primitives/Tooltip.js';

export interface SelectionModeToggleProps {
  readonly active: boolean;
  readonly onToggle: () => void;
  readonly label: string;
  readonly activeLabel: string;
  readonly iconOnly?: boolean;
  readonly disabled?: boolean;
  readonly density?: 'desktop' | 'mobile';
  readonly tooltipPlacement?: TooltipPlacement;
  readonly testId?: string;
  readonly className?: string;
  readonly 'data-tooltip'?: string;
  readonly 'data-tooltip-placement'?: string;
}

/**
 * 统一「多选 / 完成」切换按钮（支持桌面图标钮与移动/图文钮双形态）。
 */
export function SelectionModeToggle({
  active,
  onToggle,
  label,
  activeLabel,
  iconOnly = false,
  disabled = false,
  density = 'desktop',
  tooltipPlacement,
  testId,
  className,
  'data-tooltip': dataTooltip,
  'data-tooltip-placement': dataTooltipPlacement,
}: SelectionModeToggleProps): React.ReactElement {
  const currentLabel = active ? activeLabel : label;
  const isMobile = density === 'mobile';
  const size = isMobile ? (iconOnly ? 'icon-sm' : 'sm') : (iconOnly ? 'icon-xs' : 'xs');
  const mobileHaloClass = isMobile
    ? iconOnly
      ? "relative after:pointer-events-auto after:absolute after:-inset-2 after:content-['']"
      : "relative after:pointer-events-auto after:absolute after:-inset-y-2 after:-inset-x-1 after:content-['']"
    : undefined;

  const btn = (
    <Button
      type="button"
      variant={active ? 'secondary' : 'ghost'}
      size={size}
      aria-pressed={active}
      aria-label={currentLabel}
      disabled={disabled}
      data-testid={testId}
      data-tooltip={dataTooltip}
      data-tooltip-placement={dataTooltipPlacement}
      onClick={onToggle}
      className={cn('shrink-0', mobileHaloClass, className)}
    >
      <CheckSquare size={14} aria-hidden="true" />
      {!iconOnly ? <span>{currentLabel}</span> : null}
    </Button>
  );

  if (iconOnly && !isMobile && !dataTooltip) {
    return (
      <Tooltip
        content={currentLabel}
        placement={tooltipPlacement ?? (dataTooltipPlacement as TooltipPlacement | undefined) ?? 'bottom'}
      >
        {btn}
      </Tooltip>
    );
  }

  return btn;
}

export interface SelectionCheckBadgeProps {
  readonly checked: boolean;
  readonly placement?: 'overlay' | 'inline';
  readonly size?: 'sm' | 'md';
  readonly className?: string;
}

/**
 * 统一卡片角标 / 列表行内选中标记。
 */
export function SelectionCheckBadge({
  checked,
  placement = 'inline',
  size = 'md',
  className,
}: SelectionCheckBadgeProps): React.ReactElement {
  const isOverlay = placement === 'overlay';
  const sizeClass = size === 'sm' ? 'size-4 rounded-inner' : 'size-5 rounded-full';

  return (
    <span
      aria-hidden="true"
      data-pattern="selection-check-badge"
      data-checked={checked ? 'true' : 'false'}
      data-placement={placement}
      className={cn(
        'inline-flex shrink-0 items-center justify-center border transition-colors',
        sizeClass,
        isOverlay && 'absolute right-2 top-2',
        checked
          ? 'border-primary bg-primary text-primary-foreground'
          : isOverlay
            ? 'border-border-strong bg-card/85 text-muted-foreground'
            : 'border-border-strong bg-transparent text-transparent',
        className,
      )}
    >
      {checked ? (
        <Check size={size === 'sm' ? 10 : 12} strokeWidth={2.5} />
      ) : isOverlay && size === 'md' ? (
        <Square size={10} />
      ) : null}
    </span>
  );
}

export interface BatchActionBarProps {
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly allSelected: boolean;
  readonly onToggleSelectAll: () => void;
  readonly selectAllLabel: string;
  readonly clearSelectionLabel: string;
  readonly selectedCountLabel?: string;
  readonly selectedCountClassName?: string;
  readonly onDownload?: () => void;
  readonly downloadLabel?: string;
  readonly onShare?: () => void;
  readonly shareLabel?: string;
  readonly extraActions?: React.ReactNode;
  readonly placement?: 'sticky-bottom' | 'inline' | 'footer';
  readonly density?: 'desktop' | 'mobile';
  readonly testId?: string;
  readonly selectAllTestId?: string;
  readonly downloadTestId?: string;
  readonly shareTestId?: string;
  readonly className?: string;
}

/**
 * 统一全选、已选计数、批量下载与批量分享操作条。
 */
export function BatchActionBar({
  selectedCount,
  totalCount,
  allSelected,
  onToggleSelectAll,
  selectAllLabel,
  clearSelectionLabel,
  selectedCountLabel,
  selectedCountClassName,
  onDownload,
  downloadLabel,
  onShare,
  shareLabel,
  extraActions,
  placement = 'inline',
  density = 'desktop',
  testId,
  selectAllTestId,
  downloadTestId,
  shareTestId,
  className,
}: BatchActionBarProps): React.ReactElement {
  const isMobile = density === 'mobile';
  const noneSelected = selectedCount === 0;
  const buttonSize = isMobile ? 'sm' : 'xs';
  const mobileTouchClass = isMobile
    ? "relative after:pointer-events-auto after:absolute after:-inset-y-2 after:-inset-x-1 after:content-['']"
    : undefined;

  const placementClass =
    placement === 'sticky-bottom'
      ? 'sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-panel border border-border-subtle bg-card/95 px-3 py-2 backdrop-blur-md shadow-card'
      : placement === 'footer'
        ? 'flex min-h-10 flex-wrap items-center justify-between gap-2 px-3 py-2 text-caption'
        : 'flex flex-wrap items-center justify-between gap-2';

  return (
    <div
      data-pattern="batch-action-bar"
      data-placement={placement}
      data-density={density}
      data-testid={testId}
      className={cn(placementClass, className)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size={buttonSize}
          disabled={totalCount === 0}
          data-testid={selectAllTestId}
          onClick={onToggleSelectAll}
          className={cn('whitespace-nowrap shrink-0', mobileTouchClass)}
        >
          <span>{allSelected ? clearSelectionLabel : selectAllLabel}</span>
        </Button>
        {selectedCountLabel ? (
          <span
            className={
              selectedCountClassName ??
              'shrink-0 whitespace-nowrap font-code text-caption tabular-nums text-muted-foreground'
            }
          >
            {selectedCountLabel}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {extraActions}
        {onDownload && downloadLabel ? (
          <Button
            type="button"
            variant="default"
            size={buttonSize}
            disabled={noneSelected}
            data-testid={downloadTestId}
            onClick={onDownload}
            className={cn('whitespace-nowrap shrink-0', mobileTouchClass)}
          >
            <Download size={12} aria-hidden="true" />
            <span>{downloadLabel}</span>
          </Button>
        ) : null}
        {onShare && shareLabel ? (
          <Button
            type="button"
            variant="secondary"
            size={buttonSize}
            disabled={noneSelected}
            data-testid={shareTestId}
            onClick={onShare}
            className={cn('whitespace-nowrap shrink-0', mobileTouchClass)}
          >
            <Share2 size={12} aria-hidden="true" />
            <span>{shareLabel}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface MediaActionButtonsProps {
  readonly onDownload?: () => void;
  readonly downloadLabel?: string;
  readonly downloadTooltip?: string;
  readonly downloadTestId?: string;
  readonly onShare?: () => void;
  readonly shareLabel?: string;
  readonly shareTooltip?: string;
  readonly shareTestId?: string;
  readonly variant?: 'secondary' | 'ghost';
  readonly revealOnHover?: boolean;
  readonly disabled?: boolean;
  readonly density?: 'desktop' | 'mobile';
  readonly tooltipPlacement?: TooltipPlacement;
  readonly className?: string;
  readonly buttonClassName?: string;
  readonly 'data-tooltip'?: string;
  readonly 'data-tooltip-placement'?: string;
}

/**
 * 统一单条成果物的快捷下载 / 分享动作按钮组，内置冒泡阻止与自定义 Tooltip。
 */
export function MediaActionButtons({
  onDownload,
  downloadLabel = 'Download',
  downloadTooltip,
  downloadTestId,
  onShare,
  shareLabel = 'Share',
  shareTooltip,
  shareTestId,
  variant = 'ghost',
  revealOnHover = false,
  disabled = false,
  density = 'desktop',
  tooltipPlacement,
  className,
  buttonClassName,
  'data-tooltip': dataTooltip,
  'data-tooltip-placement': dataTooltipPlacement,
}: MediaActionButtonsProps): React.ReactElement | null {
  if (!onDownload && !onShare) {
    return null;
  }

  const isMobile = density === 'mobile';
  const revealClass = revealOnHover
    ? 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
    : undefined;
  const mobileHalo = isMobile
    ? "relative after:pointer-events-auto after:absolute after:-inset-2 after:content-['']"
    : undefined;
  const buttonSize = isMobile ? 'icon-sm' : 'icon-xs';
  const resolvedPlacement = tooltipPlacement ?? (dataTooltipPlacement as TooltipPlacement | undefined) ?? 'top';
  const resolvedDownloadTooltip = downloadTooltip ?? dataTooltip ?? downloadLabel;
  const resolvedShareTooltip = shareTooltip ?? dataTooltip ?? shareLabel;

  return (
    <div
      data-pattern="media-action-buttons"
      className={cn('inline-flex shrink-0 items-center', isMobile ? 'gap-4' : 'gap-1', className)}
    >
      {onDownload ? (
        <Tooltip content={resolvedDownloadTooltip} placement={resolvedPlacement} disabled={isMobile}>
          <Button
            type="button"
            variant={variant}
            size={buttonSize}
            disabled={disabled}
            data-media-action="download"
            data-testid={downloadTestId}
            aria-label={downloadLabel}
            onClick={(event) => {
              event.stopPropagation();
              onDownload();
            }}
            className={cn(revealClass, mobileHalo, buttonClassName)}
          >
            <Download size={13} aria-hidden="true" />
          </Button>
        </Tooltip>
      ) : null}
      {onShare ? (
        <Tooltip content={resolvedShareTooltip} placement={resolvedPlacement} disabled={isMobile}>
          <Button
            type="button"
            variant={variant}
            size={buttonSize}
            disabled={disabled}
            data-media-action="share"
            data-testid={shareTestId}
            aria-label={shareLabel}
            onClick={(event) => {
              event.stopPropagation();
              onShare();
            }}
            className={cn(revealClass, mobileHalo, buttonClassName)}
          >
            <Share2 size={13} aria-hidden="true" />
          </Button>
        </Tooltip>
      ) : null}
    </div>
  );
}
