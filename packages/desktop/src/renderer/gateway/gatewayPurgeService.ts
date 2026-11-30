/**
 * 多网关级联清理（13 层）与启动期孤儿凭据 GC (packages/desktop/src/renderer/gateway/gatewayPurgeService.ts)
 *
 * 【设计意图 (Why)】
 *   删除一台网关时，必须按「先断连 ➔ 再清全部内存与磁盘缓存/Cookie/凭据 ➔ 最后删配置」顺序
 *   级联回收 13 层状态，避免「配置已删但连接还在写缓存」或重建后误命中旧数据。
 *   同时在启动期通过 `ICredentialVault.listRefs` 扫描并清理已无配置引用的孤儿 `cred1_*` 凭据。
 */

import {
  isCredentialRef,
  normalizeGatewayOriginUrl,
  type BotActivityRecord,
  type CacheService,
  type GatewayInstanceConfig,
  type SubagentStore,
} from '@hermes-flux/core';
import type { HermesDesktopBridge } from '../../preload/index.js';
import { deleteGatewayPassword } from './gatewayRegistryStore.js';

export interface PurgeGatewayDeps {
  readonly gatewayId: string;
  readonly target: Pick<GatewayInstanceConfig, 'id' | 'url' | 'credentialRef'>;
  readonly remainingConfigs: readonly GatewayInstanceConfig[];
  readonly desktopApi?: Pick<
    HermesDesktopBridge,
    'deleteGatewaySecret' | 'clearGatewayCookie'
  > | null;
  readonly disconnectGateway?: (gatewayId: string) => void;
  readonly clearGatewayRegistries?: (gatewayId: string) => void;
  readonly cacheService?: Pick<CacheService, 'dropGateway'> | null;
  readonly subagentStore?: Pick<SubagentStore, 'clearGateway'> | null;
  readonly sessionMessagesCache?: Map<string, unknown>;
  readonly sessionPreviewCache?: Map<string, unknown>;
  readonly sessionCwds?: Record<string, string>;
  readonly sessionDrafts?: {
    snapshot(): ReadonlyMap<string, string>;
    delete(sessionId: string): void;
  } | null;
  readonly botActivityStore?: {
    withActivityMap<T>(fn: (map: Map<string, BotActivityRecord>) => T): T;
    persist(): void;
  } | null;
  readonly botForeverChatCache?: Map<string, string>;
  readonly profileAvatarCache?: Map<string, string>;
  readonly persistAvatarCache?: () => void;
  readonly unreadSessionIds?: Set<string>;
  readonly activeRunningSessionIds?: Set<string>;
  readonly targetSessionIds?: readonly string[];
  readonly saveGatewayConfigs?: (configs: readonly GatewayInstanceConfig[]) => void;
  readonly syncConfiguredGateways?: (configs: readonly GatewayInstanceConfig[]) => Promise<void> | void;
}

export interface PurgeGatewayResult {
  readonly droppedPersistentRows: number;
  readonly clearedOriginCookie: boolean;
}

function matchesGatewayScopedKey(
  key: string,
  gatewayId: string,
  targetSessionIds: ReadonlySet<string>,
): boolean {
  return (
    key.startsWith(`${gatewayId}::`) ||
    key.startsWith(`${gatewayId}:`) ||
    targetSessionIds.has(key)
  );
}

function purgeMapByGateway(
  map: Map<string, unknown> | undefined,
  gatewayId: string,
  targetSessionIds: ReadonlySet<string>,
): void {
  if (!map) return;
  for (const key of [...map.keys()]) {
    if (matchesGatewayScopedKey(key, gatewayId, targetSessionIds)) {
      map.delete(key);
    }
  }
}

function purgeSetByGateway(
  set: Set<string> | undefined,
  gatewayId: string,
  targetSessionIds: ReadonlySet<string>,
): void {
  if (!set) return;
  for (const key of [...set.values()]) {
    if (matchesGatewayScopedKey(key, gatewayId, targetSessionIds)) {
      set.delete(key);
    }
  }
}

/**
 * 级联清理指定网关的 13 层状态（强制顺序：先断连 ➔ 再清内存与磁盘 ➔ 最后删配置）。
 */
export async function purgeGateway(deps: PurgeGatewayDeps): Promise<PurgeGatewayResult> {
  const gatewayId = deps.gatewayId.trim();
  const targetSessions = new Set(deps.targetSessionIds ?? []);

  // 1. 先断连（切断在途 WS/流写入通道）
  deps.disconnectGateway?.(gatewayId);

  // 2. 清协调器句柄与流注册表（handleRegistries / streamRegistries）
  deps.clearGatewayRegistries?.(gatewayId);

  // 3. 清 Vault 凭据条目、旧 gw-id 键与 runtimeGatewaySecrets
  await deleteGatewayPassword(deps.target, deps.desktopApi);

  // 4. 共享 Origin 保护的 Cookie 清理（仅当无剩余配置共享该 origin 时清理）
  const targetOrigin = normalizeGatewayOriginUrl(deps.target.url);
  const originShared = Boolean(
    targetOrigin &&
      deps.remainingConfigs.some((cfg) => normalizeGatewayOriginUrl(cfg.url) === targetOrigin),
  );
  let clearedOriginCookie = false;
  if (targetOrigin && !originShared && deps.desktopApi?.clearGatewayCookie) {
    clearedOriginCookie = Boolean(await deps.desktopApi.clearGatewayCookie(deps.target.url));
  }

  // 5-6. 清消息内存缓存与预览缓存
  purgeMapByGateway(deps.sessionMessagesCache, gatewayId, targetSessions);
  purgeMapByGateway(deps.sessionPreviewCache, gatewayId, targetSessions);

  // 7. 清持久化消息缓存与分桶索引（遵守 INV-CACHE-11 保留 __room__ 分区）
  const droppedPersistentRows = deps.cacheService
    ? await deps.cacheService.dropGateway(gatewayId)
    : 0;

  // 8. 清 subagent 缓存
  deps.subagentStore?.clearGateway(gatewayId);

  // 9. 清 sessionCwds
  if (deps.sessionCwds) {
    for (const key of Object.keys(deps.sessionCwds)) {
      if (matchesGatewayScopedKey(key, gatewayId, targetSessions)) {
        delete deps.sessionCwds[key];
      }
    }
  }

  // 10. 清 sessionDrafts
  if (deps.sessionDrafts) {
    for (const key of [...deps.sessionDrafts.snapshot().keys()]) {
      if (matchesGatewayScopedKey(key, gatewayId, targetSessions)) {
        deps.sessionDrafts.delete(key);
      }
    }
  }

  // 11. 清 botActivityStore 与 botForeverChatCache
  if (deps.botActivityStore) {
    let changed = false;
    deps.botActivityStore.withActivityMap((map) => {
      for (const key of [...map.keys()]) {
        if (key.startsWith(`${gatewayId}:`)) {
          map.delete(key);
          changed = true;
        }
      }
    });
    if (changed) deps.botActivityStore.persist();
  }
  purgeMapByGateway(deps.botForeverChatCache, gatewayId, targetSessions);

  // 12. 清头像内存与落盘投影
  if (deps.profileAvatarCache) {
    let avatarRemoved = false;
    for (const key of [...deps.profileAvatarCache.keys()]) {
      if (key.startsWith(`${gatewayId}:`)) {
        deps.profileAvatarCache.delete(key);
        avatarRemoved = true;
      }
    }
    if (avatarRemoved) deps.persistAvatarCache?.();
  }

  // 13. 清未读与运行态集合
  purgeSetByGateway(deps.unreadSessionIds, gatewayId, targetSessions);
  purgeSetByGateway(deps.activeRunningSessionIds, gatewayId, targetSessions);

  // 最后删配置并同步运行时槽位
  deps.saveGatewayConfigs?.(deps.remainingConfigs);
  await deps.syncConfiguredGateways?.(deps.remainingConfigs);

  return {
    droppedPersistentRows,
    clearedOriginCookie,
  };
}

/**
 * 启动期孤儿凭据 GC：删除 Vault 中不再被任何 `GatewayInstanceConfig.credentialRef` 引用的 `cred1_*` 条目。
 * 保留非 `cred1_*` 旧键（供仍未升级的配置只读回退）。
 */
export async function gcOrphanGatewayCredentials(
  configs: readonly Pick<GatewayInstanceConfig, 'credentialRef'>[],
  secretBridge?: Pick<HermesDesktopBridge, 'listGatewaySecretKeys' | 'deleteGatewaySecret'> | null,
): Promise<{ scanned: number; deleted: string[] }> {
  if (!secretBridge?.listGatewaySecretKeys || !secretBridge?.deleteGatewaySecret) {
    return { scanned: 0, deleted: [] };
  }
  const activeRefs = new Set(
    configs.map((cfg) => cfg.credentialRef).filter((ref): ref is `cred1_${string}` => isCredentialRef(ref)),
  );
  const allKeys = await secretBridge.listGatewaySecretKeys();
  const deleted: string[] = [];
  for (const key of allKeys) {
    if (isCredentialRef(key) && !activeRefs.has(key)) {
      const ok = await secretBridge.deleteGatewaySecret(key);
      if (ok) deleted.push(key);
    }
  }
  return { scanned: allKeys.length, deleted };
}
