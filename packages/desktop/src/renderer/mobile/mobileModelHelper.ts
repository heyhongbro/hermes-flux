import { safeSetItem, type MobileWorkspaceSnapshot } from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';
import type { HermesGatewayClient } from '@hermes-flux/core';
import type { MobileShellCoordinatorDeps } from './mobileShellCoordinator.js';
import { readBotModel } from '../services/modelReasoningHelper.js';

/** 归一化移动端可用模型详情（含上下文长度与思考深度能力位）。 */
export function buildMobileSnapshotModelDetails(state: Pick<AppState, 'modelCatalog' | 'modelDetails'>): MobileWorkspaceSnapshot['modelDetails'] {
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

type Catalog = Awaited<ReturnType<HermesGatewayClient['getModelCatalog']>>;
type ModelChoice = { model?: string; provider?: string; reasoning?: AppState['reasoningLevel'] };

/** 新建页不持有 live 会话。切换目标时丢弃未提交的选择和上一目标的目录请求。 */
export function createNewChatModels(deps: MobileShellCoordinatorDeps) {
  let choice: ModelChoice | undefined;
  let catalog: Catalog | undefined;
  let profile = '';
  let gatewayId: string | undefined;
  let generation = 0;

  async function refresh(): Promise<void> {
    if (!profile) return;
    const token = ++generation;
    const client = deps.getModelClient?.(gatewayId);
    if (!client) return;
    try {
      const result = await client.getModelCatalog(profile);
      if (token !== generation || !result.ok) return;
      catalog = result;
      deps.render();
    } catch (error) {
      // gate-degrade: 目录不可用时仍允许按 Bot 的默认配置创建会话。
      console.warn('[MobileShell] Failed to load new chat models', error);
    }
  }

  function reset(): void {
    generation++;
    profile = '';
    gatewayId = undefined;
    catalog = undefined;
    choice = undefined;
  }

  return {
    reset, refresh,
    target(bot: string, gw: string) {
      if (profile === bot && gatewayId === (gw || undefined)) return;
      reset();
      profile = bot;
      gatewayId = gw || undefined;
      void refresh();
    },
    select(model: string, provider?: string) {
      choice = { model, provider };
      deps.render();
    },
    reasoning(level: AppState['reasoningLevel']) {
      choice = { ...choice, reasoning: level };
      deps.render();
    },
    snapshot() {
      const botModel = readBotModel(deps.getState(), profile, gatewayId);
      return {
        selectedModel: choice?.model || catalog?.currentModel || botModel,
        currentProvider: choice?.model ? choice.provider || '' : catalog?.currentProvider || '',
        reasoningLevel: choice?.reasoning ?? 'default',
        availableModels: catalog?.models ?? [],
        modelDetails: catalog ? buildMobileSnapshotModelDetails({ modelCatalog: catalog.entries, modelDetails: catalog.details }) : [],
      };
    },
    take() {
      const selected = choice;
      reset();
      return selected;
    },
  };
}

export async function sendNewChatMessage(
  deps: MobileShellCoordinatorDeps, choice: ModelChoice | undefined, id: string, bot: string, gatewayId: string | undefined,
  text: string, restoreDraft: (text: string) => void,
): Promise<void> {
  const focused = () => {
    const state = deps.getState();
    return state.activeSessionId === id && state.activeFocus.type === 'session' && state.profileName === bot &&
      (!gatewayId || (state.activeFocus.gatewayId || state.activeGatewayId) === gatewayId);
  };
  if (!focused()) return;
  if (choice?.model) {
    const applied = await deps.switchModel(choice.model, choice.provider);
    if (!focused()) return;
    if (!applied) return restoreDraft(text);
  }
  if (choice?.reasoning) await deps.switchReasoning?.(choice.reasoning);
  if (focused()) await deps.routeSend(text);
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
