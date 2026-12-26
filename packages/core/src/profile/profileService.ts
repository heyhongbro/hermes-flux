/**
 * Dedicated Bot Profile & Canonical Forever Chat Controller
 * (packages/core/src/profile/profileService.ts)
 *
 * 设计意图 (Why):
 *   专职数字员工（Dedicated Bot）不同于临时草稿或通用会话。
 *   每个 Bot 拥有专属人格（SOUL.md）、专属技能工具集以及独立的长效私聊记忆（MEMORY.md）。
 *   为了在全平台统一纳管 Bot 档案与终生主工位（Canonical Forever Chat），
 *   必须将该纯逻辑层沉淀在 packages/core，面向 Web / Mobile / Desktop 完全同构共享。
 *
 * 防范的历史坑 (Pitfall):
 *   1. 记忆污染（Memory Poisoning）：严禁将群聊研讨或临时旁聊的交互记录回写到单个 Bot 的 MEMORY.md 中。
 *      规范强制铁律：仅允许 Bot 的唯一主工位（Forever Chat）更新长期私聊记忆。
 *   2. 主工位漂移与误删：Forever Chat 底层固定标题为 'Bot Chat' 且 hidden=1，前端必须标记
 *      is_forever_chat=true，受物理保护，绝对禁止被普通列表软删除或归档。
 *   3. 租户混淆：切换 Bot 时保持本地 Multi-Profile 缓存，避免频繁全量重刷。
 *
 * 约束与规则 (Rules):
 *   - 纯 TypeScript 实现，零宿主 API 或 DOM 依赖。
 // gate-degrade: set_hidden 失败不改变会话可用性，主工位已在创建时带 hidden=true
 *   - 显式失败（Failure Is Not Empty）：网络或网关报错必须显式向上抛出，严禁 catch 空数组。
 */

import type {
  AgentProfile,
  AgentProfileDetail,
  ProfilesListResult,
  ProfilesDescribeParams,
  ProfilesDescribeResult,
  ProfilesCreateParams,
  ProfilesCreateResult,
  ProfilesConfigureParams,
  ProfilesConfigureResult,
  ProfilesGetAssetParams,
  ProfilesGetAssetResult,
  ProfilesSetAssetParams,
  ProfilesSetAssetResult,
  SessionListResult,
  SessionItemPayload,
  IRpcCaller,
} from '../rpc/types.js';
import { coreT } from '../i18n/coreMessages.js';
import { readSessionHandles, defaultSessionHandleRegistry, type SessionHandleRegistry } from '../session/sessionRegistry.js';
import { normalizeAgentProfile } from '../rpc/profileNormalize.js';
import { extractInstallId } from '../rpc/gatewayProtocol.js';
import { parseBotDetail, type BotDetailData, type BotIdentityHint } from './botManagement.js';

/** 旧编辑器兼容字段 + 新面板需要的配置域。 */
export interface ProfileConfigurePatch extends Partial<AgentProfileDetail> {
  provider?: string;
  uiMeta?: Record<string, unknown>;
  disabledSkills?: string[];
  enabledToolsets?: string[];
  enabledMcpServers?: string[];
}

export interface ForeverChatDescriptor {
  sessionId: string;
  botProfile: string;
  title: string;
  isForeverChat: true;
  createdAt: number;
}

export class ProfileService {
  private readonly handleRegistry: SessionHandleRegistry;

  constructor(options?: { handleRegistry?: SessionHandleRegistry }) {
    this.handleRegistry = options?.handleRegistry ?? defaultSessionHandleRegistry;
  }

  /**
   * 内存级 Profile 缓存，避免重复高频调用 profiles.list
   */
  private profileCache = new Map<string, AgentProfile>();

  /**
   * 缓存各 Bot 对应的唯一 Forever Chat ID：botProfile -> ForeverChatDescriptor
   */
  private foreverChatCache = new Map<string, ForeverChatDescriptor>();
  private foreverChatInFlight = new Map<string, Promise<ForeverChatDescriptor>>();
  private foreverChatEpoch = 0;

  /** 最近一次从 `profiles.list` 捕获到的网关实例稳定 ID (`install_id`) */
  private lastInstallId: string | undefined;

  public getLastInstallId(): string | undefined {
    return this.lastInstallId;
  }

  /**
   * 拉取所有专职 Bot 列表
   */
  public async listProfiles(bridge: IRpcCaller, forceRefresh = false): Promise<AgentProfile[]> {
    if (!forceRefresh && this.profileCache.size > 0) {
      return Array.from(this.profileCache.values());
    }

    const res = await bridge.request<ProfilesListResult>('profiles.list');
    if (!res || !Array.isArray(res.profiles)) {
      throw new Error(coreT('org.invalidProfilesResp'));
    }

    const installId = extractInstallId(res);
    if (installId) {
      this.lastInstallId = installId;
    }

    // 归一化只做一次，且与 client.listProfiles() 共用同一实现：
    // 否则两条路径会给出不同形状，ui_meta 这类透传字段在其中一条上静默消失。
    const normalized = res.profiles.map((p) => normalizeAgentProfile(p));

    this.profileCache.clear();
    for (const p of normalized) {
      this.profileCache.set(p.name, p);
    }
    return normalized;
  }

  /**
   * 获取指定 Bot 的详细档案（System Prompt / Tools / 沙箱路径）
   *
   * 【保留原因】旧调用路径仍按 AgentProfileDetail 消费；新 BOT 面板一律走 `describeBot`，
   *   两者共用同一份 `parseBotDetail` 解析，避免出现两套字段口径。
   */
  public async describeProfile(name: string, bridge: IRpcCaller): Promise<AgentProfileDetail> {
    if (!name || typeof name !== 'string') {
      throw new Error('Profile name is mandatory for describeProfile');
    }

    const res = await bridge.request<ProfilesDescribeResult, ProfilesDescribeParams>(
      'profiles.describe',
      { name }
    );
    const legacy = res?.profile && typeof res.profile === 'object'
      ? (res.profile as Record<string, unknown>)
      : null;
    const legacyTools = Array.isArray(legacy?.tools)
      ? legacy.tools.filter((tool): tool is string => typeof tool === 'string')
      : [];
    const profileDetail: AgentProfileDetail | null = legacy
      ? {
          name: typeof legacy.name === 'string' ? legacy.name : name,
          displayName: typeof legacy.displayName === 'string' ? legacy.displayName : name,
          description: typeof legacy.description === 'string' ? legacy.description : undefined,
          soulContent: typeof legacy.systemPrompt === 'string' ? legacy.systemPrompt : undefined,
          systemPrompt: typeof legacy.systemPrompt === 'string' ? legacy.systemPrompt : undefined,
          tools: legacyTools,
        }
      : res?.name
        ? {
            name: res.name,
            displayName: res.name,
            description: res.description,
            soulContent: res.soul,
            systemPrompt: res.soul,
            model: typeof res.model === 'string' ? res.model : res.model?.default,
            tools: Array.isArray(res.toolsets)
              ? res.toolsets.map((toolset) => toolset.name)
              : [],
          }
        : null;

    if (!profileDetail) {
      throw new Error(coreT('profile.notFound', { name }));
    }
    return profileDetail;
  }

  /**
   * 查询 BOT 面板需要的权威详情。
   *
   * 【设计意图】真实 `profiles.describe` 返回 `{ name, description, soul, model: {provider, default},
   *   skills, toolsets, mcp_servers }`。能力清单必须带 enabled / label / tool_count，
   *   否则界面无法表达"哪些能力被关掉"，保存时会把用户的真实配置覆盖成空数组。
   *
   * 【规则】响应里没有任何可识别字段时显式抛出"未找到"，不得伪装成空详情。
   */
  public async describeBot(
    name: string,
    bridge: IRpcCaller,
    hint: Omit<BotIdentityHint, 'id'>,
  ): Promise<BotDetailData> {
    if (!name || typeof name !== 'string') {
      throw new Error('Profile name is mandatory for describeBot');
    }
    const res = await bridge.request<ProfilesDescribeResult, ProfilesDescribeParams>(
      'profiles.describe',
      { name }
    );
    const hasPayload = Boolean(
      res &&
        (res.name ||
          res.profile ||
          res.description ||
          res.soul ||
          Array.isArray(res.skills) ||
          Array.isArray(res.toolsets) ||
          Array.isArray(res.mcp_servers)),
    );
    if (!hasPayload) {
      throw new Error(coreT('profile.notFound', { name }));
    }
    return parseBotDetail(res, { ...hint, id: name });
  }

  /**
   * 动态创建专职 Bot
   */
  public async createProfile(
    params: ProfilesCreateParams,
    bridge: IRpcCaller
  ): Promise<ProfilesCreateResult> {
    if (!params.name || typeof params.name !== 'string') {
      throw new Error('Bot profile name cannot be empty');
    }

    const res = await bridge.request<ProfilesCreateResult, ProfilesCreateParams>(
      'profiles.create',
      params
    );
    // 刷新本地缓存
    await this.listProfiles(bridge, true);
    return res;
  }

  /**
   * 更新配置专职 Bot 属性（旧入口）。
   *
   * 【契约依据】ProfilesConfigureParams 是**扁平字段**（description / soul / model / ...），
   * 不存在整包 `patch`；结果字段是 `ok/applied`，不是 `success`。
   *
   * 【防范的历史坑】曾发送 `{ name, patch }` → 网关 4000；
   * 且用 `res.success` 判定，真实返回 `ok` 时永远得到 false。
   */
  public async configureProfile(
    name: string,
    patch: ProfileConfigurePatch,
    bridge: IRpcCaller
  ): Promise<boolean> {
    const params: ProfilesConfigureParams = { name };
    if (patch.description !== undefined) params.description = patch.description;
    if (patch.soulContent !== undefined) params.soul = patch.soulContent;
    if (patch.model !== undefined) params.model = patch.model;
    if (patch.provider !== undefined) params.provider = patch.provider;
    if (patch.disabledSkills !== undefined) params.disabled_skills = patch.disabledSkills;
    if (patch.enabledToolsets !== undefined) params.enabled_toolsets = patch.enabledToolsets;
    if (patch.enabledMcpServers !== undefined) params.enabled_mcp_servers = patch.enabledMcpServers;
    if (patch.uiMeta !== undefined) {
      params.ui_meta = patch.uiMeta;
    } else if (patch.displayName !== undefined) {
      params.ui_meta = {
        'hermes-bots': {
          title: patch.displayName,
        },
      };
    }

    const res = await this.configureBot(params, bridge);
    const ok = res?.ok === true;
    if (ok) {
      await this.listProfiles(bridge, true);
    }
    return ok;
  }

  /**
   * 直接提交一份 `profiles.configure` 参数。
   * 【设计意图】BOT 面板的保存需要一次写入多个配置域（身份、模型、灵魂、能力矩阵），
   *   由 core 统一发起，避免壳层把 RPC 细节散落回 renderer。
   */
  public async configureBot(
    params: ProfilesConfigureParams,
    bridge: IRpcCaller
  ): Promise<ProfilesConfigureResult> {
    if (!params?.name) throw new Error('Bot profile name is mandatory for configureBot');
    return bridge.request<ProfilesConfigureResult, ProfilesConfigureParams>(
      'profiles.configure',
      params
    );
  }

  /**
   * 获取 Bot 头像/资产 (profiles.get_asset)
   *
   * 【设计意图 (Why)】
   * 网关对入参执行 Pydantic 严格模式（extra='forbid'），只接受 `{ name, asset }` 两个字段。
   *
   * 【防范的历史坑 (Pitfall)】
   * 曾同时传 `asset` 与 `key`，网关直接返回
   * `4000 invalid params: key: Extra inputs are not permitted`；
   * 而下方 catch 又静默返回 null，导致所有 Bot 头像永远拉不到、界面退回几何图腾，
   * 表现为"头像一直是老的"。此类契约错误绝不允许被吞成"无数据"。
   *
   * 【规则 (Rules)】
   * - 请求体只允许 `{ name, asset }`；
   * - 仅在网关明确 `found === false`（确实未上传资产）时返回 null；
   * - 任何 RPC 异常必须向上抛出，由调用方决定降级策略，严禁伪造成空。
   */
  public async getAsset(name: string, key: string, bridge: IRpcCaller): Promise<string | null> {
    if (!name) return null;
    const res = await bridge.request<ProfilesGetAssetResult, ProfilesGetAssetParams>(
      'profiles.get_asset',
      { name, asset: key || 'avatar' }
    );
    if (!res) return null;
    if (res.found === false) return null;
    return res.data || res.asset_base64 || res.avatar || null;
  }

  /**
   * 设置 Bot 头像/资产
   *
   * 【契约依据】ProfilesSetAssetParams: { profile?, name, asset, data, clear? }
   * 【防范的历史坑】曾传 `key` 与 `base64`，网关直接 4000 Extra inputs are not permitted。
   * 【恢复默认】清除自定义头像必须显式 `clear: true`；只传空 data 在部分网关版本上不会删除资产。
   */
  public async setAsset(
    name: string,
    asset: string,
    data: string,
    bridge: IRpcCaller,
    options?: { clear?: boolean },
  ): Promise<boolean> {
    const params: ProfilesSetAssetParams = { name, asset, data };
    if (options?.clear) params.clear = true;
    const res = await bridge.request<ProfilesSetAssetResult, ProfilesSetAssetParams>(
      'profiles.set_asset',
      params
    );
    // 契约：{ ok, asset, size, removed }；兼容早期网关的 success
    return res.ok === true || res.success === true || (options?.clear === true && res.removed != null);
  }

  /**
   * 核心不变量：获取或初始化 Bot 的终身唯一主工位 (Canonical Forever Chat)
   *
   * 设计意图 (Why):
   *   专职 Bot 的个人深聊与长期认知沉淀全部在主工位发生。
   *   底层数据库中标题固定为 'Bot Chat' 且 hidden=1。
   *   若不存在则调用 session.create 自动创建并置为 hidden。
   */
  public async getOrCreateForeverChat(
    botProfile: string,
    bridge: IRpcCaller
  ): Promise<ForeverChatDescriptor> {
    if (!botProfile) {
      throw new Error('Bot profile name is mandatory to resolve Forever Chat');
    }

    const cached = this.foreverChatCache.get(botProfile);
    if (cached) {
      return cached;
    }

    const inFlight = this.foreverChatInFlight.get(botProfile);
    if (inFlight) {
      return inFlight;
    }

    const epoch = this.foreverChatEpoch;
    const pending = this.resolveOrCreateForeverChat(botProfile, bridge, epoch);
    this.foreverChatInFlight.set(botProfile, pending);
    try {
      return await pending;
    } finally {
      if (this.foreverChatInFlight.get(botProfile) === pending) {
        this.foreverChatInFlight.delete(botProfile);
      }
    }
  }

  private async resolveOrCreateForeverChat(
    botProfile: string,
    bridge: IRpcCaller,
    epoch: number
  ): Promise<ForeverChatDescriptor> {
    // 1. 查询该 Bot 名下的全部会话（包含 hidden=1）
    // 严禁吞掉网络异常：失败必须显式抛出，防止网关瞬断时把已有 Bot Chat 误判为不存在而重复分裂创建
    const listRes = await bridge.request<SessionListResult>('session.list', {
      profile: botProfile,
      include_hidden: true,
    });
    const sessions: SessionItemPayload[] = Array.isArray(listRes?.sessions)
      ? listRes.sessions
      : Array.isArray(listRes?.data)
      ? listRes.data
      : [];

    const found = sessions.find((s) => s.title === 'Bot Chat');
    const descriptor: ForeverChatDescriptor = found
      ? {
          sessionId: found.id,
          botProfile,
          title: 'Bot Chat',
          isForeverChat: true,
          createdAt: typeof found.created_at === 'number' ? found.created_at : Date.now(),
        }
      : await this.createAndRegisterForeverChat(botProfile, bridge);
    if (this.foreverChatEpoch === epoch) {
      this.foreverChatCache.set(botProfile, descriptor);
    }
    return descriptor;
  }

  private async createAndRegisterForeverChat(
    botProfile: string,
    bridge: IRpcCaller
  ): Promise<ForeverChatDescriptor> {
    // 3. 不存在时自动为该 Bot 建立终身主工位
    // 契约依据：SessionCreateParams 不含 system_prompt（人格由 profile 的 SOUL 决定），
    // 但支持 hidden，可在创建时直接标记隐藏，避免污染普通会话列表。
    // 【关键修复：双 ID 语义】：session.create 返回 session_id (实时短 ID) 与 stored_session_id (持久化长 ID)。
    // 终身主工位必须以 storedId 作为永久会话 ID，同时将 (storedId, liveId) 登记至句柄表，
    // 严禁误用实时短 ID 作为会话主键导致后续 session.resume 报 4001 session not found。
    const createRes = await bridge.request<Record<string, unknown>>('session.create', {
      title: 'Bot Chat',
      profile: botProfile,
      hidden: true,
    });
    const handles = readSessionHandles(createRes);
    const sessionId = handles?.storedId || (typeof createRes?.stored_session_id === 'string' ? createRes.stored_session_id : '') || (typeof createRes?.session_id === 'string' ? createRes.session_id : '');
    if (!sessionId) {
      throw new Error(coreT('profile.stationCreateFailed', { profile: botProfile }));
    }
    if (handles) {
      this.handleRegistry.register(handles);
    }

    // 4. 将其标记为 hidden 避免在普通旁聊列表中混排
    try {
      await bridge.request('session.set_hidden', { session_id: sessionId, hidden: true, profile: botProfile });
    } catch (err) {
      // gate-degrade: 主工位创建时已带 hidden=true，这里只是二次保险；失败不影响会话可用性
      // 但仍要留下证据，避免"以为隐藏了其实没隐藏"
      console.warn('[ProfileService] session.set_hidden failed for forever chat', err);
    }

    return {
      sessionId,
      botProfile,
      title: 'Bot Chat',
      isForeverChat: true,
      createdAt: Date.now(),
    };
  }

  /**
   * 检验是否允许向该 Bot 的 MEMORY.md 提交认知经验落盘
   * 【记忆防毒化规则】：仅允许主工位（isForeverChat=true）写入长效记忆
   */
  public canCommitLongTermMemory(descriptor: { isForeverChat?: boolean }): boolean {
    return Boolean(descriptor.isForeverChat);
  }

  /**
   * 仅失效指定 Bot 的主工位缓存，避免清掉同网关其他 Bot 的缓存与在途请求。
   */
  public invalidateForeverChat(botProfile: string): void {
    if (!botProfile) return;
    const lower = botProfile.toLowerCase();
    this.foreverChatCache.delete(botProfile);
    this.foreverChatInFlight.delete(botProfile);
    if (lower !== botProfile) {
      this.foreverChatCache.delete(lower);
      this.foreverChatInFlight.delete(lower);
    }
  }

  /**
   * 清除本地缓存
   */
  public clearCache(): void {
    this.foreverChatEpoch += 1;
    this.profileCache.clear();
    this.foreverChatCache.clear();
    this.foreverChatInFlight.clear();
  }
}
