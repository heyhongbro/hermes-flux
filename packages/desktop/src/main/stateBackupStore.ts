/**
 * 桌面端主进程迁移前用户状态原子备份存储（`userData/backups/state-v{N}-{ts}.json`）
 *
 * 【约束与规则 (Rules)】
 *   - 写入前强行剔除任何明文口令键（`hermes_flux_password` / `hermes_aura_password`）；
 *   - 采用临时文件 + 原子替换（`0600`），并按 `maxBackups`（默认 3）轮转淘汰最旧备份；
 *   - 任何磁盘错误降级返回 `false`，不阻断渲染进程启动。
 */

import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_BACKUP_KEYS = new Set(['hermes_flux_password', 'hermes_aura_password']);
const BACKUP_FILE_RE = /^state-v\d+-\d+(?:-\d+)?\.json$/;

export interface BackupSnapshotInput {
  schemaVersion: number;
  createdAt: string;
  entries: Record<string, string>;
}

export interface StateBackupStoreDeps {
  readonly backupDir: string;
  readonly maxBackups?: number;
  readonly now?: () => number;
}

export interface StateBackupStore {
  saveSnapshot(snapshot: BackupSnapshotInput): boolean;
  listBackups(): string[];
}

function sanitizeEntries(raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_BACKUP_KEYS.has(key)) continue;
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

export function createStateBackupStore(deps: StateBackupStoreDeps): StateBackupStore {
  const maxBackups = Math.max(1, deps.maxBackups ?? 3);
  const nowFn = deps.now ?? (() => Date.now());
  let seq = 0;

  const listSortedBackups = (): string[] => {
    try {
      if (!fs.existsSync(deps.backupDir)) return [];
      return fs
        .readdirSync(deps.backupDir)
        .filter((name) => BACKUP_FILE_RE.test(name))
        .sort((a, b) => b.localeCompare(a));
      // gate-degrade: 备份目录不可读时返回空列表
    } catch {
      return [];
    }
  };

  return {
    saveSnapshot(snapshot: BackupSnapshotInput): boolean {
      if (
        !snapshot ||
        typeof snapshot.schemaVersion !== 'number' ||
        !Number.isInteger(snapshot.schemaVersion) ||
        snapshot.schemaVersion < 0 ||
        typeof snapshot.createdAt !== 'string' ||
        !snapshot.entries ||
        typeof snapshot.entries !== 'object' ||
        Array.isArray(snapshot.entries)
      ) {
        return false;
      }

      try {
        fs.mkdirSync(deps.backupDir, { recursive: true });
        seq += 1;
        const ts = nowFn();
        const fileName = `state-v${snapshot.schemaVersion}-${ts}-${String(seq).padStart(4, '0')}.json`;
        const destPath = path.join(deps.backupDir, fileName);
        const tmpPath = `${destPath}.${process.pid}.tmp`;
        const payload = {
          schemaVersion: snapshot.schemaVersion,
          createdAt: snapshot.createdAt,
          entries: sanitizeEntries(snapshot.entries),
        };
        fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
          encoding: 'utf8',
          mode: 0o600,
        });
        fs.renameSync(tmpPath, destPath);

        const existing = listSortedBackups();
        for (const stale of existing.slice(maxBackups)) {
          try {
            fs.unlinkSync(path.join(deps.backupDir, stale));
            // gate-degrade: 清理旧备份失败不影响本次备份成功
          } catch {
            continue;
          }
        }
        return true;
        // gate-degrade: 磁盘权限或空间不足时返回 false，不阻断迁移启动
      } catch {
        return false;
      }
    },

    listBackups(): string[] {
      return listSortedBackups();
    },
  };
}
