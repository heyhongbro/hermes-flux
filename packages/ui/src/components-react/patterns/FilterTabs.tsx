import * as React from 'react';
import { cn } from '../../lib/utils.js';

export interface FilterTabOption<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly count?: number;
  readonly testId?: string;
  readonly dataFilter?: string;
}

export interface FilterTabsProps<T extends string = string> {
  readonly value: T;
  readonly options: readonly FilterTabOption<T>[];
  readonly onChange: (value: T) => void;
  readonly ariaLabel: string;
  readonly variant?: 'underline' | 'segmented';
  readonly density?: 'desktop' | 'mobile';
  readonly trailing?: React.ReactNode;
  readonly className?: string;
}

/**
 * 线性风格下划线 / 分段切换栏（代替各视图手写的胶囊按钮与重复 Tab 样式）。
 */
export function FilterTabs<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'underline',
  density = 'desktop',
  trailing,
  className,
}: FilterTabsProps<T>): React.ReactElement {
  const isMobile = density === 'mobile';

  if (variant === 'segmented') {
    return (
      <div className={cn('flex min-w-0 items-center justify-between gap-2', className)}>
        <div
          role="tablist"
          aria-label={ariaLabel}
          className={cn(
            'inline-flex min-w-0 items-center gap-1 rounded-panel bg-foreground/5 p-1',
            isMobile && 'm-no-swipe min-h-11 w-full',
          )}
        >
          {options.map((opt) => {
            const active = opt.id === value;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-active={active ? 'true' : 'false'}
                data-testid={opt.testId}
                data-provider-filter={opt.dataFilter}
                data-density={density}
                onClick={() => onChange(opt.id)}
                className={cn(
                  'box-border inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-card border transition-colors cursor-pointer',
                  isMobile ? 'min-h-11 min-w-0 flex-1 px-2 text-aux' : 'h-7 px-3 text-caption',
                  active
                    ? 'border-border-subtle bg-popover font-semibold text-foreground shadow-card'
                    : 'border-transparent bg-transparent font-medium text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="truncate">{opt.label}</span>
                {opt.count !== undefined ? (
                  <span className="font-code text-micro text-muted-foreground">{opt.count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
        {trailing ? <div className="flex shrink-0 items-center gap-1">{trailing}</div> : null}
      </div>
    );
  }

  return (
    <div className={cn('flex h-full w-full min-w-0 items-center justify-between gap-2', className)}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={cn(
          'flex h-full min-w-0 items-center gap-3 overflow-x-auto scrollbar-none',
          isMobile && 'm-no-swipe gap-4',
        )}
      >
        {options.map((opt) => {
          const active = opt.id === value;
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-active={active ? 'true' : 'false'}
              data-testid={opt.testId}
              data-provider-filter={opt.dataFilter}
              data-density={density}
              onClick={() => onChange(opt.id)}
              className={cn(
                'box-border inline-flex shrink-0 items-center gap-1 whitespace-nowrap border-0 border-b bg-transparent px-0 text-aux transition-colors cursor-pointer',
                isMobile ? 'min-h-11 text-body' : 'h-full',
                active
                  ? 'border-primary font-medium text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{opt.label}</span>
              {opt.count !== undefined ? (
                <span className="font-code text-micro text-muted-foreground">{opt.count}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {trailing ? <div className="flex shrink-0 items-center gap-1">{trailing}</div> : null}
    </div>
  );
}
