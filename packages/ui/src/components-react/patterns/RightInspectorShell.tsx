import * as React from 'react';
import { ArrowLeft } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';

export interface RightInspectorShellBackAction {
  readonly ariaLabel: string;
  readonly label?: string;
  readonly testId?: string;
  readonly onClick: () => void;
}

export interface RightInspectorShellProps {
  /** 外框是否带 1px 描边与圆角；嵌入 `.inspector-floating-window` 等外部壳体时传 false 避免双框。 */
  readonly bordered?: boolean;
  /** full=撑满右侧栏高度（定时任务/子任务/成果物）；auto=随内容自适应高度（会话状态卡）。 */
  readonly height?: 'full' | 'auto';
  /** 顶栏模式：default=锁定 40px 标准标题栏；custom=自定义顶栏插槽；none=无顶栏。 */
  readonly headerMode?: 'default' | 'custom' | 'none';
  readonly mode?: 'docked' | 'fullscreen';
  readonly leadingIcon?: React.ReactNode;
  readonly title?: React.ReactNode;
  readonly navigation?: React.ReactNode;
  readonly summary?: React.ReactNode;
  readonly backAction?: RightInspectorShellBackAction;
  readonly actions?: React.ReactNode;
  readonly customHeader?: React.ReactNode;
  /** 最多一层 36px 紧凑工具/筛选条；内置横向保护防窄栏溢出。 */
  readonly utilityBar?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly children: React.ReactNode;
  readonly className?: string;
  readonly bodyClassName?: string;
  readonly 'data-testid'?: string;
  readonly ariaLabel?: string;
}

/**
 * 右侧侧栏统一壳体（定时任务 / 成果物 / 状态 / 子 Agent 共用唯一L1表面契约）。
 *
 * 【设计意图 (Why)】
 *   锁定 `bg-card`（在 5 套皮肤包括 ayu-dark / ayu-light 下均与 `--background` 拉开 L0->L1 层次）、
 *   `rounded-panel` (8px)、`1px border-border-subtle` 与 40px 顶栏 + 最多一层 36px 工具条，
 *   消除右侧栏各 Tab 圆角、顶栏高度与嵌套框线割裂。
 */
export function RightInspectorShell({
  bordered = true,
  height = 'full',
  headerMode = 'default',
  mode = 'docked',
  leadingIcon,
  title,
  navigation,
  summary,
  backAction,
  actions,
  customHeader,
  utilityBar,
  footer,
  children,
  className,
  bodyClassName,
  'data-testid': dataTestId,
  ariaLabel,
}: RightInspectorShellProps): React.ReactElement {
  const isFullscreen = mode === 'fullscreen';

  return (
    <section
      data-pattern="right-inspector-shell"
      data-flux-island=""
      data-testid={dataTestId}
      data-layout-mode={mode}
      data-shell-height={height}
      data-header-mode={headerMode}
      aria-label={ariaLabel}
      className={cn(
        'flux-inspector box-border flex min-w-0 w-full flex-col overflow-hidden bg-card text-foreground',
        height === 'full' ? 'min-h-0 flex-1 h-full' : 'h-auto max-h-full',
        bordered && 'rounded-panel border border-border-subtle',
        className,
      )}
    >
      {headerMode === 'default' ? (
        <header
          className={cn(
            'box-border flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-panel',
            isFullscreen ? 'px-4' : 'px-3',
          )}
        >
          {navigation ? (
            <div className="flux-inspector-nav">{navigation}</div>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {backAction ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-testid={backAction.testId}
                  aria-label={backAction.ariaLabel}
                  onClick={backAction.onClick}
                >
                  <ArrowLeft size={14} aria-hidden="true" />
                </Button>
              ) : leadingIcon ? (
                <span className="inline-flex shrink-0 items-center text-info" aria-hidden="true">
                  {leadingIcon}
                </span>
              ) : null}
              {title ? (
                <h1 className="m-0 truncate text-body font-semibold text-foreground">{title}</h1>
              ) : null}
              {summary ? (
                <span className="truncate text-aux tabular-nums text-muted-foreground">{summary}</span>
              ) : null}
            </div>
          )}
          {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
        </header>
      ) : headerMode === 'custom' && customHeader ? (
        customHeader
      ) : null}

      {utilityBar ? (
        <div
          className={cn(
            'box-border flex h-9 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-border-subtle bg-panel scrollbar-none',
            isFullscreen ? 'px-4' : 'px-3',
          )}
        >
          {utilityBar}
        </div>
      ) : null}

      <div className={cn('min-h-0 flex-1 overflow-y-auto scrollbar-thin', bodyClassName)}>
        {children}
      </div>

      {footer ? (
        <div className="box-border shrink-0 border-t border-border-subtle bg-panel">
          {footer}
        </div>
      ) : null}
    </section>
  );
}
