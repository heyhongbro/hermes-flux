import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '../../lib/utils.js';

export type TabsVariant = 'underline' | 'segmented' | 'pill';
export type TabsAlign = 'start' | 'equal';
export type TabsIndicator = 'label' | 'cell';
export type TabsDensity = 'desktop' | 'mobile';

interface TabsRootContextValue {
  readonly value?: string;
  readonly onValueChange?: (next: string) => void;
}

interface TabsListContextValue {
  readonly variant: TabsVariant;
  readonly align: TabsAlign;
  readonly indicator: TabsIndicator;
  readonly density: TabsDensity;
  readonly hasMeasuredGlider: boolean;
}

const TabsRootContext = React.createContext<TabsRootContextValue>({});
const TabsListContext = React.createContext<TabsListContextValue>({
  variant: 'underline',
  align: 'start',
  indicator: 'label',
  density: 'desktop',
  hasMeasuredGlider: false,
});

const EQUAL_GRID_CLASS_BY_COUNT: Readonly<Record<number, string>> = {
  2: 'grid grid-cols-2 w-full',
  3: 'grid grid-cols-3 w-full',
  4: 'grid grid-cols-4 w-full',
  5: 'grid grid-cols-5 w-full',
};

export type TabsProps = React.ComponentPropsWithoutRef<typeof TabsPrimitive.Root>;

/**
 * 唯一底层 Radix Tabs 容器。
 * 同时托管非受控与受控 value，并在 `TabsTrigger` 内补齐 `onClick` 委托，
 * 保证真实浏览器的键盘/点击与 React Hook Driver 测试行为一致。
 */
export const Tabs = React.forwardRef<React.ElementRef<typeof TabsPrimitive.Root>, TabsProps>(
  ({ value, defaultValue, onValueChange, children, ...props }, ref) => {
    const [uncontrolledValue, setUncontrolledValue] = React.useState<string | undefined>(defaultValue);
    const activeValue = value !== undefined ? value : uncontrolledValue;

    const handleValueChange = React.useCallback(
      (next: string): void => {
        if (value === undefined) {
          setUncontrolledValue(next);
        }
        onValueChange?.(next);
      },
      [onValueChange, value],
    );

    const rootCtx = React.useMemo<TabsRootContextValue>(
      () => ({ value: activeValue, onValueChange: handleValueChange }),
      [activeValue, handleValueChange],
    );

    return (
      <TabsRootContext.Provider value={rootCtx}>
        <TabsPrimitive.Root
          ref={ref}
          value={activeValue ?? ''}
          onValueChange={handleValueChange}
          {...props}
        >
          {children}
        </TabsPrimitive.Root>
      </TabsRootContext.Provider>
    );
  },
);
Tabs.displayName = 'Tabs';

export interface TabsListProps extends React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> {
  readonly ariaLabel?: string;
  readonly variant?: TabsVariant;
  readonly align?: TabsAlign;
  readonly indicator?: TabsIndicator;
  readonly hairline?: boolean;
  readonly density?: TabsDensity;
  readonly itemCount?: number;
}

export const TabsList = React.forwardRef<React.ElementRef<typeof TabsPrimitive.List>, TabsListProps>(
  (
    {
      ariaLabel,
      variant = 'underline',
      align = 'start',
      indicator = 'label',
      hairline = false,
      density = 'desktop',
      itemCount,
      className,
      children,
      ...props
    },
    forwardedRef,
  ) => {
    const rootCtx = React.useContext(TabsRootContext);
    const isMobile = density === 'mobile';
    const localListRef = React.useRef<HTMLDivElement | null>(null);
    const [glider, setGlider] = React.useState<{ left: number; width: number } | null>(null);

    const assignListRef = React.useCallback(
      (node: HTMLDivElement | null): void => {
        localListRef.current = node;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else if (forwardedRef && typeof forwardedRef === 'object') {
          (forwardedRef as { current: HTMLDivElement | null }).current = node;
        }
      },
      [forwardedRef],
    );

    React.useLayoutEffect(() => {
      if (variant !== 'underline' || typeof ResizeObserver === 'undefined') {
        setGlider((prev) => (prev === null ? prev : null));
        return;
      }
      const listEl = localListRef.current;
      if (!listEl || typeof listEl.querySelector !== 'function' || typeof listEl.getBoundingClientRect !== 'function') {
        setGlider((prev) => (prev === null ? prev : null));
        return;
      }

      const measure = (): void => {
        const activeTrigger =
          listEl.querySelector('[role="tab"][data-state="active"]') ??
          listEl.querySelector('[role="tab"][aria-selected="true"]');
        if (!activeTrigger || typeof activeTrigger.getBoundingClientRect !== 'function') {
          setGlider((prev) => (prev === null ? prev : null));
          return;
        }
        const targetEl =
          indicator === 'label' && typeof activeTrigger.querySelector === 'function'
            ? (activeTrigger.querySelector('[data-tab-label="true"]') ?? activeTrigger)
            : activeTrigger;
        const listRect = listEl.getBoundingClientRect();
        const targetRect = targetEl.getBoundingClientRect();
        const scrollLeft = typeof listEl.scrollLeft === 'number' ? listEl.scrollLeft : 0;
        const width = Math.round(targetRect.width * 10) / 10;
        const left = Math.round((targetRect.left - listRect.left + scrollLeft) * 10) / 10;
        if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(left)) {
          setGlider((prev) => (prev === null ? prev : null));
          return;
        }
        setGlider((prev) => (prev && prev.left === left && prev.width === width ? prev : { left, width }));
      };

      measure();
      const ro = new ResizeObserver(() => measure());
      if (typeof ro.observe === 'function') {
        ro.observe(listEl);
        const activeTrigger =
          listEl.querySelector('[role="tab"][data-state="active"]') ??
          listEl.querySelector('[role="tab"][aria-selected="true"]');
        if (activeTrigger) {
          ro.observe(activeTrigger);
          const activeLabel =
            indicator === 'label' && typeof activeTrigger.querySelector === 'function'
              ? activeTrigger.querySelector('[data-tab-label="true"]')
              : null;
          if (activeLabel) ro.observe(activeLabel);
        }
      }
      return () => {
        if (typeof ro.disconnect === 'function') ro.disconnect();
      };
    }, [rootCtx.value, variant, align, indicator, density, itemCount, children]);

    const listCtx = React.useMemo<TabsListContextValue>(
      () => ({
        variant,
        align,
        indicator,
        density,
        hasMeasuredGlider: variant === 'underline' && glider !== null,
      }),
      [variant, align, indicator, density, glider],
    );

    const equalGridClass =
      align === 'equal'
        ? (EQUAL_GRID_CLASS_BY_COUNT[itemCount ?? 0] ?? 'flex w-full items-center')
        : 'flex h-full items-center gap-3 overflow-x-auto scrollbar-none';

    return (
      <TabsListContext.Provider value={listCtx}>
        <TabsPrimitive.List
          ref={assignListRef}
          aria-label={ariaLabel}
          data-atom="tabs-list"
          data-variant={variant}
          data-density={density}
          className={cn(
            variant === 'pill'
              ? cn(
                  'inline-grid min-w-0 max-w-full auto-cols-fr grid-flow-col items-center gap-1 rounded-full border border-border-subtle bg-foreground/5 p-1',
                  isMobile && 'm-no-swipe',
                )
              : variant === 'segmented'
                ? cn(
                    'inline-flex min-w-0 items-center gap-1 rounded-panel bg-foreground/5 p-1',
                    isMobile && 'm-no-swipe min-h-11 w-full',
                  )
                : cn(
                    'relative min-w-0',
                    equalGridClass,
                    align === 'start' && isMobile && 'gap-4',
                    isMobile && 'm-no-swipe',
                    hairline && 'border-b border-border-subtle',
                  ),
            className,
          )}
          {...props}
        >
          {children}
          {variant === 'underline' && glider ? (
            <span
              aria-hidden="true"
              style={{ transform: `translateX(${glider.left}px)`, width: `${glider.width}px` }}
              className="pointer-events-none absolute bottom-0 left-0 h-1 transition-transform duration-200 ease-out"
            >
              <span
                data-tabs-glider="true"
                className="block h-full w-full origin-bottom scale-y-50 rounded-full bg-foreground"
              />
            </span>
          ) : null}
        </TabsPrimitive.List>
      </TabsListContext.Provider>
    );
  },
);
TabsList.displayName = 'TabsList';

export interface TabsTriggerProps extends React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger> {
  readonly testId?: string;
}

export const TabsTrigger = React.forwardRef<React.ElementRef<typeof TabsPrimitive.Trigger>, TabsTriggerProps>(
  ({ value, disabled, testId, className, children, onClick, ...props }, ref) => {
    const rootCtx = React.useContext(TabsRootContext);
    const listCtx = React.useContext(TabsListContext);
    const active = rootCtx.value === value;
    const isMobile = listCtx.density === 'mobile';
    const isEqual = listCtx.align === 'equal';

    const handleClick = (event?: React.MouseEvent<HTMLButtonElement>): void => {
      if (event) {
        onClick?.(event);
      }
      if (event?.defaultPrevented || disabled) return;
      if (rootCtx.value !== value) {
        rootCtx.onValueChange?.(value);
      }
    };

    const fallbackBar =
      listCtx.variant === 'underline' && active && !listCtx.hasMeasuredGlider ? (
        <span
          data-tabs-glider-fallback="true"
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-1 origin-bottom scale-y-50 rounded-full bg-foreground"
        />
      ) : null;

    return (
      <TabsPrimitive.Trigger
        ref={ref}
        value={value}
        disabled={disabled}
        data-testid={testId}
        data-active={active ? 'true' : 'false'}
        data-density={listCtx.density}
        onClick={handleClick}
        className={cn(
          listCtx.variant === 'pill'
            ? cn(
                'relative box-border inline-flex min-w-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-full border px-3 transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                isMobile
                  ? "h-8 text-aux after:pointer-events-auto after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']"
                  : 'h-7 text-caption',
                active
                  ? 'border-border-subtle bg-popover font-semibold text-foreground shadow-card'
                  : 'border-transparent bg-transparent font-medium text-muted-foreground hover:text-foreground',
              )
            : listCtx.variant === 'segmented'
              ? cn(
                  'box-border inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-card border transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                  isMobile ? 'min-h-11 min-w-0 flex-1 px-2 text-aux' : 'h-7 px-3 text-caption',
                  active
                    ? 'border-border-subtle bg-popover font-semibold text-foreground shadow-card'
                    : 'border-transparent bg-transparent font-medium text-muted-foreground hover:text-foreground',
                )
              : cn(
                  'relative box-border inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap border-0 bg-transparent text-aux transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                  isMobile
                    ? isEqual
                      ? "h-9 px-2 after:pointer-events-auto after:absolute after:-inset-y-1 after:inset-x-0 after:content-['']"
                      : 'min-h-11 px-2'
                    : 'h-full px-0',
                  isEqual ? 'min-w-0 flex-1 px-2' : 'shrink-0',
                  active
                    ? cn('text-foreground', isEqual && isMobile ? 'font-semibold' : 'font-medium')
                    : 'font-medium text-muted-foreground hover:text-foreground',
                ),
          className,
        )}
        {...props}
      >
        {listCtx.variant === 'underline' ? (
          listCtx.indicator === 'label' ? (
            <span
              data-tab-label="true"
              className="relative inline-flex max-w-full items-center gap-1 truncate"
            >
              {children}
              {fallbackBar}
            </span>
          ) : (
            <>
              <span data-tab-label="true" className="inline-flex max-w-full items-center gap-1 truncate">
                {children}
              </span>
              {fallbackBar}
            </>
          )
        ) : (
          children
        )}
      </TabsPrimitive.Trigger>
    );
  },
);
TabsTrigger.displayName = 'TabsTrigger';

export const TabsContent = TabsPrimitive.Content;
