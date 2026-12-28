import * as React from 'react';
import { cn } from '../../lib/utils.js';

export type OptionCardLeadingStyle = 'none' | 'tile' | 'avatar';

export interface OptionCardItem<T extends string = string> {
  readonly key?: string;
  readonly value: T;
  readonly label: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly leading?: React.ReactNode;
  readonly leadingClassName?: string;
  readonly trailing?: React.ReactNode;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly dataAttributes?: Readonly<Record<string, string | undefined>>;
}

export interface OptionCardGroup<T extends string = string> {
  readonly key?: string;
  readonly label?: string;
  readonly options: readonly OptionCardItem<T>[];
}

export interface OptionCardListProps<T extends string = string> {
  readonly id?: string;
  readonly value: T | '';
  readonly groups: readonly OptionCardGroup<T>[];
  readonly onChange: (value: T, item: OptionCardItem<T>) => void;
  readonly ariaLabel: string;
  /** true = standalone Mode 1 sheet card (adds shadow-card); false = embedded inline in Mode 2 sheet/form (no double shadow). */
  readonly elevated?: boolean;
  /** Leading visual slot style: 'none' | 'tile' (32x32 icon tile) | 'avatar'. */
  readonly leadingStyle?: OptionCardLeadingStyle;
  /** Inset hairlines (ml-14 mr-3) when rows carry a 32px leading tile/avatar; defaults to leadingStyle !== 'none'. */
  readonly dividerInset?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly listClassName?: string;
  readonly 'data-testid'?: string;
  /** Escape hatch to customize the option row body (e.g. Select renderOption). */
  readonly renderItem?: (item: OptionCardItem<T>, state: { selected: boolean }) => React.ReactNode;
}

/**
 * 卡片式分组选项列表原语（Mode 1 无标题底部抽屉与 Mode 2 内嵌选卡的唯一共享视觉语法）。
 *
 * 锁定：分组圆角卡片（rounded-window + bg-card + border-border-subtle）、选中行主色描边与浅底
 * （border-primary-border + bg-primary-subtle + text-info）、邻近选中项自动隐藏的发丝分割线、
 * 以及可选 32x32 图标底块 / 头像槽位。
 */
export function OptionCardList<T extends string = string>({
  id,
  value,
  groups,
  onChange,
  ariaLabel,
  elevated = false,
  leadingStyle = 'none',
  dividerInset,
  disabled = false,
  className,
  listClassName,
  'data-testid': dataTestId,
  renderItem,
}: OptionCardListProps<T>): React.ReactElement {
  const useInsetDivider = dividerInset ?? leadingStyle !== 'none';

  return (
    <div
      id={id}
      data-atom="option-card-list"
      data-testid={dataTestId}
      role="group"
      aria-label={ariaLabel}
      className={cn('flex min-w-0 flex-col gap-3', className)}
    >
      {groups.map((group, groupIndex) => {
        if (group.options.length === 0) return null;
        return (
          <section key={group.key ?? `${group.label ?? ''}:${groupIndex}`} className="flex min-w-0 flex-col gap-2">
            {group.label && group.label !== ariaLabel ? (
              <div className="px-2 text-aux font-medium text-muted-foreground" role="presentation">
                {group.label}
              </div>
            ) : null}
            <div
              data-sheet-card="true"
              className={cn(
                'flex min-w-0 flex-col gap-1 rounded-window border border-border-subtle bg-card p-1',
                elevated && 'shadow-card',
                listClassName,
              )}
            >
              {group.options.map((option, optionIndex) => {
                const selected = option.value === value;
                const prevSelected = optionIndex > 0 && group.options[optionIndex - 1]?.value === value;
                const optionDisabled = disabled || Boolean(option.disabled);
                return (
                  <React.Fragment key={option.key ?? `${group.label ?? ''}:${groupIndex}:${option.value}`}>
                    {optionIndex > 0 && !selected && !prevSelected ? (
                      <div
                        aria-hidden="true"
                        className={cn('h-px bg-border-subtle', useInsetDivider ? 'ml-14 mr-3' : 'mx-3')}
                      />
                    ) : null}
                    <button
                      type="button"
                      data-card-option="true"
                      {...option.dataAttributes}
                      data-active={selected ? 'true' : 'false'}
                      aria-pressed={selected}
                      data-testid={option.testId}
                      disabled={optionDisabled}
                      onClick={() => {
                        if (optionDisabled) return;
                        onChange(option.value, option);
                      }}
                      className={cn(
                        'flex min-h-13 w-full shrink-0 cursor-pointer items-center gap-3 rounded-panel border px-3 py-2 text-start text-body transition-colors disabled:opacity-50',
                        selected
                          ? 'border-primary-border bg-primary-subtle font-semibold text-info'
                          : 'border-transparent bg-transparent text-foreground hover:bg-card-hover',
                      )}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-3">
                        {renderItem ? (
                          renderItem(option, { selected })
                        ) : (
                          <>
                            {option.leading ? (
                              leadingStyle === 'tile' ? (
                                <span
                                  data-option-tile="true"
                                  className={cn(
                                    'inline-flex size-8 shrink-0 items-center justify-center rounded-panel border transition-colors',
                                    selected
                                      ? 'border-transparent bg-card text-info shadow-card'
                                      : 'border-border-subtle bg-card-hover text-muted-foreground',
                                    option.leadingClassName,
                                  )}
                                  aria-hidden="true"
                                >
                                  {option.leading}
                                </span>
                              ) : leadingStyle === 'avatar' ? (
                                <span
                                  data-option-avatar="true"
                                  className={cn('inline-flex shrink-0 items-center justify-center', option.leadingClassName)}
                                  aria-hidden="true"
                                >
                                  {option.leading}
                                </span>
                              ) : (
                                <span
                                  className={cn('inline-flex shrink-0 items-center justify-center', option.leadingClassName)}
                                  aria-hidden="true"
                                >
                                  {option.leading}
                                </span>
                              )
                            ) : null}
                            <span className="flex min-w-0 flex-1 flex-col gap-0">
                              <span
                                className={cn(
                                  'min-w-0 truncate',
                                  option.description && 'text-section',
                                  selected
                                    ? 'font-semibold text-info'
                                    : option.description
                                      ? 'font-medium text-foreground'
                                      : undefined,
                                )}
                              >
                                {option.label}
                              </span>
                              {option.description ? (
                                <span className="min-w-0 truncate text-aux font-normal text-muted-foreground">
                                  {option.description}
                                </span>
                              ) : null}
                            </span>
                            {option.trailing ? <span className="shrink-0">{option.trailing}</span> : null}
                          </>
                        )}
                      </span>
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
