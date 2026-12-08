export const RELAY_SYNTHETIC_SUFFIX = '.relay.hermes.internal';

const INSTANCE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/;

/**
 * 构造 Relay 网关的不可变非回环虚拟 Origin（如 `https://inst_1.relay.hermes.internal`）。
 * 既避免 `isLoopbackGatewayUrl()` 误读客户端本机硬盘，又在跨 POP 迁流时保持凭据 Origin 恒定。
 */
export function buildRelaySyntheticOrigin(instanceId: string): string {
  const norm = instanceId.trim().toLowerCase();
  if (!INSTANCE_ID_RE.test(norm)) {
    throw new Error(`Invalid relay instanceId for synthetic origin: "${instanceId}"`);
  }
  return `https://${norm}${RELAY_SYNTHETIC_SUFFIX}`;
}

export function parseRelaySyntheticOrigin(rawUrl: string): { instanceId: string } | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (!host.endsWith(RELAY_SYNTHETIC_SUFFIX)) return null;
    const prefix = host.slice(0, host.length - RELAY_SYNTHETIC_SUFFIX.length);
    if (!INSTANCE_ID_RE.test(prefix)) return null;
    return { instanceId: prefix };
  // gate-degrade: 非标准 URL 无法解析时按非 Relay 虚拟 Origin 处理
  } catch {
    return null;
  }
}

export function isRelaySyntheticUrl(rawUrl?: string): boolean {
  return parseRelaySyntheticOrigin(rawUrl ?? '') !== null;
}
