/**
 * Desktop 多网关冷启动焦点、作用域切换与模型目录辅助器 (从 multiGatewayCoordinator 抽离以控单文件规模)。
 */

import {
  modelCatalogFingerprint,
  type HermesGatewayClient,
} from '@hermes-flux/core';
import { resolveEffectiveReasoningLevel, resolveModelReasoningCapability, type I18nKey } from '@hermes-flux/ui';
import { findModelCatalogEntry, sessionModelKey } from '../services/modelReasoningHelper.js';
import { resolveColdStartFocus } from '../coldStartFocus.js';
import type { AppState } from '../state/appState.js';

function readFocusedGatewayId(
  state: Pick<AppState, 'activeGatewayId'> & { activeFocus?: Pick<AppState['activeFocus'], 'gatewayId'> | null },
): string | undefined {
  return state.activeFocus?.gatewayId || state.activeGatewayId;
}

/** 创建冷启动默认焦点裁剪执行器（支持多网关路由并保证三域就绪前不封存）。 */
export function createColdStartFocusRunner(deps: {
  readonly getState: () => Pick<
    AppState,
    'activeFocus' | 'profilesPhase' | 'gatewayUrl' | 'gatewayCount' | 'gatewayConnected' | 'profileName' | 'profiles' | 'sessions'
  > &
    Partial<Pick<AppState, 'activeGatewayId' | 'gatewayHealthSummary'>>;
  readonly resolveActiveClient: () => HermesGatewayClient | null;
  readonly getEffectiveUrl: (url: string) => string;
  readonly selectSession: (id: string, opts?: { gatewayId?: string }) => Promise<void>;
  readonly openBotChat: (botName: string, gatewayId?: string) => Promise<void>;
  readonly getStorageItem?: (key: string) => string | null;
}): { applyColdStartFocus(): Promise<void>; cancelColdStartFocus(): void } {
  let coldStartFocusPending = true;
  let coldStartFocusApplied = false;
  const { resolveActiveClient } = deps;
  const readStorage = deps.getStorageItem ?? ((key: string) => (typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null));
  function cancelColdStartFocus(): void { coldStartFocusPending = false; }

  async function applyColdStartFocus(): Promise<void> {
    const state = deps.getState();
    if (!coldStartFocusPending || coldStartFocusApplied) return;
    if (state.activeFocus.type === 'group') return;
    if (state.profilesPhase !== 'ready') return;
    if (!resolveActiveClient() || !state.gatewayConnected) return;
    const gwSkinProfile = resolveActiveClient()?.getGatewayReadyState?.().skinProfile?.trim() || '';
    const storedProfileName = readStorage('hermes_flux_profile') || readStorage('hermes_aura_profile') || (state.profileName !== 'default' ? state.profileName : undefined) || (gwSkinProfile && gwSkinProfile !== 'default' ? gwSkinProfile : undefined);
    const target = resolveColdStartFocus({
      profiles: state.profiles,
      sessions: state.sessions,
      savedProfileName: storedProfileName,
    });
    if (target.kind === 'none') return;
    coldStartFocusApplied = true;
    const defaultGw =
      state.activeGatewayId || state.gatewayHealthSummary?.slots?.[0]?.gatewayId;
    if (target.kind === 'session') {
      const matched = state.sessions.find((s) => s.id === target.sessionId);
      const targetGw = matched?.gatewayId || defaultGw;
      await deps.selectSession(target.sessionId, targetGw ? { gatewayId: targetGw } : undefined);
      return;
    }
    const matchedBot = state.profiles.find((p) => p.name === target.botName);
    await deps.openBotChat(target.botName, matchedBot?.gatewayId || defaultGw);
  }

  return { applyColdStartFocus, cancelColdStartFocus };
}

/** 模型目录属于网关和 Bot，切换后不能继续展示前一份目录。 */
export function createActiveFocusChangeHandler(deps: {
  readonly getState: () => Pick<AppState, 'activeFocus' | 'activeGatewayId'> &
    Partial<Pick<AppState, 'profileName' | 'availableModels' | 'modelDetails' | 'modelCatalog' | 'modelCatalogHash'>>;
  readonly refreshActiveOfflineState: () => void;
  readonly onScopeChanged?: () => void;
  readonly resolveActiveClient: () => HermesGatewayClient | null;
  readonly fetchModelOptions: (options?: { clearNotice?: boolean }) => Promise<void>;
  readonly prefetchSlashCatalog: () => Promise<void> | void;
}): () => void {
  let lastFocusedGatewayId = readFocusedGatewayId(deps.getState()) ?? '';
  let lastProfile = deps.getState().profileName;
  return () => {
    deps.refreshActiveOfflineState();
    deps.onScopeChanged?.();
    const state = deps.getState();
    const nextGatewayId = readFocusedGatewayId(state) ?? '';
    const switchedGateway = Boolean(nextGatewayId && nextGatewayId !== lastFocusedGatewayId);
    const nextProfile = state.profileName;
    const switchedProfile = nextProfile !== lastProfile;
    lastProfile = nextProfile;
    lastFocusedGatewayId = nextGatewayId;
    if (switchedGateway || switchedProfile) {
      state.availableModels = [];
      state.modelDetails = [];
      state.modelCatalog = [];
      state.modelCatalogHash = '';
      if (!deps.resolveActiveClient()) return;
      void deps.fetchModelOptions({ clearNotice: false });
      if (switchedGateway) void deps.prefetchSlashCatalog();
    }
  };
}

/** 创建模型目录拉取器，失连或失败时必须清空陈旧目录与指纹。 */
export function createModelCatalogFetcher(deps: {
  readonly getState: () => Pick<
    AppState,
    'profileName' | 'availableModels' | 'modelDetails' | 'modelCatalog' | 'modelCatalogHash' | 'currentProvider' | 'selectedModel' | 'dockNotice' | 'reasoningLevel'
  > &
    Partial<Pick<AppState, 'activeFocus' | 'activeGatewayId' | 'profiles' | 'gatewayCount' | 'activeSessionId' | 'modelSelectionRequest'>>;
  readonly resolveActiveClient: () => HermesGatewayClient | null;
  readonly render: () => void;
  readonly t: (key: I18nKey) => string;
}): (options?: { clearNotice?: boolean }) => Promise<void> {
  let fetchGen = 0;
  return async function fetchModelOptions(options: { clearNotice?: boolean } = {}): Promise<void> {
    const reqGen = ++fetchGen;
    const state = deps.getState();
    const expectedGw = readFocusedGatewayId(state);
    const client = deps.resolveActiveClient();
    if (!client) {
      state.availableModels = [];
      state.modelDetails = [];
      state.modelCatalog = [];
      state.modelCatalogHash = '';
      if (state.activeFocus?.type !== 'session' || !state.activeSessionId) {
        state.currentProvider = '';
        state.selectedModel = '';
      }
      state.dockNotice = deps.t('chat.gatewayNotConnected');
      deps.render();
      return;
    }
    const expectedProfile = state.profileName;
    let effectiveProfile = (expectedProfile || '').trim() || 'default';
    if (effectiveProfile !== 'default') {
      if (state.activeFocus?.type === 'bot' && state.activeFocus.botName) {
        effectiveProfile = state.activeFocus.botName;
      } else if (state.activeFocus?.type === 'group') {
        effectiveProfile = 'default';
      } else if (Array.isArray(state.profiles)) {
        const focusedGw = state.activeFocus?.gatewayId || state.activeGatewayId;
        const scopedProfiles =
          focusedGw && (state.gatewayCount ?? 1) > 1
            ? state.profiles.filter((p) => !p.gatewayId || p.gatewayId === focusedGw)
            : state.profiles;
        const exists = scopedProfiles.some(
          (p) => p.name.trim().toLowerCase() === effectiveProfile.toLowerCase(),
        );
        if (!exists) {
          effectiveProfile = 'default';
        }
      }
    }
    const sessionKey = sessionModelKey(state);
    const selection = state.modelSelectionRequest;
    const switching = selection?.pending && selection.key === sessionKey;
    const { selectedModel, currentProvider, dockNotice } = state;
    const catalog = await client.getModelCatalog(effectiveProfile);
    const latestState = deps.getState();
    const latestGw = readFocusedGatewayId(latestState);
    if (reqGen !== fetchGen || expectedProfile !== latestState.profileName || (expectedGw && latestGw && expectedGw !== latestGw)) {
      return;
    }
    if (!catalog.ok) {
      latestState.availableModels = [];
      latestState.modelDetails = [];
      latestState.modelCatalog = [];
      latestState.modelCatalogHash = '';
      // 只清除请求发起时的旧标签，不能覆盖刷新期间的会话恢复或手动选择。
      const clearStaleModel = catalog.explicitlyEmpty && !switching &&
        selection === latestState.modelSelectionRequest && sessionKey === sessionModelKey(latestState) &&
        selectedModel === latestState.selectedModel && currentProvider === latestState.currentProvider;
      if (latestState.activeFocus?.type !== 'session' || !latestState.activeSessionId || clearStaleModel) {
        latestState.currentProvider = '';
        latestState.selectedModel = '';
      }
      if (latestState.dockNotice === dockNotice && (!catalog.explicitlyEmpty || clearStaleModel)) {
        latestState.dockNotice = catalog.error || deps.t('chat.gatewayNotConnected');
      }
      deps.render();
      return;
    }
    latestState.availableModels = catalog.models;
    latestState.modelDetails = catalog.details;
    latestState.modelCatalog = catalog.entries;
    latestState.modelCatalogHash = modelCatalogFingerprint(catalog.entries);
    // model.options 描述 Bot 默认值。刷新目录不能覆盖已知的会话模型或手动选择。
    if (latestState.activeFocus?.type === 'session' && latestState.activeSessionId) {
      if (!latestState.selectedModel) latestState.selectedModel = catalog.currentModel;
      if (!latestState.currentProvider && latestState.selectedModel === catalog.currentModel) {
        latestState.currentProvider = catalog.currentProvider;
      }
    } else {
      latestState.currentProvider = catalog.currentProvider;
      if (catalog.currentModel) {
        latestState.selectedModel = catalog.currentModel;
      } else if (catalog.models.length === 0) {
        latestState.selectedModel = '';
      } else if (!latestState.selectedModel || !catalog.models.includes(latestState.selectedModel)) {
        latestState.selectedModel = catalog.models[0];
      }
    }
    if (latestState.selectedModel) {
      const entry = findModelCatalogEntry(catalog.entries, latestState.selectedModel, latestState.currentProvider);
      latestState.reasoningLevel = resolveEffectiveReasoningLevel(latestState.reasoningLevel, resolveModelReasoningCapability(entry));
    }
    if (options.clearNotice !== false) latestState.dockNotice = '';
    deps.render();
  };
}
