/**
 * 设置中心的域模型（纯数据，零 DOM / 零网络）。
 *
 * 【设计意图 (Why)】
 *   导航、检索、空态与错误态全部由这一份注册表推导，组件只负责把数据画出来。
 *   历史上设置页把 20 个导航项、7 张提供商卡片、4 个主题按钮全部写成散落的模板字符串，
 *   结果出现三件事：抄来的分组名（OPENCHAMBER / OPENCODE）留在产品里、
 *   点不动的假卡片占满屏幕、以及真正有接口的功能反而没有入口。
 *   把"有哪些设置域"收敛成一张表，增删一个域只改一行，不可能再出现导航与内容各写一套。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 导航项与面板实现分处两个 switch，导致 12 个导航项点进去只有"功能域就绪中"占位；
 *   2. 检索框只按按钮 textContent 做 display:none，切换 tab 后输入内容丢失；
 *   3. 语言切换按钮从未绑定事件（setLocale 全仓仅测试调用），点它没有任何反应。
 *
 * 【约束与规则 (Rules)】
 *   1. 本文件只放类型、注册表与纯函数，禁止引入 React / DOM / 网络；
 *   2. 每个 section 必须对应真实能力（本地偏好或已存在的网关契约），不允许占位域；
 *   3. 文案一律走 i18n key，注册表里只出现 key 名，不出现任何自然语言字面量。
 */

import type { I18nKey } from '../../i18n/index.js';
import type { FontPreferences } from '../../tokens/fontPreferences.js';
import type { ActivityIndicatorVariant } from '../../tokens/activityIndicator.js';
import type { ConversationWidthMode } from '../../tokens/conversationWidth.js';
import type { FollowUpMode } from '../../tokens/followUpMode.js';
import type { ConversationOrgPrefs } from '../../tokens/conversationOrgPrefs.js';
import type { SkinId } from '../../tokens/skins.js';
import type {
  McpServerRow,
  SkillRow,
  CustomEndpointRow,
  OauthProviderRow,
  EndpointProbe,
  CustomEndpointDraft,
  ProviderView,
  BotDetailData,
  BotDraftState,
  BotManagementStatus,
  ProfileUiMeta,
  McpCatalogItem,
  McpServerAddRpcParams,
  McpTestResultView,
  SkillHubSearchResult,
  SkillInspectView,
  ClassifiedSkillsError,
  BrowseProjectDirectoryResult,
  ProjectDirectoryEntry,
  ProjectDirectoryMutationResult,
  ProjectDirectorySource,
  LearningLoadState,
  LearningDetailState,
  GatewayPluginUpdateState,
  GatewayPluginUpdateSummary,
  GatewayRelayInstallState,
  RelayGatewayQuotaLimitInfo,
  GatewayCapabilityProfile,
  WsHandshakeRejectionDecision,
} from '@hermes-flux/core';
import type { BotDetailTab } from './botPanelLogic.js';

export type { McpServerRow, SkillRow };
export type { CustomEndpointRow, OauthProviderRow, ProviderView };
export type { McpCatalogItem, McpServerAddRpcParams, McpTestResultView, SkillHubSearchResult, SkillInspectView };
export type {
  BrowseProjectDirectoryResult,
  ProjectDirectoryEntry,
  ProjectDirectoryMutationResult,
  ProjectDirectorySource,
};

/** 设置中心的一级域。只允许真实存在的能力。 */
export type SettingsSectionId =
  | 'general'
  | 'appearance'
  | 'gateway'
  | 'cloud'
  | 'projects'
  | 'providers'
  | 'agents'
  /**
   * 已无导航入口与面板（扩展页已下线），仅保留为 MCP/技能数据的预取键：
   * 移动端新会话统计仍需 `settingsMcp` / `settingsSkills` 计数。
   */
  | 'extensions'
  | 'about';

/** 图标以名字登记，组件层再映射到具体图标组件，保持本文件零 React 依赖。 */
export type SettingsIconName = 'sliders' | 'palette' | 'cloud' | 'folder' | 'key' | 'bot' | 'plug' | 'info';

export interface SettingsSectionDef {
  id: SettingsSectionId;
  icon: SettingsIconName;
  titleKey: I18nKey;
  descKey: I18nKey;
  /** 仅按具体网关实例生效的配置域（多网关模式下在面板顶部呈现实例选择器）。 */
  readonly gatewayScoped?: boolean;
}

/**
 * 设置中心平铺导航树（唯一真值，共 8 项，不做本机/网关分组）。
 * 顺序：通用 → 外观 → 网关 → 云端 → 项目 → 模型与提供方 → BOT → 关于。
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = Object.freeze([
  { id: 'general', icon: 'sliders', titleKey: 'settings.sectionGeneral', descKey: 'settings.sectionGeneralDesc' },
  { id: 'appearance', icon: 'palette', titleKey: 'settings.sectionAppearance', descKey: 'settings.sectionAppearanceDesc' },
  { id: 'gateway', icon: 'plug', titleKey: 'settings.sectionGateway', descKey: 'settings.sectionGatewayDesc' },
  { id: 'projects', icon: 'folder', titleKey: 'settings.sectionProjects', descKey: 'settings.sectionProjectsDesc', gatewayScoped: true },
  { id: 'providers', icon: 'key', titleKey: 'settings.sectionProviders', descKey: 'settings.sectionProvidersDesc', gatewayScoped: true },
  { id: 'agents', icon: 'bot', titleKey: 'settings.sectionAgents', descKey: 'settings.sectionAgentsDesc', gatewayScoped: true },
  { id: 'about', icon: 'info', titleKey: 'settings.sectionAbout', descKey: 'settings.sectionAboutDesc' },
] as const);

const SECTION_IDS = new Set<string>(SETTINGS_SECTIONS.map((section) => section.id));

/** 把任意输入收敛为合法 section；兼容旧值 `'connection' | 'cloud' -> 'gateway'`，未知值回落到 `'general'`。 */
export function resolveSettingsSection(value: string | undefined | null): SettingsSectionId {
  if (value === 'connection' || value === 'cloud') return 'gateway';
  return value && SECTION_IDS.has(value) ? (value as SettingsSectionId) : 'general';
}

const SKILL_CATEGORY_KEYS: Readonly<Record<string, I18nKey>> = {
  workspace: 'settings.skillsCategoryWorkspace',
  project: 'settings.skillsCategoryWorkspace',
  local: 'settings.skillsCategoryWorkspace',
  builtin: 'settings.skillsCategoryBuiltin',
  'built-in': 'settings.skillsCategoryBuiltin',
  bundled: 'settings.skillsCategoryBuiltin',
  system: 'settings.skillsCategoryBuiltin',
  hub: 'settings.skillsCategoryHub',
  skill_hub: 'settings.skillsCategoryHub',
  'skill-hub': 'settings.skillsCategoryHub',
  skillhub: 'settings.skillsCategoryHub',
  community: 'settings.skillsCategoryHub',
  installed: 'settings.skillsCategoryHub',
  global: 'settings.skillsCategoryGlobal',
  user: 'settings.skillsCategoryGlobal',
  other: 'settings.skillsCategoryOther',
};

/** 将扩展技能分类原文映射为国际化词条键；未知分类返回 null 保留原值。 */
export function resolveSkillCategoryLabelKey(category: string | undefined | null): I18nKey | null {
  const normalized = (category ?? '').trim().toLowerCase();
  if (!normalized) return 'settings.skillsCategoryOther';
  return SKILL_CATEGORY_KEYS[normalized] ?? null;
}

/** 根据翻译器格式化技能分类标题，保留未知扩展分类名称。 */
export function formatSkillCategoryLabel(
  category: string | undefined | null,
  translate: (key: I18nKey) => string,
): string {
  const key = resolveSkillCategoryLabelKey(category);
  if (key) return translate(key);
  return (category ?? '').trim();
}

/** 按 i18n 当前语言过滤导航项。空查询返回全量。 */
export function filterSettingsSections(
  sections: readonly SettingsSectionDef[],
  query: string,
  translate: (key: I18nKey) => string,
): SettingsSectionDef[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...sections];
  return sections.filter((section) => {
    const haystack = `${translate(section.titleKey)} ${translate(section.descKey)}`.toLowerCase();
    return haystack.includes(needle);
  });
}

/**
 * 设置项检索索引（唯一真值）。
 *
 * 【设计意图 (Why)】只按一级分类名过滤时，输入「字号」「密码」「版本」「SOUL」全部落空，
 *   用户明明知道有这项设置却搜不到。索引把每个真实设置项登记为
 *   `{ 锚点 id, 分区, 标题 key }`，检索直接命中条目并可跳转定位。
 *
 * 【防范的历史坑 (Pitfall)】索引与控件各写一套文案会导致"搜到了但跳过去没有这一项"；
 *   这里的 `id` 必须与控件上的 `data-settings-anchor` 逐字一致（测试会校验）。
 *
 * 【约束与规则 (Rules)】只登记真实存在、可跳转的设置项；不登记纯说明文字与动态列表行。
 */
export interface SettingsSearchEntry {
  /** 与控件 `data-settings-anchor` 逐字一致的锚点 id。 */
  id: string;
  sectionId: SettingsSectionId;
  labelKey: I18nKey;
  aliasKey?: I18nKey;
}

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = Object.freeze([
  { id: 'language', sectionId: 'general', labelKey: 'settings.languageTitle', aliasKey: 'settings.languageLabel' },
  { id: 'show-done-section', sectionId: 'general', labelKey: 'settings.showDoneSection' },
  { id: 'auto-reopen-on-send', sectionId: 'general', labelKey: 'settings.autoReopenOnSend' },
  { id: 'show-gateway-badge', sectionId: 'general', labelKey: 'settings.showGatewayBadge' },
  { id: 'show-row-subtitle', sectionId: 'general', labelKey: 'settings.showRowSubtitle' },
  { id: 'presence-layout', sectionId: 'general', labelKey: 'settings.presenceTitle', aliasKey: 'settings.presenceLayout' },
  { id: 'follow-up-mode', sectionId: 'general', labelKey: 'settings.followUpTitle', aliasKey: 'settings.followUpMode' },
  { id: 'telemetry-opt-in', sectionId: 'general', labelKey: 'settings.privacyToggleLabel' },
  { id: 'theme', sectionId: 'appearance', labelKey: 'settings.themeTitle' },
  { id: 'activity', sectionId: 'appearance', labelKey: 'settings.activityTitle' },
  { id: 'ui-font', sectionId: 'appearance', labelKey: 'settings.uiFont' },
  { id: 'code-font', sectionId: 'appearance', labelKey: 'settings.codeFont' },
  { id: 'font-size', sectionId: 'appearance', labelKey: 'settings.textSize' },
  { id: 'conversation-width', sectionId: 'appearance', labelKey: 'settings.conversationWidth' },
  { id: 'projects-list', sectionId: 'projects', labelKey: 'settings.sectionProjects' },
  { id: 'providers-list', sectionId: 'providers', labelKey: 'settings.sectionProviders' },
  { id: 'bot-id', sectionId: 'agents', labelKey: 'bot.idLabel' },
  { id: 'bot-name', sectionId: 'agents', labelKey: 'bot.nameLabel' },
  { id: 'bot-model', sectionId: 'agents', labelKey: 'bot.modelBinding' },
  { id: 'bot-desc', sectionId: 'agents', labelKey: 'bot.descLabel' },
  { id: 'bot-default', sectionId: 'agents', labelKey: 'bot.setDefault' },
  { id: 'bot-soul', sectionId: 'agents', labelKey: 'bot.soulTitle' },
  { id: 'bot-toolsets', sectionId: 'agents', labelKey: 'bot.toolsetsTitle' },
  { id: 'bot-skills', sectionId: 'agents', labelKey: 'bot.skillsTitle' },
  { id: 'bot-mcp', sectionId: 'agents', labelKey: 'bot.mcpTitle' },
  { id: 'bot-memory', sectionId: 'agents', labelKey: 'bot.memoryTitle' },
  { id: 'gateway-url', sectionId: 'gateway', labelKey: 'settings.gatewayUrl' },
  { id: 'gateway-username', sectionId: 'gateway', labelKey: 'settings.gatewayUsername' },
  { id: 'gateway-password', sectionId: 'gateway', labelKey: 'settings.gatewayPassword' },
  { id: 'gateway-plugin-update', sectionId: 'gateway', labelKey: 'settings.pluginUpdateTitle' },
  { id: 'gateway-relay-access', sectionId: 'gateway', labelKey: 'settings.gatewayRelayAccessRowLabel', aliasKey: 'settings.gatewayMobileRelayAccessRow' },
  { id: 'cloud-account', sectionId: 'gateway', labelKey: 'settings.sectionCloud' },
  { id: 'about-version', sectionId: 'about', labelKey: 'settings.aboutVersion' },
  { id: 'about-platform', sectionId: 'about', labelKey: 'settings.aboutPlatform' },
  { id: 'about-protocol', sectionId: 'about', labelKey: 'settings.aboutProtocol' },
] as const);

/**
 * 按当前语言过滤设置项索引。空查询返回空数组（不干扰导航的"全量"语义）。
 * 【规则】匹配是大小写无关的包含；不引入模糊匹配与拼音，避免"搜啥都有"。
 */
export function filterSettingsEntries(
  entries: readonly SettingsSearchEntry[],
  query: string,
  translate: (key: I18nKey) => string,
): SettingsSearchEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches = (key: I18nKey) => translate(key).toLowerCase().includes(needle);
  return entries.filter(({ labelKey, aliasKey }) => matches(labelKey) || (aliasKey && matches(aliasKey)));
}

/** 网关数据的三态：显式区分"没数据"与"加载失败"。 */export type SettingsLoadable<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string };

/** 数字员工档案行（设置中心只读展示 + 打开编辑器入口）。 */
export interface SettingsProfileRow {
  name: string;
  displayName: string;
  model?: string;
  description?: string;
  isDefault?: boolean;
  avatar?: string;
  hasAvatar?: boolean;
  /** 网关原样透传的 ui_meta；保存显示名/默认标记时要基于它合并，不能整块覆盖。 */
  uiMeta?: ProfileUiMeta;
}

/** Bot 头像条的一行。`profile` 是网关的 profile 名，`avatar` 缺省时走确定性图腾。 */
export interface SettingsBotRow {
  profile: string;
  displayName: string;
  avatar?: string;
}

/** BOT 花名册的一行（快照派生；`hasDraft` 由壳层草稿池现算）。 */
export interface BotRosterEntry {
  id: string;
  displayName: string;
  model: string;
  description?: string;
  avatar?: string;
  isDefault: boolean;
  hasDraft: boolean;
}

/** 模型下拉的一行。`provider` 是网关 provider id，`providerName` 只用于分组标题。 */
export interface BotModelOption {
  id: string;
  name: string;
  provider: string;
  providerName: string;
}

/** 新建/克隆向导的受控草稿。 */
export interface BotWizardDraft {
  mode: 'blank' | 'clone';
  name: string;
  displayName: string;
  description: string;
  model: string;
  provider: string;
  cloneFrom: string;
  cloneChannels: boolean;
  mirrorCredentials: boolean;
}

export interface BotWizardView {
  open: boolean;
  draft: BotWizardDraft;
  busy: boolean;
  error?: string;
}

/** 离场拦截的待执行目标（纯数据；真正的动作闭包由壳层持有）。 */
export type BotExitTarget =
  | { kind: 'close'; chat?: { botId: string; gatewayId?: string } }
  | { kind: 'section'; section: SettingsSectionId }
  | { kind: 'gateway'; gatewayId: string; botId?: string };

export type SettingsGatewayStatus = 'connected' | 'connecting' | 'offline' | 'disabled' | 'auth_error';

export interface SettingsGatewayItem {
  id: string;
  name: string;
  url: string;
  username?: string;
  profileName?: string;
  enabled: boolean;
  routeKind?: 'direct' | 'lan' | 'relay';
  activeRouteKind?: 'direct' | 'lan' | 'relay';
  activeEndpointUrl?: string;
  status: SettingsGatewayStatus;
  version?: string;
  protocolMode?: 'classic' | 'canonical';
  latencyMs?: number;
  error?: string;
  isDefault?: boolean;
  hasStoredPassword?: boolean;
  installId?: string;
  endpoints?: readonly RelayEndpointView[];
  routePolicy?: RelayRoutePolicyView;
  hasRelay?: boolean;
  relayEnabled?: boolean;
  gatewayQuotaLimit?: RelayGatewayQuotaLimitInfo;
  relayInstanceId?: string;
  activePopRegion?: string | null;
  relayOnline?: boolean;
  pluginUpdate?: GatewayPluginUpdateState;
  relayInstall?: GatewayRelayInstallState;
  handshakeRejection?: WsHandshakeRejectionDecision;
}

export interface GatewayInstanceDraft {
  id?: string;
  name: string;
  url: string;
  username: string;
  password: string;
  profileName: string;
  enabled?: boolean;
  installId?: string;
  endpoints?: readonly Partial<RelayEndpointView>[];
  routePolicy?: RelayRoutePolicyView;
  /** 测试失败时仍允许保存配置，由客户端后台重试恢复。 */
  allowOffline?: boolean;
}

export interface BotManagementView {
  /** 主状态机（来自 core 的判别联合）。 */
  status: BotManagementStatus;
  roster: BotRosterEntry[];
  activeBotId: string;
  activeDetail?: BotDetailData;
  /** 按 Provider 分组的可选模型；当前模型离线时由 UI 追加离线项。 */
  availableModels: BotModelOption[];
  /**
   * 当前 BOT 的草稿；缺省表示未修改，UI 从 activeDetail 派生初始值。
   *
   * 【为什么只给当前一份】快照每次 render 都要 JSON.stringify 做指纹；SOUL 最长 64KB，
   *   整表草稿序列化会拖慢长会话。其它 BOT 是否脏由 `roster[].hasDraft` 逐行表达
   *   （壳层从同一份草稿池现算），不再额外复制一份 dirtyBotIds。
   */
  activeDraft?: BotDraftState;
  /** 壳层保存忙态；与状态机正交，用于禁用输入与保存按钮。 */
  isBusy: boolean;
  wizard: BotWizardView;
  /** 非空时渲染宿主离场确认弹窗。 */
  exitPrompt: { target: BotExitTarget } | null;
  /** 失败横幅（配置错误 / 读取失败），绝不随表单一起清空。 */
  errorBanner?: string;
  /** 网关要求二次确认：网关一个字段都没写，提供"仍然保存"出路。 */
  confirmPending?: { message: string };
  /** 新建成功后需要平滑滚动并高亮的目标。 */
  highlightBotId?: string;
  /** 外部入口（如右侧状态栏直达星图）请求切换的初始 Tab。 */
  requestedTab?: { tab: BotDetailTab; seq: number } | null;
}

/**
 * 设置弹窗的完整渲染输入（由壳层构造，组件不做任何取数）。
 *
 * 【设计意图】提供商只保留一个视角：一张跨 Agent 的归并表。
 *   上一版有"按 Bot / 按 Provider"两个视角 + 顶部头像条，用户要在两处对齐同一个概念，
 *   且"对哪些 Agent 生效"得自己点进去现算。现在 Agent 是行的字段，不需要切换。
 */
export interface SettingsProjectRow {
  id: string;
  name: string;
  path: string;
  additionalFolders?: string[];
  boardSlug?: string;
  icon?: string;
  color?: string;
  archived?: boolean;
  gatewayId?: string;
}

export interface RelayUsageView {
  readonly monthlyBytes: number;
  readonly limitBytes: number;
}

export interface RelayDeviceView {
  readonly deviceId: string;
  readonly instanceId?: string;
  readonly label: string;
  readonly platform?: string | null;
  readonly appVersion?: string | null;
  readonly osMajor?: string | null;
  readonly lastSeenMs?: number | null;
  readonly createdAtMs?: number | null;
  readonly revokedAtMs?: number | null;
  readonly clientPubKeyHex?: string;
}

export interface RelayDeviceGroupView {
  readonly deviceId: string;
  readonly label: string;
  readonly platform?: string | null;
  readonly appVersion?: string | null;
  readonly osMajor?: string | null;
  readonly lastSeenMs?: number | null;
  readonly createdAtMs?: number | null;
  readonly revokedAtMs?: number | null;
  readonly instanceIds: readonly string[];
  readonly instanceNames: readonly string[];
}

export function groupRelayDevices(
  devices: readonly RelayDeviceView[],
  instances: readonly RelayAccountInstanceView[] = [],
): { readonly active: readonly RelayDeviceGroupView[]; readonly revoked: readonly RelayDeviceGroupView[] } {
  const instNameById = new Map<string, string>();
  for (const inst of instances) {
    const name = (inst.displayName || inst.hostname || inst.instanceId).trim();
    if (name) instNameById.set(inst.instanceId, name);
  }
  const activeBuckets = new Map<string, RelayDeviceView[]>();
  const revokedBuckets = new Map<string, RelayDeviceView[]>();
  for (const dev of devices) {
    const isRevoked = dev.revokedAtMs !== null && dev.revokedAtMs !== undefined;
    const map = isRevoked ? revokedBuckets : activeBuckets;
    const bucket = map.get(dev.deviceId) ?? [];
    bucket.push(dev);
    map.set(dev.deviceId, bucket);
  }
  const toGroup = (deviceId: string, rows: readonly RelayDeviceView[]): RelayDeviceGroupView => {
    let label = deviceId;
    let platform: string | null | undefined;
    let appVersion: string | null | undefined;
    let osMajor: string | null | undefined;
    let lastSeenMs: number | null | undefined;
    let createdAtMs: number | null | undefined;
    let revokedAtMs: number | null | undefined;
    const instanceIds: string[] = [];
    const instanceNames: string[] = [];
    for (const row of rows) {
      if (row.label && (label === deviceId || row.label.trim().length > 0)) label = row.label;
      if (!platform && row.platform) platform = row.platform;
      if (!appVersion && row.appVersion) appVersion = row.appVersion;
      if (!osMajor && row.osMajor) osMajor = row.osMajor;
      const candidateSeen = row.lastSeenMs ?? row.createdAtMs ?? null;
      if (typeof candidateSeen === 'number' && (!lastSeenMs || candidateSeen > lastSeenMs)) {
        lastSeenMs = candidateSeen;
      }
      if (typeof row.createdAtMs === 'number' && (!createdAtMs || row.createdAtMs < createdAtMs)) {
        createdAtMs = row.createdAtMs;
      }
      if (row.revokedAtMs !== undefined && row.revokedAtMs !== null) {
        revokedAtMs = row.revokedAtMs;
      }
      if (row.instanceId && !instanceIds.includes(row.instanceId)) {
        instanceIds.push(row.instanceId);
        instanceNames.push(instNameById.get(row.instanceId) ?? row.instanceId);
      }
    }
    return {
      deviceId,
      label,
      ...(platform !== undefined ? { platform } : {}),
      ...(appVersion !== undefined ? { appVersion } : {}),
      ...(osMajor !== undefined ? { osMajor } : {}),
      ...(lastSeenMs !== undefined ? { lastSeenMs } : {}),
      ...(createdAtMs !== undefined ? { createdAtMs } : {}),
      revokedAtMs: revokedAtMs ?? null,
      instanceIds,
      instanceNames,
    };
  };
  const active = Array.from(activeBuckets.entries(), ([id, rows]) => toGroup(id, rows));
  const revoked = Array.from(revokedBuckets.entries())
    .filter(([id]) => !activeBuckets.has(id))
    .map(([id, rows]) => toGroup(id, rows));
  return { active, revoked };
}

export interface RelayBindingCodeView {
  readonly preAuthKey: string;
  readonly expiresAtMs: number;
  readonly ttlSec: number;
}

export interface RelayEndpointView {
  readonly id: string;
  readonly kind: 'lan' | 'public' | 'tailscale' | 'custom-direct';
  readonly url: string;
  readonly label?: string | null;
  readonly priority?: number;
  readonly enabled: boolean;
}

export type RelayRoutePolicyView = 'auto' | 'direct-only' | 'relay-only' | `pinned:${string}`;

export interface RelayAccountInstanceView {
  readonly instanceId: string;
  readonly installId?: string | null;
  readonly hostname: string;
  readonly displayName?: string | null;
  readonly gwPubKeyHex: string;
  readonly keyEpoch?: number;
  readonly hasRelay?: boolean;
  readonly relayEnabled?: boolean;
  readonly endpoints?: readonly RelayEndpointView[];
  readonly routePolicy?: RelayRoutePolicyView;
  readonly activePopId: string | null;
  readonly activePopRegion: string | null;
  readonly activePopHealthy: boolean;
  readonly online?: boolean;
  readonly lastSeenMs?: number | null;
  readonly deviceCount: number;
}

export interface RelayAccountSnapshot {
  readonly status: 'idle' | 'signed_out' | 'signed_in';
  readonly controlPlaneUrl: string;
  readonly email?: string;
  readonly displayName?: string | null;
  readonly policyId?: string;
  readonly deviceId?: string;
  readonly usage?: RelayUsageView;
  readonly instances: readonly RelayAccountInstanceView[];
  readonly devices?: readonly RelayDeviceView[];
  readonly onlineRelayDeviceIds?: readonly string[];
  readonly maxRelayClients?: number;
  readonly maxRelayGateways?: number;
  readonly bindingCode?: RelayBindingCodeView | null;
  readonly busy: boolean;
  readonly connectingInstanceId?: string;
  readonly error?: string;
}

export interface RelayLoginDraft {
  readonly controlPlaneUrl: string;
  readonly email: string;
  readonly password: string;
}

export interface SettingsSnapshot {
  botDirectory?: Array<BotRosterEntry & { gatewayId: string }>;
  isOpen: boolean;
  section: SettingsSectionId;
  /** 多网关模式下已配置的全部网关实例（供「网关」管理页与作用域下拉 selector 消费）。 */
  gateways?: readonly SettingsGatewayItem[];
  /** 当前在设置作用域中选中的网关实例 ID。 */
  selectedGatewayId?: string;
  /** 当前选中网关的运行时能力画像（供目录重命名与低版本提示按真实网关/Profile 裁决）。 */
  selectedGatewayCapabilityProfile?: GatewayCapabilityProfile;
  /** 云端中继账号及名下绑定网关快照。 */
  relayAccount?: RelayAccountSnapshot;
  theme: SkinId;
  locale: import('@hermes-flux/core').AppLang;
  fontPrefs: FontPreferences;
  /** 左轨活动指示器动效变体（设置页卡片即真实预览，点击立即生效）。 */
  activityVariant: ActivityIndicatorVariant;
  /** 对话区列宽档位：narrow (48rem) / wide (72rem) / full (100%)。 */
  conversationWidth: ConversationWidthMode;
  /** 工作台会话组织偏好（位于外观/通用分组，不放在项目页）。 */
  orgPrefs?: ConversationOrgPrefs;
  /** 网关原生项目列表（已过滤 archived===true）。 */
  projects?: SettingsLoadable<SettingsProjectRow[]>;
  profiles: SettingsLoadable<SettingsProfileRow[]>;
  mcp: SettingsLoadable<McpServerRow[]>;
  skills: SettingsLoadable<SkillRow[]>;
  /** Bot 花名册（提供商行的 Agent 槽位来源），由 profiles 列表实时派生。 */
  bots: SettingsBotRow[];
  /** BOT 配置中枢的完整视图（选择器、详情、草稿、向导、离场拦截）。 */
  botManagement: BotManagementView;
  /** 当前认知星图与节点详情状态（按 activeBotId 隔离加载）。 */
  learningState?: LearningLoadState;
  learningDetail?: LearningDetailState;
  /** 提供商配置当前作用到的 Bot（删除/设为默认/登录都作用于它）；空串表示跟随连接 profile。 */
  scopedProfile: string;
  /** 统一提供商表：订阅与自定义混排，包含每个 Agent 的生效状态。 */
  providerViews: SettingsLoadable<ProviderView[]>;
  /** 读取失败的 Agent；必须显式提示，不能折进"未配置"。 */
  providerFailures: Array<{ profile: string; displayName: string; message: string }>;
  /** 添加面板需要但主列表不需要的富信息：订阅目录（含未登录项）。 */
  subscriptionCatalog: SettingsLoadable<Array<OauthProviderRow & { targets?: Array<{profile: string; row: OauthProviderRow}> }>>;
  /** 端点表单编辑用的原始端点行（含 base_url / has_api_key）。 */
  customEndpoints: SettingsLoadable<CustomEndpointRow[]>;
  /**
   * 每个 provider 的**配置集合**：归一化 id → 配置了它的 profile 列表。
   *
   * 【为什么必须单独给】`providerViews[].agents` 是 `model.options` 的在用集合，
   *   端点存在于某 profile 的配置里却没进 options 时会漏掉它。删除必须按配置集合收敛，
   *   否则会误报"没有任何 Agent 在用"而拒绝删除。
   */
  endpointProfiles: Record<string, string[]>;
  /**
   * 端点清单读取失败的 Agent。
   * 【为什么必须显式】端点清单是删除的作用域来源；某个 Agent 读失败时，
   *   它的端点不在清单里，删除会漏删并报成功。读不到就不许猜着删。
   */
  endpointFailures: Array<{ profile: string; displayName: string; message: string }>;
  /** 提供商域的独立忙态，不锁整页。 */
  providerAdminBusy: boolean;
  gateway: {
    url: string;
    username: string;
    /** 已保存的密码永远不进入快照 JSON；表单留空即沿用旧密码。 */
    hasStoredPassword: boolean;
    profileName: string;
    status: 'connected' | 'connecting' | 'disconnected' | 'auth_error';
    latencyMs: number;
    test?: { ok?: boolean; message?: string; latency?: number };
  };
  appVersion?: string;
  platform: string;
  busy: boolean;
  appUpdate?: AppUpdateSnapshot;
  pluginUpdateSummary?: GatewayPluginUpdateSummary;
  pendingGatewayFocus?: {
    readonly gatewayId?: string;
    readonly anchorId: string;
    readonly seq: number;
  } | null;
  /**
   * Agent 状态指示器的位置变体。
   *
   * 【约束与规则】`stage` = 对话区顶部悬浮（历史行为），`dock` = 输入舱上沿。
   *   外观面板据此渲染二选一控件；切换回调见 `SettingsActions.onPresenceLayoutChange`。
   */
  presenceLayout: 'stage' | 'dock';
  followUpMode?: FollowUpMode;
  telemetry?: {
    enabled: boolean;
    anonIdShort?: string;
    recentSummaries?: readonly unknown[];
  };
}

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface AppUpdateSnapshot {
  status: AppUpdateStatus;
  currentVersion: string;
  platformKey: string;
  canAutoInstall: boolean;
  latestVersion?: string;
  minSupportedVersion?: string;
  forceUpdate?: boolean;
  downloadPercent?: number;
  combinedNotesMarkdown?: string;
  downloadUrl?: string;
  altStoreSourceUrl?: string;
  checkedAt?: string;
  errorMessage?: string;
}

/** 是否存在待处理的应用新版本（发现可用 / 下载中 / 已下载待安装）。 */
export function hasPendingAppUpdate(appUpdate?: AppUpdateSnapshot): boolean {
  const status = appUpdate?.status;
  return status === 'available' || status === 'downloading' || status === 'downloaded';
}

/** 连接表单草稿：只存在于组件内部，提交时才回到壳层。 */
export interface GatewayDraft {
  url: string;
  username: string;
  password: string;
  profileName: string;
}

/**
 * 连接测试结论是否已被草稿修改作废。
 *
 * 【设计意图 (Why)】`testStatus` 由壳层持有，组件无权回写；把"点测试时的草稿指纹"与
 *   当前草稿比较，就能在不改快照结构的前提下让旧结论立即失效。
 * 【约束与规则】`tested === null` 表示本组件没发起过测试（结论可能来自连接流程），
 *   此时不得把结论判为过期。
 */
export function isGatewayTestStale(tested: GatewayDraft | null, draft: GatewayDraft): boolean {
  if (!tested) return false;
  return (
    tested.url !== draft.url ||
    tested.username !== draft.username ||
    tested.password !== draft.password ||
    tested.profileName !== draft.profileName
  );
}

/** 根据快照中的网关集合与选中项判定当前设置域目标网关是否在线。 */
export function isSelectedSettingsGatewayConnected(
  snapshot: Pick<SettingsSnapshot, 'gateway' | 'gateways' | 'selectedGatewayId'>,
): boolean {
  const gateways = snapshot.gateways;
  if (gateways && gateways.length >= 1) {
    const selected = gateways.find((gw) => gw.id === snapshot.selectedGatewayId) ?? gateways[0];
    return selected ? selected.status === 'connected' : false;
  }
  return snapshot.gateway.status === 'connected';
}

/** 模型下拉的分组输入（文案由调用方翻译，本函数零 i18n 依赖）。 */
export interface ModelSelectGroupsInput {
  /** 按 Provider 归并后的可选模型。 */
  groups: ReadonlyArray<{ name: string; models: ReadonlyArray<{ id: string; name: string }> }>;
  currentModel: string;
  currentModelOffline: boolean;
  labels: {
    offline: string;
    unbound: string;
    catalogUnavailable: string;
  };
}

/**
 * 构造 BOT 模型下拉的分组数据。
 *
 * 【设计意图 (Why)】离线项、未绑定、目录不可用这三种"占位项"必须排在真实目录之前，
 *   且一律 disabled —— 它们只负责让用户看见当前绑定，不允许通过它们改写 provider。
 * 【约束与规则】纯函数，零 React / 零 i18n；文案全部由 labels 传入，可直接单测。
 */
export function buildModelSelectGroups(
  input: ModelSelectGroupsInput,
): Array<{ label: string; options: Array<{ value: string; label: string; disabled?: boolean }> }> {
  const { groups, currentModel, currentModelOffline, labels } = input;
  const result: Array<{ label: string; options: Array<{ value: string; label: string; disabled?: boolean }> }> = [];

  /*
   * 三个占位分支必须互斥。
   * 【为什么】`groups.length === 0` 与 `!currentModel` 可以同时成立；若各 push 一次，
   *   会产生两个 `value: ''` 的重复占位与两个空 label 分组（React 重复 key）。
   * 【优先级】目录不可用 > 未绑定 > 离线：目录都读不到时，"未绑定"没有可操作性。
   */
  if (groups.length === 0) {
    result.push({ label: '', options: [{ value: currentModel, label: labels.catalogUnavailable, disabled: true }] });
  } else if (!currentModel) {
    result.push({ label: '', options: [{ value: '', label: labels.unbound, disabled: true }] });
  } else if (currentModelOffline) {
    result.push({ label: '', options: [{ value: currentModel, label: labels.offline, disabled: true }] });
  }
  for (const group of groups) {
    result.push({ label: group.name, options: group.models.map((model) => ({ value: model.id, label: model.name })) });
  }
  return result;
}

/** 单次行级操作的结局：失败必须带原因；用户主动取消不算错误。 */
export interface SettingsActionResult {
  ok: boolean;
  message?: string;
  cancelled?: boolean;
  skillsError?: ClassifiedSkillsError;
  /**
   * 勾选未配置的自定义端点时，其它成员没有可复用的密钥，界面需要就地补一次。
   * 【规则】只有 `true` 才允许打开密钥输入框；普通失败不得被误当成"缺密钥"。
   */
  needsKey?: boolean;
}

/** 绑定操作返回结构。 */
export type ToggleProviderAgentResult = SettingsActionResult;

/** 对话区列宽切换回调类型。 */
export type ConversationWidthChangeHandler = (width: ConversationWidthMode) => void;

/** 设置弹窗的全部副作用出口。壳层实现，组件只调用。 */
export interface McpReloadActionResult extends SettingsActionResult {
  confirmRequired?: boolean;
  status?: 'confirm_required' | 'cancelled' | 'reloaded';
  session?: 'applied' | 'unchanged' | 'busy' | null;
  rev?: string | null;
}

export interface McpOauthStartViewResult {
  ok: boolean;
  sessionId?: string;
  authUrl?: string;
  flow?: string;
  message?: string;
}

export interface McpOauthPollViewResult {
  ok: boolean;
  status: 'pending' | 'approved' | 'error';
  sessionId?: string;
  authUrl?: string;
  message?: string;
}

export interface SubscriptionTarget { gatewayId: string; profile: string }

export interface SettingsActions {
  onClose: () => void;
  onSelectSection: (id: SettingsSectionId) => void;
  onThemeChange: (id: SkinId) => void;
  onLocaleChange: (locale: import('@hermes-flux/core').AppLang) => void;
  onFontPrefsChange: (prefs: FontPreferences) => void;
  /** 切换左轨活动指示器动效变体；壳层负责持久化并向左轨推新快照。 */
  onActivityVariantChange: (variant: ActivityIndicatorVariant) => void;
  /** 切换对话区列宽档位；壳层负责持久化并写入根节点样式与属性。 */
  onConversationWidthChange: ConversationWidthChangeHandler;
  /** 更新工作台显示「已完成」区 / 自动恢复进行中偏好。 */
  onConversationOrgPrefsChange?: (patch: Partial<ConversationOrgPrefs>) => void;
  /** 刷新网关原生项目列表。 */
  onRefreshProjects?: () => void | Promise<void>;
  /** 创建网关原生项目（projects.create）。 */
  onCreateProject?: (params: { name: string; path: string }) => Promise<SettingsActionResult>;
  /** 更新网关原生项目（projects.update）。 */
  onUpdateProject?: (
    projectId: string,
    patch: { name?: string; path?: string; boardSlug?: string },
  ) => Promise<SettingsActionResult>;
  /** 删除网关原生项目（projects.delete）。 */
  onDeleteProject?: (projectId: string) => Promise<SettingsActionResult>;
  /** 浏览工作区目录树（远端走网关 /api/files，本地回环可降级 PAL）。 */
  onBrowseProjectDirectory?: (dirPath?: string) => Promise<BrowseProjectDirectoryResult>;
  /** 在指定父目录下新建子目录。 */
  onCreateProjectDirectory?: (
    parentPath: string,
    folderName: string,
    options?: { source?: ProjectDirectorySource; lockedRoot?: string | null },
  ) => Promise<ProjectDirectoryMutationResult>;
  /** 重命名已有子目录。 */
  onRenameProjectDirectory?: (
    dirPath: string,
    newName: string,
    options?: { source?: ProjectDirectorySource; lockedRoot?: string | null },
  ) => Promise<ProjectDirectoryMutationResult>;
  /** 刷新指定网关与 Profile 的已核验 `/api/status?profile=<profile>` 能力态。 */
  onRefreshProjectDirectoryCapability?: (options?: {
    gatewayId?: string;
    profile?: string;
  }) => Promise<{ ok: boolean; capabilityProfile?: GatewayCapabilityProfile; message?: string }>;
  /** 触发指定网关重新认证并刷新对应 Profile 状态。 */
  onReauthenticateProjectDirectoryGateway?: (options?: {
    gatewayId?: string;
    profile?: string;
  }) => Promise<{ ok: boolean; capabilityProfile?: GatewayCapabilityProfile; message?: string }>;
  /**
   * 切换 Agent 状态指示器的位置。
   *
   * 【规则】只改表现位置：状态机、文案与动效全部复用，禁止为另一套位置新增状态源。
   */
  onPresenceLayoutChange: (layout: 'stage' | 'dock') => void;
  onFollowUpModeChange?: (mode: FollowUpMode) => void;
  onRefreshProfiles: () => void;
  onOpenBotChat?: (name: string, gatewayId?: string) => void;
  onOpenAgent: (name: string) => void;

  /** 草稿实时写入（局部补丁；壳层负责与持久化快照深比较并清除空草稿）。 */
  onBotDraftChange: (botId: string, patch: Partial<BotDraftState>) => void;
  /** 选择器静止吸附后请求该 BOT 的完整详情（壳层做 160ms 防抖与令牌收敛）。 */
  onSelectBotSettle: (botId: string, gatewayId?: string, options?: { keepDraft?: boolean }) => void;
  /** 原子保存当前草稿（profiles.configure + profiles.set_asset）。失败时草稿必须保留。 */
  onSaveBotConfig: (
    botId: string,
    options?: { confirmExpensive?: boolean },
  ) => Promise<SettingsActionResult>;
  /** 清空当前 BOT 的未保存修改（草稿池与表单一起回到权威快照）。 */
  onResetBotDraft: (botId: string) => void;
  /** 打开新建/克隆向导。 */
  onOpenBotWizard: (mode: 'blank' | 'clone') => void;
  /** 关闭向导（不提交任何内容）。 */
  onCloseBotWizard: () => void;
  /** 向导表单补丁。 */
  onBotWizardDraftChange: (patch: Partial<BotWizardDraft>) => void;
  /** 提交新建/克隆。成功后壳层负责刷新花名册并定位新 BOT。 */
  onSubmitCreateBot: () => Promise<SettingsActionResult>;
  /** 重新拉取花名册（错误态重试 / 手动刷新）。 */
  onRetryBotList: () => void;
  /** 关闭失败横幅（不触碰草稿）。 */
  onDismissBotError: () => void;
  /** 关闭二次确认横幅（"暂不保存"），只清确认态，不动草稿。 */
  onDismissBotConfirm: () => void;
  /** 宿主离场确认：放弃修改 / 保留草稿并离开。 */
  onConfirmBotExit: (choice: 'discard' | 'keep') => void;
  /** 留在当前（取消离场）。 */
  onCancelBotExit: () => void;
  /** BOT 面板注册宿主级脏检查钩子；卸载时传 null 注销。 */
  onRegisterBotDirtyGuard: (guard: (() => boolean) | null) => void;
  onRefreshExtensions: () => void;
  onReloadSkills: () => Promise<SettingsActionResult>;
  /** 拉取 MCP 预设目录（BOT 能力面板与扩展页共用）。 */
  onFetchMcpCatalog?: (
    profile: string,
  ) => Promise<{ ok: boolean; items: McpCatalogItem[]; message?: string }>;
  /** 新增 MCP 服务器（预设或自定义 stdio / HTTP），成功后由壳层刷新能力视图。 */
  onAddMcpServer?: (
    profile: string,
    params: Omit<McpServerAddRpcParams, 'profile'>,
  ) => Promise<SettingsActionResult & { name?: string }>;
  /** 删除已配置的 MCP 服务器。 */
  onRemoveMcpServer?: (profile: string, name: string) => Promise<SettingsActionResult>;
  /** 测试单个 MCP 服务器连通性并返回发现的工具数 / OAuth 提示。 */
  onTestMcpServer?: (
    profile: string,
    name: string,
  ) => Promise<McpTestResultView & { message?: string }>;
  /** 触发 Gateway reload.mcp 热重载（支持 confirm / always / rev 二次确认参数）。 */
  onReloadMcp?: (options?: {
    confirm?: boolean;
    always?: boolean;
    rev?: string | null;
  }) => Promise<McpReloadActionResult>;
  /** 发起 MCP 服务器 OAuth 授权流。 */
  onStartMcpOAuth?: (profile: string, name: string) => Promise<McpOauthStartViewResult>;
  /** 轮询 MCP 服务器 OAuth 授权状态。 */
  onPollMcpOAuth?: (
    profile: string,
    name: string,
    sessionId: string,
  ) => Promise<McpOauthPollViewResult>;
  /** 取消进行中的 MCP 服务器 OAuth 授权流。 */
  onCancelMcpOAuth?: (
    profile: string,
    name: string,
    sessionId: string,
  ) => Promise<SettingsActionResult>;
  /** 使用宿主安全链接打开器唤起外部授权链接。 */
  onOpenExternalUrl?: (url: string) => void;
  /** 浏览或关键词搜索可安装技能目录。 */
  onSearchSkillsHub?: (
    profile: string,
    query: string,
    page?: number,
  ) => Promise<{
    ok: boolean;
    data?: SkillHubSearchResult;
    message?: string;
    skillsError?: ClassifiedSkillsError;
  }>;
  /** 安装技能并尝试热重载技能列表。 */
  onInstallSkill?: (profile: string, name: string) => Promise<SettingsActionResult>;
  /** 读取单个技能的详情与完整 Markdown 内容（优雅预览与原始源码共用）。 */
  onInspectSkill?: (
    profile: string,
    skillName: string,
    fallbackDescription?: string,
  ) => Promise<{ ok: boolean; data?: SkillInspectView; message?: string }>;
  onTestGateway: (draft: GatewayDraft) => void;
  onConnectGateway: (draft: GatewayDraft) => void;
  onDisconnectGateway: () => void;
  onSelectSettingsGateway?: (gatewayId: string) => void;
  onAddGateway?: (draft: GatewayInstanceDraft) => Promise<{ ok: boolean; message?: string; gatewayId?: string }>;
  onUpdateGateway?: (gatewayId: string, draft: GatewayInstanceDraft) => Promise<{ ok: boolean; message?: string }>;
  onRemoveGateway?: (gatewayId: string) => Promise<{ ok: boolean; message?: string }>;
  onSetDefaultGateway?: (gatewayId: string) => Promise<SettingsActionResult>;
  onToggleGatewayEnabled?: (gatewayId: string, enabled: boolean) => Promise<void>;
  onConnectGatewayInstance?: (gatewayId: string) => Promise<void>;
  onDisconnectGatewayInstance?: (gatewayId: string) => void;
  onTestGatewayInstance?: (
    draft: GatewayInstanceDraft,
  ) => Promise<{ ok: boolean; authError?: boolean; message?: string; latency?: number }>;
  onRelayLogin?: (draft: RelayLoginDraft) => Promise<SettingsActionResult>;
  onRelayLogout?: () => Promise<void>;
  onRelayRefreshInstances?: () => Promise<void>;
  onRelayConnectInstance?: (instanceId: string) => Promise<SettingsActionResult & { gatewayId?: string }>;
  onRelayRequestOtp?: (input: {
    controlPlaneUrl?: string;
    email: string;
  }) => Promise<
    SettingsActionResult & { expiresInSec?: number; retryAfterSec?: number; requestTag?: string }
  >;
  onRelayVerifyOtp?: (input: { controlPlaneUrl?: string; email: string; code: string }) => Promise<SettingsActionResult>;
  onRelayCreateBindingCode?: (ttlSec?: number) => Promise<SettingsActionResult & { preAuthKey?: string; expiresAtMs?: number; ttlSec?: number }>;
  onRelayRenameInstance?: (instanceId: string, displayName: string | null) => Promise<SettingsActionResult>;
  onRelayUpdateInstanceRoutes?: (
    instanceId: string,
    endpoints: readonly Partial<RelayEndpointView>[],
    routePolicy?: RelayRoutePolicyView,
  ) => Promise<SettingsActionResult>;
  onRelayUpsertDirectInstance?: (input: {
    installId: string;
    hostname?: string;
    displayName?: string;
    endpoints: readonly Partial<RelayEndpointView>[];
    routePolicy?: RelayRoutePolicyView;
  }) => Promise<SettingsActionResult & { instanceId?: string }>;
  onRelayUnbindInstance?: (instanceId: string) => Promise<SettingsActionResult>;
  onRelayRevokeDevice?: (deviceId: string) => Promise<SettingsActionResult>;
  onRelayDisconnectDevice?: (
    deviceId: string,
  ) => Promise<SettingsActionResult & { status?: number; code?: string; retryAfterSec?: number | null }>;
  onRelayUpdateGatewayAccess?: (
    admittedInstanceIds: readonly string[],
  ) => Promise<SettingsActionResult>;
  onRelayReauthorizeDevice?: () => Promise<SettingsActionResult>;
  onReauthGateway?: (
    gatewayId: string,
    credentials: { username: string; password: string },
    options?: { saveOfflineOnly?: boolean },
  ) => Promise<SettingsActionResult>;
  /** false means the current route was retained, including skipped probes. */
  onReprobeGatewayRoutes?: (gatewayId: string) => Promise<boolean | void> | void;

  /** 切换操作作用的 Agent（删除 / 设为默认 / 登录都作用于它）。 */
  onScopeProfileChange: (profile: string) => void;
  /** 重新装载统一提供商表。 */
  onReloadProviders: () => void;

  /** 探测端点，不落盘。 */
  onProbeEndpoint: (draft: CustomEndpointDraft) => Promise<EndpointProbe>;
  /** 保存端点；`targetProfiles`（或兼容的 `fanOutTo`）指定写入到哪些 BOT。 */
  onSaveEndpoint: (
    draft: CustomEndpointDraft,
    options: { fanOutTo: readonly string[]; targetProfiles?: readonly string[]; makeDefault: boolean },
  ) => Promise<SettingsActionResult & { fanOut?: Array<{ profile: string; displayName: string; ok: boolean; message?: string }> }>;
  /** 删除端点。用户看到一行，删除就是整体删除：壳层会跨所有配过它的 Agent 一起删。 */
  onDeleteEndpoint: (id: string) => Promise<SettingsActionResult>;
  /**
   * 串行切换默认提供商并关闭原提供商：
   * 1. 先通过 `/api/model/set` 把目标 BOT 切到新选定的默认模型；
   * 2. 只有第一步成功后，才移除原提供商在该 BOT 上的配置。
   */
  onSwitchDefaultAndDisableProvider: (params: {
    profile: string;
    disableProviderId: string;
    newProviderId: string;
    newModel: string;
    confirmExpensive?: boolean;
  }) => Promise<SettingsActionResult & { confirmRequired?: boolean; step?: 'switch' | 'disable' }>;
  /**
   * 开启 / 关闭某一个 BOT 对某提供商的访问权限。
   *
   * 【规则】`apiKey` 只在「为未开启该端点的 BOT 开启」且其他成员没有可复用密钥时才需要：
   *   壳层会先尝试从其它成员复制密钥；没有可读来源时返回 `needsKey`，界面再就地展开补密钥条。
   * 【规则】正在被当作当前主模型的 BOT 不允许关闭，壳层会拒绝并给出原因。
   */
  onToggleProviderAgent: (
    providerId: string,
    profile: string,
    nextChecked: boolean,
    apiKey?: string,
  ) => Promise<ToggleProviderAgentResult>;
  /**
   * 把某个 Agent 的主模型切到这个提供商。
   * 【规则】必须带具体模型：一个提供商下有多个模型，主模型槽位只能放一个。
   * 【规则】高价模型网关会要求二次确认；`confirmExpensive` 为真时才真正落盘。
   */
  onActivateProvider: (
    providerId: string,
    model: string,
    confirmExpensive?: boolean,
    target?: SubscriptionTarget,
  ) => Promise<SettingsActionResult & { confirmRequired?: boolean }>;

  /** 登录前固定本次会话的网关、BOT 和提供方。 */
  bindSubscription?: (target: SubscriptionTarget, providerId: string) => Pick<SettingsActions,
    'onStartLogin' | 'onPollLogin' | 'onSubmitLoginCallback' | 'onCancelLogin' | 'onReloadProviders'>;
  onStartLogin: (providerId: string) => Promise<{ ok: boolean; flow?: string; sessionId?: string; userCode?: string; verificationUrl?: string; message?: string }>;
  /** 轮询一次登录会话。 */
  onPollLogin: (providerId: string, sessionId: string) => Promise<{ status: 'pending' | 'approved' | 'failed' | 'cancelled'; message?: string }>;
  /** 提交 PKCE 回调 URL 或授权码。 */
  onSubmitLoginCallback?: (providerId: string, sessionId: string, code: string) => Promise<{ ok: boolean; status?: 'pending' | 'approved' | 'failed' | 'cancelled'; message?: string }>;
  /** 取消登录会话。 */
  onCancelLogin: (sessionId: string) => Promise<void>;
  /** 只退出所选 BOT 持有的凭据，继承此授权的 BOT 可能同时受影响。 */
  onLogoutProvider: (providerId: string, target?: SubscriptionTarget) => Promise<SettingsActionResult>;

  /** 轻量用户提示（复制成功等），不改变任何业务状态。 */
  onNotify: (message: string) => void;
  /** 复制文本，由壳层决定用哪种剪贴板实现。 */
  onCopy: (text: string) => Promise<boolean>;
  /** 按指定 Bot 加载/刷新认知星图与详情（桌面 BOT 面板与移动端共享）。 */
  onLoadLearningGraph?: (profile: string, force?: boolean) => void;
  onLoadLearningDetail?: (id: string, profile?: string) => void;
  onEditLearningNode?: (id: string, content: string, profile?: string) => Promise<{ ok: boolean; message?: string }>;
  onDeleteLearningNode?: (id: string, profile?: string) => Promise<{ ok: boolean; message?: string }>;
  onCheckForUpdates?: () => void;
  onDownloadUpdate?: () => void;
  onInstallUpdate?: () => void;
  onOpenUpdateUrl?: (url: string) => void;
  onCopyAltStoreSource?: (url: string) => void;
  onTelemetryToggle?: (enabled: boolean) => void;
  onTelemetryResetAnonId?: () => void;
  onExportDiagnostics?: () => void;
  onCheckGatewayPluginUpdate?: (gatewayId: string, opts?: { force?: boolean }) => Promise<void>;
  onUpdateGatewayPlugin?: (
    gatewayId: string,
    opts?: { acceptCapabilities?: boolean; force?: boolean },
  ) => Promise<void>;
  onRestartGatewayAfterPluginUpdate?: (gatewayId: string) => Promise<void>;
  onCancelGatewayPluginConfirm?: (gatewayId: string) => void;
  onStartDirectRelayInstall?: (gatewayId: string) => Promise<void>;
  onConfirmDirectRelayInstall?: (
    gatewayId: string,
    opts: { acceptCapabilities?: boolean; force?: boolean },
  ) => Promise<void>;
  onRetryDirectRelayInstall?: (gatewayId: string) => Promise<void>;
  onResetDirectRelayInstall?: (gatewayId: string) => void;
}

const ENDPOINT_KIND_LABEL_KEYS: Record<RelayEndpointView['kind'], I18nKey> = {
  lan: 'settings.gatewayAddressKindLan',
  tailscale: 'settings.gatewayAddressKindTailscale',
  public: 'settings.gatewayAddressKindPublic',
  'custom-direct': 'settings.gatewayAddressKindCustom',
};

/** 将直连端点内部枚举 `kind` 映射为本地化展示名称的 i18n key。 */
export function endpointKindLabelKey(kind: RelayEndpointView['kind']): I18nKey {
  return ENDPOINT_KIND_LABEL_KEYS[kind] ?? 'settings.gatewayAddressKindCustom';
}

/** 网关行统一路由图标种类（全界面严格收敛为 4 种，与颜色/状态点正交）。 */
export type GatewayRouteIconKind = 'relay' | 'lan' | 'tailscale' | 'public';

export interface GatewayStatusVisual {
  dotClass: string;
  dotPulse?: boolean;
  labelKey: I18nKey;
}

/** 统一映射网关连接状态点样式与文案键，供列表、顶部 ScopeBar 与管理页共用。 */
export function resolveGatewayStatusVisual(status: SettingsGatewayStatus): GatewayStatusVisual {
  switch (status) {
    case 'connected':
      return { dotClass: 'bg-success', labelKey: 'settings.gatewayConnected' };
    case 'connecting':
      return { dotClass: 'bg-warning', dotPulse: true, labelKey: 'settings.gatewayConnecting' };
    case 'auth_error':
      return { dotClass: 'bg-destructive', labelKey: 'settings.gatewayStatusAuthError' };
    case 'disabled':
      return { dotClass: 'hf-gw-status-dot--disabled', labelKey: 'settings.gatewayStatusDisabled' };
    case 'offline':
    default:
      return { dotClass: 'hf-gw-status-dot--offline', labelKey: 'settings.gatewayDisconnected' };
  }
}

function findMatchedGatewayEndpoint(item: SettingsGatewayItem): RelayEndpointView | undefined {
  const normalize = (u?: string): string => (u || '').trim().replace(/\/+$/, '').toLowerCase();
  const targetUrl = normalize(item.activeEndpointUrl) || normalize(item.url);
  const endpoints = item.endpoints ?? [];
  return (
    (targetUrl ? endpoints.find((ep) => normalize(ep.url) === targetUrl) : undefined) ??
    (endpoints.length === 1 ? endpoints[0] : undefined)
  );
}

/** 解析网关当前通道的图标类型（Cloud / Wifi / Network / Globe）。 */
export function resolveGatewayRouteIconKind(item: SettingsGatewayItem): GatewayRouteIconKind {
  const effectiveRouteKind = item.activeRouteKind ?? item.routeKind;
  if (effectiveRouteKind === 'relay') {
    return 'relay';
  }
  const matchedEp = findMatchedGatewayEndpoint(item);
  if (matchedEp?.kind === 'tailscale') {
    return 'tailscale';
  }
  if (matchedEp?.kind === 'lan' || effectiveRouteKind === 'lan') {
    return 'lan';
  }
  return 'public';
}

/** 解析网关当前正在使用的连接通道展示信息（供列表卡片与管理页共用）。 */
export function resolveActiveRouteInfo(item: SettingsGatewayItem): {
  isRelay: boolean;
  iconKind: GatewayRouteIconKind;
  customLabel?: string;
  labelKey: I18nKey;
} {
  const effectiveRouteKind = item.activeRouteKind ?? item.routeKind;
  if (effectiveRouteKind === 'relay') {
    return { isRelay: true, iconKind: 'relay', labelKey: 'settings.gatewayActiveRelay' };
  }
  const matchedEp = findMatchedGatewayEndpoint(item);
  const iconKind: GatewayRouteIconKind =
    matchedEp?.kind === 'tailscale'
      ? 'tailscale'
      : matchedEp?.kind === 'lan' || effectiveRouteKind === 'lan'
        ? 'lan'
        : 'public';
  const customLabel = matchedEp?.label?.trim();
  if (customLabel) {
    return { isRelay: false, iconKind, customLabel, labelKey: 'settings.gatewayActiveDirect' };
  }
  if (matchedEp && matchedEp.kind !== 'custom-direct') {
    return { isRelay: false, iconKind, labelKey: endpointKindLabelKey(matchedEp.kind) };
  }
  if (effectiveRouteKind === 'lan') {
    return { isRelay: false, iconKind: 'lan', labelKey: 'settings.gatewayActiveLan' };
  }
  return { isRelay: false, iconKind, labelKey: 'settings.gatewayActiveDirect' };
}
