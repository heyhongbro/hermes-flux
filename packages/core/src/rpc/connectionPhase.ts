/**
 * 网关连接相位与恢复策略纯逻辑模型 (packages/core/src/rpc/connectionPhase.ts)
 *
 * 【设计意图 (Why)】
 *   将底层 WebSocket FSM 状态、冷启动退避重试、鉴权失效识别与"同步中 / 已同步"瞬时相位
 *   统一收敛为领域无关的 7 态纯类型与纯函数，供 Desktop / Mobile / Web 三端共享单一真值源。
 *
 * 【防范的历史坑 (Pitfall)】
 *   1. 旧实现把 HANDSHAKING 误当成已连接（导致发消息与切页抢跑在握手前报错），
 *      把 RECONNECTING 当成"既未连接也未连接中"（导致桌面端删光输入舱与消息流）；
 *   2. 401/凭据错误在旧设计下会被无限重连死循环或误判为临时断网；
 *   3. 错误分类正则若散落在 UI 层会触发源码中文/硬编码文案门禁。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / React / Electron 依赖；
 *   - authError 与 manualDisconnected 优先级恒高于瞬态重连；
 *   - resolveTitlebarConnectionStatus 对非重连断网收敛为 offline，不泄露中间相位。
 */

import type { FsmState } from './fsm.js';

export type GatewayConnectionPhase =
  | 'unconfigured'
  | 'disabled'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'syncing'
  | 'synced'
  | 'offline';

export type ConnectionFailureKind = 'auth' | 'config' | 'transient';

export type TitlebarConnectionStatus = 'connected' | 'partial' | 'reconnecting' | 'syncing' | 'offline';

const COLD_START_BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000, 15000];

const RELAY_TRANSIENT_AUTH_PATTERN =
  /\b(?:RELAY_TOKEN_EXPIRED|POP_DRAINING|DEVICE_SYNC_FAILED)\b|ticket expired|AUTH_FAILED:\s*ticket expired/i;

const AUTH_ERROR_PATTERN =
  /\b40[13]\b|\b4003\b|\bDEVICE_REVOKED\b|unauthorized|forbidden|invalid credentials|invalid password|missing (?:username|password|credentials)|auth(?:entication)? failed|authentication|认证失败|鉴权失败|密码错误|用户名或密码|用户名与密码|缺少用户名|缺少密码|必须输入用户名|安全拦截|未下发\s*WebSocket\s*凭证|未下发会话\s*Cookie/i;

const RELAY_DEVICE_IDENTITY_ERROR_PATTERN =
  /\b(?:UNAUTHORIZED_CLIENT|4003|DEVICE_ID_CONFLICT|PUBKEY_REVOKED|SESSION_DEVICE_MISMATCH|DEVICE_NOT_AUTHORIZED|DEVICE_PUBKEY_MISMATCH|DEVICE_REVOKED|RELAY_NOT_ENROLLED)\b|gwPubKey mismatch/i;

const CONFIG_ERROR_PATTERN =
  /invalid url|请先填写网关地址|未配置网关地址|网关地址无效|地址格式|url 格式/i;

const ROUTE_CONFIG_ERROR_PATTERN = /no eligible route candidates/i;

export type RelayQuotaExceededKind = 'clients' | 'gateways';

const RELAY_QUOTA_MAX_CLIENTS_PATTERN = /\bQUOTA_MAX_CLIENTS\b|max_clients exceeded/i;
const RELAY_QUOTA_MAX_GATEWAYS_PATTERN = /\bQUOTA_MAX_GATEWAYS\b|max_gateways exceeded/i;
const RELAY_GATEWAY_DISABLED_PATTERN = /\bGATEWAY_RELAY_DISABLED\b/i;

/**
 * 判定是否为账号级主动暂停的云端中继网关拒绝（`GATEWAY_RELAY_DISABLED`）：
 * 不得误分类为 `auth` 凭据错误或弹出登录框。
 */
export function isRelayGatewayDisabledError(message?: string): boolean {
  const text = typeof message === 'string' ? message.trim() : '';
  return Boolean(text && RELAY_GATEWAY_DISABLED_PATTERN.test(text));
}

/**
 * 判定是否为中继套餐配额上限拒绝（`QUOTA_MAX_CLIENTS` / `QUOTA_MAX_GATEWAYS`）：
 * 应停止无意义后台自动重试并提示用户关闭其他在线设备或网关后手动重试。
 */
export function isRelayQuotaExceededError(message?: string): RelayQuotaExceededKind | null {
  const text = typeof message === 'string' ? message.trim() : '';
  if (!text) return null;
  if (RELAY_QUOTA_MAX_CLIENTS_PATTERN.test(text)) return 'clients';
  if (RELAY_QUOTA_MAX_GATEWAYS_PATTERN.test(text)) return 'gateways';
  return null;
}

/**
 * 判定是否为接入路由策略与可用地址不匹配导致的本地配置错误（不应误报为认证失败或弹出账号密码框）。
 */
export function isRouteConfigError(message?: string): boolean {
  const text = typeof message === 'string' ? message.trim() : '';
  return Boolean(text && ROUTE_CONFIG_ERROR_PATTERN.test(text));
}

/**
 * 判定是否为中继设备身份/密钥/授权类不可自动恢复错误（应停止退避重试循环并引导“重新授权本设备”）。
 */
export function isRelayDeviceIdentityError(
  message?: string,
  statusCode?: number,
): boolean {
  if (statusCode === 409) return true;
  const text = typeof message === 'string' ? message.trim() : '';
  if (!text) return false;
  return /\b409\b/.test(text) || RELAY_DEVICE_IDENTITY_ERROR_PATTERN.test(text);
}

/**
 * 判定是否为单活设备被挤下线（`4009 SESSION_DISPLACED`）：应停用自动重连但不擦除已钉住的网关公钥或凭据。
 */
export function isRelaySessionDisplacedError(message?: string, closeCode?: number): boolean {
  if (closeCode === 4009) return true;
  const text = typeof message === 'string' ? message : '';
  return /\b4009\b|\bSESSION_DISPLACED\b/i.test(text);
}

/**
 * 判定网关认证/连接失败属于不可自动重试的凭据错误、配置错误还是可恢复的瞬态网络故障。
 */
export function classifyConnectionError(
  message: string | undefined,
  statusCode?: number,
): ConnectionFailureKind {
  const text = typeof message === 'string' ? message.trim() : '';
  if (text && RELAY_TRANSIENT_AUTH_PATTERN.test(text)) {
    return 'transient';
  }
  if (isRelayGatewayDisabledError(text) || isRelayQuotaExceededError(text)) {
    return 'config';
  }
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 4003 ||
    isRelaySessionDisplacedError(text, statusCode) ||
    isRelayDeviceIdentityError(text, statusCode)
  ) {
    return 'auth';
  }
  if (!text) {
    return 'transient';
  }
  if (AUTH_ERROR_PATTERN.test(text)) {
    return 'auth';
  }
  if (isRouteConfigError(text) || CONFIG_ERROR_PATTERN.test(text)) {
    return 'config';
  }
  return 'transient';
}

/**
 * 计算冷启动鉴权/探活失败后的退避重试间隔（毫秒）。
 */
export function computeColdStartRetryDelayMs(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt <= 1) {
    return COLD_START_BACKOFF_MS[0];
  }
  const idx = Math.min(Math.floor(attempt) - 1, COLD_START_BACKOFF_MS.length - 1);
  return COLD_START_BACKOFF_MS[idx];
}

export interface ResolveConnectionPhaseInput {
  hasGatewayUrl: boolean;
  manualDisconnected: boolean;
  authError: boolean;
  fsmState: FsmState | null;
  isSyncing: boolean;
  isSyncedFlash: boolean;
  isColdStartRetrying: boolean;
  hasConnectedOnce?: boolean;
}

/**
 * 根据底层状态机与同步阶段归约出唯一权威的 UI 连接相位。
 */
export function resolveConnectionPhase(input: ResolveConnectionPhaseInput): GatewayConnectionPhase {
  if (!input.hasGatewayUrl) {
    return 'unconfigured';
  }
  if (input.manualDisconnected || input.authError) {
    return 'offline';
  }
  if (input.fsmState === 'CONNECTED') {
    if (input.isSyncing) return 'syncing';
    if (input.isSyncedFlash) return 'synced';
    return 'connected';
  }
  if (input.fsmState === 'RECONNECTING') {
    return 'reconnecting';
  }
  if (input.fsmState === 'CONNECTING' || input.fsmState === 'HANDSHAKING') {
    return input.isColdStartRetrying || input.hasConnectedOnce ? 'reconnecting' : 'connecting';
  }
  if (input.isColdStartRetrying) {
    return 'reconnecting';
  }
  return 'offline';
}

/**
 * 将 7 态连接相位映射为桌面极简顶栏状态点所需的 4 态属性。
 */
export function resolveTitlebarConnectionStatus(
  phase: GatewayConnectionPhase,
  gatewayConnected: boolean,
): Exclude<TitlebarConnectionStatus, 'partial'> {
  if (phase === 'syncing') return 'syncing';
  if (phase === 'connecting' || phase === 'reconnecting') return 'reconnecting';
  if (phase === 'connected' || phase === 'synced') return 'connected';
  return gatewayConnected ? 'connected' : 'offline';
}

/**
 * 多网关并发连接健康度归约：
 * - 单网关退化保持与既有四态完全一致；
 * - 多网关全在线为 connected（有 syncing 则为 syncing），部分离线为 partial，全离线优先 reconnecting。
 */
export function resolveAggregateTitlebarStatus(
  slots: readonly { status: TitlebarConnectionStatus; connected: boolean }[],
): TitlebarConnectionStatus {
  if (slots.length === 0) return 'offline';
  if (slots.length === 1) return slots[0].status;
  let connectedCount = 0;
  let hasSyncing = false;
  let hasReconnecting = false;
  for (const slot of slots) {
    if (slot.connected) {
      connectedCount += 1;
    }
    if (slot.status === 'syncing') hasSyncing = true;
    if (slot.status === 'reconnecting') hasReconnecting = true;
  }
  if (connectedCount === slots.length) {
    return hasSyncing ? 'syncing' : 'connected';
  }
  if (connectedCount > 0) {
    return 'partial';
  }
  return hasReconnecting ? 'reconnecting' : 'offline';
}

/**
 * 多网关聚合连接槽位输入。
 */
export interface AggregateConnectionSlotInput {
  readonly gatewayId: string;
  readonly enabled?: boolean;
  readonly connected: boolean;
  readonly phase?: GatewayConnectionPhase;
  readonly status: TitlebarConnectionStatus;
  readonly authError?: boolean;
  readonly reconnectAttempt?: number;
}

/**
 * 多网关连接相位归约输入。
 */
export interface ResolveAggregateConnectionPhaseInput {
  readonly slots: readonly AggregateConnectionSlotInput[];
  readonly focusedGatewayId?: string;
  readonly currentPhase?: GatewayConnectionPhase;
}

/**
 * 多网关聚合连接状态元信息。
 */
export interface AggregateConnectionMeta {
  readonly phase: GatewayConnectionPhase;
  readonly gatewayConnecting: boolean;
  readonly reconnectAttempt: number;
  readonly authError: boolean;
}

function preserveOnlinePhase(currentPhase?: GatewayConnectionPhase): GatewayConnectionPhase {
  return currentPhase === 'syncing' || currentPhase === 'synced' ? currentPhase : 'connected';
}

/**
 * 根据多网关各槽位健康态与当前焦点网关，归约唯一权威的 UI 连接相位及辅助元数据。
 */
export function resolveAggregateConnectionMeta(
  input: ResolveAggregateConnectionPhaseInput,
): AggregateConnectionMeta {
  const { slots, focusedGatewayId, currentPhase } = input;
  if (slots.length === 0) {
    return { phase: 'unconfigured', gatewayConnecting: false, reconnectAttempt: 0, authError: false };
  }
  const activeSlots = slots.filter((s) => s.enabled !== false);
  if (activeSlots.length === 0) {
    return { phase: 'disabled', gatewayConnecting: false, reconnectAttempt: 0, authError: false };
  }

  const focused = focusedGatewayId
    ? activeSlots.find((s) => s.gatewayId === focusedGatewayId)
    : undefined;
  if (focused) {
    if (focused.connected) {
      return {
        phase: preserveOnlinePhase(currentPhase),
        gatewayConnecting: false,
        reconnectAttempt: 0,
        authError: false,
      };
    }
    if (focused.authError) {
      return {
        phase: 'offline',
        gatewayConnecting: false,
        reconnectAttempt: 0,
        authError: true,
      };
    }
    const derivedPhase: GatewayConnectionPhase =
      focused.phase && focused.phase !== 'connected' && focused.phase !== 'syncing' && focused.phase !== 'synced'
        ? focused.phase
        : focused.status === 'reconnecting'
          ? 'reconnecting'
          : 'offline';
    return {
      phase: derivedPhase,
      gatewayConnecting: derivedPhase === 'connecting' || derivedPhase === 'reconnecting',
      reconnectAttempt: focused.reconnectAttempt ?? 0,
      authError: false,
    };
  }

  if (activeSlots.some((s) => s.connected)) {
    return {
      phase: preserveOnlinePhase(currentPhase),
      gatewayConnecting: false,
      reconnectAttempt: 0,
      authError: false,
    };
  }

  let phase: GatewayConnectionPhase = 'offline';
  if (activeSlots.some((s) => s.phase === 'reconnecting' || (!s.phase && s.status === 'reconnecting'))) {
    phase = 'reconnecting';
  } else if (activeSlots.some((s) => s.phase === 'connecting')) {
    phase = 'connecting';
  } else if (activeSlots.every((s) => s.phase === 'unconfigured')) {
    phase = 'unconfigured';
  }
  const authError = activeSlots.every((s) => Boolean(s.authError));
  const reconnectAttempt = authError ? 0 : activeSlots.reduce((max, s) => Math.max(max, s.reconnectAttempt ?? 0), 0);
  return {
    phase: authError ? 'offline' : phase,
    gatewayConnecting: !authError && (phase === 'connecting' || phase === 'reconnecting'),
    reconnectAttempt,
    authError,
  };
}

/**
 * 归约多网关模式下的权威 UI 连接相位。
 */
export function resolveAggregateConnectionPhase(
  input: ResolveAggregateConnectionPhaseInput,
): GatewayConnectionPhase {
  return resolveAggregateConnectionMeta(input).phase;
}

/**
 * 判定 JSON-RPC 异常是否来自网关明确返回的业务/协议错误码（证明传输链路仍存活）。
 */
export function isLegacyRpcMethodError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  return typeof (err as { code?: unknown }).code === 'number';
}
