import * as React from 'react';
import { cn } from '../../lib/utils.js';
import {
  Tabs,
  TabsList,
  TabsTrigger,
  type TabsAlign,
  type TabsIndicator,
  type TabsVariant,
} from '../primitives/Tabs.js';

export interface FilterTabOption<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly count?: number;
  readonly testId?: string;
  readonly dataFilter?: string;
  readonly disabled?: boolean;
}

export interface FilterTabsProps<T extends string = string> {
  readonly value: T;
  readonly options: readonly FilterTabOption<T>[];
  readonly onChange: (value: T) => void;
  readonly ariaLabel: string;
  readonly variant?: TabsVariant;
  readonly align?: TabsAlign;
  readonly indicator?: TabsIndicator;
  readonly hairline?: boolean;
  readonly density?: 'desktop' | 'mobile';
  readonly trailing?: React.ReactNode;
  readonly className?: string;
}

/**
 * 线性风格下划线 / 分段切换栏（统一基于 primitives/Tabs 构建，避免重复造轮子）。
 */
export function FilterTabs<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'underline',
  align = 'start',
  indicator = 'label',
  hairline = false,
  density = 'desktop',
  trailing,
  className,
}: FilterTabsProps<T>): React.ReactElement {
  const isEqualUnderline = variant === 'underline' && align === 'equal';

  return (
    <Tabs
      value={value}
      onValueChange={(next) => onChange(next as T)}
      className={cn(
        variant === 'pill'
          ? 'inline-flex max-w-full min-w-0 items-center justify-center gap-2'
          : variant === 'segmented'
            ? 'flex min-w-0 items-center justify-between gap-2'
            : isEqualUnderline
              ? 'flex w-full min-w-0 items-center justify-between gap-2'
              : 'flex h-full w-full min-w-0 items-center justify-between gap-2',
        className,
      )}
    >
      <TabsList
        ariaLabel={ariaLabel}
        variant={variant}
        align={align}
        indicator={indicator}
        hairline={hairline}
        density={density}
        itemCount={options.length}
        className={variant === 'underline' && align === 'start' ? 'min-w-0 flex-1' : undefined}
      >
        {options.map((opt) => (
          <TabsTrigger
            key={opt.id}
            value={opt.id}
            disabled={opt.disabled}
            testId={opt.testId}
            data-provider-filter={opt.dataFilter}
          >
            <span className="truncate">{opt.label}</span>
            {opt.count !== undefined ? (
              <span className="font-code text-micro tabular-nums text-muted-foreground">
                {opt.count}
              </span>
            ) : null}
          </TabsTrigger>
        ))}
      </TabsList>
      {trailing ? <div className="flex shrink-0 items-center gap-1">{trailing}</div> : null}
    </Tabs>
  );
}
