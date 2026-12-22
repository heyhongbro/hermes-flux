import * as React from 'react';
import { AlertCircle } from 'lucide-react';
import { collectReplacementModels, type ProviderView } from '@hermes-flux/core';
import { t } from '../../i18n/index.js';
import { presentModel } from '../../lib/modelPresentation.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Surface } from '../primitives/Surface.js';
import { EmptyState } from '../patterns/EmptyState.js';
import { FilterTabs } from '../patterns/FilterTabs.js';
import { ModalShell } from '../patterns/ModalShell.js';
import {
  HorizontalSourceRail,
  ModelOptionRow,
  modelOptionState,
  ModelSearchBar,
  ProviderVendorIcon,
  type HorizontalSourceRailItem,
} from '../patterns/ModelSelector.js';
import type { SettingsActionResult } from './settingsModel.js';

/**
 * 切换默认提供方并关闭原提供商的就地引导弹窗。
 *
 * 【设计意图 (Why)】
 *   当用户点击某 BOT 上带「默认」角标的头像企图关闭时，如果直接硬拦截让人手动跳去 BOT 配置页，
 *   路径冗长且容易迷路。本弹窗把“说明原因 + 从该 BOT 其他已开启提供商选一个替补默认模型 +
 *   确认后串行切换并关闭”全部收敛到当前页面一步完成。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 若不校验开关门期间的目标变化（例如换点另一家提供商或另一个 BOT），旧的选中项或报错会串台；
 *      每次开窗或目标变更时重新挑选首项替补并清空检索与告警态；
 *   2. 网关对高价模型回传 `confirmRequired` 时绝不能直接关闭窗口，必须就地展示确认说明并切换按钮文案。
 *
 * 【约束与规则 (Rules)】
 *   1. 候选集严格由 `@hermes-flux/core` 的 `collectReplacementModels` 算出，绝不在视图层拼过滤规则；
 *   2. `portal={false}` 不可省略（遵循设置弹窗家族的样式隔离与 Radix Esc 栈）。
 */
export function SwitchDefaultProviderDialog({
  open,
  presentation = 'dialog',
  pageDensity = 'mobile',
  pageQuery,
  onClose,
  onBusyChange,
  botProfile,
  botDisplayName,
  currentModel,
  providerView,
  allViews,
  busy = false,
  onConfirm,
}: {
  open: boolean;
  presentation?: 'dialog' | 'page';
  pageDensity?: 'desktop' | 'mobile';
  pageQuery?: string;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
  botProfile: string;
  botDisplayName: string;
  currentModel?: string;
  providerView: ProviderView | null;
  allViews: readonly ProviderView[];
  busy?: boolean;
  onConfirm: (selection: {
    newProviderId: string;
    newModel: string;
    confirmExpensive: boolean;
  }) => Promise<SettingsActionResult & { confirmRequired?: boolean; step?: 'switch' | 'disable' }>;
}): React.ReactElement | null {
  const isPage = presentation === 'page';
  const controlDensity = isPage ? pageDensity : 'desktop';
  const groups = React.useMemo(
    () => (providerView ? collectReplacementModels(allViews, providerView.id, botProfile) : []),
    [allViews, providerView, botProfile],
  );

  const firstSelection = React.useMemo(
    () => (groups[0]?.models[0] ? { providerId: groups[0].providerId, model: groups[0].models[0] } : null),
    [groups],
  );

  const [selected, setSelected] = React.useState<{ providerId: string; model: string } | null>(firstSelection);
  const [query, setQuery] = React.useState('');
  const [activeProviderFilter, setActiveProviderFilter] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [warning, setWarning] = React.useState('');
  const [error, setError] = React.useState('');
  const onBusyChangeRef = React.useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const busyRef = React.useRef(false);
  const confirmSeqRef = React.useRef(0);
  const notifyBusy = React.useCallback((next: boolean): void => {
    if (busyRef.current === next) return;
    busyRef.current = next;
    onBusyChangeRef.current?.(next);
  }, []);

  const targetKey = open && providerView ? `${providerView.key}:${botProfile}` : 'closed';
  const prevTargetRef = React.useRef(targetKey);
  React.useEffect(() => {
    if (prevTargetRef.current === targetKey) return;
    prevTargetRef.current = targetKey;
    confirmSeqRef.current += 1;
    notifyBusy(false);
    setSelected(firstSelection);
    setQuery('');
    setActiveProviderFilter(null);
    setPending(false);
    setWarning('');
    setError('');
  }, [targetKey, firstSelection]);

  React.useEffect(() => () => {
    confirmSeqRef.current += 1;
    notifyBusy(false);
  }, []);

  if (!open || !providerView) return null;

  const totalCandidates = groups.reduce((sum, group) => sum + group.models.length, 0);
  const needle = (pageQuery ?? query).trim().toLowerCase();
  const effectiveProviderFilter =
    !needle && activeProviderFilter && groups.some((g) => g.providerId === activeProviderFilter)
      ? activeProviderFilter
      : null;
  const railItems: HorizontalSourceRailItem[] =
    groups.length > 1
      ? [
          { id: 'all', label: t('settings.providerAll'), count: totalCandidates, dataFilter: 'all' },
          ...groups.map((group) => ({
            id: group.providerId,
            label: group.providerName,
            count: group.models.length,
            providerSlug: group.providerId,
            providerName: group.providerName,
            dataFilter: group.providerId,
          })),
        ]
      : [];
  const visibleGroups = needle
    ? groups
        .map((group) => {
          if (group.providerName.toLowerCase().includes(needle)) return group;
          const filtered = group.models.filter((model) => {
            const displayName = presentModel(model, group.providerName).name.toLowerCase();
            return displayName.includes(needle) || model.toLowerCase().includes(needle);
          });
          return { ...group, models: filtered };
        })
        .filter((group) => group.models.length > 0)
    : effectiveProviderFilter
      ? groups.filter((group) => group.providerId === effectiveProviderFilter)
      : groups;

  const resolvedModelName = currentModel ? presentModel(currentModel, providerView.name).name : '';
  const bodyMessage = resolvedModelName
    ? t('settings.providerSwitchBody', {
        bot: botDisplayName,
        provider: providerView.name,
        model: resolvedModelName,
      })
    : t('settings.providerSwitchBodyNoModel', {
        bot: botDisplayName,
        provider: providerView.name,
      });

  const confirm = async (confirmExpensive: boolean): Promise<void> => {
    if (!selected || pending || busy) return;
    const seq = ++confirmSeqRef.current;
    const releaseBusy = (): void => {
      setPending(false);
      notifyBusy(false);
    };
    setPending(true);
    notifyBusy(true);
    setError('');
    if (!confirmExpensive) setWarning('');
    try {
      const outcome = await onConfirm({
        newProviderId: selected.providerId,
        newModel: selected.model,
        confirmExpensive,
      });
      if (seq !== confirmSeqRef.current) return;
      if (outcome.ok) {
        releaseBusy();
        setWarning('');
        onClose();
        return;
      }
      releaseBusy();
      if (outcome.confirmRequired) {
        setWarning(outcome.message || t('settings.providerExpensiveWarning'));
        return;
      }
      // 第一步报错或第二步 DELETE 失败时必须清掉高价警告，否则确认按钮仍显示「仍然切换并关闭」。
      setWarning('');
      setError(outcome.message || t('settings.providerToggleFailed'));
    } catch (err: unknown) {
      if (seq !== confirmSeqRef.current) return;
      releaseBusy();
      setWarning('');
      setError(err instanceof Error ? err.message : t('settings.providerToggleFailed'));
    }
  };

  const confirmLabel = pending
    ? t('settings.providerSwitchSubmitting')
    : warning
      ? t('settings.providerSwitchConfirmExpensive')
      : t('settings.providerSwitchConfirm');

  const noticeContent = warning || error ? (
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
  ) : undefined;

  const showSearch = groups.length > 0 && totalCandidates > 6;
  const showTabs = railItems.length > 0 && !needle;

  const selectProviderTab = (nextId: string): void => {
    if (nextId === 'all') {
      setActiveProviderFilter(null);
      return;
    }
    setActiveProviderFilter(effectiveProviderFilter === nextId ? null : nextId);
  };

  const noticeBanner = (
    <Surface
      level={isPage ? 'card' : 'raised'}
      padding="normal"
      bordered={isPage}
      specular={isPage}
      className="flex items-start gap-2"
    >
      <AlertCircle size={16} aria-hidden="true" className="mt-1 shrink-0 text-warning" />
      <p className="text-aux leading-relaxed text-secondary-foreground">{bodyMessage}</p>
    </Surface>
  );

  const modelListBody =
    groups.length === 0 ? (
      <EmptyState size="compact" title={t('settings.providerSwitchNoCandidate')} />
    ) : visibleGroups.length === 0 ? (
      <EmptyState size="compact" title={t('settings.providerModelSearchEmpty')} />
    ) : (
      visibleGroups.map((group) => (
        <div
          key={group.providerKey}
          className={isPage ? 'border-t border-border-subtle px-2 py-1 first:border-t-0' : 'mb-2 last:mb-0'}
        >
          <div className="flex items-center justify-between gap-2 px-2 py-1 text-caption font-medium text-muted-foreground">
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <ProviderVendorIcon providerSlug={group.providerId} providerName={group.providerName} size={13} />
              <span className="truncate text-secondary-foreground">{group.providerName}</span>
              <span className="font-code text-micro text-muted-foreground tabular-nums">{group.models.length}</span>
            </span>
            <Badge variant="secondary" className="shrink-0 whitespace-nowrap">
              {group.kind === 'subscription'
                ? t('settings.providerKindSubscription')
                : t('settings.providerKindCustom')}
            </Badge>
          </div>
          <div className="mt-1 flex flex-col gap-1">
            {group.models.map((model) => {
              const active = selected?.providerId === group.providerId && selected?.model === model;
              const view = presentModel(model, group.providerName);
              return (
                <button
                  key={`${group.providerId}:${model}`}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={pending || busy}
                  data-replacement-provider={group.providerId}
                  data-replacement-model={model}
                  onClick={() => {
                    setSelected({ providerId: group.providerId, model });
                    setWarning('');
                    setError('');
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-card px-3 text-left transition-colors disabled:opacity-60',
                    isPage ? 'min-h-11' : 'min-h-10',
                    modelOptionState(active),
                  )}
                >
                  <ModelOptionRow
                    modelId={model}
                    providerName={group.providerName}
                    selected={active}
                    size={isPage ? 'comfortable' : 'compact'}
                    meta={view.context}
                  />
                </button>
              );
            })}
          </div>
        </div>
      ))
    );

  const bodyContent = isPage ? (
    <div className="flex flex-col gap-3">
      {noticeBanner}
      <Surface level="card" padding="none" bordered className="flex flex-col overflow-hidden">
        {(pageQuery === undefined && showSearch) || showTabs ? (
          <div className="flex flex-col border-b border-border-subtle">
            {pageQuery === undefined && showSearch ? (
              <div className={cn('px-3 pt-3', !showTabs && 'pb-3')}>
                <ModelSearchBar
                  value={query}
                  onChange={setQuery}
                  placeholder={t('settings.providerModelSearchPlaceholder')}
                  disabled={pending || busy}
                  density={pageDensity}
                />
              </div>
            ) : null}
            {showTabs ? (
              <div className="px-3">
                <FilterTabs
                  variant="underline"
                  density={pageDensity}
                  value={effectiveProviderFilter ?? 'all'}
                  options={railItems.map((item) => ({
                    id: item.id,
                    label: item.label,
                    count: item.count,
                    dataFilter: item.dataFilter,
                  }))}
                  onChange={selectProviderTab}
                  ariaLabel={t('settings.providerModelPick')}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        <div role="radiogroup" aria-label={t('settings.providerModelPick')}>
          {modelListBody}
        </div>
      </Surface>
    </div>
  ) : (
    <div className="flex flex-col gap-3">
      {noticeBanner}

      {showTabs ? (
        <HorizontalSourceRail
          items={railItems}
          activeId={effectiveProviderFilter ?? 'all'}
          onSelect={selectProviderTab}
          density={controlDensity}
          ariaLabel={t('settings.providerModelPick')}
        />
      ) : null}

      {showSearch ? (
        <ModelSearchBar
          value={query}
          onChange={setQuery}
          placeholder={t('settings.providerModelSearchPlaceholder')}
          disabled={pending || busy}
          density="desktop"
        />
      ) : null}

      <Surface
        level="raised"
        padding="tight"
        bordered={false}
        specular={false}
        className="scrollbar-thin max-h-picker-list overflow-y-auto"
      >
        <div role="radiogroup" aria-label={t('settings.providerModelPick')}>
          {modelListBody}
        </div>
      </Surface>
    </div>
  );

  if (isPage) {
    return (
      <div
        className="hf-nav-push flex flex-col gap-3 pb-6"
        data-testid="switch-default-dialog"
        data-presentation="page"
      >
        {bodyContent}
        {noticeContent ? (
          <Surface level="card" padding="normal" bordered className="flex flex-col gap-1">
            {noticeContent}
          </Surface>
        ) : null}
        <div className="flex items-center gap-2 pt-1">
          <Button
            variant="ghost"
            density={pageDensity}
            type="button"
            data-testid="switch-default-cancel-btn"
            disabled={pending}
            onClick={onClose}
            className="shrink-0"
          >
            {t('settings.cancel')}
          </Button>
          <Button
            density={pageDensity}
            type="button"
            data-testid="switch-default-confirm-btn"
            disabled={!selected || groups.length === 0 || pending || busy}
            onClick={() => { void confirm(Boolean(warning)); }}
            className="flex-1"
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <ModalShell
      open
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      onClose={onClose}
      closeDisabled={pending}
      portal={false}
      size="lg"
      maxHeight="lg"
      data-testid="switch-default-dialog"
      contentClassName="max-h-modal-lg"
      title={t('settings.providerSwitchTitle')}
      srDescription={bodyMessage}
      footerNotice={noticeContent}
      footer={
        <>
          <Button variant="ghost" size="sm" type="button" data-testid="switch-default-cancel-btn" disabled={pending} onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Button
            size="sm"
            type="button"
            data-testid="switch-default-confirm-btn"
            disabled={!selected || groups.length === 0 || pending || busy}
            onClick={() => { void confirm(Boolean(warning)); }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {bodyContent}
    </ModalShell>
  );
}
