/**
 * Hermes Flux 设置中心业务装配与数据服务（Settings Data Service）
 *
 * 【设计意图 (Why)】
 *   将设置中心数据装载（统一提供商表、自定义端点、订阅账号）、Bot 花名册与管理快照派生、
 *   全量设置快照构造、设置中心交互动作表（SettingsActions，涵盖端点 CRUD、提供商探针/启用/退出/多 Agent 绑定开关）、
 *   网关连接测试与配置提交、以及 React 设置弹窗的挂载与指纹防抖刷新彻底从 index.ts 中解耦。
 *   使复杂的设置中心领域逻辑与 UI 调度脱离宿主 DOM，具备高内聚性、可单测性与单向依赖纯度。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 订阅与 Auth 共享 Profile 语义：订阅是账号级来源，登录态落在共享 auth，
 *      由 share_auth 回落到首个 profile；登录、轮询、退出都必须作用于 subscriptionProfileName，
 *      否则会把令牌签进一个不参与共享的 profile，导致其他 Agent 无法使用；
 *   2. 统一提供商表原始行落盘：端点与订阅的原始行必须落进快照，供编辑表单读取 base_url / has_api_key；
 *      若用归并后的视图反推，将导致编辑弹窗无法打开或选项缺失；
 *   3. 勾选 / 取消勾选某 Agent 绑定：判定全部交给 core 的 planBindingToggle，
 *      正在使用的 Agent 不允许取消（必须先改模型），自定义端点新增必须补密钥，判定严格遵守 classifyAttachWrite；
 *   4. 端点整体删除：作用范围取 view.agents 里 active/ready 的 Agent（配置集合），
 *      配置集合不完整时严禁执行删除，防止漏删却误报成功；
 *   5. 设置快照指纹防抖：关闭态零成本早退；开启态比对 JSON 字符串指纹，
 *      避免在流式输出期间每帧序列化与重渲染整棵 50+ provider 的设置树。
 *
 * 【约束与规则 (Rules)】
 *   1. 单向依赖：严禁反向 import index.js，所有外部状态读写与 UI 渲染通过 SettingsDataDeps 注入；
 *   2. 严格类型约束：0 TS 报错，严禁使用 `as any`；
 *   3. 零文本写死：通知、错误与占位提示统一走 deps.t 国际化输出。
 */

import type { AppState } from '../state/appState.js';
import type { HermesDesktopBridge } from '../../preload/index.js';
import {
  DEFAULT_CACHE_GATEWAY_ID, ProfileService, projectBotRoster,
  normalizeEndpointId, planBindingToggle, planProviderRemoval, draftForBindingAttach, classifyAttachWrite,
  type BotDraftState, type CompleteSlashResult, type GatewayInstanceConfig,
  type GatewayPoolHealthSummary, type GatewayRuntimeSlot, type HermesGatewayClient, type ProfilesConfigureParams,
} from '@hermes-flux/core';
import {
  mountSettingsModal, mountGatewayOnboarding, applyConversationWidthMode, resolveConversationWidthMode,
  saveConversationWidthMode, saveFontPreferences, resolveFollowUpMode, saveFollowUpMode, safeSetItem, setLocale, messageKeyForVerdict,
  type GatewayOnboardingMountHandle, type BotDetailTab, type SettingsSectionId, type SettingsSnapshot,
  type SettingsActions, type BotExitTarget, type StorageWriteFailure, type ToggleProviderAgentResult,
  type I18nKey, type FontPreferences, type ActivityIndicatorVariant, type ConversationOrgPrefs, type SkinId,
} from '@hermes-flux/ui';
import { reportStorageFailure, resolveBotRoster, resolveProfileAvatarFromState } from './settingsStorageHelpers.js';
import { createProviderAdminRest } from '../providerAdminRest.js';
import { createProviderAdminController, planDeleteTarget } from '../providerAdminController.js';
import { createSettingsController } from '../settingsController.js';
import { createBotManagementController, createBotWizardController } from '../botManagementController.js';
import { loadProviderCatalog } from '../providerCatalog.js';
import { loadGatewayConfigs, saveGatewayConfigs } from '../gateway/gatewayRegistryStore.js';
import { createProjectDirectoryActions } from './projectDirectoryActions.js';
import { createMcpOAuthActions } from './mcpOAuthService.js';
import { createSettingsGatewayController } from './settingsGatewayActions.js';
import { createSettingsRelayController } from './settingsRelayActions.js';
import { createSettingsExtensionsActions } from './settingsExtensionsActions.js';
import { createSettingsProviderActions, type BindingFlightResult } from './settingsProviderActions.js';
import type { GatewayPluginUpdateService } from './gatewayPluginUpdateService.js';
import type { GatewayRelayInstallService } from './gatewayRelayInstallService.js';
import { attachPluginUpdatesToSettingsGateways, bindRelayInstallCloudContext, createGatewayPluginUpdateSettingsActions } from './pluginUpdateSummaryHelper.js';
import type { LearningService } from './learningService.js';
import type { TelemetryService } from './telemetryService.js';
import type { DesktopOnboardingChromeCallbacks } from '../renderCoordinatorTypes.js';
import {
  canRenderSettingsIslandDirectly,
  createAvailableModelsMemo,
  fingerprintSettingsSnapshot,
} from './settingsSnapshotHelper.js';

export interface GatewayConnectionTestResult {
  ok: boolean;
  message?: string;
  latency?: number;
  ticket?: string;
}

export interface SettingsDataDeps {
  readonly openBotChat?: (name: string, gatewayId?: string) => void;
  readonly getState: () => AppState;
  readonly getGatewayClient: () => HermesGatewayClient | null;
  readonly getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  readonly getGatewaySlot?: (gatewayId?: string) => GatewayRuntimeSlot | undefined;
  readonly getGatewayUrlForGateway?: (gatewayId?: string) => string;
  readonly getTicketForGateway?: (gatewayId?: string) => string | null;
  readonly isGatewayConnected?: (gatewayId?: string) => boolean;
  readonly getHealthSummary?: () => GatewayPoolHealthSummary | undefined;
  readonly getGatewayConfigs?: () => GatewayInstanceConfig[];
  readonly saveGatewayConfigs?: (configs: readonly GatewayInstanceConfig[]) => StorageWriteFailure;
  readonly reprobeGateway?: (gatewayId: string) => Promise<boolean>;
  readonly syncConfiguredGateways?: (options?: { configs?: readonly GatewayInstanceConfig[]; connectIds?: readonly string[]; disconnectIds?: readonly string[]; }) => Promise<void>;
  readonly connectGatewayInstance?: (gatewayId: string) => Promise<boolean>;
  readonly disconnectGatewayInstance?: (gatewayId: string) => boolean;
  readonly refreshGatewaySlot?: (gatewayId: string) => Promise<void>;
  readonly getDesktopApi?: () => HermesDesktopBridge | undefined;
  readonly getCurrentTicket: () => string | null;
  readonly getEffectiveUrl: (url: string) => string;
  readonly render: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly describeRpcError: (error: unknown) => string;
  readonly showToast: (message: string, durationMs?: number) => void;
  readonly bootLog: { warn(message: string, meta?: Record<string, unknown>): void };
  readonly fetchModelOptions: (options?: { clearNotice?: boolean }) => Promise<void>;
  readonly fetchProfiles: (options?: { refresh?: boolean }) => Promise<void>;
  readonly testConnection: (url: string, user: string, pass: string) => Promise<GatewayConnectionTestResult>;
  readonly connect: () => Promise<void>;
  readonly disconnect: () => void;
  readonly getFontPreferences: () => FontPreferences;
  readonly setFontPreferences: (prefs: FontPreferences) => void;
  readonly applyFontPreferences: (prefs: FontPreferences) => void;
  readonly getActivityIndicatorVariant: () => ActivityIndicatorVariant;
  readonly setActivityIndicatorVariant: (variant: ActivityIndicatorVariant) => void;
  readonly saveActivityIndicatorVariant: (variant: ActivityIndicatorVariant) => void;
  readonly resolveActivityIndicatorVariant: (variant: string) => ActivityIndicatorVariant;
  readonly resolveSkinId: (theme: string) => SkinId;
  readonly writePresenceLayout: (layout: string) => void;
  readonly onPresenceLayoutChanged: () => void;
  readonly profileAvatarCache: Map<string, string>;
  readonly persistAvatarCache: () => void;
  readonly persistAgentsToCache?: (profiles: AppState['profiles']) => void;
  readonly fetchProjects?: (gatewayId?: string) => Promise<void>;
  readonly createProject?: (params: { name: string; path: string }, gatewayId?: string) => Promise<{ ok: boolean; message?: string }>;
  readonly updateProject?: (projectId: string, patch: { name?: string; path?: string; boardSlug?: string }, gatewayId?: string) => Promise<{ ok: boolean; message?: string }>;
  readonly deleteProject?: (projectId: string, gatewayId?: string) => Promise<{ ok: boolean; message?: string }>;
  readonly onOrgPrefsChange?: (patch: Partial<ConversationOrgPrefs>) => void;
  readonly learningService?: LearningService;
  readonly telemetryService?: TelemetryService;
  readonly pluginUpdateService?: GatewayPluginUpdateService;
  readonly relayInstallService?: GatewayRelayInstallService;
  readonly getPendingGatewayFocus?: () => SettingsSnapshot['pendingGatewayFocus'];
  readonly mountOnboarding?: typeof mountGatewayOnboarding;
  readonly mountSettings?: typeof mountSettingsModal;
}

export interface SettingsDataService {
  scopedProfileName(): string;
  subscriptionProfileName(): string;
  botRoster(): Array<{ profile: string; displayName: string; avatar?: string }>;
  reloadProviderCatalog(): Promise<void>;
  openBotSettings(botId: string, options?: { tab?: BotDetailTab; gatewayId?: string }): void;
  getBotManagementSnapshot(): SettingsSnapshot['botManagement'];
  hasUnsavedBotDrafts(): boolean;
  getSettingsSnapshot(): SettingsSnapshot;
  hydrateRelayAccount(): Promise<void>;
  syncRelayAccount(): Promise<void>;
  ensureSettingsSectionData(section: SettingsSectionId, force?: boolean): void;
  createSettingsActions(): SettingsActions;
  /** 关闭设置中心的唯一出口（含脏稿拦截）；全局快捷键与标题栏都必须走这里。 */
  requestSettingsExit(target?: BotExitTarget): void;
  syncReactSettings(): void;
  syncReactOnboarding(chrome?: DesktopOnboardingChromeCallbacks | null): void;
  getSettingsController(): ReturnType<typeof createSettingsController>;
  getProviderAdminController(): ReturnType<typeof createProviderAdminController>;
  getBotManagementController(): ReturnType<typeof createBotManagementController>;
}

export function createSettingsDataService(deps: SettingsDataDeps): SettingsDataService {
  const profileService = new ProfileService();

  let updateReactSettings: ((nextSnapshot?: SettingsSnapshot) => void) | null = null;
  let lastSettingsSnapshotJson = '';
  const availableModelsMemo = createAvailableModelsMemo();
  const renderSettingsSurface = (): void => {
    const st = deps.getState();
    if (canRenderSettingsIslandDirectly(st.isSettingsOpen, Boolean(st.confirmModal), desktopOnboardingVisible)) {
      syncReactSettings();
      return;
    }
    deps.render();
  };
  let updateReactOnboarding: GatewayOnboardingMountHandle | null = null;
  let mountedOnboardingHost: HTMLElement | null = null;
  let lastOnboardingSnapshotJson = '';
  let onboardingCloudLoaded = false;
  let desktopOnboardingVisible = false;
  let onboardingChrome: DesktopOnboardingChromeCallbacks | undefined;
  let settingsController: ReturnType<typeof createSettingsController> | null = null;
  let providerAdminController: ReturnType<typeof createProviderAdminController> | null = null;
  let botManagementController: ReturnType<typeof createBotManagementController> | null = null;

  /**
   * 宿主级脏检查与待执行离场目标。
   *
   * 【设计意图】草稿池由控制器持有，但"离场前是否确认"属于宿主导航职责：
   *   由 BOT 面板注册一个只读探针，切导航 / 关弹窗 / Esc 统一走 requestSettingsExit，
   *   命中脏稿时把目标挂起，等用户在确认框里选「保留 / 放弃 / 取消」。
   * 【规则】目标只允许一个（后一次离场请求覆盖前一次），确认后必须立即清空，
   *   否则下一次打开设置会凭空弹出上一轮的确认框。
   */
  let botDirtyGuard: (() => boolean) | null = null;
  let pendingBotExit: BotExitTarget | null = null;
  let botTabRequestSeq = 0;
  let requestedBotTab: { tab: BotDetailTab; seq: number } | null = null;

  let providerCatalogGen = 0;
  let providerCatalogInFlight = false;

  const inFlightProviderBindings = new Map<
    string,
    { signature: string; promise: Promise<BindingFlightResult> }
  >();

  const botDraftsByGateway = new Map<string, Record<string, BotDraftState>>();
  const getGatewayConfigsFn = (): GatewayInstanceConfig[] =>
    deps.getGatewayConfigs ? deps.getGatewayConfigs() : loadGatewayConfigs();
  const saveGatewayConfigsFn = (configs: readonly GatewayInstanceConfig[]): StorageWriteFailure =>
    deps.saveGatewayConfigs ? deps.saveGatewayConfigs(configs) : saveGatewayConfigs(configs);

  const gatewayController = createSettingsGatewayController({
    getState: deps.getState,
    getGatewayConfigs: getGatewayConfigsFn,
    saveGatewayConfigs: saveGatewayConfigsFn,
    getGatewaySlot: deps.getGatewaySlot,
    getHealthSummary: deps.getHealthSummary,
    getDesktopApi: deps.getDesktopApi,
    testConnection: deps.testConnection,
    connect: deps.connect,
    disconnect: deps.disconnect,
    syncConfiguredGateways: deps.syncConfiguredGateways,
    connectGatewayInstance: deps.connectGatewayInstance,
    disconnectGatewayInstance: deps.disconnectGatewayInstance,
    render: deps.render,
    t: deps.t,
    bootLog: deps.bootLog,
    showToast: deps.showToast,
    runBusy: (task) => getSettingsController().runBusy(task),
    getRelayInstances: () => relayController.getSnapshot().instances,
    onSyncDirectToCloud: (input) => relayController.upsertDirectToCloud(input),
    onSyncRoutesToCloud: (id, eps, pol) => relayController.syncInstanceRoutesToCloud(id, eps, pol, { reconnect: false }),
    onRenameCloudInstance: (id, name) => relayController.actions.onRelayRenameInstance!(id, name),
  });

  const relayController = createSettingsRelayController({
    getState: deps.getState,
    getDesktopApi: () => deps.getDesktopApi?.(),
    getGatewayConfigs: getGatewayConfigsFn,
    saveGatewayConfigs: saveGatewayConfigsFn,
    syncConfiguredGateways: deps.syncConfiguredGateways,
    connect: deps.connect,
    render: deps.render,
    bootLog: deps.bootLog,
    showToast: deps.showToast,
    t: deps.t,
  });
  bindRelayInstallCloudContext({
    relayInstallService: deps.relayInstallService,
    relayController,
    getGatewayConfigs: getGatewayConfigsFn,
    saveGatewayConfigs: saveGatewayConfigsFn,
  });

  const resolveSelectedGatewayId = (): string => gatewayController.getSelectedGatewayId();
  const resolveGatewayBucketKey = (gatewayId?: string): string => gatewayId || DEFAULT_CACHE_GATEWAY_ID;
  function resolveSettingsClient(): HermesGatewayClient | null {
    const gwId = resolveSelectedGatewayId();
    if (gwId && deps.getClientForGateway) {
      return deps.getClientForGateway(gwId);
    }
    return deps.getGatewayClient();
  }
  function resolveSettingsGatewayUrl(): string {
    const state = deps.getState();
    const gwId = resolveSelectedGatewayId();
    if (gwId) {
      const fromSlot = deps.getGatewayUrlForGateway?.(gwId) || getGatewayConfigsFn().find((c) => c.id === gwId)?.url;
      if (fromSlot) return fromSlot;
    }
    return state.gatewayUrl;
  }
  function resolveSettingsTicket(): string {
    const gwId = resolveSelectedGatewayId();
    if (gwId && deps.getTicketForGateway) {
      return deps.getTicketForGateway(gwId) ?? '';
    }
    return deps.getCurrentTicket() ?? '';
  }
  function isSettingsGatewayConnected(): boolean {
    const state = deps.getState();
    const gwId = resolveSelectedGatewayId();
    if (gwId && deps.isGatewayConnected) {
      return deps.isGatewayConnected(gwId);
    }
    if (gwId && deps.getGatewaySlot?.(gwId)) {
      return Boolean(deps.getGatewaySlot(gwId)?.connected);
    }
    return Boolean(resolveSettingsClient()) && state.gatewayConnected;
  }

  const resolveProfileAvatar = (botId: string): string | undefined =>
    resolveProfileAvatarFromState(
      deps.getState(),
      deps.profileAvatarCache,
      botId,
      resolveSelectedGatewayId() || undefined,
    );

  const scopedProfileName = (): string => {
    const state = deps.getState();
    const roster = botRoster();
    const gwId = resolveSelectedGatewayId();
    const scoped = state.settingsScopedProfile;
    if (scoped && (!gwId || roster.some((b) => b.profile === scoped))) {
      return scoped;
    }
    if (!gwId && state.profileName) {
      return state.profileName;
    }
    if (state.profileName && roster.some((b) => b.profile === state.profileName)) {
      return state.profileName;
    }
    return roster[0]?.profile || gatewayController.getProfileNameForGateway(gwId);
  };

  const botRoster = () => {
    const state = deps.getState();
    const gwId = resolveSelectedGatewayId();
    if (!gwId) {
      return resolveBotRoster(state);
    }
    const scopedProfiles = state.profiles.filter((item) => !item.gatewayId || item.gatewayId === gwId);
    if (scopedProfiles.length > 0) {
      return scopedProfiles.map((profile) => ({
        profile: profile.name,
        displayName: profile.displayName || profile.name,
        avatar: profile.avatar,
      }));
    }
    if (state.settingsProfiles.status === 'ready' && state.settingsProfiles.data.length > 0) {
      return state.settingsProfiles.data.map((row) => ({
        profile: row.name,
        displayName: row.displayName || row.name,
        avatar: row.avatar,
      }));
    }
    const fallbackProfile = gatewayController.getProfileNameForGateway(gwId);
    return [{ profile: fallbackProfile, displayName: fallbackProfile }];
  };
  function subscriptionProfileName(): string {
    return botRoster()[0]?.profile || deps.getState().profileName || 'default';
  }
  function syncLocale(): void {
    const state = deps.getState();
    setLocale(state.lang === 'en' ? 'en-US' : 'zh-CN');
  }
  function getProviderAdminController(): ReturnType<typeof createProviderAdminController> {
    if (providerAdminController) return providerAdminController;
    const desktopApi = deps.getDesktopApi?.();
    const rest = createProviderAdminRest({
      baseUrl: () => deps.getEffectiveUrl(resolveSettingsGatewayUrl()),
      ticket: () => resolveSettingsTicket(),
      proxy: (options) => {
        if (!desktopApi?.httpProxy) throw new Error('Desktop REST proxy is unavailable');
        return desktopApi.httpProxy(options);
      },
    });
    providerAdminController = createProviderAdminController({
      rest,
      render: () => renderSettingsSurface(),
      describeError: (error) => deps.describeRpcError(error),
      getEndpoints: () => deps.getState().settingsCustomEndpoints,
      setEndpoints: (value) => { deps.getState().settingsCustomEndpoints = value; },
      getOauth: () => deps.getState().settingsSubscriptionCatalog,
      setOauth: (value) => { deps.getState().settingsSubscriptionCatalog = value; },
      setBusy: (busy) => { deps.getState().settingsProviderAdminBusy = busy; },
      notify: (message) => deps.showToast(message),
      warn: (message, meta) => deps.bootLog.warn(message, typeof meta === 'object' && meta ? meta as Record<string, unknown> : undefined),
      onCatalogChanged: () => { void deps.fetchModelOptions({ clearNotice: false }); },
    });
    return providerAdminController;
  }

  async function reloadProviderCatalog(): Promise<void> {
    const state = deps.getState();
    const requestGwId = resolveSelectedGatewayId();
    const agents = botRoster();
    const gen = ++providerCatalogGen;
    providerCatalogInFlight = true;
    try {
      if (state.settingsProviderViews.status !== 'ready') {
        state.settingsProviderViews = { status: 'loading' };
        renderSettingsSurface();
      }
      const desktopApi = deps.getDesktopApi?.();
      const rest = createProviderAdminRest({
        baseUrl: () => deps.getEffectiveUrl(resolveSettingsGatewayUrl()),
        ticket: () => resolveSettingsTicket(),
        proxy: (options) => {
          if (!desktopApi?.httpProxy) throw new Error('Desktop REST proxy is unavailable');
          return desktopApi.httpProxy(options);
        },
      });
      const gatewayClient = resolveSettingsClient();
      const result = await loadProviderCatalog({
        agents,
        rest,
        rpc: {
          call: <T,>(method: string, params?: Record<string, unknown>) => {
            if (!gatewayClient) return Promise.reject(new Error(deps.t('settings.notConnected'))) as Promise<T>;
            return gatewayClient.call<T>(method, params);
          },
        },
        describeError: (error) => deps.describeRpcError(error),
      });
      if (gen !== providerCatalogGen || requestGwId !== resolveSelectedGatewayId()) return;
      state.settingsProviderViews = { status: 'ready', data: result.views };
      state.settingsProviderFailures = result.failed;
      state.settingsCustomEndpoints = { status: 'ready', data: result.endpoints.map((entry) => entry.row) };
      state.settingsEndpointProfiles = Object.fromEntries(
        result.endpoints.map((entry) => [normalizeEndpointId(entry.row.id), [...entry.profiles]]),
      );
      state.settingsEndpointFailures = result.endpointFailures;
      state.settingsSubscriptionCatalog = result.subscriptionsOk
        ? { status: 'ready', data: result.subscriptions }
        : { status: 'error', message: result.subscriptionsError || deps.t('settings.loadFailed') };
    } catch (error) {
      if (gen !== providerCatalogGen || requestGwId !== resolveSelectedGatewayId()) return;
      state.settingsProviderViews = { status: 'error', message: deps.describeRpcError(error) };
      state.settingsProviderFailures = [];
      state.settingsCustomEndpoints = { status: 'error', message: deps.describeRpcError(error) };
      state.settingsEndpointProfiles = {};
      state.settingsEndpointFailures = [];
      state.settingsSubscriptionCatalog = { status: 'error', message: deps.describeRpcError(error) };
    } finally {
      if (gen === providerCatalogGen) providerCatalogInFlight = false;
    }
    renderSettingsSurface();
  }
  function getSettingsController(): ReturnType<typeof createSettingsController> {
    if (settingsController) return settingsController;
    const state = deps.getState();
    settingsController = createSettingsController({
      isConnected: () => isSettingsGatewayConnected(),
      profileName: () => gatewayController.getProfileNameForGateway(resolveSelectedGatewayId()),
      call: <T,>(method: string, params?: Record<string, unknown>) => {
        const client = resolveSettingsClient();
        if (!client) return Promise.reject(new Error(deps.t('settings.loadFailed'))) as Promise<T>;
        return client.call<T>(method, params);
      },
      render: () => renderSettingsSurface(),
      translate: (key) => deps.t(key),
      describeError: (error) => deps.describeRpcError(error),
      getProfiles: () => state.settingsProfiles,
      setProfiles: (value) => { state.settingsProfiles = value; },
      getMcp: () => state.settingsMcp,
      setMcp: (value) => { state.settingsMcp = value; },
      getSkills: () => state.settingsSkills,
      setSkills: (value) => { state.settingsSkills = value; },
      setBusy: (busy) => { state.settingsBusy = busy; },
      onCatalogChanged: () => { void deps.fetchModelOptions({ clearNotice: false }); },
      notify: (message) => deps.showToast(message),
      warn: (message, meta) => deps.bootLog.warn(message, typeof meta === 'object' && meta ? meta as Record<string, unknown> : undefined),
    });
    return settingsController;
  }
  function getBotManagementController(): ReturnType<typeof createBotManagementController> {
    if (botManagementController) return botManagementController;
    const state = deps.getState();

    botManagementController = createBotManagementController({
      isConnected: () => isSettingsGatewayConnected(),
      loadProfiles: () => getSettingsController().loadProfiles(),
      getProfiles: () => state.settingsProfiles,
      getState: () => ({
        status: state.botManagementStatus,
        activeBotId: state.botManagementActiveBotId,
        activeDetail: state.botManagementDetail,
        drafts: state.botDrafts,
        errorBanner: state.botManagementError,
        confirmPending: state.botManagementConfirm,
        isBusy: state.botManagementBusy,
      }),
      setState: (patch) => {
        if (patch.status !== undefined) state.botManagementStatus = patch.status;
        if (patch.activeBotId !== undefined) state.botManagementActiveBotId = patch.activeBotId;
        if ('activeDetail' in patch) state.botManagementDetail = patch.activeDetail;
        if (patch.drafts !== undefined) {
          state.botDrafts = patch.drafts;
          botDraftsByGateway.set(resolveGatewayBucketKey(resolveSelectedGatewayId()), patch.drafts);
        }
        if ('errorBanner' in patch) state.botManagementError = patch.errorBanner;
        if ('confirmPending' in patch) state.botManagementConfirm = patch.confirmPending;
        if (patch.isBusy !== undefined) state.botManagementBusy = patch.isBusy;
      },
      describeBot: (botId, hint) => {
        const client = resolveSettingsClient();
        if (!client) return Promise.reject(new Error(deps.t('settings.notConnected')));
        const resolvedAvatar = resolveProfileAvatar(botId) || hint.avatar;
        return profileService.describeBot(
          botId,
          client,
          resolvedAvatar ? { ...hint, avatar: resolvedAvatar } : hint,
        );
      },
      fetchSkillInventory: async (botId) => {
        const client = resolveSettingsClient();
        if (!client) return null;
        try {
          const result = await client.request<{ skills?: Record<string, string[]> | null }>(
            'skills.manage',
            { profile: botId, action: 'list' },
          );
          const groups = result?.skills;
          if (!groups || typeof groups !== 'object') return null;
          const names: string[] = [];
          for (const value of Object.values(groups)) {
            if (!Array.isArray(value)) continue;
            for (const name of value) if (typeof name === 'string' && name) names.push(name);
          }
          return names;
        // gate-degrade: 技能目录读取失败只影响非权威清单的补全展示，界面会显示"清单读取不完整"；不阻塞 BOT 详情，也不伪装成空目录。
        } catch {
          return null;
        }
      },
      fetchSkillDescriptions: async (botId) => {
        const client = resolveSettingsClient();
        if (!client) return null;
        try {
          const result = await client.request<CompleteSlashResult>('complete.slash', {
            text: '/',
            profile: botId,
          });
          if (!Array.isArray(result?.items)) return null;
          const map: Record<string, string> = {};
          let count = 0;
          for (const item of result.items) {
            if (item?.kind !== 'skill' || typeof item.text !== 'string' || typeof item.meta !== 'string') continue;
            const key = item.text.replace(/^\/+/, '').trim();
            const desc = item.meta.trim();
            if (!key || !desc) continue;
            map[key] = desc;
            count += 1;
          }
          return count > 0 ? map : null;
        // gate-degrade: 技能简介补全失败只影响副标题展示，不阻塞技能开关清单与启用态管理。
        } catch {
          return null;
        }
      },
      fetchMcpStatus: async (botId) => {
        const client = resolveSettingsClient();
        if (!client) return null;
        try {
          const result = await client.request<{
            servers?: Array<{ name?: string; connected?: boolean; transport?: string; tools?: number }>;
          }>('mcp.servers.status', { profile: botId });
          if (!Array.isArray(result?.servers)) return null;
          return result.servers
            .filter((row) => typeof row?.name === 'string' && row.name)
            .map((row) => ({
              name: row.name as string,
              connected: row.connected === true,
              transport: typeof row.transport === 'string' ? row.transport : undefined,
              toolCount: typeof row.tools === 'number' ? row.tools : undefined,
            }));
        // gate-degrade: 探活失败等价于"状态未知"（online 保持 undefined），界面不得画红灯；已有清单照常展示。
        } catch {
          return null;
        }
      },
      configureBot: (params: ProfilesConfigureParams) => {
        const client = resolveSettingsClient();
        if (!client) return Promise.reject(new Error(deps.t('settings.notConnected')));
        return profileService.configureBot(params, client);
      },
      setAsset: (botId, dataUrl, clear) => {
        const client = resolveSettingsClient();
        if (!client) return Promise.reject(new Error(deps.t('settings.notConnected')));
        return profileService.setAsset(botId, 'avatar', dataUrl, client, { clear });
      },
      render: () => renderSettingsSurface(),
      translate: (key) => deps.t(key),
      describeError: (error) => deps.describeRpcError(error),
      notify: (message) => deps.showToast(message),
      onProfilesChanged: () => {
        void deps.fetchProfiles();
        void reloadProviderCatalog();
      },
      onAvatarChanged: (botId, dataUrl) => {
        const selectedGw = resolveSelectedGatewayId() || undefined;
        const syncCacheKey = (rawKey?: string): void => {
          if (!rawKey) return;
          const normalized = rawKey.toLowerCase();
          const scopedKey = selectedGw ? `${selectedGw}:${normalized}` : normalized;
          if (dataUrl) {
            deps.profileAvatarCache.set(scopedKey, dataUrl);
            if (!selectedGw) deps.profileAvatarCache.set(normalized, dataUrl);
          } else {
            deps.profileAvatarCache.delete(scopedKey);
            if (!selectedGw) deps.profileAvatarCache.delete(normalized);
          }
        };

        syncCacheKey(botId);
        const profile = state.profiles.find(
          (item) => (!selectedGw || !item.gatewayId || item.gatewayId === selectedGw) && item.name === botId,
        );
        if (profile) {
          profile.avatar = dataUrl;
          profile.hasAvatar = Boolean(dataUrl);
          syncCacheKey(profile.displayName);
        }
        const settingsRow =
          state.settingsProfiles.status === 'ready'
            ? state.settingsProfiles.data.find((row) => row.name === botId)
            : undefined;
        syncCacheKey(settingsRow?.displayName);
        if (state.botManagementDetail?.id === botId) {
          syncCacheKey(state.botManagementDetail.displayName);
          state.botManagementDetail = { ...state.botManagementDetail, avatar: dataUrl };
        }
        if (state.settingsProfiles.status === 'ready') {
          state.settingsProfiles = {
            status: 'ready',
            data: state.settingsProfiles.data.map((row) =>
              row.name === botId ? { ...row, avatar: dataUrl, hasAvatar: Boolean(dataUrl) } : row,
            ),
          };
        }
        for (const session of state.sessions) {
          if ((!selectedGw || !session.gatewayId || session.gatewayId === selectedGw) && session.botName === botId) {
            session.botAvatar = dataUrl;
          }
        }
        deps.persistAvatarCache();
        deps.persistAgentsToCache?.(state.profiles);
      },
      schedule: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    });
    return botManagementController;
  }

  const botWizardController = createBotWizardController({
    isConnected: () => isSettingsGatewayConnected(),
    getDefaultCloneFrom: () =>
      deps.getState().botManagementActiveBotId || botRoster()[0]?.profile || 'default',
    getExistingBotIds: () => botRoster().map((p) => p.profile),
    createProfile: (params) => {
      const client = resolveSettingsClient();
      if (!client) throw new Error(deps.t('settings.notConnected'));
      return profileService.createProfile(params, client);
    },
    configureDisplayName: async (botId, displayName) => {
      const client = resolveSettingsClient();
      return client ? profileService.configureProfile(botId, { displayName }, client) : false;
    },
    onCreated: async (botId) => {
      const gwId = resolveSelectedGatewayId();
      if (gwId && deps.refreshGatewaySlot) {
        await deps.refreshGatewaySlot(gwId);
      } else {
        await deps.fetchProfiles({ refresh: true });
      }
      await getBotManagementController().loadRoster(true);
      getBotManagementController().selectBot(botId, { immediate: true });
    },
    render: renderSettingsSurface,
    notify: (msg) => deps.showToast(msg),
    translate: (key) => deps.t(key),
    describeError: deps.describeRpcError,
  });

  const loadedGatewayBySection = new Map<string, string>();
  function applySettingsGatewaySwitch(nextGatewayId: string, botId = ''): void {
    loadedGatewayBySection.clear();
    const state = deps.getState();
    const prevKey = resolveGatewayBucketKey(state.settingsGatewayId);
    if (Object.keys(state.botDrafts).length > 0) {
      botDraftsByGateway.set(prevKey, state.botDrafts);
    } else {
      botDraftsByGateway.delete(prevKey);
    }
    state.settingsGatewayId = nextGatewayId;
    const nextKey = resolveGatewayBucketKey(nextGatewayId);
    state.botDrafts = botDraftsByGateway.get(nextKey) ?? {};
    providerCatalogGen += 1;
    providerCatalogInFlight = false;
    state.settingsScopedProfile = '';
    state.settingsProjects = { status: 'idle' };
    state.settingsProfiles = { status: 'idle' };
    state.settingsProviderViews = { status: 'idle' };
    state.settingsProviderFailures = [];
    state.settingsCustomEndpoints = { status: 'idle' };
    state.settingsEndpointProfiles = {};
    state.settingsEndpointFailures = [];
    state.settingsSubscriptionCatalog = { status: 'idle' };
    state.settingsMcp = { status: 'idle' };
    state.settingsSkills = { status: 'idle' };
    state.botManagementStatus = { status: 'uninitialized' };
    state.botManagementActiveBotId = '';
    state.botManagementDetail = undefined;
    state.botManagementError = undefined;
    state.botManagementConfirm = undefined;
    state.learningState = { status: 'idle' };
    state.learningDetail = { status: 'idle' };
    lastSettingsSnapshotJson = '';
    ensureSettingsSectionData(botId ? 'agents' : state.settingsSection, true, botId);
  }
  function requestSettingsExit(target: BotExitTarget = { kind: 'close' }): void {
    const state = deps.getState();
    if (state.botManagementBusy || botWizardController.getState().busy) return;
    if (state.isSettingsOpen && state.settingsSection === 'agents' && hasUnsavedBotDrafts()) {
      pendingBotExit = target;
      renderSettingsSurface();
      return;
    }
    performSettingsExit(target);
  }
  function hasUnsavedBotDrafts(): boolean {
    const state = deps.getState();
    if (botDirtyGuard?.() === true || Object.keys(state.botDrafts).length > 0) return true;
    for (const drafts of botDraftsByGateway.values()) {
      if (Object.keys(drafts).length > 0) return true;
    }
    return false;
  }
  function performSettingsExit(target: BotExitTarget): void {
    const state = deps.getState();
    pendingBotExit = null;
    if (target.kind !== 'gateway' && botWizardController.getState().open) botWizardController.close();
    if (target.kind === 'close') {
      state.isSettingsOpen = false;
      requestedBotTab = null;
      if (target.chat) deps.openBotChat?.(target.chat.botId, target.chat.gatewayId);
      deps.render();
      return;
    }
    if (target.kind === 'gateway') {
      applySettingsGatewaySwitch(target.gatewayId, target.botId);
    } else {
      state.settingsSection = target.section;
      ensureSettingsSectionData(target.section);
    }
    renderSettingsSurface();
  }
  function openBotSettings(botId: string, options?: { tab?: BotDetailTab; gatewayId?: string }): void {
    const state = deps.getState();
    if (state.botManagementBusy || botWizardController.getState().busy) return;
    pendingBotExit = null;
    state.isSettingsOpen = true;
    state.settingsSection = 'agents';
    if (options?.gatewayId && options.gatewayId !== resolveSelectedGatewayId()) {
      applySettingsGatewaySwitch(options.gatewayId);
    }
    state.botManagementActiveBotId = botId;
    if (options?.tab) {
      botTabRequestSeq += 1;
      requestedBotTab = { tab: options.tab, seq: botTabRequestSeq };
    } else {
      requestedBotTab = null;
    }
    const status = state.botManagementStatus.status;
    ensureSettingsSectionData('agents');
    if (status !== 'uninitialized' && status !== 'fetching_list') {
      getBotManagementController().selectBot(botId, { immediate: true });
    }
    if (options?.tab === 'constellation') {
      const targetGw = resolveSelectedGatewayId();
      void deps.learningService?.loadLearningGraph({
        profile: botId || state.profileName || 'default',
        ...(targetGw ? { gatewayId: targetGw } : {}),
        force: false,
      });
    }
    deps.render();
  }
  function getBotManagementSnapshot(): SettingsSnapshot['botManagement'] {
    const state = deps.getState();
    const roster: SettingsSnapshot['botManagement']['roster'] =
      state.settingsProfiles.status === 'ready'
        ? projectBotRoster(
            state.settingsProfiles.data.map((row) => ({
              name: row.name,
              displayName: row.displayName,
              model: row.model || state.profiles.find((item) => item.name === row.name && (!item.gatewayId || item.gatewayId === resolveSelectedGatewayId()))?.model || '',
              avatar: resolveProfileAvatar(row.name),
              isDefault: row.isDefault,
            })),
            state.botDrafts,
          )
        : [];

    const availableModels = availableModelsMemo(state.settingsProviderViews);

    const detailAvatar = state.botManagementDetail
      ? resolveProfileAvatar(state.botManagementDetail.id) || state.botManagementDetail.avatar
      : undefined;

    return {
      status: state.botManagementStatus,
      roster,
      activeBotId: state.botManagementActiveBotId,
      activeDetail: state.botManagementDetail
        ? { ...state.botManagementDetail, avatar: detailAvatar }
        : undefined,
      availableModels,
      activeDraft: state.botManagementActiveBotId
        ? state.botDrafts[state.botManagementActiveBotId]
        : undefined,
      wizard: botWizardController.getState(),
      exitPrompt: pendingBotExit ? { target: pendingBotExit } : null,
      errorBanner: state.botManagementError,
      confirmPending: state.botManagementConfirm,
      highlightBotId: undefined,
      isBusy: state.botManagementBusy,
      requestedTab: requestedBotTab,
    };
  }
  function getSettingsSnapshot(): SettingsSnapshot {
    const state = deps.getState();
    if (!state.isSettingsOpen) pendingBotExit = null;
    const rawGateways = gatewayController.getItems();
    const gateways = attachPluginUpdatesToSettingsGateways(rawGateways, deps.pluginUpdateService?.getStatesMap(), deps.relayInstallService);
    const selectedGatewayId = resolveSelectedGatewayId();
    const selectedGw = gateways.find((gw) => gw.id === selectedGatewayId) ?? gateways[0];
    const pluginUpdateSummary = deps.pluginUpdateService?.getSummary();
    const pendingGatewayFocus = deps.getPendingGatewayFocus?.() ?? null;
    const gatewayView = selectedGw
      ? {
          url: selectedGw.url,
          username: selectedGw.username || '',
          hasStoredPassword: Boolean(selectedGw.hasStoredPassword || (gateways.length === 1 && state.password)),
          profileName: selectedGw.profileName || botRoster()[0]?.profile || state.profileName,
          status: (
            selectedGw.status === 'connected'
              ? 'connected'
              : selectedGw.status === 'connecting'
                ? 'connecting'
                : selectedGw.status === 'auth_error'
                  ? 'auth_error'
                  : 'disconnected'
          ) as 'connected' | 'connecting' | 'disconnected' | 'auth_error',
          latencyMs: selectedGw.latencyMs ?? 0,
          test: state.testStatus,
        }
      : {
          url: state.gatewayUrl,
          username: state.username,
          hasStoredPassword: Boolean(state.password),
          profileName: state.profileName,
          status: (
            state.gatewayConnected
              ? 'connected'
              : state.gatewayConnecting
                ? 'connecting'
                : state.connectionAuthError
                  ? 'auth_error'
                  : 'disconnected'
          ) as 'connected' | 'connecting' | 'disconnected' | 'auth_error',
          latencyMs: state.gatewayLatencyMs,
          test: state.testStatus,
        };
    return {
      isOpen: state.isSettingsOpen,
      section: state.settingsSection,
      ...(gateways.length > 0 ? { gateways } : {}),
      ...(selectedGatewayId ? { selectedGatewayId } : {}),
      theme: state.theme,
      locale: state.lang === 'en' ? 'en' : 'zh',
      fontPrefs: deps.getFontPreferences(),
      activityVariant: deps.getActivityIndicatorVariant(),
      conversationWidth: state.conversationWidth,
      orgPrefs: state.orgPrefs,
      projects: state.settingsProjects,
      profiles: state.settingsProfiles,
      botDirectory: state.profiles.flatMap((p) => {
        if (!p.gatewayId) return [];
        const drafts = p.gatewayId === selectedGatewayId ? state.botDrafts : botDraftsByGateway.get(resolveGatewayBucketKey(p.gatewayId));
        return [{ gatewayId: p.gatewayId, id: p.name, displayName: p.displayName || p.name, description: p.description || '', model: p.model || '', avatar: p.avatar, isDefault: Boolean(p.isDefault || p.name === 'default'), hasDraft: Boolean(drafts?.[p.name]) }];
      }),
      bots: botRoster(),
      botManagement: getBotManagementSnapshot(),
      learningState: state.learningState,
      learningDetail: state.learningDetail,
      scopedProfile: scopedProfileName(),
      providerViews: state.settingsProviderViews,
      providerFailures: state.settingsProviderFailures,
      subscriptionCatalog: state.settingsSubscriptionCatalog,
      customEndpoints: state.settingsCustomEndpoints,
      endpointProfiles: state.settingsEndpointProfiles,
      endpointFailures: state.settingsEndpointFailures,
      providerAdminBusy: state.settingsProviderAdminBusy,
      mcp: state.settingsMcp,
      skills: state.settingsSkills,
      gateway: gatewayView,
      relayAccount: relayController.getSnapshot(),
      appVersion: state.appVersion,
      appUpdate: state.appUpdate,
      ...(pluginUpdateSummary ? { pluginUpdateSummary } : {}),
      ...(pendingGatewayFocus ? { pendingGatewayFocus } : {}),
      platform: state.platform,
      busy: state.settingsBusy,
      presenceLayout: state.presenceLayout,
      followUpMode: state.followUpMode,
      ...(deps.telemetryService ? { telemetry: deps.telemetryService.getSnapshot() } : {}),
    };
  }
  function ensureSettingsSectionData(section: SettingsSectionId, force = false, botId = ''): void {
    if (section === 'gateway' || section === 'cloud') {
      void relayController.ensureLoaded(force);
      // 插件检查遵循 30min TTL；前台恢复/切网关不透传 force，主动重检走 onCheckGatewayPluginUpdate
      void deps.pluginUpdateService?.checkAllConnected();
      return;
    }
    const state = deps.getState();
    const gwId = resolveSelectedGatewayId() || undefined;
    const gwKey = gwId ?? '';
    const hasGateways = getGatewayConfigsFn().length > 0;
    const gatewayChanged = hasGateways && loadedGatewayBySection.get(section) !== gwKey;
    const effectiveForce = force || gatewayChanged;
    if (hasGateways && isSettingsGatewayConnected()) {
      loadedGatewayBySection.set(section, gwKey);
    }
    if (section === 'projects') {
      if (gatewayChanged) state.settingsProjects = { status: 'idle' };
      if (effectiveForce || state.settingsProjects.status === 'idle') void deps.fetchProjects?.(gwId);
      return;
    }
    if (section === 'agents') {
      if (gatewayChanged) {
        state.botManagementStatus = { status: 'uninitialized' };
        state.botManagementActiveBotId = botId;
        state.botManagementDetail = undefined;
      }
      getBotManagementController().ensureLoaded(effectiveForce);
      if (effectiveForce || state.settingsProviderViews.status === 'idle') void reloadProviderCatalog();
      return;
    }
    getSettingsController().ensureSection(section, effectiveForce);
    if (section !== 'providers') return;
    if (effectiveForce || state.profiles.length === 0 || (hasGateways && state.settingsProfiles.status !== 'ready')) {
      void getSettingsController().loadProfiles();
    }
    if (effectiveForce || (!providerCatalogInFlight && state.settingsProviderViews.status !== 'loading')) {
      void reloadProviderCatalog();
    }
  }
  function createSettingsActions(): SettingsActions {
    const state = deps.getState();
    return {
      onClose: () => {
        requestSettingsExit({ kind: 'close' });
      },
      onSelectSection: (section) => {
        if (deps.getState().settingsSection === section) return;
        requestSettingsExit({ kind: 'section', section });
      },
      onSelectSettingsGateway: (gatewayId) => {
        if (gatewayId === resolveSelectedGatewayId()) return;
        requestSettingsExit({ kind: 'gateway', gatewayId });
      },
      onThemeChange: (theme) => {
        state.theme = deps.resolveSkinId(theme);
        // 主题已在内存生效：写盘失败只影响下次启动的记忆，必须继续 render（P-032）。
        const primary = safeSetItem('hermes_flux_theme', state.theme);
        const legacy = safeSetItem('hermes_aura_theme', state.theme);
        reportStorageFailure(deps, 'theme', primary.ok ? legacy : primary);
        deps.render();
      },
      onPresenceLayoutChange: (layout) => {
        state.presenceLayout = layout === 'stage' ? 'stage' : 'dock';
        deps.writePresenceLayout(state.presenceLayout);
        deps.onPresenceLayoutChanged();
        deps.render();
      },
      onFollowUpModeChange: (mode) => {
        const nextMode = resolveFollowUpMode(mode);
        state.followUpMode = nextMode;
        saveFollowUpMode(nextMode);
        deps.render();
      },
      onLocaleChange: (locale) => {
        state.lang = locale === 'en' ? 'en' : 'zh';
        // 语言已在内存生效：写盘失败只影响下次启动的记忆，必须继续 syncLocale + render（P-032）。
        reportStorageFailure(deps, 'locale', safeSetItem('hermes_flux_lang', state.lang));
        syncLocale();
        deps.render();
      },
      onFontPrefsChange: (prefs) => {
        deps.setFontPreferences(prefs);
        saveFontPreferences(prefs);
        deps.applyFontPreferences(prefs);
        deps.render();
      },
      onActivityVariantChange: (variant) => {
        const activityIndicatorVariant = deps.resolveActivityIndicatorVariant(variant);
        deps.saveActivityIndicatorVariant(activityIndicatorVariant);
        deps.setActivityIndicatorVariant(activityIndicatorVariant);
        deps.render();
      },
      onConversationWidthChange: (width) => {
        const nextWidth = resolveConversationWidthMode(width);
        state.conversationWidth = nextWidth;
        saveConversationWidthMode(nextWidth);
        applyConversationWidthMode(nextWidth);
        deps.render();
      },
      onConversationOrgPrefsChange: (patch) => deps.onOrgPrefsChange?.(patch),
      onRefreshProjects: () => deps.fetchProjects?.(resolveSelectedGatewayId() || undefined),
      onCreateProject: deps.createProject ? (p) => deps.createProject!(p, resolveSelectedGatewayId() || undefined) : undefined,
      onUpdateProject: deps.updateProject ? (id, patch) => deps.updateProject!(id, patch, resolveSelectedGatewayId() || undefined) : undefined,
      onDeleteProject: deps.deleteProject ? (id) => deps.deleteProject!(id, resolveSelectedGatewayId() || undefined) : undefined,
      ...createProjectDirectoryActions({
        getState: deps.getState,
        getGatewayClient: resolveSettingsClient,
        getGatewayUrl: resolveSettingsGatewayUrl,
        isGatewayConnected: isSettingsGatewayConnected,
        getDesktopApi: deps.getDesktopApi,
        getEffectiveUrl: deps.getEffectiveUrl,
      }),
      onRefreshProfiles: () => { void getBotManagementController().loadRoster(true); },
      onScopeProfileChange: (profile) => {
        state.settingsScopedProfile = profile;
        renderSettingsSurface();
      },
      onReloadProviders: () => {
        void reloadProviderCatalog();
      },
      onProbeEndpoint: (draft) => getProviderAdminController().probe(draft),
      ...createSettingsProviderActions({
        getState: deps.getState,
        getProviderAdminController,
        inFlightProviderBindings,
        scopedProfileName,
        botRoster,
        reloadProviderCatalog,
        fetchProfiles: deps.fetchProfiles,
        showToast: deps.showToast,
        t: deps.t,
      }),
      onLogoutProvider: (providerId) =>
        new Promise((resolve) => {
          const controller = getProviderAdminController();
          const profileAtOpen = subscriptionProfileName();
          const target = planDeleteTarget(
            profileAtOpen,
            botRoster().find((bot) => bot.profile === profileAtOpen)?.displayName ?? profileAtOpen,
          );
          const view = state.settingsProviderViews.status === 'ready'
            ? state.settingsProviderViews.data.find((item) => item.id === providerId)
            : undefined;
          const nonDisconnectable = view?.disconnectable === false || Boolean(view?.manualHint);
          if (nonDisconnectable) {
            const cmd = view?.disconnectCommand || view?.manualHint;
            const message = view?.disconnectCommand
              ? deps.t('settings.logoutManual', { command: view.disconnectCommand })
              : view?.disconnectHint
                ? view.disconnectHint
                : cmd
                  ? deps.t('settings.logoutManual', { command: cmd })
                  : deps.t('settings.logoutNotDisconnectable');
            state.confirmModal = {
              title: deps.t('settings.logoutConfirmTitle'),
              message,
              confirmLabel: deps.t('settings.close'),
              cancelLabel: deps.t('settings.cancel'),
              isDanger: false,
              onConfirm: async () => resolve({ ok: false, cancelled: true }),
              onCancel: () => resolve({ ok: false, cancelled: true }),
            };
            deps.render();
            return;
          }
          const targetProfiles = view?.logoutProfiles && view.logoutProfiles.length > 0
            ? view.logoutProfiles
            : [target.profile];
          const targetLabel = targetProfiles
            .map((prof) => botRoster().find((bot) => bot.profile === prof)?.displayName ?? prof)
            .join('、');
          state.confirmModal = {
            title: deps.t('settings.logoutConfirmTitle'),
            message: deps.t('settings.logoutConfirmMessage', { bot: targetLabel || target.displayName, name: view?.name || providerId }),
            confirmLabel: deps.t('settings.providerLogout'),
            cancelLabel: deps.t('settings.cancel'),
            isDanger: true,
            onConfirm: async () => {
              const result = targetProfiles.length === 1
                ? await controller.logoutOauth(targetProfiles[0], providerId)
                : await controller.logoutOauthProfiles(targetProfiles, providerId);
              if (result.ok) {
                deps.showToast(deps.t('settings.logoutDone', { name: view?.name || providerId }));
                await reloadProviderCatalog();
              } else if (result.message) {
                deps.showToast(result.message);
              }
              resolve(result);
            },
            onCancel: () => resolve({ ok: false, cancelled: true }),
          };
          deps.render();
        }),
      onStartLogin: (providerId) => getProviderAdminController().startLogin(subscriptionProfileName(), providerId),
      onPollLogin: (providerId, sessionId) =>
        getProviderAdminController().pollLogin(subscriptionProfileName(), providerId, sessionId),
      onSubmitLoginCallback: (providerId, sessionId, code) =>
        getProviderAdminController().submitLoginCallback(subscriptionProfileName(), providerId, sessionId, code),
      onCancelLogin: (sessionId) => getProviderAdminController().cancelLogin(subscriptionProfileName(), sessionId),
      onCopy: async (text) => {
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard) {
            await navigator.clipboard.writeText(text);
            return true;
          }
          return false;
        } catch (error) {
          deps.bootLog.warn('clipboard write failed', { error: deps.describeRpcError(error) });
          return false;
        }
      },
      onDeleteEndpoint: (id) =>
        new Promise((resolve) => {
          const controller = getProviderAdminController();
          const targetId = normalizeEndpointId(id);
          const view = state.settingsProviderViews.status === 'ready'
            ? state.settingsProviderViews.data.find((item) => normalizeEndpointId(item.id) === targetId)
            : undefined;
          if (!view) {
            deps.showToast(deps.t('settings.providerDeleteUnknown'));
            resolve({ ok: false, message: deps.t('settings.providerDeleteUnknown') });
            return;
          }

          if (state.settingsEndpointFailures.length > 0) {
            const names = state.settingsEndpointFailures.map((item) => item.displayName).join('、');
            deps.showToast(deps.t('settings.providerDeleteScopeIncomplete', { agents: names }));
            resolve({ ok: false, message: deps.t('settings.providerDeleteScopeIncomplete', { agents: names }) });
            return;
          }

          const plan = planProviderRemoval(view, state.settingsEndpointProfiles[targetId] ?? []);

          if (plan.kind === 'blocked-in-use') {
            const names = plan.agents
              .map((agent) => (agent.model ? `${agent.displayName}（${agent.model}）` : agent.displayName))
              .join('、');
            state.confirmModal = {
              title: deps.t('settings.providerDeleteBlockedTitle'),
              message: deps.t('settings.providerDeleteBlocked', { name: view.name, agents: names }),
              confirmLabel: deps.t('settings.close'),
              cancelLabel: deps.t('settings.cancel'),
              isDanger: false,
              onConfirm: async () => resolve({ ok: false, message: deps.t('settings.providerDeleteBlockedShort') }),
              onCancel: () => resolve({ ok: false, cancelled: true }),
            };
            deps.render();
            return;
          }

          if (plan.kind === 'empty') {
            deps.showToast(deps.t('settings.providerDeleteInconsistent'));
            resolve({ ok: false, message: deps.t('settings.providerDeleteInconsistent') });
            return;
          }

          const names = plan.profiles.map(
            (profile) => botRoster().find((bot) => bot.profile === profile)?.displayName || profile,
          );
          state.confirmModal = {
            title: deps.t('settings.providerDelete'),
            message: deps.t('settings.providerDeleteConfirm', { name: view.name, agents: names.join('、') }),
            confirmLabel: deps.t('settings.providerDelete'),
            cancelLabel: deps.t('settings.cancel'),
            isDanger: true,
            onConfirm: async () => {
              const result = await controller.remove(plan.profiles, view.id);
              if (result.ok) {
                deps.showToast(deps.t('settings.providerDeleted', { name: view.name }));
                void reloadProviderCatalog();
                resolve(result);
                return;
              }
              const detail = result.failed
                .map((item) => `${item.displayName}：${item.message || ''}`)
                .join('；');
              const message = result.failed.length > 0
                ? deps.t('settings.providerDeletePartial', { detail })
                : result.message || deps.t('settings.providerToggleFailed');
              void reloadProviderCatalog();
              resolve({ ok: false, message });
            },
            onCancel: () => resolve({ ok: false, cancelled: true }),
          };
          deps.render();
        }),
      onToggleProviderAgent: async (providerId, profile, nextChecked, apiKey) => {
        const controller = getProviderAdminController();
        const targetId = normalizeEndpointId(providerId);
        const view = state.settingsProviderViews.status === 'ready'
          ? state.settingsProviderViews.data.find((item) => normalizeEndpointId(item.id) === targetId)
          : undefined;
        if (!view) return { ok: false, message: deps.t('settings.providerDeleteUnknown') };

        const botDisplayName = botRoster().find((item) => item.profile === profile)?.displayName || profile;
        const plan = planBindingToggle(view, profile, nextChecked);
        switch (plan.kind) {
          case 'noop':
            return { ok: true };
          case 'unknown-profile':
            return { ok: false, message: deps.t('settings.providerToggleUnknownProfile', { profile: botDisplayName }) };
          case 'blocked-active':
            return { ok: false, message: deps.t('settings.providerToggleBlockedActive', { profile: botDisplayName }) };
          case 'blocked-error':
            return {
              ok: false,
              message: plan.message || deps.t('settings.providerToggleBlockedError', { profile: botDisplayName }),
            };
          case 'login-required':
            return { ok: false, message: deps.t('settings.providerToggleLoginRequired', { profile: botDisplayName }) };
          default:
            break;
        }

        const flightKey = `${targetId}\u0000${profile}`;
        const signature = plan.kind;
        const existing = inFlightProviderBindings.get(flightKey);
        if (existing) {
          if (existing.signature === signature) return existing.promise;
          return { ok: false, message: deps.t('settings.providerAttachBusy') };
        }

        const promise = (async (): Promise<ToggleProviderAgentResult> => {
          switch (plan.kind) {
            case 'detach': {
              const result = await controller.remove([profile], view.id);
              if (result.ok) {
                await reloadProviderCatalog();
                return { ok: true };
              }
              return { ok: false, message: result.message || deps.t('settings.providerToggleFailed') };
            }
            case 'attach': {
              const row = state.settingsCustomEndpoints.status === 'ready'
                ? state.settingsCustomEndpoints.data.find(
                    (item) => normalizeEndpointId(item.id) === targetId,
                  )
                : undefined;
              if (!row) return { ok: false, message: deps.t('settings.providerEditUnavailable') };
              let key = (apiKey ?? '').trim();
              if (!key) {
                const sources = (state.settingsEndpointProfiles[targetId] ?? [])
                  .filter((source) => source !== profile);
                const copied = await controller.resolveEndpointKey(view.id, sources);
                if (!copied.ok) {
                  if (copied.reason === 'no-readable-key') {
                    return {
                      ok: false,
                      needsKey: true,
                      message: deps.t('settings.providerToggleNeedsKey', { profile: botDisplayName }),
                    };
                  }
                  return { ok: false, message: copied.message || deps.t('settings.providerToggleFailed') };
                }
                key = copied.key;
              }
              const draft = draftForBindingAttach(row, view.models, key);
              const outcome = await controller.save(profile, draft, { fanOutTo: [], makeDefault: plan.makeDefault });
              const verdict = classifyAttachWrite(plan, outcome);
              if (verdict.kind === 'failed') {
                return { ok: false, message: outcome.current.message || deps.t('settings.providerToggleFailed') };
              }
              const verdictKey = messageKeyForVerdict(verdict);
              if (verdictKey) {
                await reloadProviderCatalog();
                return { ok: false, message: deps.t(verdictKey) };
              }
              await reloadProviderCatalog();
              return { ok: true };
            }
            case 'logout-subscription': {
              const result = await controller.logoutOauth(profile, view.id);
              if (result.ok) {
                await reloadProviderCatalog();
                return { ok: true };
              }
              return { ok: false, message: result.message || deps.t('settings.providerToggleFailed') };
            }
            default:
              return { ok: false, message: deps.t('settings.providerToggleFailed') };
          }
        })();

        const entry = { signature, promise };
        inFlightProviderBindings.set(flightKey, entry);
        try {
          return await promise;
        } finally {
          if (inFlightProviderBindings.get(flightKey) === entry) {
            inFlightProviderBindings.delete(flightKey);
          }
        }
      },
      onNotify: (message) => deps.showToast(message),

      onBotDraftChange: (botId, patch) => getBotManagementController().updateDraft(botId, patch),
      onSelectBotSettle: (botId, gatewayId, options) => {
        if (gatewayId && gatewayId !== resolveSelectedGatewayId()) {
          if (getGatewayConfigsFn().some((gw) => gw.id === gatewayId)) (options?.keepDraft ? performSettingsExit : requestSettingsExit)({ kind: 'gateway', gatewayId, botId });
          return;
        }
        getBotManagementController().selectBot(botId, { immediate: true });
      },
      onSaveBotConfig: (botId, options) => getBotManagementController().saveBot(botId, options),
      onResetBotDraft: (botId) => getBotManagementController().resetDraft(botId),
      onOpenBotWizard: (mode) => botWizardController.open(mode),
      onCloseBotWizard: () => botWizardController.close(),
      onBotWizardDraftChange: (patch) => botWizardController.patchDraft(patch),
      onSubmitCreateBot: () => pendingBotExit ? Promise.resolve({ ok: false, message: deps.t('bot.saveFailed') }) : botWizardController.submit(),
      onRetryBotList: () => { void getBotManagementController().loadRoster(true); },
      onDismissBotError: () => getBotManagementController().dismissError(),
      onDismissBotConfirm: () => getBotManagementController().dismissConfirm(),
      onConfirmBotExit: (choice) => {
        const target = pendingBotExit;
        if (!target) return;
        if (choice === 'discard') {
          const ids = Object.keys(deps.getState().botDrafts);
          if (ids.length > 0) {
            const controller = getBotManagementController();
            for (const id of ids) controller.resetDraft(id);
          }
          botDraftsByGateway.clear();
        }
        performSettingsExit(target);
      },
      onCancelBotExit: () => {
        pendingBotExit = null;
        renderSettingsSurface();
      },
      onRegisterBotDirtyGuard: (guard) => {
        botDirtyGuard = guard;
      },
      onOpenBotChat: (name, gatewayId) => {
        if (gatewayId && gatewayId !== resolveSelectedGatewayId()) return;
        requestSettingsExit({ kind: 'close', chat: { botId: name, gatewayId: gatewayId || resolveSelectedGatewayId() } });
      },
      onOpenAgent: (name) => {
        openBotSettings(name, { gatewayId: resolveSelectedGatewayId() || undefined });
      },
      onRefreshExtensions: () => { void getSettingsController().loadExtensions(); },
      onReloadSkills: () => getSettingsController().reloadSkills(),
      ...createSettingsExtensionsActions({
        getGatewayClient: resolveSettingsClient,
        isConnected: isSettingsGatewayConnected,
        getFallbackProfile: () => gatewayController.getProfileNameForGateway(resolveSelectedGatewayId()),
        getLiveSessionId: () => {
          const selectedGw = resolveSelectedGatewayId();
          const focusedGw = state.activeFocus?.gatewayId || state.activeGatewayId;
          return !selectedGw || !focusedGw || selectedGw === focusedGw ? state.activeLiveSessionId : '';
        },
        getActiveBotDetail: () => state.botManagementDetail,
        getSettingsSkills: () => state.settingsSkills,
        getMcpStatus: () => state.settingsMcp.status,
        getSkillsStatus: () => state.settingsSkills.status,
        getSection: () => state.settingsSection,
        refreshActiveCapabilities: (targetProfile, opts) => getBotManagementController().refreshActiveCapabilities(targetProfile, opts),
        loadExtensions: () => getSettingsController().loadExtensions(),
        t: deps.t,
        describeRpcError: deps.describeRpcError,
        bootLog: deps.bootLog,
      }),
      onLoadLearningGraph: (profile, force) => {
        const gatewayId = resolveSelectedGatewayId();
        void deps.learningService?.loadLearningGraph({ profile, ...(gatewayId ? { gatewayId } : {}), force: Boolean(force) });
      },
      onLoadLearningDetail: (id, profile) => {
        const gw = resolveSelectedGatewayId();
        void (gw ? deps.learningService?.loadLearningDetail(id, profile, gw) : deps.learningService?.loadLearningDetail(id, profile));
      },
      onEditLearningNode: (id, content, profile) => {
        if (!deps.learningService) return Promise.resolve({ ok: false, message: deps.t('settings.notConnected') });
        const gw = resolveSelectedGatewayId();
        return gw ? deps.learningService.editLearningNode(id, content, profile, gw) : deps.learningService.editLearningNode(id, content, profile);
      },
      onDeleteLearningNode: (id, profile) => {
        if (!deps.learningService) return Promise.resolve({ ok: false, message: deps.t('settings.notConnected') });
        const gw = resolveSelectedGatewayId();
        return gw ? deps.learningService.deleteLearningNode(id, profile, gw) : deps.learningService.deleteLearningNode(id, profile);
      },
      ...gatewayController.actions,
      onReprobeGatewayRoutes: deps.reprobeGateway,
      ...relayController.actions,
      ...createGatewayPluginUpdateSettingsActions(deps.pluginUpdateService, deps.relayInstallService),
      onCheckForUpdates: () => {
        const api = deps.getDesktopApi?.();
        if (api?.checkForUpdates && state.appUpdate && state.appUpdate.status !== 'downloading') {
          state.appUpdate = { ...state.appUpdate, status: 'checking', errorMessage: undefined };
          renderSettingsSurface();
        }
        void api?.checkForUpdates?.({ locale: state.lang === 'en' ? 'en' : 'zh' });
      },
      onDownloadUpdate: () => {
        const api = deps.getDesktopApi?.();
        void api?.downloadUpdate?.();
      },
      onInstallUpdate: () => { void deps.getDesktopApi?.()?.installUpdate?.(); },
      onOpenUpdateUrl: (url: string) => { void deps.getDesktopApi?.()?.openUpdateUrl?.(url); },
      ...createMcpOAuthActions({ getState: () => state, getGatewayClient: resolveSettingsClient, isGatewayConnected: isSettingsGatewayConnected, getDesktopApi: deps.getDesktopApi, describeRpcError: deps.describeRpcError, t: deps.t, onNotify: (msg) => deps.showToast(msg), onExtensionsChanged: () => { void getSettingsController().loadExtensions(); } }),
      ...(deps.telemetryService ? { onTelemetryToggle: (enabled: boolean) => { void deps.telemetryService?.setEnabled(enabled); }, onTelemetryResetAnonId: () => { void deps.telemetryService?.resetAnonId(); }, onExportDiagnostics: () => { void deps.telemetryService?.exportDiagnostics(); } } : {}),
    };
  }
  function syncReactSettings(): void {
    if (typeof document === 'undefined') return;
    const host = document.getElementById('react-settings-host');
    if (!host) return;
    const state = deps.getState();
    if (!updateReactSettings) {
      updateReactSettings = (deps.mountSettings ?? mountSettingsModal)(host, getSettingsSnapshot, createSettingsActions());
      lastSettingsSnapshotJson = '';
    }
    if (!state.isSettingsOpen) {
      if (lastSettingsSnapshotJson === '') return;
      lastSettingsSnapshotJson = '';
      updateReactSettings();
      return;
    }
    const snapshot = getSettingsSnapshot();
    const json = fingerprintSettingsSnapshot(snapshot);
    if (json === lastSettingsSnapshotJson) return;
    lastSettingsSnapshotJson = json;
    updateReactSettings(snapshot);
  }

  const setWorkspaceObscured = (obscured: boolean): void => {
    if (obscured) document.documentElement.dataset.desktopOnboarding = 'true';
    else delete document.documentElement.dataset.desktopOnboarding;
    const targets = [document.getElementById('react-titlebar-host'), document.querySelector?.('.flux-body-container') ?? null];
    for (const el of targets) {
      if (!el) continue;
      (el as HTMLElement & { inert?: boolean }).inert = obscured;
      if (obscured) el.setAttribute('aria-hidden', 'true');
      else el.removeAttribute('aria-hidden');
    }
  };

  const unmountReactOnboarding = (): void => {
    updateReactOnboarding?.unmount?.();
    updateReactOnboarding = null; mountedOnboardingHost = null; lastOnboardingSnapshotJson = '';
  };
  function syncReactOnboarding(chrome?: DesktopOnboardingChromeCallbacks | null): void {
    deps.telemetryService?.syncPromptVisibility();
    if (typeof document === 'undefined') return;
    if (chrome === null) {
      desktopOnboardingVisible = false;
      unmountReactOnboarding();
      setWorkspaceObscured(false);
      return;
    }
    if (chrome) onboardingChrome = chrome;
    const marker = document.getElementById('react-onboarding-host');
    const active = Boolean(marker && marker.isConnected);
    desktopOnboardingVisible = active;
    if (active) {
      marker?.closest('.gateway-onboarding-card')?.setAttribute('data-react-mounted', 'true');
      if (!onboardingCloudLoaded) { onboardingCloudLoaded = true; ensureSettingsSectionData('gateway'); }
    }
    const overlayHost = document.getElementById('react-desktop-onboarding-host');
    const overlayConnected = Boolean(overlayHost?.isConnected);
    setWorkspaceObscured(active && overlayConnected);
    const targetHost = overlayConnected ? overlayHost : (active ? marker : null);
    if (!targetHost || !targetHost.isConnected) { unmountReactOnboarding(); return; }
    const st = deps.getState();
    const fp = active ? `1|${st.platform}|${st.isMaximized ? 1 : 0}|${JSON.stringify(getSettingsSnapshot())}` : '';
    if (mountedOnboardingHost !== targetHost || !updateReactOnboarding) {
      if (!active) return;
      unmountReactOnboarding();
      mountedOnboardingHost = targetHost;
      const mountFn = deps.mountOnboarding ?? mountGatewayOnboarding;
      updateReactOnboarding = mountFn(targetHost, getSettingsSnapshot, createSettingsActions(), {
        getChrome: () => ({ visible: desktopOnboardingVisible, platform: deps.getState().platform, isMaximized: deps.getState().isMaximized }),
        onOpenSettings: () => onboardingChrome?.onOpenSettings(),
        onMinimize: () => onboardingChrome?.onMinimize?.(),
        onMaximize: () => onboardingChrome?.onMaximize?.(),
        onClose: () => onboardingChrome?.onClose?.(),
        onDismissOnboarding: () => {
          deps.telemetryService?.notifyOnboardingComplete();
          const cur = deps.getState(); cur.isSettingsOpen = true; cur.settingsSection = 'gateway';
          ensureSettingsSectionData('gateway', true); deps.render();
        },
      });
      lastOnboardingSnapshotJson = fp;
      return;
    }
    if (!active) { if (lastOnboardingSnapshotJson !== '') { lastOnboardingSnapshotJson = ''; updateReactOnboarding(); } return; }
    if (fp === lastOnboardingSnapshotJson) return;
    lastOnboardingSnapshotJson = fp;
    updateReactOnboarding();
  }

  return {
    scopedProfileName, subscriptionProfileName, botRoster, reloadProviderCatalog, openBotSettings,
    getBotManagementSnapshot, hasUnsavedBotDrafts, getSettingsSnapshot,
    hydrateRelayAccount: () => relayController.hydrateCachedStatus(),
    syncRelayAccount: () => relayController.syncInBackground(),
    ensureSettingsSectionData, createSettingsActions, requestSettingsExit,
    syncReactSettings, syncReactOnboarding,
    getSettingsController, getProviderAdminController, getBotManagementController,
  };
}
