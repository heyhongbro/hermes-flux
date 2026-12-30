/**
 * 多网关并发连接与实体归属领域契约 (packages/core/src/gateway/types.ts)
 *
 * 【设计意图 (Why)】
 *   多网关架构下，单台电脑/移动设备可同时直连或经由 LAN / 中继接入多台 Hermes Gateway，
 *   每台网关都有独立的 `default` Bot 与自增数字 `sessionId`/`liveId`。
 *   本模块集中定义网关实例配置、健康状态、作用域复合键以及确定性短标签派生函数，
 *   消除跨网关实体撞名、URL 漂移导致缓存/权限误匹配的安全隐患。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 用易变的 `gatewayUrl` 作为前端状态或缓存键：同一个家宽/局域网网关在直连 IP、
 *      mDNS 与中继域名之间切换后 URL 会变，导致头像/草稿/缓存全丢；必须锚定稳定的 `gatewayId`；
 *   2. UI 微标若手写字符串裁剪或从 URL 裸正则截断，容易出现不同组件展示口径不一致。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / React / Electron 依赖；
 *   - 严禁在前端配置与健康状态中携带明文密码字段；
 *   - 所有辅助函数均为确定性纯函数。
 */

import { DEFAULT_CACHE_GATEWAY_ID } from '../cache/types.js';

import type { GatewayConnectionPhase } from '../rpc/connectionPhase.js';
import type {
  RelayClientQuotaLimitInfo,
  RelayGatewayQuotaLimitInfo,
} from '../relay/accountClient.js';
import type { CredentialRef } from './credential.js';
import type { WsHandshakeRejectionDecision } from './wsHandshakeRejection.js';

export type GatewayInstanceId = string;

export type GatewayRouteKind = 'direct' | 'lan' | 'relay';

export type GatewayEndpointKind = 'lan' | 'public' | 'tailscale' | 'custom-direct';

export type GatewayRoutePolicy = 'auto' | 'direct-only' | 'relay-only' | `pinned:${string}`;

export interface GatewayEndpointConfig {
  readonly id: string;
  readonly kind: GatewayEndpointKind;
  readonly url: string;
  readonly label?: string | null;
  readonly priority?: number;
  readonly enabled: boolean;
}

export type GatewayProtocolMode = 'classic' | 'canonical';

export type GatewayHealthStatus = 'connected' | 'reconnecting' | 'syncing' | 'offline';

export type AggregateGatewayHealth = 'connected' | 'partial' | 'reconnecting' | 'syncing' | 'offline';

export interface GatewayRelayConfig {
  readonly instanceId: string;
  readonly gwPubKey: string;
  readonly keyEpoch?: number;
  readonly regionHint?: string;
}

export interface GatewayInstanceConfig {
  id: GatewayInstanceId;
  name: string;
  shortAlias?: string;
  url: string;
  username?: string;
  credentialRef?: CredentialRef;
  installId?: string;
  fingerprint?: string;
  enabled?: boolean;
  routeKind?: GatewayRouteKind;
  endpoints?: readonly GatewayEndpointConfig[];
  routePolicy?: GatewayRoutePolicy;
  relay?: GatewayRelayConfig;
}

export interface GatewaySlotHealth {
  gatewayId: GatewayInstanceId;
  name: string;
  shortLabel: string;
  url: string;
  status: GatewayHealthStatus;
  phase?: GatewayConnectionPhase;
  connected: boolean;
  latencyMs?: number;
  routeKind: GatewayRouteKind;
  activeRouteKind?: GatewayRouteKind;
  activeEndpointUrl?: string;
  reconnectAttempt: number;
  authError: boolean;
  reason?: string;
  quotaLimit?: RelayClientQuotaLimitInfo;
  gatewayQuotaLimit?: RelayGatewayQuotaLimitInfo;
  sessionDisplaced?: boolean;
  installId?: string;
  version?: string;
  protocolMode?: GatewayProtocolMode;
  handshakeRejection?: WsHandshakeRejectionDecision;
}

export interface GatewayPoolHealthSummary {
  aggregateStatus: AggregateGatewayHealth;
  totalCount: number;
  onlineCount: number;
  slots: GatewaySlotHealth[];
}

export interface GatewayRestProxyRequest {
  baseUrl?: string;
  path: string;
  method?: string;
  ticket?: string;
  params?: Record<string, unknown>;
  headers?: Readonly<Record<string, string>>;
  body?: unknown;
  noRetry?: boolean;
}

export type GatewayRestProxy = (request: GatewayRestProxyRequest) => Promise<unknown>;

export const DEFAULT_GATEWAY_WEB_PORT = 9119;

/**
 * 识别 WebSocket URL 协议头（大小写不敏感，非 ws/wss 返回 null）。
 */
export function detectWebsocketScheme(rawUrl: string): 'ws' | 'wss' | null {
  const trimmed = rawUrl.trim();
  if (/^wss:\/\//i.test(trimmed)) return 'wss';
  if (/^ws:\/\//i.test(trimmed)) return 'ws';
  return null;
}

/**
 * 将 ws:// / wss:// URL 转换为对应的 http:// / https:// URL，保留路径与端口。
 */
export function convertWsToHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  return trimmed.replace(/^ws(s?):\/\//i, (_match, secure: string) =>
    secure ? 'https://' : 'http://',
  );
}

/**
 * 将网关地址归一化为小写 HTTP Origin（用于同源约束校验，而非缓存身份主键）。
 */
export function normalizeGatewayOriginUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const httpCandidate = trimmed.replace(/^ws(s?):\/\//i, 'http$1://');
  try {
    return new URL(httpCandidate).origin.toLowerCase();
  // gate-degrade: 非标准地址或相对占位无法 parse URL 时回退小写去尾斜杠字符串
  } catch {
    return httpCandidate.replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * 构造按 `gatewayId` 隔离的会话/房间复合运行时键。
 */
export function scopedEntityKey(gatewayId: string | undefined, entityId: string): string {
  const gid = gatewayId ? gatewayId.trim() : '';
  return `${gid || DEFAULT_CACHE_GATEWAY_ID}::${entityId}`;
}

/**
 * 构造按 `gatewayId` 隔离的 Bot 复合键（解决多网关同名 `default` 冲突）。
 */
export function scopedBotKey(gatewayId: string | undefined, botName: string): string {
  const gid = gatewayId ? gatewayId.trim() : '';
  return `${gid || DEFAULT_CACHE_GATEWAY_ID}:${botName.trim().toLowerCase()}`;
}

/**
 * 为 UI 行次级徽标与健康浮层推导稳定的节点短别名。
 */
export function deriveGatewayShortLabel(name: string, url?: string, shortAlias?: string): string {
  const alias = shortAlias ? shortAlias.trim() : '';
  if (alias) return alias;
  const named = name.trim();
  if (named) return named;
  const rawUrl = url ? url.trim() : '';
  if (rawUrl) {
    try {
      const normalized = rawUrl.includes('://') ? rawUrl : `http://${rawUrl}`;
      return new URL(normalized).hostname;
    // gate-degrade: 异常 URL 字符串直接回退去空白原文作为短标，不丢弃用户可见线索
    } catch {
      return rawUrl;
    }
  }
  return 'Gateway';
}

/**
 * 为 56px 微轨站点卡右下角推导单色等宽首字符徽标（1 字符）。
 */
export function deriveGatewayMonogram(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return 'G';
  const [first] = Array.from(trimmed);
  return first.toUpperCase();
}

/**
 * 网关标识色板档位数。
 *
 * 【设计意图 (Why)】与 `packages/desktop/src/renderer/styles.css` 的
 *   `--flux-gw-tint-1..6` 六档保持同源：这里只产出档位下标，色值真值唯一面在 CSS，
 *   组件通过 `var(--flux-gw-tint-N)` 消费，换肤/调色只改那一处。
 */
export const GATEWAY_TINT_COUNT = 6;

/**
 * 为 UI 网关标识（`@网关名`）推导稳定色板档位（0..GATEWAY_TINT_COUNT-1）。
 *
 * 【设计意图 (Why)】多网关会话列表里每个网关实例要"一网关一色"，颜色必须由
 *   网关标签确定性派生：同一网关在桌面/移动端、刷新前后、任何组件里恒定同色，
 *   否则用户会把换色误读成"会话换了个网关"。
 *
 * 【防范的历史坑 (Pitfall)】不得用随机数或渲染序号取色——列表重排、虚拟滚动复用
 *   行、跨端渲染顺序差异都会让同一网关在不同行显示不同颜色。
 *
 * 【约束与规则 (Rules)】
 *   1. FNV-1a 32 位：确定性、零依赖、跨端一致（与 agentPresence 的眨眼抖动同法）；
 *   2. 大小写不敏感 + 去首尾空白：`Home` / ` home ` 必须同色，改名大小写不换色；
 *   3. 纯函数，不读时钟、不读随机数、不依赖 DOM。
 */
export function deriveGatewayTintIndex(label: string): number {
  const seed = label.trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % GATEWAY_TINT_COUNT;
}
