/**
 * 专职智能体主工位（Forever Chat）活动同步与物理隔离状态机
 * (packages/core/src/profile/botActivitySync.ts)
 *
 * 【设计意图 (Why)】
 * 专职 Bot 的主工位（Forever Chat）与普通旁聊会话（Session）是相互正交的两个独立实体领域。
 * 抽屉顶部的专职 Bot 卡片（rail-primary-agent-card）展现的时间和副标题，仅且必须代表
 * 该 Bot 本身主工位（Forever Chat）的真实对话状态。
 *
 * 【防范的历史坑 (Pitfall)】
 * 1. 历史上曾经在 syncProfileLastMessages 中越界扫描普通会话池（state.sessions）拿取最新普通会话，
 *    导致用户在专职主工位聊天时，左上角卡片显示着另一个旁聊会话（如“奥特曼反差猫短剧方案 昨天 23:54”）
 *    的时间和文案，造成严重的时间、副标题与内容不一致与闪烁回退；
 * 2. loadMessages 拉取到最新历史后从未回填给 Profile，导致 Bot 卡片一直停留在错误时间；
 * 3. 仅判断 lastMsg.content 导致纯思考链（thought）或工具调用时副标题无法更新；
 * 4. 匹配 Bot 时仅检查 p.name，忽略了 p.displayName 导致别名路由匹配失败；
 * 5. Titlebar 在处于 Bot 工位时因 state.sessions 找不到 hidden=true 的主工位，回退到默认占位文案。
 *
 * 【约束与规则 (Rules)】
 * - 纯函数设计，零 DOM / 零网络依赖，支持全平台共享与 100% 确定性单测；
 * - 严禁在 Bot 卡片中使用普通会话池覆盖；
 * - 必须将数字毫秒时间戳严格规范化，禁止使用未经解析的裸字符串做时间排序。
 */

import type { AgentProfile } from '../rpc/types.js';

export interface BotActivityRecord {
  lastMessage: string;
  timestamp: number;
  /** 已经过主工位历史检查的最高原始消息/canonical_session 时间戳（用于防止被 filtered 的系统通知反复回写）。 */
  verifiedCanonicalTs?: number;
}

export interface MinimalMessageLike {
  content?: string;
  thought?: string;
  rawTimestamp?: number;
  timestamp?: string | number;
  created_at?: string | number;
  displayKind?: string;
}

/**
 * 规范化时间戳为毫秒级数字
 * 支持秒级时间戳（< 1e11）、毫秒级时间戳、ISO 字符串以及非法输入安全兜底
 */
export function normalizeTimestamp(raw: number | string | undefined | null, fallback = Date.now()): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 0) return 0;
    return raw > 1e11 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return fallback;
}

/**
 * 消息文本摘要清洗与安全截断
 */
export function cleanMessageSnippet(text: string | undefined | null, maxLen = 100): string {
  if (!text) return '';
  return text.slice(0, maxLen).replace(/\s+/g, ' ').trim();
}

/**
 * 从消息中提取适合作为卡片副标题的纯文本摘要（兼容 content 与 thought）
 */
export function extractMessagePreview(msg: MinimalMessageLike | undefined | null, maxLen = 100): string {
  if (!msg) return '';
  const text = (msg.content && msg.content.trim()) || (msg.thought && msg.thought.trim()) || '';
  return cleanMessageSnippet(text, maxLen);
}

/**
 * 原子性更新指定 Bot 的主工位最新交互状态
 *
 * 【设计意图 (Why)】
 * 统一所有触发源（发消息、流式接收、回合完成、REST 加载、冷启动探测）的收敛更新管道，
 * 保证运行时内存、Profile 模型与自然日格式化文本强一致。
 *
 * 【约束与规则 (Rules)】
 * 必须支持按 name 和 displayName 双向匹配；更新后必须保持按 timestamp 倒序维护 profiles 列表。
 */
export function botActivityKey(botName: string, gatewayId?: string): string {
  return gatewayId ? `${gatewayId}:${botName}` : botName;
}

/** 稳定比较器：优先按活跃时间戳倒序，同时间戳按 gatewayId / displayName / name 确定性排序，杜绝点击或刷新时同分条目随机漂移。 */
function compareProfilesStable(a: AgentProfile, b: AgentProfile): number {
  const tsDiff = (b.timestamp || 0) - (a.timestamp || 0);
  if (tsDiff !== 0) return tsDiff;
  const gwCmp = (a.gatewayId || '').localeCompare(b.gatewayId || '');
  if (gwCmp !== 0) return gwCmp;
  const dispCmp = (a.displayName || a.name).localeCompare(b.displayName || b.name);
  if (dispCmp !== 0) return dispCmp;
  return a.name.localeCompare(b.name);
}

function pickFresherRecord(
  a: BotActivityRecord | undefined,
  b: BotActivityRecord | undefined,
): BotActivityRecord | undefined {
  if (!a) return b;
  if (!b) return a;
  const freshA = Math.max(
    positiveTimestamp(normalizeTimestamp(a.timestamp, 0)) ?? 0,
    positiveTimestamp(normalizeTimestamp(a.verifiedCanonicalTs, 0)) ?? 0,
  );
  const freshB = Math.max(
    positiveTimestamp(normalizeTimestamp(b.timestamp, 0)) ?? 0,
    positiveTimestamp(normalizeTimestamp(b.verifiedCanonicalTs, 0)) ?? 0,
  );
  return freshB > freshA ? b : a;
}

function lookupScopedActivity(
  activityMap: ReadonlyMap<string, BotActivityRecord> | undefined,
  profile: Pick<AgentProfile, 'name' | 'displayName'>,
  gatewayId?: string,
): BotActivityRecord | undefined {
  if (!activityMap) return undefined;
  const lowerName = profile.name.toLowerCase();
  const candidates = gatewayId
    ? [
        activityMap.get(botActivityKey(profile.name, gatewayId)),
        lowerName !== profile.name ? activityMap.get(botActivityKey(lowerName, gatewayId)) : undefined,
        profile.displayName ? activityMap.get(botActivityKey(profile.displayName, gatewayId)) : undefined,
        profile.displayName && profile.displayName.toLowerCase() !== profile.displayName
          ? activityMap.get(botActivityKey(profile.displayName.toLowerCase(), gatewayId))
          : undefined,
      ]
    : [
        activityMap.get(profile.name),
        lowerName !== profile.name ? activityMap.get(lowerName) : undefined,
        profile.displayName ? activityMap.get(profile.displayName) : undefined,
        profile.displayName && profile.displayName.toLowerCase() !== profile.displayName
          ? activityMap.get(profile.displayName.toLowerCase())
          : undefined,
      ];
  let best: BotActivityRecord | undefined;
  for (const c of candidates) best = pickFresherRecord(best, c);
  return best;
}

function lookupScopedForeverChat(
  foreverChatCache: ReadonlyMap<string, string>,
  profile: Pick<AgentProfile, 'name'>,
  gatewayId?: string,
): string | undefined {
  const lowerName = profile.name.toLowerCase();
  if (gatewayId) {
    return (
      foreverChatCache.get(botActivityKey(profile.name, gatewayId))
      ?? (lowerName !== profile.name ? foreverChatCache.get(botActivityKey(lowerName, gatewayId)) : undefined)
    );
  }
  return (
    foreverChatCache.get(profile.name)
    ?? (lowerName !== profile.name ? foreverChatCache.get(lowerName) : undefined)
  );
}

export function applyBotActivity(params: {
  profiles: AgentProfile[];
  activityMap: Map<string, BotActivityRecord>;
  botName: string;
  text: string;
  timestamp: number | string;
  formatTime: (ts: number) => string;
  gatewayId?: string;
  verifiedCanonicalTs?: number | string;
}): { updatedProfile?: AgentProfile; profiles: AgentProfile[] } {
  const { profiles, activityMap, botName, text, timestamp, formatTime, gatewayId, verifiedCanonicalTs } = params;
  if (!botName) {
    return { profiles };
  }

  const actKey = botActivityKey(botName, gatewayId);
  const lowerActKey = botActivityKey(botName.toLowerCase(), gatewayId);
  // 生成端也过界：超前/畸变时间不得写进活动映射，否则会被持久化并在下次启动复活
  const parsedTs = positiveTimestamp(normalizeTimestamp(timestamp, 0)) ?? 0;
  const existing = pickFresherRecord(
    activityMap.get(actKey),
    lowerActKey !== actKey ? activityMap.get(lowerActKey) : undefined,
  );
  const existingTs = positiveTimestamp(normalizeTimestamp(existing?.timestamp, 0)) ?? 0;
  const existingWatermark = positiveTimestamp(normalizeTimestamp(existing?.verifiedCanonicalTs, 0)) ?? 0;
  const numTs = parsedTs > 0 ? parsedTs : existingTs;
  const effectiveWatermark =
    verifiedCanonicalTs !== undefined
      ? (positiveTimestamp(normalizeTimestamp(verifiedCanonicalTs, 0)) ?? 0)
      : existingWatermark;
  const cleanText = cleanMessageSnippet(text);

  activityMap.set(actKey, {
    lastMessage: cleanText,
    timestamp: numTs,
    ...(effectiveWatermark > numTs ? { verifiedCanonicalTs: effectiveWatermark } : {}),
  });
  if (lowerActKey !== actKey) {
    activityMap.delete(lowerActKey);
  }

  const nextProfiles = profiles.map((p) => {
    const matchesName = p.name.toLowerCase() === botName.toLowerCase();
    const matchesDisplay = Boolean(p.displayName && p.displayName.toLowerCase() === botName.toLowerCase());
    const matchesGw = !gatewayId || !p.gatewayId || p.gatewayId === gatewayId;
    if ((matchesName || matchesDisplay) && matchesGw) {
      const resolvedTs = numTs > 0 ? numTs : (positiveTimestamp(normalizeTimestamp(p.timestamp, 0)) ?? 0);
      return {
        ...p,
        lastMessage: cleanText || p.lastMessage,
        timestamp: resolvedTs,
        lastTime: resolvedTs > 0 ? formatTime(resolvedTs) : p.lastTime,
      };
    }
    return p;
  });

  nextProfiles.sort(compareProfilesStable);
  const updatedProfile = nextProfiles.find(
    (p) =>
      (!gatewayId || !p.gatewayId || p.gatewayId === gatewayId) &&
      (p.name.toLowerCase() === botName.toLowerCase() || (p.displayName && p.displayName.toLowerCase() === botName.toLowerCase()))
  );

  return {
    updatedProfile,
    profiles: nextProfiles,
  };
}

/** 同一张 BOT 行的身份键：多网关必须按 gatewayId + name 区分，同名 Bot 严禁互相串台。 */
function profileActivityIdentity(profile: AgentProfile): string {
  return `${profile.gatewayId ?? ''}::${profile.name}`;
}

/** 时间戳上界：超前超过一天视为时钟畸变或单位错误，按“无时间”处理，避免毒值被活动棘轮写盘永久保留。 */
const MAX_ACTIVITY_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

function positiveTimestamp(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return value <= Date.now() + MAX_ACTIVITY_FUTURE_SKEW_MS ? value : undefined;
}

/** 取候选里最大的毫秒时间戳；全部缺省时返回 undefined。 */
function latestTimestamp(values: readonly (number | undefined)[]): number | undefined {
  let latest: number | undefined;
  for (const value of values) {
    if (value !== undefined && (latest === undefined || value > latest)) latest = value;
  }
  return latest;
}

/**
 * 从 `canonical_session`（Bot 终身主工位 "Bot Chat"）提取可信的活动摘要与时间。
 *
 * 【设计意图 (Why)】
 *   网关 `profiles.list` 同时返回 `last_session`（该 Profile 最新普通会话）和
 *   `canonical_session`（该 Profile 的唯一 "Bot Chat" 主工位）。
 *   BOT 行的副标题与时间仅且必须来自主工位，绝不能读取 `last_session`；
 *   同时对于 0 消息的空主工位（`preview` 为空且 `message_count === 0`），
 *   绝不能把固定标题 `"Bot Chat"` 或创建时间当成已发生的对话摘要。
 */
function extractCanonicalSessionActivity(profile: AgentProfile): {
  message: string;
  lastActive?: number;
  startedAt?: number;
} {
  const cs = profile.canonical_session;
  if (!cs) {
    return { message: '' };
  }
  const preview = cleanMessageSnippet(cs.preview || '');
  const rawTitle = cs.title ? cleanMessageSnippet(cs.title) : '';
  const nonPlaceholderTitle = rawTitle && rawTitle !== 'Bot Chat' ? rawTitle : '';
  const messageCount =
    typeof cs.live_message_count === 'number'
      ? cs.live_message_count
      : typeof cs.message_count === 'number'
        ? cs.message_count
        : undefined;
  if (!preview && !nonPlaceholderTitle && messageCount === 0) {
    return { message: '' };
  }
  return {
    message: preview || nonPlaceholderTitle,
    lastActive: positiveTimestamp(normalizeTimestamp(cs.last_active, 0)),
    startedAt: positiveTimestamp(normalizeTimestamp(cs.started_at, 0)),
  };
}

/**
 * 把多网关聚合快照里的原始 Profile 投影为 BOT 行可展示的摘要与时间。
 *
 * 【设计意图 (Why)】
 *   网关 `profiles.list` 不返回 `lastMessage` / `lastTime` / `timestamp`，
 *   而是同时返回 `last_session`（普通会话）和 `canonical_session`（主工位 "Bot Chat"）。
 *   多网关协调器在健康变化、重连、休眠唤醒时都会用聚合快照整体替换 `state.profiles`：
 *   直接替换会抹掉 BOT 行的时间与摘要；无条件沿用上一轮又会把网关侧的新活动永久挡在门外。
 *   因此这里按「摘要与时间各自收敛到最新来源」处理，且只认 `canonical_session`。
 *
 * 【候选来源与规则 (Rules)】
 *   1. 载荷自带派生字段（从磁盘缓存恢复的 Profile）只在比上一轮/网关更新时接管；
 *   2. 上一轮投影结果只在时间戳 > 0（确有真实历史）时参选，用于空闲刷新不回退，
 *      也避免把人设描述替身当成历史继承；时间一律从时间戳重算，不沿用冻结的相对标签；
 *   3. 网关 `canonical_session` 代表该 Bot 唯一主工位，缺 `last_active` 时摘要仍接管、时间沿用上一轮
 *      （`started_at` 是创建时间，只用于没有任何时间时的展示，不参与新旧比较）；
 *      只有它的时间严格更旧时才让位给更晚的本地/缓存摘要。同时间戳优先网关，
 *      这样同一秒内完成的新回合不会被「保留上一轮」挡在门外。这里用毫秒严格序，
 *      刻意不复用 sessionMerge 的 1s 容差：单行摘要与时间错配比晚一轮显示更糟；
 *      若上轮/缓存只带了裸时间戳却没有任何摘要（如旧版本持久化残留），网关 `canonical_session`
 *      同时接管摘要与权威时间以自愈；
 *   4. 时间取所有来源里最新的毫秒值；所有来源都没有历史时原样返回 incoming，绝不凭空产生时间；
 *   5. 全程不读普通会话池与 `last_session`，旁聊会话不能冒充 BOT 主工位；
 *   6. 身份按 gatewayId + name 区分，多网关同名 Bot 各走各的。
 */
export function projectProfileActivity(params: {
  incoming: readonly AgentProfile[];
  previous?: readonly AgentProfile[];
  activityMap?: ReadonlyMap<string, BotActivityRecord>;
  formatTime: (timestamp: number) => string;
}): AgentProfile[] {
  const { incoming, previous = [], activityMap, formatTime } = params;
  if (incoming.length === 0) return [...incoming];

  const priorByIdentity = new Map<string, AgentProfile>();
  for (const prior of previous) priorByIdentity.set(profileActivityIdentity(prior), prior);

  return incoming.map((profile) => {
    const prior = priorByIdentity.get(profileActivityIdentity(profile));
    const localAct = lookupScopedActivity(activityMap, profile, profile.gatewayId);
    const localActTs = positiveTimestamp(normalizeTimestamp(localAct?.timestamp, 0));
    const localWatermark = positiveTimestamp(normalizeTimestamp(localAct?.verifiedCanonicalTs, 0));
    // 载荷与上一轮都可能来自旧版本/磁盘缓存，统一归一到毫秒后再比较，避免秒与毫秒互相压制。
    const payloadTs = positiveTimestamp(normalizeTimestamp(profile.timestamp, 0));
    const priorTs = positiveTimestamp(normalizeTimestamp(prior?.timestamp, 0));
    const payloadMessage = profile.lastMessage ?? '';
    // 上一轮只有携带真实历史时间戳时才可作为摘要来源，避免把人设描述替身当成活动继承
    const priorMessage = priorTs !== undefined ? prior?.lastMessage ?? '' : '';

    const canonical = extractCanonicalSessionActivity(profile);
    const canonicalCoveredByWatermark = Boolean(
      localWatermark !== undefined
      && canonical.lastActive !== undefined
      && canonical.lastActive <= localWatermark,
    );
    const canonicalLastActive = canonicalCoveredByWatermark ? undefined : canonical.lastActive;
    const canonicalStartedAt = canonicalCoveredByWatermark ? undefined : canonical.startedAt;
    const canonicalMessage = canonicalCoveredByWatermark ? '' : canonical.message;

    // 若本地/缓存仅有裸时间戳而无任何摘要（旧版本缓存污染残留），以 canonical_session 为权威自愈
    const isBareTimestampStub = canonicalMessage !== '' && priorMessage === '' && payloadMessage === '' && !localAct?.lastMessage;
    const isAllNoticeEmptyWatermark = Boolean(
      canonicalCoveredByWatermark && localAct && !localAct.lastMessage && localActTs === undefined,
    );
    const baseCandidates = canonicalCoveredByWatermark && localAct?.lastMessage && localActTs !== undefined
      ? [localActTs]
      : canonicalCoveredByWatermark
        ? [localActTs, payloadTs, priorTs]
        : [localActTs, payloadTs, priorTs, canonicalLastActive];
    const nextTimestamp = isAllNoticeEmptyWatermark
      ? 0
      : isBareTimestampStub
        ? (canonicalLastActive ?? canonicalStartedAt ?? latestTimestamp([payloadTs, priorTs]))
        : (latestTimestamp(baseCandidates) ?? canonicalStartedAt);

    let nextLastMessage = '';
    const localLatestTs = Math.max(payloadTs ?? 0, priorTs ?? 0, localActTs ?? 0);
    if (isAllNoticeEmptyWatermark) {
      nextLastMessage = profile.description ? cleanMessageSnippet(profile.description) : '';
    } else if (canonicalCoveredByWatermark && localAct?.lastMessage) {
      nextLastMessage = localAct.lastMessage;
    } else if (canonicalMessage && (canonicalLastActive === undefined || canonicalLastActive >= localLatestTs || isBareTimestampStub)) {
      nextLastMessage = canonicalMessage;
    } else if (localAct?.lastMessage && localActTs !== undefined && localActTs >= Math.max(payloadTs ?? 0, priorTs ?? 0)) {
      nextLastMessage = localAct.lastMessage;
    } else if (priorMessage && (payloadMessage === '' || (priorTs ?? 0) >= (payloadTs ?? 0))) {
      nextLastMessage = priorMessage;
    } else if (payloadMessage) {
      nextLastMessage = payloadMessage;
    } else {
      nextLastMessage = canonicalMessage;
    }

    const nextLastTime = nextTimestamp !== undefined && nextTimestamp > 0 ? formatTime(nextTimestamp) : (isAllNoticeEmptyWatermark ? '' : profile.lastTime);
    const resolvedMessage = isAllNoticeEmptyWatermark ? nextLastMessage : (nextLastMessage || profile.lastMessage);

    if (
      nextTimestamp === profile.timestamp
      && resolvedMessage === profile.lastMessage
      && nextLastTime === profile.lastTime
    ) {
      return profile;
    }

    const projected: AgentProfile = { ...profile };
    if (resolvedMessage !== undefined) projected.lastMessage = resolvedMessage;
    if (nextTimestamp !== undefined) projected.timestamp = nextTimestamp;
    if (nextLastTime !== undefined) projected.lastTime = nextLastTime;
    return projected;
  });
}

/**
 * 智能体副标题与时间联动纯函数（严格物理隔离与单一事实来源）
 *
 * 【约束与规则 (Rules)】
 * 仅且必须来自：
 * 1. 本地最新交互 (activityMap)；
 * 2. Forever Chat 缓存真实历史最后一条消息 (sessionMessagesCache)；
 * 3. 网关原始返回的 canonical_session（主工位）兜底，严禁读取 last_session（普通会话）；
 * 4. 本行已带的真实历史（多网关投影 / 磁盘缓存恢复），仅在它比上述来源更新时保留；
 * 5. 若从未产生过任何对话则回退至 description，时间为空。
 * 严禁使用普通会话池覆盖！时间戳更新的来源永远优先，避免异步快照把行推回旧值。
 */
export function syncBotProfiles(params: {
  profiles: AgentProfile[];
  activityMap: Map<string, BotActivityRecord>;
  foreverChatCache: Map<string, string>;
  sessionMessagesCache: Map<string, MinimalMessageLike[]>;
  formatTime: (ts: number) => string;
}): AgentProfile[] {
  const { profiles, activityMap, foreverChatCache, sessionMessagesCache, formatTime } = params;

  const nextProfiles = profiles.map((p) => {
    const gw = p.gatewayId;
    /**
     * 【不回退规则】本行已带真实历史（多网关协调器投影、磁盘缓存恢复）时，
     * 只允许被时间戳更新的来源改写。任何更旧的来源（含异步快照缺字段）都必须让位，
     * 否则 60s 刷新会把刚显示的新摘要/时间推回旧值，甚至清空成时间戳 0。
     */
    const carriedTs = positiveTimestamp(normalizeTimestamp(p.timestamp, 0));
    // 1. 本地最新交互最高优先（多网关按 gatewayId:botName 隔离，兼容小写 scopedBotKey）
    const localAct = lookupScopedActivity(activityMap, p, gw);
    const rawLocalTs = localAct ? normalizeTimestamp(localAct.timestamp, 0) : 0;
    const localActTs = positiveTimestamp(rawLocalTs);
    const localWatermark = localAct ? positiveTimestamp(normalizeTimestamp(localAct.verifiedCanonicalTs, 0)) : undefined;
    const effectiveLocalFreshness = Math.max(localActTs ?? 0, localWatermark ?? 0);
    // 超前/畸变时间戳的本地记录直接丢弃，绝不写回行的棘轮
    const localActPoisoned = rawLocalTs > 0 && localActTs === undefined;
    if (localAct && !localActPoisoned && (carriedTs === undefined || effectiveLocalFreshness >= carriedTs)) {
      const resolvedLocalTs = localActTs ?? 0;
      const isEmptyWatermark = resolvedLocalTs === 0 && !localAct.lastMessage && localWatermark !== undefined;
      return {
        ...p,
        lastMessage: isEmptyWatermark ? (p.description ? cleanMessageSnippet(p.description) : '') : localAct.lastMessage,
        timestamp: resolvedLocalTs,
        lastTime: isEmptyWatermark ? '' : formatTime(resolvedLocalTs),
      };
    }

    // 2. 探查专职 Bot 终身主工位（Forever Chat）缓存中的真实最新对话（过滤系统通知等非 user 类型）
    const foreverChatId = lookupScopedForeverChat(foreverChatCache, p, gw);
    let cachedMaxRawTs = 0;
    if (foreverChatId) {
      const cachedMsgs =
        (gw ? sessionMessagesCache.get(`${gw}::${foreverChatId}`) : undefined) ??
        sessionMessagesCache.get(foreverChatId);
      if (cachedMsgs && cachedMsgs.length > 0) {
        for (const m of cachedMsgs) {
          const ts = positiveTimestamp(normalizeTimestamp(m.rawTimestamp ?? m.timestamp ?? m.created_at, 0)) ?? 0;
          if (ts > cachedMaxRawTs) cachedMaxRawTs = ts;
        }
        const visibleMsgs = cachedMsgs.filter((m) => (m.displayKind || 'user') === 'user');
        if (visibleMsgs.length > 0) {
          const lastMsg = visibleMsgs[visibleMsgs.length - 1];
          const previewText = extractMessagePreview(lastMsg);
          const rawTs = lastMsg.rawTimestamp ?? lastMsg.timestamp ?? lastMsg.created_at;
          // 消息时间同样要过界：缓存里的超前时间不得把行钉死
          const numTs = positiveTimestamp(normalizeTimestamp(rawTs, 0)) ?? 0;
          const resolvedTs = numTs > 0 ? numTs : (carriedTs ?? 0);
          const freshness = Math.max(numTs, cachedMaxRawTs);
          if (carriedTs === undefined || freshness >= carriedTs) {
            return {
              ...p,
              lastMessage: previewText || p.lastMessage,
              timestamp: resolvedTs,
              lastTime: resolvedTs > 0 ? formatTime(resolvedTs) : (p.lastTime || ''),
            };
          }
        }
      }
    }

    // 3. 冷启动兜底：从网关原始返回的 canonical_session（主工位）提取，绝不读取 last_session
    const canonical = extractCanonicalSessionActivity(p);
    const canonicalTs = canonical.lastActive ?? 0;
    const canonicalSuppressed = Boolean(
      canonicalTs > 0
      && ((localWatermark !== undefined && canonicalTs <= localWatermark) || cachedMaxRawTs >= canonicalTs),
    );
    if (!canonicalSuppressed && (canonical.message || canonical.lastActive !== undefined || canonical.startedAt !== undefined)) {
      const preview = canonical.message;
      // 新鲜度只认 last_active；started_at 是创建时间，仅在完全没有时间时用于展示。
      // 两者都必须过界，否则原始 canonical_session 里的超前值会在这里被写回行并每轮复活。
      const lastActiveMs = canonical.lastActive ?? 0;
      const startedAtMs = canonical.startedAt ?? 0;
      if (!p.lastMessage && preview && lastActiveMs > 0) {
        return {
          ...p,
          lastMessage: preview,
          timestamp: lastActiveMs,
          lastTime: formatTime(lastActiveMs),
        };
      }
      if (carriedTs === undefined || lastActiveMs === 0 || lastActiveMs >= carriedTs) {
        const displayTs = lastActiveMs > 0 ? lastActiveMs : (carriedTs ?? startedAtMs);
        return {
          ...p,
          lastMessage: preview || p.lastMessage,
          timestamp: displayTs,
          lastTime: displayTs > 0 ? formatTime(displayTs) : '',
        };
      }
    }

    // 4. 本行已带真实历史：沿用并重算相对时间，绝不因来源暂缺而回退；
    //    不得把 description 冒充成摘要写进 lastMessage，否则下一轮会被人设文案压住真实活动
    if (carriedTs !== undefined) {
      return { ...p, timestamp: carriedTs, lastTime: formatTime(carriedTs) };
    }

    // 5. 若从未产生过任何对话，副标题使用人设描述，时间清空，严禁拿无关普通会话冒充
    return {
      ...p,
      lastMessage: p.description ? cleanMessageSnippet(p.description) : p.lastMessage,
      lastTime: '',
      timestamp: 0,
    };
  });

  return nextProfiles.sort(compareProfilesStable);
}

/**
 * 将当前活动会话的最新真实消息与时间反哺给左侧栏对应的卡片实体
 */
export function syncActiveSessionToBot(params: {
  sessionId: string;
  messages: MinimalMessageLike[];
  foreverChatCache: Map<string, string>;
  activeFocusBotName?: string;
  profiles: AgentProfile[];
  activityMap: Map<string, BotActivityRecord>;
  formatTime: (ts: number) => string;
  gatewayId?: string;
  observedMaxTimestamp?: number;
}): { matchedBotName: string | null; updatedText: string; updatedTimestamp: number; profiles: AgentProfile[] } | null {
  const {
    sessionId,
    messages,
    foreverChatCache,
    activeFocusBotName,
    profiles,
    activityMap,
    formatTime,
    gatewayId,
    observedMaxTimestamp,
  } = params;
  if (!sessionId || messages.length === 0) return null;

  let maxRawTs = positiveTimestamp(normalizeTimestamp(observedMaxTimestamp, 0)) ?? 0;
  for (const m of messages) {
    const ts = positiveTimestamp(normalizeTimestamp(m.rawTimestamp ?? m.timestamp ?? m.created_at, 0)) ?? 0;
    if (ts > maxRawTs) maxRawTs = ts;
  }
  const visibleMessages = messages.filter((m) => (m.displayKind || 'user') === 'user');
  if (visibleMessages.length === 0) return null;

  const lastMsg = visibleMessages[visibleMessages.length - 1];
  const lastText = extractMessagePreview(lastMsg);
  const rawTs = lastMsg.rawTimestamp ?? lastMsg.timestamp ?? lastMsg.created_at;
  const numTs = positiveTimestamp(normalizeTimestamp(rawTs, 0)) ?? 0;

  let matchedBotName: string | null = null;
  for (const [rawKey, fId] of foreverChatCache.entries()) {
    if (fId !== sessionId) continue;
    const colonIdx = rawKey.indexOf(':');
    if (colonIdx > 0) {
      const keyGw = rawKey.slice(0, colonIdx);
      if (gatewayId && keyGw !== gatewayId) continue;
      matchedBotName = rawKey.slice(colonIdx + 1);
      break;
    }
    matchedBotName = rawKey;
    break;
  }
  if (!matchedBotName && activeFocusBotName) {
    matchedBotName = activeFocusBotName;
  }

  if (matchedBotName) {
    const matchedProfile = profiles.find(
      (p) =>
        (!gatewayId || !p.gatewayId || p.gatewayId === gatewayId) &&
        (p.name.toLowerCase() === matchedBotName.toLowerCase() ||
          Boolean(p.displayName && p.displayName.toLowerCase() === matchedBotName.toLowerCase())),
    );
    const existingAct = matchedProfile
      ? lookupScopedActivity(activityMap, matchedProfile, gatewayId)
      : activityMap.get(botActivityKey(matchedBotName, gatewayId));
    const prevTs = positiveTimestamp(normalizeTimestamp(existingAct?.timestamp, 0))
      ?? positiveTimestamp(normalizeTimestamp(matchedProfile?.timestamp, 0))
      ?? 0;
    // 主工位真实消息带有效时间戳时，以它为准（可自愈旧版缓存残留的普通会话时间戳）；
    // 只有消息缺有效时间戳（例如纯时钟串 '14:23'）时才沿用 prevTs。
    const effectiveTs = numTs > 0 ? numTs : prevTs;
    if (effectiveTs === 0 && !lastText) return null;
    const res = applyBotActivity({
      profiles,
      activityMap,
      botName: matchedBotName,
      text: lastText,
      timestamp: effectiveTs,
      formatTime,
      gatewayId,
      verifiedCanonicalTs: maxRawTs > effectiveTs ? maxRawTs : undefined,
    });
    return {
      matchedBotName,
      updatedText: lastText,
      updatedTimestamp: effectiveTs,
      profiles: res.profiles,
    };
  }

  return null;
}

/**
 * 顶栏标题根据当前互斥焦点精准解析纯函数（PR-3e 订正：移除 🤖 与 (Forever Chat) 冗余）。
 * 设计意图 (Why)：顶栏标题只承担当前聚焦实体或会话的权威命名，视觉上由专用头像组件承载身份，文字不再夹带假 emoji；
 * 防范的历史坑 (Pitfall)：曾硬编码 `🤖 ${name} (Forever Chat)` 导致标题冗长臃肿且与桌面端标题栏原生视觉割裂；
 * 约束与规则 (Rules)：专职智能体返回其 displayName/name；群聊返回群名；会话返回会话标题；未连接返回 notConnectedTitle。
 */
export function resolveTitlebarTitle(params: {
  activeFocus?: { type: 'bot'; botName: string; gatewayId?: string } | { type: 'session'; sessionId: string; gatewayId?: string } | { type: 'group'; roomId: string; gatewayId?: string };
  profiles: AgentProfile[];
  groupRooms?: Array<{ roomId: string; name: string; gatewayId?: string }>;
  sessions?: Array<{ id: string; title: string; gatewayId?: string }>;
  activeSessionId?: string;
  defaultTitle: string;
  notConnectedTitle: string;
  defaultRoomName: string;
  isConnected: boolean;
  profileName?: string;
}): string {
  const {
    activeFocus,
    profiles,
    groupRooms = [],
    sessions = [],
    activeSessionId,
    defaultTitle,
    notConnectedTitle,
    defaultRoomName,
    isConnected,
    profileName,
  } = params;

  if (activeFocus?.type === 'bot') {
    const targetGw = activeFocus.gatewayId;
    const focusBot = profiles.find(
      (p) =>
        (!targetGw || !p.gatewayId || p.gatewayId === targetGw) &&
        (p.name.toLowerCase() === activeFocus.botName.toLowerCase() ||
          (p.displayName && p.displayName.toLowerCase() === activeFocus.botName.toLowerCase()))
    );
    // 【规则】Profile 尚在加载或不在列表里时，绝不把内部 name 当身份展示（会露出 "default" 这类占位名）；
    // 回落应用标题，等真实 Profile 到达后再显示其身份。
    if (!focusBot) return defaultTitle;
    return focusBot.displayName || focusBot.name;
  }

  if (activeFocus?.type === 'group') {
    const targetGw = activeFocus.gatewayId;
    const focusGroup =
      groupRooms.find((g) => g.roomId === activeFocus.roomId && (!targetGw || !g.gatewayId || g.gatewayId === targetGw)) ??
      groupRooms.find((g) => g.roomId === activeFocus.roomId);
    return focusGroup?.name || defaultRoomName;
  }

  if (activeSessionId) {
    const targetGw = activeFocus?.gatewayId;
    const activeSession =
      sessions.find((s) => s.id === activeSessionId && (!targetGw || !s.gatewayId || s.gatewayId === targetGw)) ??
      sessions.find((s) => s.id === activeSessionId);
    if (activeSession) {
      const rawTitle = activeSession.title;
      return rawTitle === 'Bot Chat' ? (profileName || 'default') : rawTitle;
    }
  }

  return isConnected ? defaultTitle : notConnectedTitle;
}

export type TitlebarAvatarDescriptor =
  | { kind: 'bot'; avatar?: string; name: string }
  | { kind: 'group'; members: string[]; profiles: Array<{ name: string; avatar?: string; displayName?: string; gatewayId?: string }> };

/**
 * 顶栏当前激活实体头像解析纯函数（PR-3e 收敛：支持专职 Bot 真实头像与群聊真实拼图微头像）。
 * 设计意图 (Why)：当焦点处于专职智能体（type === 'bot'）或多智能体群聊（type === 'group'）时，
 *   顶栏需要渲染该实体的真实头像；彻底杜绝假 emoji 🤖/👥 假冒头像；
 * 防范的历史坑 (Pitfall)：群聊曾完全降级无头像，导致标题栏在切换群聊时头像突兀闪烁消失并夹带伪 emoji；
 * 约束与规则 (Rules)：纯函数无副作用，找不到匹配实体时安全降级返回 undefined。
 */
export function resolveTitlebarAvatar(params: {
  activeFocus?: { type: 'bot'; botName: string; gatewayId?: string } | { type: 'session'; sessionId: string; gatewayId?: string } | { type: 'group'; roomId: string; gatewayId?: string };
  profiles: AgentProfile[];
  groupRooms?: Array<{ roomId: string; name: string; members?: string[]; gatewayId?: string }>;
  profileName?: string;
  activeSessionId?: string;
  sessions?: Array<{ id: string; title: string; botName?: string; gatewayId?: string }>;
  gatewayId?: string;
}): TitlebarAvatarDescriptor | undefined {
  const { activeFocus, profiles, groupRooms = [], profileName, activeSessionId, sessions = [], gatewayId } = params;

  if (activeFocus?.type === 'group') {
    const targetGw = activeFocus.gatewayId || gatewayId;
    const focusGroup =
      groupRooms.find((g) => g.roomId === activeFocus.roomId && (!targetGw || !g.gatewayId || g.gatewayId === targetGw)) ??
      groupRooms.find((g) => g.roomId === activeFocus.roomId);
    if (focusGroup) {
      const roomGw = focusGroup.gatewayId || targetGw;
      return {
        kind: 'group',
        members: focusGroup.members || [],
        profiles: profiles
          .filter((p) => !roomGw || !p.gatewayId || p.gatewayId === roomGw)
          .map((p) => ({
            name: p.name,
            avatar: p.avatar,
            displayName: p.displayName,
            ...(p.gatewayId ? { gatewayId: p.gatewayId } : {}),
          })),
      };
    }
    return undefined;
  }

  let targetName: string | undefined;
  let targetGw: string | undefined = activeFocus?.gatewayId || gatewayId;

  if (activeFocus?.type === 'bot') {
    targetName = activeFocus.botName;
  } else if (activeSessionId) {
    const activeSession =
      sessions.find((s) => s.id === activeSessionId && (!targetGw || !s.gatewayId || s.gatewayId === targetGw)) ??
      sessions.find((s) => s.id === activeSessionId);
    if (activeSession && (activeSession.title === 'Bot Chat' || activeSession.botName)) {
      targetName = activeSession.botName || profileName || 'default';
      if (activeSession.gatewayId) targetGw = activeSession.gatewayId;
    }
  }

  if (!targetName) return undefined;

  const found = profiles.find(
    (p) =>
      (!targetGw || !p.gatewayId || p.gatewayId === targetGw) &&
      (p.name.toLowerCase() === targetName!.toLowerCase() ||
        (p.displayName && p.displayName.toLowerCase() === targetName!.toLowerCase()))
  );

  // 【规则】Profile 尚未到达时不出头像，也不把内部 name 当身份：加载期顶栏保持空白，
  // 数据到达后由真实 displayName/avatar 接管，避免出现 "default" 这类占位身份。
  if (!found) return undefined;

  return {
    kind: 'bot',
    avatar: found.avatar,
    name: found.displayName || found.name,
  };
}
