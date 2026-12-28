import * as React from 'react';
import { Check } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { renderBotAvatar } from '../../utils/botAvatar.js';
import { OptionCardList, type OptionCardItem } from '../primitives/OptionCardList.js';
import { Select, type SelectOption } from '../primitives/Select.js';

export interface BotSelectorOption {
  readonly key?: string;
  readonly id: string;
  readonly avatarId?: string;
  readonly displayName: string;
  readonly avatar?: string;
  readonly count?: number;
  readonly subtitle?: React.ReactNode;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly nameBadge?: React.ReactNode;
  readonly trailing?: React.ReactNode;
  readonly dataAttributes?: Readonly<Record<string, string | undefined>>;
}

export interface BotSelectorProps {
  readonly id?: string;
  readonly profiles: readonly BotSelectorOption[];
  readonly value: string;
  readonly selectedValues?: readonly string[];
  readonly onChange: (value: string) => void;
  readonly onMultiChange?: (values: string[]) => void;
  readonly onSelectOption?: (option: BotSelectorOption) => void;
  readonly mode?: 'filter' | 'single' | 'multi';
  readonly variant?: 'chips' | 'select' | 'list';
  readonly listStyle?: 'divided' | 'cards' | 'filled' | 'card';
  readonly listRole?: 'list' | 'listbox' | 'group';
  readonly avatarSize?: number;
  readonly density?: 'desktop' | 'mobile';
  readonly triggerVariant?: 'field' | 'subtle' | 'ghost';
  readonly size?: 'default' | 'sm' | 'xs';
  readonly align?: 'start' | 'center' | 'end';
  readonly contentClassName?: string;
  readonly includeAll?: boolean;
  readonly allLabel?: string;
  readonly allCount?: number;
  readonly ariaLabel?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly stripTestId?: string;
  readonly chipTestIdPrefix?: string;
  readonly selectTestId?: string;
  readonly showCounts?: boolean;
}

export function BotMiniAvatar({
  id,
  label,
  avatar,
  size = 16,
}: {
  id: string;
  label: string;
  avatar?: string;
  size?: number;
}): React.ReactElement {
  const html = React.useMemo(() => renderBotAvatar(id, label, avatar, size, 'circle'), [id, label, avatar, size]);
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full',
        size >= 44 ? 'size-11' : size >= 36 ? 'size-9' : size >= 32 ? 'size-8' : size >= 24 ? 'size-6' : 'size-4',
      )}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/**
 * 全站唯一智能体选择器（统一替代定时任务筛选条、新建弹窗下拉、移动端克隆选择与群聊选角列表）。
 */
export function BotSelector({
  id,
  profiles,
  value,
  selectedValues = [],
  onChange,
  onMultiChange,
  onSelectOption,
  mode = 'single',
  variant = 'select',
  listStyle = 'divided',
  listRole,
  avatarSize,
  density = 'desktop',
  triggerVariant,
  size,
  align = 'start',
  contentClassName,
  includeAll = mode === 'filter',
  allLabel,
  allCount,
  ariaLabel,
  placeholder,
  disabled = false,
  className,
  stripTestId = 'bot-selector-strip',
  chipTestIdPrefix = 'bot-selector-chip',
  selectTestId,
  showCounts = false,
}: BotSelectorProps): React.ReactElement | null {
  const isMobile = density === 'mobile';
  const effectiveAllLabel = allLabel ?? t('automation.allProfiles');
  const effectiveAriaLabel = ariaLabel ?? t('automation.profileFilterAria');

  if (variant === 'chips') {
    return (
      <div
        id={id}
        role="group"
        aria-label={effectiveAriaLabel}
        data-testid={stripTestId}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) {
            e.currentTarget.scrollLeft += e.deltaY;
          }
        }}
        className={cn(
          'flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto scrollbar-none',
          isMobile && 'm-no-swipe py-1',
          className,
        )}
      >
        {includeAll ? (
          <button
            type="button"
            data-testid={`${chipTestIdPrefix}-all`}
            data-active={(value || 'all') === 'all' ? 'true' : 'false'}
            onClick={() => onChange('all')}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full border px-3 text-caption transition-colors cursor-pointer',
              isMobile ? 'min-h-11 px-4 text-aux' : 'h-7',
              (value || 'all') === 'all'
                ? 'border-border-strong bg-card-active font-medium text-foreground'
                : 'border-border-subtle bg-transparent text-muted-foreground hover:bg-card-hover hover:text-foreground',
            )}
          >
            <span>{effectiveAllLabel}</span>
            {showCounts && allCount !== undefined ? (
              <span className="font-code text-micro text-muted-foreground">{allCount}</span>
            ) : null}
          </button>
        ) : null}
        {profiles.map((p) => {
          const active = (value || 'all').toLowerCase() === p.id.toLowerCase();
          const label = p.displayName || p.id;
          return (
            <button
              key={p.id}
              type="button"
              data-testid={`${chipTestIdPrefix}-${p.id}`}
              data-active={active ? 'true' : 'false'}
              onClick={() => onChange(p.id)}
              className={cn(
                'inline-flex shrink-0 items-center gap-2 rounded-full border pl-1 pr-3 text-caption transition-colors cursor-pointer',
                isMobile ? 'min-h-11 pl-2 pr-4 text-aux' : 'h-7',
                active
                  ? 'border-border-strong bg-card-active font-medium text-foreground'
                  : 'border-border-subtle bg-transparent text-muted-foreground hover:bg-card-hover hover:text-foreground',
              )}
            >
              <BotMiniAvatar id={p.id} label={label} avatar={p.avatar} size={isMobile ? 20 : 16} />
              <span className="max-w-28 truncate">{label}</span>
              {showCounts && p.count !== undefined ? (
                <span className="font-code text-micro text-muted-foreground">{p.count}</span>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  }

  if (variant === 'list' && listStyle === 'card') {
    const resolvedAvatarSize = avatarSize ?? 32;
    const byId = new Map<string, BotSelectorOption>(profiles.map((p) => [p.id, p]));
    const cardItems: OptionCardItem[] = [
      ...(includeAll && mode !== 'multi'
        ? [
            {
              value: 'all',
              label: effectiveAllLabel,
              trailing:
                showCounts && allCount !== undefined ? (
                  <span className="shrink-0 font-code text-micro text-muted-foreground">{allCount}</span>
                ) : undefined,
              testId: `${chipTestIdPrefix}-all`,
            },
          ]
        : []),
      ...profiles.map<OptionCardItem>((p) => {
        const label = p.displayName || p.id;
        return {
          key: p.key ?? p.id,
          value: p.id,
          label: p.nameBadge ? (
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate" title={label}>{label}</span>
              {p.nameBadge}
            </span>
          ) : (
            label
          ),
          description: p.subtitle,
          leading: <BotMiniAvatar id={p.avatarId ?? p.id} label={label} avatar={p.avatar} size={resolvedAvatarSize} />,
          trailing:
            p.trailing ??
            (showCounts && p.count !== undefined ? (
              <span className="shrink-0 font-code text-micro text-muted-foreground">{p.count}</span>
            ) : undefined),
          disabled: p.disabled,
          testId: `${chipTestIdPrefix}-${p.id}`,
          dataAttributes: p.dataAttributes,
        };
      }),
    ];
    return (
      <OptionCardList
        id={id}
        value={includeAll && !value ? 'all' : value}
        groups={[{ options: cardItems }]}
        ariaLabel={effectiveAriaLabel}
        leadingStyle="avatar"
        elevated={false}
        disabled={disabled}
        className={className}
        data-testid={stripTestId}
        onChange={(nextId) => {
          if (nextId === 'all') {
            onChange('all');
            return;
          }
          const picked = byId.get(nextId);
          if (picked && onSelectOption) {
            onSelectOption(picked);
            return;
          }
          onChange(nextId);
        }}
      />
    );
  }

  if (variant === 'list') {
    const selectedSet = new Set(selectedValues.map((v) => v.toLowerCase()));
    const filled = listStyle === 'filled';
    const isCards = listStyle !== 'divided';
    const resolvedAvatarSize = avatarSize ?? (isCards ? 36 : 24);
    // 单选行先收起留白，长名称按内容撑高，余下名单滚动。
    const filledCard = (selected: boolean): string => cn(
      'box-border rounded-window border px-3 text-foreground motion-reduce:transition-none',
      !isMobile ? 'min-h-18 py-3' : mode === 'multi' ? 'min-h-16 shrink-0 py-3' : 'basis-20 min-h-min py-2',
      selected
        ? 'border-primary-border bg-primary-subtle'
        : 'border-border-subtle bg-card hover:bg-card-hover active:bg-card-active',
    );
    return (
      <div
        id={id}
        role={listRole ?? (mode === 'multi' ? 'group' : 'listbox')}
        aria-label={effectiveAriaLabel}
        data-testid={stripTestId}
        className={cn(
          'flex flex-col',
          filled && mode === 'multi' ? 'gap-2' : isCards ? 'gap-1' : 'divide-y divide-border-subtle',
          className,
        )}
      >
        {includeAll && mode !== 'multi' ? (
          <button
            type="button"
            data-testid={`${chipTestIdPrefix}-all`}
            data-active={(value || 'all') === 'all' ? 'true' : 'false'}
            onClick={() => onChange('all')}
            className={cn(
              'flex w-full cursor-pointer items-center gap-3 border-0 px-3 text-left transition-colors',
              filled ? filledCard((value || 'all') === 'all') : cn(
                isCards ? 'min-h-12 rounded-window py-2' : isMobile ? 'min-h-11 py-2' : 'min-h-10 py-2',
                (value || 'all') === 'all'
                  ? 'bg-card-active text-foreground'
                  : 'bg-transparent hover:bg-card-hover text-foreground',
              ),
            )}
          >
            <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              {effectiveAllLabel}
            </span>
            {showCounts && allCount !== undefined ? (
              <span className="shrink-0 font-code text-micro text-muted-foreground">{allCount}</span>
            ) : null}
            {(value || 'all') === 'all' ? (
              <Check size={14} className="shrink-0 text-primary" aria-hidden="true" />
            ) : null}
          </button>
        ) : null}
        {profiles.map((p) => {
          const label = p.displayName || p.id;
          const isSelected =
            typeof p.selected === 'boolean'
              ? p.selected
              : mode === 'multi'
                ? selectedSet.has(p.id.toLowerCase())
                : value.toLowerCase() === p.id.toLowerCase();
          return (
            <button
              key={p.key ?? p.id}
              type="button"
              role={mode === 'multi' ? 'checkbox' : undefined}
              aria-checked={mode === 'multi' ? isSelected : undefined}
              disabled={disabled || p.disabled}
              data-testid={`${chipTestIdPrefix}-${p.id}`}
              data-active={isSelected ? 'true' : 'false'}
              {...p.dataAttributes}
              onClick={() => {
                if (onSelectOption) {
                  onSelectOption(p);
                  return;
                }
                if (mode === 'multi' && onMultiChange) {
                  const next = isSelected
                    ? selectedValues.filter((item) => item.toLowerCase() !== p.id.toLowerCase())
                    : [...selectedValues, p.id];
                  onMultiChange(next);
                } else {
                  onChange(p.id);
                }
              }}
              className={cn(
                'group flex w-full cursor-pointer items-center gap-3 border-0 px-4 text-left transition-colors disabled:pointer-events-none disabled:opacity-50',
                filled ? filledCard(isSelected) : cn(
                  isCards
                    ? cn(
                        isMobile ? 'min-h-16 py-4' : 'min-h-16 py-3',
                        mode === 'multi' ? 'rounded-panel' : 'rounded-window',
                      )
                    : isMobile ? 'min-h-11 py-2' : 'min-h-10 py-2',
                  isSelected
                    ? isCards && mode === 'multi'
                      ? 'bg-card text-foreground shadow-card'
                      : 'bg-card-active text-foreground'
                    : 'bg-transparent text-foreground hover:bg-card-hover active:bg-card-active',
                ),
              )}
            >
              <BotMiniAvatar id={p.avatarId ?? p.id} label={label} avatar={p.avatar} size={resolvedAvatarSize} />
              <span className={filled ? cn('flex min-w-0 flex-1 flex-col', (!isMobile || mode === 'multi') && 'gap-1') : 'min-w-0 flex-1 space-y-1'}>
                {p.nameBadge ? (
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate text-body font-medium text-foreground" title={label}>{label}</span>
                    {p.nameBadge}
                  </span>
                ) : (
                  <span className={cn('block', filled ? 'wrap-anywhere' : 'truncate', 'text-body font-medium text-foreground')}>
                    {label}
                  </span>
                )}
                {p.subtitle ? (
                  <span className={cn(
                    'block text-muted-foreground',
                    filled || p.nameBadge ? 'text-description' : 'text-caption',
                    typeof p.subtitle === 'string' && 'truncate',
                  )}>
                    {p.subtitle}
                  </span>
                ) : null}
              </span>
              {p.trailing}
              {showCounts && p.count !== undefined ? (
                <span className="shrink-0 font-code text-micro text-muted-foreground">{p.count}</span>
              ) : null}
              {isCards && mode === 'multi' ? (
                <span
                  className={cn(
                    'flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors motion-reduce:transition-none',
                    isSelected
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border-strong bg-transparent',
                  )}
                >
                  {isSelected ? <Check size={12} strokeWidth={2.5} aria-hidden="true" /> : null}
                </span>
              ) : isSelected ? (
                <Check size={14} className="shrink-0 text-primary" aria-hidden="true" />
              ) : null}
            </button>
          );
        })}
      </div>
    );
  }

  const byId = new Map<string, BotSelectorOption>(profiles.map((p) => [p.id, p]));
  const options: SelectOption[] = [
    ...(includeAll ? [{ value: 'all', label: effectiveAllLabel }] : []),
    ...profiles.map((p) => ({
      value: p.id,
      label: p.displayName || p.id,
      disabled: p.disabled,
    })),
  ];

  return (
    <Select
      id={id}
      value={value}
      groups={[{ label: '', options }]}
      onChange={onChange}
      ariaLabel={effectiveAriaLabel}
      placeholder={placeholder}
      disabled={disabled}
      variant={triggerVariant ?? 'field'}
      density={density}
      size={size ?? (isMobile ? 'default' : 'sm')}
      align={align}
      contentClassName={contentClassName ?? 'w-56'}
      data-testid={selectTestId}
      className={className}
      renderValue={(val) => {
        if (includeAll && val === 'all') {
          return <span className="truncate text-foreground">{effectiveAllLabel}</span>;
        }
        const picked = byId.get(val);
        if (!picked) {
          return <span className="truncate text-muted-foreground">{placeholder ?? ''}</span>;
        }
        const label = picked.displayName || picked.id;
        return (
          <span className="flex min-w-0 items-center gap-2">
            <BotMiniAvatar
              id={picked.avatarId ?? picked.id}
              label={label}
              avatar={picked.avatar}
              size={isMobile && picked.subtitle ? 20 : 16}
            />
            <span className="min-w-10 truncate text-foreground">{label}</span>
            {picked.subtitle ? (
              <span className="min-w-0 max-w-28 shrink truncate text-caption text-muted-foreground">
                · {picked.subtitle}
              </span>
            ) : null}
          </span>
        );
      }}
      renderOption={(option) => {
        if (includeAll && option.value === 'all') {
          return (
            <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
              <span className="truncate">{effectiveAllLabel}</span>
              {showCounts && allCount !== undefined ? (
                <span className="shrink-0 font-code text-micro text-muted-foreground">{allCount}</span>
              ) : null}
            </span>
          );
        }
        const item = byId.get(option.value);
        if (!item) return <span className="truncate">{option.label}</span>;
        const label = item.displayName || item.id;
        return (
          <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <BotMiniAvatar
                id={item.avatarId ?? item.id}
                label={label}
                avatar={item.avatar}
                size={item.subtitle ? (isMobile ? 24 : 20) : 16}
              />
              {item.subtitle ? (
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium text-foreground">{label}</span>
                  <span className="truncate text-caption text-muted-foreground">{item.subtitle}</span>
                </span>
              ) : (
                <span className="truncate">{label}</span>
              )}
            </span>
            {showCounts && item.count !== undefined ? (
              <span className="shrink-0 font-code text-micro text-muted-foreground">{item.count}</span>
            ) : null}
          </span>
        );
      }}
    />
  );
}
