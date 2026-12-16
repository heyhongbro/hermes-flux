import * as React from 'react';
import { cn } from '../../lib/utils.js';

export interface EmptyStateProps {
  readonly icon?: React.ReactNode;
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly size?: 'compact' | 'default';
  readonly tone?: 'neutral' | 'error';
  readonly className?: string;
  readonly 'data-testid'?: string;
}

/**
 * 全站统一空态与错误占位块（Linear 克制留白，不再在各页面手写不同圆角/边框的占位卡片）。
 */
export function EmptyState({
  icon,
  title,
  description,
  actions,
  size = 'default',
  tone = 'neutral',
  className,
  'data-testid': dataTestId,
}: EmptyStateProps): React.ReactElement {
  const isCompact = size === 'compact';

  return (
    <div
      data-pattern="empty-state"
      data-testid={dataTestId}
      className={cn(
        'flex flex-col items-center justify-center text-center',
        isCompact ? 'gap-2 px-4 py-8' : 'gap-3 px-6 py-10',
        className,
      )}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className={cn(
            'flex shrink-0 items-center justify-center rounded-panel border border-border-subtle bg-panel',
            isCompact ? 'size-9' : 'size-10',
            tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {icon}
        </span>
      ) : null}
      <div className="flex max-w-sm flex-col gap-1">
        <span
          className={cn(
            'font-medium text-foreground',
            isCompact ? 'text-body' : 'text-section font-semibold',
          )}
        >
          {title}
        </span>
        {description ? (
          <span className="text-aux text-muted-foreground">{description}</span>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">{actions}</div>
      ) : null}
    </div>
  );
}
