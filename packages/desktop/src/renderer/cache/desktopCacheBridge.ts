/**
 * 客户端持久化缓存桥接领域（Desktop Cache Bridge）
 *
 * 【设计意图 (Why)】
 *   将客户端 IndexedDB 缓存存储与 UI 层实体视图之间的双向转换、
 *   冷启动快照恢复、串行写入链及分桶持久化逻辑从庞大的 renderer/index.ts 中完全剥离。
 *   保持领域逻辑无 DOM 依赖，使缓存同步具备纯 Node 单测验证能力。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 临时主键污染：没有真实 rowId 的消息（如 usr-/ast- 临时键）绝不落盘；
 *   2. 分桶纯洁性：血缘追溯的父会话消息不得混入当前会话分桶，否则翻页游标越界；
 *   3. 并发写入冲突：会话与群聊共享统一索引键，必须经由 enqueueIndexWrite 串行链执行。
 *
 * 【约束与规则 (Rules)】
 *   - 纯逻辑领域，不直接操作全局 document / window；
 *   - 转换函数纯净无副作用，缺失字段按领域默认值严格回退。
 */

import {
  DEFAULT_CACHE_GATEWAY_ID,
  ROOM_CACHE_GATEWAY_ID,
  resolveCacheGatewayId,
  type CachedMessageRow,
  type CachedSessionSummary,
  type CachedAgentSummary,
  type CacheChannelRef,
  type CacheService,
  type NormalizedSession,
  type AgentProfile,
  isKnownDisplayKind,
  normalizeTimestamp,
} from '@hermes-flux/core';
import {
  type LeftRailGroupRoom,
  type MessageViewModel,
  formatLeftRailTime,
} from '@hermes-flux/ui';
import { resolveDurableOrderKey } from '../persistence/persistedJson.js';

/** 格式化会话展示时间 */
export function formatSessionTime(timestamp: number): string {
  if (!timestamp || timestamp <= 0) return '';
  return formatLeftRailTime(timestamp);
}

/** 消息缓存上限：每会话 5000 行。 */
export const MESSAGE_CACHE_LIMIT = 5000;

/** 把缓存索引行还原成渲染层使用的会话结构（保留 `'__default__'` 归属，仅剥离 `'__room__'` 哨兵）。 */
export function toNormalizedSession(row: CachedSessionSummary): NormalizedSession {
  const hasGateway = Boolean(row.gatewayId && row.gatewayId !== ROOM_CACHE_GATEWAY_ID);
  return {
    id: row.id,
    title: row.title,
    model: '',
    time: formatSessionTime(row.timestamp),
    preview: row.preview || '',
    isArchived: row.isArchived,
    timestamp: row.timestamp,
    hidden: row.hidden,
    unread: row.unread,
    pinned: row.pinned,
    botName: row.botName,
    projectId: row.projectId,
    ...(hasGateway ? { gatewayId: row.gatewayId } : {}),
  };
}

/** 把渲染层会话结构收敛成缓存索引行。 */
export function toCachedSession(
  row: NormalizedSession,
  defaultProfile: string = 'default',
  gatewayId?: string
): CachedSessionSummary {
  return {
    id: row.id,
    gatewayId: resolveCacheGatewayId({ kind: 'session', gatewayId }),
    profile: row.botName || defaultProfile,
    kind: 'session',
    title: row.title,
    preview: row.preview || undefined,
    timestamp: row.timestamp,
    isArchived: Boolean(row.isArchived),
    hidden: Boolean(row.hidden),
    pinned: Boolean(row.pinned),
    unread: Boolean(row.unread),
    botName: row.botName,
    projectId: row.projectId,
  };
}

/** 把缓存群聊行还原成左轨群聊结构。 */
export function toLeftRailGroupRoom(row: CachedSessionSummary): LeftRailGroupRoom {
  return {
    roomId: row.id,
    name: row.title,
    members: row.members ?? [],
    createdAt: row.timestamp,
    updatedAt: row.timestamp,
    ...(row.ownerGatewayId ? { gatewayId: row.ownerGatewayId } : {}),
  };
}

/** 把左轨群聊结构收敛成缓存索引行（群聊固定写入 `__room__`，profile 固定空串，真实属主网关写入 `ownerGatewayId`）。 */
export function toCachedGroup(room: LeftRailGroupRoom): CachedSessionSummary {
  return {
    id: room.roomId,
    gatewayId: ROOM_CACHE_GATEWAY_ID,
    ...(room.gatewayId ? { ownerGatewayId: room.gatewayId } : {}),
    profile: '',
    kind: 'group',
    title: room.name,
    timestamp: room.updatedAt ?? room.createdAt ?? Date.now(),
    isArchived: false,
    hidden: false,
    pinned: false,
    unread: false,
    members: room.members ?? [],
    memberCount: room.members?.length ?? 0,
  };
}

/** 把缓存消息行还原成渲染层消息视图（保留 `'__default__'` 归属，仅剥离 `'__room__'` 哨兵）。 */
export function toMessageViewModel(row: CachedMessageRow, gatewayId?: string): MessageViewModel {
  const rowGw =
    row.gatewayId && row.gatewayId !== ROOM_CACHE_GATEWAY_ID
      ? row.gatewayId
      : undefined;
  const resolvedGw = gatewayId || rowGw;
  return {
    id: `row-${row.orderKey}`,
    ...(resolvedGw ? { gatewayId: resolvedGw } : {}),
    rowId: row.orderKey,
    role: row.role,
    content: row.text,
    thought: row.reasoning,
    toolCalls: row.toolCalls?.map((call) => ({
      id: call.toolId,
      name: call.name,
      status: call.status === 'done' ? 'completed' : call.status === 'error' ? 'failed' : 'running',
      args: call.argsText || '',
      output: call.resultText,
      ...(call.imagePath ? { imagePath: call.imagePath } : {}),
      ...(call.inlineDiff ? { inlineDiff: call.inlineDiff } : {}),
    })),
    timestamp: formatSessionTime(row.timestamp),
    rawTimestamp: row.timestamp,
    displayKind: isKnownDisplayKind(row.displayKind) ? row.displayKind : 'user',
    displayMetadata: row.displayMetadata,
    attachments: row.attachments,
  };
}

/**
 * 把渲染层消息视图收敛成缓存行。
 *
 * 【规则】没有可靠 `rowId` 的消息不落盘——临时主键（`usr-` / `ast-`）写进缓存后，
 * 下次启动会与真实行号对不上，产生重复消息。
 */
export function toCachedMessage(
  view: MessageViewModel,
  ref: CacheChannelRef
): CachedMessageRow | null {
  const orderKey = resolveDurableOrderKey(view);
  if (orderKey === null) return null;

  return {
    gatewayId: resolveCacheGatewayId(ref),
    profile: ref.profile,
    channel: ref.channel,
    channelId: ref.channelId,
    orderKey,
    role: view.role,
    text: view.content,
    reasoning: view.thought,
    toolCalls: view.toolCalls?.map((call) => ({
      toolId: call.id,
      name: call.name,
      argsText: call.args,
      resultText: call.output,
      status: call.status === 'completed' ? 'done' : call.status === 'failed' ? 'error' : 'running',
      ...(call.imagePath ? { imagePath: call.imagePath } : {}),
      ...(call.inlineDiff ? { inlineDiff: call.inlineDiff } : {}),
    })),
    timestamp: view.rawTimestamp ?? Date.now(),
    status: 'complete',
    displayKind: view.displayKind,
    displayMetadata: view.displayMetadata,
    attachments: view.attachments,
  };
}

/** 把缓存 Agent 行还原成渲染层档案结构（保留 `'__default__'` 归属）。 */
export function toAgentProfile(row: CachedAgentSummary): AgentProfile {
  const hasGateway = Boolean(row.gatewayId && row.gatewayId !== ROOM_CACHE_GATEWAY_ID);
  return {
    name: row.name,
    displayName: row.displayName,
    description: row.description || '',
    model: row.model || '',
    avatar: row.avatar,
    hasAvatar: row.hasAvatar,
    timestamp: row.lastSessionLastActive,
    ...(hasGateway ? { gatewayId: row.gatewayId } : {}),
  };
}

/** 按网关分桶的串行索引写入链管理器 */
export class IndexWriteQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  public enqueue(
    task: () => Promise<void>,
    bucketKey: string = DEFAULT_CACHE_GATEWAY_ID,
  ): void {
    const bucket = resolveCacheGatewayId({ gatewayId: bucketKey });
    const tail = this.tails.get(bucket) ?? Promise.resolve();
    const next = tail.then(task, task).catch(() => undefined);
    this.tails.set(bucket, next);
  }
}

/** 全局单例索引写入链 */
export const defaultIndexWriteQueue = new IndexWriteQueue();

/** 权威会话列表写入缓存：按可选 gatewayId 分桶，保留既有群聊行，只替换 session 行。 */
export function persistSessionsToCache(
  sessions: NormalizedSession[],
  cacheService: CacheService,
  defaultProfile: string = 'default',
  queue: IndexWriteQueue = defaultIndexWriteQueue,
  gatewayId?: string
): void {
  const rows = sessions.map((s) => toCachedSession(s, defaultProfile, gatewayId));
  const bucketKey = resolveCacheGatewayId({ kind: 'session', gatewayId });
  queue.enqueue(async () => {
    const existing = await cacheService.readSessions(gatewayId);
    const groups = existing.filter((row) => row.kind === 'group');
    await cacheService.writeSessions([...groups, ...rows], gatewayId);
  }, bucketKey);
}

/** 权威群聊列表写入缓存：多网关时落入 `__room__` 稳定哨兵桶，保留既有会话行，只替换 group 行。 */
export function persistGroupsToCache(
  rooms: LeftRailGroupRoom[],
  cacheService: CacheService,
  queue: IndexWriteQueue = defaultIndexWriteQueue,
  gatewayId?: string
): void {
  const rows = rooms.map(toCachedGroup);
  const scopedBucket = gatewayId ? ROOM_CACHE_GATEWAY_ID : undefined;
  queue.enqueue(async () => {
    const existing = await cacheService.readSessions(scopedBucket);
    const sessions = existing.filter((row) => row.kind === 'session');
    await cacheService.writeSessions([...sessions, ...rows], scopedBucket);
  }, scopedBucket ?? DEFAULT_CACHE_GATEWAY_ID);
}

/** 权威 Agent 列表写入缓存（异步，失败不影响渲染）。 */
export function persistAgentsToCache(
  profiles: AgentProfile[],
  cacheService: CacheService,
  gatewayId?: string
): void {
  const resolvedGateway = gatewayId ? resolveCacheGatewayId({ gatewayId }) : undefined;
  void cacheService.writeAgents(
    profiles.map((p) => {
      const cs = p.canonical_session;
      const csPreview = typeof cs?.preview === 'string' ? cs.preview.trim() : '';
      const csCount =
        typeof cs?.live_message_count === 'number'
          ? cs.live_message_count
          : typeof cs?.message_count === 'number'
            ? cs.message_count
            : undefined;
      const hasCanonicalHistory = Boolean(cs && (csPreview.length > 0 || csCount === undefined || csCount > 0));
      const canonicalActiveMs =
        hasCanonicalHistory && typeof cs?.last_active === 'number'
          ? normalizeTimestamp(cs.last_active, 0)
          : 0;
      const lastSessionLastActive =
        typeof p.timestamp === 'number' && Number.isFinite(p.timestamp) && p.timestamp > 0
          ? p.timestamp
          : canonicalActiveMs > 0
            ? canonicalActiveMs
            : p.timestamp;
      return {
        ...(resolvedGateway ? { gatewayId: resolvedGateway } : {}),
        name: p.name,
        displayName: p.displayName,
        description: p.description,
        model: p.model,
        avatar: p.avatar,
        hasAvatar: Boolean(p.hasAvatar),
        lastSessionLastActive,
      };
    }),
    gatewayId,
  );
}

/** 把一次 REST 窗口写入持久化缓存（异步，失败只降级为纯内存）。 */
export function persistMessagesToCache(
  ref: CacheChannelRef,
  messages: MessageViewModel[],
  fenceMax: number,
  cacheService: CacheService
): void {
  const rows: CachedMessageRow[] = [];
  for (const message of messages) {
    if (message.sessionId && message.sessionId !== ref.channelId) continue;
    const row = toCachedMessage(message, ref);
    if (row) {
      row.displaySeq = rows.length + 1;
      rows.push(row);
    }
  }
  if (rows.length === 0) return;
  void cacheService.applyRemoteWindow(ref, rows, fenceMax, undefined, { replaceWindow: true }).catch(() => undefined);
}

/** 把当前流式回合已获权威 rowId 的消息写入客户端持久化缓存。 */
export function persistTurnToCache(
  sessionId: string,
  botName: string | undefined | null,
  messages: MessageViewModel[],
  cacheService: CacheService,
  isRoom: boolean,
  defaultProfile: string = 'default',
  gatewayId?: string
): void {
  if (!sessionId) return;
  const ref: CacheChannelRef = {
    gatewayId: isRoom ? ROOM_CACHE_GATEWAY_ID : resolveCacheGatewayId({ gatewayId }),
    profile: isRoom ? '' : (botName || defaultProfile || 'default'),
    channel: isRoom ? 'room' : 'session',
    channelId: sessionId,
  };
  const rows: CachedMessageRow[] = [];
  for (const message of messages) {
    const row = toCachedMessage(message, ref);
    if (row) rows.push(row);
  }
  if (rows.length > 0) {
    void cacheService.appendRows(ref, rows).catch(() => undefined);
  }
}

/** 统一按 `gatewayId` 分桶持久化会话索引（`N = 1` 与多网关同轨，仅未配置网关列表时退回默认桶）。 */
export function persistMultiGatewaySessionsToCache(
  sessions: NormalizedSession[],
  cacheService: CacheService,
  defaultProfile: string = 'default',
  queue: IndexWriteQueue = defaultIndexWriteQueue,
  gatewayIds: readonly string[] = [],
  _gatewayCount = 1,
  options?: { hasConfiguredGateways?: boolean },
): void {
  const validGwIds = gatewayIds.filter(Boolean);
  if (validGwIds.length === 0) {
    if (options?.hasConfiguredGateways) return;
    persistSessionsToCache(sessions, cacheService, defaultProfile, queue);
    return;
  }
  const byGw = new Map<string, NormalizedSession[]>();
  for (const gwId of validGwIds) {
    byGw.set(gwId, []);
  }
  const fallbackGw = validGwIds[0];
  for (const s of sessions) {
    const targetGw = s.gatewayId || fallbackGw;
    const list = byGw.get(targetGw) ?? [];
    list.push(s);
    byGw.set(targetGw, list);
  }
  for (const [gwId, list] of byGw.entries()) {
    persistSessionsToCache(list, cacheService, defaultProfile, queue, gwId);
  }
}

/** 统一按 `__room__` 哨兵桶持久化群聊索引（消除 `1↔2` 分叉）。 */
export function persistMultiGatewayGroupsToCache(
  rooms: LeftRailGroupRoom[],
  cacheService: CacheService,
  queue: IndexWriteQueue = defaultIndexWriteQueue,
  _gatewayCount = 1,
): void {
  persistGroupsToCache(rooms, cacheService, queue, ROOM_CACHE_GATEWAY_ID);
}

/** 统一按 `gatewayId` 分桶持久化 Agent 索引（`N = 1` 与多网关同轨）。 */
export function persistMultiGatewayAgentsToCache(
  profiles: AgentProfile[],
  cacheService: CacheService,
  gatewayIds: readonly string[] = [],
  _gatewayCount = 1,
  options?: { hasConfiguredGateways?: boolean },
): void {
  const validGwIds = gatewayIds.filter(Boolean);
  if (validGwIds.length === 0) {
    if (options?.hasConfiguredGateways) return;
    persistAgentsToCache(profiles, cacheService);
    return;
  }
  const byGw = new Map<string, AgentProfile[]>();
  for (const gwId of validGwIds) {
    byGw.set(gwId, []);
  }
  const fallbackGw = validGwIds[0];
  for (const p of profiles) {
    const targetGw = p.gatewayId || fallbackGw;
    const list = byGw.get(targetGw) ?? [];
    list.push(p);
    byGw.set(targetGw, list);
  }
  for (const [gwId, list] of byGw.entries()) {
    persistAgentsToCache(list, cacheService, gwId);
  }
}

/** 归一化头像缓存键：保留网关 ID 原样大小写，仅将 Bot 名部分转小写。 */
export function normalizeAvatarCacheKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  const sepIdx = trimmed.indexOf(':');
  if (sepIdx > 0) {
    const gwId = trimmed.slice(0, sepIdx).trim();
    const botKey = trimmed.slice(sepIdx + 1).trim().toLowerCase();
    return `${gwId}:${botKey}`;
  }
  return trimmed.toLowerCase();
}

/** 提取头像缓存键的网关前缀；无网关前缀时返回 undefined。 */
export function extractAvatarCacheGatewayId(rawKey: string): string | undefined {
  const sepIdx = rawKey.indexOf(':');
  return sepIdx > 0 ? rawKey.slice(0, sepIdx) : undefined;
}

/** 从 localStorage 恢复头像内存缓存；已配置网关时跳过无前缀旧键与已停用/删除的网关。 */
export function hydrateAvatarCacheFromStorage(
  target: Map<string, string>,
  storageKey: string,
  allowedGatewayIds?: readonly string[],
  options?: {
    hasConfiguredGateways?: boolean;
    storage?: { getItem(key: string): string | null } | null;
  },
): void {
  try {
    const store = options?.storage !== undefined ? options.storage : typeof localStorage !== 'undefined' ? localStorage : null;
    const raw = store?.getItem(storageKey);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const allowedSet = new Set((allowedGatewayIds ?? []).filter(Boolean));
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v !== 'string' || !v) continue;
      const norm = normalizeAvatarCacheKey(k);
      const gw = extractAvatarCacheGatewayId(norm);
      if (options?.hasConfiguredGateways) {
        if (!gw || !allowedSet.has(gw)) continue;
      }
      target.set(norm, v);
    }
  // gate-degrade: 本地头像恢复失败可安全跳过
  } catch {}
}

/** 将 IndexedDB 恢复的头像映射合入内存缓存，保持 gatewayId 大小写并过滤无前缀旧键。 */
export function mergeAvatarsIntoCache(
  target: Map<string, string>,
  avatars: Record<string, string> | undefined,
  options?: { hasConfiguredGateways?: boolean },
): void {
  if (!avatars) return;
  for (const [k, v] of Object.entries(avatars)) {
    if (typeof v !== 'string' || !v) continue;
    const norm = normalizeAvatarCacheKey(k);
    if (options?.hasConfiguredGateways && !extractAvatarCacheGatewayId(norm)) continue;
    target.set(norm, v);
  }
}

/** 按 gatewayId 分桶持久化头像缓存；已配置网关时不向全局无前缀桶回写旧键。 */
export function persistMultiGatewayAvatarsToCache(
  avatarCache: ReadonlyMap<string, string>,
  cacheService: CacheService,
  storageKey: string,
  enabledGatewayIds: readonly string[] = [],
  options?: {
    hasConfiguredGateways?: boolean;
    storage?: { setItem(key: string, val: string): void } | null;
  },
): void {
  const validGwIds = enabledGatewayIds.filter(Boolean);
  const validIdSet = new Set(validGwIds);
  const store = options?.storage !== undefined ? options.storage : typeof localStorage !== 'undefined' ? localStorage : null;

  if (options?.hasConfiguredGateways) {
    const storageObj: Record<string, string> = {};
    const byGw = new Map<string, Record<string, string>>();
    for (const gwId of validGwIds) byGw.set(gwId, {});
    for (const [rawKey, value] of avatarCache.entries()) {
      if (typeof value !== 'string' || !value) continue;
      const norm = normalizeAvatarCacheKey(rawKey);
      const gw = extractAvatarCacheGatewayId(norm);
      if (!gw) continue;
      storageObj[norm] = value;
      const bucket = validIdSet.has(gw) ? byGw.get(gw) : undefined;
      if (bucket) bucket[norm] = value;
    }
    try {
      store?.setItem(storageKey, JSON.stringify(storageObj));
    // gate-degrade: 头像写入持久化存储失败降级
    } catch {}
    for (const [gwId, bucket] of byGw.entries()) {
      void cacheService.writeAvatars(bucket, gwId).catch(() => {});
    }
    return;
  }

  const obj: Record<string, string> = {};
  for (const [rawKey, value] of avatarCache.entries()) {
    if (typeof value !== 'string' || !value) continue;
    obj[normalizeAvatarCacheKey(rawKey)] = value;
  }
  try {
    store?.setItem(storageKey, JSON.stringify(obj));
  // gate-degrade: 头像写入持久化存储失败降级
  } catch {}
  void cacheService.writeAvatars(obj).catch(() => {});
}

/** 冷启动读取单/多网关持久化索引快照（含按网关分桶头像与历史无前缀键一次性惰性迁移删除）。 */
export async function restoreMultiGatewayCacheSnapshot(
  cacheService: CacheService,
  gatewayIds: readonly string[] = [],
  readSingleFallback?: () => Promise<readonly [CachedSessionSummary[], CachedAgentSummary[], Record<string, string>]>,
  options?: { hasConfiguredGateways?: boolean },
): Promise<{
  sessions: CachedSessionSummary[];
  agents: CachedAgentSummary[];
  avatars: Record<string, string>;
}> {
  const validIds = gatewayIds.filter(Boolean);
  if (validIds.length === 0) {
    if (options?.hasConfiguredGateways) return { sessions: [], agents: [], avatars: {} };
    const [sessions, agents, avatars] = readSingleFallback
      ? await readSingleFallback()
      : await Promise.all([
          cacheService.readSessions(),
          cacheService.readAgents(),
          cacheService.readAvatars(),
        ]);
    return { sessions, agents, avatars };
  }
  const validIdSet = new Set(validIds);
  const [sessionBuckets, roomRows, agentBuckets, avatarBuckets] = await Promise.all([
    Promise.all(validIds.map((gwId) => cacheService.readSessions(gwId))),
    cacheService.readSessions(ROOM_CACHE_GATEWAY_ID),
    Promise.all(validIds.map((gwId) => cacheService.readAgents(gwId))),
    Promise.all(validIds.map((gwId) => cacheService.readAvatars(gwId))),
  ]);

  const mergedSessions = [
    ...sessionBuckets.flat().filter((r) => r.kind === 'session'),
    ...roomRows.filter((r) => r.kind === 'group' && (!r.ownerGatewayId || validIdSet.has(r.ownerGatewayId))),
  ];
  const mergedAgents = agentBuckets.flat();
  const mergedAvatars: Record<string, string> = {};
  for (let i = 0; i < validIds.length; i += 1) {
    const gwId = validIds[i];
    const bucket = avatarBuckets[i];
    if (!bucket) continue;
    for (const [rawKey, value] of Object.entries(bucket)) {
      if (typeof value !== 'string' || !value) continue;
      const norm = normalizeAvatarCacheKey(rawKey);
      const prefix = extractAvatarCacheGatewayId(norm);
      if (prefix) {
        if (prefix === gwId) mergedAvatars[norm] = value;
      } else {
        mergedAvatars[`${gwId}:${norm}`] = value;
      }
    }
  }

  // 一次性惰性回退迁移：若所有分桶均为空，尝试读取老无前缀键；迁移入桶后立即删除老键防复活
  if (mergedSessions.length === 0 && mergedAgents.length === 0) {
    const [legacySessions, legacyAgents, legacyAvatars] = readSingleFallback
      ? await readSingleFallback()
      : await Promise.all([
          cacheService.readSessions(),
          cacheService.readAgents(),
          cacheService.readAvatars(),
        ]);
    if (legacySessions.length > 0 || legacyAgents.length > 0 || Object.keys(legacyAvatars).length > 0) {
      const targetGw = validIds.includes(DEFAULT_CACHE_GATEWAY_ID) ? DEFAULT_CACHE_GATEWAY_ID : validIds[0];
      const migratedSessions = legacySessions
        .filter((r) => r.kind === 'session')
        .map((r) => ({ ...r, gatewayId: r.gatewayId || targetGw }));
      const migratedGroups = legacySessions
        .filter((r) => r.kind === 'group')
        .map((r) => ({ ...r, gatewayId: ROOM_CACHE_GATEWAY_ID, ownerGatewayId: r.ownerGatewayId || targetGw }));
      const migratedAgents = legacyAgents.map((a) => ({ ...a, gatewayId: a.gatewayId || targetGw }));
      if (migratedSessions.length > 0) {
        await cacheService.writeSessions(migratedSessions, targetGw);
      }
      if (migratedGroups.length > 0) {
        await cacheService.writeSessions(migratedGroups, ROOM_CACHE_GATEWAY_ID);
      }
      if (migratedAgents.length > 0) {
        await cacheService.writeAgents(migratedAgents, targetGw);
      }
      const migratedAvatars: Record<string, string> = {};
      const byMigratedGw = new Map<string, Record<string, string>>();
      for (const [rawKey, value] of Object.entries(legacyAvatars)) {
        if (typeof value !== 'string' || !value) continue;
        const norm = normalizeAvatarCacheKey(rawKey);
        const prefix = extractAvatarCacheGatewayId(norm);
        if (prefix) {
          if (!validIdSet.has(prefix)) continue;
          const bucket = byMigratedGw.get(prefix) ?? {};
          bucket[norm] = value;
          byMigratedGw.set(prefix, bucket);
          migratedAvatars[norm] = value;
        } else {
          const scopedKey = `${targetGw}:${norm}`;
          const bucket = byMigratedGw.get(targetGw) ?? {};
          bucket[scopedKey] = value;
          byMigratedGw.set(targetGw, bucket);
          migratedAvatars[norm] = value;
          migratedAvatars[scopedKey] = value;
        }
      }
      for (const [gwId, bucket] of byMigratedGw.entries()) {
        await cacheService.writeAvatars(bucket, gwId);
      }
      await cacheService.clearLegacyUnscopedIndexes();
      return {
        sessions: [...migratedSessions, ...migratedGroups],
        agents: migratedAgents,
        avatars: { ...migratedAvatars, ...mergedAvatars },
      };
    }
  }

  return {
    sessions: mergedSessions,
    agents: mergedAgents,
    avatars: mergedAvatars,
  };
}

/** 将冷启动恢复的多/单网关索引快照合入渲染状态并回填多网关离线切片缓存。 */
export function applyRestoredCacheSnapshotToState(params: {
  state: {
    sessions: NormalizedSession[];
    groupRooms: LeftRailGroupRoom[];
    profiles: AgentProfile[];
  };
  indexRows: readonly CachedSessionSummary[];
  agents: readonly CachedAgentSummary[];
  initialTouched?: boolean;
  seedCachedSlices?: (snapshot: {
    profiles: AgentProfile[];
    sessions: NormalizedSession[];
    groups: LeftRailGroupRoom[];
  }) => boolean;
}): boolean {
  const { state, indexRows, agents, initialTouched = false, seedCachedSlices } = params;
  let touched = initialTouched;
  const restoredSessions = indexRows.filter((row) => row.kind === 'session').map(toNormalizedSession);
  const restoredGroups = indexRows.filter((row) => row.kind === 'group').map(toLeftRailGroupRoom);
  const restoredProfiles = agents.map(toAgentProfile);
  if (state.sessions.length === 0 && restoredSessions.length > 0) {
    state.sessions = restoredSessions;
    touched = true;
  }
  if (state.groupRooms.length === 0 && restoredGroups.length > 0) {
    state.groupRooms = restoredGroups;
    touched = true;
  }
  if (state.profiles.length === 0 && restoredProfiles.length > 0) {
    state.profiles = restoredProfiles;
    touched = true;
  }
  if (
    seedCachedSlices?.({
      profiles: restoredProfiles,
      sessions: restoredSessions,
      groups: restoredGroups,
    })
  ) {
    touched = true;
  }
  return touched;
}
