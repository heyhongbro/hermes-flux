import * as React from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, Pencil, Search, X } from 'lucide-react';
import { resolveProviderVendorId } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { selectTriggerVariants } from '../../lib/selectTrigger.js';
import { describeModelVendorIcon, describeVendorIcon, type VendorIconDescriptor } from '../../lib/vendorIcon.js';
import { presentModel, type ModelPresentation } from '../../lib/modelPresentation.js';
import { Button } from '../primitives/Button.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../primitives/Dialog.js';
import { Input } from '../primitives/Input.js';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../primitives/Menu.js';
import { Tooltip } from '../primitives/Tooltip.js';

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

  // SAFETY: CSS 自定义属性不在 React.CSSProperties 的类型面内；值来自已判定的厂商资产路径，
  // 不含用户输入，也不需要运行时转义。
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

/**
 * 模型厂商图标（React 版）。
 *
 * 【设计意图 (Why)】
 *   与输入舱模型切换器必须是**同一个图标**：设置页曾经用 lucide 通用描边图形
 *   （Anthropic = 大脑、OpenAI = 闪电）冒充品牌，用户认不出是哪家。现在两条渲染路径
 *   共用 `describeModelVendorIcon` 的判定与 lobe 品牌资产，只差一层 DOM 表达。
 *
 * 【约束与规则 (Rules)】
 *   1. 资产路径相对渲染产物根目录（desktop 构建会把 `icons/lobe` 拷进 dist/renderer）；
 *   2. 判不出厂商时渲染首字母 badge，绝不返回 null 让行首塌陷；
 *   3. 图形只做装饰，`aria-hidden`；可读名由相邻文本承担，`title` 只放厂商展示名。
 */
export function ModelVendorIcon({
  modelId,
  providerName = '',
  // 与输入舱模型列表行同档 14px（触发按钮是 16px）；行内图标必须比模型名退后一层。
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

/**
 * 提供商/厂商维度图标（React 版，对齐 InputDock 分组标题的厂商识别规范）。
 */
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

/**
 * 一行模型：图标 + 计算后的完整可读名。
 *
 * 【设计意图 (Why)】
 *   模型选择器、查看模型弹框、端点编辑下拉共用这一行，名字与图形的解析只做一次。
 *   裸 ID 永远不出现在可见文本里，只在写回时使用。
 *
 * 【规则】不再额外渲染变体/量化/上下文标签：`name` 已经把 ID 里的尾部标签全部拼回，
 *   再挂一枚 `Fast` 会出现 `Opus 4.8 Fast Fast` 的重复。标签只作为名字的视觉强调时
 *   才有意义，而这里没有独立的强调位，所以只保留一份完整名字。
 */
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
  /** 列表密度：`compact` 用于普通下拉菜单；`comfortable` 用于独立弹窗主内容与等宽下拉项。 */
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

/**
 * 隔离并接管下拉搜索输入框的键盘事件。
 *
 * 【设计意图 (Why)】
 *   模型数量较多时在 DropdownMenu 内部提供实时搜索框；必须兼顾“打字输入不被菜单抢焦”和“箭头/Tab 顺滑切回候选列表”。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 若仅过滤不拦截字符键，Radix `MenuContent` 会触发 `handleTypeaheadSearch` 把输入劫持为首字母 jump；
 *   2. 若对 `Tab` 不做 `stopPropagation()`，Radix `MenuContent` 会显式调用 `event.preventDefault()` 吞噬 `Tab`，
 *      叠加 `modal` FocusScope 会把键盘焦点永久锁死在输入框里。
 *
 * 【约束与规则 (Rules)】
 *   1. `Escape` 完全放行（不调 `stopPropagation`/`preventDefault`），由 Radix DismissableLayer 关窗回焦触发按钮；
 *   2. `ArrowDown` 或正向 `Tab` 聚焦首个可用 `[role="menuitem"]` / `[role="menuitemradio"]`；无候选且按 `Tab` 时关窗；
 *   3. `ArrowUp` 聚焦最后一个可用菜单项；`Shift+Tab` 关窗离开菜单；其它字符与编辑键只做 `stopPropagation()`。
 */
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
  // 正向 Tab（!event.shiftKey）已在上方提前 return，因此到达此处的 Tab 必为 Shift+Tab。
  if (event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    options.closeMenu();
    return;
  }
  // Esc 交由 Radix DismissableLayer 栈分层关闭，其余字符/编辑键仅阻断冒泡以防触发菜单首字母定位。
  if (event.key !== 'Escape') {
    event.stopPropagation();
  }
}

/**
 * 端点表单的默认模型选择器（可输入 + 等宽可搜索下拉）。
 *
 * 【设计意图 (Why)】
 *   用户要求"点击后有等宽下拉框，从可用模型里轻松筛选选择"，但端点第一次创建时模型列表可能还没探测出来，
 *   所以选择器与手动输入必须共存。
 *
 * 【防范的历史坑】
 *   1. 裸 `<select>` 无法显示图标与计算后的名称；固定 `w-80` 下拉在宽输入框下直接缩成半截、错位；
 *   2. 列表容器过矮（256px + 小字紧贴）在 10+ 模型时要反复滚动，必须用 `max-h-picker-menu` 拉高可视行数；
 *   3. 超过 6 个模型时内嵌搜索框必须拦截字符按键冒泡，防止 Radix RovingFocus 抢走键盘焦点。
 *
 * 【约束与规则 (Rules)】
 *   1. 下拉宽度通过 `w-menu-trigger` 严格绑定触发按钮宽度，并使用 `surface-raised + specular-top` 浮层质感；
 *   2. 下拉项一律走 `ModelOptionRow`，禁止把裸 ID 直接渲染成可见文本；
 *   3. 没有模型列表时退化为普通输入框，不渲染空下拉。
 */
export function ModelPickerField({
  value,
  models,
  providerName,
  placeholder,
  ariaLabel,
  onChange,
}: {
  value: string;
  models: readonly string[];
  providerName: string;
  placeholder?: string;
  ariaLabel: string;
  onChange: (model: string) => void;
}): React.ReactElement {
  const [manual, setManual] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const hasModels = models.length > 0;
  const selected = value ? presentModel(value, providerName) : null;
  const showSearch = models.length > 6;
  const needle = query.trim().toLowerCase();
  const filteredModels = needle
    ? models.filter((model) => {
        const displayName = presentModel(model, providerName).name.toLowerCase();
        return displayName.includes(needle) || model.toLowerCase().includes(needle);
      })
    : models;

  if (!hasModels) {
    return (
      <div className="flex flex-col gap-1">
        <Input
          value={value}
          placeholder={placeholder}
          aria-label={ariaLabel}
          onChange={(event) => onChange(event.target.value)}
          className="font-code"
        />
        <p className="text-caption text-muted-foreground">{t('settings.providerModelListHint')}</p>
      </div>
    );
  }

  if (manual) {
    return (
      <div className="flex items-center gap-2">
        <Input
          value={value}
          placeholder={placeholder}
          aria-label={ariaLabel}
          autoFocus
          onChange={(event) => onChange(event.target.value)}
          className="flex-1 font-code"
        />
        <Button
          variant="outline"
          type="button"
          className="shrink-0 whitespace-nowrap"
          onClick={() => setManual(false)}
        >
          {t('settings.providerModelFromList')}
        </Button>
      </div>
    );
  }

  const handleOpenChange = (next: boolean): void => {
    setOpen(next);
    if (!next) setQuery('');
  };

  return (
    <Menu
      open={open}
      onOpenChange={handleOpenChange}
    >
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className={selectTriggerVariants()}
        >
          {selected ? (
            <>
              <ModelVendorIcon modelId={value} providerName={providerName} />
              <span className="min-w-0 flex-1 truncate text-body text-foreground">{selected.name}</span>
            </>
          ) : (
            <span className="min-w-0 flex-1 truncate text-body text-muted-foreground">
              {placeholder || t('settings.providerModelPick')}
            </span>
          )}
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </MenuTrigger>
      {/* 下拉经 Radix Portal 挂到 body，用 w-menu-trigger 严格对齐触发框宽度，z-menu 高于设置弹窗宿主 */}
      <MenuContent className="z-menu w-menu-trigger rounded-window border border-border surface-glass specular-top p-2" align="start">
        {showSearch ? (
          <div
            className="pb-2"
            onKeyDown={(event) => handleModelSearchKeyDown(event, { closeMenu: () => handleOpenChange(false) })}
          >
            <div className="flex items-center gap-2 rounded-panel surface-inset px-3">
              <Search size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
              <input
                type="text"
                value={query}
                placeholder={t('settings.providerModelSearchPlaceholder')}
                aria-label={t('settings.providerModelSearchPlaceholder')}
                onChange={(event) => setQuery(event.target.value)}
                className="h-8 min-w-0 flex-1 bg-transparent text-aux text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  aria-label={t('rail.clearSearch')}
                  onClick={() => setQuery('')}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-inner text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        <div className="scrollbar-thin flex max-h-picker-menu flex-col gap-1 overflow-y-auto py-1">
          {filteredModels.length === 0 ? (
            <p className="px-3 py-4 text-center text-caption text-muted-foreground">
              {t('settings.providerModelSearchEmpty')}
            </p>
          ) : (
            filteredModels.map((model) => {
              const isSelected = model === value;
              const view = presentModel(model, providerName);
              return (
                <MenuItem
                  key={model}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-panel px-2 py-2 transition-colors',
                    isSelected ? 'bg-card-active font-medium' : 'hover:bg-card-hover',
                  )}
                  onSelect={() => onChange(model)}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-card surface-inset">
                      <ModelVendorIcon modelId={model} providerName={providerName} size={14} />
                    </span>
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-body text-foreground',
                        isSelected ? 'font-semibold' : 'font-medium',
                      )}
                    >
                      {view.name}
                    </span>
                  </span>
                  {isSelected ? (
                    <Check aria-hidden="true" className="size-4 shrink-0 text-foreground" strokeWidth={2.2} />
                  ) : null}
                </MenuItem>
              );
            })
          )}
        </div>
        <div className="my-1 h-px bg-border-subtle" role="separator" />
        <MenuItem
          className="flex items-center gap-2 rounded-panel px-3 py-2 text-caption text-muted-foreground hover:bg-card-hover hover:text-foreground"
          onSelect={() => setManual(true)}
        >
          <Pencil size={12} aria-hidden="true" className="shrink-0" />
          <span>{t('settings.providerModelManual')}</span>
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/**
 * 点一个模型后的弹框状态转移。
 *
 * 【为什么要抽成纯函数】`confirmRequired` 保窗、失败保窗、成功关闭是三条互斥分支，
 *   以前只能靠浏览器手点验证。抽出来后可以用单测穷举，组件只负责把结果映射到 state。
 */
export type ModelPickOutcome =
  | { close: true }
  | { close: false; warning: string; error: ''; pendingModel: string }
  | { close: false; warning: ''; error: string; pendingModel: string };

export function resolveModelPick(
  result: { ok: boolean; confirmRequired?: boolean; message?: string },
  model: string,
  fallback: { expensive: string; failed: string },
): ModelPickOutcome {
  if (result.confirmRequired) {
    return { close: false, warning: result.message || fallback.expensive, error: '', pendingModel: model };
  }
  if (!result.ok) {
    return { close: false, warning: '', error: result.message || fallback.failed, pendingModel: model };
  }
  return { close: true };
}

/**
 * 「查看模型」弹框。
 *
 * 【设计意图 (Why)】
 *   模型列表直接铺在行里会把整张提供商表撑成大列表，用户还得在行与行之间找。
 *   弹框把"看模型 + 设为当前模型"收敛到一个有边界的作用域里，行本身只留一个入口。
 *
 * 【约束与规则 (Rules)】
 *   1. 点击模型即尝试设为当前模型；网关要求高价确认时弹窗不关，显示原文与「仍然设置」；
 *   2. 当前模型必须标注，不能让用户靠猜；
 *   3. 失败保留弹窗并显示原因（No Empty Failure）。
 */
export function ModelPickerDialog({
  open,
  onClose,
  title,
  subtitle,
  providerName,
  models,
  currentModel,
  busy = false,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle: string;
  providerName: string;
  models: readonly string[];
  currentModel?: string;
  busy?: boolean;
  /** 传入后列表项可点击选择；省略时退化为只读模型列表展示。 */
  onPick?: (model: string, confirmExpensive: boolean) => Promise<{
    ok: boolean;
    confirmRequired?: boolean;
    message?: string;
  }>;
}): React.ReactElement | null {
  const [pendingModel, setPendingModel] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [warning, setWarning] = React.useState('');
  const [error, setError] = React.useState('');
  const [query, setQuery] = React.useState('');

  React.useEffect(() => {
    if (open) return;
    setPendingModel('');
    setPending(false);
    setWarning('');
    setError('');
    setQuery('');
  }, [open]);

  if (!open) return null;

  const showSearch = models.length > 6;
  const needle = query.trim().toLowerCase();
  const filteredModels = needle
    ? models.filter((model) => {
        const displayName = presentModel(model, providerName).name.toLowerCase();
        return displayName.includes(needle) || model.toLowerCase().includes(needle);
      })
    : models;

  const pick = async (model: string, confirmExpensive: boolean): Promise<void> => {
    if (!onPick) return;
    setPending(true);
    setPendingModel(model);
    setError('');
    const result = await onPick(model, confirmExpensive);
    setPending(false);
    const next = resolveModelPick(result, model, {
      expensive: t('settings.providerExpensiveWarning'),
      failed: t('settings.providerToggleFailed'),
    });
    if (next.close) {
      onClose();
      return;
    }
    setWarning(next.warning);
    setError(next.error);
  };

  const confirmPending = warning && pendingModel;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        portal={false}
        className="flex max-h-modal-lg w-full max-w-xl flex-col gap-4 overflow-hidden rounded-window border border-border surface-glass specular-top p-5"
      >
        <div className="flex shrink-0 items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-panel surface-inset text-muted-foreground">
              <ProviderVendorIcon providerSlug={providerName} providerName={providerName} size={16} />
            </span>
            <DialogTitle className="truncate text-section font-semibold text-foreground">{title}</DialogTitle>
            <span className="shrink-0 rounded-full surface-inset px-2 py-1 text-micro font-medium text-muted-foreground tabular-nums">
              {t('settings.providerModels', { count: models.length })}
            </span>
          </div>
          <DialogDescription className="sr-only">{subtitle}</DialogDescription>
          <Tooltip content={t('settings.close')} placement="bottom">
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              className="shrink-0 rounded-full surface-inset"
              aria-label={t('settings.close')}
              onClick={onClose}
            >
              <X size={14} aria-hidden="true" />
            </Button>
          </Tooltip>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-hidden">
          {showSearch ? (
            <div className="flex shrink-0 items-center gap-2 rounded-panel surface-inset px-3">
              <Search size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
              <input
                type="text"
                value={query}
                placeholder={t('settings.providerModelSearchPlaceholder')}
                aria-label={t('settings.providerModelSearchPlaceholder')}
                onChange={(event) => setQuery(event.target.value)}
                className="h-8 min-w-0 flex-1 bg-transparent text-aux text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  aria-label={t('rail.clearSearch')}
                  onClick={() => setQuery('')}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-inner text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="scrollbar-thin max-h-picker-list flex-1 overflow-y-auto pr-1">
            {models.length === 0 ? (
              <p className="px-3 py-8 text-center text-caption text-muted-foreground">
                {t('settings.providerNoModels')}
              </p>
            ) : filteredModels.length === 0 ? (
              <p className="px-3 py-8 text-center text-caption text-muted-foreground">
                {t('settings.providerModelSearchEmpty')}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-model-grid="true">
                {filteredModels.map((model) => {
                  const view = presentModel(model, providerName);
                  const isCurrent = currentModel === model;
                  const isPending = pendingModel === model && pending;
                  const metaLabel = [view.vendor, view.context].filter(Boolean).join(' · ') || providerName;
                  const cardContent = (
                    <>
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="flex size-7 shrink-0 items-center justify-center rounded-card surface-inset">
                            <ModelVendorIcon modelId={model} providerName={providerName} size={15} />
                          </span>
                          <span className="truncate text-body font-semibold text-foreground">{view.name}</span>
                        </span>
                        {isPending ? (
                          <Check aria-hidden="true" className="size-4 shrink-0 text-foreground" strokeWidth={2.2} />
                        ) : null}
                      </span>
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="truncate rounded-inner surface-inset px-2 py-1 text-micro text-muted-foreground">
                          {metaLabel}
                        </span>
                        {isCurrent ? (
                          <span className="shrink-0 rounded-full surface-success-pill px-2 py-1 text-micro font-medium">
                            {t('settings.providerCurrent')}
                          </span>
                        ) : null}
                      </span>
                    </>
                  );

                  if (onPick) {
                    return (
                      <button
                        key={model}
                        type="button"
                        disabled={busy || pending}
                        data-model-id={model}
                        data-current={isCurrent ? 'true' : 'false'}
                        onClick={() => { void pick(model, false); }}
                        className={cn(
                          'surface-tactile-card flex w-full flex-col gap-2 rounded-panel p-3 text-left disabled:opacity-60',
                          isCurrent && 'border-transparent bg-card-active',
                        )}
                      >
                        {cardContent}
                      </button>
                    );
                  }

                  return (
                    <div
                      key={model}
                      data-model-id={model}
                      data-current={isCurrent ? 'true' : 'false'}
                      className={cn(
                        'surface-tactile-card flex w-full flex-col gap-2 rounded-panel p-3',
                        isCurrent && 'border-transparent bg-card-active',
                      )}
                    >
                      {cardContent}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {warning ? (
          <p className="shrink-0 text-caption text-warning" role="alert">
            {warning}
          </p>
        ) : null}
        {error ? (
          <p className="shrink-0 text-caption text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <div className="flex shrink-0 items-center justify-end gap-2">
          <Button variant="ghost" size="sm" type="button" onClick={onClose}>
            {t('settings.close')}
          </Button>
          {confirmPending ? (
            <Button
              size="sm"
              type="button"
              disabled={busy || pending}
              onClick={() => { void pick(pendingModel, true); }}
            >
              {t('settings.providerUseAnyway')}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export interface GroupedModelOptionGroup {
  id: string;
  name: string;
  models: ReadonlyArray<{ id: string; name: string }>;
}

export interface GroupedModelSelectProps {
  id?: string;
  value: string;
  provider?: string;
  groups: readonly GroupedModelOptionGroup[];
  currentModelOffline?: boolean;
  disabled?: boolean;
  ariaLabel: string;
  labels: {
    unbound: string;
    offline: string;
    catalogUnavailable: string;
    searchPlaceholder: string;
    emptySearch: string;
  };
  onChange: (modelId: string, providerId: string) => void;
}

/**
 * 对齐 InputDock 质感的分组模型选择器（同时展示模型图标与提供商/厂商图标）。
 *
 * 【设计意图 (Why)】
 *   通用 `<Select>` 只有窄面板与纯文字分组头，在 BOT 配置中枢承担“主推理模型”核心绑定时
 *   既放不下长模型名、也看不清代理接入方与模型原生厂商的区别。这里复刻 InputDock
 *   的模型手风琴语言：触发器同时显示「模型图标 + 可读名」与右侧「厂商图标胶囊」，
 *   展开浮层带即时搜索、可折叠提供商标题行与独立滚轮条。
 */
export function GroupedModelSelect({
  id,
  value,
  provider,
  groups,
  currentModelOffline = false,
  disabled = false,
  ariaLabel,
  labels,
  onChange,
}: GroupedModelSelectProps): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [activeProviderFilter, setActiveProviderFilter] = React.useState<string | null>(null);
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const [coords, setCoords] = React.useState<{
    left: number;
    width: number;
    top?: number;
    bottom?: number;
  } | null>(null);

  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);

  const activeGroup = React.useMemo(() => {
    if (!value) return undefined;
    if (provider) {
      const exact = groups.find(
        (group) => group.id === provider && group.models.some((item) => item.id === value),
      );
      if (exact) return exact;
    }
    return groups.find((group) => group.models.some((item) => item.id === value));
  }, [groups, value, provider]);

  const activeProviderId = activeGroup?.id || provider || '';
  const activeProviderName = activeGroup?.name || provider || '';
  const selectedLabel = React.useMemo(() => {
    if (!value) return '';
    return presentModel(value, activeProviderName).name || value;
  }, [value, activeProviderName]);

  const closeMenu = React.useCallback((returnFocus = false) => {
    setOpen(false);
    setQuery('');
    setActiveProviderFilter(null);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  const updateCoords = React.useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const rect = trigger.getBoundingClientRect();
    const hostEl = trigger.closest('.flux-settings') as HTMLElement | null;
    const hostRect = hostEl ? hostEl.getBoundingClientRect() : null;
    const boundLeft = hostRect ? hostRect.left + 12 : 12;
    const boundRight = hostRect ? hostRect.right - 12 : window.innerWidth - 12;
    const boundTop = hostRect ? hostRect.top + 12 : 12;
    const boundBottom = hostRect ? hostRect.bottom - 12 : window.innerHeight - 12;
    const width = Math.min(Math.max(rect.width, 384), Math.max(240, boundRight - boundLeft));
    const vpLeft = Math.min(Math.max(boundLeft, rect.left), Math.max(boundLeft, boundRight - width));
    // `.flux-settings`（DialogContent）自带 translate(-50%,-50%) 与 overflow-hidden，
    // 会成为内部 position:fixed 浮层的包含块；必须换算为相对 hostRect 的偏移量，否则会偏出右边界并在聚焦时引发整窗横向滚动。
    const left = hostRect ? vpLeft - hostRect.left : vpLeft;
    const spaceBelow = boundBottom - rect.bottom;
    const spaceAbove = rect.top - boundTop;
    if (spaceBelow < 300 && spaceAbove > spaceBelow) {
      const bottomBase = hostRect ? hostRect.bottom : window.innerHeight;
      setCoords({ left, width, bottom: Math.max(12, bottomBase - rect.top + 4) });
    } else {
      const topBase = hostRect ? hostRect.top : 0;
      setCoords({ left, width, top: rect.bottom - topBase + 4 });
    }
  }, []);

  React.useLayoutEffect(() => {
    if (!open) return;
    updateCoords();
    window.requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      closeMenu(false);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    };
    const handleScroll = (event: Event): void => {
      const target = event.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      updateCoords();
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', updateCoords);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', updateCoords);
    };
  }, [open, updateCoords, closeMenu]);

  const needle = query.trim().toLowerCase();
  const hasQuery = needle.length > 0;
  const effectiveProviderFilter =
    !hasQuery && activeProviderFilter && groups.some((group) => group.id === activeProviderFilter)
      ? activeProviderFilter
      : null;
  const filteredGroups = React.useMemo(() => {
    if (!hasQuery) {
      return effectiveProviderFilter
        ? groups.filter((group) => group.id === effectiveProviderFilter)
        : groups;
    }
    return groups
      .map((group) => {
        const providerMatch =
          group.id.toLowerCase().includes(needle) || group.name.toLowerCase().includes(needle);
        const matchingModels = providerMatch
          ? group.models
          : group.models.filter((item) => {
              const readable = presentModel(item.id, group.name).name.toLowerCase();
              return (
                item.id.toLowerCase().includes(needle) ||
                item.name.toLowerCase().includes(needle) ||
                readable.includes(needle)
              );
            });
        return { ...group, models: matchingModels };
      })
      .filter((group) => group.models.length > 0);
  }, [groups, hasQuery, needle, effectiveProviderFilter]);

  const toggleGroup = (groupId: string): void => {
    setCollapsed((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const portalHost =
    typeof document !== 'undefined'
      ? (triggerRef.current?.closest('.flux-settings') as HTMLElement | null) ?? document.body
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          if (open) closeMenu(false);
          else setOpen(true);
        }}
        className={selectTriggerVariants({ size: 'default' })}
      >
        {groups.length === 0 ? (
          <span className="min-w-0 flex-1 truncate text-body text-muted-foreground">
            {labels.catalogUnavailable}
          </span>
        ) : !value ? (
          <span className="min-w-0 flex-1 truncate text-body text-muted-foreground">{labels.unbound}</span>
        ) : currentModelOffline ? (
          <>
            <ModelVendorIcon modelId={value} providerName={activeProviderName} size={16} />
            <span className="min-w-0 flex-1 truncate text-body text-warning">{labels.offline}</span>
          </>
        ) : (
          <>
            <ModelVendorIcon modelId={value} providerName={activeProviderName} size={16} />
            <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              {selectedLabel}
            </span>
            {activeProviderName ? (
              <span
                data-model-trigger-vendor="true"
                title={activeProviderName}
                className="inline-flex shrink-0 items-center gap-1 rounded-card surface-inset px-2 py-1 text-caption text-muted-foreground"
              >
                <ProviderVendorIcon
                  providerSlug={activeProviderId}
                  providerName={activeProviderName}
                  size={12}
                />
                <span className="max-w-24 truncate">{activeProviderName}</span>
              </span>
            ) : null}
          </>
        )}
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </button>

      {open && portalHost && coords
        ? createPortal(
            <div
              ref={popoverRef}
              data-grouped-model-popover="true"
              style={{
                position: 'fixed',
                left: coords.left,
                width: coords.width,
                ...(coords.top !== undefined ? { top: coords.top } : {}),
                ...(coords.bottom !== undefined ? { bottom: coords.bottom } : {}),
              }}
              className="z-menu flex flex-col gap-2 overflow-hidden rounded-window border border-border surface-glass specular-top p-3"
            >
              <div className="flex shrink-0 items-center gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2 rounded-panel surface-inset px-3">
                  <Search aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                  <input
                    ref={searchRef}
                    type="text"
                    value={query}
                    data-grouped-model-search="true"
                    placeholder={labels.searchPlaceholder}
                    aria-label={labels.searchPlaceholder}
                    onChange={(event) => setQuery(event.target.value)}
                    className="h-8 min-w-0 flex-1 bg-transparent text-aux text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />
                  {query ? (
                    <Tooltip content={t('rail.clearSearch')} placement="top">
                      <button
                        type="button"
                        aria-label={t('rail.clearSearch')}
                        onClick={() => setQuery('')}
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded-inner text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
                      >
                        <X aria-hidden="true" className="size-3" />
                      </button>
                    </Tooltip>
                  ) : null}
                </div>
              </div>

              {groups.length > 1 && !hasQuery ? (
                <div
                  data-provider-filter-strip="true"
                  className="scrollbar-thin flex shrink-0 items-center gap-1 overflow-x-auto pb-1"
                >
                  <button
                    type="button"
                    data-provider-filter="all"
                    aria-pressed={effectiveProviderFilter === null}
                    onClick={() => setActiveProviderFilter(null)}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-caption transition-colors',
                      effectiveProviderFilter === null
                        ? 'bg-card-active font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-card-hover hover:text-foreground',
                    )}
                  >
                    {t('settings.providerAll')}
                  </button>
                  {groups.map((group) => {
                    const active = effectiveProviderFilter === group.id;
                    return (
                      <button
                        key={group.id}
                        type="button"
                        data-provider-filter={group.id}
                        aria-pressed={active}
                        onClick={() => setActiveProviderFilter(active ? null : group.id)}
                        className={cn(
                          'inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-caption transition-colors',
                          active
                            ? 'bg-card-active font-medium text-foreground'
                            : 'text-muted-foreground hover:bg-card-hover hover:text-foreground',
                        )}
                      >
                        <ProviderVendorIcon providerSlug={group.id} providerName={group.name} size={12} />
                        <span className="max-w-28 truncate">{group.name}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div
                role="listbox"
                aria-label={ariaLabel}
                className="scrollbar-thin max-h-80 overflow-y-auto pr-1"
              >
                {currentModelOffline && value ? (
                  <div className="mb-2 flex items-center gap-2 rounded-panel surface-inset px-3 py-2 text-caption text-warning">
                    <ModelVendorIcon modelId={value} providerName={activeProviderName} size={14} />
                    <span className="truncate">{labels.offline}</span>
                  </div>
                ) : null}

                {filteredGroups.length === 0 ? (
                  <p className="px-3 py-6 text-center text-caption text-muted-foreground">
                    {labels.emptySearch}
                  </p>
                ) : (
                  filteredGroups.map((group, groupIndex) => {
                    const isCollapsed = !hasQuery && !effectiveProviderFilter && Boolean(collapsed[group.id]);
                    return (
                      <div
                        key={group.id}
                        className={groupIndex > 0 ? 'mt-2 pt-1' : ''}
                      >
                        <button
                          type="button"
                          data-model-group={group.id}
                          aria-expanded={!isCollapsed}
                          disabled={hasQuery || Boolean(effectiveProviderFilter)}
                          onClick={() => toggleGroup(group.id)}
                          className="flex min-h-7 w-full items-center justify-between gap-2 rounded-card px-2 py-1 text-left transition-colors hover:bg-card-hover disabled:cursor-default disabled:hover:bg-transparent"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <ProviderVendorIcon
                              providerSlug={group.id}
                              providerName={group.name}
                              size={13}
                            />
                            <span className="truncate text-caption font-medium text-secondary-foreground">
                              {group.name}
                            </span>
                            <span className="font-code text-micro text-muted-foreground tabular-nums">
                              {group.models.length}
                            </span>
                          </span>
                          <span className="h-px flex-1 bg-border-subtle" aria-hidden="true" />
                          {!hasQuery && !effectiveProviderFilter ? (
                            isCollapsed ? (
                              <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                            ) : (
                              <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                            )
                          ) : null}
                        </button>

                        {!isCollapsed ? (
                          <div className="mt-1 flex flex-col gap-1">
                            {group.models.map((model) => {
                              const view = presentModel(model.id, group.name);
                              const isSelected =
                                model.id === value &&
                                (provider ? group.id === provider : activeGroup?.id === group.id);
                              return (
                                <button
                                  key={`${group.id}:${model.id}`}
                                  type="button"
                                  role="option"
                                  aria-selected={isSelected}
                                  data-model-option={model.id}
                                  onClick={() => {
                                    onChange(model.id, group.id);
                                    closeMenu(true);
                                  }}
                                  className={cn(
                                    'flex min-h-10 w-full items-center justify-between gap-2 rounded-panel px-2 py-2 text-left transition-colors',
                                    isSelected
                                      ? 'bg-card-active font-medium text-foreground'
                                      : 'text-foreground hover:bg-card-hover',
                                  )}
                                >
                                  <span className="flex min-w-0 flex-1 items-center gap-2">
                                    <span className="flex size-7 shrink-0 items-center justify-center rounded-card surface-inset">
                                      <ModelVendorIcon
                                        modelId={model.id}
                                        providerName={group.name}
                                        size={14}
                                      />
                                    </span>
                                    <span className="flex min-w-0 flex-1 flex-col">
                                      <span
                                        className={cn(
                                          'truncate text-aux text-foreground',
                                          isSelected ? 'font-semibold' : 'font-medium',
                                        )}
                                      >
                                        {view.name}
                                      </span>
                                      <span className="truncate text-micro text-muted-foreground">
                                        {[group.name, view.context].filter(Boolean).join(' · ')}
                                      </span>
                                    </span>
                                  </span>
                                  {isSelected ? (
                                    <span className="flex shrink-0 items-center gap-2">
                                      <span className="rounded-full surface-success-pill px-2 py-1 text-micro font-medium">
                                        {t('settings.providerCurrent')}
                                      </span>
                                      <Check
                                        aria-hidden="true"
                                        className="size-4 shrink-0 text-foreground"
                                        strokeWidth={2}
                                      />
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </div>,
            portalHost,
          )
        : null}
    </>
  );
}
