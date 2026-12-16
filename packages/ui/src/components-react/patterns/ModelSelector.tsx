import * as React from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { resolveProviderVendorId } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { selectTriggerVariants } from './selectTrigger.js';
import { describeModelVendorIcon, describeVendorIcon, type VendorIconDescriptor } from '../../lib/vendorIcon.js';
import { presentModel, type ModelPresentation } from '../../lib/modelPresentation.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import { Input } from '../primitives/Input.js';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../primitives/Menu.js';

/** 共享 `.vendor-icon` 五态 DOM 渲染内核，供模型维度与厂商维度共用，避免重复拼装。 */
function VendorIconView({
  icon,
  className = 'text-muted-foreground',
  suppressBadge = false,
}: {
  icon: VendorIconDescriptor;
  className?: string;
  suppressBadge?: boolean;
}): React.ReactElement | null {
  const classes = ['vendor-icon', className].filter(Boolean).join(' ');
  const boxStyle: React.CSSProperties = { width: icon.size, height: icon.size };

  if (icon.variant === 'badge') {
    if (suppressBadge) return null;
    return (
      <span className={`${classes} vendor-icon--badge`} style={boxStyle} aria-hidden="true">
        {icon.badgeLetter}
      </span>
    );
  }

  // SAFETY: CSS 自定义属性不在 React.CSSProperties 的类型面内；值来自已判定的厂商资产路径。
  const monoSrc = { '--vendor-icon-src': `url('${icon.monoSrc}')` } as React.CSSProperties;
  const mono = <span className="vendor-icon__mono" style={monoSrc} />;
  const color = (
    <img
      className="vendor-icon__color"
      src={icon.colorSrc}
      alt=""
      width={icon.size}
      height={icon.size}
      draggable={false}
      decoding="async"
    />
  );

  if (icon.variant === 'mono') {
    return <span className={classes} style={boxStyle} aria-hidden="true">{mono}</span>;
  }
  if (icon.variant === 'color') {
    return <span className={classes} style={boxStyle} aria-hidden="true">{color}</span>;
  }
  const dualClass = icon.variant === 'dual-inverse' ? 'vendor-icon--dual vendor-icon--dual-inverse' : 'vendor-icon--dual';
  return (
    <span className={`${classes} ${dualClass}`} style={boxStyle} aria-hidden="true">
      {color}
      {mono}
    </span>
  );
}

/** 模型厂商图标（跨端统一品牌资产解析）。 */
export function ModelVendorIcon({
  modelId,
  providerName = '',
  size = 14,
  className = 'text-muted-foreground',
}: {
  modelId: string;
  providerName?: string;
  size?: number;
  className?: string;
}): React.ReactElement {
  const icon = describeModelVendorIcon(modelId, providerName, { size });
  return <VendorIconView icon={icon} className={className} /> as React.ReactElement;
}

/** 提供商/厂商维度图标。 */
export function ProviderVendorIcon({
  providerSlug,
  providerName = '',
  size = 14,
  className = 'text-muted-foreground',
  suppressBadge = false,
}: {
  providerSlug: string;
  providerName?: string;
  size?: number;
  className?: string;
  suppressBadge?: boolean;
}): React.ReactElement | null {
  const vendorId = resolveProviderVendorId(providerSlug, providerName);
  const icon = describeVendorIcon({
    vendorId,
    label: providerName || providerSlug,
    size,
  });
  return <VendorIconView icon={icon} className={className} suppressBadge={suppressBadge} />;
}

/** 一行模型：图标 + 计算后的完整可读名。 */
export function ModelOptionRow({
  modelId,
  providerName,
  current,
  selected,
  size = 'compact',
}: {
  modelId: string;
  providerName: string;
  current?: boolean;
  selected?: boolean;
  size?: 'compact' | 'comfortable';
}): React.ReactElement {
  const view: ModelPresentation = presentModel(modelId, providerName);
  const nameClass = size === 'comfortable' ? 'text-body font-medium' : 'text-aux';
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <ModelVendorIcon modelId={modelId} providerName={providerName} />
      <span className={`min-w-0 flex-1 truncate ${nameClass} text-foreground`}>{view.name}</span>
      {current ? <span className="shrink-0 text-micro text-success">{t('settings.providerCurrent')}</span> : null}
      {selected ? <Check aria-hidden="true" className="size-4 shrink-0 text-foreground" strokeWidth={2.2} /> : null}
    </span>
  );
}

export interface ModelSearchKeyEvent {
  key: string;
  shiftKey?: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
  currentTarget: {
    closest: (selector: string) => {
      querySelectorAll: (selector: string) => ArrayLike<{ focus?: () => void }>;
    } | null;
  };
}

/** 隔离并接管下拉搜索输入框的键盘事件。 */
export function handleModelSearchKeyDown(
  event: ModelSearchKeyEvent,
  options: { closeMenu: () => void },
): void {
  const queryItems = (): ArrayLike<{ focus?: () => void }> =>
    event.currentTarget
      .closest('[data-radix-menu-content]')
      ?.querySelectorAll('[role="menuitem"]:not([data-disabled]), [role="menuitemradio"]:not([data-disabled])') ?? [];

  if (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)) {
    event.preventDefault();
    event.stopPropagation();
    const items = queryItems();
    if (items.length > 0) {
      items[0].focus?.();
    } else if (event.key === 'Tab') {
      options.closeMenu();
    }
    return;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    event.stopPropagation();
    const items = queryItems();
    if (items.length > 0) {
      items[items.length - 1].focus?.();
    }
    return;
  }
  if (event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    options.closeMenu();
    return;
  }
  if (event.key !== 'Escape') {
    event.stopPropagation();
  }
}

export interface ModelSelectorGroup {
  readonly id: string;
  readonly label: string;
  readonly models: readonly string[];
}

export interface ModelSelectorProps {
  readonly value: string;
  readonly groups: readonly ModelSelectorGroup[];
  readonly onChange: (modelId: string, providerId?: string) => void;
  readonly ariaLabel: string;
  readonly placeholder?: string;
  readonly presentation?: 'menu' | 'sheet';
  readonly density?: 'desktop' | 'mobile';
  readonly variant?: 'field' | 'ghost';
  readonly disabled?: boolean;
  readonly className?: string;
  readonly 'data-testid'?: string;
}

/**
 * 全站统一模型选择器（支持桌面 Menu 下拉与移动端底部 Sheet，统一消费 primitives/Input search 与 ModelOptionRow）。
 */
export function ModelSelector({
  value,
  groups,
  onChange,
  ariaLabel,
  placeholder,
  presentation,
  density = 'desktop',
  variant = 'field',
  disabled = false,
  className,
  'data-testid': dataTestId,
}: ModelSelectorProps): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const useSheet = presentation === 'sheet' || (!presentation && density === 'mobile');
  const needle = query.trim().toLowerCase();

  const matchedGroup = groups.find((g) => g.models.includes(value));
  const selectedLabel = value ? presentModel(value, matchedGroup?.label ?? '').name : '';

  const filteredGroups = React.useMemo(() => {
    if (!needle) return groups;
    return groups
      .map((g) => ({
        ...g,
        models: g.models.filter((m) => {
          const disp = presentModel(m, g.label).name.toLowerCase();
          return disp.includes(needle) || m.toLowerCase().includes(needle) || g.label.toLowerCase().includes(needle);
        }),
      }))
      .filter((g) => g.models.length > 0);
  }, [groups, needle]);

  const triggerNode = (
    <button
      type="button"
      data-testid={dataTestId}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={useSheet ? () => setOpen(true) : undefined}
      className={cn(selectTriggerVariants({ variant, density }), className)}
    >
      {value ? (
        <>
          <ModelVendorIcon modelId={value} providerName={matchedGroup?.label ?? ''} size={16} />
          <span className="min-w-0 flex-1 truncate text-foreground">{selectedLabel}</span>
        </>
      ) : (
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {placeholder ?? t('settings.providerModelPick')}
        </span>
      )}
      <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );

  const searchBar = (
    <div className="flex items-center gap-2 rounded-panel border border-border-subtle bg-card px-3">
      <Search size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
      <Input
        variant="ghost"
        size="sm"
        density={density}
        value={query}
        placeholder={t('settings.providerModelSearchPlaceholder')}
        aria-label={t('settings.providerModelSearchPlaceholder')}
        onChange={(e) => setQuery(e.target.value)}
        className="flex-1 px-0"
      />
      {query ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('rail.clearSearch')}
          onClick={() => setQuery('')}
        >
          <X size={12} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );

  if (useSheet) {
    return (
      <>
        {triggerNode}
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setQuery('');
          }}
        >
          <DialogContent mobileSheet portal={false} className="gap-3 p-4">
            <DialogTitle className="text-section font-semibold text-foreground">{ariaLabel}</DialogTitle>
            <DialogDescription className="sr-only">{ariaLabel}</DialogDescription>
            {searchBar}
            <div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
              {filteredGroups.length === 0 ? (
                <p className="py-4 text-center text-caption text-muted-foreground">
                  {t('settings.providerModelSearchEmpty')}
                </p>
              ) : (
                filteredGroups.map((group) => (
                  <div key={group.id} className="flex flex-col gap-1">
                    {filteredGroups.length > 1 && group.label ? (
                      <div className="px-2 py-1 text-caption font-medium text-muted-foreground">{group.label}</div>
                    ) : null}
                    {group.models.map((modelId) => {
                      const active = modelId === value;
                      return (
                        <button
                          key={`${group.id}:${modelId}`}
                          type="button"
                          onClick={() => {
                            onChange(modelId, group.id);
                            setOpen(false);
                            setQuery('');
                          }}
                          className={cn(
                            'flex min-h-11 w-full items-center gap-2 rounded-card px-3 text-left transition-colors',
                            active ? 'bg-card-active' : 'hover:bg-card-hover',
                          )}
                        >
                          <ModelOptionRow
                            modelId={modelId}
                            providerName={group.label}
                            selected={active}
                            size="comfortable"
                          />
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <MenuTrigger asChild>{triggerNode}</MenuTrigger>
      <MenuContent align="start" className="z-menu w-80 p-2">
        <div
          className="pb-2"
          onKeyDown={(event) => handleModelSearchKeyDown(event, { closeMenu: () => setOpen(false) })}
        >
          {searchBar}
        </div>
        <div className="max-h-64 overflow-y-auto scrollbar-thin">
          {filteredGroups.length === 0 ? (
            <p className="px-3 py-4 text-center text-caption text-muted-foreground">
              {t('settings.providerModelSearchEmpty')}
            </p>
          ) : (
            filteredGroups.map((group) => (
              <React.Fragment key={group.id}>
                {filteredGroups.length > 1 && group.label ? (
                  <div className="px-2 py-1 text-micro text-muted-foreground">{group.label}</div>
                ) : null}
                {group.models.map((modelId) => (
                  <MenuItem
                    key={`${group.id}:${modelId}`}
                    onSelect={() => onChange(modelId, group.id)}
                  >
                    <ModelOptionRow
                      modelId={modelId}
                      providerName={group.label}
                      selected={modelId === value}
                    />
                  </MenuItem>
                ))}
              </React.Fragment>
            ))
          )}
        </div>
      </MenuContent>
    </Menu>
  );
}
