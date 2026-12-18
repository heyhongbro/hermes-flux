import * as React from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { Button } from '../primitives/Button.js';
import { Select, type SelectOption } from '../primitives/Select.js';

export interface CollectionFilterOption<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly count?: number;
  readonly disabled?: boolean;
}

export interface CollectionFilterBarProps<T extends string = string> {
  readonly value: T;
  readonly defaultValue: T;
  readonly options: readonly CollectionFilterOption<T>[];
  readonly onChange: (value: T) => void;
  readonly ariaLabel: string;
  readonly resetAriaLabel: string;
  readonly presentation?: 'menu' | 'sheet' | 'auto';
  readonly density?: 'desktop' | 'mobile';
  readonly disabled?: boolean;
  readonly triggerTestId?: string;
  readonly resetTestId?: string;
  readonly formatCount?: (count: number) => string;
  readonly trailing?: React.ReactNode;
  readonly className?: string;
}

/**
 * 集合工具筛选条：左侧单选下拉筛选（默认轻量下拉菜单 + 激活态 tinted + 一键清除），右侧操作插槽。
 */
export function CollectionFilterBar<T extends string>({
  value,
  defaultValue,
  options,
  onChange,
  ariaLabel,
  resetAriaLabel,
  presentation = 'menu',
  density = 'mobile',
  disabled = false,
  triggerTestId,
  resetTestId,
  formatCount = (n) => String(n),
  trailing,
  className,
}: CollectionFilterBarProps<T>): React.ReactElement {
  const isFiltered = value !== defaultValue;
  const optionById = React.useMemo(() => {
    const map = new Map<string, CollectionFilterOption<T>>();
    for (const opt of options) {
      map.set(opt.id, opt);
    }
    return map;
  }, [options]);

  const selectOptions = React.useMemo<readonly SelectOption[]>(
    () =>
      options.map((opt) => ({
        value: opt.id,
        label: opt.label,
        disabled: opt.disabled,
      })),
    [options],
  );

  return (
    <div
      data-pattern="collection-filter-bar"
      className={cn('flex min-w-0 items-center justify-between gap-2', className)}
    >
      <div className={cn('flex min-w-0 flex-1 items-center', density === 'mobile' ? 'gap-3' : 'gap-1')}>
        <Select
          value={value}
          groups={[{ label: '', options: selectOptions }]}
          onChange={(next) => onChange(next as T)}
          ariaLabel={ariaLabel}
          presentation={presentation}
          density={density}
          variant={isFiltered ? 'tinted' : 'ghost'}
          size="sm"
          fit="auto"
          touchHalo={density === 'mobile'}
          disabled={disabled}
          contentClassName="w-56"
          data-testid={triggerTestId}
          renderValue={(currentVal, currentOpt) => {
            const matched = optionById.get(currentVal);
            return (
              <span className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal size={13} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate text-aux font-medium text-foreground">
                  {matched?.label ?? currentOpt?.label ?? ariaLabel}
                </span>
                {matched?.count !== undefined ? (
                  <span className="shrink-0 font-code text-caption tabular-nums text-muted-foreground">
                    {formatCount(matched.count)}
                  </span>
                ) : null}
              </span>
            );
          }}
          renderOption={(opt) => {
            const matched = optionById.get(opt.value);
            return (
              <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <span className="min-w-0 flex-1 truncate text-aux">{opt.label}</span>
                {matched?.count !== undefined ? (
                  <span className="shrink-0 font-code text-caption tabular-nums text-muted-foreground">
                    {formatCount(matched.count)}
                  </span>
                ) : null}
              </span>
            );
          }}
        />

        {isFiltered ? (
          <Button
            type="button"
            variant="ghost"
            size={density === 'mobile' ? 'icon-sm' : 'icon-xs'}
            disabled={disabled}
            data-testid={resetTestId}
            aria-label={resetAriaLabel}
            onClick={() => onChange(defaultValue)}
            className={cn(
              'shrink-0',
              density === 'mobile' && "relative after:pointer-events-auto after:absolute after:-inset-2 after:content-['']",
            )}
          >
            <X size={13} aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {trailing ? <div className="flex shrink-0 items-center gap-1">{trailing}</div> : null}
    </div>
  );
}
