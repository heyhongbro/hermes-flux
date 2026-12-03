/**
 * 跨版本持久化存储 Schema 迁移管线与状态快照备份（packages/core/src/persistence/storageMigration.ts）
 *
 * 【设计意图 (Why)】
 *   用户跨版本自动更新（甚至回退版本）时，前端持久化状态（网关注册表、外观排版、草稿、模型偏好等）
 *   必须保持向前无损兼容、向后安全不破坏。本模块在渲染启动最早期同步执行：
 *   1. 严格区分持久用户状态与可丢弃缓存，迁移前捕获零明文口令快照供宿主落盘备份；
 *   2. 按顺序执行只增不删（Additive-only）的 v0 -> v1 -> v2 迁移步骤；
 *   3. 检测到高版本数据被旧版打开时（`fromVersion > targetVersion`），触发非破坏性降级保护。
 *
 * 【约束与规则 (Rules)】
 *   - 纯函数，零 DOM / Node fs 依赖；
 *   - 绝不将 `hermes_flux_password` / `hermes_aura_password` 等明文凭据键写入快照；
 *   - 任何存储读写异常均安全降级，绝不阻断应用启动。
 */

export const STORAGE_SCHEMA_VERSION_KEY = 'hermes_flux_storage_schema_version';
export const CURRENT_STORAGE_SCHEMA_VERSION = 2;
export const CORRUPT_GATEWAYS_BACKUP_KEY = 'hermes_flux_gateways_v1_corrupt_backup';

export const FORBIDDEN_SECRET_STORAGE_KEYS = [
  'hermes_flux_password',
  'hermes_aura_password',
] as const;

const FORBIDDEN_SECRET_SET = new Set<string>(FORBIDDEN_SECRET_STORAGE_KEYS);

export const LEGACY_KEY_RENAMES: readonly (readonly [string, string])[] = [
  ['hermes_aura_gateway_url', 'hermes_flux_gateway_url'],
  ['hermes_aura_username', 'hermes_flux_username'],
  ['hermes_aura_profile', 'hermes_flux_profile'],
  ['hermes_aura_theme', 'hermes_flux_theme'],
  ['hermes_aura_lang', 'hermes_flux_lang'],
  ['hermes_aura_fav_models', 'hermes_flux_fav_models'],
  ['hermes_aura_recent_models', 'hermes_flux_recent_models'],
  ['hermes_aura_rail_w_left', 'hermes_flux_rail_w_left'],
  ['hermes_aura_rail_w_right', 'hermes_flux_rail_w_right'],
] as const;

export const DURABLE_USER_STATE_KEYS: readonly string[] = [
  'hermes_flux_gateways_v1',
  'hermes_flux_gateway_url',
  'hermes_flux_username',
  'hermes_flux_profile',
  'hermes_flux_session_drafts',
  'hermes_flux_fav_models',
  'hermes_flux_recent_models',
  'hermes_flux_theme',
  'hermes_flux_lang',
  'hermes_flux_font_ui',
  'hermes_flux_font_mono',
  'hermes_flux_font_size_scale',
  'hermes_flux_activity_variant',
  'hermes_flux_conversation_width',
  'hermes_flux_left_rail_layout',
  'hermes_flux_grouped_rail_sections',
  'hermes_flux_conversation_org_prefs',
  'hermes_flux_org_container_collapse',
  'hermes_flux_presence_layout',
  'hermes_flux_rail_w_left',
  'hermes_flux_rail_w_right',
  'hermes_flux_rail_w_status',
  'hermes_flux_rail_w_subagent',
  'hermes_flux_inspector_tree_w',
  'hermes_flux_mobile_appearance',
  'hermes_flux_mobile_sections',
  'hermes_flux_log_level',
  'hermes_aura_gateway_url',
  'hermes_aura_username',
  'hermes_aura_profile',
  'hermes_aura_theme',
  'hermes_aura_lang',
  'hermes_aura_fav_models',
  'hermes_aura_recent_models',
  'hermes_aura_rail_w_left',
  'hermes_aura_rail_w_right',
] as const;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface StorageSnapshot {
  readonly schemaVersion: number;
  readonly createdAt: string;
  readonly entries: Record<string, string>;
}

export type StorageMigrationStatus =
  | 'up-to-date'
  | 'migrated'
  | 'downgrade-detected'
  | 'degraded';

export interface StorageMigrationReport {
  readonly status: StorageMigrationStatus;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly appliedSteps: readonly string[];
  readonly backupCreated: boolean;
  readonly snapshot: StorageSnapshot | null;
}

function safeReadItem(storage: StorageLike, key: string): string | null {
  try {
    return storage.getItem(key);
    // gate-degrade: 隐私模式或存储策略禁用时单键读取失败视为缺失
  } catch {
    return null;
  }
}

function safeWriteItem(storage: StorageLike, key: string, value: string): boolean {
  try {
    storage.setItem(key, value);
    return true;
    // gate-degrade: 配额满或只读存储写失败返回 false 供上层安全降级
  } catch {
    return false;
  }
}

/** 读取当前本地存储 Schema 版本号；缺失或非法时回落为 0。 */
export function readStorageSchemaVersion(storage: StorageLike): number {
  const raw = safeReadItem(storage, STORAGE_SCHEMA_VERSION_KEY);
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/** 捕获持久化用户状态快照（严格排除任何明文口令键）。 */
export function captureDurableStateSnapshot(
  storage: StorageLike,
  options?: { now?: () => string; schemaVersion?: number },
): StorageSnapshot {
  const entries: Record<string, string> = {};
  for (const key of DURABLE_USER_STATE_KEYS) {
    if (FORBIDDEN_SECRET_SET.has(key)) continue;
    const value = safeReadItem(storage, key);
    if (typeof value === 'string' && value.length > 0) {
      entries[key] = value;
    }
  }
  const nowFn = options?.now ?? (() => new Date().toISOString());
  return {
    schemaVersion: options?.schemaVersion ?? readStorageSchemaVersion(storage),
    createdAt: nowFn(),
    entries,
  };
}

/** 执行顺序存储 Schema 迁移，支持迁移前快照备份与高版本降级保护。 */
export function runStorageMigrations(
  storage: StorageLike | null | undefined,
  options?: {
    targetVersion?: number;
    now?: () => string;
    onBackupSnapshot?: (snapshot: StorageSnapshot) => void;
  },
): StorageMigrationReport {
  const targetVersion = options?.targetVersion ?? CURRENT_STORAGE_SCHEMA_VERSION;
  if (!storage) {
    return {
      status: 'degraded',
      fromVersion: 0,
      toVersion: targetVersion,
      appliedSteps: [],
      backupCreated: false,
      snapshot: null,
    };
  }

  const fromVersion = readStorageSchemaVersion(storage);
  if (fromVersion === targetVersion) {
    return {
      status: 'up-to-date',
      fromVersion,
      toVersion: targetVersion,
      appliedSteps: [],
      backupCreated: false,
      snapshot: null,
    };
  }

  if (fromVersion > targetVersion) {
    return {
      status: 'downgrade-detected',
      fromVersion,
      toVersion: targetVersion,
      appliedSteps: [],
      backupCreated: false,
      snapshot: null,
    };
  }

  const snapshot = captureDurableStateSnapshot(storage, {
    now: options?.now,
    schemaVersion: fromVersion,
  });

  let backupCreated = false;
  if (Object.keys(snapshot.entries).length > 0 && options?.onBackupSnapshot) {
    try {
      options.onBackupSnapshot(snapshot);
      backupCreated = true;
      // gate-degrade: 备份回调异常不阻断启动迁移流程
    } catch {
      backupCreated = false;
    }
  }

  const appliedSteps: string[] = [];

  if (fromVersion < 1 && targetVersion >= 1) {
    for (const [legacyKey, canonicalKey] of LEGACY_KEY_RENAMES) {
      const canonicalVal = safeReadItem(storage, canonicalKey);
      if (canonicalVal !== null && canonicalVal !== '') continue;
      const legacyVal = safeReadItem(storage, legacyKey);
      if (legacyVal !== null && legacyVal !== '') {
        safeWriteItem(storage, canonicalKey, legacyVal);
      }
    }
    appliedSteps.push('v0->v1:copy-legacy-aliases');
  }

  if (fromVersion < 2 && targetVersion >= 2) {
    const rawGateways = safeReadItem(storage, 'hermes_flux_gateways_v1');
    if (rawGateways !== null && rawGateways.trim() !== '') {
      let validArray = false;
      try {
        const parsed: unknown = JSON.parse(rawGateways);
        validArray = Array.isArray(parsed);
        // gate-degrade: 损坏的网关注册表 JSON 保留至备份键，避免静默丢失用户拓扑
      } catch {
        validArray = false;
      }
      if (!validArray) {
        safeWriteItem(storage, CORRUPT_GATEWAYS_BACKUP_KEY, rawGateways);
      }
    }
    appliedSteps.push('v1->v2:validate-gateway-registry');
  }

  const versionSaved = safeWriteItem(storage, STORAGE_SCHEMA_VERSION_KEY, String(targetVersion));
  return {
    status: versionSaved ? 'migrated' : 'degraded',
    fromVersion,
    toVersion: targetVersion,
    appliedSteps,
    backupCreated,
    snapshot,
  };
}
