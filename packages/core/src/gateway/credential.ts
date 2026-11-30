/**
 * 多网关凭据领域模型与绑定校验（packages/core/src/gateway/credential.ts）
 *
 * 【设计意图 (Why)】
 *   将凭据引用（`CredentialRef`）、可扩展凭据材料（`CredentialMaterial` 判别联合）
 *   以及跨网关/跨源防呆校验（`verifyCredentialBinding`）收敛在平台无关的 `core` 层，
 *   与易变运行态（`authError`）及宿主物理密钥库（`ICredentialVault`）完全解耦。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / React / Electron 依赖；
 *   - 禁止仅凭 `installId` 跨 origin 自动回绑（防范 `INV-MULTIGW-03` 克隆机碰撞）。
 */

import { normalizeGatewayOriginUrl } from './types.js';

export type CredentialRef = `cred1_${string}`;

const CREDENTIAL_REF_RE = /^cred1_[a-zA-Z0-9_-]{8,}$/;

/** 判断字符串是否为合法的 `cred1_` 凭据引用。 */
export function isCredentialRef(value: unknown): value is CredentialRef {
  return typeof value === 'string' && CREDENTIAL_REF_RE.test(value.trim());
}

/** 生成不可预测的随机 `CredentialRef`。 */
export function mintCredentialRef(): CredentialRef {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `cred1_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;
  }
  // gate-degrade: 缺失 randomUUID 的宿主环境回退时间戳与双段随机串
  const randA = Math.random().toString(36).slice(2, 10);
  const randB = Math.random().toString(36).slice(2, 10);
  return `cred1_${Date.now().toString(36)}${randA}${randB}`;
}

export type CredentialMaterial =
  | { readonly kind: 'password'; readonly username?: string; readonly password: string }
  | { readonly kind: 'token'; readonly token: string };

export type CredentialSource = 'user' | 'gw-id' | 'gw-origin' | 'legacy-plain' | 'auth-bind';

export interface CredentialBinding {
  readonly origin: string;
  readonly installId?: string;
}

export interface CredentialRecord {
  readonly v: 1;
  readonly gatewayId: string;
  readonly material: CredentialMaterial;
  readonly binding: CredentialBinding;
  readonly updatedAt: number;
  readonly source: CredentialSource;
}

export interface ICredentialVault {
  get(ref: string): Promise<string | null>;
  set(ref: string, value: string): Promise<boolean>;
  delete(ref: string): Promise<boolean>;
  has(ref: string): Promise<boolean>;
  listRefs(): Promise<string[]>;
}

const VALID_SOURCES = new Set<CredentialSource>([
  'user',
  'gw-id',
  'gw-origin',
  'legacy-plain',
  'auth-bind',
]);

/** 序列化版本化凭据信封。 */
export function serializeCredentialRecord(record: CredentialRecord): string {
  return JSON.stringify(record);
}

/** 解析并严格校验 `CredentialRecord`；遗留明文或损坏 JSON 返回 `null`。 */
export function parseCredentialRecord(raw: string | null | undefined): CredentialRecord | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (obj.v !== 1) return null;
    const gatewayId = typeof obj.gatewayId === 'string' ? obj.gatewayId.trim() : '';
    if (!gatewayId) return null;

    const rawMat = obj.material;
    if (!rawMat || typeof rawMat !== 'object' || Array.isArray(rawMat)) return null;
    const matObj = rawMat as Record<string, unknown>;
    let material: CredentialMaterial;
    if (matObj.kind === 'password') {
      if (typeof matObj.password !== 'string') return null;
      const username = typeof matObj.username === 'string' && matObj.username.trim()
        ? matObj.username.trim()
        : undefined;
      material = { kind: 'password', ...(username ? { username } : {}), password: matObj.password };
    } else if (matObj.kind === 'token') {
      if (typeof matObj.token !== 'string') return null;
      material = { kind: 'token', token: matObj.token };
    } else {
      return null;
    }

    const rawBind = obj.binding;
    if (!rawBind || typeof rawBind !== 'object' || Array.isArray(rawBind)) return null;
    const bindObj = rawBind as Record<string, unknown>;
    const origin = typeof bindObj.origin === 'string' ? normalizeGatewayOriginUrl(bindObj.origin) : '';
    const installId = typeof bindObj.installId === 'string' && bindObj.installId.trim()
      ? bindObj.installId.trim()
      : undefined;
    const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0;
    const source: CredentialSource =
      typeof obj.source === 'string' && VALID_SOURCES.has(obj.source as CredentialSource)
        ? (obj.source as CredentialSource)
        : 'user';

    return {
      v: 1,
      gatewayId,
      material,
      binding: { origin, ...(installId ? { installId } : {}) },
      updatedAt,
      source,
    };
  // gate-degrade: 非 JSON 遗留明文或损坏信封返回 null，交由遗留回退逻辑处理
  } catch {
    return null;
  }
}

export type CredentialBindingOutcome =
  | { readonly ok: true; readonly secret: string }
  | {
      readonly ok: false;
      readonly reason: 'gateway-mismatch' | 'origin-mismatch' | 'username-mismatch' | 'empty-secret';
    };

/**
 * 校验凭据记录与目标网关配置是否安全匹配：
 * - `gatewayId` 与归一化 `origin` 必须精确一致；
 * - 双方均提供非空用户名时必须一致；
 * - 不允许仅凭 `installId` 跨 origin 自动回绑。
 */
export function verifyCredentialBinding(
  record: CredentialRecord,
  target: { readonly gatewayId: string; readonly url: string; readonly username?: string },
): CredentialBindingOutcome {
  if (record.gatewayId !== target.gatewayId.trim()) {
    return { ok: false, reason: 'gateway-mismatch' };
  }
  const expectedOrigin = normalizeGatewayOriginUrl(record.binding.origin);
  const actualOrigin = normalizeGatewayOriginUrl(target.url);
  if (expectedOrigin !== actualOrigin) {
    return { ok: false, reason: 'origin-mismatch' };
  }
  if (record.material.kind === 'password') {
    const boundUser = record.material.username?.trim() || '';
    const targetUser = target.username?.trim() || '';
    if (boundUser && targetUser && boundUser !== targetUser) {
      return { ok: false, reason: 'username-mismatch' };
    }
    if (!record.material.password) {
      return { ok: false, reason: 'empty-secret' };
    }
    return { ok: true, secret: record.material.password };
  }
  if (!record.material.token) {
    return { ok: false, reason: 'empty-secret' };
  }
  return { ok: true, secret: record.material.token };
}
