import * as React from 'react';
import { Check } from 'lucide-react';
import { cn } from '../../lib/utils.js';

/**
 * 全站唯一分段选择控件（两档外观形态 + compact 态 GPU 滑块）。
 *
 * 【约束与规则 (Rules)】
 *   1. 只用语义 Token 与 4px 网格，不写色值、不用旧刻度；
 *   2. `compact`（默认）：内嵌轨道 + min-h-9 轨道 + h-7 强调色滑块和选中标记；
 *   3. `tabs`：满宽双栏无框哑光页签。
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
  // Extend the 36px visual segment into the track's 4px top/bottom padding.
  const mobileSegment = "relative h-9 text-aux after:absolute after:-inset-y-1 after:inset-x-0 after:content-['']";
  const selectedSurface = 'border border-info/75 bg-info/15 shadow-card';
  const trackRef = React.useRef<HTMLDivElement>(null);
  const btnRefs = React.useRef<Map<string, HTMLButtonElement>>(new Map());
  const [glider, setGlider] = React.useState<{ left: number; width: number } | null>(null);

  const measure = React.useCallback((): void => {
    if (variant === 'tabs') return;
    const activeBtn = btnRefs.current.get(value);
    if (!activeBtn || activeBtn.offsetWidth <= 0) {
      setGlider(null);
      return;
    }
    const next = { left: activeBtn.offsetLeft, width: activeBtn.offsetWidth };
    setGlider((prev) => (prev && prev.left === next.left && prev.width === next.width ? prev : next));
  }, [value, variant]);

  React.useLayoutEffect(() => {
    if (variant === 'tabs') return;
    measure();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    for (const el of btnRefs.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [measure, options, variant]);

  if (variant === 'tabs') {
    return (
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={cn(
          options.length === 2 ? 'grid grid-cols-2' : 'flex',
          'w-full gap-1 rounded-panel border border-border-subtle bg-foreground/5 p-1',
          isMobile && 'm-no-swipe min-h-11',
          className,
        )}
      >
        {options.map((option) => {
          const active = option.value === value;
          const optionDisabled = disabled || Boolean(option.disabled);
          const interactiveLocked = !disabled && Boolean(option.disabled) && Boolean(option.onDisabledClick);
          return (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={active}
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
                'flex flex-1 items-center justify-center gap-2 rounded-card px-2 transition-colors motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-60',
                isMobile ? mobileSegment : 'h-9 text-caption',
                active
                  ? 'border border-border bg-popover font-semibold text-foreground shadow-card'
                  : interactiveLocked
                    ? 'cursor-pointer border border-transparent font-medium text-muted-foreground opacity-55 hover:bg-foreground/5'
                    : 'border border-transparent font-medium text-secondary-foreground hover:bg-foreground/5 hover:text-foreground active:bg-card-active',
              )}
            >
              {option.icon ? <span aria-hidden="true" className="shrink-0">{option.icon}</span> : null}
              <span className="truncate">{option.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      ref={trackRef}
      role={roleMode}
      aria-label={ariaLabel}
      className={cn(
        'relative items-center gap-1 rounded-panel bg-input p-1 ring-1 ring-inset ring-border-subtle',
        fullWidth ? 'flex w-full' : 'inline-flex shrink-0',
        isMobile ? 'm-no-swipe min-h-11' : 'min-h-9',
        className,
      )}
    >
      {glider ? (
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
            role={roleMode === 'radiogroup' ? 'radio' : undefined}
            aria-checked={roleMode === 'radiogroup' ? active : undefined}
            aria-pressed={roleMode === 'group' ? active : undefined}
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
              fullWidth && 'min-w-0 flex-1',
              // Equal-width segments need identical insets even when one label has a lock.
              fullWidth && !isMobile ? 'px-1' : !isMobile && !option.icon ? 'px-4' : 'px-3',
              active
                ? [!glider && selectedSurface, 'font-semibold text-info']
                : interactiveLocked
                  ? 'text-muted-foreground opacity-55 hover:bg-foreground/5'
                  : 'text-secondary-foreground hover:bg-foreground/5 hover:text-foreground active:bg-card-active',
            )}
          >
            {option.icon ? <span aria-hidden="true" className="shrink-0">{option.icon}</span> : null}
            {fullWidth ? <span className="truncate">{option.label}</span> : option.label}
            {active && !isMobile && !fullWidth && !option.icon ? (
              <Check aria-hidden="true" className="absolute left-1 size-3" strokeWidth={2.5} />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
