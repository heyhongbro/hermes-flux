import type { ModelCatalogEntry } from '@hermes-flux/core';
import {
  buildModelReasoningKey,
  normalizeReasoningScrubLevel,
  reasoningLevelLabel,
  resolveEffectiveReasoningLevel,
  resolveModelReasoningCapability,
  safeSetItem,
  type ModelReasoningCapability,
  type RenderInputDockSnapshot,
  type StorageWriteFailure,
} from '@hermes-flux/ui';
import type { AppState } from '../state/appState.js';

export function sessionModelKey(
  state: Pick<AppState, 'profileName'> & Partial<Pick<AppState, 'activeFocus' | 'activeGatewayId' | 'activeSessionId'>>,
): string {
  return JSON.stringify([state.activeFocus?.gatewayId || state.activeGatewayId, state.profileName, state.activeSessionId]);
}

/** 会话改名或刷新列表会替换行对象，按稳定的会话身份判断请求是否仍有效。 */
export class SessionModelRequests {
  private readonly pending = new Map<string, object>();

  async run(state: AppState, apply: (latest: () => boolean) => Promise<boolean>): Promise<boolean> {
    const key = sessionModelKey(state);
    const request = { key, pending: true };
    state.modelSelectionRequest = request;
    this.pending.set(key, request);
    const latest = () => this.pending.get(key) === request;
    try {
      return await apply(latest);
    } finally {
      request.pending = false;
      if (latest()) this.pending.delete(key);
    }
  }
}

/** 目录和模型选择是两件事。新会话由网关选模型，客户端只投影该会话的实际值。 */
export function readBotModel(state: AppState, profile: string, gatewayId?: string): string {
  const candidates = state.profiles.filter(p => p.name === profile);
  const bot = candidates.find(p => p.gatewayId === gatewayId) ??
    ((state.gatewayCount ?? 1) < 2 ? candidates.find(p => !p.gatewayId) : undefined);
  return bot?.model?.trim() || '';
}

export function displaySessionModel(state: AppState, info: Record<string, unknown> | null, fallback: string, resume = false): boolean {
  const model = typeof info?.model === 'string' ? info.model.trim() : '';
  const same = resume && model === state.selectedModel;
  const provider = model && typeof info?.provider === 'string' ? info.provider.trim() : '';
  const currentProvider = provider || (same ? state.currentProvider : '');
  const reasoning = typeof info?.reasoning_effort === 'string' ? normalizeReasoningScrubLevel(info.reasoning_effort)
    : same ? state.reasoningLevel : 'default';
  if (same && currentProvider === state.currentProvider && reasoning === state.reasoningLevel) return false;
  state.selectedModel = model || fallback;
  state.currentProvider = currentProvider;
  state.reasoningLevel = reasoning;
  return true;
}

type HelperStorage = Parameters<typeof safeSetItem>[2];
type HelperLogWarn = (msg: string, meta?: Record<string, unknown>) => void;

export const GATEWAY_REASONING_EFFORT_MAP: Readonly<Record<string, string>> = {
  default: 'default',
  none: 'off',
  off: 'off',
  low: 'low',
  minimal: 'minimal',
  medium: 'medium',
  xhigh: 'xhigh',
  high: 'high',
  max: 'max',
};

/** 按 (provider, model) 查找目录条目。 */
export function findModelCatalogEntry(
  catalog: readonly ModelCatalogEntry[] | undefined,
  model: string,
  provider?: string,
): ModelCatalogEntry | undefined {
  const cleanModel = model.trim();
  if (!cleanModel || !Array.isArray(catalog)) return undefined;
  if (provider) {
    return catalog.find((e) => e.id === cleanModel && e.providerSlug === provider);
  }
  return catalog.find((e) => e.id === cleanModel);
}

/** 切模型时推导新模型自身的思考深度、能力位与历史持久化偏好。 */
export function resolveSwitchModelReasoning(
  state: AppState,
  model: string,
  provider?: string,
): {
  effectiveProvider: string;
  capability: ModelReasoningCapability;
  savedReasoning: AppState['reasoningLevel'] | undefined;
  nextReasoning: AppState['reasoningLevel'];
} {
  const catalogEntry = findModelCatalogEntry(state.modelCatalog, model, provider || state.currentProvider)
    ?? (!provider ? findModelCatalogEntry(state.modelCatalog, model) : undefined);
  const effectiveProvider = provider || catalogEntry?.providerSlug || state.currentProvider;
  const capability = resolveModelReasoningCapability(catalogEntry);
  const reasoningKey = buildModelReasoningKey(effectiveProvider, model);
  const savedReasoning = reasoningKey ? state.modelReasoningMap?.[reasoningKey] : undefined;
  const nextReasoning = resolveEffectiveReasoningLevel(
    savedReasoning ?? (capability.supported ? 'default' : 'none'),
    capability,
  );
  return { effectiveProvider, capability, savedReasoning, nextReasoning };
}

/** 写入并持久化单个 (provider, modelId) 的思考深度映射与最近模型列表（容错不中断 UI）。 */
export function persistStorageKeyValue(
  keys: readonly string[],
  payload: string,
  label: string,
  storage?: HelperStorage,
  logWarn?: HelperLogWarn,
): void {
  let firstFailure: StorageWriteFailure = { ok: true };
  for (const key of keys) {
    const res = safeSetItem(key, payload, storage);
    if (!res.ok && firstFailure.ok) firstFailure = res;
  }
  if (!firstFailure.ok && firstFailure.reason !== 'unavailable') {
    const meta: Record<string, unknown> = { reason: firstFailure.reason, error: String(firstFailure.error) };
    const message = `[session] failed to persist ${label}; memory state is still active`;
    if (logWarn) logWarn(message, meta);
    else console.warn(message, meta);
  }
}

/** 更新当前模型的思考深度状态并写入持久化映射。 */
export function applyModelReasoningSelection(
  state: AppState,
  effort: AppState['reasoningLevel'],
  storage?: HelperStorage,
  logWarn?: HelperLogWarn,
): { supported: boolean; resolved: AppState['reasoningLevel'] } {
  const catalogEntry = findModelCatalogEntry(state.modelCatalog, state.selectedModel, state.currentProvider);
  const capability = resolveModelReasoningCapability(catalogEntry);
  const resolved = resolveEffectiveReasoningLevel(effort, capability);
  if (!capability.supported) {
    state.reasoningLevel = 'none';
    return { supported: false, resolved: 'none' };
  }
  state.reasoningLevel = resolved;
  const reasoningKey = buildModelReasoningKey(state.currentProvider, state.selectedModel);
  if (reasoningKey) {
    const nextMap: Record<string, AppState['reasoningLevel']> = {
      ...(state.modelReasoningMap ?? {}),
      [reasoningKey]: resolved,
    };
    state.modelReasoningMap = nextMap;
    persistStorageKeyValue(['hermes_flux_model_reasoning'], JSON.stringify(nextMap), 'model reasoning map', storage, logWarn);
  }
  return { supported: true, resolved };
}

/** 判定输入舱快照是否仅思考等级发生变化，用于原地更新触发器文案而不销毁推拉条 DOM。 */
export function isOnlyReasoningLevelDockChange(
  last: RenderInputDockSnapshot | null | undefined,
  curr: RenderInputDockSnapshot,
): boolean {
  if (!last || last.reasoningLevel === curr.reasoningLevel) return false;
  return (
    last.selectedModel === curr.selectedModel &&
    last.currentProvider === curr.currentProvider &&
    last.modelCatalogHash === curr.modelCatalogHash &&
    last.approvalMode === curr.approvalMode &&
    last.isStreaming === curr.isStreaming &&
    last.disabled === curr.disabled &&
    last.modelMenuOpen === curr.modelMenuOpen &&
    last.notice === curr.notice &&
    last.modelCount === curr.modelCount &&
    last.modelSearchQuery === curr.modelSearchQuery &&
    last.recentModelsHash === curr.recentModelsHash &&
    last.favoriteModelsHash === curr.favoriteModelsHash &&
    last.attachmentsCount === curr.attachmentsCount &&
    last.attachmentsHash === curr.attachmentsHash &&
    last.rollbackArmedHash === curr.rollbackArmedHash &&
    last.queuedHash === curr.queuedHash &&
    last.followUpMode === curr.followUpMode
  );
}

/** 原地刷新输入舱思考等级显示而不重建输入舱或推拉条。 */
export function patchInputDockReasoningLevelDom(
  level: AppState['reasoningLevel'],
  modelLabel?: string,
): void {
  if (typeof document === 'undefined') return;
  const nextLabel = reasoningLevelLabel(normalizeReasoningScrubLevel(level));
  const trigger = document.getElementById('dock-model-selector-btn');
  const levelEl = trigger?.querySelector<HTMLElement>('.composer-ctrl__level');
  if (levelEl) levelEl.textContent = nextLabel;
  if (trigger && modelLabel) {
    trigger.setAttribute('title', `${modelLabel} / ${nextLabel}`);
  }
}
