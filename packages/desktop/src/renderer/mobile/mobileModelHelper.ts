import { safeSetItem, type MobileWorkspaceSnapshot } from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';

/** 归一化移动端可用模型详情（含上下文长度与思考深度能力位）。 */
export function buildMobileSnapshotModelDetails(state: AppState): MobileWorkspaceSnapshot['modelDetails'] {
  if (Array.isArray(state.modelCatalog) && state.modelCatalog.length > 0) {
    return state.modelCatalog.map((d) => ({
      id: d.id,
      provider: d.providerSlug,
      providerName: d.providerName,
      name: d.name,
      displayName: d.displayName,
      unavailable: d.unavailable,
      ...(d.contextLength !== undefined ? { contextLength: d.contextLength } : {}),
      ...(d.capabilities?.reasoning_efforts ? { reasoningEfforts: d.capabilities.reasoning_efforts } : {}),
      ...(d.capabilities?.reasoning === false ? { reasoningSupported: false } : {}),
      ...(d.capabilities?.can_disable_reasoning === false ? { reasoningCanDisable: false } : {}),
    }));
  }
  return state.modelDetails.map((d) => ({
    id: d.id,
    provider: d.provider,
    name: d.name,
    displayName: d.displayName,
    ...(d.contextLength !== undefined ? { contextLength: d.contextLength } : {}),
  }));
}

/** 切换并持久化移动端收藏模型列表。 */
export function toggleMobileFavoriteModel(state: AppState, modelId: string): void {
  const exists = state.favoriteModels.includes(modelId);
  state.favoriteModels = exists
    ? state.favoriteModels.filter((m) => m !== modelId)
    : [...state.favoriteModels, modelId];
  const payload = JSON.stringify(state.favoriteModels);
  for (const key of ['hermes_flux_fav_models', 'hermes_aura_fav_models'] as const) {
    safeSetItem(key, payload);
  }
}
