import * as React from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Pencil } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { cn } from '../../lib/utils.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../primitives/Menu.js';
import { Tooltip } from '../primitives/Tooltip.js';
import { ModalShell } from '../patterns/ModalShell.js';

import {
  handleModelSearchKeyDown,
  HorizontalSourceRail,
  ModelOptionRow,
  ModelSearchBar,
  ModelTriggerButton,
  ModelVendorIcon,
  ProviderVendorIcon,
  type HorizontalSourceRailItem,
  type ModelSearchKeyEvent,
} from '../patterns/ModelSelector.js';

export {
  handleModelSearchKeyDown,
  ModelOptionRow,
  ModelVendorIcon,
  ProviderVendorIcon,
  type ModelSearchKeyEvent,
};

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
  density = 'desktop',
  onChange,
}: {
  value: string;
  models: readonly string[];
  providerName: string;
  placeholder?: string;
  ariaLabel: string;
  density?: 'desktop' | 'mobile';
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
          density={density}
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
          density={density}
          value={value}
          placeholder={placeholder}
          aria-label={ariaLabel}
          autoFocus
          onChange={(event) => onChange(event.target.value)}
          className="flex-1 font-code"
        />
        <Button
          variant="outline"
          density={density}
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
        <ModelTriggerButton
          aria-label={ariaLabel}
          density={density}
          modelId={selected ? value : ''}
          providerName={providerName}
          label={selected?.name}
          placeholder={placeholder || t('settings.providerModelPick')}
        />
      </MenuTrigger>
      {/* 下拉经 Radix Portal 挂到 body，用 w-menu-trigger 严格对齐触发框宽度，z-menu 高于设置弹窗宿主 */}
      <MenuContent className="z-menu w-menu-trigger rounded-window border border-border surface-glass specular-top p-3" align="start">
        {showSearch ? (
          <div className="pb-2">
            <ModelSearchBar
              density={density}
              value={query}
              onChange={setQuery}
              placeholder={t('settings.providerModelSearchPlaceholder')}
              onKeyDown={(event) => handleModelSearchKeyDown(event, { closeMenu: () => handleOpenChange(false) })}
            />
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
                    'flex items-center gap-2 rounded-panel px-3 transition-colors',
                    density === 'mobile' ? 'min-h-11' : 'min-h-10',
                    isSelected ? 'bg-card-active font-medium' : 'hover:bg-card-hover',
                  )}
                  onSelect={() => onChange(model)}
                >
                  <ModelOptionRow
                    modelId={model}
                    providerName={providerName}
                    selected={isSelected}
                    meta={view.context}
                  />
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
  presentation = 'dialog',
  pageDensity = 'mobile',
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
  presentation?: 'dialog' | 'page';
  pageDensity?: 'desktop' | 'mobile';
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
  const isPage = presentation === 'page';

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

  const modelsListBody = models.length === 0 ? (
    <p className="px-3 py-8 text-center text-caption text-muted-foreground">
      {t('settings.providerNoModels')}
    </p>
  ) : filteredModels.length === 0 ? (
    <p className="px-3 py-8 text-center text-caption text-muted-foreground">
      {t('settings.providerModelSearchEmpty')}
    </p>
  ) : (
    <div className="flex flex-col gap-1" data-model-grid="true">
      {filteredModels.map((model) => {
        const view = presentModel(model, providerName);
        const isCurrent = currentModel === model;
        const isPending = pendingModel === model && pending;
        const metaLabel = view.vendor && view.vendor.toLowerCase() !== providerName.trim().toLowerCase()
          ? [view.vendor, view.context].filter(Boolean).join(' · ')
          : view.context;
        const rowContent = (
          <ModelOptionRow
            modelId={model}
            providerName={providerName}
            meta={metaLabel}
            current={isCurrent}
            selected={isCurrent}
            pending={isPending}
            size="comfortable"
          />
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
                'flex w-full items-center justify-between gap-2 rounded-panel border border-transparent px-3 text-left transition-colors hover:bg-card-hover disabled:opacity-60',
                isPage ? 'min-h-11 py-2' : 'min-h-10',
                isCurrent && 'border-transparent bg-card-active',
              )}
            >
              {rowContent}
            </button>
          );
        }

        return (
          <div
            key={model}
            data-model-id={model}
            data-current={isCurrent ? 'true' : 'false'}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-panel border border-transparent px-3',
              isPage ? 'min-h-11 py-2' : 'min-h-10',
              isCurrent && 'border-transparent bg-card-active',
            )}
          >
            {rowContent}
          </div>
        );
      })}
    </div>
  );

  if (isPage) {
    return (
      <div
        className="hf-nav-push flex flex-col gap-3 pb-6"
        data-testid="provider-models-page"
        data-presentation="page"
      >
        <div className="flex items-center justify-between gap-3 rounded-window border border-border-subtle bg-card px-4 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-panel surface-inset text-muted-foreground">
              <ProviderVendorIcon providerSlug={providerName} providerName={providerName} size={16} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-section font-semibold text-foreground">{title}</div>
              {subtitle ? (
                <div className="mt-1 truncate text-caption text-muted-foreground">{subtitle}</div>
              ) : null}
            </div>
          </div>
          <span className="shrink-0 rounded-full surface-inset px-2 py-1 text-micro font-medium text-muted-foreground tabular-nums">
            {t('settings.providerModels', { count: models.length })}
          </span>
        </div>

        {showSearch ? (
          <ModelSearchBar
            density={pageDensity}
            value={query}
            onChange={setQuery}
            placeholder={t('settings.providerModelSearchPlaceholder')}
          />
        ) : null}

        {warning || error ? (
          <div className="rounded-panel border border-border-subtle bg-card px-3 py-2">
            {warning ? (
              <p className="text-caption text-warning" role="alert">
                {warning}
              </p>
            ) : null}
            {error ? (
              <p className="text-caption text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="rounded-window border border-border-subtle bg-card p-2">
          {modelsListBody}
        </div>

        {confirmPending ? (
          <Button
            size="default"
            density={pageDensity}
            type="button"
            className="w-full justify-center"
            disabled={busy || pending}
            onClick={() => { void pick(pendingModel, true); }}
          >
            {t('settings.providerUseAnyway')}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onClose={onClose}
      portal={false}
      size="xl"
      maxHeight="lg"
      contentClassName="max-h-modal-lg"
      bodyClassName="max-h-picker-list"
      leading={
        <span className="flex size-8 shrink-0 items-center justify-center rounded-panel surface-inset text-muted-foreground">
          <ProviderVendorIcon providerSlug={providerName} providerName={providerName} size={16} />
        </span>
      }
      title={title}
      titleMeta={
        <span className="shrink-0 rounded-full surface-inset px-2 py-1 text-micro font-medium text-muted-foreground tabular-nums">
          {t('settings.providerModels', { count: models.length })}
        </span>
      }
      srDescription={subtitle}
      subHeader={
        showSearch ? (
          <ModelSearchBar
            value={query}
            onChange={setQuery}
            placeholder={t('settings.providerModelSearchPlaceholder')}
          />
        ) : undefined
      }
      footerNotice={
        warning || error ? (
          <>
            {warning ? (
              <p className="text-caption text-warning" role="alert">
                {warning}
              </p>
            ) : null}
            {error ? (
              <p className="text-caption text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </>
        ) : undefined
      }
      footer={
        <>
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
        </>
      }
    >
      {modelsListBody}
    </ModalShell>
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
    const hostStyle =
      hostEl && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(hostEl)
        : null;
    const hostHasFixedBlock = Boolean(
      hostStyle &&
        ((hostStyle.transform && hostStyle.transform !== 'none') ||
          (hostStyle.filter && hostStyle.filter !== 'none') ||
          (hostStyle.perspective && hostStyle.perspective !== 'none') ||
          (hostStyle.contain && /paint|layout|strict|content/.test(hostStyle.contain))),
    );
    const width = Math.min(Math.max(rect.width, 340), Math.max(240, boundRight - boundLeft));
    const vpLeft = Math.min(Math.max(boundLeft, rect.left), Math.max(boundLeft, boundRight - width));
    // `.flux-settings` 已移除居中的 translate(-50%,-50%)；仅在宿主自身确实形成 fixed 包含块时才扣减 hostRect 偏移，
    // 否则直接按视口坐标贴齐触发器正下方，防止整块下拉偏移到弹窗中间。
    const left = hostHasFixedBlock && hostRect ? vpLeft - hostRect.left : vpLeft;
    const spaceBelow = boundBottom - rect.bottom;
    const spaceAbove = rect.top - boundTop;
    if (spaceBelow < 300 && spaceAbove > spaceBelow) {
      const bottomBase = hostHasFixedBlock && hostRect ? hostRect.bottom : window.innerHeight;
      setCoords({ left, width, bottom: Math.max(12, bottomBase - rect.top + 4) });
    } else {
      const topBase = hostHasFixedBlock && hostRect ? hostRect.top : 0;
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

  const totalModelsCount = React.useMemo(
    () => groups.reduce((sum, g) => sum + g.models.length, 0),
    [groups],
  );
  const railItems = React.useMemo<HorizontalSourceRailItem[]>(
    () => [
      {
        id: 'all',
        label: t('settings.providerAll'),
        count: totalModelsCount,
        dataFilter: 'all',
      },
      ...groups.map((group) => ({
        id: group.id,
        label: group.name,
        count: group.models.length,
        providerSlug: group.id,
        providerName: group.name,
        dataFilter: group.id,
      })),
    ],
    [groups, totalModelsCount],
  );

  const portalHost =
    typeof document !== 'undefined'
      ? (triggerRef.current?.closest('.flux-settings') as HTMLElement | null) ?? document.body
      : null;

  return (
    <>
      <Tooltip
        content={activeProviderName}
        placement="top"
        disabled={!activeProviderName || currentModelOffline}
      >
        <ModelTriggerButton
          ref={triggerRef}
          id={id}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          size="default"
          modelId={groups.length > 0 && value ? value : ''}
          providerName={activeProviderName}
          label={currentModelOffline ? labels.offline : selectedLabel}
          placeholder={groups.length === 0 ? labels.catalogUnavailable : labels.unbound}
          tone={currentModelOffline ? 'warning' : 'default'}
          onClick={() => {
            if (disabled) return;
            if (open) closeMenu(false);
            else setOpen(true);
          }}
        />
      </Tooltip>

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
              {groups.length > 1 && !hasQuery ? (
                <HorizontalSourceRail
                  items={railItems}
                  activeId={effectiveProviderFilter ?? 'all'}
                  onSelect={(nextId) => {
                    if (nextId === 'all') {
                      setActiveProviderFilter(null);
                      return;
                    }
                    setActiveProviderFilter(effectiveProviderFilter === nextId ? null : nextId);
                  }}
                  density="desktop"
                  dataFilterStrip="true"
                  ariaLabel={ariaLabel}
                />
              ) : null}

              <ModelSearchBar
                inputRef={searchRef}
                value={query}
                onChange={setQuery}
                placeholder={labels.searchPlaceholder}
                dataSearchAttr="data-grouped-model-search"
              />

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
                              const metaText = [hasQuery ? group.name : '', view.context].filter(Boolean).join(' · ');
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
                                    'flex min-h-10 w-full items-center gap-2 rounded-panel px-3 text-left transition-colors',
                                    isSelected
                                      ? 'bg-card-active font-medium text-foreground'
                                      : 'text-foreground hover:bg-card-hover',
                                  )}
                                >
                                  <ModelOptionRow
                                    modelId={model.id}
                                    providerName={group.name}
                                    selected={isSelected}
                                    meta={metaText}
                                  />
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
