import * as React from 'react';
import { cn } from '../../lib/utils.js';
import {
  OptionCardList,
  type OptionCardGroup,
  type OptionCardItem,
  type OptionCardLeadingStyle,
  type OptionCardListProps,
} from '../primitives/OptionCardList.js';
import { Select, type SelectGroup, type SelectOption, type SelectProps } from '../primitives/Select.js';
import { SegmentedControl } from './SegmentedControl.js';

export {
  OptionCardList,
  type OptionCardGroup,
  type OptionCardItem,
  type OptionCardLeadingStyle,
  type OptionCardListProps,
};

export type OptionSwitcherVariant = 'card' | 'sheet' | 'toolbar' | 'bar' | 'pill' | 'segments';

export interface OptionSwitcherItem<T extends string = string> extends OptionCardItem<T> {
  /** Plain-text label for SelectOption / SegmentedControl fallback when label is ReactNode. */
  readonly textLabel?: string;
  readonly icon?: React.ReactNode;
  readonly onDisabledClick?: () => void;
}

export interface OptionSwitcherGroup<T extends string = string> {
  readonly key?: string;
  readonly label?: string;
  readonly options: readonly OptionSwitcherItem<T>[];
}

export interface OptionSwitcherProps<T extends string = string> {
  readonly id?: string;
  readonly value: T | '';
  readonly options?: readonly OptionSwitcherItem<T>[];
  readonly groups?: readonly OptionSwitcherGroup<T>[];
  readonly onChange: (value: T, item?: OptionSwitcherItem<T>) => void;
  readonly ariaLabel: string;
  readonly variant?: OptionSwitcherVariant;
  readonly density?: 'desktop' | 'mobile';
  readonly disabled?: boolean;
  readonly placeholder?: string;
  /** card variant options */
  readonly elevated?: boolean;
  readonly leadingStyle?: OptionCardLeadingStyle;
  readonly dividerInset?: boolean;
  /** bar variant header props (never leaks URLs into title attribute) */
  readonly barIcon?: React.ReactNode;
  readonly barLabel?: React.ReactNode;
  readonly barTestId?: string;
  /** Select trigger / overlay options */
  readonly triggerVariant?: SelectProps['variant'];
  readonly triggerSize?: SelectProps['size'];
  readonly fit?: SelectProps['fit'];
  readonly touchHalo?: boolean;
  readonly indicator?: SelectProps['indicator'];
  readonly align?: SelectProps['align'];
  readonly presentation?: SelectProps['presentation'];
  readonly sheetPortal?: boolean;
  readonly sheetDividerInset?: boolean;
  readonly menuTheme?: string;
  readonly contentClassName?: string;
  readonly selectClassName?: string;
  readonly className?: string;
  readonly listClassName?: string;
  readonly 'data-testid'?: string;
  readonly renderValue?: (value: T | '', current: OptionSwitcherItem<T> | null) => React.ReactNode;
  readonly renderOption?: (item: OptionSwitcherItem<T>, state?: { selected: boolean }) => React.ReactNode;
  /** segments variant options */
  readonly segmentVariant?: 'compact' | 'tabs';
  readonly segmentFullWidth?: boolean;
  readonly segmentRoleMode?: 'group' | 'radiogroup';
}

function resolveTextLabel<T extends string>(item: OptionSwitcherItem<T>): string {
  if (item.textLabel !== undefined) return item.textLabel;
  if (typeof item.label === 'string' || typeof item.label === 'number') return String(item.label);
  return String(item.value);
}

/**
 * 统一选项切换父组件（单一数据源衍生 6 种展示态：card / sheet / toolbar / bar / pill / segments）。
 * 保持 primitives -> patterns 单向分层：card 走 OptionCardList，触发式走 Select，分段走 SegmentedControl。
 */
export function OptionSwitcher<T extends string = string>({
  id,
  value,
  options,
  groups,
  onChange,
  ariaLabel,
  variant = 'toolbar',
  density = 'desktop',
  disabled = false,
  placeholder,
  elevated,
  leadingStyle = 'none',
  dividerInset,
  barIcon,
  barLabel,
  barTestId,
  triggerVariant,
  triggerSize,
  fit,
  touchHalo,
  indicator,
  align = 'end',
  presentation,
  sheetPortal,
  sheetDividerInset,
  menuTheme,
  contentClassName,
  selectClassName,
  className,
  listClassName,
  'data-testid': dataTestId,
  renderValue,
  renderOption,
  segmentVariant = 'compact',
  segmentFullWidth,
  segmentRoleMode = 'group',
}: OptionSwitcherProps<T>): React.ReactElement {
  const resolvedGroups = React.useMemo<readonly OptionSwitcherGroup<T>[]>(() => {
    if (groups && groups.length > 0) return groups;
    return [{ label: ariaLabel, options: options ?? [] }];
  }, [groups, options, ariaLabel]);

  const flatOptions = React.useMemo(
    () => resolvedGroups.flatMap((group) => group.options),
    [resolvedGroups],
  );

  const byValue = React.useMemo(
    () => new Map<string, OptionSwitcherItem<T>>(flatOptions.map((item) => [item.value, item])),
    [flatOptions],
  );

  if (variant === 'card') {
    return (
      <OptionCardList
        id={id}
        value={value}
        groups={resolvedGroups}
        onChange={(next, item) => onChange(next, item as OptionSwitcherItem<T>)}
        ariaLabel={ariaLabel}
        elevated={elevated ?? false}
        leadingStyle={leadingStyle}
        dividerInset={dividerInset}
        disabled={disabled}
        className={className}
        listClassName={listClassName}
        data-testid={dataTestId}
        renderItem={renderOption ? (item, state) => renderOption(item as OptionSwitcherItem<T>, state) : undefined}
      />
    );
  }

  if (variant === 'segments') {
    return (
      <SegmentedControl
        density={density}
        variant={segmentVariant}
        fullWidth={segmentFullWidth ?? density === 'mobile'}
        roleMode={segmentRoleMode}
        ariaLabel={ariaLabel}
        value={value as T}
        disabled={disabled}
        className={className}
        options={flatOptions.map((item) => ({
          value: item.value,
          label: resolveTextLabel(item),
          icon: item.icon,
          testId: item.testId,
          disabled: item.disabled,
          onDisabledClick: item.onDisabledClick,
        }))}
        onChange={(next) => onChange(next, byValue.get(next))}
      />
    );
  }

  const isPill = variant === 'pill';
  const isSheet = variant === 'sheet' || isPill || density === 'mobile';
  const selectGroups: SelectGroup[] = resolvedGroups.map((group) => ({
    label: group.label ?? '',
    options: group.options.map<SelectOption>((item) => ({
      value: item.value,
      label: resolveTextLabel(item),
      disabled: item.disabled,
    })),
  }));

  const resolvedTriggerVariant = triggerVariant ?? (isPill ? 'pill' : 'ghost');
  const resolvedTriggerSize =
    triggerSize ?? (isPill ? 'default' : isSheet && variant !== 'toolbar' ? 'sm' : 'xs');
  const resolvedIndicator = indicator ?? (isPill ? 'chevron' : 'chevrons');
  const resolvedPresentation = presentation ?? (isSheet ? 'sheet' : 'menu');
  const resolvedTouchHalo = touchHalo ?? isPill;
  const resolvedSheetDividerInset = sheetDividerInset ?? (isSheet && leadingStyle !== 'none');

  const selectControl = (
    <Select
      id={id}
      data-testid={dataTestId}
      variant={resolvedTriggerVariant}
      size={resolvedTriggerSize}
      density={density}
      fit={fit}
      touchHalo={resolvedTouchHalo}
      sheetPortal={sheetPortal ?? variant !== 'bar'}
      sheetDividerInset={resolvedSheetDividerInset}
      indicator={resolvedIndicator}
      align={align}
      presentation={resolvedPresentation}
      menuTheme={menuTheme}
      placeholder={placeholder}
      className={cn(
        isPill ? 'w-auto min-w-0 max-w-full gap-2 px-4' : 'w-auto min-w-0 max-w-44 gap-2 px-2',
        selectClassName,
        variant !== 'bar' && className,
      )}
      contentClassName={contentClassName}
      ariaLabel={ariaLabel}
      value={value}
      disabled={disabled}
      groups={selectGroups}
      onChange={(next) => onChange(next as T, byValue.get(next))}
      renderValue={
        renderValue
          ? (val) => renderValue(val as T | '', byValue.get(val) ?? null)
          : undefined
      }
      renderOption={
        renderOption
          ? (opt, state) => {
              const item = byValue.get(opt.value);
              return item ? renderOption(item, state) : <span>{opt.label}</span>;
            }
          : undefined
      }
    />
  );

  if (variant !== 'bar') {
    return selectControl;
  }

  return (
    <div
      data-testid={barTestId}
      className={cn(
        'm-settings-scope-bar flex items-center justify-between gap-3 border-b border-border-subtle py-2',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {barIcon ? (
          <span className="inline-flex shrink-0 items-center text-muted-foreground" aria-hidden="true">
            {barIcon}
          </span>
        ) : null}
        {barLabel ? (
          <span className="truncate text-caption font-medium text-muted-foreground">
            {barLabel}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 shrink-0 items-center">{selectControl}</div>
    </div>
  );
}
