import * as React from 'react';
import { Check, ChevronsUpDown, Layers, Search, X } from 'lucide-react';
import { resolveProviderVendorId } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { selectTriggerVariants } from './selectTrigger.js';
import { describeModelVendorIcon, describeVendorIcon, type VendorIconDescriptor } from '../../lib/vendorIcon.js';
import { presentModel, type ModelPresentation } from '../../lib/modelPresentation.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import { Select } from '../primitives/Select.js';
import { Input } from '../primitives/Input.js';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../primitives/Menu.js';

/** 共享 `.vendor-icon` 五态 DOM 渲染内核，供模型维度与厂商维度共用，避免重复拼装。 */
function VendorIconView({
  icon,
  className = 'text-muted-foreground',
  suppressBadge = false,
  title,
}: {
  icon: VendorIconDescriptor;
  className?: string;
  suppressBadge?: boolean;
  title?: string;
}): React.ReactElement | null {
  const classes = ['vendor-icon', className].filter(Boolean).join(' ');
  const boxStyle: React.CSSProperties = { width: icon.size, height: icon.size };
  const resolvedTitle = title || undefined;

  if (icon.variant === 'badge') {
    if (suppressBadge) return null;
    return (
      <span className={`${classes} vendor-icon--badge`} style={boxStyle} title={resolvedTitle} aria-hidden="true">
        {icon.badgeLetter}
      </span>
    );
  }

  const isFileProtocol = typeof location !== 'undefined' && location.protocol === 'file:';
  // SAFETY: CSS 自定义属性不在 React.CSSProperties 的类型面内；值来自已判定的厂商资产路径。
  const monoSrc = { '--vendor-icon-src': `url('${icon.monoSrc}')` } as React.CSSProperties;
  const mono = isFileProtocol ? (
    <img
      className="vendor-icon__mono vendor-icon__local"
      src={icon.monoSrc}
      alt=""
      width={icon.size}
      height={icon.size}
      draggable={false}
      decoding="async"
    />
  ) : (
    <span className="vendor-icon__mono" style={monoSrc} />
  );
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
    return <span className={classes} style={boxStyle} title={resolvedTitle} aria-hidden="true">{mono}</span>;
  }
  if (icon.variant === 'color') {
    return <span className={classes} style={boxStyle} title={resolvedTitle} aria-hidden="true">{color}</span>;
  }
  const dualClass = icon.variant === 'dual-inverse' ? 'vendor-icon--dual vendor-icon--dual-inverse' : 'vendor-icon--dual';
  return (
    <span className={`${classes} ${dualClass}`} style={boxStyle} title={resolvedTitle} aria-hidden="true">
      {color}
      {mono}
    </span>
  );
}

/** 通用厂商图标（按已解析的 vendorId 与兜底首字母标签渲染）。 */
export function VendorIcon({
  vendorId,
  label = '',
  size = 14,
  className = 'text-muted-foreground',
  suppressBadge = false,
  title,
}: {
  vendorId: string;
  label?: string;
  size?: number;
  className?: string;
  suppressBadge?: boolean;
  title?: string;
}): React.ReactElement | null {
  const icon = describeVendorIcon({ vendorId, label, size });
  return <VendorIconView icon={icon} className={className} suppressBadge={suppressBadge} title={title} />;
}

/** 模型厂商图标（跨端统一品牌资产解析）。 */
export function ModelVendorIcon({
  modelId,
  providerName = '',
  size = 14,
  className = 'text-muted-foreground',
  suppressBadge = false,
  title,
}: {
  modelId: string;
  providerName?: string;
  size?: number;
  className?: string;
  suppressBadge?: boolean;
  title?: string;
}): React.ReactElement | null {
  const icon = describeModelVendorIcon(modelId, providerName, { size });
  return <VendorIconView icon={icon} className={className} suppressBadge={suppressBadge} title={title} />;
}

/** 提供商/厂商维度图标。 */
export function ProviderVendorIcon({
  providerSlug,
  providerName = '',
  size = 14,
  className = 'text-muted-foreground',
  suppressBadge = false,
  title,
}: {
  providerSlug: string;
  providerName?: string;
  size?: number;
  className?: string;
  suppressBadge?: boolean;
  title?: string;
}): React.ReactElement | null {
  const vendorId = resolveProviderVendorId(providerSlug, providerName);
  const icon = describeVendorIcon({
    vendorId,
    label: providerName || providerSlug,
    size,
  });
  if (suppressBadge && icon.variant === 'badge') {
    return <Layers size={size} className={className} aria-hidden="true" />;
  }
  return <VendorIconView icon={icon} className={className} suppressBadge={suppressBadge} title={title} />;
}

export const modelOptionState = (selected: boolean): string => selected
  ? 'bg-card-active ring-1 ring-inset ring-primary-border focus:bg-card-active'
  : 'hover:bg-card-hover';

/** 一行模型：图标 + 可读名 + 可选副标签 + 选中勾选，供设置/浮层/切换弹窗全端共用。 */
export function ModelOptionRow({
  modelId,
  providerName,
  current,
  selected,
  pending,
  meta,
  grouped = false,
  iconSize = 15,
  size = 'compact',
}: {
  modelId: string;
  providerName: string;
  current?: boolean;
  selected?: boolean;
  pending?: boolean;
  meta?: string;
  iconSize?: number;
  grouped?: boolean;
  size?: 'compact' | 'comfortable';
}): React.ReactElement {
  const view: ModelPresentation = presentModel(modelId, providerName);
  const nameClass = size === 'comfortable' ? 'text-body font-medium' : 'text-aux font-medium';
  return (
    <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {!grouped ? <ModelVendorIcon modelId={modelId} providerName={providerName} size={iconSize} /> : null}
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-foreground',
            nameClass,
            selected && 'text-info font-semibold',
          )}
        >
          {view.name}
        </span>
      </span>
      {meta || current || selected || pending ? (
        <span className="flex shrink-0 items-center gap-2">
          {meta ? (
            <span className="font-code text-micro text-muted-foreground tabular-nums">{meta}</span>
          ) : null}
          {current ? (
            <span className="shrink-0 rounded-full surface-success-pill px-2 py-1 text-micro font-medium">
              {t('settings.providerCurrent')}
            </span>
          ) : null}
          {pending || selected ? (
            <Check aria-hidden="true" className="size-4 shrink-0 text-info" strokeWidth={2.5} />
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

export interface ModelSearchBarProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly ariaLabel?: string;
  readonly inputRef?: React.Ref<HTMLInputElement>;
  readonly disabled?: boolean;
  readonly density?: 'desktop' | 'mobile';
  readonly dataSearchAttr?: string;
  readonly onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
}

/** 统一内陷式模型搜索栏（供所有模型选择下拉与弹框复用）。 */
export function ModelProviderFilter({ providers, value, onChange }: {
  providers: readonly { id: string; label: string }[];
  value: string | null;
  onChange: (provider: string | null) => void;
}): React.ReactElement {
  const all = t('dock.allProviders');
  return (
    <Select
      data-testid="model-provider-filter"
      size="sm"
      fit="auto"
      align="end"
      variant="ghost"
      className="max-w-32 gap-1 px-0"
      contentClassName="model-provider-menu w-56"
      ariaLabel={all}
      value={value ?? ''}
      groups={[{ label: '', options: [
        { value: '', label: all },
        ...providers.map(({ id, label }) => ({ value: id, label })),
      ] }]}
      onChange={next => onChange(next || null)}
    />
  );
}

export function ModelSearchBar({
  value,
  onChange,
  placeholder,
  ariaLabel,
  inputRef,
  disabled = false,
  density = 'desktop',
  dataSearchAttr,
  onKeyDown,
}: ModelSearchBarProps): React.ReactElement {
  const isMobile = density === 'mobile';
  return (
    <div
      className={cn(
        'flex items-center gap-2 px-3',
        isMobile
          ? 'rounded-card border border-border bg-input focus-within:border-border-strong focus-within:ring-1 focus-within:ring-ring/30'
          : 'rounded-card border border-border bg-input focus-within:border-ring',
      )}
      onKeyDown={onKeyDown}
    >
      <Search size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
      <Input
        ref={inputRef}
        variant="ghost"
        size={isMobile ? 'default' : 'sm'}
        density={density}
        type="text"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        {...(dataSearchAttr ? { [dataSearchAttr]: 'true' } : {})}
        onChange={(event) => onChange(event.target.value)}
        className={cn('min-w-0 flex-1 px-0 focus:outline-none', isMobile ? 'text-body' : 'h-8 text-aux')}
      />
      {value ? (
        <Button
          type="button"
          variant="ghost"
          size={isMobile ? 'icon' : 'icon-xs'}
          density={density}
          disabled={disabled}
          aria-label={t('rail.clearSearch')}
          onClick={() => onChange('')}
        >
          <X size={12} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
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

export interface HorizontalSourceRailItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
  readonly providerSlug?: string;
  readonly providerName?: string;
  readonly dataFilter?: string;
}

export interface HorizontalSourceRailProps {
  readonly items: readonly HorizontalSourceRailItem[];
  readonly activeId: string;
  readonly onSelect: (id: string) => void;
  readonly density?: 'desktop' | 'mobile';
  readonly ariaLabel?: string;
  readonly dataTestId?: string;
  readonly dataFilterStrip?: string;
  readonly className?: string;
}

/**
 * 全端统一可横滑源轨：鼠标滚轮自动转横向滚动 + 指针拖拽滑动 + 动态左右边缘渐隐遮罩。
 */
export function HorizontalSourceRail({
  items,
  activeId,
  onSelect,
  density = 'desktop',
  ariaLabel,
  dataTestId,
  dataFilterStrip,
  className,
}: HorizontalSourceRailProps): React.ReactElement {
  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  const dragRef = React.useRef<{ active: boolean; startX: number; scrollStart: number; moved: boolean }>({
    active: false,
    startX: 0,
    scrollStart: 0,
    moved: false,
  });
  const [fades, setFades] = React.useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const [dragging, setDragging] = React.useState(false);

  const syncFades = React.useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setFades((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  React.useLayoutEffect(() => {
    syncFades();
  }, [items, syncFades]);

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    const el = scrollerRef.current;
    if (!el || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    if (el.scrollWidth <= el.clientWidth) return;
    event.preventDefault();
    el.scrollLeft += event.deltaY;
    syncFades();
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    const el = scrollerRef.current;
    if (!el) return;
    dragRef.current = {
      active: true,
      startX: event.clientX,
      scrollStart: el.scrollLeft,
      moved: false,
    };
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const el = scrollerRef.current;
    if (!el || !dragRef.current.active) return;
    const dx = event.clientX - dragRef.current.startX;
    if (Math.abs(dx) > 4) {
      dragRef.current.moved = true;
    }
    el.scrollLeft = dragRef.current.scrollStart - dx;
    syncFades();
  };

  const endDrag = (): void => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    setDragging(false);
  };

  return (
    <div
      data-testid={dataTestId}
      data-provider-filter-strip={dataFilterStrip}
      className={cn(
        'model-source-rail',
        fades.left && 'can-left',
        fades.right && 'can-right',
        className,
      )}
    >
      <div
        ref={scrollerRef}
        role="group"
        aria-label={ariaLabel}
        onScroll={syncFades}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className={cn(
          'model-source-rail__scroll',
          density === 'mobile' && 'is-mobile',
          dragging && 'is-dragging',
        )}
      >
        {items.map((item) => {
          const active = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              data-provider-filter={item.dataFilter}
              data-density={density}
              aria-pressed={active}
              onClick={() => {
                if (dragRef.current.moved) {
                  dragRef.current.moved = false;
                  return;
                }
                onSelect(item.id);
              }}
              className={cn(
                'model-source-rail__pill',
                density === 'mobile' && 'is-mobile',
                active && 'is-active',
              )}
            >
              {item.providerSlug ? (
                <ProviderVendorIcon
                  providerSlug={item.providerSlug}
                  providerName={item.providerName ?? item.label}
                  size={12}
                />
              ) : null}
              <span className="truncate">{item.label}</span>
              {typeof item.count === 'number' ? (
                <span className="model-source-rail__count">{item.count}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div className="model-source-rail__fade model-source-rail__fade--left" aria-hidden="true" />
      <div className="model-source-rail__fade model-source-rail__fade--right" aria-hidden="true" />
    </div>
  );
}

export interface ModelTriggerButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  readonly modelId?: string;
  readonly providerName?: string;
  readonly label?: string;
  readonly placeholder?: string;
  readonly tone?: 'default' | 'warning';
  readonly trailing?: React.ReactNode;
  readonly variant?: 'field' | 'subtle' | 'ghost';
  readonly size?: 'default' | 'sm' | 'xs';
  readonly density?: 'desktop' | 'mobile';
  readonly 'data-testid'?: string;
}

/**
 * 统一模型选择入口触发按钮（供 ModelSelector、ModelPickerField、GroupedModelSelect 共用），
 * 锁定 `[厂商图标] [模型名] [可选扩展尾标] [ChevronsUpDown]` 的一致视觉语法。
 */
export const ModelTriggerButton = React.forwardRef<HTMLButtonElement, ModelTriggerButtonProps>(
  function ModelTriggerButton(
    {
      modelId,
      providerName,
      label,
      placeholder,
      tone = 'default',
      trailing,
      variant = 'field',
      size = 'default',
      density = 'desktop',
      className,
      disabled = false,
      type = 'button',
      ...rest
    },
    ref,
  ) {
    const hasModel = Boolean(modelId && modelId.trim().length > 0);
    return (
      <button
        ref={ref}
        type={type}
        data-model-trigger="true"
        disabled={disabled}
        className={cn('group', selectTriggerVariants({ variant, size, density }), className)}
        {...rest}
      >
        {hasModel ? (
          <>
            <ModelVendorIcon modelId={modelId ?? ''} providerName={providerName ?? ''} size={16} />
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-body font-medium',
                tone === 'warning' ? 'text-warning' : 'text-foreground',
              )}
            >
              {label || modelId}
            </span>
            {trailing}
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-body text-muted-foreground">
            {placeholder ?? t('settings.providerModelPick')}
          </span>
        )}
        <ChevronsUpDown
          aria-hidden="true"
          strokeWidth={1.75}
          className="size-3 shrink-0 text-muted-foreground opacity-50 transition-opacity group-hover:opacity-95 group-focus-visible:opacity-95"
        />
      </button>
    );
  },
);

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
  readonly variant?: 'field' | 'subtle' | 'ghost';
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
  const [activeGroupId, setActiveGroupId] = React.useState<string>('all');
  const useSheet = presentation === 'sheet' || (!presentation && density === 'mobile');
  const needle = query.trim().toLowerCase();

  const matchedGroup = groups.find((g) => g.models.includes(value));
  const selectedLabel = value ? presentModel(value, matchedGroup?.label ?? '').name : '';

  const totalModels = React.useMemo(
    () => groups.reduce((sum, g) => sum + g.models.length, 0),
    [groups],
  );
  const railItems = React.useMemo<HorizontalSourceRailItem[]>(() => {
    if (groups.length <= 1) return [];
    return [
      { id: 'all', label: t('dock.allModels'), count: totalModels },
      ...groups.map((g) => ({
        id: g.id,
        label: g.label || g.id,
        count: g.models.length,
        providerSlug: g.id,
        providerName: g.label || g.id,
      })),
    ];
  }, [groups, totalModels]);

  const effectiveGroupId = !needle && groups.some((g) => g.id === activeGroupId) ? activeGroupId : 'all';

  const filteredGroups = React.useMemo(() => {
    if (needle) {
      return groups
        .map((g) => ({
          ...g,
          models: g.models.filter((m) => {
            const disp = presentModel(m, g.label).name.toLowerCase();
            return disp.includes(needle) || m.toLowerCase().includes(needle) || g.label.toLowerCase().includes(needle);
          }),
        }))
        .filter((g) => g.models.length > 0);
    }
    return effectiveGroupId === 'all' ? groups : groups.filter((g) => g.id === effectiveGroupId);
  }, [groups, needle, effectiveGroupId]);

  const triggerNode = (
    <ModelTriggerButton
      data-testid={dataTestId}
      aria-label={ariaLabel}
      disabled={disabled}
      variant={variant}
      density={density}
      className={className}
      modelId={value}
      providerName={matchedGroup?.label ?? ''}
      label={selectedLabel}
      placeholder={placeholder}
      onClick={useSheet ? () => setOpen(true) : undefined}
    />
  );

  const searchBar = (
    <ModelSearchBar
      value={query}
      onChange={setQuery}
      placeholder={t('settings.providerModelSearchPlaceholder')}
      ariaLabel={t('settings.providerModelSearchPlaceholder')}
      density={density}
    />
  );

  if (useSheet) {
    return (
      <>
        {triggerNode}
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) {
              setQuery('');
              setActiveGroupId('all');
            }
          }}
        >
          <DialogContent mobileSheet className="gap-2 p-4">
            <DialogTitle className="text-section font-semibold text-foreground">{ariaLabel}</DialogTitle>
            <DialogDescription className="sr-only">{ariaLabel}</DialogDescription>
            {railItems.length > 0 && !needle ? (
              <HorizontalSourceRail
                items={railItems}
                activeId={effectiveGroupId}
                onSelect={(id) => setActiveGroupId(id)}
                density="mobile"
                ariaLabel={ariaLabel}
              />
            ) : null}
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
                      <div className="flex items-center gap-2 px-2 py-1 text-caption font-medium text-muted-foreground">
                        <ProviderVendorIcon providerSlug={group.id} providerName={group.label} size={12} />
                        <span className="truncate">{group.label}</span>
                      </div>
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
                            setActiveGroupId('all');
                          }}
                          className={cn(
                            'flex min-h-12 w-full items-center gap-2 rounded-card px-3 text-left transition-colors',
                            modelOptionState(active),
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
        if (!next) {
          setQuery('');
          setActiveGroupId('all');
        }
      }}
    >
      <MenuTrigger asChild>{triggerNode}</MenuTrigger>
      <MenuContent align="start" className="z-menu w-96 border-border-strong p-2">
        <div
          className="pb-2"
          onKeyDown={(event) => handleModelSearchKeyDown(event, { closeMenu: () => setOpen(false) })}
        >
          {searchBar}
        </div>
        {railItems.length > 0 && !needle ? (
          <div className="mb-1 flex items-center justify-between border-b border-border">
            <span className="text-aux font-medium">{t('dock.allModels')}</span>
            <ModelProviderFilter
              providers={railItems.slice(1)}
              value={effectiveGroupId === 'all' ? null : effectiveGroupId}
              onChange={id => setActiveGroupId(id ?? 'all')}
            />
          </div>
        ) : null}
        <div className="flex max-h-80 flex-col overflow-y-auto scrollbar-thin">
          {filteredGroups.length === 0 ? (
            <p className="px-3 py-4 text-center text-caption text-muted-foreground">
              {t('settings.providerModelSearchEmpty')}
            </p>
          ) : (
            filteredGroups.map((group) => (
              <React.Fragment key={group.id}>
                {filteredGroups.length > 1 && group.label ? (
                  <div className="flex items-center gap-2 px-2 py-1 text-micro text-muted-foreground">
                    <ProviderVendorIcon providerSlug={group.id} providerName={group.label} size={12} />
                    <span className="truncate">{group.label}</span>
                  </div>
                ) : null}
                {group.models.map((modelId) => (
                  <MenuItem
                    key={`${group.id}:${modelId}`}
                    className={cn('model-group-option rounded-card px-2', filteredGroups.length > 1 && 'pl-8', modelOptionState(modelId === value))}
                    onSelect={() => onChange(modelId, group.id)}
                  >
                    <ModelOptionRow
                      modelId={modelId}
                      providerName={group.label}
                      selected={modelId === value}
                      grouped={filteredGroups.length > 1}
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
