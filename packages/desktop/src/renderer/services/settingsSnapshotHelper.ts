/**
 * 设置快照轻量派生缓存、指纹截断与桌面设置岛直推判定。
 *
 * 【设计意图 (Why)】
 *   1. 桌面设置弹窗开启时，`settingsDataService` 原先每次交互都把全量 `availableModels` 重算一遍、
 *      并对含多份 Base64 头像的巨型快照执行全量 `JSON.stringify`；
 *   2. 将 `availableModels` 记忆化、Base64 头像指纹截短以及桌面设置岛直推判定抽为纯函数，
 *      既让 `settingsDataService.ts` 保持在 1500 行上限内，又保证桌面端设置内操作不拖累底层工作区重排。
 */
import { formatModelDisplayName, type ProviderView } from '@hermes-flux/core';
import type { SettingsLoadable, SettingsSnapshot } from '@hermes-flux/ui';

type AvailableModelsList = SettingsSnapshot['botManagement']['availableModels'];

export function createAvailableModelsMemo(): (
  providerViews: SettingsLoadable<ProviderView[]>,
) => AvailableModelsList {
  let lastStatus: SettingsLoadable<ProviderView[]>['status'] | null = null;
  let lastDataRef: ProviderView[] | null = null;
  let cached: AvailableModelsList = [];

  return (providerViews) => {
    const nextDataRef = providerViews.status === 'ready' ? providerViews.data : null;
    if (lastStatus === providerViews.status && lastDataRef === nextDataRef) {
      return cached;
    }
    lastStatus = providerViews.status;
    lastDataRef = nextDataRef;
    const out: AvailableModelsList = [];
    if (providerViews.status === 'ready') {
      const seen = new Set<string>();
      for (const view of providerViews.data) {
        if (view.availability !== 'active' && view.availability !== 'ready') continue;
        for (const modelId of view.models) {
          const key = `${view.id}\u0000${modelId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({
            id: modelId,
            name: formatModelDisplayName(modelId, view.name),
            provider: view.id,
            providerName: view.name,
          });
        }
      }
    }
    cached = out;
    return cached;
  };
}

export function fingerprintSettingsSnapshot(snapshot: unknown): string {
  return JSON.stringify(snapshot, (key, value: unknown) => {
    if (key === 'availableModels' && Array.isArray(value)) {
      const first = value[0] as { provider?: string; id?: string } | undefined;
      const last = value[value.length - 1] as { provider?: string; id?: string } | undefined;
      return `${value.length}:${first?.provider ?? ''}/${first?.id ?? ''}:${last?.provider ?? ''}/${last?.id ?? ''}`;
    }
    if (typeof value === 'string' && value.length > 128 && value.startsWith('data:')) {
      return `data#${value.length}:${value.slice(0, 32)}:${value.slice(-24)}`;
    }
    return value;
  }) ?? '';
}

export function canRenderSettingsIslandDirectly(
  isSettingsOpen: boolean,
  hasConfirmModal: boolean,
  onboardingVisible: boolean,
): boolean {
  if (typeof document === 'undefined') return false;
  if (!isSettingsOpen || hasConfirmModal || onboardingVisible) return false;
  if (document.getElementById('react-mobile-root-host')) return false;
  return Boolean(document.getElementById('react-settings-host')?.isConnected);
}
