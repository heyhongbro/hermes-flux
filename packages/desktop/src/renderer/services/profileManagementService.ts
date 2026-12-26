/**
 * Hermes Flux 数字员工与 Profile 管理服务（Profile Management Service）
 *
 * 【设计意图 (Why)】
 *   将 Agent Profile 列表拉取、定时静默轮询、头像资产多级缓存与持久化、
 *   Bot 终身主工位（Forever Chat）并发预热、主工位 0ms 秒开切换（openBotChat）、
 *   以及全局 Profile 切换彻底从 index.ts 中解耦。
 *   使数字员工领域模型与主工位状态机脱离 DOM 运行，具备可单测性与单向依赖纯度。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 主工位预取时序：主工位预取（warmBotForeverChats）必须与头像拉取并行启动，
 *      任意一个头像请求慢或挂起绝不能阻塞 Forever Chat 缓存，否则首次点击 Agent 会掉回冷路径；
 *   2. 头像缓存与预取陷阱：严禁把预取放在头像缓存早退之后，否则第二次启动起预取被跳过；
 *   3. 终身主工位 0ms 瞬间秒开：内存缓存持有 Forever Chat ID 时瞬间切入；冷路径探查前必须先清空视口
 *      并置 messagesPhase = 'loading'，避免出现"新 Bot 标题 + 旧会话内容"闪烁并置；
 *   4. openBotChat 失败回退：冷路径解析失败时必须完整回退至进入前的焦点与 Profile，
 *      绝不能将用户困在空白工位或导致侧边栏选中错配；
 *   5. runGuarded 代际守卫：在异步拉取期间若用户已切换到其他 Bot 或会话，坚决丢弃迟到响应；
 *   6. 头像归属：`profiles.get_asset` 只允许发往 Profile 的归属网关。归属网关离线时跳过并保留
 *      缓存，严禁借聚焦网关的客户端求证（会把 A 的资产当成 B 的权威答复覆盖 B 的缓存）；
 *   7. 头像不挡列表：头像补拉是后台任务，`fetchProfiles` 不得 await 它，会话拓扑对账必须先执行。
 *
 * 【约束与规则 (Rules)】
 *   1. 单向依赖：严禁反向 import index.js，所有外部状态读写与 UI 渲染通过 ProfileManagementDeps 注入；
 *   2. 严格类型约束：0 TS 报错，严禁使用 `as any`；
 *   3. 零文本写死：通知、错误提示通过 deps.t 国际化输出；
 *   4. 身份必须是 `gatewayId + name`：同名 Bot 跨网关共存时，缓存键、列表回填与会话行回填
 *      一律按网关隔离；无作用域的全局缓存键在多网关下归属不明，不得当作任一网关的权威值。
 */

import {
  resolveScopedBotRuntimeKey,
  resolveScopedEntityRuntimeKey,
  type AppState,
} from '../state/appState.js';
import {
  type HermesGatewayClient,
  type AgentProfile,
  type FluxLogger,
  type GuardedRunLogger,
  type NormalizedSession,
  type SessionHandleRegistry,
  ProfileService,
  applyEnteredRead,
  botActivityKey,
  cleanMessageSnippet,
  normalizeTimestamp,
  runGuarded,
} from '@hermes-flux/core';
import type { I18nKey, MessageViewModel } from '@hermes-flux/ui';
import { profilesDiffer } from '../profileRefresh.js';
import type { BotActivityStore } from '../persistence/botActivityStore.js';
import { extractWarmMessageSummary } from './botWarmHistoryHelper.js';

export type ProfileAnchorCapturer = () => unknown;

export interface ProfileManagementDeps {
  readonly getState: () => AppState;
  readonly getGatewayClient: () => HermesGatewayClient | null;
  readonly getClientForGateway?: (gatewayId?: string) => HermesGatewayClient | null;
  readonly getSessionHandleRegistryForGateway?: (gatewayId?: string) => SessionHandleRegistry;
  readonly onActiveFocusChanged?: () => void;
  readonly onRekeyConversationScope?: (fromScopeKey: string, toScopeKey: string) => void;
  readonly render: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly describeRpcError: (error: unknown) => string;
  readonly botActivityStore: BotActivityStore;
  readonly unreadBotNames: Set<string>;
  readonly activityTransitionTracker: { clear(type: 'bot' | 'group' | 'session', id: string): void };
  readonly sessionMessagesCache: Map<string, MessageViewModel[]>;
  readonly syncProfileLastMessages: () => void;
  readonly applyColdStartFocus: () => Promise<void>;
  readonly cancelColdStartFocus: () => void;
  readonly fetchSessions: () => Promise<void>;
  readonly fetchModelOptions: (options?: { clearNotice?: boolean }) => Promise<void>;
  readonly selectSession: (sessionId: string, options?: { preserveFocus?: boolean; botName?: string; gatewayId?: string }) => Promise<void>;
  readonly openGroupRoom: (roomId: string, gatewayId?: string) => Promise<void>;
  readonly restoreComposerFocus: () => void;
  readonly disarmRollbackOnLeave: () => void;
  readonly persistAgentsToCache: (profiles: AgentProfile[]) => void;
  readonly persistAvatarCache: () => void;
  readonly profileAvatarCache?: Map<string, string>;
  readonly botForeverChatCache?: Map<string, string>;
  readonly nextLoadMessagesGeneration: () => number;
  readonly getCurrentLoadMessagesGeneration: () => number;
  readonly onProfilesFetched?: (profiles: AgentProfile[]) => void;
  readonly logSession?: Pick<FluxLogger, 'debug'> | GuardedRunLogger;
  readonly setPendingScrollToBottom?: (pending: boolean) => void;
  readonly onMultiGatewayRefresh?: () => Promise<void>;
  readonly getConnectedGatewayClients?: () => Array<{ gatewayId: string; client: HermesGatewayClient }>;
  readonly setSlotProfiles?: (gatewayId: string, profiles: AgentProfile[]) => void;
  readonly mutateSlotProfiles?: (
    gatewayId: string,
    updater: (prev: AgentProfile[]) => AgentProfile[],
  ) => void;
  readonly mutateSlotSessions?: (
    gatewayId: string,
    updater: (prev: NormalizedSession[]) => NormalizedSession[],
  ) => void;
  captureStreamAnchor?: ProfileAnchorCapturer;
}

export interface ProfileManagementService {
  readonly botForeverChatCache: Map<string, string>;
  readonly profileAvatarCache: Map<string, string>;
  syncSessionBotDisplayNames(profiles: AgentProfile[]): void;
  fetchProfiles(options?: { refresh?: boolean }): Promise<void>;
  refreshAvatars(gatewayId?: string): Promise<void>;
  warmBotForeverChats(list: AgentProfile[], client: HermesGatewayClient | null): Promise<void>;
  warmGatewayForeverChats(gatewayId: string): Promise<void>;
  startProfileAutoRefresh(): void;
  stopProfileAutoRefresh(): void;
  refreshProfilesFromServer(): Promise<void>;
  switchProfile(name: string): Promise<void>;
  openBotChat(botProfile: string, gatewayId?: string): Promise<void>;
}

export function createProfileManagementService(deps: ProfileManagementDeps): ProfileManagementService {
  const profileServicesByGateway = new Map<string, ProfileService>();
  const resolveProfileService = (gatewayId?: string): ProfileService => {
    const key = gatewayId || '';
    let svc = profileServicesByGateway.get(key);
    if (!svc) {
      svc = new ProfileService({
        handleRegistry: deps.getSessionHandleRegistryForGateway?.(gatewayId),
      });
      profileServicesByGateway.set(key, svc);
    }
    return svc;
  };
  const botForeverChatCache = deps.botForeverChatCache ?? new Map<string, string>();
  const profileAvatarCache = deps.profileAvatarCache ?? new Map<string, string>();

  const isSingleGateway = (): boolean => (deps.getState().gatewayCount ?? 1) < 2;

  const avatarCacheKey = (name: string, gatewayId?: string): string => {
    const clean = name.trim().toLowerCase();
    return gatewayId ? `${gatewayId}:${clean}` : clean;
  };
  const readCachedAvatar = (name?: string, gatewayId?: string): string | undefined => {
    if (!name) return undefined;
    if (gatewayId) {
      return profileAvatarCache.get(avatarCacheKey(name, gatewayId));
    }
    return profileAvatarCache.get(name.trim().toLowerCase());
  };
  /** 写入头像缓存；返回是否真正改变了缓存内容（等值刷新不应触发落盘）。 */
  const writeCachedAvatar = (
    p: Pick<AgentProfile, 'name' | 'displayName'>,
    url: string,
    gatewayId?: string,
  ): boolean => {
    const keys = [avatarCacheKey(p.name, gatewayId)];
    if (p.displayName) keys.push(avatarCacheKey(p.displayName, gatewayId));
    let changed = false;
    for (const key of keys) {
      if (profileAvatarCache.get(key) === url) continue;
      profileAvatarCache.set(key, url);
      changed = true;
    }
    return changed;
  };
  /**
   * 删除头像缓存；返回是否真的删掉了条目。
   * 【规则】网关作用域键只删自己的；无作用域的全局键在多网关下归属不明，
   *   可能属于另一台网关的同名 Bot，严禁顺手清掉。
   *   单网关下解析器会回退全局键，因此必须连带清理由本网关维护的全局键。
   */
  const deleteCachedAvatar = (
    p: Pick<AgentProfile, 'name' | 'displayName'>,
    gatewayId?: string,
  ): boolean => {
    const names = new Set<string>();
    const addName = (name?: string): void => {
      const clean = name?.trim().toLowerCase();
      if (clean) names.add(clean);
    };
    addName(p.name);
    addName(p.displayName);
    const keys = new Set<string>();
    for (const name of names) {
      keys.add(avatarCacheKey(name, gatewayId));
      // 单网关解析器会回退全局键，必须一起清；多网关的全局键归属不明，保留。
      if (gatewayId && isSingleGateway()) keys.add(name);
    }
    let changed = false;
    for (const key of keys) {
      if (profileAvatarCache.delete(key)) changed = true;
    }
    return changed;
  };

  /**
   * 解析头像请求的归属客户端。
   * 【规则】Profile 一旦带有 gatewayId，其头像请求只能发往该网关；该网关离线/未连接
   *   （解析为 null）时直接跳过并保留缓存。多网关下严禁退回聚焦网关的客户端，
   *   否则 A 的资产会被当成 B 的权威答复覆盖 B 的缓存。
   *   无归属网关（单网关旧装配）才允许使用注入的兜底客户端。
   */
  const resolveScopedProfileClient = (
    profile: AgentProfile,
    fallbackClient: HermesGatewayClient | null,
  ): HermesGatewayClient | null => {
    if (profile.gatewayOffline === true) return null;
    if (!profile.gatewayId) return fallbackClient;
    return deps.getClientForGateway ? deps.getClientForGateway(profile.gatewayId) : null;
  };
  const resolveAvatarClient = resolveScopedProfileClient;

  const isSameProfileIdentity = (
    a: Pick<AgentProfile, 'name' | 'gatewayId'>,
    b: Pick<AgentProfile, 'name' | 'gatewayId'>,
  ): boolean => a.name === b.name && (a.gatewayId ?? '') === (b.gatewayId ?? '');

  /**
   * 会话行是否属于该 Profile。
   * 【规则】多网关按 gatewayId 严格隔离同名 Bot；单网关允许一侧缺省作用域，
   *   保持既有“无前缀会话也能回填头像”的行为。
   */
  const sessionBelongsToProfile = (session: AppState['sessions'][number], profile: AgentProfile): boolean => {
    const sameGateway = (session.gatewayId ?? '') === (profile.gatewayId ?? '')
      || (isSingleGateway() && (!session.gatewayId || !profile.gatewayId));
    if (!sameGateway) return false;
    // displayName 不是身份，两个 Bot 可同名。会话行只按 botName 回填。
    return session.botName === profile.name;
  };

  /** 一次头像复核的最小执行单元。gatewayId 是缓存作用域，client 是归属网关客户端。 */
  interface AvatarRefreshTarget {
    readonly profile: AgentProfile;
    readonly gatewayId?: string;
    readonly client: HermesGatewayClient;
    readonly cachedPlaceholder: boolean;
  }

  /** 同一 Bot 的并发复核必须合并成一次 RPC，避免槽位更新与 fetchProfiles 双开。 */
  const avatarTasksInFlight = new Map<string, Promise<void>>();
  const avatarIdentityKey = (profile: AgentProfile, gatewayId?: string): string =>
    `${profile.gatewayId || gatewayId || ''}::${profile.name}`;

  const planAvatarRefreshes = (
    list: readonly AgentProfile[],
    placeholders: ReadonlySet<AgentProfile>,
    fallbackClient: HermesGatewayClient | null,
  ): AvatarRefreshTarget[] => {
    const activeGatewayId = deps.getState().activeGatewayId;
    const targets: AvatarRefreshTarget[] = [];
    for (const p of list) {
      if (p.avatar && !placeholders.has(p)) continue;
      const gatewayId = p.gatewayId || activeGatewayId;
      const client = resolveAvatarClient(p, fallbackClient);
      // 归属网关离线/未连接：保留缓存占位，绝不改用其他网关的客户端求证。
      if (!client) continue;
      targets.push({ profile: p, gatewayId, client, cachedPlaceholder: placeholders.has(p) });
    }
    return targets;
  };

  const runAvatarRefresh = async (target: AvatarRefreshTarget): Promise<void> => {
    const { profile: p, gatewayId, client, cachedPlaceholder } = target;
    try {
      const assetBase64 = await resolveProfileService(gatewayId).getAsset(p.name, 'avatar', client);
      const currentProfiles = deps.getState().profiles.filter((q) => isSameProfileIdentity(q, p));
      const currentSessions = deps.getState().sessions.filter((s) => sessionBelongsToProfile(s, p));
      const nextAvatar = assetBase64
        ? (assetBase64.startsWith('data:') ? assetBase64 : `data:image/png;base64,${assetBase64}`)
        : '';
      if (!nextAvatar && !cachedPlaceholder) return;

      // 头像拉取期间会话预览同步等路径可能复制并替换 state.profiles，
      // 只改闭包里的 p 会让新头像落不到当前可见列表（表现为切换网关后仍是旧头像）。
      const profilesChanged = p.avatar !== nextAvatar
        || currentProfiles.some((q) => q.avatar !== nextAvatar);
      const sessionsChanged = currentSessions.some((s) => s.botAvatar !== nextAvatar);
      const cacheChanged = nextAvatar
        ? writeCachedAvatar(p, nextAvatar, gatewayId)
        : deleteCachedAvatar(p, gatewayId);
      p.avatar = nextAvatar;
      for (const q of currentProfiles) q.avatar = nextAvatar;
      for (const s of currentSessions) s.botAvatar = nextAvatar;
      if (gatewayId) {
        deps.mutateSlotProfiles?.(gatewayId, (prev) =>
          prev.map((item) => (item.name === p.name ? { ...item, avatar: nextAvatar } : item)),
        );
        if (sessionsChanged) {
          deps.mutateSlotSessions?.(gatewayId, (prev) =>
            prev.map((s) => (s.botName === p.name ? { ...s, botAvatar: nextAvatar } : s)),
          );
        }
      }

      if (cacheChanged) deps.persistAvatarCache();
      if (!profilesChanged && !sessionsChanged) return;
      deps.persistAgentsToCache(deps.getState().profiles);
      deps.render();
    } catch (e) {
      console.warn(`[Flux] profiles.get_asset failed for ${p.name}:`, e);
    }
  };

  const AVATAR_REFRESH_CONCURRENCY = 2;

  const startAvatarRefresh = async (
    targets: readonly AvatarRefreshTarget[],
  ): Promise<void> => {
    if (targets.length === 0) return;
    let cursor = 0;
    const workerCount = Math.min(AVATAR_REFRESH_CONCURRENCY, targets.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < targets.length) {
        const target = targets[cursor];
        cursor += 1;
        const key = avatarIdentityKey(target.profile, target.gatewayId);
        const inFlight = avatarTasksInFlight.get(key);
        if (inFlight) {
          await inFlight;
          continue;
        }
        const task = runAvatarRefresh(target).finally(() => {
          avatarTasksInFlight.delete(key);
        });
        avatarTasksInFlight.set(key, task);
        await task;
      }
    });
    await Promise.allSettled(workers);
  };

  const PROFILE_REFRESH_INTERVAL_MS = 60_000;
  const PROFILE_REFRESH_MIN_GAP_MS = 15_000;
  let profileAutoRefreshTimer: ReturnType<typeof setInterval> | null = null;
  let lastProfileRefreshAt = 0;
  let profileRefreshInFlight = false;
  let profileFetchGeneration = 0;

  function syncSessionBotDisplayNames(profiles: AgentProfile[]): void {
    const state = deps.getState();
    for (const s of state.sessions) {
      if (!s.botName) continue;
      const needle = s.botName.toLowerCase();
      const profile = profiles.find(
        (p) => p.name.toLowerCase() === needle && (!s.gatewayId || !p.gatewayId || p.gatewayId === s.gatewayId),
      );
      if (profile && s.botDisplayName !== profile.displayName) {
        s.botDisplayName = profile.displayName;
      }
    }
  }

  async function fetchProfiles(options: { refresh?: boolean } = {}): Promise<void> {
    const state = deps.getState();
    const fallbackClient = deps.getGatewayClient();
    const hasPerSlotHooks = Boolean(deps.getConnectedGatewayClients && deps.setSlotProfiles);
    const connectedSlots = hasPerSlotHooks ? deps.getConnectedGatewayClients!() : [];
    const usePerSlotPool = hasPerSlotHooks && (connectedSlots.length > 0 || !fallbackClient);
    const multiRefresh = !usePerSlotPool && (state.gatewayCount ?? 1) >= 2 ? deps.onMultiGatewayRefresh : undefined;
    if (usePerSlotPool) {
      if (connectedSlots.length === 0) return;
    } else if (!multiRefresh && !fallbackClient) {
      return;
    }
    const generation = ++profileFetchGeneration;
    try {
      const prevProfiles = state.profiles;
      const avatarsFromCache = new Set<AgentProfile>();
      let list: AgentProfile[];
      let activeClient: HermesGatewayClient | null = fallbackClient;

      if (usePerSlotPool) {
        activeClient = connectedSlots[0]?.client ?? fallbackClient;
        const results = await Promise.allSettled(
          connectedSlots.map(async ({ gatewayId, client: slotClient }) => ({
            gatewayId,
            profiles: await slotClient.listProfiles(),
          })),
        );
        if (generation !== profileFetchGeneration) return;
        let anyOk = false;
        for (const res of results) {
          if (res.status !== 'fulfilled') continue;
          anyOk = true;
          const { gatewayId, profiles: slotProfiles } = res.value;
          for (const p of slotProfiles) {
            if (!p.avatar) {
              const cached =
                readCachedAvatar(p.name, gatewayId) ||
                (p.displayName ? readCachedAvatar(p.displayName, gatewayId) : undefined);
              if (cached) {
                p.avatar = cached;
                avatarsFromCache.add(p);
              }
            }
          }
          deps.setSlotProfiles!(gatewayId, slotProfiles);
        }
        if (!anyOk) {
          throw new Error('All connected gateway profile fetches failed');
        }
        list = deps.getState().profiles;
      } else if (multiRefresh) {
        await multiRefresh();
        if (generation !== profileFetchGeneration) return;
        list = deps.getState().profiles;
      } else {
        list = await fallbackClient!.listProfiles();
        if (generation !== profileFetchGeneration) return;
      }

      // 1. 命中持久缓存，0ms 秒开回填头像资产。
      //    回填只负责首帧；权威头像仍必须以 profiles.get_asset 复核，不能拿缓存当最终答案。
      for (const p of list) {
        if (!p.avatar) {
          const gw = p.gatewayId || state.activeGatewayId;
          const cached = readCachedAvatar(p.name, gw) || (p.displayName ? readCachedAvatar(p.displayName, gw) : undefined);
          if (cached) {
            p.avatar = cached;
            avatarsFromCache.add(p);
          }
        }
      }

      // 无论展示字段是否变化，先向会话组织协同器同步 ui_meta（文件夹 / 已完成群聊）
      deps.onProfilesFetched?.(list);

      // 定时/聚焦刷新：关键展示字段完全一致时仍要重对齐活动与主工位预取（防 canonical_session 回写）。
      if (options.refresh && !profilesDiffer(prevProfiles, list)) {
        if (usePerSlotPool) {
          deps.syncProfileLastMessages();
          deps.render();
        }
        void warmBotForeverChats(list, activeClient);
        return;
      }
      const profileTopologyChanged = options.refresh && (
        prevProfiles.length !== list.length
        || list.some((p) => !prevProfiles.some((old) => old.name === p.name && old.gatewayId === p.gatewayId))
      );

      state.profiles = list;
      const activeGw = state.activeGatewayId;
      const activeGwProfiles = list.filter((p) => !activeGw || !p.gatewayId || p.gatewayId === activeGw);
      const activeSkinProfile = activeClient?.getGatewayReadyState?.().skinProfile?.trim() || '';
      if (state.activeFocus.type !== 'bot') {
        if (
          activeSkinProfile &&
          activeSkinProfile !== 'default' &&
          state.profileName === 'default' &&
          activeGwProfiles.some((p) => p.name === activeSkinProfile)
        ) {
          state.profileName = activeSkinProfile;
        } else if (
          activeGwProfiles.length > 0 &&
          !activeGwProfiles.some((p) => p.name === state.profileName)
        ) {
          state.profileName = activeGwProfiles[0].name;
        }
      }
      // 数据已到达（含空列表）：无论内容如何都必须离开骨架相位，否则永久假加载。
      state.profilesPhase = 'ready';
      syncSessionBotDisplayNames(list);
      deps.syncProfileLastMessages();
      deps.persistAgentsToCache(state.profiles);
      deps.render();
      // 主工位预取必须早于头像补拉，且放在 state.profiles = list 与 syncProfileLastMessages 之后，避免早退/覆盖。
      void warmBotForeverChats(list, activeClient);
      // 会话列表拓扑变化必须立刻对账：头像 RPC 慢/挂起时也不能把会话列表挡在后面。
      if (profileTopologyChanged) void deps.fetchSessions();
      void deps.applyColdStartFocus();

      // 2. 已有头像只回填内存缓存；缺失的才向网关拉取 (profiles.get_asset)。
      for (const p of list) {
        if (!p.avatar) continue;
        writeCachedAvatar(p, p.avatar, p.gatewayId || state.activeGatewayId);
      }

      // 3. 头像补拉与主工位预取一样是后台任务：任意一个头像 RPC 慢或挂起，
      //    都不得阻塞 fetchProfiles 返回，也就不会挡住普通会话列表。
      const targets = planAvatarRefreshes(list, avatarsFromCache, activeClient);
      void startAvatarRefresh(targets);
    } catch (e) {
      console.warn('[Flux] fetchProfiles failed:', e);
      state.profilesPhase = 'ready';
      void deps.applyColdStartFocus();
      deps.render();
    }
  }

  /**
   * 槽位更新后的头像复核入口（供多网关连接 wiring 调用）。
   *
   * 【设计意图 (Why)】`refreshSlotSlices` 与 `syncPoolToState` 只搬运 profiles.list，
   *   不会拉 profiles.get_asset。A 已在线时，未聚焦的 B 首次连接不会触发
   *   onMultiGatewayConnected，若不额外调用本方法，B 的头像要等 60 秒定时刷新。
   *
   * 【约束与规则 (Rules)】
   *   1. 只复核头像，不重新拉取 Profile 列表，避免与 onMultiGatewayRefresh 形成刷新环；
   *   2. 缓存已填也要走一次权威请求，缓存不是最终答案；
   *   3. 同一 Bot 的并发请求合并；离线网关跳过并保留缓存。
   */
  async function refreshAvatars(gatewayId?: string): Promise<void> {
    const state = deps.getState();
    const list = gatewayId
      ? state.profiles.filter((p) => (p.gatewayId ?? '') === gatewayId)
      : state.profiles;
    if (list.length === 0) return;
    const placeholders = new Set<AgentProfile>();
    for (const p of list) {
      const gw = p.gatewayId || state.activeGatewayId;
      const cached = readCachedAvatar(p.name, gw)
        || (p.displayName ? readCachedAvatar(p.displayName, gw) : undefined);
      if (!cached) continue;
      if (!p.avatar) p.avatar = cached;
      // 缓存已填但本次会话尚未复核：仍必须请求网关，不能用缓存短路。
      placeholders.add(p);
    }
    await startAvatarRefresh(
      planAvatarRefreshes(list, placeholders, deps.getGatewayClient()),
    );
  }

  const WARM_FETCH_LIMIT = 30;

  async function warmBotForeverChats(
    list: AgentProfile[],
    client: HermesGatewayClient | null,
  ): Promise<void> {
    const queue = [...list];
    const worker = async (): Promise<void> => {
      for (;;) {
        const p = queue.shift();
        if (!p) return;
        const targetClient = resolveScopedProfileClient(p, client);
        if (!targetClient) continue;
        const state = deps.getState();
        const targetGw = p.gatewayId || state.activeGatewayId;
        const cacheKey = resolveScopedBotRuntimeKey(p.name, targetGw, state.gatewayCount);
        const canonicalSessionId = p.canonical_session?.resolved_id || p.canonical_session?.id || '';
        const existingCachedId = botForeverChatCache.get(cacheKey);
        const exactActKey = botActivityKey(p.name, targetGw);
        const lowerActKey = botActivityKey(p.name.toLowerCase(), targetGw);
        const existingRec = deps.botActivityStore.withActivityMap?.(
          (m) => m.get(exactActKey) ?? (lowerActKey !== exactActKey ? m.get(lowerActKey) : undefined),
        );
        const existingTs = existingRec?.timestamp ?? 0;
        const canonicalLastActive = p.canonical_session?.last_active
          ? normalizeTimestamp(p.canonical_session.last_active, 0)
          : 0;
        const knownWatermark = Math.max(existingTs, existingRec?.verifiedCanonicalTs ?? 0);
        const staleCachedId = Boolean(canonicalSessionId && existingCachedId && existingCachedId !== canonicalSessionId);
        const canonicalAdvanced = Boolean(canonicalLastActive > 0 && canonicalLastActive > knownWatermark);
        if (botForeverChatCache.has(cacheKey) && !staleCachedId && !canonicalAdvanced) continue;
        try {
          let foreverSessionId = canonicalSessionId;
          if (staleCachedId) {
            resolveProfileService(targetGw).invalidateForeverChat(p.name);
          }
          if (!foreverSessionId) {
            const forever = await resolveProfileService(targetGw).getOrCreateForeverChat(p.name, targetClient);
            foreverSessionId = forever?.sessionId || '';
          }
          if (!foreverSessionId) continue;
          botForeverChatCache.set(cacheKey, foreverSessionId);
          const histRes = await targetClient.fetchSessionMessages(foreverSessionId, {
            limit: WARM_FETCH_LIMIT,
            offset: 0,
            order: 'latest',
            profile: p.name,
          });
          if (histRes.status !== 'success') continue;
          const summary = extractWarmMessageSummary(histRes.messages);
          const observedWatermark = Math.max(summary.maxRawTs, canonicalLastActive);
          const cleanExisting = cleanMessageSnippet(existingRec?.lastMessage);
          const lastSessPreview = cleanMessageSnippet(p.last_session?.preview || p.last_session?.title || '');
          const lastSessActiveMs = p.last_session?.last_active ? normalizeTimestamp(p.last_session.last_active, 0) : 0;
          const isPoisonedByNonUserRow = Boolean(
            existingRec &&
              ((cleanExisting && summary.nonUserPreviews.has(cleanExisting)) ||
                (existingTs > 0 && summary.nonUserTimestamps.has(existingTs))),
          );

          if (summary.latestVisible) {
            const { preview: previewText, timestamp: numTs } = summary.latestVisible;
            const cleanPreview = cleanMessageSnippet(previewText);
            const isPoisonedByRegularSession = Boolean(
              existingRec &&
                ((lastSessPreview && cleanExisting === lastSessPreview && cleanPreview !== lastSessPreview) ||
                  (lastSessActiveMs > 0 && existingTs === lastSessActiveMs && numTs !== existingTs)),
            );
            const isPoisonedByCanonicalNotice = Boolean(
              existingRec && canonicalLastActive > numTs && existingTs === canonicalLastActive,
            );
            const isPoisonedByCrossGateway = Boolean(staleCachedId);
            const needsWatermarkOnly = Boolean(
              observedWatermark > numTs &&
                (existingRec?.verifiedCanonicalTs ?? 0) < observedWatermark &&
                numTs === existingTs,
            );
            if (
              numTs > 0 &&
              cleanPreview &&
              (numTs >= existingTs ||
                isPoisonedByRegularSession ||
                isPoisonedByNonUserRow ||
                isPoisonedByCanonicalNotice ||
                isPoisonedByCrossGateway ||
                needsWatermarkOnly)
            ) {
              if (staleCachedId) {
                deps.botActivityStore.clearActivity?.(p.name, targetGw);
              }
              deps.botActivityStore.updateLatestActivity(
                p.name,
                previewText,
                numTs,
                targetGw,
                observedWatermark > numTs ? { verifiedCanonicalTs: observedWatermark } : undefined,
              );
              deps.render();
            }
          } else if (
            existingRec &&
            (isPoisonedByNonUserRow ||
              (histRes.messages.length < WARM_FETCH_LIMIT &&
                (staleCachedId ||
                  (lastSessPreview && cleanExisting === lastSessPreview) ||
                  (lastSessActiveMs > 0 && existingTs === lastSessActiveMs))))
          ) {
            deps.botActivityStore.clearActivity?.(p.name, targetGw);
            if (observedWatermark > 0) {
              deps.botActivityStore.updateLatestActivity(p.name, '', 0, targetGw, { verifiedCanonicalTs: observedWatermark });
            }
            deps.syncProfileLastMessages();
            deps.render();
          }
        // gate-degrade: 单条主工位探测失败按跳过处理，不影响其余 Bot 资产渲染
        } catch {
          // 容错放行
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, () => worker()));
  }

  async function warmGatewayForeverChats(gatewayId: string): Promise<void> {
    if (!gatewayId) return;
    const client = deps.getClientForGateway ? deps.getClientForGateway(gatewayId) : deps.getGatewayClient();
    if (!client) return;
    const list = deps.getState().profiles.filter((p) => (p.gatewayId ?? '') === gatewayId);
    if (list.length === 0) return;
    await warmBotForeverChats(list, client);
  }

  function stopProfileAutoRefresh(): void {
    if (profileAutoRefreshTimer) {
      clearInterval(profileAutoRefreshTimer);
      profileAutoRefreshTimer = null;
    }
  }

  function startProfileAutoRefresh(): void {
    stopProfileAutoRefresh();
    profileAutoRefreshTimer = setInterval(() => { void refreshProfilesFromServer(); }, PROFILE_REFRESH_INTERVAL_MS);
  }

  async function refreshProfilesFromServer(): Promise<void> {
    const client = deps.getGatewayClient();
    const state = deps.getState();
    const hasConnected = (deps.getConnectedGatewayClients?.().length ?? 0) > 0 || Boolean(client);
    if (!hasConnected || !state.gatewayConnected || profileRefreshInFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastProfileRefreshAt < PROFILE_REFRESH_MIN_GAP_MS) return;
    lastProfileRefreshAt = now;
    profileRefreshInFlight = true;
    try {
      await fetchProfiles({ refresh: true });
    // gate-degrade: 定时刷新失败保持现状，下一轮继续；连接态由 FSM 负责。
    } catch {
      // 定时刷新失败保持现状，下一轮继续；连接态由 FSM 负责。
    } finally {
      profileRefreshInFlight = false;
    }
  }

  async function switchProfile(name: string): Promise<void> {
    const state = deps.getState();
    if (!name || state.profileName === name) return;
    state.profileName = name;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('hermes_flux_profile', name);
      localStorage.setItem('hermes_aura_profile', name);
    }
    deps.render();
    await Promise.allSettled([deps.fetchSessions(), deps.fetchModelOptions()]);
  }

  async function openBotChat(botProfile: string, gatewayId?: string): Promise<void> {
    if (!botProfile) return;
    deps.cancelColdStartFocus();

    const state = deps.getState();
    const matchedProfile = gatewayId
      ? state.profiles.find(
          (p) => p.name === botProfile && (p.gatewayId === gatewayId || (!p.gatewayId && isSingleGateway())),
        )
      : state.profiles.find((p) => p.name === botProfile);
    const targetGw =
      gatewayId ||
      matchedProfile?.gatewayId ||
      state.activeGatewayId ||
      state.gatewayHealthSummary?.slots?.[0]?.gatewayId;
    const client = deps.getClientForGateway ? deps.getClientForGateway(targetGw) : deps.getGatewayClient();
    const outgoingFocus = state.activeFocus;
    const outgoingSessionId = state.activeSessionId;
    const outgoingGw = outgoingFocus?.gatewayId || state.activeGatewayId;
    if (outgoingSessionId) {
      deps.captureStreamAnchor?.();
    }
    const outgoingProfileName = state.profileName;
    const wasBotFocused =
      state.activeFocus.type === 'bot' &&
      state.activeFocus.botName === botProfile &&
      (!targetGw || !state.activeFocus.gatewayId || state.activeFocus.gatewayId === targetGw);

    const botCacheKey = resolveScopedBotRuntimeKey(botProfile, targetGw, state.gatewayCount);
    const cachedSessionId = botForeverChatCache.get(botCacheKey);

    // 1. 若内存缓存已持有该 Bot（按 gatewayId 隔离）的 Forever Chat ID，0ms 瞬间秒开切入！
    //    注意：必须在调用 selectSession 之前保持 outgoing activeSessionId / activeGatewayId / activeFocus /
    //    profileName 原值，否则 selectSession 会误判为“未切换会话与网关”而跳过清理旧 activeLiveSessionId 与快照。
    if (cachedSessionId) {
      const authoritativeId = matchedProfile?.canonical_session?.resolved_id || matchedProfile?.canonical_session?.id || '';
      const effectiveSessionId = authoritativeId && authoritativeId !== cachedSessionId ? authoritativeId : cachedSessionId;
      if (effectiveSessionId !== cachedSessionId) {
        botForeverChatCache.set(botCacheKey, effectiveSessionId);
        resolveProfileService(targetGw).invalidateForeverChat(botProfile);
      }
      const alreadyMounted =
        wasBotFocused &&
        outgoingSessionId === effectiveSessionId &&
        Boolean(state.activeLiveSessionId) &&
        state.messages.length > 0;
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('hermes_flux_profile', botProfile);
        localStorage.setItem('hermes_aura_profile', botProfile);
      }
      applyEnteredRead(deps.unreadBotNames, botCacheKey);
      deps.activityTransitionTracker.clear('bot', botCacheKey);
      deps.disarmRollbackOnLeave();
      void deps.selectSession(effectiveSessionId, { preserveFocus: true, botName: botProfile, gatewayId: targetGw });
      const focusSynced =
        state.activeFocus.type === 'bot' &&
        state.activeFocus.botName === botProfile &&
        (state.activeFocus.gatewayId || '') === (targetGw || '') &&
        state.activeSessionId === effectiveSessionId;
      if (!focusSynced) {
        state.profileName = botProfile;
        state.activeGatewayId = targetGw;
        state.activeSessionId = effectiveSessionId;
        state.activeFocus = targetGw ? { type: 'bot', botName: botProfile, gatewayId: targetGw } : { type: 'bot', botName: botProfile };
        deps.onActiveFocusChanged?.();
      }
      void deps.fetchModelOptions({ clearNotice: true });
      if (alreadyMounted) {
        if (wasBotFocused) deps.restoreComposerFocus();
        deps.render();
      }
      return;
    }

    state.profileName = botProfile;
    state.activeGatewayId = targetGw;
    deps.disarmRollbackOnLeave();
    state.activeSessionId = '';
    state.activeLiveSessionId = '';
    state.activeFocus = targetGw ? { type: 'bot', botName: botProfile, gatewayId: targetGw } : { type: 'bot', botName: botProfile };
    deps.onActiveFocusChanged?.();
    const generation = deps.nextLoadMessagesGeneration();
    const guard = { sessionId: `bot:${targetGw || ''}::${botProfile}`, generation };
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('hermes_flux_profile', botProfile);
      localStorage.setItem('hermes_aura_profile', botProfile);
    }

    applyEnteredRead(deps.unreadBotNames, botCacheKey);
    deps.activityTransitionTracker.clear('bot', botCacheKey);

    // 离线容错：缓存未命中且网关离线时仍允许更新焦点并加载本地持久主工位，等重连后再补拉权威会话
    if (!client) {
      const localForever = state.sessions.find(
        (s) => s.hidden && s.botName === botProfile && (!targetGw || s.gatewayId === targetGw || (!s.gatewayId && isSingleGateway())),
      );
      if (localForever) {
        void deps.selectSession(localForever.id, { preserveFocus: true, botName: botProfile, gatewayId: targetGw });
        return;
      }
      if (outgoingSessionId && state.messages.length > 0) {
        const outCacheKey = resolveScopedEntityRuntimeKey(outgoingSessionId, outgoingGw, state.gatewayCount);
        deps.sessionMessagesCache.set(outCacheKey, [...state.messages]);
      }
      state.messages = [];
      state.hasOlderMessages = false;
      state.isLoadingOlder = false;
      state.activeSessionId = '';
      state.activeLiveSessionId = '';
      state.messagesPhase = 'ready';
      deps.render();
      return;
    }

    // 2. 首次探查前清空视口并进入 loading
    if (outgoingSessionId && state.messages.length > 0) {
      const outCacheKey = resolveScopedEntityRuntimeKey(outgoingSessionId, outgoingGw, state.gatewayCount);
      deps.sessionMessagesCache.set(outCacheKey, [...state.messages]);
    }
    state.messages = [];
    state.hasOlderMessages = false;
    state.isLoadingOlder = false;
    state.activeSessionId = '';
    state.activeLiveSessionId = '';
    state.messagesPhase = 'loading';
    // 【规则】冷路径只声明 loading，不再预置「待贴底」：真正的视口裁决发生在
    // 解析出 foreverChat.sessionId 后由 selectSession 的进入计划统一给出。
    deps.render();

    try {
      const guarded = await runGuarded(
        guard,
        () => ({
          sessionId: `bot:${(state.activeFocus.gatewayId || state.activeGatewayId || '')}::${state.activeFocus.type === 'bot' ? state.activeFocus.botName : ''}`,
          generation: deps.getCurrentLoadMessagesGeneration(),
        }),
        () => undefined,
        () => resolveProfileService(targetGw).getOrCreateForeverChat(botProfile, client),
        deps.logSession,
      );
      if (guarded.status === 'discarded') return;
      const foreverChat = guarded.value;
      botForeverChatCache.set(botCacheKey, foreverChat.sessionId);

      deps.onRekeyConversationScope?.(
        `${targetGw || ''}::bot:${botProfile}`,
        `${targetGw || ''}::session:${foreverChat.sessionId}`,
      );
      state.activeGatewayId = targetGw;
      state.activeFocus = targetGw ? { type: 'bot', botName: botProfile, gatewayId: targetGw } : { type: 'bot', botName: botProfile };
      deps.onActiveFocusChanged?.();
      await deps.selectSession(foreverChat.sessionId, { preserveFocus: true, botName: botProfile, gatewayId: targetGw });
      if (
        state.activeFocus.type !== 'bot' ||
        state.activeFocus.botName !== botProfile ||
        (targetGw && state.activeFocus.gatewayId && state.activeFocus.gatewayId !== targetGw)
      ) {
        return;
      }
      state.activeGatewayId = targetGw;
      state.activeFocus = targetGw ? { type: 'bot', botName: botProfile, gatewayId: targetGw } : { type: 'bot', botName: botProfile };
      deps.render();
    } catch (err) {
      if (
        deps.getCurrentLoadMessagesGeneration() !== guard.generation ||
        state.activeFocus.type !== 'bot' ||
        state.activeFocus.botName !== botProfile
      ) {
        return;
      }
      console.error('[Flux] Failed to resolve Forever Chat for bot:', botProfile, err);
      state.dockNotice = deps.t('dock.enterBotChatFailed', { name: botProfile, error: deps.describeRpcError(err) });
      state.profileName = outgoingProfileName;
      state.activeGatewayId = outgoingGw;
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('hermes_flux_profile', outgoingProfileName);
        localStorage.setItem('hermes_aura_profile', outgoingProfileName);
      }
      if (outgoingFocus.type === 'session' && outgoingSessionId) {
        void deps.selectSession(outgoingSessionId, { gatewayId: outgoingGw });
      } else if (outgoingFocus.type === 'group') {
        void deps.openGroupRoom(outgoingFocus.roomId, outgoingGw);
      } else if (outgoingFocus.type === 'bot') {
        const outBotCacheKey = resolveScopedBotRuntimeKey(outgoingFocus.botName, outgoingGw, state.gatewayCount);
        const outgoingForeverId = botForeverChatCache.get(outBotCacheKey);
        if (outgoingForeverId) {
          state.activeFocus = outgoingGw
            ? { type: 'bot', botName: outgoingFocus.botName, gatewayId: outgoingGw }
            : { type: 'bot', botName: outgoingFocus.botName };
          void deps.selectSession(outgoingForeverId, { preserveFocus: true, botName: outgoingFocus.botName, gatewayId: outgoingGw });
          deps.render();
        } else {
          state.activeFocus = outgoingFocus;
          state.activeSessionId = outgoingSessionId;
          deps.onActiveFocusChanged?.();
          state.messagesPhase = 'ready';
          deps.render();
        }
      } else {
        state.activeFocus = outgoingFocus;
        state.activeSessionId = outgoingSessionId;
        deps.onActiveFocusChanged?.();
        state.messagesPhase = 'ready';
        deps.render();
      }
      return;
    }

    void deps.fetchModelOptions({ clearNotice: true });
  }

  return {
    botForeverChatCache,
    profileAvatarCache,
    syncSessionBotDisplayNames,
    fetchProfiles,
    refreshAvatars,
    warmBotForeverChats,
    warmGatewayForeverChats,
    startProfileAutoRefresh,
    stopProfileAutoRefresh,
    refreshProfilesFromServer,
    switchProfile,
    openBotChat,
  };
}

/**
 * 构建按网关与 Bot 身份隔离的头像解析器（零 DOM，供渲染入口与各服务共享）。
 */
export function createAgentAvatarResolver(deps: {
  state: Pick<AppState, 'gatewayCount' | 'profiles'> & { activeGatewayId?: string };
  avatarCache: Map<string, string>;
  persistAvatarCache: () => void;
}): (nameOrDisplayName?: string, gatewayId?: string) => string {
  const { state, avatarCache, persistAvatarCache } = deps;
  return function resolveAgentAvatar(nameOrDisplayName?: string, gatewayId?: string): string {
    if (!nameOrDisplayName) return '';
    const key = nameOrDisplayName.trim().toLowerCase();
    const effectiveGw = gatewayId || state.activeGatewayId || undefined;
    if (effectiveGw) {
      const scoped = avatarCache.get(`${effectiveGw}:${key}`);
      if (scoped) return scoped;
    } else {
      const cached = avatarCache.get(key);
      if (cached) return cached;
    }
    let match = effectiveGw
      ? state.profiles.find(
          (p) =>
            p.gatewayId === effectiveGw &&
            (p.name.toLowerCase() === key || p.displayName?.toLowerCase() === key),
        )
      : undefined;
    if (!match) {
      const candidates = state.profiles.filter(
        (p) =>
          (!effectiveGw || !p.gatewayId) &&
          (p.name.toLowerCase() === key || p.displayName?.toLowerCase() === key),
      );
      if (candidates.length === 1) {
        match = candidates[0];
      } else if (candidates.length > 1) {
        const uniqueAvatars = new Set(candidates.map((c) => c.avatar || ''));
        if (uniqueAvatars.size === 1) {
          match = candidates[0];
        }
      }
    }
    if (match?.avatar) {
      const prefix = effectiveGw || match.gatewayId ? `${effectiveGw || match.gatewayId}:` : '';
      avatarCache.set(`${prefix}${key}`, match.avatar);
      avatarCache.set(`${prefix}${match.name.toLowerCase()}`, match.avatar);
      if (match.displayName) {
        avatarCache.set(`${prefix}${match.displayName.toLowerCase()}`, match.avatar);
      }
      persistAvatarCache();
      return match.avatar;
    }
    return '';
  };
}
