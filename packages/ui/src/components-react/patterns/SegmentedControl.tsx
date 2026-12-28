import * as React from 'react';
import { cn } from '../../lib/utils.js';

/**
 * 桌面分段控件共享选中样式。tabs 只切换语义和布局，选中项不添加图标。
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'compact',
  density = 'desktop',
  fullWidth = false,
  roleMode = 'group',
  disabled = false,
  className = '',
}: {
  value: T;
  options: Array<{
    value: T;
    label: string;
    icon?: React.ReactNode;
    testId?: string;
    disabled?: boolean;
    onDisabledClick?: () => void;
  }>;
  onChange: (value: T) => void;
  ariaLabel: string;
  variant?: 'compact' | 'tabs';
  density?: 'desktop' | 'mobile';
  fullWidth?: boolean;
  roleMode?: 'group' | 'radiogroup';
  disabled?: boolean;
  className?: string;
}): React.ReactElement {
  const isMobile = density === 'mobile';
  const isTabList = variant === 'tabs';
  const mobileTabs = isMobile && isTabList;
  const stretch = fullWidth || isTabList;
  // Extend the 36px visual segment by 8px top/bottom for >= 44px touch target (52px).
  const mobileSegment = "relative h-9 text-aux after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']";
  const selectedSurface = 'border border-info/75 bg-info/15 shadow-card';
  const trackRef = React.useRef<HTMLDivElement>(null);
  const btnRefs = React.useRef<Map<string, HTMLButtonElement>>(new Map());
  const [glider, setGlider] = React.useState<{ left: number; width: number } | null>(null);

  const measure = React.useCallback((): void => {
    const activeBtn = btnRefs.current.get(value);
    if (!activeBtn || activeBtn.offsetWidth <= 0) {
      setGlider(null);
      return;
    }
    const next = { left: activeBtn.offsetLeft, width: activeBtn.offsetWidth };
    setGlider((prev) => (prev && prev.left === next.left && prev.width === next.width ? prev : next));
  }, [value]);

  React.useLayoutEffect(() => {
    if (mobileTabs) return;
    measure();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    for (const el of btnRefs.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [measure, options, mobileTabs]);

  return (
    <div
      ref={trackRef}
      role={isTabList ? 'tablist' : roleMode}
      aria-label={ariaLabel}
      className={cn(
        'relative items-center gap-1 rounded-panel p-1',
        mobileTabs ? 'border border-border-subtle bg-foreground/5' : 'bg-input ring-1 ring-inset ring-border-subtle',
        isTabList && options.length === 2 ? 'grid grid-cols-2 w-full' : stretch ? 'flex w-full' : 'inline-flex shrink-0',
        isMobile ? 'm-no-swipe min-h-11' : 'min-h-9',
        className,
      )}
    >
      {!mobileTabs && glider ? (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute left-0 top-1 rounded-card transition-transform duration-200 ease-out motion-reduce:transition-none',
            selectedSurface,
            isMobile ? 'h-9' : 'h-7',
          )}
          style={{
            width: glider.width,
            transform: `translate3d(${glider.left}px, 0, 0)`,
          }}
        />
      ) : null}
      {options.map((option) => {
        const active = option.value === value;
        const optionDisabled = disabled || Boolean(option.disabled);
        const interactiveLocked = !disabled && Boolean(option.disabled) && Boolean(option.onDisabledClick);
        return (
          <button
            key={option.value}
            ref={(el) => {
              if (el) btnRefs.current.set(option.value, el);
              else btnRefs.current.delete(option.value);
            }}
            type="button"
            role={isTabList ? 'tab' : roleMode === 'radiogroup' ? 'radio' : undefined}
            aria-selected={isTabList ? active : undefined}
            aria-checked={!isTabList && roleMode === 'radiogroup' ? active : undefined}
            aria-pressed={!isTabList && roleMode === 'group' ? active : undefined}
            aria-disabled={optionDisabled || undefined}
            disabled={optionDisabled && !interactiveLocked}
            data-segmented-value={option.value}
            data-option-disabled={option.disabled ? 'true' : undefined}
            data-testid={option.testId}
            onClick={() => {
              if (disabled) return;
              if (option.disabled) {
                option.onDisabledClick?.();
                return;
              }
              onChange(option.value);
            }}
            className={cn(
              'relative z-10 inline-flex cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-card border border-transparent bg-transparent transition-colors motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-60',
              isMobile ? mobileSegment : 'h-7 text-caption',
              stretch && 'min-w-0 flex-1',
              // Equal-width segments need identical insets even when one label has a lock.
              mobileTabs ? 'gap-2 px-2 font-medium' : stretch && !isMobile ? 'px-1' : 'px-3',
              active
                ? mobileTabs
                  ? 'border-border bg-popover font-semibold text-foreground shadow-card'
                  : [!glider && selectedSurface, 'font-semibold text-info']
                : interactiveLocked
                  ? 'text-muted-foreground opacity-55 hover:bg-foreground/5'
                  : 'text-secondary-foreground hover:bg-foreground/5 hover:text-foreground active:bg-card-active',
            )}
          >
            {option.icon ? <span aria-hidden="true" className="shrink-0">{option.icon}</span> : null}
            {stretch ? <span className="truncate">{option.label}</span> : option.label}
          </button>
        );
      })}
    </div>
  );
}
