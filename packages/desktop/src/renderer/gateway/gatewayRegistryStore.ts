/**
 * 多网关扁平配置注册表持久化与密钥解析 (Gateway Registry Store · M1.3)
 *
 * 【设计意图 (Why)】
 *   多网关工作台在 `localStorage` 只保存非敏感拓扑元数据（`hermes_flux_gateways_v1`），
 *   口令统一隔离写入宿主机 OS 安全密钥库（`safeStorage`）；同时为存量单网关用户
 *   提供冷启动零感知自动迁移（自动吸收 `hermes_flux_gateway_url` / `hermes_flux_username`）。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 配置导出或 JSON 序列化误携明文 `password` 字段：入库前强行白名单洗净字段；
 *   2. 直接读取 `localStorage` 未捕获 `SecurityError`（隐私模式/禁站点数据）：读写均安全降级。
 *
 * 【约束与规则 (Rules)】
 *   - `localStorage` 绝不允许写入任何口令明文；
 *   - 单网关配置缺失时回退单机 legacy 存储键，无 URL 时返回空数组。
 */

import {
  DEFAULT_CACHE_GATEWAY_ID,
  deriveGatewayShortLabel,
  isCredentialRef,
  mintCredentialRef,
  normalizeGatewayOriginUrl,
  parseCredentialRecord,
  serializeCredentialRecord,
  verifyCredentialBinding,
  type CredentialRecord,
  type CredentialRef,
  type CredentialSource,
  type GatewayEndpointConfig,
  type GatewayEndpointKind,
  type GatewayInstanceConfig,
  type GatewayRouteKind,
  type GatewayRoutePolicy,
} from '@hermes-flux/core';
import {
  safeSetItem,
  type StorageWriteFailure,
  type StorageWriteTarget,
} from '@hermes-flux/ui';
import type { HermesDesktopBridge } from '../../preload/index.js';
import {
  buildGatewaySecretKey,
  purgeLegacyPlaintextPasswords,
  readLegacyPlaintextPasswords,
  type PlainStorageLike,
} from '../persistence/secretMigration.js';

export const GATEWAY_REGISTRY_STORAGE_KEY = 'hermes_flux_gateways_v1';

const LEGACY_GATEWAY_STORAGE_KEYS = [
  'hermes_flux_gateway_url',
  'hermes_aura_gateway_url',
  'hermes_flux_username',
  'hermes_aura_username',
  'hermes_flux_profile',
  'hermes_aura_profile',
] as const;

export interface RegistryStorageLike extends StorageWriteTarget {
  getItem?(key: string): string | null;
}

const VALID_ROUTES = new Set<GatewayRouteKind>(['direct', 'lan', 'relay']);
const VALID_ENDPOINT_KINDS = new Set<GatewayEndpointKind>(['lan', 'public', 'tailscale', 'custom-direct']);

function resolveReadableStorage(storage?: RegistryStorageLike | null): RegistryStorageLike | null {
  if (storage === null) return null;
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  // gate-degrade: 禁用站点数据时读取 localStorage 属性本身抛 SecurityError，降级为空存储
  } catch {
    return null;
  }
}

function readKeySafe(storage: RegistryStorageLike, key: string): string | null {
  if (typeof storage.getItem !== 'function') return null;
  try {
    return storage.getItem(key);
  // gate-degrade: 单键读取异常时视为无保存值，不中断启动
  } catch {
    return null;
  }
}

function sanitizeGatewayConfig(raw: unknown): GatewayInstanceConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  const url = typeof rec.url === 'string' ? rec.url.trim() : '';
  if (!id || !url) return null;

  const shortAlias = typeof rec.shortAlias === 'string' && rec.shortAlias.trim() ? rec.shortAlias.trim() : undefined;
  const rawName = typeof rec.name === 'string' ? rec.name.trim() : '';
  const name = rawName || deriveGatewayShortLabel('', url, shortAlias);
  const username = typeof rec.username === 'string' && rec.username.trim() ? rec.username.trim() : undefined;
  const credentialRef = isCredentialRef(rec.credentialRef) ? rec.credentialRef.trim() as CredentialRef : undefined;
  const installId = typeof rec.installId === 'string' && rec.installId.trim() ? rec.installId.trim() : undefined;
  const fingerprint = typeof rec.fingerprint === 'string' && rec.fingerprint.trim() ? rec.fingerprint.trim() : undefined;
  const routeKind: GatewayRouteKind =
    typeof rec.routeKind === 'string' && VALID_ROUTES.has(rec.routeKind as GatewayRouteKind)
      ? (rec.routeKind as GatewayRouteKind)
      : 'direct';

  let relay: GatewayInstanceConfig['relay'];
  if (rec.relay && typeof rec.relay === 'object' && !Array.isArray(rec.relay)) {
    const rObj = rec.relay as Record<string, unknown>;
    const instanceId = typeof rObj.instanceId === 'string' ? rObj.instanceId.trim() : '';
    const gwPubKey = typeof rObj.gwPubKey === 'string' ? rObj.gwPubKey.trim() : '';
    const keyEpoch =
      typeof rObj.keyEpoch === 'number' && Number.isFinite(rObj.keyEpoch) ? rObj.keyEpoch : undefined;
    const regionHint =
      typeof rObj.regionHint === 'string' && rObj.regionHint.trim()
        ? rObj.regionHint.trim()
        : undefined;
    if (instanceId && gwPubKey) {
      relay = {
        instanceId,
        gwPubKey,
        ...(keyEpoch !== undefined ? { keyEpoch } : {}),
        ...(regionHint ? { regionHint } : {}),
      };
    }
  }

  let endpoints: GatewayEndpointConfig[] | undefined;
  if (Array.isArray(rec.endpoints)) {
    const cleanEps: GatewayEndpointConfig[] = [];
    for (const item of rec.endpoints) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const ep = item as Record<string, unknown>;
      const epUrl = typeof ep.url === 'string' ? ep.url.trim() : '';
      const epId = typeof ep.id === 'string' ? ep.id.trim() : '';
      if (!epUrl || !epId) continue;
      const epKind =
        typeof ep.kind === 'string' && VALID_ENDPOINT_KINDS.has(ep.kind as GatewayEndpointKind)
          ? (ep.kind as GatewayEndpointKind)
          : 'custom-direct';
      const epLabel = typeof ep.label === 'string' && ep.label.trim() ? ep.label.trim() : undefined;
      const epPriority =
        typeof ep.priority === 'number' && Number.isFinite(ep.priority) ? ep.priority : undefined;
      cleanEps.push({
        id: epId,
        kind: epKind,
        url: epUrl,
        ...(epLabel ? { label: epLabel } : {}),
        ...(epPriority !== undefined ? { priority: epPriority } : {}),
        enabled: ep.enabled !== false,
      });
    }
    endpoints = cleanEps;
  }

  let routePolicy: GatewayRoutePolicy | undefined;
  if (typeof rec.routePolicy === 'string') {
    const rp = rec.routePolicy.trim();
    if (rp === 'auto' || rp === 'direct-only' || rp === 'relay-only' || rp.startsWith('pinned:')) {
      routePolicy = rp as GatewayRoutePolicy;
    }
  }

  return {
    id,
    name,
    url,
    enabled: rec.enabled !== false,
    routeKind,
    ...(shortAlias ? { shortAlias } : {}),
    ...(username ? { username } : {}),
    ...(credentialRef ? { credentialRef } : {}),
    ...(installId ? { installId } : {}),
    ...(fingerprint ? { fingerprint } : {}),
    ...(endpoints ? { endpoints } : {}),
    ...(routePolicy ? { routePolicy } : {}),
    ...(relay ? { relay } : {}),
  };
}

/** 读取多网关列表（若尚未建立新表，则自动从 legacy 单网关存储键无损迁移一条默认节点）。 */
export function loadGatewayConfigs(storage?: RegistryStorageLike | null): GatewayInstanceConfig[] {
  const store = resolveReadableStorage(storage);
  if (!store) return [];

  const rawRegistry = readKeySafe(store, GATEWAY_REGISTRY_STORAGE_KEY);
  if (rawRegistry !== null) {
    try {
      const parsed: unknown = JSON.parse(rawRegistry);
      if (!Array.isArray(parsed)) return [];
      const sanitized: GatewayInstanceConfig[] = [];
      for (const item of parsed) {
        const entry = sanitizeGatewayConfig(item);
        if (entry) sanitized.push(entry);
      }
      return sanitized;
    // gate-degrade: 注册表 JSON 损坏时丢弃畸形内容回落空数组，等待用户重配
    } catch {
      return [];
    }
  }

  const legacyUrl = (
    readKeySafe(store, 'hermes_flux_gateway_url') ||
    readKeySafe(store, 'hermes_aura_gateway_url') ||
    ''
  ).trim();
  if (!legacyUrl) return [];

  const legacyUser = (
    readKeySafe(store, 'hermes_flux_username') ||
    readKeySafe(store, 'hermes_aura_username') ||
    ''
  ).trim();

  return [
    {
      id: DEFAULT_CACHE_GATEWAY_ID,
      name: deriveGatewayShortLabel('', legacyUrl),
      url: legacyUrl,
      enabled: true,
      routeKind: 'direct',
      ...(legacyUser ? { username: legacyUser } : {}),
    },
  ];
}

/** 持久化多网关列表（严格过滤所有非白名单字段，绝不落盘密码）。 */
export function saveGatewayConfigs(
  configs: readonly GatewayInstanceConfig[],
  storage?: RegistryStorageLike | null,
): StorageWriteFailure {
  if (storage === null) {
    return { ok: false, reason: 'unavailable', error: null };
  }
  const clean: GatewayInstanceConfig[] = [];
  for (const cfg of configs) {
    const entry = sanitizeGatewayConfig(cfg);
    if (entry) clean.push(entry);
  }
  return safeSetItem(GATEWAY_REGISTRY_STORAGE_KEY, JSON.stringify(clean), storage);
}

/** 新增或按 `id` 更新单台网关配置，返回新数组。 */
export function upsertGatewayConfig(
  configs: readonly GatewayInstanceConfig[],
  entry: GatewayInstanceConfig,
): GatewayInstanceConfig[] {
  const clean = sanitizeGatewayConfig(entry);
  if (!clean) return [...configs];
  const exists = configs.some((item) => item.id === clean.id);
  if (!exists) return [...configs, clean];
  return configs.map((item) => (item.id === clean.id ? clean : item));
}

/** 清理旧版单网关兼容存储键，防止删除最后一台网关后冷启动复活。 */
export function clearLegacyGatewayStorageKeys(storage?: RegistryStorageLike | null): void {
  const store = resolveReadableStorage(storage);
  if (!store) return;
  const removable = store as RegistryStorageLike & { removeItem?(key: string): void };
  for (const key of LEGACY_GATEWAY_STORAGE_KEYS) {
    try {
      if (typeof removable.removeItem === 'function') {
        removable.removeItem(key);
      } else {
        safeSetItem(key, '', store);
      }
    // gate-degrade: 隐私模式/禁用站点数据下清理旧单机存储键可能抛 SecurityError，安全跳过
    } catch {
      continue;
    }
  }
}

/** 按 `id` 删除一台网关配置，返回新数组。 */
export function removeGatewayConfig(
  configs: readonly GatewayInstanceConfig[],
  gatewayId: string,
): GatewayInstanceConfig[] {
  return configs.filter((item) => item.id !== gatewayId);
}

/** 切换单台网关启停状态，返回新数组。 */
export function setGatewayEnabled(
  configs: readonly GatewayInstanceConfig[],
  gatewayId: string,
  enabled: boolean,
): GatewayInstanceConfig[] {
  return configs.map((item) => (item.id === gatewayId ? { ...item, enabled } : item));
}

/** 生成绑定网关实例主键的安全密钥库索引（避免 URL 变更丢密钥）。 */
export function buildGatewaySecretIdKey(gatewayId: string): string {
  const clean = (gatewayId || '').trim();
  return clean ? `gw-id:${clean}` : '';
}

const runtimeGatewaySecrets = new Map<string, string>();
const runtimeCredentialRefsByGatewayId = new Map<string, CredentialRef>();

/** 清空非持久化运行时口令缓存（仅供测试环境与退出清理调用）。 */
export function clearRuntimeGatewaySecrets(): void {
  runtimeGatewaySecrets.clear();
  runtimeCredentialRefsByGatewayId.clear();
}

function buildLegacyGatewaySecretKeys(config: Pick<GatewayInstanceConfig, 'id' | 'url'>): string[] {
  return [buildGatewaySecretIdKey(config.id), buildGatewaySecretKey(config.url)].filter(Boolean);
}

function extractSecretFromStored(
  raw: string | null | undefined,
  config: Pick<GatewayInstanceConfig, 'id' | 'url' | 'username'>,
  requireEnvelope: boolean,
): { matched: boolean; secret: string } {
  if (typeof raw !== 'string' || !raw) {
    return { matched: false, secret: '' };
  }
  const record = parseCredentialRecord(raw);
  if (record) {
    const outcome = verifyCredentialBinding(record, {
      gatewayId: config.id,
      url: config.url,
      username: config.username,
    });
    return { matched: true, secret: outcome.ok ? outcome.secret : '' };
  }
  if (requireEnvelope) {
    return { matched: false, secret: '' };
  }
  return { matched: true, secret: raw };
}

/** 按「credentialRef 信封 ➔ 只读旧键回退 ➔ 运行时内存隔离缓存 ➔ 显式兜底值」解析网关口令。 */
export async function resolveGatewayPassword(
  config: Pick<GatewayInstanceConfig, 'id' | 'url' | 'username' | 'credentialRef'>,
  secretBridge?: Partial<Pick<HermesDesktopBridge, 'getGatewaySecret'>> | null,
  fallbackPassword = '',
): Promise<string> {
  const effectiveRef = isCredentialRef(config.credentialRef)
    ? config.credentialRef
    : runtimeCredentialRefsByGatewayId.get(config.id);

  if (effectiveRef) {
    const runtimeRaw = runtimeGatewaySecrets.get(effectiveRef);
    if (secretBridge?.getGatewaySecret) {
      try {
        const stored = await secretBridge.getGatewaySecret(effectiveRef);
        if (stored !== null) {
          const parsed = extractSecretFromStored(stored, config, true);
          if (parsed.matched) {
            if (parsed.secret) runtimeGatewaySecrets.set(effectiveRef, stored);
            return parsed.secret;
          }
        }
      // gate-degrade: 安全密钥库 IPC 不可用时回退运行时内存缓存或显式兜底口令
      } catch {
        const parsedMem = extractSecretFromStored(runtimeRaw, config, true);
        if (parsedMem.matched) return parsedMem.secret;
        return fallbackPassword;
      }
    }
    const parsedMem = extractSecretFromStored(runtimeRaw, config, true);
    if (parsedMem.matched) return parsedMem.secret;
    return fallbackPassword;
  }

  const legacyKeys = buildLegacyGatewaySecretKeys(config);
  const readLegacyRuntimeSecret = (): string => {
    for (const key of legacyKeys) {
      const parsed = extractSecretFromStored(runtimeGatewaySecrets.get(key), config, false);
      if (parsed.matched && parsed.secret) return parsed.secret;
    }
    return '';
  };

  if (secretBridge?.getGatewaySecret) {
    try {
      for (const key of legacyKeys) {
        const stored = await secretBridge.getGatewaySecret(key);
        const parsed = extractSecretFromStored(stored, config, false);
        if (parsed.matched) {
          return parsed.secret;
        }
      }
    // gate-degrade: 安全密钥库 IPC 不可用时回退运行时内存隔离缓存或显式兜底口令，防止阻塞并发连接
    } catch {
      return readLegacyRuntimeSecret() || fallbackPassword;
    }
  }
  return readLegacyRuntimeSecret() || fallbackPassword;
}

/**
 * 解析单台网关实例的复用口令：
 * 优先按主锚点 `config.url` 校验 `credentialRef`（恪守 `INV-MULTIGW-03` 防克隆碰撞），
 * 若主锚点刚切换（如 Direct 合并为 Relay）且未命中，仅在同 `gatewayId` 下回退校验
 * 该实例自身已登记的 `endpoints[]` 源。
 */
export async function resolveGatewayInstancePassword(
  config: Pick<GatewayInstanceConfig, 'id' | 'url' | 'username' | 'credentialRef' | 'endpoints'>,
  secretBridge?: Partial<Pick<HermesDesktopBridge, 'getGatewaySecret'>> | null,
  fallbackPassword = '',
): Promise<string> {
  const primary = await resolveGatewayPassword(config, secretBridge, fallbackPassword);
  if (primary) return primary;
  if (!config.endpoints?.length) return '';
  const primaryOrigin = normalizeGatewayOriginUrl(config.url);
  for (const ep of config.endpoints) {
    const epUrl = ep.url.trim();
    if (!epUrl || normalizeGatewayOriginUrl(epUrl) === primaryOrigin) continue;
    const matched = await resolveGatewayPassword(
      {
        id: config.id,
        url: epUrl,
        username: config.username,
        credentialRef: config.credentialRef,
      },
      secretBridge,
      '',
    );
    if (matched) return matched;
  }
  return '';
}

export interface SaveGatewayPasswordResult {
  readonly ok: boolean;
  readonly credentialRef?: CredentialRef;
}

/**
 * 单一凭据写入口：
 * - 非空口令按 `credentialRef` + 版本化 `CredentialRecord` 信封写入运行时缓存与宿主密钥库；
 * - 空口令仅删除目标网关 `credentialRef` 与 `gw-id:<id>`（严禁连带误删共享 `gw:<origin>`）。
 */
export async function saveGatewayPassword(
  config: Pick<GatewayInstanceConfig, 'id' | 'url' | 'username' | 'installId' | 'credentialRef'>,
  password: string,
  secretBridge?: Partial<Pick<HermesDesktopBridge, 'setGatewaySecret' | 'deleteGatewaySecret'>> | null,
  options?: { readonly source?: CredentialSource },
): Promise<SaveGatewayPasswordResult> {
  if (!password) {
    const existingRef = isCredentialRef(config.credentialRef)
      ? config.credentialRef
      : runtimeCredentialRefsByGatewayId.get(config.id);
    runtimeCredentialRefsByGatewayId.delete(config.id);
    const keysToDelete = [existingRef, buildGatewaySecretIdKey(config.id)].filter(
      (k): k is string => Boolean(k),
    );
    let allDeleted = true;
    for (const key of keysToDelete) {
      runtimeGatewaySecrets.delete(key);
      if (!secretBridge?.deleteGatewaySecret) continue;
      try {
        await secretBridge.deleteGatewaySecret(key);
      // gate-degrade: 密钥环删除单键失败不阻塞内存清理与剩余键删除
      } catch {
        allDeleted = false;
      }
    }
    return { ok: allDeleted };
  }

  const ref: CredentialRef = isCredentialRef(config.credentialRef)
    ? config.credentialRef
    : (runtimeCredentialRefsByGatewayId.get(config.id) ?? mintCredentialRef());
  const record: CredentialRecord = {
    v: 1,
    gatewayId: config.id,
    material: {
      kind: 'password',
      ...(config.username?.trim() ? { username: config.username.trim() } : {}),
      password,
    },
    binding: {
      origin: normalizeGatewayOriginUrl(config.url),
      ...(config.installId?.trim() ? { installId: config.installId.trim() } : {}),
    },
    updatedAt: Date.now(),
    source: options?.source ?? 'user',
  };
  const payload = serializeCredentialRecord(record);
  runtimeCredentialRefsByGatewayId.set(config.id, ref);
  runtimeGatewaySecrets.set(ref, payload);

  if (!secretBridge?.setGatewaySecret) {
    return { ok: false, credentialRef: ref };
  }
  try {
    const ok = await secretBridge.setGatewaySecret(ref, payload);
    return { ok: ok !== false, credentialRef: ref };
  // gate-degrade: 密钥环写入失败保留当前会话内存并向上层返回 ok:false（阻止迁移删除明文）
  } catch {
    return { ok: false, credentialRef: ref };
  }
}

/** 收敛历史单网关直写入口：匹配并写入单一网关 `credentialRef`，同步回写配置表。 */
export async function saveSingleGatewaySecret(options: {
  gatewayUrl: string;
  password: string;
  username?: string;
  gatewayId?: string;
  secretBridge?: Partial<Pick<HermesDesktopBridge, 'setGatewaySecret' | 'deleteGatewaySecret'>> | null;
  storage?: RegistryStorageLike | null;
  source?: CredentialSource;
}): Promise<SaveGatewayPasswordResult> {
  const cleanUrl = options.gatewayUrl.trim();
  if (!cleanUrl) return { ok: false };
  const targetOrigin = normalizeGatewayOriginUrl(cleanUrl);
  const configs = loadGatewayConfigs(options.storage);
  const matched =
    (options.gatewayId ? configs.find((c) => c.id === options.gatewayId) : undefined) ??
    (targetOrigin ? configs.find((c) => normalizeGatewayOriginUrl(c.url) === targetOrigin) : undefined);

  const target: GatewayInstanceConfig = matched
    ? {
        ...matched,
        url: cleanUrl,
        ...(options.username?.trim() ? { username: options.username.trim() } : {}),
      }
    : {
        id: options.gatewayId || DEFAULT_CACHE_GATEWAY_ID,
        name: deriveGatewayShortLabel('', cleanUrl),
        url: cleanUrl,
        enabled: true,
        routeKind: 'direct',
        ...(options.username?.trim() ? { username: options.username.trim() } : {}),
      };

  const result = await saveGatewayPassword(target, options.password, options.secretBridge, {
    source: options.source ?? 'user',
  });

  if (options.password) {
    if (result.ok && result.credentialRef) {
      const updated: GatewayInstanceConfig = { ...target, credentialRef: result.credentialRef };
      const changed =
        !matched ||
        matched.credentialRef !== updated.credentialRef ||
        matched.url !== updated.url ||
        (matched.username ?? '') !== (updated.username ?? '');
      if (changed) {
        saveGatewayConfigs(upsertGatewayConfig(configs, updated), options.storage);
      }
    }
  } else if (matched?.credentialRef) {
    const { credentialRef: _removed, ...withoutRef } = target;
    saveGatewayConfigs(upsertGatewayConfig(configs, withoutRef), options.storage);
  }
  return result;
}

/** 删除指定网关在安全密钥库中的所有关联凭证。 */
export async function deleteGatewayPassword(
  config: Pick<GatewayInstanceConfig, 'id' | 'url' | 'credentialRef'>,
  secretBridge?: Pick<HermesDesktopBridge, 'deleteGatewaySecret'> | null,
): Promise<void> {
  await saveGatewayPassword(config, '', secretBridge);
}

export interface LegacySecretMigrationResult {
  readonly migrated: boolean;
  readonly password: string;
  readonly updatedConfig?: GatewayInstanceConfig;
}

function selectLegacySecretOwner(
  configs: readonly GatewayInstanceConfig[],
  storage?: (PlainStorageLike & RegistryStorageLike) | null,
): GatewayInstanceConfig | undefined {
  const defaultOwner = configs.find((c) => c.id === DEFAULT_CACHE_GATEWAY_ID);
  if (defaultOwner) return defaultOwner;
  const store = resolveReadableStorage(storage);
  if (store) {
    const legacyUrl = (
      readKeySafe(store, 'hermes_flux_gateway_url') ||
      readKeySafe(store, 'hermes_aura_gateway_url') ||
      ''
    ).trim();
    const legacyOrigin = normalizeGatewayOriginUrl(legacyUrl);
    if (legacyOrigin) {
      const originMatch = configs.find((c) => normalizeGatewayOriginUrl(c.url) === legacyOrigin);
      if (originMatch) return originMatch;
    }
  }
  return configs.length === 1 ? configs[0] : undefined;
}

/**
 * 启动迁移（先写后删、仅投归属一条、显式返回状态）：
 * - 先只读遗留明文，确定唯一归属网关后写入 Vault；
 * - 仅当 Vault 写入确认成功后才删除 `localStorage` 明文键，绝不广播给无关网关。
 */
export async function migrateLegacyGatewaySecrets(
  configs: readonly GatewayInstanceConfig[],
  secretBridge?: Partial<Pick<HermesDesktopBridge, 'setGatewaySecret' | 'deleteGatewaySecret'>> | null,
  storage?: (PlainStorageLike & RegistryStorageLike) | null,
): Promise<LegacySecretMigrationResult> {
  const legacyPassword = readLegacyPlaintextPasswords(storage);
  if (!legacyPassword) {
    purgeLegacyPlaintextPasswords(storage);
    return { migrated: false, password: '' };
  }
  if (!secretBridge?.setGatewaySecret || configs.length === 0) {
    return { migrated: false, password: legacyPassword };
  }
  const owner = selectLegacySecretOwner(configs, storage);
  if (!owner) {
    return { migrated: false, password: legacyPassword };
  }
  const saved = await saveGatewayPassword(owner, legacyPassword, secretBridge, {
    source: 'legacy-plain',
  });
  if (!saved.ok) {
    return { migrated: false, password: legacyPassword };
  }
  purgeLegacyPlaintextPasswords(storage);
  const updatedConfig: GatewayInstanceConfig = { ...owner, credentialRef: saved.credentialRef };
  return {
    migrated: true,
    password: legacyPassword,
    updatedConfig,
  };
}

export function areAllConfiguredGatewaysDisabled(
  configs: readonly GatewayInstanceConfig[] = loadGatewayConfigs(),
): boolean {
  return configs.length > 0 && configs.every((cfg) => cfg.enabled === false);
}

/**
 * 单网关冷启动凭据水合与历史明文迁移：
 * - 若存在 `initialPassword` 或遗留 `localStorage` 明文口令，按 `cred1_*` 写入安全密钥库并在确认成功后清除明文；
 * - 否则从 `hermes_flux_gateways_v1` 匹配目标网关（`gatewayId` 或 `origin`），经 `resolveGatewayPassword`
 *   优先读取 `credentialRef` 信封并兼容只读回退旧键（`gw-id:<id>` / `gw:<origin>`）。
 */
export async function hydrateSingleGatewaySecret(options: {
  gatewayUrl: string;
  username?: string;
  gatewayId?: string;
  initialPassword?: string;
  storage?: (PlainStorageLike & RegistryStorageLike) | null;
  secretBridge?: Partial<Pick<HermesDesktopBridge, 'setGatewaySecret' | 'getGatewaySecret' | 'deleteGatewaySecret'>> | null;
}): Promise<string> {
  const legacyStored = readLegacyPlaintextPasswords(options.storage);
  const effectiveLegacy = options.initialPassword || legacyStored;
  const cleanUrl = (options.gatewayUrl || '').trim();
  if (!cleanUrl || !options.secretBridge) {
    return effectiveLegacy;
  }
  try {
    if (effectiveLegacy) {
      const saved = await saveSingleGatewaySecret({
        gatewayUrl: cleanUrl,
        password: effectiveLegacy,
        username: options.username,
        gatewayId: options.gatewayId,
        secretBridge: options.secretBridge,
        storage: options.storage,
        source: legacyStored ? 'legacy-plain' : 'user',
      });
      if (saved.ok && legacyStored) {
        purgeLegacyPlaintextPasswords(options.storage);
      }
      return effectiveLegacy;
    }
    const configs = loadGatewayConfigs(options.storage);
    const targetOrigin = normalizeGatewayOriginUrl(cleanUrl);
    const byId = options.gatewayId ? configs.find((c) => c.id === options.gatewayId) : undefined;
    const byOrigin = targetOrigin ? configs.find((c) => normalizeGatewayOriginUrl(c.url) === targetOrigin) : undefined;
    const matched = byId && (!targetOrigin || normalizeGatewayOriginUrl(byId.url) === targetOrigin) ? byId : byOrigin;
    const target: Pick<GatewayInstanceConfig, 'id' | 'url' | 'username' | 'credentialRef'> = matched
      ? {
          id: matched.id,
          url: cleanUrl,
          username: options.username?.trim() || matched.username,
          credentialRef: matched.credentialRef,
        }
      : {
          id: options.gatewayId || DEFAULT_CACHE_GATEWAY_ID,
          url: cleanUrl,
          ...(options.username?.trim() ? { username: options.username.trim() } : {}),
        };
    return await resolveGatewayPassword(target, options.secretBridge, '');
  // gate-degrade: 安全密钥库读取或迁移异常时回退内存/遗留口令，不阻断启动流程
  } catch {
    return effectiveLegacy;
  }
}
