import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, type Filesystem } from '@capacitor/filesystem';

const RELAY_SECRET_STORE_PATH = 'relay-secrets.json';

export interface RelaySecretStore {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<boolean>;
  deleteSecret(key: string): Promise<boolean>;
}

export interface NativeSecureStoragePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<{ value: boolean } | void>;
  remove(options: { key: string }): Promise<{ value: boolean } | void>;
}

export function isReservedRelaySecretKey(key: string): boolean {
  return typeof key === 'string' && key.trim().toLowerCase().startsWith('relay:');
}

export function assertNonReservedRelaySecretKey(key: string): void {
  if (isReservedRelaySecretKey(key)) {
    throw new Error('Access denied to reserved relay secret key');
  }
}

function isNativeSecureStoragePlugin(candidate: unknown): candidate is NativeSecureStoragePlugin {
  if (!candidate || typeof candidate !== 'object') return false;
  return (
    typeof Reflect.get(candidate, 'get') === 'function' &&
    typeof Reflect.get(candidate, 'set') === 'function' &&
    typeof Reflect.get(candidate, 'remove') === 'function'
  );
}

export function resolveCapacitorSecureStoragePlugin(): NativeSecureStoragePlugin | undefined {
  const plugins = Reflect.get(Capacitor, 'Plugins');
  if (!plugins || typeof plugins !== 'object') return undefined;
  for (const pluginName of ['SecureStoragePlugin', 'NativeSecureStorage', 'Keychain']) {
    if (typeof Capacitor.isPluginAvailable === 'function' && !Capacitor.isPluginAvailable(pluginName)) {
      continue;
    }
    const candidate = Reflect.get(plugins, pluginName);
    if (isNativeSecureStoragePlugin(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function createIsolatedRelaySecretStore(
  filesystemApi: Pick<typeof Filesystem, 'readFile' | 'writeFile'>,
  nativeSecureStorage?: NativeSecureStoragePlugin,
): RelaySecretStore {
  const cache = new Map<string, string>();
  let writeQueue: Promise<unknown> = Promise.resolve();
  const enqueueWrite = <T>(task: () => Promise<T>): Promise<T> => {
    const next = writeQueue.then(task, task);
    writeQueue = next.then(
      () => undefined,
      // gate-degrade: 串行写队列链尾吞掉单次写入异常，避免阻塞后续写入
      () => undefined,
    );
    return next;
  };

  const readStoreFile = async (): Promise<Record<string, string>> => {
    try {
      const res = await filesystemApi.readFile({
        path: RELAY_SECRET_STORE_PATH,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      if (typeof res.data !== 'string' || !res.data.trim()) return {};
      const parsed: unknown = JSON.parse(res.data);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    // gate-degrade: 首次运行或 Relay 密钥库不存在时返回空映射
    } catch {
      return {};
    }
  };

  const writeStoreFile = async (data: Record<string, string>): Promise<void> => {
    await filesystemApi.writeFile({
      path: RELAY_SECRET_STORE_PATH,
      data: JSON.stringify(data, null, 2),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  };

  return {
    async getSecret(key: string): Promise<string | null> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return null;
      const memVal = cache.get(normalizedKey);
      if (typeof memVal === 'string') return memVal;
      if (nativeSecureStorage) {
        try {
          const nativeRes = await nativeSecureStorage.get({ key: normalizedKey });
          if (typeof nativeRes?.value === 'string') {
            cache.set(normalizedKey, nativeRes.value);
            return nativeRes.value;
          }
          // gate-degrade: 原生安全存储读取失败时回退到旧沙盒文件迁移校验
        } catch {
          // fall through to legacy sandbox migration check
        }
      }
      try {
        const stored = await readStoreFile();
        const diskVal = stored[normalizedKey];
        if (typeof diskVal === 'string') {
          cache.set(normalizedKey, diskVal);
          if (nativeSecureStorage) {
            try {
              await nativeSecureStorage.set({ key: normalizedKey, value: diskVal });
            // gate-degrade: 迁移写入原生密钥库失败时保留沙盒文件兜底，下次继续重试
            } catch {
              // keep sandbox value if native migration fails
            }
          }
          return diskVal;
        }
        return null;
      // gate-degrade: Relay 密钥库读取失败按缺失处理
      } catch {
        return null;
      }
    },
    async setSecret(key: string, value: string): Promise<boolean> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      cache.set(normalizedKey, value);
      return enqueueWrite(async () => {
        if (nativeSecureStorage) {
          try {
            await nativeSecureStorage.set({ key: normalizedKey, value });
            try {
              const existing = await readStoreFile();
              if (normalizedKey in existing) {
                delete existing[normalizedKey];
                await writeStoreFile(existing);
              }
            // gate-degrade: 清理旧沙盒明文文件失败不影响原生安全存储成功状态
            } catch {
              // ignore cleanup failure on optional legacy file
            }
            return true;
          // gate-degrade: 原生安全存储不可用或抛出异常时降级写入应用沙盒隔离文件
          } catch {
            // fall through to sandbox file when native plugin throws
          }
        }
        try {
          const existing = await readStoreFile();
          existing[normalizedKey] = value;
          await writeStoreFile(existing);
          return true;
        // gate-degrade: 持久化失败保留内存会话并明确返回 false
        } catch {
          return false;
        }
      });
    },
    async deleteSecret(key: string): Promise<boolean> {
      const normalizedKey = (key || '').trim();
      if (!normalizedKey) return false;
      return enqueueWrite(async () => {
        const memRemoved = cache.delete(normalizedKey);
        let nativeRemoved = false;
        if (nativeSecureStorage) {
          try {
            await nativeSecureStorage.remove({ key: normalizedKey });
            nativeRemoved = true;
          // gate-degrade: 原生安全存储删除异常时不阻断继续清理旧沙盒文件
          } catch {
            // ignore native remove failure
          }
        }
        try {
          const existing = await readStoreFile();
          if (!(normalizedKey in existing)) {
            return memRemoved || nativeRemoved;
          }
          delete existing[normalizedKey];
          await writeStoreFile(existing);
          return true;
        // gate-degrade: 删除失败保留内存清理
        } catch {
          return memRemoved || nativeRemoved;
        }
      });
    },
  };
}
