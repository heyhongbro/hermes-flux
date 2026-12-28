import * as React from 'react';
import { ChevronDown, ChevronsUpDown } from 'lucide-react';
import type { VariantProps } from 'class-variance-authority';
import { fluxSurface } from '../../tokens/flux.js';
import { cn } from '../../lib/utils.js';
import { selectTriggerVariants } from '../patterns/selectTrigger.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './Dialog.js';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from './Menu.js';

export { selectTriggerVariants };

/*
 * Select — 单选下拉的唯一合法实现。
 *
 * 设计意图(Why)：
 *   原生 <select> 的弹出列表由操作系统绘制，深色皮肤下会弹出白色系统列表，
 *   而且无法承载厂商图标、分组标题与可读名。把"触发器 + 单选列表"收进一个原语后，
 *   设置中心的字体选择、BOT 模型绑定、端点默认模型共用同一形态与同一键盘行为。
 *
 * 约束与规则(Rules)：
 *   1. 触发器几何与 Input 同源（rounded-card / focus ring），支持 `field | ghost` 两种表面形态与 `desktop | mobile` 密度；
 *   2. 桌面下拉经 MenuContent（Radix Portal，z-menu）；移动端支持底部 Sheet 形态（presentation="sheet" 或 density="mobile" 默认）；
 *   3. 桌面下拉选中项用 Check 图标表达；移动端底部 Sheet 使用卡片容器 + 主色描边与浅底表达选中态（无 Check 图标）；
 *   4. 文案全部由调用方传入，本组件不引入任何 i18n key。
 */

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectGroup {
  /** 分组标题；只有一个分组时传空串，不渲染标题行。 */
  label: string;
  options: readonly SelectOption[];
}

export interface SelectProps extends VariantProps<typeof selectTriggerVariants> {
  /** 触发器 id；用于测试定位与外部 label 关联（button 非 labelable，关联只作定位）。 */
  id?: string;
  value: string;
  groups: readonly SelectGroup[];
  onChange: (value: string) => void;
  ariaLabel: string;
  /** 无匹配项时触发器上的占位文案。 */
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** 自定义选项内容（图标 + 可读名）；缺省渲染 label。 */
  renderOption?: (option: SelectOption, state?: { selected: boolean }) => React.ReactNode;
  /** 自定义触发器内容（与选项同一套视觉）；缺省渲染当前项 label。 */
  renderValue?: (value: string, current: SelectOption | null) => React.ReactNode;
  /** 下拉面板宽度类，默认 w-72。 */
  contentClassName?: string;
  /** Carry the local Flux palette through the desktop menu portal. */
  menuTheme?: string;
  /** 下拉菜单水平对齐方向（靠右顶栏建议用 end）。 */
  align?: 'start' | 'center' | 'end';
  /** 触发器右侧指示图标：chevron（单向箭头）或 chevrons（双向切换箭头，Linear 风格）。 */
  indicator?: 'chevron' | 'chevrons';
  /** 浮层形态：auto 在 density="mobile" 下使用底部 Sheet，desktop 下使用 Menu。 */
  presentation?: 'auto' | 'menu' | 'sheet';
  /** Keep settings sheets inside the local theme and font scope. */
  sheetPortal?: boolean;
  /** 移动端底部抽屉选项含左侧 32px 图标底块时，未选中行间分割线按文字起始位内缩（ml-14）。 */
  sheetDividerInset?: boolean;
  /** 可选测试标识，透传至触发器按钮。 */
  'data-testid'?: string;
}

export function Select({
  id,
  value,
  groups,
  onChange,
  ariaLabel,
  placeholder,
  disabled = false,
  variant,
  size,
  density,
  fit,
  touchHalo,
  className,
  renderOption,
  renderValue,
  contentClassName,
  menuTheme,
  align = 'start',
  indicator = 'chevron',
  presentation = 'auto',
  sheetPortal = true,
  sheetDividerInset = false,
  'data-testid': dataTestId,
}: SelectProps): React.ReactElement {
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const options = React.useMemo(() => groups.flatMap((group) => group.options), [groups]);
  const current = options.find((option) => option.value === value) ?? null;
  const useSheet = presentation === 'sheet' || (presentation === 'auto' && density === 'mobile');
  const iconSizeClass = density === 'mobile' || size === 'default' || !size ? 'size-4' : 'size-3';
  const triggerVariant = variant ?? 'field';

  const triggerBody = (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
        {renderValue ? (
          renderValue(value, current)
        ) : (
          <span className={cn('min-w-0 flex-1 truncate', current ? 'text-foreground' : 'text-muted-foreground')}>
            {current ? current.label : placeholder ?? ''}
          </span>
        )}
      </span>
      {indicator === 'chevrons' ? (
        <ChevronsUpDown
          aria-hidden="true"
          strokeWidth={1.75}
          className="size-3 shrink-0 text-muted-foreground opacity-50 transition-opacity group-hover:opacity-95 group-focus-visible:opacity-95"
        />
      ) : (
        <ChevronDown aria-hidden="true" className={cn('shrink-0 text-muted-foreground', iconSizeClass)} />
      )}
    </>
  );

  if (useSheet) {
    return (
      <>
        <button
          type="button"
          id={id}
          data-atom="select"
          data-variant={triggerVariant}
          data-testid={dataTestId}
          aria-label={ariaLabel}
          ref={triggerRef}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          disabled={disabled}
          onClick={() => setSheetOpen(true)}
          className={cn('group', selectTriggerVariants({ variant, size, density, fit, touchHalo }), className)}
        >
          {triggerBody}
        </button>
        <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
          <DialogContent
            mobileSheet
            surface="background"
            portal={sheetPortal}
            className="gap-3 p-0"
            onCloseAutoFocus={event => {
              event.preventDefault();
              triggerRef.current?.focus({ preventScroll: true });
            }}
          >
            <DialogTitle className="sr-only">{ariaLabel}</DialogTitle>
            <DialogDescription className="sr-only">{ariaLabel}</DialogDescription>
            <div className="mx-4 mb-5 flex max-h-96 min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain">
              {groups.map((group, groupIndex) => {
                if (group.options.length === 0) return null;
                return (
                  <section key={`${group.label}:${groupIndex}`} className="flex min-w-0 flex-col gap-2">
                    {group.label && group.label !== ariaLabel ? (
                      <div className="px-2 text-aux font-medium text-muted-foreground" role="presentation">
                        {group.label}
                      </div>
                    ) : null}
                    <div
                      data-sheet-card="true"
                      className="flex min-w-0 flex-col gap-1 rounded-window border border-border-subtle bg-card p-1 shadow-card"
                    >
                      {group.options.map((option, optionIndex) => {
                        const selected = option.value === value;
                        const prevSelected = optionIndex > 0 && group.options[optionIndex - 1]?.value === value;
                        return (
                          <React.Fragment key={`${group.label}:${groupIndex}:${option.value}`}>
                            {optionIndex > 0 && !selected && !prevSelected ? (
                              <div
                                aria-hidden="true"
                                className={cn('h-px bg-border-subtle', sheetDividerInset ? 'ml-14 mr-3' : 'mx-3')}
                              />
                            ) : null}
                            <button
                              type="button"
                              data-card-option="true"
                              data-active={selected ? 'true' : 'false'}
                              aria-pressed={selected}
                              disabled={option.disabled}
                              onClick={() => {
                                if (option.value !== value) onChange(option.value);
                                setSheetOpen(false);
                              }}
                              className={cn(
                                'flex min-h-13 w-full shrink-0 cursor-pointer items-center gap-3 rounded-panel border px-3 py-2 text-start text-body transition-colors disabled:opacity-50',
                                selected
                                  ? 'border-primary-border bg-primary-subtle font-semibold text-info'
                                  : 'border-transparent bg-transparent text-foreground hover:bg-card-hover',
                              )}
                            >
                              <span className="flex min-w-0 flex-1 items-center gap-3">
                                {renderOption ? renderOption(option, { selected }) : <span className="min-w-0 flex-1 truncate">{option.label}</span>}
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
          </DialogContent>
        </Dialog>
      </>
    );
  }

  const triggerButton = (
    <button
      type="button"
      id={id}
      data-atom="select"
      data-variant={triggerVariant}
      data-testid={dataTestId}
      aria-label={ariaLabel}
      disabled={disabled}
      className={cn('group', selectTriggerVariants({ variant, size, density, fit, touchHalo }), className)}
    >
      {triggerBody}
    </button>
  );

  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return triggerButton;
  }

  return (
    <Menu>
      <MenuTrigger asChild disabled={disabled}>
        {triggerButton}
      </MenuTrigger>
      {/* 下拉经 Radix Portal 挂到 body，用语义档位 z-menu 高于设置弹窗宿主 */}
      <MenuContent align={align} style={menuTheme ? fluxSurface(menuTheme, 'desktop') : undefined} className={cn('z-menu max-h-64 overflow-y-auto', contentClassName ?? 'w-72')}>
        <MenuRadioGroup
          className="flex flex-col gap-1"
          value={value}
          onValueChange={(next) => {
            if (next !== value) onChange(next);
          }}
        >
          {groups.map((group, groupIndex) => (
            <React.Fragment key={`${group.label}:${groupIndex}`}>
              {group.label ? (
                <div className="px-2 py-1 text-micro font-medium text-muted-foreground" role="presentation">
                  {group.label}
                </div>
              ) : null}
              {group.options.map((option) => (
                <MenuRadioItem
                  key={`${group.label}:${groupIndex}:${option.value}`}
                  value={option.value}
                  disabled={option.disabled}
                  className={cn('flex items-center gap-2', density === 'mobile' && 'min-h-11')}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {renderOption ? renderOption(option) : <span className="min-w-0 flex-1 truncate text-caption">{option.label}</span>}
                  </span>
                </MenuRadioItem>
              ))}
            </React.Fragment>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}
