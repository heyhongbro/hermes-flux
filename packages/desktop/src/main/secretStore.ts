/**
 * Electron 主进程安全密钥库 (`safeStorage` 封装)
 *
 * 【设计意图 (Why)】
 *   替代桌面端渲染层历史把网关口令明文写入 `localStorage` 的安全债务：
 *   调用宿主系统密钥环（Windows DPAPI / macOS Keychain / Linux libsecret）
 *   将加密密文以 Base64 写入 `userData/gateway-secrets.json`（文件模式 `0600`）。
 *
 * 【防范的历史坑 (Pitfall)】
 *   某些无图形密钥环的 Linux 无头容器下 `safeStorage.isEncryptionAvailable()` 为 `false`；
 *   此时绝不可退化为"明文写盘"，必须仅保留在进程内存中，并在退出后自动销毁。
 *
 * 【约束与规则 (Rules)】
 *   - 磁盘文件中严禁出现任何明文密码；
 *   - 仅保留加密成功的条目；解密异常时安全删除/忽略单条损坏密文而非崩溃。
 */

import fs from 'node:fs';
import path from 'node:path';

export interface SecretStoreDeps {
  readonly filePath: string;
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  renameFile?(src: string, dest: string): void;
}

export type SecretReadResult =
  | { readonly status: 'ok'; readonly value: string }
  | { readonly status: 'missing' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'decrypt-failed' };

export interface SecretStore {
  setSecret(key: string, value: string): Promise<boolean>;
  getSecret(key: string): Promise<string | null>;
  getSecretWithStatus(key: string): Promise<SecretReadResult>;
  getFailedDecryptKeys(): string[];
  deleteSecret(key: string): Promise<boolean>;
  hasSecret(key: string): Promise<boolean>;
  listSecretKeys(): Promise<string[]>;
}

function readEncryptedMap(filePath: string): Record<string, string> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  // gate-degrade: 密钥文件损坏或不可解析时视为无历史密文，防止主进程启动与读取崩溃
  } catch {
    return {};
  }
}

let tmpSequence = 0;

function writeEncryptedMapAtomic(
  filePath: string,
  data: Record<string, string>,
  renameFn: (src: string, dest: string) => void,
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  tmpSequence += 1;
  const tmpPath = `${filePath}.${process.pid}.${tmpSequence}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  const maxAttempts = 3;
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        renameFn(tmpPath, filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < maxAttempts) {
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    // gate-degrade: 临时文件清理失败不掩盖原始原子写错误
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

/** 创建基于 Electron `safeStorage` 的分键安全存储实例（串行写队列 + 原子替换）。 */
export function createSecretStore(deps: SecretStoreDeps): SecretStore {
  const memoryFallback = new Map<string, string>();
  const failedDecryptKeys = new Set<string>();
  const renameFn = deps.renameFile ?? ((src: string, dest: string) => fs.renameSync(src, dest));
  let writeQueue: Promise<unknown> = Promise.resolve();

  const enqueueWrite = <T>(task: () => T): Promise<T> => {
    const next = writeQueue.then(task, task);
    writeQueue = next.catch(() => undefined);
    return next;
  };

  const readSecretStatus = async (key: string): Promise<SecretReadResult> => {
    const normalizedKey = (key || '').trim();
    if (!normalizedKey) return { status: 'missing' };
    const inMemory = memoryFallback.get(normalizedKey);
    if (inMemory !== undefined) {
      return { status: 'ok', value: inMemory };
    }
    if (!deps.isEncryptionAvailable()) {
      return { status: 'unavailable' };
    }
    const existing = readEncryptedMap(deps.filePath);
    const encoded = existing[normalizedKey];
    if (!encoded) return { status: 'missing' };
    try {
      const plain = deps.decryptString(Buffer.from(encoded, 'base64'));
      failedDecryptKeys.delete(normalizedKey);
      memoryFallback.set(normalizedKey, plain);
      return { status: 'ok', value: plain };
      // gate-degrade: 单条密文解密失败（如签名主体变更或 Keychain 拒解密）时标记状态而非崩溃
    } catch {
      failedDecryptKeys.add(normalizedKey);
      return { status: 'decrypt-failed' };
    }
  };

  return {
    async setSecret(key: string, value: string): Promise<boolean> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      if (!deps.isEncryptionAvailable()) {
        failedDecryptKeys.delete(normalizedKey);
        memoryFallback.set(normalizedKey, value);
        return true;
      }
      return enqueueWrite(() => {
        try {
          const existing = readEncryptedMap(deps.filePath);
          existing[normalizedKey] = deps.encryptString(value).toString('base64');
          writeEncryptedMapAtomic(deps.filePath, existing, renameFn);
          failedDecryptKeys.delete(normalizedKey);
          memoryFallback.set(normalizedKey, value);
          return true;
        // gate-degrade: 密钥环写入或原子落盘失败返回 false，阻止上层删除遗留明文
        } catch {
          return false;
        }
      });
    },

    async getSecret(key: string): Promise<string | null> {
      const result = await readSecretStatus(key);
      return result.status === 'ok' ? result.value : null;
    },

    getSecretWithStatus(key: string): Promise<SecretReadResult> {
      return readSecretStatus(key);
    },

    getFailedDecryptKeys(): string[] {
      return Array.from(failedDecryptKeys);
    },

    async deleteSecret(key: string): Promise<boolean> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      failedDecryptKeys.delete(normalizedKey);
      if (!deps.isEncryptionAvailable()) {
        return memoryFallback.delete(normalizedKey);
      }
      return enqueueWrite(() => {
        const removedMem = memoryFallback.delete(normalizedKey);
        const existing = readEncryptedMap(deps.filePath);
        if (!(normalizedKey in existing)) {
          return removedMem;
        }
        delete existing[normalizedKey];
        try {
          writeEncryptedMapAtomic(deps.filePath, existing, renameFn);
          return true;
        // gate-degrade: 磁盘删除失败返回 false
        } catch {
          return false;
        }
      });
    },

    async hasSecret(key: string): Promise<boolean> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      if (memoryFallback.has(normalizedKey)) return true;
      if (!deps.isEncryptionAvailable()) return false;
      const existing = readEncryptedMap(deps.filePath);
      return Object.prototype.hasOwnProperty.call(existing, normalizedKey);
    },

    async listSecretKeys(): Promise<string[]> {
      if (!deps.isEncryptionAvailable()) {
        return Array.from(memoryFallback.keys());
      }
      const existing = readEncryptedMap(deps.filePath);
      return Array.from(new Set([...Object.keys(existing), ...memoryFallback.keys()]));
    },
  };
}
